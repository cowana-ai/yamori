'use strict';
// agentwatch/link.ts: one folder's agents on its map, shared by VS Code and the browser map
// host. A host supplies only what it does its own way; the rest must behave the same in both.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const { agentLink } = require('../src/agentwatch/link.ts');

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const ENTRY = { root: { fsPath: '/ledgerly' } };
const until = async (check, what) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check(), what);
};
// The stages controller's agent side, recorded.
function channel() {
  const got = { agents: [], timeline: [], rules: [], problems: [], versions: [], diffs: [] };
  return {
    got,
    map: {
      agents: (entry, data) => got.agents.push({ entry, data }),
      stepMap: () => ({ files: () => [], partsOf: () => [], partName: id => id }),
      askModel: async () => '{}',
      timelinePost: (_entry, type, payload) => got.timeline.push({ type, payload }),
      rulesPost: (_entry, payload) => got.rules.push(payload),
      problemAnswer: (_entry, payload) => got.problems.push(payload),
      agentVersions: (_entry, answer) => got.versions.push(answer),
      agentDiff: (_entry, value) => got.diffs.push(value),
    },
  };
}
const watch = () => ({ rechecked: [], sessions: () => [{ id: 's1', agent: 'claude', title: 'Refunds', state: 'done', eventCount: 3, lastEventAt: 1 }], events: () => [], sentences: () => [], recheck(ids) { this.rechecked.push(ids); } });
const store = () => ({
  removed: false,
  open: async () => {},
  journal: () => [{ session: 's1', commit: A }, { session: 's1', commit: B }],
  diff: async (a, b) => `diff ${a.slice(0, 1)} ${b.slice(0, 1)}`,
  usage: async () => ({ bytes: 4096, snapshots: 2 }),
  async remove() { this.removed = true; },
  wording: () => ({ get: () => undefined }),
});

test('no logs read: the timeline from git alone, the rules, history\'s disk use; nothing posted to the agent view', async () => {
  const { got, map } = channel();
  const opened = store(), made = [];
  const link = agentLink({
    root: '/ledgerly', entry: () => ENTRY, map,
    deps: {
      openHistory: () => opened,
      makeTimeline: (root, options) => { made.push({ root, options }); return { root }; },
      timelineRequest: async (value, host) => host.post('timeline', { rows: [], type: value.type }),
      rulesRequest: async (value, host) => ({ ok: true, type: value.type, view: { ok: true, trusted: host.trusted(), root: host.root } }),
    },
  });
  await link.request({ type: 'agentView/timeline' });
  assert.deepEqual(got.timeline, [{ type: 'timeline', payload: { rows: [], type: 'agentView/timeline' } }]);
  assert.equal(made.length, 1);
  assert.equal(made[0].options.sessions, undefined, 'no agent sessions without logs');
  assert.equal(made[0].options.history, opened, 'Yamori history for the commit words');
  await link.request({ type: 'agentView/timelineDigest' });
  assert.equal(made.length, 1, 'one timeline per link');
  await link.request({ type: 'agentView/ruleAdd', text: 'Use date-fns, not moment.js.' });
  assert.deepEqual(got.rules[0].view, { ok: true, trusted: true, root: '/ledgerly' });
  assert.deepEqual(await link.historyUsage(), { bytes: 4096, snapshots: 2 });
  link.post();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(got.agents, [], 'no agent view without logs');
  // Requests that need logs are ignored.
  await link.request({ type: 'agentView/accept', sessions: ['s1'] });
  await link.request({ type: 'agentView/problemSend', id: 'p1', text: 'Add the test.' });
  assert.deepEqual(got.problems, []);
});

test('logs read: the agent view with its problems and snapshot counts; Accept kept and shown again; Send, diff, mode and stop', async () => {
  const { got, map } = channel();
  const logs = watch(), history = store(), typed = [], seen = {};
  let trusted = true;
  const link = agentLink({
    root: '/ledgerly', entry: async () => ENTRY, map, watch: logs, history,
    trusted: () => trusted,
    live: { id: () => 's1', type: async (_entry, text) => { typed.push(text); return true; } },
    cli: async agent => (agent === 'claude' ? { path: '/usr/local/bin/claude' } : undefined),
    deps: {
      screen: (_watch, accepted) => ({ sessions: [{ id: 's1' }], accepted }),
      problems: async ctx => { seen.ctx = ctx; return [{ id: 'p1', sentence: 'Claude Code said it would add a refund test, and didn’t.' }]; },
      problemRequest: async (value, ctx) => { seen.sent = { value, ctx }; return { ok: true, how: 'live' }; },
      rulesFor: (root, check) => ({ root, check, read: () => ({ ok: true, rules: [] }) }),
      boundaries: () => undefined,
    },
  });
  link.post();
  await until(() => got.agents.length === 1, 'posted once the logs are read');
  const { data } = got.agents[0];
  assert.deepEqual(data.problems.map(problem => problem.id), ['p1']);
  assert.deepEqual(data.history, { s1: 2 });
  assert.equal(seen.ctx.rules.check(), true, 'the rules get the trust check');
  assert.equal(seen.ctx.reach.live('s1'), true);
  assert.equal(seen.ctx.reach.live('other'), false);
  assert.equal(await seen.ctx.reach.cli('claude'), '/usr/local/bin/claude', '{ path } or a path, either way a path');
  assert.equal(await seen.ctx.reach.cli('codex'), undefined);
  assert.equal(seen.ctx.reach.terminal, false, 'no terminal unless the host opens them');
  assert.equal(await seen.ctx.reach.typeInto('s1', 'Add the test.\n\nOur rules here: Use pytest.'), true);
  assert.deepEqual(typed, ['Add the test. Our rules here: Use pytest.'], 'one line');

  // Accept: kept for this run (no host store) and shown again.
  await link.request({ type: 'agentView/accept', sessions: ['s1'], at: 7, sentence: 'Fine.' });
  await link.request({ type: 'agentView/accept', sessions: [], at: 8, sentence: 'Fine.' });
  await until(() => got.agents.at(-1).data.accepted?.sessions?.s1 === 7, 'shown again with the acceptance');
  assert.deepEqual(got.agents.at(-1).data.accepted, { sessions: { s1: 7 }, sentences: ['Fine.'] });

  await link.request({ type: 'agentView/problemSend', id: 'p1', text: 'Add the test.' });
  assert.deepEqual(got.problems.at(-1), { id: 'p1', ok: true, how: 'live' });
  trusted = false;
  await link.request({ type: 'agentView/problemSend', id: 'p1', text: 'Add the test.' });
  assert.match(got.problems.at(-1).notice, /^Trust this workspace/);
  trusted = true;

  // The full diff: in place, unless the host opens it its own way; never for a ref name.
  await link.request({ type: 'agentView/diff', a: A, b: B });
  assert.deepEqual(got.diffs, [{ a: A, b: B, text: 'diff a b' }]);
  await link.request({ type: 'agentView/diff', a: 'HEAD', b: B });
  assert.equal(got.diffs.length, 1);

  await link.request({ type: 'agentView/mode', open: true });
  assert.deepEqual(logs.rechecked, [['s1']], 'the code is checked again when the agent view opens');

  await link.historyDelete();
  assert.equal(history.removed, true);

  const before = got.agents.length;
  link.stop();
  await until(() => got.agents.length === before + 1, 'cleared');
  assert.deepEqual(got.agents.at(-1).data, { sessions: [] });
  link.post();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(got.agents.length, before + 1, 'nothing after stop');
});

test('a host\'s own ways: accepted kept where it says, Copy, the diff opened by the host, Redo in its terminal', async () => {
  const { got, map } = channel();
  let kept = {};
  const copied = [], opened = [], terminals = [];
  const link = agentLink({
    root: '/ledgerly', entry: () => ENTRY, map, watch: watch(), history: store(),
    accepted: { get: () => kept, set: value => { kept = value; } },
    copy: (text, kind) => copied.push([text.length, kind]),
    openDiff: async (_history, a, b) => { opened.push([a, b]); },
    terminal: (cwd, command, name) => terminals.push({ cwd, command, name }),
    deps: {
      screen: () => ({ sessions: [] }),
      historyRequest: async (value, host) => {
        if (value.type === 'agentView/redo') host.terminal('/tmp/ledgerly-redo', "claude 'Redo it.'", 'Redo · Claude Code');
        return { sessionId: value.sessionId, versions: [] };
      },
    },
  });
  await link.request({ type: 'agentView/copy', text: 'x'.repeat(30_000) });
  await link.request({ type: 'agentView/copy', text: 'y'.repeat(30_000), kind: 'pr' });
  assert.deepEqual(copied, [[20_000, undefined], [30_000, 'pr']], 'a reply is clipped; a PR description is not');
  await link.request({ type: 'agentView/diff', a: A, b: B });
  assert.deepEqual([opened, got.diffs], [[[A, B]], []]);
  await link.request({ type: 'agentView/redo', sessionId: 's1', commit: B, reply: 'Redo it.' });
  assert.deepEqual(terminals, [{ cwd: '/tmp/ledgerly-redo', command: "claude 'Redo it.'", name: 'Redo · Claude Code' }]);
  await link.request({ type: 'agentView/historyAccept', sessionId: 's1' });
  assert.equal(typeof kept.sessions.s1, 'number', 'Accept on a version clears its routine changes');
  assert.equal(got.versions.length, 2);
  link.stop(false);
});
