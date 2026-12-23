// biome-ignore-all lint/suspicious/noExplicitAny: messages to the page, checked here field by field.
// The worktrees on the map (agentwatch/worktree-view.ts through link.ts): the list, one's
// review, and a follow-up to its agent, as both hosts post them.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { agentLink } from '../src/agentwatch/link.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import { dbStepMap } from '../src/history/stepmap.ts';
import { appendHandoff, readHandoffs } from '../src/project/worktrees.ts';
import { dbPath, openStageDb } from '../src/stages/db.ts';
import { saveSession, type WorktreeRepo, worktreeRepo } from './helpers/worktree-repo.ts';

function link(repo: WorktreeRepo, host: object = {}, live?: string) {
  const posted: { type: string; payload: any }[] = [];
  const typed: string[] = [];
  const store = new AgentStore(repo.root, dbPath(repo.root));
  const db: any = openStageDb(dbPath(repo.root), { source: 'cli' });
  const made = agentLink({
    root: repo.root,
    entry: () => ({ root: { fsPath: repo.root } }),
    watch: { sessions: () => store.sessions(), events: () => [], sentences: () => [], database: () => store.db } as any,
    map: {
      agents: () => {},
      stepMap: () => dbStepMap(db, async () => ({})),
      sessionsPost: (_entry, type, payload) => posted.push({ type, payload }),
    },
    ...(live ? { live: { id: () => live, type: async (_entry: any, text: string) => !!typed.push(text) } } : {}),
    ...host,
  });
  const ask = async (value: object) => {
    await made.request(value);
    return posted.at(-1)?.payload;
  };
  return { ask, typed, close: () => store.close() };
}
const work = (repo: WorktreeRepo, state = 'done') =>
  saveSession(repo.root, {
    id: 'work-session',
    cwd: repo.students,
    at: Date.now() - 60_000,
    events: [
      { kind: 'prompt', text: 'Student price' },
      { kind: 'run', cmd: 'npm test', exit: 1, isTest: true },
      { kind: 'edit', file: 'src/price.ts', hunks: [] },
      ...(state === 'live' ? [{ kind: 'note' as const, text: 'still working' }] : []),
    ],
  });

test('the list: active worktrees with their stages, sessions, brief, drift and overlaps; unchanged, only its tag', async () => {
  const repo = worktreeRepo();
  work(repo);
  appendHandoff(repo.root, {
    kind: 'task_brief',
    id: 'b1',
    at: Date.now(),
    by: 'Grok',
    worktree: 'students',
    path: repo.students,
    task: 'Student price',
    files: ['src/mail.ts'],
  });
  const page = link(repo);
  try {
    const list = await page.ask({ type: 'map/worktrees', req: 3 });
    assert.equal(list.req, 3);
    assert.equal(list.total, 3);
    assert.deepEqual(
      list.worktrees.map((one: any) => [
        one.name,
        one.branch,
        one.changed,
        one.uncommitted,
        one.sessions.map((session: any) => session.id),
      ]),
      [
        ['shop-cheaper', 'feat/cheaper', 1, 0, []],
        ['students', 'feat/students', 2, 2, ['work-session']],
      ],
      'the main checkout changes nothing: not listed',
    );
    const students = list.worktrees[1];
    assert.deepEqual(students.outside, [{ part: 'shop', stage: 'pricing' }]);
    assert.equal(students.brief.by, 'Grok');
    assert.deepEqual(
      list.overlaps.map((one: any) => [one.file, one.worktrees]),
      [['src/price.ts', ['shop-cheaper', 'students']]],
    );
    assert.deepEqual(
      list.handoffs.map((one: any) => [one.kind, one.worktree, one.by]),
      [['task_brief', 'students', 'Grok']],
    );
    assert.ok(!JSON.stringify(list).includes(repo.base), 'no folder of this computer is sent');
    assert.deepEqual(await page.ask({ type: 'map/worktrees', req: 4, tag: list.tag }), {
      req: 4,
      tag: list.tag,
      same: true,
    });
  } finally {
    page.close();
    repo.done();
  }
});

test('a review: what changed by place, drift, overlaps, the session log, and a follow-up to edit', async () => {
  const repo = worktreeRepo();
  work(repo);
  appendHandoff(repo.root, {
    kind: 'task_brief',
    id: 'b1',
    at: Date.now(),
    by: 'Grok',
    worktree: 'students',
    task: 'Student price',
    files: ['src/price.ts'],
  });
  const page = link(repo);
  try {
    const review = await page.ask({ type: 'map/worktreeReview', req: 5, name: 'students' });
    assert.deepEqual(
      review.changed.map((one: any) => [one.name, one.state, one.place?.label]),
      [
        ['withDiscount', 'changed', 'Shop › Work out the price'],
        ['isStudent', 'new', undefined],
      ],
    );
    assert.deepEqual(
      review.drift.map((one: any) => one.file),
      ['src/students.ts'],
    );
    assert.deepEqual(review.overlaps[0].with, [{ name: 'shop-cheaper', branch: 'feat/cheaper' }]);
    assert.deepEqual([review.sessions[0].agentName, review.sessions[0].tests.exit], ['Claude Code', 1]);
    assert.equal(
      review.message,
      'You changed src/students.ts, outside what you were asked (“Student price”).\nsrc/price.ts is also being changed in shop-cheaper.\nThe last test run failed: npm test',
    );
    assert.equal(review.route.how, 'copy', 'no CLI here to resume it with');
    assert.match((await page.ask({ type: 'map/worktreeReview', req: 6, name: 'nope' })).error, /gone/);
  } finally {
    page.close();
    repo.done();
  }
});

test('send: into the running session, or resumed in a terminal in that worktree, or the command to run; logged only when sent', async () => {
  const repo = worktreeRepo();
  work(repo);
  const follow = () => readHandoffs(repo.root).filter((one) => one.kind === 'follow_up');
  const send = { type: 'map/worktreeSend', req: 7, name: 'students', text: "Keep to the brief, it's the price only" };
  const pages: ReturnType<typeof link>[] = [];
  const open = (...args: [object?, string?]) => {
    const page = link(repo, ...args);
    pages.push(page);
    return page;
  };
  try {
    const cli = { cli: async () => '/bin/claude' };
    const browser = await open(cli).ask(send);
    assert.equal(browser.ok, false);
    assert.match(
      browser.command,
      /^cd '.*students' && .*--resume work-session 'Keep to the brief, it'\\''s the price only'$/,
    );
    assert.equal(follow().length, 0, 'not sent yet');
    const ran: string[][] = [];
    const editor = await open({ ...cli, terminal: (...args: string[]) => ran.push(args) }).ask(send);
    assert.equal(editor.ok, true);
    assert.equal(ran[0]?.[0], repo.students, 'in the worker’s own worktree');
    assert.match(ran[0]?.[1] ?? '', /--resume work-session/);
    assert.deepEqual(
      follow().map((one) => [one.by, one.worktree, one.task]),
      [['You', 'students', send.text]],
    );
    const closed = await open({
      ...cli,
      trusted: () => false,
      terminal: () => assert.fail('nothing runs in Restricted Mode'),
    }).ask(send);
    assert.match(closed.notice, /Trust this workspace/);
    assert.match((await open().ask({ ...send, name: 'shop-cheaper' })).notice, /No agent session is on record/);
    assert.match((await open().ask({ ...send, text: '  ' })).notice, /Write what to send/);
  } finally {
    for (const page of pages) page.close();
    repo.done();
  }
});

test('send types into a session still running in Yamori’s terminal', async () => {
  const repo = worktreeRepo();
  work(repo);
  const store = new AgentStore(repo.root, dbPath(repo.root));
  store.db.prepare("UPDATE agent_sessions SET state = 'live'").run();
  store.close();
  const page = link(repo, {}, 'work-session');
  try {
    const sent = await page.ask({
      type: 'map/worktreeSend',
      req: 1,
      name: path.basename(repo.students),
      text: 'One\nTwo',
    });
    assert.equal(sent.ok, true);
    assert.deepEqual(page.typed, ['One Two'], 'one line: a newline would send the first part alone');
  } finally {
    page.close();
    repo.done();
  }
});
