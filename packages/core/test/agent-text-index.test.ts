// Past sessions' words (agentwatch/text-index.ts): migration 5, what is indexed, forgetting a
// log, FTS and LIKE finding the same sessions, every log of the repo (discoverAll), and the
// watch reading old logs quietly in the background (indexHistory).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claudeDirName, LogLocator } from '../src/agentwatch/paths.ts';
import { AgentWatch, type AgentWatchEvent } from '../src/agentwatch/service.ts';
import { AgentStore, migrate, SCHEMA_VERSION } from '../src/agentwatch/store.ts';
import { MARK_END, MARK_START, searchSessions, textOf } from '../src/agentwatch/text-index.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { sqliteDriver } from '../src/stages/sqlite.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-text-'));
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const ref = { file: '/logs/x.jsonl', line: 1 };

function event(sessionId: string, seq: number, extra: Partial<AgentEvent>): AgentEvent {
  return {
    id: `${sessionId}:${seq}`,
    sessionId,
    seq,
    ts: T0 + seq * 1000,
    agent: 'claude',
    kind: 'note',
    logRef: ref,
    ...extra,
  };
}
function session(store: AgentStore, id: string, title: string) {
  store.saveLog({
    id,
    agent: 'claude',
    logPath: `/logs/${id}.jsonl`,
    cwd: '.',
    title,
    startedAt: T0,
    lastEventAt: T0,
    state: 'done',
    partial: false,
    unreadLines: 0,
    parserVersion: 1,
    offset: 0,
    size: 0,
    inode: 0,
  });
}
const ids = (hits: { sessionId: string }[]) => hits.map((hit) => hit.sessionId).sort();
const textRows = (store: AgentStore) =>
  (store.db.prepare('SELECT event_id, kind FROM agent_text ORDER BY event_id').all() as Record<string, string>[]).map(
    (row) => `${row.event_id} ${row.kind}`,
  );

test('textOf: prompts and claims, a run with its output, an edit with its path and lines; nothing else', () => {
  assert.equal(
    textOf(event('s', 1, { kind: 'prompt', text: 'Add retries to the uploader' })),
    'Add retries to the uploader',
  );
  assert.equal(textOf(event('s', 2, { kind: 'run', cmd: 'npm test', outputTail: '3 failing' })), 'npm test\n3 failing');
  assert.equal(
    textOf(
      event('s', 3, {
        kind: 'edit',
        file: 'src/upload.py',
        hunks: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, removed: ['retries = 0'], added: ['retries = 3'] },
        ],
      }),
    ),
    'src/upload.py\nretries = 0\nretries = 3',
  );
  assert.equal(textOf(event('s', 4, { kind: 'read', file: 'src/upload.py' })), undefined);
  assert.equal(textOf(event('s', 5, { kind: 'edit', outside: '~/.notes/a.md' })), undefined);
  assert.equal(textOf(event('s', 6, { kind: 'claim', text: '   ' })), undefined);
});

test('migration 5: a version 4 database keeps its events and indexes their words once', () => {
  const sqlite = sqliteDriver();
  assert.ok(sqlite);
  const base = temp();
  const file = path.join(base, 'v4.db');
  const v4 = new sqlite.DatabaseSync(file);
  assert.equal(migrate(v4, 4), 4);
  v4.prepare(
    "INSERT INTO agent_sessions (id, agent, log_path, title) VALUES ('old', 'claude', '/old.jsonl', 'Old one')",
  ).run();
  const put = v4.prepare(
    'INSERT INTO agent_events (id, session_id, seq, ts, kind, file, cmd, exit, payload, log_file, log_line, log_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const one of [
    event('old', 1, { kind: 'prompt', text: 'Make the invoice export faster' }),
    event('old', 2, { kind: 'run', cmd: 'pytest -q', exit: 1, outputTail: 'test_invoice_export failed' }),
    event('old', 3, { kind: 'read', file: 'app/export.py' }),
  ])
    put.run(
      one.id,
      one.sessionId,
      one.seq,
      one.ts,
      one.kind,
      one.file ?? null,
      one.cmd ?? null,
      one.exit ?? null,
      JSON.stringify(one),
      ref.file,
      ref.line,
      'old',
    );
  v4.close();
  const store = new AgentStore(base, file);
  assert.equal(store.schemaVersion(), SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 5);
  assert.deepEqual(textRows(store), ['old:1 prompt', 'old:2 run']);
  assert.equal(store.meta('text_backfill'), 'done');
  assert.deepEqual(ids(searchSessions(store, 'invoice export')), ['old']);
  store.close();
  // Opening again indexes nothing twice.
  const again = new AgentStore(base, file);
  assert.deepEqual(textRows(again), ['old:1 prompt', 'old:2 run']);
  again.close();
});

test('putEvents indexes words, a run whose output arrives is indexed again, and clearLog forgets the log', () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  session(store, 'a', 'Uploader');
  const run = event('a', 2, { kind: 'run', cmd: 'npm run upload' });
  store.putEvents('a', [event('a', 1, { kind: 'prompt', text: 'Retry uploads three times' }), run]);
  assert.deepEqual(textRows(store), ['a:1 prompt', 'a:2 run']);
  assert.deepEqual(ids(searchSessions(store, 'ECONNRESET')), []);
  store.putEvents('a', [{ ...run, exit: 1, outputTail: 'Error: ECONNRESET while uploading' }]);
  assert.deepEqual(ids(searchSessions(store, 'ECONNRESET')), ['a']);
  assert.deepEqual(ids(searchSessions(store, 'ECONNRESET', { like: true })), ['a']);
  // Under three characters a word still matches by prefix, but nothing matches nothing.
  assert.deepEqual(searchSessions(store, '  '), []);
  store.transaction(() => store.clearLog('a', 'a'));
  assert.deepEqual(textRows(store), []);
  assert.deepEqual(searchSessions(store, 'uploads'), []);
  assert.deepEqual(searchSessions(store, 'uploads', { like: true }), []);
  store.close();
});

test('FTS and LIKE find the same sessions, one hit each, newest match first, the match marked', () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  assert.equal(store.meta('text_fts'), '1', 'this SQLite has FTS5');
  session(store, 'one', 'Billing');
  session(store, 'two', 'Emails');
  session(store, 'three', 'Docs');
  store.putEvents('one', [
    event('one', 1, { kind: 'prompt', text: 'Fix the invoice rounding in billing' }),
    event('one', 2, { kind: 'claim', text: 'Rounded invoice totals to cents' }),
  ]);
  store.putEvents('two', [
    event('two', 5, { kind: 'prompt', text: 'Send the invoice by email' }),
    event('two', 6, {
      kind: 'edit',
      file: 'mail/send_invoice.py',
      hunks: [{ oldStart: 0, oldLines: 0, newStart: 0, newLines: 1, removed: [], added: ['def send_invoice(user):'] }],
    }),
  ]);
  store.putEvents('three', [event('three', 9, { kind: 'prompt', text: 'Rewrite the README intro' })]);
  for (const q of ['invoice', 'billing rounding', 'README', 'send_invoice', 'nothing-here'])
    assert.deepEqual(ids(searchSessions(store, q)), ids(searchSessions(store, q, { like: true })), q);
  const hits = searchSessions(store, 'invoice');
  assert.deepEqual(
    hits.map((hit) => hit.sessionId),
    ['two', 'one'],
    'newest match first, one hit per session',
  );
  assert.equal(hits[1]?.title, 'Billing');
  assert.equal(hits[1]?.agent, 'claude');
  for (const hit of [...hits, ...searchSessions(store, 'invoice', { like: true })])
    assert.match(hit.snippet, new RegExp(`${MARK_START}invoice${MARK_END}`, 'i'), hit.snippet);
  assert.deepEqual(searchSessions(store, 'invoice')[0]?.files, ['mail/send_invoice.py'], 'its edited files');
  assert.equal(searchSessions(store, 'invoice', { limit: 1 }).length, 1);
  store.close();
});

test('discoverAll: every log of the repo, outside the window and past the caps; discover() keeps both', async () => {
  const base = temp();
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  const dirs = { claudeHome: path.join(base, 'claude'), codexHome: path.join(base, 'codex') };
  const project = path.join(dirs.claudeHome, 'projects', claudeDirName(root));
  fs.mkdirSync(project, { recursive: true });
  const now = Date.now();
  const write = (file: string, daysAgo: number, text = '{}\n') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const t = new Date(now - daysAgo * 24 * 3600_000);
    fs.utimesSync(file, t, t);
  };
  write(path.join(project, 'recent.jsonl'), 1);
  write(path.join(project, 'old.jsonl'), 40);
  write(path.join(project, 'older.jsonl'), 90);
  // A Codex log in a day folder months back, for this repo.
  const codexDay = path.join(dirs.codexHome, 'sessions', '2026', '06', '01');
  write(
    path.join(codexDay, 'rollout-2026-06-01T10-00-00-0b9c2a4e-1111-4222-8333-944455556666.jsonl'),
    120,
    `${JSON.stringify({ timestamp: '2026-06-01T10:00:00.000Z', type: 'session_meta', payload: { id: '0b9c2a4e-1111-4222-8333-944455556666', cwd: root } })}\n`,
  );
  const locator = new LogLocator({ roots: [root], dirs, maxSessions: 1 });
  assert.deepEqual(
    (await locator.discover()).map((log) => path.basename(log.path)),
    ['recent.jsonl'],
  );
  const all = (await locator.discoverAll()).map((log) => path.basename(log.path));
  assert.deepEqual(all.slice(0, 3), ['recent.jsonl', 'old.jsonl', 'older.jsonl'], 'newest first');
  assert.equal(all.length, 4);
  assert.ok(all[3]?.startsWith('rollout-'), 'the old Codex log too');
});

test('indexHistory: old logs are read after the live backfill, quietly, with progress, and found by search', async () => {
  const base = temp();
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  const dirs = { claudeHome: path.join(base, 'claude'), codexHome: path.join(base, 'codex') };
  const project = path.join(dirs.claudeHome, 'projects', claudeDirName(root));
  fs.mkdirSync(project, { recursive: true });
  const line = (sessionId: string, at: string, text: string) =>
    JSON.stringify({ type: 'user', sessionId, cwd: root, timestamp: at, message: { role: 'user', content: text } });
  const old = path.join(project, 'past.jsonl');
  fs.writeFileSync(old, `${line('past', '2026-09-01T10:00:00.000Z', 'Speed up the nightly report job')}\n`);
  const t = new Date(Date.now() - 60 * 24 * 3600_000);
  fs.utimesSync(old, t, t);
  const store = new AgentStore(root, path.join(base, 'db', 'yamori.db'));
  const watch = new AgentWatch({
    root,
    dirs,
    store,
    worktrees: async () => [root],
    watcher: { watch: () => ({ dispose() {} }) },
    pollMs: 60_000,
    indexHistory: true,
  });
  const seen: AgentWatchEvent[] = [];
  watch.onEvent((one) => seen.push(one));
  await watch.start();
  assert.deepEqual(
    seen.filter((one) => one.type === 'index').map((one) => (one.type === 'index' ? [one.done, one.total] : [])),
    [
      [0, 1],
      [1, 1],
    ],
  );
  assert.ok(!seen.some((one) => one.type === 'events'), 'an old log is not announced as new events');
  const last = seen.filter((one) => one.type === 'index').at(-1);
  assert.equal(
    last?.type === 'index' ? last.sessionId : undefined,
    'past',
    'each read log says its session (the gecko reads where it worked)',
  );
  assert.deepEqual(ids(watch.searchSessions('nightly report')), ['past']);
  assert.deepEqual(watch.indexProgress(), { done: 1, total: 1 });
  watch.stop();
  // A second start reads nothing again.
  const again = new AgentWatch({
    root,
    dirs,
    store,
    worktrees: async () => [root],
    watcher: { watch: () => ({ dispose() {} }) },
    pollMs: 60_000,
    indexHistory: true,
  });
  const later: AgentWatchEvent[] = [];
  again.onEvent((one) => later.push(one));
  await again.start();
  assert.deepEqual(
    later.filter((one) => one.type === 'index').map((one) => (one.type === 'index' ? one.total : -1)),
    [0],
  );
  again.stop();
  store.close();
});
