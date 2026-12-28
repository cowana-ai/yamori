// What the person sends from the map to an agent they chose in Orca: who can be chosen
// (agentwatch/orca-agents.ts), the message and the send (stages/send-desk.ts). The Orca here is made up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type OpenAgent, openAgents } from '../src/agentwatch/orca-agents.ts';
import { orcaManagers, type Sent } from '../src/agentwatch/orca-manager.ts';
import { isTransportPrompt } from '../src/project/transport.ts';
import { type About, messageOf, REPLY, SendDesk } from '../src/stages/send-desk.ts';

const good = (result: object) => ({ code: 0, out: JSON.stringify({ ok: true, result }) });
const row = (id: string, over: object = {}) => ({
  orcaSessionId: id,
  kind: 'chat',
  agent: 'claude',
  state: 'done',
  worktreeId: `repo::/w/${id}`,
  workspace: id,
  hostId: 'local',
  title: 'Winter prices',
  updatedAt: 1,
  ...over,
});
const orca = (rows: object[], running = true) => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return args[0] === 'status' ? good({ app: { running }, runtime: { reachable: true } }) : good({ agents: rows });
  };
  return { calls, run };
};

test('the open agents: where each is and how it stands, the latest first, only on this computer', async () => {
  const { run, calls } = orca([
    row('a'),
    row('far', { hostId: 'server' }),
    row('b', { agent: 'codex', state: 'blocked', updatedAt: 5, title: null }),
    row('c', { kind: 'terminal', state: 'working', updatedAt: 3 }),
    row('', {}),
  ]);
  assert.deepEqual(await openAgents({ run }), [
    { id: 'b', agent: 'codex', state: 'waiting', path: '/w/b', place: 'b', at: 5, chat: true },
    {
      id: 'c',
      agent: 'claude',
      state: 'working',
      path: '/w/c',
      place: 'c',
      title: 'Winter prices',
      at: 3,
      chat: false,
    },
    { id: 'a', agent: 'claude', state: 'done', path: '/w/a', place: 'a', title: 'Winter prices', at: 1, chat: true },
  ]);
  assert.deepEqual(calls, [
    ['status', '--json'],
    ['agent', 'list', '--json'],
  ]);
  const closed = orca([row('a')], false);
  assert.equal(await openAgents({ run: closed.run }), undefined);
  assert.deepEqual(closed.calls, [['status', '--json']], 'a closed Orca is asked nothing more, and never started');
  assert.equal(await openAgents({ bin: '' }), undefined, 'told never to look');
});

const about = (over: Partial<About> = {}): About => ({
  features: [
    { name: 'summer', path: '/w/summer' },
    { name: 'winter', path: '/w/winter' },
  ],
  steps: [
    { name: 'summer', file: 'src/price.js', symbol: 'total' },
    { name: 'winter', file: 'src/receipt.js', symbol: 'print' },
  ],
  ...over,
});
const NOTE = 'The receipt is wrong. Tell me what you would do.';
function world(sent: (again?: string) => Sent = () => ({ told: true })) {
  const agent = (id: string, over: Partial<OpenAgent> = {}): OpenAgent => ({
    ...{ id, agent: 'claude', state: 'done', path: `/w/${id}`, place: id, at: 1, chat: true },
    ...over,
  });
  const at = {
    trusted: true,
    open: [
      agent('boss', { title: 'Plan for src/price.js' }),
      agent('winter', { path: '/w/winter/' }),
      agent('shell', { path: '/w/summer', chat: false }),
    ] as OpenAgent[] | undefined,
  };
  const told: { id: string; text: string; again?: string }[] = [];
  const desk = new SendDesk({
    agents: async () => at.open,
    trusted: () => at.trusted,
    tell: async (id, text, again) => {
      told.push({ id, text, ...(again ? { again } : {}) });
      return sent(again);
    },
  });
  return { at, told, desk };
}

test('the choice: who sits in one of the features first, one in a terminal last, and no name of a file', async () => {
  const { at, desk } = world();
  assert.deepEqual(await desk.list(about()), {
    status: 'read',
    agents: [
      { id: 'winter', agent: 'claude', state: 'done', place: 'winter', chat: true, on: 'winter' },
      { id: 'boss', agent: 'claude', state: 'done', place: 'boss', chat: true, title: 'Plan for a file' },
      { id: 'shell', agent: 'claude', state: 'done', place: 'shell', chat: false, on: 'summer' },
    ],
  });
  at.open = undefined;
  assert.deepEqual(await desk.list(about()), { status: 'none' });
  at.trusted = false;
  assert.deepEqual(await desk.list(about()), { status: 'untrusted' });
});

test('the message: the person’s words, then where both sides are and what to look at', () => {
  const clash = {
    names: ['summer', 'winter'] as [string, string],
    paths: ['/w/summer', '/w/winter'] as [string, string],
    parts: ['Prices'],
    files: [{ file: 'src/price.js', how: 'lines' as const, mark: 'm1' }],
  };
  const text = messageOf(about({ clash }), `  ${NOTE}\n`);
  assert.ok(isTransportPrompt(text), 'told apart from what is typed in its chat');
  for (const said of [
    `\n\n${NOTE}\n\n`,
    'summer is in /w/summer\nwinter is in /w/winter',
    '- total in src/price.js (summer)\n- print in src/receipt.js (winter)',
    '- src/price.js: both changed the same lines',
  ])
    assert.ok(text.includes(said), said);
  const one = messageOf({ features: [{ name: 'summer', path: '/w/summer' }] }, 'Run the tests.');
  assert.doesNotMatch(one, /git cannot join|in the code|undefined|\n\n\n/);
  assert.ok(messageOf(about(), 'x'.repeat(9000)).length < 5000, 'never endless');
});

test('sent once to the agent chosen, however often it is pressed; another agent, or other words, is another send', async () => {
  const { told, desk } = world();
  const send = (agent: string, note = NOTE) => desk.send(about(), note, agent);
  assert.deepEqual(await Promise.all([send('boss'), send('boss')]), [{ status: 'sent' }, { status: 'sent' }]);
  assert.deepEqual(await send('boss'), { status: 'sent' });
  assert.deepEqual(
    told.map((one) => [one.id, one.text]),
    [['boss', messageOf(about(), NOTE)]],
  );
  await send('winter');
  await send('boss', 'And the label?');
  assert.deepEqual(
    told.map((one) => one.id),
    ['boss', 'winter', 'boss'],
  );
});

test('nobody is written to who is gone, in a terminal, with nothing to say, or while the folder is not trusted; a refusal can be tried again', async () => {
  const { at, told, desk } = world();
  const send = (agent: string, note = NOTE) => desk.send(about(), note, agent);
  assert.deepEqual(await send('nobody'), { status: 'gone' });
  assert.deepEqual(await send('shell'), { status: 'gone' });
  assert.deepEqual(await send('boss', ' \n'), { status: 'empty' });
  at.trusted = false;
  assert.deepEqual(await send('boss'), { status: 'untrusted' });
  at.trusted = true;
  at.open = undefined;
  assert.deepEqual(await send('boss'), { status: 'gone' });
  assert.equal(told.length, 0);
  let refuse = true;
  const other = world(() => (refuse ? { told: false } : { told: true }));
  assert.deepEqual(await other.desk.send(about(), NOTE, 'boss'), { status: 'failed' });
  refuse = false;
  assert.deepEqual(await other.desk.send(about(), NOTE, 'boss'), { status: 'sent' });
});

test('when it is not known whether it arrived, the same send is asked after again', async () => {
  const { told, desk } = world((again) => (again ? { told: true } : { told: false, lost: true, unsure: 'q1' }));
  assert.deepEqual(await desk.send(about(), NOTE, 'boss'), { status: 'unsure', again: true });
  assert.deepEqual(await desk.send(about(), NOTE, 'boss'), { status: 'sent' });
  assert.deepEqual(
    told.map((one) => one.again),
    [undefined, 'q1'],
  );
  const cut = world(() => ({ told: false, lost: true }));
  assert.deepEqual(await cut.desk.send(about(), NOTE, 'boss'), { status: 'unsure' }, 'nothing to ask after');
});

test('typed in a feature’s chat: exactly those words, only to a chat open there; the same answer can be given twice', async () => {
  const { at, told, desk } = world();
  const here = { features: [{ name: 'winter', path: '/w/winter' }] };
  const words = '  yes\n\n- and src/price.js too ';
  const reply = (id: string, note = words, agent = 'winter') => desk.send(here, note, agent, id);
  assert.deepEqual(await Promise.all([reply('m1'), reply('m1')]), [{ status: 'sent' }, { status: 'sent' }]);
  assert.deepEqual(await reply('m1'), { status: 'sent' });
  assert.deepEqual(told, [{ id: 'winter', text: words }], 'one message, once, as it was typed');
  assert.equal(isTransportPrompt(told[0]?.text), false, 'shown in the chat as what the person said');
  await reply('m2');
  assert.equal(told.length, 2, 'said again');

  assert.deepEqual(await reply('m3', words, 'boss'), { status: 'gone' }, 'a chat open somewhere else');
  assert.deepEqual(await desk.send({ features: [{ name: 'summer', path: '/w/summer' }] }, words, 'shell', 'm4'), {
    status: 'gone',
  });
  assert.deepEqual(await reply('m5', ' \n'), { status: 'empty' });
  assert.deepEqual(await reply('m6', 'x'.repeat(REPLY + 1)), { status: 'long' }, 'never cut');
  at.trusted = false;
  assert.deepEqual(await reply('m7'), { status: 'untrusted' });
  assert.equal(told.length, 2);

  const lost = world((again) => (again ? { told: true } : { told: false, lost: true, unsure: 'q1' }));
  assert.deepEqual(await lost.desk.send(here, words, 'winter', 'm1'), { status: 'unsure', again: true });
  assert.deepEqual(await lost.desk.send(here, words, 'winter', 'm1'), { status: 'sent' });
  assert.deepEqual(
    lost.told.map((one) => one.again),
    [undefined, 'q1'],
  );
});

test('words that look like an option of Orca’s command are still the message', async () => {
  const calls: string[][] = [];
  const { tell } = orcaManagers({
    run: async (args) => {
      calls.push(args);
      return good({ status: 'accepted' });
    },
  });
  for (const words of ['--now', '- one\n--two', 'yes']) assert.equal((await tell('a', words)).told, true);
  assert.deepEqual(
    calls.map((args) => args.slice(4)),
    [
      ['--text=--now', '--json'],
      ['--text', '- one\n--two', '--json'],
      ['--text', 'yes', '--json'],
    ],
  );
});
