'use strict';
// The agent view's data: the screen built from the store (agentwatch/screen.ts), and the
// stages controller's channel that places its files on the map and passes Copy and Accept on.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const { available } = require('../src/stages/db.ts');
const { createStages } = require('../src/stages/controller.ts');
const { agentScreen } = require('../src/agentwatch/screen.ts');
const { mapped } = require('./helpers/mapped.cjs');

const T0 = Date.parse('2026-12-05T23:10:00Z'), M = 60_000;
const ev = (seq, over) => ({ id: 's1:' + seq, sessionId: 's1', seq, ts: T0 + seq * M, agent: 'codex', logRef: { file: 'x.jsonl', line: seq + 1 }, ...over });
const watch = (sessions, events, sentences = []) => ({ sessions: () => sessions, events: id => events.filter(event => event.sessionId === id), sentences: () => sentences });
const session = (id, over = {}) => ({ id, agent: 'codex', title: 'Fix the timeouts', startedAt: T0, lastEventAt: T0 + 9 * M, state: 'done', eventCount: 9, edits: 1, ...over });

test('the screen: moves in plain words, first changes per file, the last test run, the newest 12 hours only', () => {
  const events = [
    ev(0, { kind: 'prompt', text: 'Fix the timeouts' }),
    ev(1, { kind: 'run', cmd: "sed -n '1,40p' src/auth/session.ts", exit: 0 }),
    ev(2, { kind: 'run', cmd: 'npm test -- login', isTest: true, exit: 1, outputTail: 'Error: connect ECONNREFUSED\n# fail 12' }),
    ev(3, { kind: 'edit', file: 'src/auth/session.ts', hunks: [{ removed: ['export const SESSION_TTL_DAYS = 30;'], added: ['export const SESSION_TTL_DAYS = 7;'] }] }),
    ev(4, { kind: 'edit', file: 'src/auth/session.ts', hunks: [] }),
    ev(5, { kind: 'run', cmd: 'npm test', isTest: true, exit: 0, outputTail: '# pass 212\n# fail 0' }),
    ev(6, { kind: 'claim', text: 'Done, all tests pass.', flags: ['tests_pass', 'done'] }),
    { ...ev(7, { kind: 'read', file: 'src/auth/login.ts' }), id: 's1~helper:7' },
  ];
  const old = session('s0', { lastEventAt: T0 - 13 * 3600_000 });
  const screen = agentScreen(watch([session('s1'), old], events), { sessions: { s1: T0 } });
  assert.deepEqual(screen.sessions.map(item => item.id), ['s1'], 'a session from the day before is left out');
  assert.deepEqual(screen.moves.s1.map(move => [move.kind, move.label, move.file ?? '', !!move.failed, !!move.sub]), [
    ['read', 'Reading session.ts', 'src/auth/session.ts', false, false],
    ['test', 'Running the login tests', '', true, false],
    ['edit', 'Changing session.ts', 'src/auth/session.ts', false, false],
    ['edit', 'Changing session.ts', 'src/auth/session.ts', false, false],
    ['test', 'Running the tests', '', false, false],
    ['done', 'Finished. Tests passed', '', false, false],
    ['read', 'Reading login.ts', 'src/auth/login.ts', false, true],
  ]);
  assert.deepEqual(screen.changed, [{ sessionId: 's1', file: 'src/auth/session.ts', ts: T0 + 3 * M, eventId: 's1:3', log: { file: 'x.jsonl', line: 4 },
    diff: ['-export const SESSION_TTL_DAYS = 30;', '+export const SESSION_TTL_DAYS = 7;'] }]);
  assert.deepEqual(screen.requests.s1.map(request => [request.text, request.log.line]), [['Fix the timeouts', 1]]);
  assert.deepEqual(screen.lastTest, { ts: T0 + 5 * M, cmd: 'npm test', passed: true, result: 'all 212 tests passed', afterLastChange: true });
  assert.deepEqual(screen.accepted, { sessions: { s1: T0 }, sentences: [] });
  assert.deepEqual([screen.from, screen.to], [T0, T0 + 9 * M]);
});

test('the controller places the screen\'s files on the map, re-sends it when the map opens, and passes Copy and Accept on', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [], asked = [];
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const screen = createStages({ ui: {}, trust: { isTrusted: () => true }, map: {}, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false, onAgents: (_entry, value) => asked.push(value) });
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    const data = { sessions: [{ id: 's1' }], moves: { s1: [{ ts: 1, kind: 'edit', file: 'agent/planner.py', label: 'Changing planner.py' }] }, changed: [], sentences: [{ id: 'x', file: 'README.md' }] };
    screen.agents(entry, data);
    const sent = posted.filter(message => message.type === 'map/agentView');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].agentView.places['agent/planner.py'], [{ part: 'run-agent', stage: 'plan' }]);
    assert.deepEqual(sent[0].agentView.places['README.md'], []);
    await screen.message(entry, { type: 'ready' });
    assert.equal(posted.filter(message => message.type === 'map/agentView').length, 2, 'sent again when the map opens');
    await screen.message(entry, { type: 'agentView/accept', sessions: ['s1'], at: 5 });
    assert.deepEqual(asked, [{ type: 'agentView/accept', sessions: ['s1'], at: 5 }]);
  } finally { screen.dispose(); ctx.cleanup(); }
});

// VS Code reads the agents' logs when it starts, before the map is opened in that window:
// the map's panel said "Nothing in them needs you" until an agent wrote to its log again.
test('the agent view read before the map is opened shows when it opens', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [];
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const screen = createStages({ ui: {}, trust: { isTrusted: () => true }, map: {}, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false });
  try {
    screen.agents(entry, { sessions: [{ id: 's1' }], moves: { s1: [{ ts: 1, kind: 'edit', file: 'agent/planner.py', label: 'Changing planner.py' }] }, changed: [], sentences: [] });
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    await screen.message(entry, { type: 'ready' });
    const sent = posted.filter(message => message.type === 'map/agentView');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].agentView.sessions.map(session => session.id), ['s1']);
    assert.deepEqual(sent[0].agentView.places['agent/planner.py'], [{ part: 'run-agent', stage: 'plan' }]);
  } finally { screen.dispose(); ctx.cleanup(); }
});

test('Yamori history through the controller: disk use and Delete in the Agent settings reply, the step map, versions and diffs to the map', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [], removed = [];
  let bytes = 2048;
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const history = { usage: async () => ({ bytes, snapshots: bytes ? 4 : 0 }), remove: async (who) => { removed.push(who.root.fsPath); bytes = 0; } };
  const screen = createStages({ ui: {}, trust: { isTrusted: () => true }, map: {}, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false, history });
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    await screen.message(entry, { type: 'map/agents', req: 7 });
    assert.deepEqual(posted.find(message => message.type === 'map/agents' && message.req === 7).history, { bytes: 2048, snapshots: 4 });
    assert.deepEqual(removed, [], 'nothing is deleted without the person\'s click');
    await screen.message(entry, { type: 'map/agents', req: 8, deleteHistory: true });
    assert.deepEqual(removed, [ctx.root]);
    assert.deepEqual(posted.find(message => message.type === 'map/agents' && message.req === 8).history, { bytes: 0, snapshots: 0 });
    // The map's steps for the evidence model, read from the map database.
    const map = screen.stepMap(entry);
    assert.deepEqual(map.steps('agent/planner.py').map(step => [step.id, step.symbol]), [['run-agent/plan/0', 'plan']]);
    assert.ok((await map.symbols('agent/planner.py', require('node:fs').readFileSync(require('node:path').join(ctx.root, 'agent/planner.py'), 'utf8'))).some(symbol => symbol.name === 'plan'));
    screen.agentVersions(entry, { sessionId: 's1', versions: [] });
    screen.agentDiff(entry, { a: 'a', b: 'b', text: 'diff' });
    assert.deepEqual(posted.filter(message => message.type === 'map/agentVersions' || message.type === 'map/agentDiff').map(message => message.type), ['map/agentVersions', 'map/agentDiff']);
  } finally { screen.dispose(); ctx.cleanup(); }
});

test('the timeline through the controller: when the map was last opened (kept for the session), and its posts to the map', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [];
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const make = () => createStages({ ui: {}, trust: { isTrusted: () => true }, map: {}, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false });
  const shell = () => posted.filter(message => message.type === 'map/shell').at(-1)?.state || {};
  let screen = make();
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    await screen.message(entry, { type: 'ready' });
    assert.equal(shell().openedBefore, undefined, 'never opened before');
    assert.deepEqual(shell().head, require('../src/timeline/git.ts').currentBranch(ctx.root), 'the branch checked out, every time the map opens');
    screen.dispose();
    // The next window: the first open's time is "while you were away", for the whole session.
    const first = Date.now();
    screen = make();
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    await screen.message(entry, { type: 'ready' });
    const away = shell().openedBefore;
    assert.ok(away > 0 && away <= first);
    await new Promise(resolve => setTimeout(resolve, 5));
    await screen.message(entry, { type: 'ready' });
    assert.equal(shell().openedBefore, away, 'a reload in the same session keeps it');
    screen.timelinePost(entry, 'timeline', { page: { commits: [] } });
    screen.timelinePost(entry, 'publish', { text: 'x' });
    assert.deepEqual(posted.filter(message => /timeline|publish/.test(message.type)).map(message => message.type), ['map/timeline'], 'only the timeline\'s own messages');
  } finally { screen.dispose(); ctx.cleanup(); }
});
