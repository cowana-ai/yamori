// biome-ignore-all lint/suspicious/noExplicitAny: Orca's JSON, made up here in its shape.
// Orca's live agent states (agentwatch/orca.ts): read only while Orca runs, by path, with what each
// agent was asked made safe; and "open" asked only for a worktree Orca has.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOrca } from '../src/agentwatch/orca.ts';

const answer = (result: object) => ({ code: 0, out: JSON.stringify({ id: 'x', ok: true, result }) });
const PS = {
  worktrees: [
    {
      path: '/w/shop-students',
      hostId: 'local',
      displayName: 'students',
      agents: [
        {
          agentType: 'claude',
          state: 'working',
          stateStartedAt: 1000,
          prompt: 'Student price, key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          hasLivePty: true,
        },
        { agentType: 'codex', state: 'needs_input', stateStartedAt: 2000, taskTitle: 'Review   it', hasLivePty: false },
        { agentType: 'grok', state: 'done', interrupted: true },
      ],
    },
    { path: '/w/elsewhere', hostId: 'devbox', displayName: 'far', agents: [] },
    { path: '/w/old', hostId: 'local', displayName: 'old', isArchived: true, agents: [] },
  ],
};

test('Orca’s worktrees by path: each agent’s state in plain words, and nothing from other computers', async () => {
  const calls: string[][] = [];
  let clock = 0;
  const orca = createOrca({
    now: () => clock,
    run: async (args) => {
      calls.push(args);
      return args[0] === 'status' ? answer({ app: { running: true }, runtime: { reachable: true } }) : answer(PS);
    },
  });
  const found = await orca.worktrees();
  assert.deepEqual([...(found?.keys() ?? [])], ['/w/shop-students']);
  const students = found?.get('/w/shop-students');
  assert.equal(students?.name, 'students');
  assert.deepEqual(
    students?.agents.map((one) => [one.agent, one.state, one.since, one.live]),
    [
      ['claude', 'working', 1000, true],
      ['codex', 'waiting', 2000, false],
      ['grok', 'stopped', 0, true],
    ],
  );
  assert.doesNotMatch(students?.agents[0]?.asked ?? '', /sk-ant-api03-A/, 'a key in a prompt is not passed on');
  assert.equal(students?.agents[1]?.asked, 'Review it');
  // Asked again only after a few seconds.
  await orca.worktrees();
  assert.equal(calls.length, 2);
  clock = 60_000;
  await orca.worktrees();
  assert.deepEqual(calls.at(-1)?.slice(0, 3), ['worktree', 'ps', '--json']);
  assert.equal(calls.length, 4);
  // Open: only what Orca has, by the path Orca gave.
  assert.deepEqual(await orca.open('/w/shop-students'), { ok: true, notice: 'Opened students in Orca.' });
  assert.deepEqual(calls.at(-1), ['worktree', 'activate', '--worktree', 'path:/w/shop-students', '--json']);
  assert.equal((await orca.open('/w/nobody')).ok, false);
  assert.equal(calls.filter((args) => args[1] === 'activate').length, 1);
});

test('Orca closed, missing or not looked for: nothing to add, and nothing is started', async () => {
  const calls: string[][] = [];
  const closed = createOrca({
    run: async (args) => (calls.push(args), answer({ app: { running: false }, runtime: { reachable: false } })),
  });
  assert.equal(await closed.worktrees(), undefined);
  assert.deepEqual(calls, [['status', '--json']], 'only its status was asked');
  assert.equal((await closed.open('/w/shop-students')).ok, false);
  assert.equal(await createOrca({ run: async () => ({ code: 1, out: '' }) }).worktrees(), undefined);
  assert.equal(await createOrca({ run: async () => ({ code: 0, out: 'not json' }) }).worktrees(), undefined);
  const never = createOrca({ bin: '', run: async () => assert.fail('never run') });
  assert.equal(await never.worktrees(), undefined);
  assert.equal((await never.open('/w/x')).ok, false);
  assert.equal(await createOrca({ bin: '/nowhere/orca-is-not-here' }).worktrees(), undefined);
});
