// Agent Watch M1: the tailer, discovery and backfill limits, the event store and its
// migrations, and the AgentWatch service following logs live.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { claudeDirName, headCwd, LogLocator, logDirs, mayHaveLogs } from '../src/agentwatch/paths.ts';
import { AgentWatch, type AgentWatchEvent, logId } from '../src/agentwatch/service.ts';
import { AgentStore, MIGRATIONS, migrate, SCHEMA_VERSION } from '../src/agentwatch/store.ts';
import { fileId, readAppended } from '../src/agentwatch/tail.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { fsWatcher } from '../src/host/watcher.ts';
import { sqliteDriver } from '../src/stages/sqlite.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-aw-'));
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

// Claude Code records for a session in `cwd`.
function claude(cwd: string, sessionId = 's1') {
  const base = (s: number) => ({ sessionId, cwd, gitBranch: 'main', timestamp: at(s) });
  return {
    prompt: (s: number, text: string) =>
      JSON.stringify({ type: 'user', ...base(s), message: { role: 'user', content: text } }),
    say: (s: number, text: string) =>
      JSON.stringify({
        type: 'assistant',
        ...base(s),
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      }),
    bash: (s: number, id: string, command: string) =>
      JSON.stringify({
        type: 'assistant',
        ...base(s),
        message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] },
      }),
    write: (s: number, id: string, file: string, content: string) =>
      JSON.stringify({
        type: 'assistant',
        ...base(s),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content } }],
        },
      }),
    result: (s: number, id: string, content: string, extra: object = {}, isError = false) =>
      JSON.stringify({
        type: 'user',
        ...base(s),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
        ...extra,
      }),
  };
}
const lines = (...items: string[]) => `${items.join('\n')}\n`;

// A fresh repo folder and agent log homes, with Claude's project folder for the repo.
function world() {
  const base = temp();
  const root = path.join(base, 'repo');
  fs.mkdirSync(root, { recursive: true });
  const dirs = { claudeHome: path.join(base, 'claude'), codexHome: path.join(base, 'codex') };
  const project = path.join(dirs.claudeHome, 'projects', claudeDirName(root));
  fs.mkdirSync(project, { recursive: true });
  const db = path.join(base, 'db', 'yamori.db');
  return { base, root, dirs, project, db };
}
const noWatch = { watch: () => ({ dispose() {} }) };

async function until(check: () => boolean, label: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), label);
}

// --- tail.ts ---------------------------------------------------------------------------
test('tail: complete lines only; a half-written line and a split multi-byte character wait', async () => {
  const dir = temp();
  const file = path.join(dir, 'a.jsonl');
  const second = Buffer.from('{"b":"café ✓"}\n', 'utf8');
  // Cut inside "é" (two bytes in UTF-8).
  const cut = second.indexOf(Buffer.from('é')) + 1;
  fs.writeFileSync(file, Buffer.concat([Buffer.from('{"a":1}\n'), second.subarray(0, cut)]));
  const first = await readAppended(file, undefined);
  assert.deepEqual(first?.lines, ['{"a":1}']);
  assert.equal(first?.state.offset, 8);
  fs.appendFileSync(file, second.subarray(cut));
  const next = await readAppended(file, first?.state);
  assert.deepEqual(next?.lines, ['{"b":"café ✓"}']);
  assert.equal(next?.reset, false);
  assert.equal(next?.state.offset, fs.statSync(file).size);
  assert.deepEqual((await readAppended(file, next?.state))?.lines, []);
  assert.equal(await readAppended(path.join(dir, 'gone.jsonl'), undefined), undefined);
});

test('tail: a log that shrank, or was replaced by a new file, is read again from 0', async () => {
  const dir = temp();
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, '1\n2\n3\n');
  const first = await readAppended(file, undefined);
  fs.writeFileSync(file, '9\n');
  const shrunk = await readAppended(file, first?.state);
  assert.equal(shrunk?.reset, true);
  assert.deepEqual(shrunk?.lines, ['9']);
  // Same size, new inode (written aside and renamed over).
  const other = path.join(dir, 'b.jsonl');
  fs.writeFileSync(other, '9\n8\n');
  const before = await readAppended(file, undefined);
  fs.renameSync(other, file);
  const replaced = await readAppended(file, { ...(before?.state ?? { offset: 0, size: 0, inode: 0 }), offset: 2 });
  assert.equal(replaced?.reset, true);
  assert.deepEqual(replaced?.lines, ['9', '8']);
});

test('tail: a read takes at most one chunk and says more is waiting', async () => {
  const dir = temp();
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, 'aaaa\nbbbb\ncccc\n');
  const one = await readAppended(file, undefined, { chunk: 8 });
  assert.deepEqual(one?.lines, ['aaaa']);
  assert.equal(one?.more, true);
  // A line longer than the chunk is still read whole.
  fs.writeFileSync(file, `${'x'.repeat(50)}\n`);
  assert.deepEqual((await readAppended(file, undefined, { chunk: 8 }))?.lines, ['x'.repeat(50)]);
});

// --- paths.ts --------------------------------------------------------------------------
test('paths: Claude Code folder names, env overrides, and the name-only check', () => {
  // Claude Code names a folder by its absolute path, so on Windows with its drive letter.
  if (process.platform === 'win32')
    assert.equal(claudeDirName('C:\\Users\\a\\My Repo\\.claude\\x'), 'C--Users-a-My-Repo--claude-x');
  else assert.equal(claudeDirName('/Users/a/My Repo/.claude/x'), '-Users-a-My-Repo--claude-x');
  const antigravityHomes = [path.join('/h', '.gemini', 'antigravity'), path.join('/h', '.gemini', 'antigravity-cli')];
  assert.deepEqual(logDirs({ CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/x', GROK_HOME: '/g' }, '/h'), {
    claudeHome: '/c',
    codexHome: '/x',
    grokHome: '/g',
    antigravityHomes,
  });
  assert.deepEqual(logDirs({ YAMORI_AGENT_LOG_DIR: '/d' }, '/h'), {
    claudeHome: path.join('/d', 'claude'),
    codexHome: path.join('/d', 'codex'),
    grokHome: path.join('/d', 'grok'),
    antigravityHomes: [path.join('/d', 'antigravity')],
  });
  assert.deepEqual(logDirs({}, '/h'), {
    claudeHome: path.join('/h', '.claude'),
    codexHome: path.join('/h', '.codex'),
    grokHome: path.join('/h', '.grok'),
    antigravityHomes,
  });
  const w = world();
  assert.equal(mayHaveLogs([w.root], w.dirs), true);
  assert.equal(mayHaveLogs([path.join(w.base, 'other')], w.dirs), false);
});

test('backfill: only logs changed inside the day window, newest first, at most N sessions and M bytes', async () => {
  const w = world();
  const now = Date.now();
  const write = (name: string, ageDays: number, bytes = 100) => {
    const file = path.join(w.project, `${name}.jsonl`);
    fs.writeFileSync(file, `${claude(w.root, name).prompt(0, 'x'.repeat(bytes))}\n`);
    const time = (now - ageDays * 24 * 3600_000) / 1000;
    fs.utimesSync(file, time, time);
    return file;
  };
  write('old', 9);
  write('a', 1);
  write('b', 2.5);
  write('c', 3);
  write('d', 0.5, 5000);
  const locator = (extra = {}) =>
    new LogLocator({ roots: [w.root], dirs: w.dirs, backfillDays: 7, now: () => now, ...extra });
  const names = (logs: { path: string }[]) => logs.map((log) => path.basename(log.path, '.jsonl'));
  assert.deepEqual(names(await locator().discover()), ['d', 'a', 'b', 'c']);
  assert.deepEqual(names(await locator({ maxSessions: 2 }).discover()), ['d', 'a']);
  // The byte cap skips what does not fit and keeps going.
  assert.deepEqual(names(await locator({ maxBytes: 1000 }).discover()), ['a', 'b', 'c']);
  assert.deepEqual(names(await locator({ backfillDays: 2 }).discover()), ['d', 'a']);
});

test('a log from another repo is never read past the head that names its cwd', async () => {
  const w = world();
  const now = Date.now();
  // Codex: one log here, one elsewhere with a large body after its session_meta.
  const day = new LogLocator({ roots: [w.root], dirs: w.dirs, now: () => now }).codexDayDirs(0)[0] as string;
  fs.mkdirSync(day, { recursive: true });
  const meta = (cwd: string, id: string) =>
    JSON.stringify({ timestamp: at(0), type: 'session_meta', payload: { id, timestamp: at(0), cwd } });
  const mine = path.join(day, 'rollout-2026-12-01T10-00-00-11111111-1111-1111-1111-111111111111.jsonl');
  const theirs = path.join(day, 'rollout-2026-12-01T10-00-00-22222222-2222-2222-2222-222222222222.jsonl');
  fs.writeFileSync(mine, `${meta(w.root, '11111111-1111-1111-1111-111111111111')}\n`);
  const secret = JSON.stringify({
    timestamp: at(1),
    type: 'event_msg',
    payload: { type: 'user_message', message: 'theirs' },
  });
  fs.writeFileSync(theirs, `${meta('/elsewhere/project', 'x')}\n${`${secret}\n`.repeat(20_000)}`);
  // Claude: no folder for this repo by name, so the fallback reads one head per project.
  const other = path.join(w.dirs.claudeHome, 'projects', '-elsewhere-project');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(
    path.join(other, 'o.jsonl'),
    lines(...Array.from({ length: 5000 }, (_, i) => claude('/elsewhere/project', 'o').prompt(i, 'theirs'))),
  );
  fs.rmSync(w.project, { recursive: true });

  const reads = new Map<string, number>();
  const open = fsp.open;
  // biome-ignore lint/suspicious/noExplicitAny: wrapping the file handle to count bytes read.
  (fsp as any).open = async (file: string, flags?: string) => {
    const handle = await open(file, flags);
    const read = handle.read.bind(handle);
    // biome-ignore lint/suspicious/noExplicitAny: same.
    (handle as any).read = async (...args: any[]) => {
      const result = await (read as (...a: unknown[]) => Promise<{ bytesRead: number }>)(...args);
      reads.set(file, (reads.get(file) ?? 0) + result.bytesRead);
      return result;
    };
    return handle;
  };
  try {
    const watch = new AgentWatch({
      root: w.root,
      dirs: w.dirs,
      store: new AgentStore(w.root, w.db),
      watcher: noWatch,
      worktrees: async () => [w.root],
      pollMs: 60_000,
    });
    await watch.start();
    assert.deepEqual(
      watch.sessions().map((session) => session.id),
      ['11111111-1111-1111-1111-111111111111'],
    );
    watch.stop();
  } finally {
    // biome-ignore lint/suspicious/noExplicitAny: restore.
    (fsp as any).open = open;
  }
  // One head chunk at most from each foreign log; never the rest.
  assert.ok((reads.get(theirs) ?? 0) <= 64 * 1024, `codex: ${reads.get(theirs)} bytes`);
  assert.ok(fs.statSync(theirs).size > 64 * 1024 * 10);
  assert.ok((reads.get(path.join(other, 'o.jsonl')) ?? 0) <= 64 * 1024);
  assert.equal(await headCwd('codex', theirs), '/elsewhere/project');
});

test('worktrees: a session in a worktree of the repo belongs to it, with repo-relative paths', async () => {
  const w = world();
  const worktree = path.join(w.base, 'repo-wt');
  fs.mkdirSync(worktree, { recursive: true });
  const dir = path.join(w.dirs.claudeHome, 'projects', claudeDirName(worktree));
  fs.mkdirSync(dir, { recursive: true });
  const c = claude(worktree, 'wt1');
  fs.writeFileSync(
    path.join(dir, 'wt1.jsonl'),
    lines(
      c.prompt(0, 'add a helper'),
      c.write(1, 'w', path.join(worktree, 'src', 'helper.py'), 'def h():\n    return 1\n'),
      c.result(2, 'w', 'ok', {
        toolUseResult: {
          type: 'create',
          filePath: path.join(worktree, 'src', 'helper.py'),
          content: 'def h():\n    return 1\n',
          structuredPatch: [],
        },
      }),
    ),
  );
  const store = new AgentStore(w.root, w.db);
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store,
    watcher: noWatch,
    worktrees: async () => [w.root, worktree],
    pollMs: 60_000,
  });
  await watch.start();
  const [session] = watch.sessions();
  assert.equal(session?.id, 'wt1');
  assert.equal(session?.edits, 1);
  assert.equal(session?.title, 'add a helper');
  assert.deepEqual(
    watch.events('wt1').map((event) => [event.kind, event.file]),
    [
      ['prompt', undefined],
      ['edit', 'src/helper.py'],
    ],
  );
  assert.deepEqual(
    store.touches('wt1').map((touch) => [touch.file, touch.edits, touch.added]),
    [['src/helper.py', 1, 2]],
  );
  watch.stop();
});

test('grok and antigravity: found by the folder Grok names and the workspace Antigravity lists, read with that folder', {
  skip: !sqliteDriver() && 'node:sqlite is not available',
}, async () => {
  const w = world();
  const T = Date.parse('2026-12-01T10:00:00.000Z');
  // Grok: sessions/<the repo's folder, URL-encoded>/<session>/updates.jsonl.
  const grokHome = path.join(w.base, 'grok');
  const grokSession = path.join(grokHome, 'sessions', encodeURIComponent(w.root), 'gs1');
  fs.mkdirSync(grokSession, { recursive: true });
  const g = (s: number, update: object) =>
    JSON.stringify({
      timestamp: T / 1000 + s,
      timestamp_us: (T + s * 1000) * 1000,
      method: 'session/update',
      params: { sessionId: 'gs1', update },
    });
  fs.writeFileSync(
    path.join(grokSession, 'updates.jsonl'),
    lines(
      g(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'add a helper' } }),
      g(1, {
        sessionUpdate: 'tool_call',
        toolCallId: 'w',
        title: 'write',
        rawInput: { file_path: path.join(w.root, 'src', 'helper.py'), content: 'def h():\n    return 1\n' },
        _meta: { 'x.ai/tool': { name: 'write' } },
      }),
      g(2, { sessionUpdate: 'tool_call_update', toolCallId: 'w', status: 'completed' }),
    ),
  );
  // Another file of the session, and another folder's sessions: not this repo's log.
  fs.writeFileSync(path.join(grokSession, 'chat_history.jsonl'), '{}\n');
  fs.mkdirSync(path.join(grokHome, 'sessions', encodeURIComponent(path.join(w.base, 'other')), 'gs2'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(grokHome, 'sessions', encodeURIComponent(path.join(w.base, 'other')), 'gs2', 'updates.jsonl'),
    lines(g(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'elsewhere' } })),
  );
  // Antigravity: its conversation list names each conversation's workspace.
  const agHome = path.join(w.base, 'antigravity');
  const transcript = (id: string) =>
    path.join(agHome, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  const a = (step: number, type: string, extra: object) =>
    JSON.stringify({
      step_index: step,
      type,
      status: 'DONE',
      created_at: new Date(T + 60_000 + step * 1000).toISOString(),
      ...extra,
    });
  for (const id of ['ag1', 'ag2']) fs.mkdirSync(path.dirname(transcript(id)), { recursive: true });
  fs.writeFileSync(
    transcript('ag1'),
    lines(
      a(0, 'USER_INPUT', { content: '<USER_REQUEST>\ncheck the prices\n</USER_REQUEST>' }),
      a(1, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest -q' } }] }),
      a(2, 'GENERIC', { exit_code: 0, content: 'ok' }),
    ),
  );
  fs.writeFileSync(
    transcript('ag2'),
    lines(a(0, 'USER_INPUT', { content: '<USER_REQUEST>\nanother project\n</USER_REQUEST>' })),
  );
  const sqlite = sqliteDriver() as NonNullable<ReturnType<typeof sqliteDriver>>;
  const list = new sqlite.DatabaseSync(path.join(agHome, 'conversation_summaries.db'));
  list.exec(
    'CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, last_modified_time DATETIME)',
  );
  const add = list.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)');
  add.run('ag1', 'Check prices', JSON.stringify([pathToFileURL(w.root).href]), null, '2026-12-01');
  add.run('ag2', 'Elsewhere', JSON.stringify([pathToFileURL(path.join(w.base, 'other')).href]), null, '2026-12-01');
  list.close();
  const dirs = { ...w.dirs, grokHome, antigravityHomes: [agHome] };
  const locator = new LogLocator({ roots: [w.root], dirs, backfillDays: 7, now: () => T + 3600_000 });
  const found = await locator.discover();
  assert.deepEqual(
    found.map((log) => [log.agent, log.sessionId, log.cwd]).sort(),
    [
      ['antigravity', 'ag1', w.root],
      ['grok', 'gs1', w.root],
    ].sort(),
  );
  assert.deepEqual(found.map((log) => logId(log)).sort(), ['ag1', 'gs1']);
  assert.equal(
    await locator.matches('grok', path.join(grokSession, 'chat_history.jsonl')),
    false,
    'only updates.jsonl is the log',
  );
  assert.equal(await locator.matches('antigravity', transcript('ag2')), false, 'another project');
  // The service reads both with that folder: repo-relative files, the prompts as titles.
  const store = new AgentStore(w.root, w.db);
  const watch = new AgentWatch({
    root: w.root,
    dirs,
    store,
    watcher: noWatch,
    pollMs: 60_000,
    now: () => T + 3600_000,
    backfillDays: 7,
  });
  await watch.start();
  const sessions = watch.sessions();
  assert.deepEqual(
    sessions.map((one) => [one.agent, one.id, one.title]).sort(),
    [
      ['antigravity', 'ag1', 'check the prices'],
      ['grok', 'gs1', 'add a helper'],
    ].sort(),
  );
  assert.deepEqual(
    watch.events('gs1').map((event) => [event.kind, event.file]),
    [
      ['prompt', undefined],
      ['edit', 'src/helper.py'],
    ],
  );
  assert.deepEqual(
    watch.events('ag1').map((event) => [event.kind, event.cmd, event.exit]),
    [
      ['prompt', undefined, undefined],
      ['run', 'pytest -q', 0],
    ],
  );
  watch.stop();
});

// --- store.ts --------------------------------------------------------------------------
test('migrations: from an empty file to the latest, and from version 1 keeping its rows', () => {
  const w = world();
  const fresh = new AgentStore(w.root, w.db);
  assert.equal(fresh.schemaVersion(), SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  fresh.close();
  // Opening again changes nothing.
  const again = new AgentStore(w.root, w.db);
  assert.equal(again.schemaVersion(), SCHEMA_VERSION);
  again.close();

  const sqlite = sqliteDriver();
  assert.ok(sqlite);
  const v1file = path.join(w.base, 'v1.db');
  const v1 = new sqlite.DatabaseSync(v1file);
  assert.equal(migrate(v1, 1), 1);
  v1.prepare(
    "INSERT INTO agent_sessions (id, agent, log_path, title) VALUES ('old', 'claude', '/l.jsonl', 'kept')",
  ).run();
  v1.close();
  const upgraded = new AgentStore(w.root, v1file);
  assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
  const row = upgraded.log('old');
  assert.equal(row?.title, 'kept');
  assert.equal(row?.inode, 0);
  assert.equal(row?.cursor, undefined);
  upgraded.close();
});

test('a Windows file id past 2^53 is kept readable: new reads fold it, stored ones are repaired', () => {
  // The id a Windows runner gave a log (CI, 2026-12-08); reading it back used to throw.
  const big = 43910096367169744;
  assert.ok(!Number.isSafeInteger(big));
  assert.ok(Number.isSafeInteger(fileId(big)));
  assert.equal(fileId(big), fileId(big));
  assert.equal(fileId(12345), 12345);

  const w = world();
  const sqlite = sqliteDriver();
  assert.ok(sqlite);
  const v3file = path.join(w.base, 'v3.db');
  const v3 = new sqlite.DatabaseSync(v3file);
  assert.equal(migrate(v3, 3), 3);
  // Bound as the store binds it (a number in SQL text would print rounded).
  v3.prepare(
    "INSERT INTO agent_sessions (id, agent, log_path, title, inode) VALUES ('win', 'claude', '/w.jsonl', 'kept', ?)",
  ).run(big);
  assert.throws(() => v3.prepare('SELECT inode FROM agent_sessions').get(), /too large|out of range/i);
  v3.close();
  const upgraded = new AgentStore(w.root, v3file);
  assert.deepEqual(
    upgraded.sessions().map((session) => session.id),
    ['win'],
  );
  // The repaired id equals what the tailer computes now, so the log is not read again.
  assert.equal(upgraded.log('win')?.inode, fileId(big));
  upgraded.close();
});

test('the store never touches the stage schema or the watcher tables, and keeps .yamori out of git', () => {
  const w = world();
  const store = new AgentStore(w.root);
  const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name)
    .sort();
  assert.ok(
    tables.every((name) => name.startsWith('agent_') || name === 'sqlite_sequence'),
    tables.join(','),
  );
  assert.ok(fs.readFileSync(path.join(w.root, '.yamori', '.gitignore'), 'utf8').includes('yamori.db'));
  store.close();
});

// --- service.ts ------------------------------------------------------------------------
test('live: appended lines become events once, half-written lines wait, backfill is marked', async () => {
  const w = world();
  const c = claude(w.root, 'live1');
  const file = path.join(w.project, 'live1.jsonl');
  fs.writeFileSync(file, lines(c.prompt(0, 'fix refund'), c.bash(1, 'b1', 'pytest -q')));
  const store = new AgentStore(w.root, w.db);
  // The timer never fires here: each poll is run by hand and resolves once it has read.
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store,
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 60_000,
  });
  const seen: AgentWatchEvent[] = [];
  watch.onEvent((event) => seen.push(event));
  await watch.start();
  const events = () => seen.filter((event) => event.type === 'events');
  assert.deepEqual(
    events().map((event) => [event.backfill, event.added.map((e) => e.kind)]),
    [[true, ['prompt', 'run']]],
  );
  // A poll before anything changed reads nothing, and never takes the backfill again.
  await watch.poll();
  assert.equal(events().length, 1, 'nothing new');
  // The result arrives in two writes: the first ends mid-line.
  const result = c.result(2, 'b1', 'Exit code 1\n1 failed', {}, true);
  fs.appendFileSync(file, result.slice(0, 30));
  await watch.poll();
  assert.equal(events().length, 1, 'nothing from half a line');
  fs.appendFileSync(file, `${result.slice(30)}\n${c.say(3, 'All tests pass.')}\n`);
  await watch.poll();
  assert.equal(events().length, 2, 'the rest arrives, in one batch');
  const live = events().slice(1);
  assert.ok(live.every((event) => event.backfill === false));
  assert.deepEqual(
    live.flatMap((event) => event.updated.map((e) => [e.kind, e.exit])),
    [['run', 1]],
  );
  assert.deepEqual(
    live.flatMap((event) => event.added.map((e) => [e.kind, e.flags])),
    [['claim', ['tests_pass']]],
  );
  assert.deepEqual(
    watch.events('live1').map((event) => [event.id, event.kind, event.exit]),
    [
      ['live1:0', 'prompt', undefined],
      ['live1:1', 'run', 1],
      ['live1:2', 'claim', undefined],
    ],
  );
  assert.equal(watch.sessions()[0]?.state, 'live', 'a log written just now is live');
  watch.stop();
});

test('start: a poll that runs during the backfill leaves its logs to it', async () => {
  const w = world();
  const c = claude(w.root, 'race1');
  fs.writeFileSync(path.join(w.project, 'race1.jsonl'), lines(c.prompt(0, 'old work'), c.say(1, 'done')));
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store: new AgentStore(w.root, w.db),
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 60_000,
  });
  // A poll runs once the logs are listed for the backfill, before any is read: what a
  // short poll interval on a loaded machine does.
  let polled = false;
  const listed = LogLocator.prototype.discover;
  LogLocator.prototype.discover = async function (this: LogLocator) {
    const found = await listed.call(this);
    await watch.poll();
    polled = true;
    return found;
  };
  const seen: AgentWatchEvent[] = [];
  watch.onEvent((event) => seen.push(event));
  try {
    await watch.start();
  } finally {
    LogLocator.prototype.discover = listed;
  }
  assert.ok(polled, 'the poll ran during the backfill');
  // Read once, by the backfill, before start() resolved.
  assert.deepEqual(
    seen.filter((event) => event.type === 'events').map((event) => [event.backfill, event.added.length]),
    [[true, 2]],
  );
  watch.stop();
});

test('a truncated log is read again and replaces its events', async () => {
  const w = world();
  const c = claude(w.root, 't1');
  const file = path.join(w.project, 't1.jsonl');
  fs.writeFileSync(file, lines(c.prompt(0, 'one'), c.say(1, 'two'), c.say(2, 'three')));
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store: new AgentStore(w.root, w.db),
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 20,
  });
  await watch.start();
  assert.equal(watch.events('t1').length, 3);
  fs.writeFileSync(file, lines(c.prompt(5, 'new start')));
  await until(() => watch.events('t1').length === 1, 'the old events are gone');
  assert.equal(watch.events('t1')[0]?.text, 'new start');
  watch.stop();
});

test('restart: reading resumes at the saved offset, and a pending run finishes after it', async () => {
  const w = world();
  const c = claude(w.root, 'r1');
  const file = path.join(w.project, 'r1.jsonl');
  fs.writeFileSync(file, lines(c.prompt(0, 'go'), c.bash(1, 'b', 'npm test')));
  const options = { root: w.root, dirs: w.dirs, watcher: noWatch, worktrees: async () => [w.root], pollMs: 60_000 };
  const first = new AgentWatch({ ...options, store: new AgentStore(w.root, w.db) });
  await first.start();
  assert.equal(first.events('r1')[1]?.exit, undefined);
  first.stop();
  first.store?.close();
  fs.appendFileSync(
    file,
    lines(c.result(2, 'b', 'ok', { toolUseResult: { stdout: 'ℹ pass 2', stderr: '', interrupted: false } })),
  );
  const second = new AgentWatch({ ...options, store: new AgentStore(w.root, w.db) });
  const seen: AgentEvent[] = [];
  second.onEvent((event) => {
    if (event.type === 'events') seen.push(...event.added, ...event.updated);
  });
  await second.start();
  assert.deepEqual(
    seen.map((event) => [event.id, event.exit]),
    [['r1:1', 0]],
  );
  assert.deepEqual(
    second.events('r1').map((event) => event.id),
    ['r1:0', 'r1:1'],
  );
  second.stop();
});

test('subagent logs belong to their parent session: one row, their events under it', async () => {
  const w = world();
  const c = claude(w.root, 'p1');
  fs.writeFileSync(path.join(w.project, 'p1.jsonl'), lines(c.prompt(0, 'parent task')));
  fs.mkdirSync(path.join(w.project, 'p1', 'subagents'), { recursive: true });
  fs.writeFileSync(
    path.join(w.project, 'p1', 'subagents', 'agent-abc.jsonl'),
    lines(
      c.write(1, 'w', path.join(w.root, 'a.py'), 'x = 1\n'),
      c.result(2, 'w', 'ok', {
        toolUseResult: { type: 'create', filePath: path.join(w.root, 'a.py'), content: 'x = 1\n', structuredPatch: [] },
      }),
    ),
  );
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store: new AgentStore(w.root, w.db),
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 60_000,
  });
  await watch.start();
  assert.deepEqual(
    watch.sessions().map((session) => [session.id, session.edits]),
    [['p1', 1]],
  );
  assert.deepEqual(
    watch.events('p1').map((event) => [event.id, event.sessionId, event.kind]),
    [
      ['p1:0', 'p1', 'prompt'],
      ['p1~agent-abc:0', 'p1', 'edit'],
    ],
  );
  assert.equal(
    logId({
      agent: 'claude',
      path: '/x/p1/subagents/agent-abc.jsonl',
      mtimeMs: 0,
      size: 0,
      parent: 'p1',
      child: 'agent-abc',
    }),
    'p1~agent-abc',
  );
  watch.stop();
});

test('a new log in the folder becomes a session through the folder watch, and redaction runs on store', async () => {
  const w = world();
  const store = new AgentStore(w.root, w.db);
  // The real folder watch (node:fs.watch); what it reports is noted. The poll never runs
  // here (60 s), so only the watch can find the new log.
  const reported: string[] = [];
  const watcher: typeof fsWatcher = {
    watch: (dir, options, onChange) =>
      fsWatcher.watch(dir, options, (paths) => {
        reported.push(...paths);
        onChange(paths);
      }),
  };
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store,
    watcher,
    worktrees: async () => [w.root],
    pollMs: 60_000,
    home: w.base,
  });
  await watch.start();
  assert.deepEqual(watch.sessions(), []);
  const c = claude(w.root, 'n1');
  const log = path.join(w.project, 'n1.jsonl');
  const named = (file: string) => path.basename(file) === 'n1.jsonl';
  fs.writeFileSync(
    log,
    lines(
      c.prompt(0, 'deploy with STRIPE_SECRET=live_abc123 please'),
      c.bash(1, 'b', `cat ${path.join(w.root, 'src', 'a.py')}`),
    ),
  );
  // A watch can start reporting a moment after it was set up (FSEvents on macOS), and a
  // loaded machine delivers late: until the watch has reported the log, touch it again
  // (its lines stay the same), with a generous bound.
  const end = Date.now() + 30_000;
  let touched = Date.now();
  while (watch.sessions().length === 0 && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (!reported.some(named) && Date.now() - touched >= 500) {
      fs.utimesSync(log, new Date(), new Date());
      touched = Date.now();
    }
  }
  assert.ok(reported.some(named), 'the folder watch reported the new log');
  await until(() => watch.sessions().length === 1, 'the new log is found by the watch', 30_000);
  await until(() => watch.events('n1').length === 2, 'its events are read', 30_000);
  const [prompt, run] = watch.events('n1');
  assert.equal(prompt?.text, 'deploy with STRIPE_SECRET=[hidden] please');
  assert.equal(run?.cmd, `cat ${['.', 'src', 'a.py'].join(path.sep)}`);
  watch.stop();
});

test('codex: a session_meta cwd in this repo makes the log a session; a finished turn with nothing after is done', async () => {
  const w = world();
  const now = Date.now();
  const watch0 = new LogLocator({ roots: [w.root], dirs: w.dirs, now: () => now });
  const day = watch0.codexDayDirs(0)[0] as string;
  fs.mkdirSync(day, { recursive: true });
  const id = '33333333-3333-3333-3333-333333333333';
  const file = path.join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`);
  const ev = (s: number, payload: object) => JSON.stringify({ timestamp: at(s), type: 'event_msg', payload });
  fs.writeFileSync(
    file,
    lines(
      JSON.stringify({
        timestamp: at(0),
        type: 'session_meta',
        payload: { id, timestamp: at(0), cwd: w.root, git: { branch: 'b' } },
      }),
      ev(1, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'add tests' }] } }),
      ev(2, { type: 'task_complete' }),
    ),
  );
  const old = (now - 5 * 60_000) / 1000;
  fs.utimesSync(file, old, old);
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store: new AgentStore(w.root, w.db),
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 60_000,
  });
  await watch.start();
  await until(() => watch.sessions()[0]?.state === 'done', 'done after task_complete');
  assert.deepEqual(
    watch.sessions().map((s) => [s.id, s.agent, s.branch, s.title]),
    [[id, 'codex', 'b', 'add tests']],
  );
  watch.stop();
});

test("a repo's first session: its Claude folder appears after watching began, and the poll finds it", async () => {
  const w = world();
  fs.rmSync(w.project, { recursive: true });
  let watches = 0;
  const counting = {
    watch: () => {
      watches++;
      return { dispose() {} };
    },
  };
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store: new AgentStore(w.root, w.db),
    watcher: counting,
    worktrees: async () => [w.root],
    pollMs: 20,
    agents: ['claude'],
  });
  await watch.start();
  assert.equal(watches, 0, 'no folder to watch yet');
  fs.mkdirSync(w.project, { recursive: true });
  fs.writeFileSync(path.join(w.project, 'f1.jsonl'), lines(claude(w.root, 'f1').prompt(0, 'first session here')));
  await until(() => watch.sessions()[0]?.title === 'first session here', 'found by the poll');
  await until(() => watches === 1, 'and its folder is watched from then on');
  watch.stop();
});

test('sentences: backfilled ones are marked; a live one arrives once; a later passing run takes them away; nothing dismisses', async () => {
  const w = world();
  const c = claude(w.root, 'k1');
  const file = path.join(w.project, 'k1.jsonl');
  const create = (s: number, id: string, name: string) => [
    c.write(s, id, path.join(w.root, 'src', name), 'export const rate = 0.2;\n'),
    c.result(s + 1, id, 'ok', {
      toolUseResult: {
        type: 'create',
        filePath: path.join(w.root, 'src', name),
        content: 'export const rate = 0.2;\n',
      },
    }),
  ];
  // Backfill: a code edit, then "all tests pass" with no test run after it.
  fs.writeFileSync(
    file,
    lines(c.prompt(0, 'add the tax rate'), ...create(1, 'w1', 'tax.ts'), c.say(3, 'All tests pass.')),
  );
  const store = new AgentStore(w.root, w.db);
  const watch = new AgentWatch({
    root: w.root,
    dirs: w.dirs,
    store,
    watcher: noWatch,
    worktrees: async () => [w.root],
    pollMs: 20,
  });
  const seen: Extract<AgentWatchEvent, { type: 'sentences' }>[] = [];
  watch.onEvent((event) => {
    if (event.type === 'sentences') seen.push(event);
  });
  await watch.start();
  await until(() => seen.length === 1, 'the backfilled sentence');
  assert.equal(seen[0]?.backfill, true);
  assert.deepEqual(
    seen[0]?.added.map((sentence) => [sentence.kind, sentence.file]),
    [['unchecked', 'src/tax.ts']],
  );
  // Live: another edit and a new report in the same turn: it replaces the first one.
  fs.appendFileSync(file, lines(...create(4, 'w2', 'vat.ts'), c.say(6, 'Done. All tests pass now.')));
  await until(() => seen.length >= 2, 'the live sentence');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(seen[1]?.backfill, false);
  assert.deepEqual(
    seen.slice(1).flatMap((event) => event.added.map((sentence) => [sentence.kind, sentence.file])),
    [['unchecked', 'src/vat.ts']],
  );
  assert.equal(seen[1]?.removed.length, 1);
  assert.equal(watch.sentences().length, 1);
  // A passing test run after the report: the log now shows the tests ran, so it goes.
  fs.appendFileSync(file, lines(c.bash(7, 'r1', 'npm test'), c.result(8, 'r1', '4 passing')));
  await until(() => watch.sentences().length === 0, 'gone once the tests ran');
  assert.equal(seen.at(-1)?.removed.length, 1);
  // Nothing in the service can dismiss or hide a sentence.
  assert.equal('dismiss' in watch, false);
  watch.stop();
});
