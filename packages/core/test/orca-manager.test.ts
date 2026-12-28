// biome-ignore-all lint/suspicious/noExplicitAny: Orca's JSON, made up here in its shape.
// The manager of two jobs (agentwatch/orca-manager.ts): who gave both out, found from what Orca records,
// only while its chat is open, and never an agent that does one of the two. Nothing is started.
import assert from 'node:assert/strict';
import test from 'node:test';
import { orcaManagers } from '../src/agentwatch/orca-manager.ts';

type World = {
  running?: boolean;
  // task, run, checkout, who gave it out, who took it.
  tasks: [string, string, string, string, string][];
  // The open agents: a chat or a terminal, and where it sits.
  open: Record<string, { kind?: string; at?: string; hostId?: string }>;
  send?: (args: string[]) => object;
  said?: object[];
  wait?: string;
};
const good = (result: object) => ({ code: 0, out: JSON.stringify({ ok: true, result }) });
const bad = (code: string, data: object = {}) => ({
  code: 1,
  out: JSON.stringify({ ok: false, error: { code, data } }),
});
function orca(world: World) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const [one, two] = args;
    if (one === 'status') return good({ app: { running: world.running !== false }, runtime: { reachable: true } });
    if (two === 'worker-list')
      return good({
        workers: world.tasks.map(([taskId, runId, path]) => ({
          taskId,
          runId,
          dispatchId: `d-${taskId}`,
          projection: { workspace: { id: `repo::${path}` }, host: { kind: 'local' } },
        })),
      });
    if (two === 'dispatch-show') {
      const task = world.tasks.find(([id]) => id === args[3]);
      return good({ dispatch: { creator_orca_session_id: task?.[3], assignee_orca_session_id: task?.[4] } });
    }
    if (two === 'show') {
      const agent = world.open[String(args[2]).replace('orca_session_id:', '')];
      return good({
        places: agent
          ? [
              {
                kind: agent.kind ?? 'chat',
                hostId: agent.hostId ?? 'local',
                worktreeId: `repo::${agent.at ?? '/w/main'}`,
              },
            ]
          : [],
      });
    }
    if (two === 'send') return world.send?.(args) as any;
    if (two === 'read') return good({ entries: world.said ?? [] });
    if (two === 'wait') return { ...good({ status: world.wait }), code: world.wait === 'done' ? 0 : 2 };
    return bad('unknown');
  };
  return { calls, managers: orcaManagers({ run: run as any }) };
}
const JOBS: [string, string] = ['/w/a', '/w/b'];
const BOTH: World['tasks'] = [
  ['t2', 'r1', '/w/b', 'boss', 'agent-b'],
  ['t1', 'r1', '/w/a', 'boss', 'agent-a'],
];

test('the manager is who gave both jobs out, when its chat is open', async () => {
  const who = async (world: World) => (await orca(world).managers.of(JOBS))?.id;
  const open = { boss: {}, 'agent-a': { at: '/w/a' }, 'agent-b': { at: '/w/b' } };
  assert.equal(await who({ tasks: BOTH, open }), 'boss');
  assert.equal(await who({ tasks: BOTH, open: { 'agent-a': {}, 'agent-b': {} } }), undefined, 'its chat is closed');
  assert.equal(
    await who({ tasks: BOTH, open: { boss: { kind: 'terminal' } } }),
    undefined,
    'no terminal is typed into',
  );
  assert.equal(await who({ tasks: BOTH, open: { boss: { hostId: 'far' } } }), undefined, 'on another computer');
  // Two jobs of two runs have nobody over both, and one that nobody gave out neither.
  const apart: World['tasks'] = [BOTH[0]!, ['t1', 'r2', '/w/a', 'other', 'agent-a']];
  assert.equal(await who({ tasks: apart, open: { ...open, other: {} } }), undefined);
  assert.equal(await who({ tasks: [BOTH[0]!], open }), undefined);
  // An agent of one of the two that handed the other out is not over them.
  const own: World['tasks'] = [BOTH[1]!, ['t3', 'r1', '/w/b', 'agent-a', 'agent-b']];
  assert.equal(await who({ tasks: own, open }), 'boss');
  assert.equal(await who({ tasks: own, open: { 'agent-a': {} } }), undefined);
  assert.equal(await who({ tasks: BOTH, open: { boss: { at: '/w/a' } } }), undefined, 'it works in one of them');
});

test('with Orca closed or not there nobody is found, and it is asked nothing more', async () => {
  const closed = orca({ running: false, tasks: BOTH, open: { boss: {} } });
  assert.equal(await closed.managers.of(JOBS), undefined);
  assert.deepEqual(closed.calls, [['status', '--json']]);
  assert.equal(await orcaManagers({ run: async () => ({ code: 1, out: '' }) }).of(JOBS), undefined);
  assert.equal(await orcaManagers({ bin: '' }).of(JOBS), undefined, 'told never to look');
});

test('a message is handed to its chat; what is not known to have failed is never called unsent', async () => {
  const world: World = { tasks: BOTH, open: { boss: {} } };
  const { calls, managers } = orca(world);
  const tell = async (answer: object, again?: string) => {
    world.send = () => answer;
    return managers.tell('boss', 'Two jobs clash', again);
  };
  assert.deepEqual(await tell(good({ status: 'accepted', receipt: { requestId: 'q1' } })), {
    told: true,
    request: 'q1',
  });
  assert.deepEqual(calls.at(-1), [
    'agent',
    'send',
    '--id',
    'orca_session_id:boss',
    '--text',
    'Two jobs clash',
    '--json',
  ]);
  assert.deepEqual(await tell(bad('agent_unknown')), { told: false }, 'refused: nothing was sent');
  assert.deepEqual(await tell(bad('runtime_timeout', { orchestrationRequestId: 'q2' })), {
    told: false,
    lost: true,
    unsure: 'q2',
  });
  assert.deepEqual(await tell(bad('runtime_unavailable')), { told: false, lost: true });
  assert.deepEqual(await tell({ code: 1, out: '' }), { told: false, lost: true }, 'cut off');
  assert.deepEqual(
    await tell(bad('receipt_gone'), 'q2'),
    { told: false, lost: true, unsure: 'q2' },
    'a refused replay says nothing of the first',
  );
  assert.deepEqual(calls.at(-1)?.slice(-2), ['--retry-request', 'q2']);
  assert.ok(
    !calls.some((args) => args.includes('--now') || args[0] === 'terminal'),
    'it waits its turn, and no terminal is used',
  );
});

test('what the manager said, and whether its turn is over', async () => {
  const world: World = {
    tasks: [],
    open: {},
    wait: 'done',
    said: [
      { kind: 'message', role: 'user', text: 'asked' },
      { kind: 'tool', name: 'read' },
      { kind: 'message', role: 'assistant', text: 'the plan' },
    ],
  };
  const { managers } = orca(world);
  assert.deepEqual(await managers.heard('boss'), ['the plan']);
  assert.equal(await managers.over('q'), true);
  world.wait = 'timed_out';
  assert.equal(await managers.over('q'), false);
  world.wait = 'unproven';
  assert.equal(await managers.over('q'), undefined);
});
