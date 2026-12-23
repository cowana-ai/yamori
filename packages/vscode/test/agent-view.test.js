'use strict';
// The agent view on the bins map (views/agent-view.js), in the fake DOM. Nothing changes
// without agent data; with it (v8 U1, one screen): the problems in the map's one panel
// (v8 U3: Send, Evidence, Dismiss, ⋯ Put it back), numbered badges on their bins, geckos on
// the bins they worked on, and a session as versions (a zoom with Back). No bar, no panel of
// its own, no replay: the river is the one timeline.
const test = require('node:test'), assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { fakeDocument } = require('./helpers/fake-dom');
const { GECKO_FRAMES } = require('../src/views/agent-view');

const text = node => !node ? '' : typeof node === 'string' ? node : typeof node === 'object' && 'text' in node && !node.tagName ? node.text : (node.children || []).map(text).join('');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function binsMap({ reduce = true, state } = {}) {
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), posts = [];
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(callback, 0);
  global.matchMedia = () => ({ matches: reduce });
  const view = mountStages(root, message => posts.push(message), state);
  view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', rev: 1 });
  await sleep(5);
  const parts = ['pricing', 'login', 'checkout', 'team'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1), summary: 'Does ' + id, entry: id + '.ts', pending: 0, stale: 0, stages: [{ id: id + '-s', name: 'S' }] }));
  view.receive({ type: 'map/parts', req: 0, rev: 1, parts, links: [], codeLinks: [], shared: [] });
  await sleep(10);
  const bin = id => (root.querySelector('.bn-binlist')?.children || []).find(node => node.dataset.bin === 'job:' + id);
  // The agent data arrives: it shows in the map at once.
  const show = async agentView => {
    view.receive({ type: 'map/agentView', req: 0, agentView });
    await sleep(10);
  };
  return { root, view, posts, bin, show, done: () => { delete global.requestAnimationFrame; delete global.matchMedia; } };
}

const T0 = Date.parse('2026-12-05T23:10:00Z'), M = 60_000;
const sentence = (over) => ({ id: over.kind, sessionId: 'c1', agent: 'claude', did: 'd', why: 'w', checked: 'c', reply: 'Reply for ' + over.kind, question: 'q', log: [{ eventId: 'e', file: 'x.jsonl', line: 1, ts: over.ts, what: 'w' }], ...over });
// The panel's problems (core problems/screen.ts): newest first, each with its message and route.
const RESUME = { how: 'resume', subtitle: 'Into the same session: Yamori resumes it in a terminal (claude --resume c1…). It reads AGENTS.md again, so the rules are not repeated.', command: "'/usr/local/bin/claude' --resume c1" };
const problem = over => ({ kind: 'promise', group: 'contradiction', sessionId: 'c1', agent: 'claude', agentName: 'Claude Code', canPutBack: true, route: RESUME,
  evidence: [{ type: 'log', text: 'It said: “I’ll add a test for yearly refunds next.”', file: 'c1.jsonl', line: 9, ts: over.ts }], message: 'Message for ' + over.id, ...over });
const PROBLEMS = () => [
  problem({ id: 'p2', ts: T0 + 186 * M, file: 'src/plans.ts', sentence: 'Claude Code said it would add a test for yearly refunds, and didn’t.', message: 'You said you would add a test for yearly refunds. Add it now, then run the tests.' }),
  problem({ id: 'p1', kind: 'unmentioned-error', group: 'failure', sessionId: 'x1', agent: 'codex', agentName: 'Codex', ts: T0 + 161 * M, file: 'src/session.ts', canPutBack: false,
    sentence: '“npm test -- login” failed with ECONNREFUSED, and Codex didn’t mention it.', route: { how: 'live', subtitle: 'Into the live session: Codex is still running in Yamori’s terminal.' } }),
];
const payload = (over = {}) => ({
  from: T0, to: T0 + 220 * M,
  sessions: [
    { id: 'c1', agent: 'claude', title: 'Add a yearly plan', startedAt: T0, lastEventAt: T0 + 220 * M, state: 'done' },
    { id: 'x1', agent: 'codex', title: 'Fix the timeouts', startedAt: T0 + 80 * M, lastEventAt: T0 + 162 * M, state: 'done' },
  ],
  moves: {
    c1: [{ ts: T0 + M, kind: 'read', file: 'src/plans.ts', label: 'Reading plans.ts' }, { ts: T0 + 20 * M, kind: 'read', file: 'src/checkout.ts', label: 'Reading checkout.ts', sub: true }, { ts: T0 + 186 * M, kind: 'edit', file: 'src/plans.ts', label: 'Changing plans.ts' }, { ts: T0 + 190 * M, kind: 'edit', file: 'src/checkout.ts', label: 'Changing checkout.ts' }],
    x1: [{ ts: T0 + 84 * M, kind: 'test', label: 'Running the login tests', failed: true }, { ts: T0 + 161 * M, kind: 'edit', file: 'src/session.ts', label: 'Changing session.ts' }],
  },
  changed: [{ sessionId: 'c1', file: 'src/plans.ts', ts: T0 + 186 * M }, { sessionId: 'c1', file: 'src/checkout.ts', ts: T0 + 190 * M }, { sessionId: 'x1', file: 'src/session.ts', ts: T0 + 161 * M }],
  sentences: [
    sentence({ id: 's1', kind: 'setting', sessionId: 'x1', agent: 'codex', ts: T0 + 161 * M, file: 'src/session.ts', text: 'Codex now sets session TTL days to 7 instead of 30, in the sign-in code (session.ts).' }),
    sentence({ id: 's2', kind: 'assumed', ts: T0 + 186 * M, file: 'src/plans.ts', text: 'You asked for "Add a yearly plan". Claude Code assumed "Starter too" and changed plans.ts.' }),
    sentence({ id: 's3', kind: 'retries', sessionId: 'x1', agent: 'codex', ts: T0 + 136 * M, text: 'Codex lost 52 minutes retrying "npm test -- login" because it kept failing with "ECONNREFUSED".', log: [{ eventId: 'r', file: 'x', line: 3, ts: T0 + 84 * M, what: 'Ran', words: 'ECONNREFUSED' }] }),
  ],
  problems: PROBLEMS(),
  lastTest: { ts: T0 + 200 * M, cmd: 'npm test', passed: true, result: 'all 212 tests passed', afterLastChange: true },
  accepted: { sessions: {}, sentences: [] },
  places: { 'src/plans.ts': [{ part: 'pricing', stage: 'pricing-s' }], 'src/checkout.ts': [{ part: 'checkout', stage: 'checkout-s' }], 'src/session.ts': [{ part: 'login', stage: 'login-s' }] },
  ...over,
});

// Decodes the 8-bit RGBA PNG strip in bins-view.js (no interlace) into rows of [r, g, b, a].
function decodePng(buffer) {
  let at = 8, width = 0, height = 0; const parts = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at), type = buffer.toString('ascii', at + 4, at + 8), body = buffer.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.equal(body[8], 8); assert.equal(body[9], 6); }
    if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)), stride = width * 4, rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? line[x - 4] : 0, b = prev[x], c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[x] = (line[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255;
    }
    rows.push(line); prev = line;
  }
  return { width, height, at: (x, y) => [...rows[y].subarray(x * 4, x * 4 + 4)] };
}

test('the gecko frames f0-f7 are the bins map sprite pixel for pixel; the extra frames differ from f0 in a few pixels', () => {
  const css = require('../src/views/bins-view').BINS_STYLE;
  const png = decodePng(Buffer.from(/\.bn-yamori-gecko \{[^}]*base64,([A-Za-z0-9+/=]+)/.exec(css)[1], 'base64'));
  assert.deepEqual([png.width, png.height], [208, 20]);
  const colour = { '0': '16,38,29', '1': '27,65,53', '2': '66,158,112', '3': '108,210,148', '4': '176,245,171', '5': '239,254,198', p: '238,164,143' };
  for (let frame = 0; frame < 8; frame++) {
    const rows = GECKO_FRAMES['f' + frame].split('/');
    assert.equal(rows.length, 20);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 26; x++) {
      const [r, g, b, a] = png.at(frame * 26 + x, y), c = rows[y][x];
      assert.equal(c === '.' ? 'clear' : colour[c], a ? [r, g, b].join() : 'clear', `f${frame} ${x},${y}`);
    }
  }
  const f0 = GECKO_FRAMES.f0;
  for (const key of ['tongue1', 'tongue2', 'glint', 'curl', 'flick']) {
    const diff = [...GECKO_FRAMES[key]].filter((c, i) => c !== f0[i]).length;
    assert.ok(diff > 0 && diff < 24, `${key}: ${diff} pixels`);
  }
});

test('without agent data the map is the base map: no bar, panel, marks or geckos', async () => {
  const ctx = await binsMap();
  try {
    const before = ctx.root.querySelector('.st-bins').children.map(node => node.className);
    ctx.view.receive({ type: 'map/agentView', req: 0, agentView: { sessions: [] } });
    await sleep(5);
    assert.deepEqual(ctx.root.querySelector('.st-bins').children.map(node => node.className), before);
    for (const name of ['.bn-av-bar', '.bn-av-panel', '.bn-av-scrub', '.bn-av-gk', '.bn-av-badge', '.bn-av-line']) assert.equal(ctx.root.querySelector(name), null, name);
    assert.ok(!ctx.bin('pricing').className.includes('bn-av'));
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/mode'), []);
  } finally { ctx.done(); }
});

test('one panel on the right: the map\'s panel lists what needs you; Compare\'s changes take its place while comparing and give it back', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload());
    const bins = ctx.root.querySelector('.st-bins'), click = node => bins.dispatch('click', { target: node });
    const byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    const mapwrap = ctx.root.querySelector('.bn-mapwrap'), changes = () => ctx.root.querySelector('.bn-branch-panel');
    assert.equal(ctx.root.querySelectorAll('aside').filter(node => !node.hidden && /bn-tl-card|bn-branch-panel/.test(node.className)).length, 1, 'one panel');
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'main', base: 'main', refs: [{ name: 'feat/yearly', kind: 'local', ahead: 1 }, { name: 'main', kind: 'local' }] });
    click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feat/yearly'));
    ctx.view.receive({ type: 'map/branch', req: ctx.posts.filter(post => post.type === 'map/branch').at(-1).req, ref: 'feat/yearly', base: 'main', working: false,
      commits: [{ sha: 'a'.repeat(40), short: 'abc1234', subject: 'Yearly plans', author: 'Ada', date: new Date().toISOString() }],
      files: [{ path: 'src/plans.ts', status: 'M', onMap: false, commits: ['abc1234'], added: [[1, 3]], defs: [] }] });
    await sleep(5);
    assert.equal(changes().hidden, false);
    assert.ok(mapwrap.className.includes('bn-br-docked'), 'it takes the panel\'s place (CSS hides the card)');
    click(byBins('branchClear'));
    assert.equal(changes().hidden, true);
    assert.ok(!mapwrap.className.includes('bn-br-docked'), 'the map\'s panel is back');
    assert.equal(text(ctx.root.querySelector('#bn-side').querySelector('h2')), 'From your agents’ logs');
  } finally { ctx.done(); }
});

test('one screen: no bar, no panel of its own, no replay, no "Changed by" lines; the map\'s panel lists the problems newest first, their numbers on the bins; the geckos on the bins', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    await ctx.show(data);
    for (const gone of ['.bn-av-bar', '.bn-av-panel', '.bn-av-range', '.bn-av-lead', '.bn-av-rest', '.bn-av-accept']) assert.equal(ctx.root.querySelector(gone), null, gone);
    assert.equal(ctx.root.querySelectorAll('.bn-av-line').length, 0, 'no "Changed by" pill on any bin');
    const side = ctx.root.querySelector('#bn-side');
    assert.equal(text(side.querySelector('h2')), 'From your agents’ logs');
    assert.equal(text(side.querySelector('.bn-tl-source')), 'Yamori reads your Claude Code and Codex logs on this computer and checks what they did against your code.');
    assert.equal(side.querySelector('.bn-tl-calm'), null, 'something is open');
    const items = side.querySelectorAll('li.bn-av-item');
    assert.deepEqual(items.map(item => text(item.querySelector('.bn-pb-text'))), [data.problems[0].sentence, data.problems[1].sentence], 'newest first');
    assert.deepEqual(items.map(item => text(item.querySelector('.bn-av-num'))), ['1', '2'], 'their numbers match the bins');
    assert.doesNotMatch(text(side), /retrying|routine|Accept|Keep|Approve|Redo| times/, 'problems only: no retries line, no routine list, no Keep or Approve, no counts');
    assert.equal(text(ctx.bin('pricing').querySelector('.bn-av-badge')), '1');
    assert.equal(text(ctx.bin('login').querySelector('.bn-av-badge')), '2');
    assert.ok(ctx.bin('pricing').className.includes('bn-av-warm'));
    assert.ok(!ctx.bin('checkout').className.includes('bn-av-lit') && !ctx.bin('team').className.includes('bn-av-dim'), 'no other marks at rest');
    assert.equal(ctx.root.querySelectorAll('.bn-av-gk').length, 2, 'a gecko per agent');
    // The river marks the sessions those problems came from: one red dot each.
    ctx.view.receive({ type: 'map/timeline', req: 0, page: { commits: [] }, sessions: [
      { id: 'c1', agent: 'claude', title: 'Add a yearly plan', start: T0, end: T0 + 220 * M, worktree: false, snapshots: 0 },
      { id: 'x1', agent: 'codex', title: 'Fix the timeouts', start: T0 + 80 * M, end: T0 + 162 * M, worktree: false, snapshots: 0 }], now: T0 + 300 * M });
    assert.equal(ctx.root.querySelector('.bn-tl-river').querySelectorAll('.bn-tl-problem').length, 2);
  } finally { ctx.done(); }
});

test('Hide folds the logs panel away and the map takes its room; a tab brings it back, with a red dot while a problem is open; the choice is remembered; what you open in the panel still shows', async () => {
  let kept;
  const state = { get: () => kept, set: value => { kept = value; } };
  const ctx = await binsMap({ state });
  try {
    await ctx.show(payload());
    const side = () => ctx.root.querySelector('#bn-side'), tab = () => ctx.root.querySelector('.bn-tl-sidetab');
    const mapwrap = ctx.root.querySelector('.bn-mapwrap');
    assert.equal(side().hidden, false);
    assert.equal(tab().hidden, true, 'no tab while the panel shows');
    const hide = side().querySelector('.bn-tl-hide');
    assert.equal(text(hide), 'Hide');
    assert.equal(hide.attributes['aria-controls'], 'bn-side');
    hide.dispatch('click');
    await sleep(10);
    assert.equal(side().hidden, true, 'hidden');
    assert.ok(mapwrap.className.includes('bn-tl-sidehid'), 'the map takes its room');
    assert.equal(tab().hidden, false);
    assert.match(text(tab()), /Agents’ logs/);
    assert.equal(tab().attributes['aria-expanded'], 'false');
    assert.equal(tab().querySelector('.bn-tl-sidedot').hidden, false, 'a problem is open: the river\'s red dot');
    assert.match(tab().attributes['aria-label'], /problem found$/);
    assert.equal(kept.bins.logsHidden, true, 'remembered');
    // New data keeps it hidden; with no open problem, no dot.
    await ctx.show({ ...payload(), problems: [] });
    assert.equal(side().hidden, true);
    assert.equal(tab().querySelector('.bn-tl-sidedot').hidden, true);
    // What you open in the panel shows it: the rules, then back to hidden when closed.
    const bins = ctx.root.querySelector('.st-bins'), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    bins.dispatch('click', { target: byBins('rules') });
    await sleep(10);
    assert.equal(side().hidden, false, 'the rules show in the panel');
    assert.equal(tab().hidden, true);
    bins.dispatch('click', { target: byBins('rules') });
    await sleep(10);
    assert.equal(side().hidden, true, 'hidden again once the rules close');
    tab().dispatch('click');
    await sleep(10);
    assert.equal(side().hidden, false);
    assert.ok(!mapwrap.className.includes('bn-tl-sidehid'));
    assert.equal(kept.bins.logsHidden, false);
  } finally { ctx.done(); }
  // Opened again (a reload): hidden from the start when you left it hidden.
  kept = { bins: { logsHidden: true } };
  const again = await binsMap({ state });
  try {
    await again.show(payload());
    assert.equal(again.root.querySelector('#bn-side').hidden, true);
    assert.equal(again.root.querySelector('.bn-tl-sidetab').hidden, false);
  } finally { again.done(); }
});

test('the panel lists exactly the problems core found, nothing of its own (not the readings); none open: "Nothing in them needs you."', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    await ctx.show({ ...data, problems: [data.problems[1]] });
    const side = ctx.root.querySelector('#bn-side');
    assert.deepEqual(side.querySelectorAll('li.bn-av-item').map(item => item.dataset.id), ['p1']);
    // A problem with no file (a promised test): the bins its session changed.
    await ctx.show({ ...data, problems: [{ ...data.problems[0], file: undefined }] });
    assert.equal(text(ctx.bin('pricing').querySelector('.bn-av-badge')), '1');
    assert.match(text(side.querySelector('.bn-av-meta')), / · Pricing$/);
    await ctx.show({ ...data, problems: [] });
    assert.equal(text(side.querySelector('.bn-tl-calm')), 'Nothing in them needs you.');
    assert.equal(side.querySelectorAll('li.bn-av-item').length, 0);
    assert.equal(ctx.root.querySelectorAll('.bn-av-badge').length, 0, 'no badge without a problem');
  } finally { ctx.done(); }
});

test('one badge per problem on a bin: a file in several stages of one part, or two problems in one file, never repeat a number', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    // plans.ts sits in two stages of Pricing; both problems are about it.
    data.places['src/plans.ts'] = [{ part: 'pricing', stage: 'pricing-s' }, { part: 'pricing', stage: 'pricing-t' }];
    data.problems = [data.problems[0], { ...data.problems[1], file: 'src/plans.ts' }];
    await ctx.show(data);
    assert.deepEqual(ctx.bin('pricing').querySelectorAll('.bn-av-badge').map(text), ['1', '2']);
    assert.equal(ctx.bin('login').querySelector('.bn-av-badge'), null);
  } finally { ctx.done(); }
});

test('U3: a problem is one sentence, who and when, and one button (Send to its agent, with the gecko); Evidence opens the log line, the diff and the rule; nothing is sent until Send is clicked; then it is one line; Dismiss is remembered', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    data.problems[0].evidence = [{ type: 'rule', text: 'Run the billing tests after every edit.' }, ...data.problems[0].evidence,
      { type: 'diff', text: 'Changed refunds.ts', file: 'src/refunds.ts', lines: ['-  return unused', '+  return Math.min(unused, 1)'] }];
    await ctx.show(data);
    const side = ctx.root.querySelector('#bn-side'), item = id => side.querySelectorAll('li.bn-av-item').find(node => node.dataset.id === id);
    const acts = node => { const row = node.querySelectorAll('.bn-pb-acts').at(-1); return [row.children[0], ...row.querySelector('.bn-pb-links').children]; };
    assert.match(text(item('p2').querySelector('.bn-av-meta')), /^Claude Code · (\w+ \d+ |Yesterday |Last night |)\d\d:\d\d · Pricing$/);
    assert.deepEqual(acts(item('p2')).map(text), ['Send to Claude Code', 'Evidence', 'Dismiss']);
    assert.deepEqual(acts(item('p1')).map(text), ['Send to Codex', 'Evidence', 'Dismiss']);
    assert.equal(item('p2').querySelector('.bn-pb-more').attributes['aria-label'], 'More for this problem', 'and a More icon in its corner');
    assert.ok(acts(item('p2'))[0].querySelector('.bn-av-icon'), 'the gecko on the button');
    assert.ok(acts(item('p2'))[0].className.includes('bn-av-primary'));
    // Evidence: the rule's words, the log line, the diff lines.
    acts(item('p2'))[1].dispatch('click');
    const evidence = item('p2').querySelector('.bn-pb-ev');
    assert.match(text(evidence), /Your rule {2}“Run the billing tests after every edit\.”/);
    assert.match(text(evidence), /Claude Code’s log, line 9It said: “I’ll add a test for yearly refunds next\.”/);
    assert.equal(text(evidence.querySelector('.bn-av-diff')), '-  return unused\n+  return Math.min(unused, 1)\n');
    // Send opens the box: the message in plain words, where it goes; nothing is sent yet.
    acts(item('p2'))[0].dispatch('click');
    const box = item('p2').querySelector('.bn-pb-box'), area = box.querySelector('textarea');
    assert.equal(area.value, 'You said you would add a test for yearly refunds. Add it now, then run the tests.');
    assert.equal(text(box.querySelector('.bn-pb-where')), RESUME.subtitle);
    assert.deepEqual(box.querySelector('.bn-pb-acts').children.map(text), ['Send', 'Copy instead', 'Cancel']);
    assert.deepEqual(ctx.posts.filter(post => /problem/.test(post.type)), [], 'nothing is sent until the click');
    // Copy instead copies and sends nothing.
    box.querySelector('.bn-pb-acts').children[1].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/copy').map(post => post.text), [area.value]);
    assert.deepEqual(ctx.posts.filter(post => /problem/.test(post.type)), []);
    // Your words go: one click sends.
    area.value = 'Add the yearly refund test now.';
    area.dispatch('input');
    item('p2').querySelector('.bn-pb-box').querySelector('.bn-pb-go').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/problemSend'), [{ type: 'agentView/problemSend', id: 'p2', text: 'Add the yearly refund test now.' }]);
    assert.equal(text(item('p2').querySelector('.bn-pb-go')), 'Sending…');
    ctx.view.receive({ type: 'map/problemAnswer', req: 0, answer: { id: 'p2', ok: true, how: 'resume', notice: 'Sent to Claude Code, in the same session (resumed in a terminal).' } });
    assert.equal(text(item('p2')), '✓Sent to Claude Code, in the same session (resumed in a terminal).', 'one line');
    assert.equal(item('p2').querySelector('button'), null);
    assert.equal(ctx.bin('pricing').querySelector('.bn-av-badge'), null, 'a sent one is not numbered on the map');
    assert.equal(side.querySelector('.bn-tl-calm'), null, 'something is open');
    // Dismiss: gone, and the host remembers it.
    acts(item('p1'))[2].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/problemDismiss'), [{ type: 'agentView/problemDismiss', id: 'p1' }]);
    assert.equal(item('p1'), undefined);
    assert.equal(text(side.querySelector('.bn-tl-calm')), 'Nothing in them needs you.', 'only sent ones are left');
    // The next post from the host (sent and dismissed remembered there) shows the same.
    await ctx.show({ ...data, problems: [{ ...data.problems[0], sent: { to: 'resume', ts: T0 + 230 * M }, sentLine: 'Sent to Claude Code, in the same session (resumed in a terminal).' }] });
    assert.equal(text(side.querySelector('.bn-tl-calm')), 'Nothing in them needs you.');
    assert.equal(side.querySelectorAll('li.bn-av-item').length, 1);
  } finally { ctx.done(); }
});

test('Keep it: on something it decided on its own (not on a failure), you agree with it; it becomes one line with Undo, and nothing is sent', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    data.problems[0] = { ...data.problems[0], kind: 'assumed', facts: { behaviour: 'Starter customers can now pay yearly.' }, sentence: 'Starter customers can now pay yearly. You asked for Pro and Team.' };
    await ctx.show(data);
    const side = ctx.root.querySelector('#bn-side'), item = id => side.querySelectorAll('li.bn-av-item').find(node => node.dataset.id === id);
    const links = id => item(id).querySelector('.bn-pb-links').children.map(text);
    assert.deepEqual(links('p2'), ['Evidence', 'Keep it', 'Dismiss']);
    assert.deepEqual(links('p1'), ['Evidence', 'Dismiss'], 'a failure is not something to agree with');
    item('p2').querySelector('.bn-pb-links').children[1].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/problemKeep'), [{ type: 'agentView/problemKeep', id: 'p2' }]);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/problemSend'), []);
    assert.equal(text(item('p2').querySelector('.bn-pb-sent')), 'Kept. You agree with this: starter customers can now pay yearly.');
    assert.equal(ctx.bin('pricing').querySelector('.bn-av-badge'), null, 'not numbered on the map');
    assert.equal(text(item('p1').querySelector('.bn-av-num')), '1', 'the rest renumbered');
    // Undo: back on the list, as it was.
    item('p2').querySelector('.bn-pb-keptline').querySelector('button').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/problemUnkeep'), [{ type: 'agentView/problemUnkeep', id: 'p2' }]);
    assert.ok(item('p2').querySelector('.bn-pb-send'));
    // The host remembers it: kept on the next post too; only kept ones left: nothing needs you.
    await ctx.show({ ...data, problems: [{ ...data.problems[0], kept: { ts: T0 } }] });
    assert.equal(text(side.querySelector('.bn-tl-calm')), 'Nothing in them needs you.');
    assert.match(text(item('p2')), /^✓Kept\./);
    assert.equal(item('p2').querySelector('.bn-pb-keptnote'), null, 'no note about a local agent');
  } finally { ctx.done(); }
});

test('crossed off: a concern the work since settled is one struck-through line naming the commit; it is not numbered and needs nothing', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    data.problems[0] = { ...data.problems[0], kind: 'assumed', sentence: 'Starter customers can now pay yearly. You asked for Pro and Team.', settled: { how: 'code', why: 'The code no longer has this.', commit: 'a1b2c3d'.padEnd(40, '0'), subject: 'Only Pro and Team can buy yearly', ts: T0 } };
    data.problems[1] = { ...data.problems[1], settled: { how: 'agent', why: 'Login tests now pass against the local database.', commit: 'c0ffee1'.padEnd(40, '0'), subject: 'Use the local database in login tests', ts: T0 } };
    await ctx.show(data);
    const side = ctx.root.querySelector('#bn-side'), item = id => side.querySelectorAll('li.bn-av-item').find(node => node.dataset.id === id);
    assert.equal(text(item('p2').querySelector('s')), 'Starter customers can now pay yearly. You asked for Pro and Team.');
    assert.equal(text(item('p2').querySelector('.bn-pb-sent')), 'Settled in a1b2c3d “Only Pro and Team can buy yearly”.');
    assert.equal(text(item('p1').querySelector('.bn-pb-sent')), 'Settled in c0ffee1 “Use the local database in login tests”. Login tests now pass against the local database.');
    assert.equal(item('p2').querySelector('button'), null);
    assert.equal(ctx.root.querySelectorAll('.bn-av-badge').length, 0);
    assert.equal(text(side.querySelector('.bn-tl-calm')), 'Nothing in them needs you.');
  } finally { ctx.done(); }
});

test('U3: the box says what the host can do: a command to copy where no terminal opens (the browser), Copy message where nothing can be started; a send that fails says why and keeps your words', async () => {
  const ctx = await binsMap();
  try {
    const data = payload();
    data.problems[0].route = { ...RESUME, manual: true, subtitle: 'Into the same session: run this in a terminal in this folder (claude --resume c1…). It reads AGENTS.md again.' };
    data.problems[1].route = { how: 'copy', subtitle: 'Codex isn’t installed here. Copy this and paste it into Codex.' };
    data.problems[1].message = 'Tell me what happened.';
    await ctx.show(data);
    const side = ctx.root.querySelector('#bn-side'), item = id => side.querySelectorAll('li.bn-av-item').find(node => node.dataset.id === id);
    item('p2').querySelector('.bn-pb-send').dispatch('click');
    const box = item('p2').querySelector('.bn-pb-box');
    assert.equal(text(box.querySelector('.bn-pb-cmd')), "'/usr/local/bin/claude' --resume c1 'You said you would add a test for yearly refunds. Add it now, then run the tests.'");
    assert.deepEqual(box.querySelector('.bn-pb-acts').children.map(text), ['Copy command', 'Copy instead', 'Cancel']);
    box.querySelector('.bn-pb-go').dispatch('click');
    assert.equal(ctx.posts.filter(post => post.type === 'agentView/copy').at(-1).text, text(box.querySelector('.bn-pb-cmd')));
    item('p1').querySelector('.bn-pb-send').dispatch('click');
    assert.deepEqual(item('p1').querySelector('.bn-pb-box').querySelector('.bn-pb-acts').children.map(text), ['Copy message', 'Cancel']);
    item('p1').querySelector('.bn-pb-go').dispatch('click');
    assert.equal(ctx.posts.filter(post => post.type === 'agentView/copy').at(-1).text, 'Tell me what happened.');
    assert.deepEqual(ctx.posts.filter(post => /problem/.test(post.type)), [], 'copying is not sending');
    // A live route that fails: the notice in the box, your words kept. (The open box stays
    // open across a new post from the host.)
    await ctx.show(payload());
    assert.ok(item('p1').querySelector('.bn-pb-box'), 'still open');
    const area = item('p1').querySelector('textarea');
    area.value = 'Why did the login tests fail?';
    area.dispatch('input');
    item('p1').querySelector('.bn-pb-go').dispatch('click');
    ctx.view.receive({ type: 'map/problemAnswer', req: 0, answer: { id: 'p1', ok: false, notice: 'Codex’s session could not be reached. Copy the message instead.' } });
    assert.equal(text(item('p1').querySelector('.bn-pb-note')), 'Codex’s session could not be reached. Copy the message instead.');
    assert.equal(item('p1').querySelector('textarea').value, 'Why did the login tests fail?');
    assert.equal(text(item('p1').querySelector('.bn-pb-go')), 'Send');
  } finally { ctx.done(); }
});

test('U3: ⋯ Put it back is Yamori history\'s Reject: it asks first, then puts the files back and can be undone; a session without snapshots cannot; a badge opens its item', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload({ history: { c1: 3 } }));
    const side = ctx.root.querySelector('#bn-side'), item = id => side.querySelectorAll('li.bn-av-item').find(node => node.dataset.id === id);
    item('p1').querySelector('.bn-pb-more').dispatch('click');
    const codex = item('p1').querySelector('.bn-pb-menu').children;
    assert.deepEqual(codex.map(text), ['Put it back'], 'Codex\'s session has no snapshots: no versions');
    assert.equal(codex[0].disabled, true);
    item('p2').querySelector('.bn-pb-more').dispatch('click');
    assert.deepEqual(item('p2').querySelector('.bn-pb-menu').children.map(text), ['Put it back', 'See this session as versions']);
    item('p2').querySelector('.bn-pb-menu').children[0].dispatch('click');
    assert.match(text(item('p2').querySelector('.bn-pb-note')), /^This puts the files Claude Code changed in this session back as they were before it\./);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/reject'), [], 'it asks first');
    item('p2').querySelector('.bn-pb-box').querySelector('.bn-av-primary').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/reject'), [{ type: 'agentView/reject', sessionId: 'c1' }]);
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { sessionId: 'c1', notice: 'Put back plans.ts as it was before Claude Code changed it.' } });
    assert.equal(text(item('p2').querySelector('.bn-pb-note')), 'Put back plans.ts as it was before Claude Code changed it.');
    item('p2').querySelector('.bn-pb-box').querySelectorAll('button').find(node => text(node) === 'Undo').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/undoReject'), [{ type: 'agentView/undoReject', sessionId: 'c1' }]);
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { sessionId: 'c1', notice: 'plans.ts is back as Claude Code left it.' } });
    assert.equal(text(item('p2').querySelector('.bn-pb-box')), 'plans.ts is back as Claude Code left it.', 'no second undo');
    // A badge on the map: its item, with its evidence open.
    ctx.bin('login').querySelector('.bn-av-badge').dispatch('click');
    assert.ok(item('p1').className.includes('sel'));
    assert.ok(item('p1').querySelector('.bn-pb-ev'));
  } finally { ctx.done(); }
});

test('the river\'s time moves the map: dragged back before an item, its number leaves the bins; Now brings it back', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload());
    ctx.view.receive({ type: 'map/timeline', req: 0, page: { commits: [{ sha: 'b'.repeat(40), ts: T0 + 170 * M, subject: 'Shorter sessions', author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'codex', session: 'x1', merge: false }] },
      sessions: [{ id: 'x1', agent: 'codex', title: 'Fix the timeouts', start: T0 + 80 * M, end: T0 + 162 * M, worktree: false, snapshots: 0 }], now: T0 + 300 * M });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, cards: { ['b'.repeat(40)]: { small: false, steps: [{ id: 'login/login-s/0', part: 'login', stage: 'login-s', file: 'src/session.ts', symbol: 'ttl' }] } } });
    assert.ok(ctx.bin('pricing').querySelector('.bn-av-badge'));
    const head = ctx.root.querySelector('.bn-tl-head');
    head.dispatch('keydown', { key: 'ArrowLeft' });
    await sleep(5);
    assert.equal(ctx.bin('pricing').querySelector('.bn-av-badge'), null, 'the assumption came after this change');
    assert.ok(ctx.bin('login').querySelector('.bn-av-badge'), 'the setting came before it');
    assert.match(text(ctx.root.querySelector('.bn-tl-banner')), /as it was on .*right after this change\. Nothing here is live\.Back to now$/);
    head.dispatch('keydown', { key: 'End' });
    await sleep(5);
    assert.ok(ctx.bin('pricing').querySelector('.bn-av-badge'), 'Now: as it is');
    assert.equal(ctx.root.querySelector('.bn-tl-banner').hidden, true);
  } finally { ctx.done(); }
});

test('versions (states.png): cards with a mini map and what the product does, notes on their arrows, what uses it, the log with the diff under the edit, Back', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload({ history: { c1: 3 } }));
    // A zoom from an item's ⋯: its session as versions (only a session Yamori history holds).
    const pricing = () => ctx.root.querySelector('#bn-side').querySelectorAll('li.bn-av-item').find(node => node.dataset.id === 'p2');
    pricing().querySelector('.bn-pb-more').dispatch('click');
    const links = pricing().querySelector('.bn-pb-menu').children.filter(node => text(node) === 'See this session as versions');
    assert.equal(links.length, 1);
    links[0].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions'), [{ type: 'agentView/versions', sessionId: 'c1' }]);
    const overlay = ctx.root.querySelector('.bn-av-versions');
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.parentNode.className.split(' ')[0], 'bn-mapwrap', 'over the map, inside it');
    assert.equal(text(overlay.querySelector('.bn-av-vwait')), 'Reading Yamori history…');
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: versionsView() });
    assert.equal(text(overlay.querySelector('.bn-av-vtitle')), 'What Claude Code did to Pricing & plans, as versions of your product');
    assert.equal(text(overlay.querySelector('.bn-av-vasked')), 'You asked: “Add a yearly plan for Pro and Team, 20% off monthly.”');
    assert.match(text(overlay.querySelector('.bn-av-vsaved')), /^Saved in Yamori history on this computer, outside your branches$/);
    // The cards: Before with the branch, a mini map each, what the product does at that version.
    const cards = overlay.querySelectorAll('.bn-av-vcard');
    assert.deepEqual(cards.map(card => text(card.querySelector('.bn-av-vid'))), ['main aaaaaaa', 'bbbbbbb', 'ccccccc']);
    assert.equal(text(cards[0].querySelector('p')), 'Every plan is monthly.');
    assert.equal(text(cards[1].querySelector('p')), 'Yearly pricing exists, with 20% off. Starter can buy it too.');
    assert.match(text(cards[2].querySelector('.bn-av-vhead')), /^\d\d:\d\d · Final$/);
    const lit = card => card.querySelectorAll('i').filter(bar => bar.className === 'lit').length;
    assert.deepEqual(cards.map(lit), [0, 2, 1], 'the steps each version changed are lit');
    assert.deepEqual(cards[0].querySelectorAll('.bn-av-vpart').map(part => part.className), ['bn-av-vpart', 'bn-av-vpart empty', 'bn-av-vpart empty'], 'one part changed; the map keeps its shape');
    assert.equal(cards[0].querySelector('.bn-av-vredo'), null, 'no Redo before the work');
    // Notes on the graph: where it decided (with its own words) over the first arrow, what
    // needs you (the panel's list) over the second, what it left under its card.
    const arrows = overlay.querySelectorAll('.bn-av-varrow');
    assert.deepEqual(arrows.map(arrow => arrow.className.includes('noted')), [true, true]);
    const above = overlay.querySelectorAll('.bn-av-vabove');
    assert.match(text(above[0]), /^\d\d:\d\d · where it decidedYou asked for “Add a yearly plan”\. Claude Code also changed Billing › Plans\.“Legacy Starter isn't covered by the request\. I'll assume it should be eligible too\.”$/);
    assert.match(text(above[1]), /^\d\d:\d\dClaude Code says "Yearly billing is done", but it ran no tests in this session\.$/);
    assert.match(text(overlay.querySelector('.bn-av-vbelow')), /^\d\d:\d\d · left as it wasClaude Code said "I'll come back to refunds for yearly plans" but didn't change refund\.ts after that\.$/);
    assert.equal(above[0].style.gridColumn, '2 / span 3', 'over the first arrow');
    assert.equal(overlay.querySelector('.bn-av-vbelow').style.gridColumn, '4 / span 3', 'under the version it said it at');
    // What else uses it: the lead and a box per part, at most 4 and how many more.
    assert.equal(text(overlay.querySelector('.bn-av-vdeps').querySelector('p')), 'These also use Pricing & plans. None were opened or checked.');
    assert.deepEqual(overlay.querySelector('.bn-av-vdeps').querySelectorAll('li').map(text), ['Invoices', 'Reports', 'Team seats', 'Emails', 'and 2 more']);
    // Under each arrow: when, what happened, and the log on demand.
    const boxes = overlay.querySelectorAll('.bn-av-varrowbox');
    assert.deepEqual(boxes.map(box => text(box.querySelector('.bn-av-vline'))), ['Read plans.ts, changed plans.ts, ran npm test -- plans: 38 passed.', 'Changed checkout.ts, ran no tests after.']);
    assert.equal(overlay.querySelector('.bn-av-vdiff'), null, 'the log and diff wait for a click');
    boxes[0].querySelector('.bn-av-vtoggle').dispatch('click');
    const open = overlay.querySelectorAll('.bn-av-varrowbox')[0];
    const items = open.querySelectorAll('li');
    assert.equal(items.length, 3);
    assert.match(text(items[0]), /^\d\d:\d\d Its words:“I'll assume Starter should be eligible too\.”$/);
    assert.match(text(items[1]), /^\d\d:\d\d Edited src\/billing\/plans\.ts · aaaaaaa → bbbbbbb · open full diffdiff --git a\/src\/billing\/plans\.ts/, 'the diff sits under its edit');
    assert.ok(items[1].querySelector('.bn-av-vdiff'));
    assert.match(text(items[1]), /12 more lines of 1 file · open full diff$/);
    items[1].querySelector('.bn-av-vlinkbtn').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/diff'), [{ type: 'agentView/diff', a: 'a'.repeat(40), b: 'b'.repeat(40) }]);
    ctx.view.receive({ type: 'map/agentDiff', req: 0, diff: { a: 'a'.repeat(40), b: 'b'.repeat(40), text: 'the whole diff' } });
    assert.equal(text(overlay.querySelectorAll('.bn-av-varrowbox')[0].querySelector('.bn-av-vdiff')), 'the whole diff\n');
    const footer = overlay.querySelector('.bn-av-vlast');
    assert.match(text(footer.children[0]), /^Claude Code finished at \d\d:\d\d and said “Yearly billing is done for all plans\.” Pick any version above to redo from there\.$/);
    overlay.querySelector('.bn-av-vback').dispatch('click');
    assert.equal(overlay.hidden, true);
  } finally { ctx.done(); }
});

test('versions (states-redo.png): Redo from here opens a panel with the reply to edit; the copy opens only on its button; Copy the reply only; put back and undo', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload({ history: { c1: 3 } }));
    const pricing = () => ctx.root.querySelector('#bn-side').querySelectorAll('li.bn-av-item').find(node => node.dataset.id === 'p2');
    pricing().querySelector('.bn-pb-more').dispatch('click');
    pricing().querySelector('.bn-pb-menu').children.find(node => text(node) === 'See this session as versions').dispatch('click');
    const overlay = ctx.root.querySelector('.bn-av-versions');
    const view = versionsView();
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view });
    const redo = overlay.querySelectorAll('.bn-av-vredo');
    assert.equal(redo.length, 2, 'every version but Before');
    redo[0].dispatch('click');
    assert.ok(ctx.posts.every(post => post.type !== 'agentView/redo'), 'nothing opens yet');
    assert.ok(overlay.querySelectorAll('.bn-av-vcard')[1].className.includes('picked'));
    const panel = overlay.querySelector('.bn-av-vredopanel');
    assert.match(text(panel.querySelector('.bn-av-vmore')), /^Redo from the \d\d:\d\d version \(bbbbbbb\)\. Yamori opens a separate copy at that version, so your folder stays as it is\.$/);
    const reply = panel.querySelector('.bn-av-vreply');
    assert.match(reply.value, /^Go back to how it was at \d\d:\d\d \(bbbbbbb\) and redo this: “Add a yearly plan for Pro and Team, 20% off monthly”\. Last time: You asked for “Add a yearly plan”\. Claude Code also changed Billing › Plans\. Claude Code said "I'll come back to refunds for yearly plans" but didn't change refund\.ts after that\. Claude Code says "Yearly billing is done", but it ran no tests in this session\.$/);
    const buttons = panel.querySelectorAll('button');
    assert.deepEqual(buttons.map(text), ['Open the copy and start Claude Code', 'Copy the reply only']);
    reply.value = 'Redo it for Pro and Team only, then run the pricing tests.';
    reply.dispatch('input');
    buttons[1].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/copy').at(-1), { type: 'agentView/copy', text: 'Redo it for Pro and Team only, then run the pricing tests.' });
    buttons[0].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/redo'), [{ type: 'agentView/redo', sessionId: 'c1', commit: 'b'.repeat(40), reply: 'Redo it for Pro and Team only, then run the pricing tests.' }]);
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { ...view, notice: 'A copy at bbbbbbb is in /tmp/copy.' } });
    assert.equal(text(overlay.querySelector('.bn-av-vnotice')), 'A copy at bbbbbbb is in /tmp/copy.');
    assert.equal(overlay.querySelector('.bn-av-vredopanel'), null, 'the panel closes once the copy opened');
    // In the browser there is no terminal: the button only makes the copy.
    overlay.querySelectorAll('.bn-av-vredo')[1].dispatch('click');
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { ...view, redoTerminal: false } });
    assert.equal(text(overlay.querySelector('.bn-av-vredopanel').querySelector('.bn-av-primary')), 'Make the copy');
    overlay.dispatch('keydown', { key: 'Escape' });
    assert.equal(overlay.querySelector('.bn-av-vredopanel'), null, 'Escape closes the panel first');
    assert.equal(overlay.hidden, false);
    // Put back the files: asks once, then goes; the answer offers to undo it.
    const acts = () => overlay.querySelector('.bn-av-vlast').querySelector('.bn-av-dacts').children;
    assert.deepEqual(acts().map(text), ['Accept this change', 'Put back the files Claude Code changed']);
    acts()[1].dispatch('click');
    assert.ok(ctx.posts.every(post => post.type !== 'agentView/reject'), 'the first click only asks');
    assert.deepEqual(acts().map(text), ['Accept this change', 'Keep them', 'Put them back']);
    acts()[2].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/reject'), [{ type: 'agentView/reject', sessionId: 'c1' }]);
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { ...view, rejected: { restored: 2, skipped: [] }, notice: 'Put back plans.ts and checkout.ts as they were before Claude Code changed them.' } });
    assert.deepEqual(acts().map(text), ['Accept this change', 'Undo the put-back']);
    acts()[1].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/undoReject'), [{ type: 'agentView/undoReject', sessionId: 'c1' }]);
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view });
    acts()[0].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/historyAccept'), [{ type: 'agentView/historyAccept', sessionId: 'c1' }]);
    // While the model words the cards, a quiet line says so.
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { ...view, wording: { busy: true } } });
    assert.equal(text(overlay.querySelector('.bn-av-vbody').querySelectorAll('.bn-av-vmore')[0]), 'Putting each version in plain words…');
  } finally { ctx.done(); }
});

// A versions view as core sends it (example data: Ledgerly).
function versionsView() {
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
  const line = (n, what, words) => ({ ts: T0 + n * M, what, ...(words ? { words } : {}), log: { file: 'c1.jsonl', line: n } });
  return { sessionId: 'c1',
    session: { id: 'c1', agent: 'claude', title: 'Add a yearly plan', from: T0, to: T0 + 40 * M },
    asked: 'Add a yearly plan for Pro and Team, 20% off monthly.',
    branch: 'main',
    redoTerminal: true,
    parts: [{ id: 'pricing', name: 'Pricing & plans', steps: [{ id: 'pricing/price/0', words: 'Works out what a plan costs' }, { id: 'pricing/price/1', words: 'Rounds the yearly price' }, { id: 'pricing/plans/0', words: 'Lists the plans' }] }],
    versions: [
      { id: 'aaaaaaa', commit: A, ts: T0, before: true, final: false, line: 'Every plan is monthly.', steps: [] },
      { id: 'bbbbbbb', commit: B, ts: T0 + 7 * M, before: false, final: false, line: 'Yearly pricing exists, with 20% off. Starter can buy it too.', steps: ['pricing/price/0', 'pricing/plans/0'] },
      { id: 'ccccccc', commit: C, ts: T0 + 29 * M, before: false, final: true, line: 'The yearly price is rounded to the nearest dollar.', steps: ['pricing/price/1'] }],
    arrows: [
      { from: A, to: B, fromId: 'aaaaaaa', toId: 'bbbbbbb', start: T0 + M, end: T0 + 7 * M, line: 'Read plans.ts, changed plans.ts, ran npm test -- plans: 38 passed.', log: [line(3, 'Its words', "I'll assume Starter should be eligible too."), line(5, 'Edited src/billing/plans.ts'), line(7, 'Ran npm test -- plans: 38 passed')], diff: { text: 'diff --git a/src/billing/plans.ts b/src/billing/plans.ts\n-export const YEARLY = [];\n+export const YEARLY = [1];', more: 12, files: 1 } },
      { from: B, to: C, fromId: 'bbbbbbb', toId: 'ccccccc', start: T0 + 20 * M, end: T0 + 29 * M, line: 'Changed checkout.ts, ran no tests after.', log: [], diff: { text: '', more: 0, files: 1 } }],
    notes: [
      { version: 1, ts: T0 + 3 * M, kind: 'beyond', text: 'You asked for “Add a yearly plan”. Claude Code also changed Billing › Plans.', quote: { text: "Legacy Starter isn't covered by the request. I'll assume it should be eligible too.", line: 3 } },
      { version: 1, ts: T0 + 6 * M, kind: 'left', id: 'p1', text: 'Claude Code said "I\'ll come back to refunds for yearly plans" but didn\'t change refund.ts after that.' },
      // What needs you (the panel's own list, agentwatch/needs.ts) at the version it falls in.
      { version: 2, ts: T0 + 29 * M, kind: 'need', id: 'u1', text: 'Claude Code says "Yearly billing is done", but it ran no tests in this session.' }],
    dependents: { text: 'Invoices, Reports, Team seats, Emails and 2 more use Pricing & plans. None of them were opened or checked.', lead: 'These also use Pricing & plans. None were opened or checked.', names: ['Invoices', 'Reports', 'Team seats', 'Emails'], more: 2 },
    last: { ts: T0 + 40 * M, words: 'Yearly billing is done for all plans.' } };
}

test('Agent settings: Yamori history\'s disk use, and Delete history for this project with a second click', async () => {
  const ctx = await binsMap();
  try {
    const shell = ctx.root.querySelector('.st-bins'), panel = ctx.root.querySelector('#bn-agents-panel');
    const click = action => shell.dispatch('click', { target: shell.querySelectorAll('button').find(node => node.dataset.bins === action) });
    click('agentsToggle');
    const request = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    ctx.view.receive({ type: 'map/agents', req: request.req, providers: [], history: { bytes: 3 * 1024 * 1024, snapshots: 12 } });
    assert.match(text(panel), /Yamori historySnapshots of this project after each agent turn, on this computer, outside your branches\.Kept inYamori's own repo in ~\/\.yamori\/historyDisk use3\.0 MB · 12 snapshotsDelete history for this project/);
    assert.doesNotMatch(text(panel), /mirror/);
    const before = ctx.posts.filter(post => post.type === 'map/agents').length;
    click('historyDelete');
    assert.equal(ctx.posts.filter(post => post.type === 'map/agents').length, before, 'the first click only asks');
    assert.match(text(panel), /This deletes every snapshot of this project\. Your files stay as they are\.Keep itDelete for good/);
    click('historyDelete');
    const again = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    assert.equal(again.deleteHistory, true);
    ctx.view.receive({ type: 'map/agents', req: again.req, providers: [], history: { bytes: 0, snapshots: 0 } });
    assert.match(text(panel), /Disk useNone yet/);
  } finally { ctx.done(); }
});

test('Agent settings: fast mode says where the snapshots are and warns that git push --mirror copies them', async () => {
  const ctx = await binsMap();
  try {
    const shell = ctx.root.querySelector('.st-bins'), panel = ctx.root.querySelector('#bn-agents-panel');
    shell.dispatch('click', { target: shell.querySelectorAll('button').find(node => node.dataset.bins === 'agentsToggle') });
    const request = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    ctx.view.receive({ type: 'map/agents', req: request.req, providers: [], history: { bytes: 2048, snapshots: 5, mode: 'fast', shared: true } });
    assert.match(text(panel), /Kept inThis project's \.git, under refs\/yamori\/ \(fast mode\)Disk use5 snapshots · stored with this project's \.git objects/);
    assert.match(text(panel), /git push, --all and --tags leave refs\/yamori\/ out\. git push --mirror and some backup tools copy it\./);
    // Fast mode asked for where it cannot work: the reason, in the project's own words.
    for (let n = 0; n < 2; n++) shell.dispatch('click', { target: shell.querySelectorAll('button').find(node => node.dataset.bins === 'agentsToggle') });
    const next = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    assert.notEqual(next.req, request.req);
    ctx.view.receive({ type: 'map/agents', req: next.req, providers: [], history: { bytes: 2048, snapshots: 5, mode: 'shadow', note: "Fast mode needs the top folder of a git repository's main checkout; this project uses Yamori's own repo." } });
    assert.match(text(panel), /Fast mode needs the top folder/);
  } finally { ctx.done(); }
});

test('U1: every old entry point is at most two clicks from the main screen: the list, Map health and Suggestions (search menu), Compare (the river\'s chip), Settings (the gear), the guide, Rules for agents, versions (an item\'s ⋯)', async () => {
  const ctx = await binsMap();
  try {
    await ctx.show(payload({ history: { c1: 3 } }));
    const shell = ctx.root.querySelector('.st-bins');
    let clicks = 0;
    const click = node => { assert.ok(node, 'a control to click'); clicks++; shell.dispatch('click', { target: node }); };
    const focusSearch = () => { clicks++; ctx.root.querySelector('#st-map-search').dispatch('focus'); };
    const byBins = name => shell.querySelectorAll('button').find(node => node.dataset?.bins === name && !node.hidden);
    const reach = (name, steps, done) => { clicks = 0; steps(); assert.ok(done(), name + ' opens'); assert.ok(clicks <= 2, name + ' in ' + clicks + ' clicks'); };
    const back = () => { const map = byBins('map'); if (map) shell.dispatch('click', { target: map }); };
    reach('the list', () => { focusSearch(); click(byBins('list')); }, () => !ctx.root.querySelector('#bn-map-list').hidden); back();
    reach('Map health', () => { focusSearch(); click(byBins('health')); }, () => !ctx.root.querySelector('#bn-map-health').hidden); back();
    reach('Suggestions', () => { focusSearch(); click(byBins('suggestions')); }, () => !ctx.root.querySelector('.bn-prediction').hidden);
    reach('Settings', () => click(byBins('agentsToggle')), () => !ctx.root.querySelector('#bn-agents-panel').hidden);
    shell.dispatch('keydown', { key: 'Escape', target: ctx.root.querySelector('#bn-agents-panel') });
    reach('the guide', () => click(byBins('yamoriToggle')), () => !ctx.root.querySelector('#bn-yamori-pin').hidden);
    click(byBins('yamoriToggle'));
    reach('Rules for agents', () => click(byBins('rules')), () => text(ctx.root.querySelector('#bn-side').querySelector('h2')) === 'Rules for agents');
    click(byBins('rules'));
    // The panel's buttons have their own listeners: clicked themselves.
    const press = node => { assert.ok(node, 'a control to click'); clicks++; node.dispatch('click'); };
    const p2 = () => ctx.root.querySelector('#bn-side').querySelectorAll('li.bn-av-item').find(node => node.dataset.id === 'p2');
    reach('versions', () => { press(p2().querySelector('.bn-pb-more')); press(p2().querySelector('.bn-pb-menu').children.find(node => text(node) === 'See this session as versions')); },
      () => ctx.posts.some(post => post.type === 'agentView/versions'));
    ctx.root.querySelector('.bn-av-vback').dispatch('click');
    reach('Compare', () => {
      click(byBins('branchMenu'));
      ctx.view.receive({ type: 'map/branches', req: 0, current: 'main', base: 'main', refs: [{ name: 'feat/yearly', kind: 'local', ahead: 1 }, { name: 'main', kind: 'local' }] });
      click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feat/yearly'));
    }, () => ctx.posts.some(post => post.type === 'map/branch' && post.ref === 'feat/yearly'));
  } finally { ctx.done(); }
});

test('each file an agent reads sends a small gecko to its bin, read after read; history sends none; reduced motion glows the bin instead', async () => {
  const live = (moves, t) => payload({ from: t - 10 * M, to: t, problems: [], sentences: [], changed: [],
    sessions: [{ id: 'c1', agent: 'claude', title: 'Add a yearly plan', startedAt: t - 10 * M, lastEventAt: t, state: 'live' }], moves: { c1: moves } });
  const read = (file, ts) => ({ ts, kind: 'read', file, label: 'Reading ' + file.split('/').pop() });
  const ctx = await binsMap({ reduce: false });
  try {
    const t = Date.now(), darts = () => ctx.root.querySelectorAll('.bn-av-dart');
    const before = [read('src/plans.ts', t - 5 * M)];
    await ctx.show(live(before, t));
    assert.equal(darts().length, 0, 'what it read before the map saw it is history');
    const one = [...before, read('src/plans.ts', Date.now() - 500)];
    await ctx.show(live(one, Date.now()));
    assert.equal(darts().length, 1, 'a new read: a gecko on its way to plans.ts');
    const two = [...one, read('src/plans.ts', Date.now() - 400), read('src/checkout.ts', Date.now() - 300), read('README.md', Date.now() - 200)];
    await ctx.show(live(two, Date.now()));
    assert.equal(darts().length, 2, 'one more for checkout.ts; none twice for plans.ts, none for a file off the map');
    await ctx.show(live(two, Date.now()));
    assert.equal(darts().length, 2, 'the same reads send nothing again');
  } finally { ctx.done(); }

  const calm = await binsMap({ reduce: true });
  try {
    const t = Date.now();
    await calm.show(live([read('src/plans.ts', t - 5 * M)], t));
    await calm.show(live([read('src/plans.ts', t - 5 * M), read('src/plans.ts', Date.now() - 200)], Date.now()));
    assert.equal(calm.root.querySelectorAll('.bn-av-dart').length, 0, 'reduced motion: no gecko moves');
    assert.ok(calm.bin('pricing').className.includes('bn-av-readping'), 'its bin glows a moment instead');
  } finally { calm.done(); }
});

test('resting geckos draw 10 times a second, not every frame; a gecko at work draws every frame again', async () => {
  const ctx = await binsMap({ reduce: false });
  try {
    const drawn = () => ctx.view.binsProbe().geckoFrames();
    const count = async ms => { const from = drawn(); await sleep(ms); return drawn() - from; };
    // Finished sessions with nothing to ask: their geckos rest on their bins.
    await ctx.show(payload({ problems: [], sentences: [] }));
    assert.ok(ctx.root.querySelectorAll('.bn-av-gk').length > 0);
    await sleep(150);
    const resting = await count(600);
    assert.ok(resting >= 3 && resting <= 9, `about 10 a second at rest (drew ${resting} in 0.6 s)`);
    // A session reading now: its gecko works, and every frame is drawn.
    const t = Date.now();
    await ctx.show(payload({ problems: [], sentences: [], changed: [], from: t - 10 * M, to: t,
      sessions: [{ id: 'c1', agent: 'claude', title: 'Add a yearly plan', startedAt: t - 10 * M, lastEventAt: t, state: 'live' }],
      moves: { c1: [{ ts: t - 1000, kind: 'read', file: 'src/plans.ts', label: 'Reading plans.ts' }] } }));
    const working = await count(300);
    assert.ok(working > 2 * resting, `every frame while it works (drew ${working} in 0.3 s)`);
  } finally { ctx.done(); }
});

test('your agents: a chip each in the bottom bar (a dot while one works, its usage when it says), a card with its sessions here and what is connected, and Connect after saying which files change', async () => {
  const ctx = await binsMap();
  try {
    const where = () => ctx.root.querySelector('.bn-status-where');
    const chip = id => where().querySelectorAll('button').find(node => node.dataset.agent === id);
    const card = () => ctx.root.querySelector('#bn-agent-panel');
    const shell = ctx.root.querySelector('.st-bins'), press = node => { assert.ok(node, 'a control to click'); shell.dispatch('click', { target: node }); };
    const own = ctx.posts.filter(post => post.type === 'map/agents');
    assert.equal(own.length, 1, 'the chips ask once on their own');
    const agent = (id, name, over) => ({ id, name, state: 'ready', tools: true, hooks: true, reads: true, ai: false, files: ['/Users/someone/.' + id + '/config.toml', '/Users/someone/.' + id + '/hooks.json'], ...over });
    const agents = [
      agent('claude', 'Claude Code', { ai: true, files: ['/Users/someone/.claude.json', '/Users/someone/.claude/settings.json'] }),
      agent('codex', 'Codex', { tools: false, hooks: false, usage: { from: 'log', asOf: 1, windows: [{ label: '5-hour', used: 0, reset: true }, { label: 'weekly', used: 0, reset: true }] } }),
      agent('grok', 'Grok'),
      agent('antigravity', 'Antigravity', { usage: { from: 'cli', asOf: 1, windows: [{ label: 'weekly', used: 33, resetsAt: Date.now() + 6 * 86400_000 }] } }),
      agent('cursor', 'Cursor', { state: 'missing', tools: false, hooks: null, reads: null }),
    ];
    ctx.view.receive({ type: 'map/agents', req: own[0].req, agents, providers: [], editable: true });
    await sleep(5);
    assert.deepEqual(where().querySelectorAll('button').map(node => node.dataset.agent), ['claude', 'codex', 'grok', 'antigravity'], 'Cursor’s CLI is not installed and no session of it shows: no chip');
    assert.match(text(chip('antigravity')), /Antigravity33%/);
    assert.match(chip('antigravity').getAttribute('title'), /33% of its weekly limit used, resets/);
    assert.match(text(chip('codex')), /Codex0%/);
    assert.match(chip('codex').getAttribute('title'), /not connected to Yamori/);
    assert.ok(!chip('claude').className.includes('live'));

    // A Claude Code session at work: its chip gets the dot.
    const t = Date.now();
    await ctx.show(payload({ from: t - 10 * M, to: t, problems: [], sentences: [], changed: [],
      sessions: [{ id: 'c1', agent: 'claude', title: 'Add a yearly plan', startedAt: t - 10 * M, lastEventAt: t, state: 'live' }], moves: { c1: [] } }));
    assert.ok(chip('claude').className.includes('live'), 'working now');
    assert.ok(chip('claude').querySelector('.bn-agent-live'));

    // Codex's card: its sessions here (from its logs) and what is connected.
    assert.equal(card().hidden, true);
    press(chip('codex'));
    assert.equal(card().hidden, false);
    const asked = ctx.posts.filter(post => post.type === 'map/agentSessions').at(-1);
    assert.equal(asked.agent, 'codex');
    assert.match(text(card()), /Codex.*Signed in.*Reading…/);
    ctx.view.receive({ type: 'map/agentSessions', req: asked.req, agent: 'codex', total: 3, reading: true, sessions: [
      { id: 'x1', title: 'Fix the timeouts', startedAt: t - 90 * M, lastEventAt: t - 60 * M, state: 'done', edits: 4 },
      { id: 'x2', title: 'Rename the plans', startedAt: t - 3 * 86400_000, lastEventAt: t - 3 * 86400_000, state: 'idle', edits: 1 },
    ] });
    await sleep(5);
    assert.match(text(card()), /In this project · 3 sessions.*Fix the timeouts.*1 h ago.*Rename the plans/);
    assert.match(text(card()), /Yamori reads its sessions.*Yamori’s tools aren’t in its settings.*Yamori’s hooks aren’t in its settings.*plain words come from another agent/);
    const sessionRow = card().querySelectorAll('button').find(node => node.dataset.id === 'x1');
    assert.equal(sessionRow.dataset.bins, 'sessionOpen', 'a session opens as search opens one');

    // Connect: first it says which files change, then it asks the host.
    const connect = () => card().querySelectorAll('button').find(node => node.dataset.bins === 'agentConnect');
    press(connect());
    assert.match(text(card()), /Adds Yamori’s tools and hooks to Codex’s settings: ~\/\.codex\/config\.toml and ~\/\.codex\/hooks\.json\. Your own settings stay as they are\./);
    assert.ok(!ctx.posts.some(post => post.type === 'map/agents' && post.connect), 'nothing is changed on the first click');
    press(connect());
    const request = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    assert.equal(request.connect, 'codex');
    ctx.view.receive({ type: 'map/agents', req: request.req, providers: [], editable: true, connected: { agent: 'codex', lines: ['Codex: connected', 'Codex: hooks added'] },
      agents: agents.map(one => one.id === 'codex' ? { ...one, tools: true, hooks: true } : one) });
    await sleep(5);
    assert.match(text(card()), /Codex: connected · Codex: hooks added\. Start a new Codex session to use Yamori’s tools\. Codex asks you to trust a new hook once: open \/hooks in Codex\./);
    assert.equal(connect(), undefined, 'connected: no Connect');
    assert.match(text(card()), /Yamori’s tools: it can look up the map.*Hooks: after a search or read/);

    // Use it for Yamori's words: the Pseudocode setting's provider.
    press(card().querySelectorAll('button').find(node => node.dataset.bins === 'agentWords'));
    const words = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    assert.deepEqual(words.save, { scope: 'pseudocode', value: { provider: 'codex', model: '', speed: 'default' } });

    // The × closes it; Settings lists every agent, Cursor too.
    ctx.view.receive({ type: 'map/agents', req: words.req, providers: [], editable: true, agents });
    press(card().querySelectorAll('button').find(node => node.dataset.bins === 'agentClose'));
    assert.equal(card().hidden, true);
    press(shell.querySelectorAll('button').find(node => node.dataset.bins === 'agentsToggle'));
    const settings = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    ctx.view.receive({ type: 'map/agents', req: settings.req, providers: [], editable: true, agents });
    const panel = ctx.root.querySelector('#bn-agents-panel');
    assert.match(text(panel), /Agents.*Claude Code.*Signed in · working now · connected.*Codex.*not connected.*Antigravity.*33% used.*Cursor.*CLI not installed/);
    press(panel.querySelectorAll('button').find(node => node.dataset.agent === 'grok'));
    assert.equal(panel.hidden, true, 'Settings closes: the card docks beside the map');
    assert.equal(card().hidden, false);
    assert.match(text(card()), /Grok/);
  } finally { ctx.done(); }
});

test('usage Claude Code and Grok keep to themselves: Show usage on Claude Code\'s card (asked once, saying what changes), waiting until a terminal session sends it, Stop puts it back; Grok\'s last run-out is a dated past event, not usage', async () => {
  const ctx = await binsMap();
  try {
    const shell = ctx.root.querySelector('.st-bins'), press = node => { assert.ok(node, 'a control to click'); shell.dispatch('click', { target: node }); };
    const where = () => ctx.root.querySelector('.bn-status-where');
    const chip = id => where().querySelectorAll('button').find(node => node.dataset.agent === id);
    const card = () => ctx.root.querySelector('#bn-agent-panel');
    const button = bins => card().querySelectorAll('button').find(node => node.dataset.bins === bins);
    const hitAt = Date.now() - 2 * 3600_000;
    const claude = { id: 'claude', name: 'Claude Code', state: 'ready', tools: true, hooks: true, reads: true, ai: true, relay: false, files: ['/Users/someone/.claude.json', '/Users/someone/.claude/settings.json'] };
    const grok = { id: 'grok', name: 'Grok', state: 'ready', tools: true, hooks: true, reads: true, ai: false, files: [],
      lastLimit: { at: hitAt, hours: 24, model: 'grok-4.7', tokens: { used: 607753, limit: 600000 } } };
    const own = ctx.posts.filter(post => post.type === 'map/agents')[0];
    ctx.view.receive({ type: 'map/agents', req: own.req, providers: [], editable: true, agents: [claude, grok] });
    await sleep(5);
    assert.equal(text(chip('grok')), 'Grok', 'no number: Grok says its usage only in /usage');
    assert.doesNotMatch(chip('grok').getAttribute('title'), /limit/);
    press(chip('grok'));
    assert.match(text(card()), /Usage: Grok shows it only in its own \/usage screen.*It last ran out of its free allowance for grok-4\.7 at .*\(607,753 of 600,000 tokens over 24 hours\); that frees up as those hours pass\./);
    assert.doesNotMatch(text(card().querySelector('.bn-agent-sub')), /limit/, 'not in its state line: it is not how much is used now');
    assert.equal(button('agentUsage'), undefined, 'Grok has nothing to turn on');

    press(chip('claude'));
    assert.match(text(card()), /Usage: Claude Code gives it only to its status line/);
    press(button('agentUsage'));
    assert.match(text(card()), /Puts a small relay in front of Claude Code’s status line, in ~\/\.claude\/settings\.json\. It keeps the usage Claude Code gives it, in ~\/\.yamori\/usage, then runs your status line as before\. Stop showing usage puts yours back\./);
    assert.ok(!ctx.posts.some(post => post.claudeUsage), 'nothing changes on the first click');
    press(button('agentUsage'));
    const show = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    assert.equal(show.claudeUsage, 'show');
    ctx.view.receive({ type: 'map/agents', req: show.req, providers: [], editable: true, connected: { agent: 'claude', lines: ['Claude Code: usage shown; your status line runs as before'] },
      agents: [{ ...claude, relay: true }, grok] });
    await sleep(5);
    assert.match(text(card()), /Usage: waiting for its status line\. Claude Code runs it only in a terminal; sessions in the Claude desktop app don’t send it/);
    assert.equal(text(chip('claude')), 'Claude Code', 'no number until one arrives');
    // A Claude Code session in a terminal updates its status line: opening the card again shows it.
    press(button('agentClose'));
    press(chip('claude'));
    // The chips' own request (sent when a card opens, one at a time) brings the numbers.
    const again = ctx.posts.filter(post => post.type === 'map/agents' && !post.claudeUsage && !post.connect).at(-1);
    assert.ok(again && again.req !== own.req, 'a card asks again');
    const usage = { from: 'statusline', asOf: Date.now(), windows: [{ label: '5-hour', used: 23, resetsAt: Date.now() + 3600_000 }, { label: 'weekly', used: 61, resetsAt: Date.now() + 3 * 86400_000 }] };
    ctx.view.receive({ type: 'map/agents', req: again.req, providers: [], editable: true, agents: [{ ...claude, relay: true, usage }, grok] });
    await sleep(5);
    assert.match(text(card()), /Usage: from its status line, while a session is open in a terminal/);
    assert.match(text(card()), /23% of its 5-hour limit used.*61% of its weekly limit used/);
    assert.equal(text(chip('claude')), 'Claude Code61%', 'the chip shows the fuller limit');
    press(button('agentUsageStop'));
    assert.equal(ctx.posts.filter(post => post.type === 'map/agents').at(-1).claudeUsage, 'stop', 'Stop needs no second click: it only puts yours back');
  } finally { ctx.done(); }
});
