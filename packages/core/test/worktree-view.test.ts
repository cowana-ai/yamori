// biome-ignore-all lint/suspicious/noExplicitAny: messages to the page, checked here field by field.
// The worktrees on the map (agentwatch/worktree-view.ts through link.ts): the list, one's
// facts for its card, as both hosts post them. Nothing here sends anything to an agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { agentLink } from '../src/agentwatch/link.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import { dbStepMap } from '../src/history/stepmap.ts';
import { appendHandoff } from '../src/project/worktrees.ts';
import { dbPath, openStageDb } from '../src/stages/db.ts';
import { saveSession, type WorktreeRepo, worktreeRepo } from './helpers/worktree-repo.ts';

function link(repo: WorktreeRepo, host: object = {}) {
  const posted: { type: string; payload: any }[] = [];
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
    ...host,
  });
  const ask = async (value: object) => {
    await made.request(value);
    return posted.at(-1)?.payload;
  };
  return { ask, close: () => store.close() };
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

test('a review: what changed by place, drift, overlaps and the session log; nothing to send', async () => {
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
    assert.equal(review.message, undefined);
    assert.equal(review.route, undefined);
    assert.equal(
      await page.ask({ type: 'map/worktreeSend', req: 9, name: 'students', text: 'Hi' }),
      review,
      'not a request any more',
    );
    assert.match((await page.ask({ type: 'map/worktreeReview', req: 6, name: 'nope' })).error, /gone/);
  } finally {
    page.close();
    repo.done();
  }
});

test('its agent’s own task list comes with the list, and the plan it wrote with its facts', async () => {
  const repo = worktreeRepo();
  work(repo);
  const log = path.join(repo.base, 'work-session.jsonl');
  const use = (name: string, input: object) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-01T09:00:00Z',
      message: { content: [{ type: 'tool_use', id: name, name, input }] },
    });
  fs.writeFileSync(
    log,
    `${[
      use('ExitPlanMode', { plan: '# Student price\n1. Change src/price.ts' }),
      use('TodoWrite', {
        todos: [
          { content: 'Add the student rate', status: 'completed' },
          { content: 'Run the tests', status: 'in_progress' },
        ],
      }),
    ].join('\n')}\n`,
  );
  const page = link(repo);
  try {
    const raw = new AgentStore(repo.root, dbPath(repo.root));
    raw.db.prepare('UPDATE agent_sessions SET log_path = ? WHERE id = ?').run(log, 'work-session');
    raw.close();
    const list = await page.ask({ type: 'map/worktrees', req: 1 });
    const students = list.worktrees.find((one: any) => one.name === 'students');
    assert.deepEqual(
      [students.plan.agent, students.plan.session, students.plan.written, students.plan.text],
      ['claude', 'work-session', true, undefined],
    );
    assert.deepEqual(
      students.plan.steps.map((step: any) => [step.text, step.status]),
      [
        ['Add the student rate', 'done'],
        ['Run the tests', 'now'],
      ],
    );
    assert.ok(students.forkedAt > 0);
    // Git's own answer: the two rewrite the same lines, and both still merge into main.
    assert.deepEqual(list.merges, [{ worktrees: ['shop-cheaper', 'students'], clean: false, files: ['src/price.ts'] }]);
    assert.deepEqual(students.lands, { base: 'main', behind: 0, clean: true, files: [] });
    assert.equal(list.worktrees.find((one: any) => one.name === 'shop-cheaper').plan, undefined, 'nobody worked there');
    const review = await page.ask({ type: 'map/worktreeReview', req: 2, name: 'students' });
    assert.match(review.plan.text, /^# Student price/);
    assert.equal(review.plan.steps.length, 2);
  } finally {
    page.close();
    repo.done();
  }
});

test('Orca’s live states come with the list for a worktree it manages, and Open in Orca asks only Orca', async () => {
  const repo = worktreeRepo();
  work(repo);
  const opened: string[] = [];
  const orca = {
    worktrees: async () =>
      new Map([
        [
          fs.realpathSync.native(repo.students),
          {
            path: repo.students,
            name: 'Students',
            agents: [{ agent: 'claude', state: 'working', since: 5, asked: 'Student price', live: true }],
          },
        ],
      ]),
    open: async (folder: string) => (opened.push(folder), { ok: true, notice: 'Opened Students in Orca.' }),
  };
  const page = link(repo, { orca });
  const locked = link(repo, { orca, trusted: () => false });
  try {
    const list = await page.ask({ type: 'map/worktrees', req: 1 });
    assert.deepEqual(list.worktrees.find((one: any) => one.name === 'students').orca, {
      name: 'Students',
      agents: [{ agent: 'claude', state: 'working', since: 5, asked: 'Student price', live: true }],
    });
    assert.equal(list.worktrees.find((one: any) => one.name === 'shop-cheaper').orca, undefined, 'not one of Orca’s');
    assert.deepEqual(await page.ask({ type: 'map/worktreeOrca', req: 2, name: 'students' }), {
      req: 2,
      name: 'students',
      ok: true,
      notice: 'Opened Students in Orca.',
    });
    assert.deepEqual(opened, [repo.students]);
    assert.equal((await page.ask({ type: 'map/worktreeOrca', req: 3, name: 'nobody' })).ok, false);
    await locked.ask({ type: 'map/worktrees', req: 4 });
    assert.match(
      (await locked.ask({ type: 'map/worktreeOrca', req: 5, name: 'students' })).notice,
      /^Trust this workspace/,
    );
    assert.equal(opened.length, 1, 'nothing opens in Restricted Mode');
  } finally {
    page.close();
    locked.close();
    repo.done();
  }
});

test('a worktree’s thread, and all of them in one, newest last', async () => {
  const repo = worktreeRepo();
  work(repo);
  appendHandoff(repo.root, {
    kind: 'task_brief',
    id: 'b1',
    at: Date.now() - 2 * 3600_000,
    by: 'Grok',
    worktree: 'students',
    task: 'Student price',
  });
  const orca = {
    worktrees: async () =>
      new Map([
        [
          fs.realpathSync.native(repo.students),
          {
            path: repo.students,
            name: 'students',
            agents: [{ agent: 'claude', state: 'working', since: 5, live: true }],
          },
        ],
      ]),
    mail: async () => [
      {
        at: Date.now() + 3_600_000,
        from: { name: 'grok', agent: 'grok' },
        to: { name: 'claude', agent: 'claude', path: repo.students },
        text: 'How far are you?',
        type: 'question',
      },
    ],
    open: async () => ({ ok: true, notice: '' }),
  };
  const page = link(repo, { orca });
  try {
    const one = await page.ask({ type: 'map/worktreeThread', req: 1, name: 'students' });
    assert.deepEqual(
      one.messages.map((message: any) => [message.kind, message.fromName]),
      [
        ['brief', 'Grok'],
        ['asked', 'You'],
        ['tests', 'Claude Code'],
        ['did', 'Claude Code'],
        ['mail', 'Grok'],
      ],
    );
    assert.deepEqual([one.earlier, one.live], [0, [{ worktree: 'students', agent: 'claude', state: 'working' }]]);
    assert.equal(one.messages[3].text, 'Changed Shop › Work out the price');
    const all = await page.ask({ type: 'map/worktreeThread', req: 2, name: '*' });
    assert.deepEqual(
      [...new Set(all.messages.map((message: any) => message.worktree))],
      ['students'],
      'nobody worked in the other',
    );
    assert.match((await page.ask({ type: 'map/worktreeThread', req: 3, name: 'nobody' })).error, /gone/);
  } finally {
    page.close();
    repo.done();
  }
});
