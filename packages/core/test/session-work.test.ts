// biome-ignore-all lint/suspicious/noExplicitAny: messages to the page, checked here field by field.
// A session belongs to the checkout whose files it changed (agentwatch/session-work.ts), not to the
// folder it was started in: from an agent's own log to the conversation a feature's card shows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { agentLink } from '../src/agentwatch/link.ts';
import { claudeDirName } from '../src/agentwatch/paths.ts';
import { AgentWatch } from '../src/agentwatch/service.ts';
import { sessionWork } from '../src/agentwatch/session-work.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import { sessionsBy } from '../src/project/worktrees.ts';
import { dbPath } from '../src/stages/db.ts';
import { saveSession, type WorktreeRepo, worktreeRepo, write } from './helpers/worktree-repo.ts';

const MIN = 60_000;
// A Claude Code log of a session started in the main checkout.
function logOf(repo: WorktreeRepo, id: string, start: number, rows: (string | object)[][], child?: string) {
  const dir = path.join(repo.base, 'claude', 'projects', claudeDirName(repo.root), ...(child ? [id, 'subagents'] : []));
  fs.mkdirSync(dir, { recursive: true });
  const record = (type: string, minute: number, content: unknown, extra: object = {}) =>
    JSON.stringify({
      type,
      sessionId: id,
      cwd: repo.root,
      gitBranch: 'main',
      timestamp: new Date(start + minute * MIN).toISOString(),
      message: { role: type, content },
      ...extra,
    });
  const out = rows.flatMap(([kind, value], minute) => {
    if (kind === 'you') return [record('user', minute, value)];
    if (kind === 'claude') return [record('assistant', minute, [{ type: 'text', text: value }])];
    const input =
      kind === 'fetch' ? { url: value } : { file_path: value, old_string: 'a', new_string: 'b', content: 'b' };
    const call = `${id}-${child ?? ''}${minute}`;
    return [
      record('assistant', minute, [
        { type: 'tool_use', id: call, name: kind === 'fetch' ? 'WebFetch' : 'Write', input },
      ]),
      record('user', minute, [{ type: 'tool_result', tool_use_id: call, content: 'ok' }]),
    ];
  });
  const file = path.join(dir, `${child ?? id}.jsonl`);
  fs.writeFileSync(file, `${out.join('\n')}\n`);
  // Over an hour ago: the work is done.
  fs.utimesSync(file, start / 1000 + rows.length * 60, start / 1000 + rows.length * 60);
}
async function opened(repo: WorktreeRepo) {
  const watch = new AgentWatch({
    root: repo.root,
    agents: ['claude'],
    dirs: { claudeHome: path.join(repo.base, 'claude'), codexHome: path.join(repo.base, 'codex') },
    watcher: { watch: () => ({ dispose() {} }) },
    pollMs: 1_000_000,
  });
  await watch.start();
  const posted: any[] = [];
  const link = agentLink({
    root: repo.root,
    entry: () => ({ root: { fsPath: repo.root } }),
    watch: watch as any,
    map: {
      agents: () => {},
      stepMap: () => undefined,
      sessionsPost: (_entry: any, _type: any, payload: any) => posted.push(payload),
    } as any,
    orca: { worktrees: async () => undefined, mail: async () => undefined } as any,
  });
  const ask = async (type: string, name?: string) => {
    await link.request({ type: `map/${type}`, req: 1, name });
    return posted.at(-1);
  };
  const said = async (name: string) => (await ask('worktreeThread', name)).messages.map((one: any) => one.text);
  return { watch, ask, said };
}

test('a session started in one folder that changed another checkout: its conversation is that checkout’s', async () => {
  const repo = worktreeRepo();
  // Something changed in the main checkout too, so it is a feature of its own.
  write(repo.root, 'notes.md', 'To do\n');
  const start = Date.now() - 120 * MIN;
  const [price, mail] = [path.join(repo.students, 'src/price.ts'), path.join(repo.students, 'src/mail.ts')];
  logOf(repo, 'work', start, [
    ['you', 'Give students 15% off'],
    ['claude', 'I will start with the price.'],
    ['write', price],
    ['write', mail],
    // Its own settings, in the main checkout: no work on the project.
    ['write', path.join(repo.root, '.claude/launch.json')],
    ['claude', 'Students now get 15% off.'],
    ['you', 'does it work well?'],
    ['claude', 'Yes, all tests pass.'],
  ]);
  // A helper that only fetched pages: part of the same work, never a conversation of its own.
  logOf(
    repo,
    'work',
    start,
    [
      ['you', 'Read the page on discounts'],
      ['fetch', 'https://example.com'],
      ['claude', 'The page says 15%.'],
    ],
    'agent-1',
  );
  logOf(repo, 'talk', start + 60 * MIN, [
    ['you', 'hey'],
    ['claude', 'Hi! What shall we do?'],
  ]);
  try {
    let page = await opened(repo);
    const list = await page.ask('worktrees');
    const of = (name: string) => list.worktrees.find((one: any) => one.name === name);
    assert.deepEqual(
      of('students').sessions.map((one: any) => one.id),
      ['work'],
    );
    assert.deepEqual(of('students').who, { agent: 'claude', state: 'done' }, 'who was on it, and that it is over');
    assert.equal(of('students').asked, 'Give students 15% off');
    assert.deepEqual(
      of('shop').sessions.map((one: any) => one.id),
      ['talk'],
    );
    const whole = [
      'Give students 15% off',
      'I will start with the price.',
      'Students now get 15% off.',
      'does it work well?',
      'Yes, all tests pass.',
    ];
    assert.deepEqual(await page.said('students'), whole);
    assert.deepEqual(await page.said('shop'), ['hey', 'Hi! What shall we do?'], 'main keeps its own');
    assert.ok(!JSON.stringify(list).includes(repo.base));
    page.watch.stop();

    // A database an older Yamori filled does not say where the edits were: the log does, read once more.
    const store = new AgentStore(repo.root, dbPath(repo.root));
    store.db.exec('DELETE FROM agent_places; UPDATE agent_sessions SET placed = 0');
    const events = store.eventCount('work');
    store.close();
    page = await opened(repo);
    assert.deepEqual(await page.said('students'), whole);
    assert.deepEqual(await page.said('shop'), ['hey', 'Hi! What shall we do?']);
    assert.equal(page.watch.store?.eventCount('work'), events, 'nothing else on record changed');
    assert.deepEqual(page.watch.store?.unplacedLogs(), []);
    page.watch.stop();
  } finally {
    repo.done();
  }
});

test('a session that changed several checkouts: each has the part of the conversation that was about it', async () => {
  const repo = worktreeRepo();
  const start = Date.now() - 120 * MIN;
  logOf(repo, 'both', start, [
    ['you', 'What do we charge?'],
    ['claude', '20 a month.'],
    ['you', 'Make yearly plans cheaper'],
    ['write', path.join(repo.cheaper, 'src/price.ts')],
    ['claude', 'Yearly plans cost less now.'],
    ['you', 'thanks'],
    ['you', 'Now a student price'],
    ['write', path.join(repo.students, 'src/price.ts')],
    ['write', path.join(repo.students, 'src/mail.ts')],
    ['claude', 'Students pay less now.'],
  ]);
  // Its checkout is gone, though it was inside the main one: not work on main.
  logOf(repo, 'gone', start, [
    ['you', 'Try blue buttons'],
    ['write', path.join(repo.root, '.claude/worktrees/blue/src/a.ts')],
  ]);
  write(repo.root, 'notes.md', 'To do\n');
  try {
    const page = await opened(repo);
    const list = await page.ask('worktrees');
    // The talk before the first change led to it, and an answer to nothing new goes with what came before.
    assert.deepEqual(await page.said('shop-cheaper'), [
      'What do we charge?',
      '20 a month.',
      'Make yearly plans cheaper',
      'Yearly plans cost less now.',
      'thanks',
    ]);
    assert.deepEqual(await page.said('students'), ['Now a student price', 'Students pay less now.']);
    assert.deepEqual(list.worktrees.find((one: any) => one.name === 'shop').sessions, []);
    page.watch.stop();
  } finally {
    repo.done();
  }
});

test('where a session worked: turn by turn, and not by a file touched on the way', () => {
  const repo = worktreeRepo();
  try {
    const edit = (checkout: string) => ({ kind: 'edit' as const, file: 'src/price.ts', hunks: [], checkout });
    const ask = { kind: 'prompt' as const, text: 'go on' };
    saveSession(repo.root, {
      id: 's',
      cwd: repo.root,
      at: 1_000_000,
      events: [
        ask,
        edit('/w/a'),
        ask,
        ...Array.from({ length: 5 }, () => edit('/w/b')),
        edit('/w/a'),
        ask,
        { ...ask, id: 's~helper:0' },
      ],
    });
    saveSession(repo.root, { id: 'quiet', cwd: repo.root, at: 1_000_000, events: [ask] });
    const store = new AgentStore(repo.root, dbPath(repo.root));
    const work = sessionWork(store.db, 's');
    assert.deepEqual(work, [
      { checkout: '/w/a', spans: [[0, 1_002_000]] },
      { checkout: '/w/b', spans: [[1_002_000, Number.POSITIVE_INFINITY]] },
    ]);
    assert.equal(sessionWork(store.db, 'quiet'), undefined, 'it changed nothing: where it started');
    store.close();
    const row = {
      id: 's',
      agent: 'claude',
      cwd: '/w',
      title: 'go on',
      startedAt: 1_000_000,
      lastEventAt: 1_009_000,
      state: 'live',
    };
    const [main, a, b] = [{ path: '/w' }, { path: '/w/a' }, { path: '/w/b' }];
    const by = sessionsBy(
      [main, a, b],
      [
        { ...row, ...(work ? { work } : {}) },
        { ...row, id: 'quiet' },
      ],
    );
    assert.deepEqual(
      by.get(main)?.map((one) => one.id),
      ['quiet'],
    );
    assert.deepEqual(
      [by.get(a)?.[0]?.state, by.get(a)?.[0]?.left, by.get(a)?.[0]?.lastEventAt],
      ['done', true, 1_002_000],
      'it went on elsewhere',
    );
    assert.deepEqual(
      [by.get(b)?.[0]?.state, by.get(b)?.[0]?.left, by.get(b)?.[0]?.lastEventAt],
      ['live', undefined, 1_009_000],
    );
  } finally {
    repo.done();
  }
});
