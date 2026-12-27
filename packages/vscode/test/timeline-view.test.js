'use strict';
// "Your project's history" T3 (src/views/timeline-view.js) in the bins map, fake DOM. Since
// v8 U1 the river is always under the map and its card is the map's one panel. Before that:
// History opened the river under the map (axis, commit nodes and ticks, now, a lane per
// author with session trails, a worktree fork, lane geckos), the line picks the latest
// commit that changed a card, its steps glow (the job past 3), earlier ones keep an
// afterglow, the card says the digest's sentence, You asked and It decided, and opens versions,
// and the arrows step through commits. Example data: Ledgerly.
const test = require('node:test'), assert = require('node:assert/strict');
const { fakeDocument } = require('./helpers/fake-dom');

const text = node => !node ? '' : typeof node === 'string' ? node : typeof node === 'object' && 'text' in node && !node.tagName ? node.text : (node.children || []).map(text).join('');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const all = (root, cls) => { const out = []; const walk = node => { for (const child of node.children || []) { if (child.classList?.contains(cls)) out.push(child); walk(child); } }; walk(root); return out; };

async function binsMap({ reduce = true, openedBefore } = {}) {
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), posts = [];
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(callback, 0);
  global.matchMedia = () => ({ matches: reduce });
  const view = mountStages(root, message => posts.push(message));
  view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', rev: 1, ...(openedBefore ? { openedBefore } : {}) });
  await sleep(5);
  const parts = ['billing', 'login', 'emails', 'seats'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1), summary: 'Does ' + id, entry: id + '.ts', pending: 0, stale: 0,
    stages: id === 'billing' ? ['plans', 'checkout', 'renewals', 'refunds'].map(stage => ({ id: 'billing-' + stage, name: stage })) : [{ id: id + '-s', name: 'S' }] }));
  view.receive({ type: 'map/parts', req: 0, rev: 1, parts, links: [], codeLinks: [], shared: [] });
  await sleep(10);
  const job = id => (root.querySelector('.bn-binlist')?.children || []).find(node => node.dataset.bin === 'job:' + id);
  const chip = (part, stage) => all(job(part) || { children: [] }, 'bn-chip').find(node => node.dataset.stage === stage);
  const bin = key => (root.querySelector('.bn-binlist')?.children || []).find(node => node.dataset.bin === key);
  const click = (action, match = () => true) => root.querySelector('.st-bins').dispatch('click', { target: root.querySelector('.st-bins').querySelectorAll('button').find(node => node.dataset.bins === action && match(node)) });
  // Into a part on the map (its focus): enter is async.
  const enter = async target => { root.querySelector('.st-bins').dispatch('click', { target }); await sleep(20); };
  return { root, view, posts, job, chip, bin, click, enter, done: () => { delete global.requestAnimationFrame; delete global.matchMedia; } };
}

const DAY = 86_400_000, H = 3_600_000;
const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const at = (days, h, m = 0) => { const d = new Date(NOW - days * DAY); d.setHours(h, m, 0, 0); return d.getTime(); };
const sha = n => String(n).repeat(40).slice(0, 40);
const step = (part, stage, n = 0) => ({ id: part + '/' + stage + '/' + n, part, stage, file: 'src/' + stage + '.ts', symbol: stage + n });
// Two weeks of Ledgerly: Ada's commits, Claude Code and Codex sessions (one in its own worktree).
function page() {
  return {
    page: { commits: [
      { sha: sha('a'), ts: at(1, 11, 5), author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'codex', session: 'x6', merge: false },
      { sha: sha('b'), ts: at(2, 2, 50), author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'claude', session: 'c3', merge: false },
      { sha: sha('c'), ts: at(3, 15, 40), author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'codex', session: 'x5', merge: false },
      { sha: sha('d'), ts: at(4, 18, 40), author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'you', merge: false },
      { sha: sha('e'), ts: at(10, 9, 48), author: { name: 'Ben Ito', initials: 'BI' }, lane: 'person:ben@ledgerly.example', merge: false },
    ] },
    sessions: [
      { id: 'x6', agent: 'codex', title: 'Personalise the welcome email', start: at(1, 10, 20), end: at(1, 11, 4), worktree: false, snapshots: 0 },
      { id: 'c3', agent: 'claude', title: 'Add a yearly plan', start: at(2, 2, 9), end: at(2, 2, 50), worktree: false, snapshots: 4 },
      { id: 'x5', agent: 'codex', title: 'Prorate refunds', start: at(3, 14, 30), end: at(3, 15, 36), worktree: true, snapshots: 0 },
    ],
    now: NOW,
  };
}
const cards = () => ({ cards: {
  [sha('a')]: { small: false, steps: [step('emails', 'emails-s')] },
  [sha('b')]: { small: false, steps: [step('billing', 'billing-plans'), step('billing', 'billing-plans', 1)] },
  [sha('c')]: { small: false, steps: [step('billing', 'billing-refunds')] },
  [sha('d')]: { small: true, steps: [] },
  [sha('e')]: { small: false, steps: [step('billing', 'billing-checkout')] },
} });
const digest = { sha: sha('b'), session: page().sessions[1], redo: 'f'.repeat(40), digest: {
  sha: sha('b'), parent: sha('c'), small: false,
  sentence: { text: 'Customers can now pay yearly and get 20% off. Before, every plan was monthly.', key: 'k', steps: [], evidence: { sha: sha('b'), parent: sha('c'), logRefs: [] } },
  rows: [
    { label: 'You asked', text: '“Add a yearly plan for Pro and Team, 20% off monthly.”', evidence: {} },
    { label: 'It decided', text: '“Legacy Starter isn\'t covered by the request. I\'ll assume it should be eligible too.”', evidence: {} },
    { label: 'It left', text: 'It said “I\'ll come back to refund.ts for yearly plans later.” It didn\'t.', evidence: {} },
  ] } };
const hm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

test('the river is always under the map (no History button): day axis, nodes and ticks, now, a lane per author, trails, a worktree fork, lane geckos; the line is at now and folds to a strip', async () => {
  const ctx = await binsMap();
  try {
    const wrap = ctx.root.querySelector('.bn-mapwrap');
    assert.ok(wrap.className.includes('bn-tl-on'), 'the map makes room for it (CSS)');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/timeline'), [{ type: 'agentView/timeline' }]);
    assert.equal(ctx.root.querySelector('.st-bins').querySelectorAll('button').find(node => node.dataset.bins === 'history'), undefined, 'no History button');
    assert.equal(text(all(ctx.root.querySelector('.bn-tl-river'), 'bn-tl-lanelabel')[0]), 'Changes on ⎇reading…', 'until the history arrives');
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river');
    assert.deepEqual(all(river, 'bn-tl-lanelabel').map(text), ['Changes on ⎇this folder', 'AOBIPeople', 'Claude Code', 'Codex'], 'the branch first, people in one row, then the agents in their order');
    assert.deepEqual(all(river, 'bn-tl-initials').map(text), ['AO', 'BI'], 'each person’s commit is their circle');
    assert.deepEqual(all(river, 'bn-tl-person').map(node => node.className.includes('you')), [true, false], 'yours is marked');
    const commits = all(river, 'bn-tl-commit');
    assert.equal(commits.length, 5);
    assert.deepEqual(commits.map(node => all(node, 'bn-tl-node').length), [1, 1, 1, 0, 1], 'the small commit is a tick');
    assert.equal(all(river, 'bn-tl-tick').length, 1);
    assert.equal(all(river, 'bn-tl-trail').length, 3);
    assert.equal(all(river, 'bn-tl-fork').length, 1, 'the worktree session forks below its lane');
    assert.match(text(river), /own worktree/);
    assert.match(text(river), /now/);
    const days = all(river, 'bn-tl-day').map(text);
    assert.ok(days.includes('DEC TUE 1') || days.some(day => /^DEC /.test(day)), 'the month starts a label');
    assert.equal(all(river, 'bn-tl-gecko').filter(node => node.parentNode === river.children[0]).length, 2, 'a gecko per agent lane');
    // The line is at now: no commit picked, no digest asked; the panel says what needs you.
    assert.equal(text(river.querySelector('.bn-tl-tag')), 'Now · Sun 6 Dec · 12:00');
    assert.equal(ctx.posts.filter(post => post.type === 'agentView/timelineDigest').length, 0);
    assert.ok(!commits.some(node => node.className.includes('on')));
    assert.equal(text(ctx.root.querySelector('.bn-tl-card').querySelector('h2')), 'From your agents’ logs');
    assert.equal(text(ctx.root.querySelector('.bn-tl-card').querySelector('.bn-tl-source')), 'Yamori reads your agents’ logs on this computer and checks what they did against your code.');
    assert.equal(text(ctx.root.querySelector('.bn-tl-card').querySelector('.bn-tl-calm')), 'Nothing in them needs you.');
    assert.equal(text(ctx.root.querySelector('.bn-tl-cap')), 'LEDGERLY · NOW');
    assert.equal(ctx.root.querySelector('.bn-tl-banner').hidden, true);
    assert.match(text(river.querySelector('.bn-tl-legend')), /problem found/, 'one marker, one legend');
    // Folded: the spine only; again: the lanes.
    const fold = river.querySelector('.bn-tl-fold');
    fold.dispatch('click');
    assert.ok(river.className.includes('folded'));
    assert.equal(fold.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(all(river, 'bn-tl-lanelabel').map(text), ['Changes on ⎇this folder']);
    assert.equal(all(river, 'bn-tl-trail').length, 0);
    river.querySelector('.bn-tl-fold').dispatch('click');
    assert.equal(all(river, 'bn-tl-trail').length, 3);
  } finally { ctx.done(); }
});

test('a narrow pane: the river is drawn at its own width, shows the days that fit, and now stays in view (nothing past its edge)', async () => {
  const ctx = await binsMap();
  try {
    const river = ctx.root.querySelector('.bn-tl-river');
    river.clientWidth = 420;
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    const days = all(river, 'bn-tl-day');
    assert.ok(days.length >= 4 && days.length <= 7, days.length + ' days in 420px');
    assert.ok(days.every(day => parseFloat(day.style.left) <= 420 - 28), 'every day label inside the river');
    const tag = text(river.querySelector('.bn-tl-tag'));
    assert.match(tag, /^Now/, 'now is in view');
    // A wide pane: two weeks, as before.
    river.clientWidth = 1200;
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    assert.ok(all(river, 'bn-tl-day').length >= 14);
  } finally { ctx.done(); }
});

test('the selected commit: its steps glow (the job past three), earlier ones keep an afterglow; the card shows the digest and reuses the actions', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const head = ctx.root.querySelector('.bn-tl-head');
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.match(text(head), /^Sat 5 Dec · /, 'left from now: the latest change');
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.match(text(head), /^Fri 4 Dec · /, 'left: the commit before');
    // Its two steps sit in one stage: that stage's chip on Billing glows.
    assert.ok(ctx.chip('billing', 'billing-plans').className.includes('bn-tl-lit'));
    assert.ok(!ctx.job('billing').className.includes('bn-tl-lit'));
    // Refunds changed the day before: an afterglow, fainter with age.
    assert.ok(ctx.chip('billing', 'billing-refunds').className.includes('bn-tl-after'));
    assert.ok(!ctx.chip('emails', 'emails-s')?.className.includes('bn-tl-lit'), 'later commits do not glow');
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...digest });
    const card = ctx.root.querySelector('.bn-tl-card');
    assert.match(text(card), /^FRI 4 DEC · \d\d:\d\dbbbbbbbClaude Code · session \d\d:\d\d–\d\d:\d\dCustomers can now pay yearly and get 20% off\. Before, every plan was monthly\./);
    // Scrubbed (v8 U3): the digest's sentence, You asked and It decided; no other rows, no Redo.
    assert.match(text(card), /You asked“Add a yearly plan for Pro and Team, 20% off monthly\.”It decided“Legacy Starter isn't covered by the request\. I'll assume it should be eligible too\.”See this session as versions$/);
    assert.doesNotMatch(text(card), /It left|Redo/);
    const buttons = card.querySelectorAll('button');
    assert.deepEqual(buttons.map(text), ['See this session as versions']);
    // The session as versions: the existing versions view of that session (Redo is there).
    buttons[0].dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').at(-1), { type: 'agentView/versions', sessionId: 'c3' });
    assert.equal(ctx.root.querySelector('.bn-av-versions').hidden, false);
    ctx.root.querySelector('.bn-av-vback').dispatch('click');
    assert.match(text(head), /^Fri 4 Dec · /, 'back: the same place on the timeline');
    // Five changed steps: the job glows instead.
    head.dispatch('keydown', { key: 'Home' });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, cards: { [sha('e')]: { small: false, steps: ['plans', 'checkout', 'renewals', 'refunds'].map(stage => step('billing', 'billing-' + stage)) } } });
    assert.ok(ctx.job('billing').className.includes('bn-tl-lit'));
    assert.ok(!ctx.chip('billing', 'billing-plans').className.includes('bn-tl-lit'));
    // A commit with no agent log: its author, the code-only line, no rows.
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, sha: sha('e'), digest: { sha: sha('e'), parent: sha('a'), small: false, sentence: { text: 'Prices at checkout now include tax for UK and EU customers.' }, codeOnly: 'From the code only. No agent log for this commit.', rows: [] } });
    assert.match(text(ctx.root.querySelector('.bn-tl-card')), /BIBen ItoPrices at checkout now include tax for UK and EU customers\.From the code only\. No agent log for this commit\.$/);
  } finally { ctx.done(); }
});

test('the arrows step through commits that changed a card (small ones skipped); a lane gecko crawls inside its session unless motion is reduced', async () => {
  for (const reduce of [false, true]) {
    const ctx = await binsMap({ reduce });
    try {
        ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
      ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
      const head = ctx.root.querySelector('.bn-tl-head');
      const visited = [];
      for (let n = 0; n < 5; n++) { head.dispatch('keydown', { key: 'ArrowLeft' }); visited.push(text(head).slice(0, 10)); }
      assert.deepEqual(visited, ['Sat 5 Dec ', 'Fri 4 Dec ', 'Thu 3 Dec ', 'Thu 26 Nov', 'Thu 26 Nov'], 'from now; the README tick is skipped; the first stays');
      head.dispatch('keydown', { key: 'End' }); head.dispatch('keydown', { key: 'ArrowLeft' });
      head.dispatch('keydown', { key: 'ArrowLeft' });
      // Fri 4 Dec 02:50 is the end of Claude Code's session: its gecko is there, crawling.
      const plot = ctx.root.querySelector('.bn-tl-plot');
      const claude = all(plot, 'bn-tl-gecko').filter(node => node.parentNode === plot)[0];
      assert.ok(claude.className.includes('crawl'));
      assert.equal(claude.style.backgroundPosition === '0px 0', reduce, reduce ? 'reduced motion: one still pose' : 'a crawl frame');
    } finally { ctx.done(); }
  }
});

test('more than five authors: five lanes, the last "+N more"', async () => {
  const ctx = await binsMap();
  try {
    const base = page();
    const extra = ['aider', 'gemini', 'cline'].map((agent, n) => ({ id: agent, agent, title: agent, start: at(5 + n, 9), end: at(5 + n, 10), worktree: false, snapshots: 0 }));
    ctx.view.receive({ type: 'map/timeline', req: 0, ...base, sessions: [...base.sessions, ...extra] });
    assert.deepEqual(all(ctx.root.querySelector('.bn-tl-river'), 'bn-tl-lanelabel').map(text), ['Changes on ⎇this folder', 'AOBIPeople', 'Claude Code', 'Codex', 'aider', '+2 more']);
    // Dragged by its top edge (bins-edges.js), a lane for as many as fit: all of them in a tall one,
    // and in a short one the rest are counted.
    const edge = all(ctx.root, 'bn-edge').find(node => node.className.includes('river')), labels = () => all(ctx.root.querySelector('.bn-tl-river'), 'bn-tl-lanelabel').map(text).slice(1);
    const key = name => edge.dispatch('keydown', { key: name, preventDefault() {}, stopPropagation() {} });
    key('End');
    assert.deepEqual([labels().length, labels().some(label => /more$/.test(label))], [6, false]);
    key('Home');
    assert.deepEqual(labels(), [], 'the strip has none');
    key('ArrowUp');
    assert.deepEqual(labels(), ['+6 more']);
    key('ArrowUp');
    assert.deepEqual(labels(), ['AOBIPeople', '+5 more']);
  } finally { ctx.done(); }
});

// T4: filter and zoom.
const refundDigest = { sha: sha('c'), session: page().sessions[2], digest: {
  sha: sha('c'), parent: sha('d'), small: false,
  sentence: { text: 'Refunds are now worked out from the days left in the current month, for every plan.' },
  rows: [
    { label: 'You asked', text: '“Make refunds prorated by days left.”' },
    { label: 'It decided', text: '“I\'ll assume yearly plans count by days left in the month too.”' },
    { label: 'It left', text: 'It said “I\'ll add a yearly test to refund.ts later.” It didn\'t.' },
  ],
  tests: { text: '12 tests in refund.test.ts ran and passed. None of them use “yearly”.' } } };

test('in a part on the map (its focus): the panel is its rules, then every change to it, newest first; other commits and lanes dim; the 3 Dec refund is two clicks away; Back to everything', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river');
    const asked = () => ctx.posts.filter(post => post.type === 'agentView/timelineDigest').map(post => post.sha);
    // Click 1: into Billing on the map.
    await ctx.enter(ctx.job('billing'));
    const card = ctx.root.querySelector('.bn-tl-card');
    assert.equal(text(card.querySelector('.bn-tl-fhead')), 'BillingBack to everything');
    assert.match(text(card), /Rules for agents hereReading AGENTS\.md…/, 'its rules are read again');
    assert.ok(ctx.posts.some(post => post.type === 'agentView/rules'));
    ctx.view.receive({ type: 'map/rules', req: 0, view: { ok: true, trusted: true, confirmed: false, claude: 'add', rules: [], parts: { billing: { name: 'Billing', folder: 'src/billing/', dirs: ['src/billing/'] } } } });
    assert.deepEqual(card.querySelectorAll('.bn-tl-sub').map(text), ['Rules for agents here', 'Whole repo, applies here too', 'Changes to Billing']);
    assert.match(text(card), /Rules·None yetAdd ruleWhole repo, applies here tooNo rules for Billing yet\.No rules for the whole repo yet\./);
    assert.match(text(ctx.root.querySelector('.bn-tl-cap')), /^LEDGERLY › BILLING · NOW$/);
    assert.deepEqual(all(river, 'bn-tl-commit').map(node => node.className.includes(' out')), [true, false, false, true, false], 'the emails commit and the README tick dim');
    assert.ok(all(river, 'bn-tl-trail').find(node => node.dataset.session === 'x6').className.includes('out'), 'its session dims');
    // Newest first, one sentence a row; each row's digest is asked for; at now none is open.
    const rows = () => card.querySelectorAll('.bn-tl-rowbtn');
    assert.deepEqual(rows().map(row => row.dataset.sha), [sha('b'), sha('c'), sha('e')]);
    for (const commit of [sha('b'), sha('c'), sha('e')]) assert.ok(asked().includes(commit));
    assert.equal(all(card, 'bn-tl-row').filter(row => row.className.includes('open')).length, 0);
    // Click 2: the 3 Dec row opens, with its digest; the map shows Billing as it was then.
    rows()[1].dispatch('click');
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...refundDigest });
    const open = all(card, 'bn-tl-row').find(row => row.className.includes('open'));
    assert.equal(open.querySelector('.bn-tl-rowbtn').dataset.sha, sha('c'));
    assert.match(text(open), /^3 Dec\d\d:\d\dRefunds are now worked out from the days left in the current month, for every plan\.You asked“Make refunds prorated by days left\.”It decided“I'll assume yearly plans count by days left in the month too\.”cccccccc?$/);
    assert.match(text(river.querySelector('.bn-tl-tag')), /^Thu 3 Dec · /, 'the line moved to it');
    assert.ok(ctx.bin('stage:billing-refunds').className.includes('bn-tl-lit'), 'its step glows');
    // Back to everything: the system again, the line where it was.
    card.querySelector('.bn-tl-showall').dispatch('click');
    await sleep(20);
    assert.equal(card.querySelector('.bn-tl-fhead'), null);
    assert.match(text(card), /^THU 3 DEC/, 'the card again, at the same place');
  } finally { ctx.done(); }
});

test('in a stage: its changes only, and the arrows stay inside it; Esc on the map goes up a level and the panel follows', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const card = ctx.root.querySelector('.bn-tl-card');
    await ctx.enter(ctx.chip('billing', 'billing-refunds'));
    assert.equal(text(card.querySelector('.bn-tl-fhead')), 'refundsBack to everything');
    assert.equal(card.querySelectorAll('.bn-tl-rowbtn').length, 1);
    // Up to Billing: every change to it; the arrows stay inside it.
    ctx.root.querySelector('.st-bins').dispatch('keydown', { key: 'Escape', target: ctx.root.querySelector('.st-canvas-html') });
    await sleep(20);
    assert.equal(text(card.querySelector('.bn-tl-fhead')), 'BillingBack to everything');
    const head = ctx.root.querySelector('.bn-tl-head');
    const visited = [];
    head.dispatch('keydown', { key: 'End' }); head.dispatch('keydown', { key: 'ArrowLeft' });
    for (let n = 0; n < 3; n++) { visited.push(text(head).slice(0, 9)); head.dispatch('keydown', { key: 'ArrowLeft' }); }
    assert.deepEqual(visited, ['Fri 4 Dec', 'Thu 3 Dec', 'Thu 26 No'], 'Billing’s changes only: no emails commit');
  } finally { ctx.done(); }
});

test('See this session as versions zooms into the versions view; Back returns to the same line and focus', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const card = ctx.root.querySelector('.bn-tl-card');
    await ctx.enter(ctx.job('billing'));
    card.querySelectorAll('.bn-tl-rowbtn').find(row => row.dataset.sha === sha('b')).dispatch('click');
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...digest });
    const open = all(card, 'bn-tl-row').find(row => row.className.includes('open'));
    assert.equal(open.querySelector('.bn-tl-rowbtn').dataset.sha, sha('b'));
    const tag = text(ctx.root.querySelector('.bn-tl-tag'));
    open.querySelectorAll('button').find(button => text(button) === 'See this session as versions').dispatch('click');
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').at(-1), { type: 'agentView/versions', sessionId: 'c3' });
    const versions = ctx.root.querySelector('.bn-av-versions');
    assert.equal(versions.hidden, false);
    versions.querySelector('.bn-av-vback').dispatch('click');
    assert.equal(versions.hidden, true);
    assert.equal(text(ctx.root.querySelector('.bn-tl-tag')), tag, 'the same place on the line');
    assert.equal(text(card.querySelector('.bn-tl-fhead')), 'BillingBack to everything', 'the same focus');
    assert.equal(all(card, 'bn-tl-row').find(row => row.className.includes('open')).querySelector('.bn-tl-rowbtn').dataset.sha, sha('b'));
  } finally { ctx.done(); }
});

test('since you last looked: the line stays at now, the river shades what came since and the caption says when', async () => {
  const away = at(3, 12, 0);
  const ctx = await binsMap({ openedBefore: away });
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river'), head = ctx.root.querySelector('.bn-tl-head');
    assert.equal(text(river.querySelector('.bn-tl-tag')), 'Now · Sun 6 Dec · 12:00');
    assert.match(text(river), /since you last looked/);
    assert.equal(all(river, 'bn-tl-awayband').length, 1);
    assert.equal(text(ctx.root.querySelector('.bn-tl-cap')), 'LEDGERLY · NOW · SINCE YOU LAST LOOKED (THU 3 DEC, 12:00)');
    assert.equal(ctx.posts.filter(post => post.type === 'agentView/timelineDigest').length, 0, 'nothing picked at now');
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.match(text(head), /^Sat 5 Dec/);
  } finally { ctx.done(); }
  // Nothing changed since the last visit: no shading.
  const quiet = await binsMap({ openedBefore: at(0, 9, 0) });
  try {
    quiet.view.receive({ type: 'map/timeline', req: 0, ...page() });
    quiet.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    assert.doesNotMatch(text(quiet.root.querySelector('.bn-tl-river')), /since you last looked/);
    assert.equal(text(quiet.root.querySelector('.bn-tl-cap')), 'LEDGERLY · NOW');
  } finally { quiet.done(); }
});

test('Shift selects a range; Copy PR description copies its sentences and digests with shas and log lines, oldest first, and only copies', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const head = ctx.root.querySelector('.bn-tl-head'), card = ctx.root.querySelector('.bn-tl-card');
    head.dispatch('keydown', { key: 'End' }); head.dispatch('keydown', { key: 'ArrowLeft' });
    const before = ctx.posts.length;
    head.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true });
    head.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true });
    assert.equal(all(ctx.root.querySelector('.bn-tl-river'), 'bn-tl-range').length, 1, 'a band on the spine');
    const bar = () => card.querySelector('.bn-tl-rangebar');
    assert.equal(text(bar().querySelector('p')), '3 Dec – 5 Dec · 3 changes');
    // Their digests are asked for at once; Copy waits for them.
    const asked = new Set(ctx.posts.filter(post => post.type === 'agentView/timelineDigest').map(post => post.sha));
    assert.ok([sha('a'), sha('b'), sha('c')].every(commit => asked.has(commit)));
    assert.ok(ctx.posts.slice(before).some(post => post.type === 'agentView/timelineDigest' && post.sha === sha('c')));
    assert.equal(text(bar().querySelector('button')), 'Reading 3 commits…');
    assert.ok(bar().querySelector('button').disabled);
    const withLogs = row => ({ ...row, evidence: { logRefs: [{ file: '/Users/ada/.claude/projects/ledgerly/c3.jsonl', line: 5 }, { file: '/Users/ada/.claude/projects/ledgerly/c3.jsonl', line: 3 }] } });
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...digest, digest: { ...digest.digest, rows: digest.digest.rows.map(withLogs) } });
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...refundDigest });
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, sha: sha('a'), session: page().sessions[0], digest: { sha: sha('a'), parent: sha('b'), small: false, sentence: { text: 'The welcome email now names the plan.' }, rows: [{ label: 'It left', text: 'Nothing.', evidence: { logRefs: [{ file: 'x6.jsonl', line: 9 }] } }] } });
    const copy = bar().querySelector('button');
    assert.equal(text(copy), 'Copy PR description');
    const posted = ctx.posts.length;
    copy.dispatch('click');
    const sent = ctx.posts.slice(posted);
    assert.deepEqual(sent.map(post => post.type), ['agentView/copy'], 'it only copies');
    assert.equal(sent[0].kind, 'pr');
    const lines = sent[0].text.split('\n');
    assert.equal(lines[0], '## What changed (3 Dec – 5 Dec)');
    assert.match(lines[2], /^- Refunds are now worked out from the days left in the current month, for every plan\. `ccccccc` · Codex, Thu 3 Dec \d\d:\d\d$/);
    assert.equal(lines[3], '  - You asked: “Make refunds prorated by days left.”');
    assert.match(sent[0].text, /\n- Customers can now pay yearly and get 20% off\. Before, every plan was monthly\. `bbbbbbb` · Claude Code, Fri 4 Dec \d\d:\d\d\n  - You asked: “Add a yearly plan for Pro and Team, 20% off monthly\.” \(log c3\.jsonl:3,5\)\n/);
    assert.match(sent[0].text, /\n  - 12 tests in refund\.test\.ts ran and passed\. None of them use “yearly”\.\n/);
    assert.match(sent[0].text, /\n- The welcome email now names the plan\. `aaaaaaa` · Codex, Sat 5 Dec \d\d:\d\d\n  - It left: Nothing\. \(log x6\.jsonl:9\)\n$/);
    assert.doesNotMatch(sent[0].text, /\/Users\//, 'log files by name, not their folders');
    assert.equal(text(bar().querySelector('button')), 'Copied');
    // Esc clears the range first.
    ctx.root.querySelector('.bn-mapwrap').dispatch('keydown', { key: 'Escape' });
    assert.equal(card.querySelector('.bn-tl-rangebar'), null);
  } finally { ctx.done(); }
});

test('with a filter, the range is its changes; Shift with a click on a node sets the range; small commits are named apart', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const shell = ctx.root.querySelector('.st-bins'), river = ctx.root.querySelector('.bn-tl-river'), card = ctx.root.querySelector('.bn-tl-card');
    // All of it from Thu 26 Nov to Sat 5 Dec: Shift and a click on the oldest node.
    const node = all(river, 'bn-tl-commit').find(item => item.dataset.sha === sha('e'));
    river.dispatch('pointerdown', { target: node, shiftKey: true, button: 0, clientX: 0 });
    assert.equal(text(card.querySelector('.bn-tl-rangebar').querySelector('p')), '26 Nov – 6 Dec · 4 changes, 1 small', 'from the line (now) to it');
    // In Billing: the same range holds only Billing's changes.
    await ctx.enter(ctx.job('billing'));
    assert.equal(text(card.querySelector('.bn-tl-rangebar').querySelector('p')), '26 Nov – 6 Dec · 3 changes to Billing');
    for (const found of [digest, refundDigest, { sha: sha('e'), digest: { sha: sha('e'), parent: sha('a'), small: false, sentence: { text: 'Prices at checkout now include tax for UK and EU customers.' }, codeOnly: 'From the code only. No agent log for this commit.', rows: [] } }])
      ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...found });
    card.querySelector('.bn-tl-rangebar').querySelector('button').dispatch('click');
    const pr = ctx.posts.filter(post => post.type === 'agentView/copy').at(-1).text;
    assert.match(pr, /^## What changed to Billing \(26 Nov – 6 Dec\)\n\n- Prices at checkout now include tax for UK and EU customers\. `eeeeeee` · Ben Ito, Thu 26 Nov \d\d:\d\d · from the code only\n/);
    assert.doesNotMatch(pr, /welcome email/, 'outside the filter');
  } finally { ctx.done(); }
  // Without a filter, the README tick is listed apart.
  const plain = await binsMap();
  try {
    plain.view.receive({ type: 'map/timeline', req: 0, ...page() });
    plain.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const head = plain.root.querySelector('.bn-tl-head');
    head.dispatch('keydown', { key: 'End' }); head.dispatch('keydown', { key: 'ArrowLeft' });
    for (let n = 0; n < 4; n++) head.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true });
    for (const found of ['a', 'b', 'c', 'e']) plain.view.receive({ type: 'map/timelineDigest', req: 0, sha: sha(found), digest: { sha: sha(found), parent: '', small: false, sentence: { text: 'Change ' + found + '.' }, rows: [] } });
    plain.root.querySelector('.bn-tl-rangebar').querySelector('button').dispatch('click');
    assert.match(plain.posts.filter(post => post.type === 'agentView/copy').at(-1).text, /\n\nSmaller commits \(no step changed\): `ddddddd`\.\n$/);
  } finally { plain.done(); }
});


test('a session resumed days later: a trail per stretch, its gecko rests in the gap, and the card dates the session', async () => {
  const ctx = await binsMap();
  try {
    const base = page();
    const resumed = { ...base.sessions[1], start: at(4, 9, 0), end: at(2, 2, 50), spans: [{ start: at(4, 9, 0), end: at(4, 10, 0) }, { start: at(2, 2, 9), end: at(2, 2, 50) }] };
    ctx.view.receive({ type: 'map/timeline', req: 0, ...base, sessions: [base.sessions[0], resumed, base.sessions[2]] });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river'), plot = river.querySelector('.bn-tl-plot');
    const trail = all(river, 'bn-tl-trail').find(node => node.dataset.session === 'c3');
    assert.equal(all(trail, 'bn-tl-glow').length, 2, 'two stretches, two trails');
    // The line on Thu 3 Dec, between the two stretches: Claude Code's gecko rests.
    const head = ctx.root.querySelector('.bn-tl-head');
    head.dispatch('keydown', { key: 'End' }); head.dispatch('keydown', { key: 'ArrowLeft' });
    head.dispatch('keydown', { key: 'ArrowLeft' });
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.match(text(head), /^Thu 3 Dec/);
    const claude = all(plot, 'bn-tl-gecko').filter(node => node.parentNode === plot)[0];
    assert.ok(!claude.className.includes('crawl'));
    head.dispatch('keydown', { key: 'ArrowRight' });
    ctx.view.receive({ type: 'map/timelineDigest', req: 0, ...digest, session: resumed });
    assert.match(text(ctx.root.querySelector('.bn-tl-card')), /Claude Code · session 2 Dec \d\d:\d\d – 4 Dec \d\d:\d\d/);
  } finally { ctx.done(); }
});

// People: one row of circles, shown or hidden from a list that scales to hundreds.
test('people: a list in the right panel (the map and river stay in view) to show or hide each person; hidden people leave the river, the line and the lists', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river'), card = ctx.root.querySelector('.bn-tl-card');
    const label = () => all(river, 'bn-tl-peoplebtn')[0];
    label().dispatch('click');
    assert.equal(river.querySelector('.bn-tl-people'), null, 'nothing over the map or the river');
    const picker = card.querySelector('.bn-tl-people');
    assert.ok(picker, 'the list is the panel on the right');
    assert.equal(text(picker.querySelector('.bn-tl-fhead')), 'People2 peopleDone');
    const rows = () => all(picker, 'bn-tl-personrow');
    assert.deepEqual(rows().map(text), ['AOYou1', 'BIBen Ito1']);
    // Hide Ben: his commit leaves the river at once, the list stays open.
    rows()[1].querySelector('input').checked = false;
    rows()[1].querySelector('input').dispatch('change');
    assert.ok(!all(river, 'bn-tl-commit').some(node => node.dataset.sha === sha('e')));
    assert.equal(card.querySelector('.bn-tl-people'), picker, 'the same list, still open');
    assert.equal(text(picker.querySelector('.bn-tl-fhead')), 'People2 people, 1 hiddenDone');
    assert.match(text(label()), /1 hidden$/);
    // Done: the card again; the line skips his commit, and the filter does not count it.
    picker.querySelector('.bn-tl-showall').dispatch('click');
    assert.equal(card.querySelector('.bn-tl-people'), null);
    const head = ctx.root.querySelector('.bn-tl-head');
    head.dispatch('keydown', { key: 'Home' });
    assert.match(text(head), /^Thu 3 Dec/, 'the first visible change, not Ben’s');
    await ctx.enter(ctx.job('billing'));
    assert.deepEqual(card.querySelectorAll('.bn-tl-rowbtn').map(row => row.dataset.sha), [sha('b'), sha('c')], 'his change is not listed');
    // Show everyone brings him back; Esc closes the list and leaves the filter.
    label().dispatch('click');
    all(card, 'bn-tl-everyone')[0].dispatch('click');
    assert.ok(all(river, 'bn-tl-commit').some(node => node.dataset.sha === sha('e')));
    ctx.root.querySelector('.bn-mapwrap').dispatch('keydown', { key: 'Escape' });
    assert.equal(card.querySelector('.bn-tl-people'), null);
    assert.equal(text(card.querySelector('.bn-tl-fhead')), 'BillingBack to everything', 'Esc closed the list, the focus stays');
    assert.equal(card.querySelectorAll('.bn-tl-rowbtn').length, 3);
  } finally { ctx.done(); }
});

test('hundreds of contributors: the label shows the busiest four and how many more; the list shows 200 and finds the rest by name', async () => {
  const ctx = await binsMap();
  try {
    const base = page();
    const crowd = Array.from({ length: 300 }, (_, n) => ({ sha: (n + 1).toString(16).padStart(40, '0'), ts: at(12, 9, 0) + n * 60_000, author: { name: 'Person ' + n, initials: 'P' + (n % 10) }, lane: 'person:p' + n + '@ledgerly.example', merge: false }));
    // Person 7 commits three times: the busiest after You.
    crowd.push(...[1, 2].map(k => ({ ...crowd[7], sha: (1000 + k).toString(16).padStart(40, '0'), ts: crowd[7].ts + k * 1000 })));
    ctx.view.receive({ type: 'map/timeline', req: 0, ...base, page: { commits: [...base.page.commits, ...crowd] } });
    const river = ctx.root.querySelector('.bn-tl-river');
    const label = all(river, 'bn-tl-peoplebtn')[0];
    assert.equal(all(label, 'bn-tl-avatar').length, 4);
    assert.match(text(label), /People \+298$/);
    label.dispatch('click');
    const picker = ctx.root.querySelector('.bn-tl-card').querySelector('.bn-tl-people');
    assert.equal(all(picker, 'bn-tl-personrow').length, 200);
    assert.deepEqual(all(picker, 'bn-tl-personrow').slice(0, 2).map(text), ['AOYou1', 'P7Person 73'], 'You, then the busiest');
    assert.match(text(picker), /102 more: type a name to find them\./);
    const find = picker.querySelector('.bn-tl-find');
    find.value = 'person 250';
    find.dispatch('input');
    assert.deepEqual(all(picker, 'bn-tl-personrow').map(text), ['P0Person 2501']);
  } finally { ctx.done(); }
});


test('the branch it reads is on the screen: a chip in the river\'s label (it opens the branch list) and the part\'s changes; a detached HEAD says so', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page(), branch: { name: 'main' } });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const river = ctx.root.querySelector('.bn-tl-river');
    assert.equal(text(all(river, 'bn-tl-lanelabel')[0]), 'Changes on ⎇main');
    const chip = all(river, 'bn-tl-branchbtn')[0];
    assert.equal(chip.dataset.bins, 'branchMenu', 'Compare: the river of another branch');
    await ctx.enter(ctx.job('billing'));
    assert.deepEqual(ctx.root.querySelector('.bn-tl-card').querySelectorAll('.bn-tl-sub').map(text).filter(head => head !== 'Whole repo, applies here too'), ['Rules for agents here', 'Changes to Billing on main']);
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page(), branch: { detached: 'c'.repeat(40) } });
    assert.equal(text(all(ctx.root.querySelector('.bn-tl-river'), 'bn-tl-lanelabel')[0]), 'Changes on ⎇detached at ccccccc');
  } finally { ctx.done(); }
});

test('the map header always says which branch is checked out (History open or not); a detached checkout says so; no git, no chip', async () => {
  for (const [head, words] of [[{ name: 'feat/yearly-plans' }, '⎇feat/yearly-plans'], [{ detached: 'c'.repeat(40) }, '⎇detached at ccccccc'], [{}, '']]) {
    const ctx = await binsMap();
    try {
      ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', rev: 1, head });
      await sleep(5);
      const chip = ctx.root.querySelector('.bn-headbranch');
      assert.equal(chip.hidden, !words);
      assert.equal(text(chip), words);
      if (words) assert.match(chip.getAttribute('aria-label'), /^On branch /);
    } finally { ctx.done(); }
  }
});

test('U1: dragged back, a banner says it is the past and steps a later commit added are dashed ghosts; Now (or End) restores the map exactly', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/system', req: 0, part: 'emails', rev: 1, stages: [{ id: 'emails-s', position: 0, name: 'S', gist: 'g', input: 'i', output: 'o', steps: 1, files: ['src/emails-s.ts'], fileCount: 1, stale: false, pinned: false, pending: 0 }] });
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    const added = cards();
    added.cards[sha('a')] = { small: false, steps: [{ ...step('emails', 'emails-s'), added: true }] };
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...added });
    await sleep(5);
    const binlist = ctx.root.querySelector('.bn-binlist');
    const snap = () => JSON.stringify((binlist.children || []).map(node => [node.dataset.bin, node.className, node.dataset.tlAdded || '', all(node, 'bn-chip').map(chip => chip.className + '|' + (chip.dataset.tlAdded || ''))]));
    const now = snap();
    const head = ctx.root.querySelector('.bn-tl-head'), banner = ctx.root.querySelector('.bn-tl-banner');
    assert.equal(banner.hidden, true);
    head.dispatch('keydown', { key: 'ArrowLeft' });
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(banner.hidden, false);
    assert.match(text(banner), /^◷ledgerly as it was on Fri 4 Dec, \d\d:\d\d, right after this change\. Nothing here is live\.Back to now$/);
    assert.ok(ctx.job('emails').className.includes('bn-tl-ghost'), 'Emails came later: a ghost');
    assert.equal(ctx.job('emails').dataset.tlAdded, 'added 5 Dec');
    assert.ok(ctx.chip('emails', 'emails-s').className.includes('bn-tl-ghost'));
    assert.ok(!ctx.job('billing').className.includes('bn-tl-ghost'));
    assert.notEqual(snap(), now);
    assert.equal(ctx.root.querySelector('.bn-tl-nowbtn').hidden, false, 'Now is on the river');
    // Back to now: exactly as it was.
    banner.querySelector('.bn-tl-backnow').dispatch('click');
    assert.equal(snap(), now, 'Back to now restores the map exactly');
    assert.equal(banner.hidden, true);
    head.dispatch('keydown', { key: 'Home' });
    assert.notEqual(snap(), now);
    head.dispatch('keydown', { key: 'End' });
    assert.equal(snap(), now, 'End too');
    ctx.root.querySelector('.bn-tl-river').querySelector('.bn-tl-nowbtn').dispatch('click');
    assert.equal(snap(), now);
  } finally { ctx.done(); }
});

test('the beams follow the map: panning (or zooming) moves the line from the selected change to the step it changed', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const head = ctx.root.querySelector('.bn-tl-head');
    // The selected node and the lit chip have a place on screen; the chip moves with the map.
    // (The fake DOM has no compound selectors: the plot answers the beams' one.)
    let shift = 0;
    const plot = ctx.root.querySelector('.bn-tl-plot'), own = plot.querySelector.bind(plot);
    const node = { getBoundingClientRect: () => ({ left: 400, top: 600, width: 10, height: 10, right: 410, bottom: 610 }) };
    plot.querySelector = selector => selector === '.bn-tl-commit.on .bn-tl-node' ? node : own(selector);
    const lit = ctx.chip('billing', 'billing-plans');
    const place = () => { lit.getBoundingClientRect = () => ({ left: 100 + shift, top: 200, width: 60, height: 20, right: 160 + shift, bottom: 220 }); };
    head.dispatch('keydown', { key: 'ArrowLeft' });
    head.dispatch('keydown', { key: 'ArrowLeft' });
    assert.ok(lit.className.includes('bn-tl-lit'));
    place();
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const end = () => /([\d.]+) ([\d.]+)$/.exec(ctx.root.querySelector('.bn-tl-beam')?.getAttribute('d') || '')?.slice(1).map(Number);
    // The beams are drawn a frame or two later (rAF stubbed with a timer, ~15.6 ms a tick on
    // Windows): wait for them, a bounded while.
    const settle = async want => { for (let tries = 0; tries < 50 && String(end()) !== want; tries++) await sleep(10); };
    await settle('130,222');
    assert.deepEqual(end(), [130, 222], 'the beam ends under the lit chip');
    // A trackpad pan: the map moves, the chip with it, and the beam follows on the next frame.
    shift = 240;
    place();
    ctx.root.querySelector('.st-canvas2').dispatch('wheel', { deltaX: -240, deltaY: 0 });
    await settle('370,222');
    assert.deepEqual(end(), [370, 222], 'the beam follows the chip');
  } finally { ctx.done(); }
});

test('in a part, stage or step: Past sessions here (N), folded; it lists the agent sessions that edited or read it, newest first, and a row opens that session', async () => {
  const ctx = await binsMap();
  try {
    ctx.view.receive({ type: 'map/timeline', req: 0, ...page() });
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    await ctx.enter(ctx.job('billing'));
    const card = ctx.root.querySelector('.bn-tl-card');
    const asked = () => ctx.posts.filter(post => post.type === 'map/pastSessions');
    assert.deepEqual(asked().map(post => [post.part, post.stage]), [['billing', undefined]], 'asked once for the part');
    const past = () => card.querySelector('.bn-tl-past');
    assert.equal(text(past().querySelector('summary')), 'Past sessions here (…)');
    assert.equal(past().open, false, 'folded');
    const req = asked()[0].req;
    ctx.view.receive({ type: 'map/pastSessions', req, part: 'billing', sessions: [
      { sessionId: 'c3', agent: 'claude', title: 'Add a yearly plan', ts: at(2, 2, 50), request: 'Add a yearly plan for Pro and Team, 20% off monthly.', files: ['src/plans.ts'], steps: [], failed: [{ cmd: 'npm test', exit: 1 }], problems: [], edits: 2, reads: 1 },
      { sessionId: 'x5', agent: 'codex', title: 'Prorate refunds', ts: at(3, 15, 36), request: '', files: [], steps: [], failed: [], problems: ['It said tests pass; the last run failed.'], edits: 0, reads: 3 },
    ] });
    assert.equal(text(past().querySelector('summary')), 'Past sessions here (2)');
    // A reply to an older ask changes nothing.
    ctx.view.receive({ type: 'map/pastSessions', req: req - 1, part: 'billing', sessions: [] });
    assert.equal(text(past().querySelector('summary')), 'Past sessions here (2)');
    past().open = true;
    past().dispatch('toggle');
    const rows = past().querySelectorAll('.bn-tl-pastrow');
    assert.equal(rows.length, 2);
    assert.match(text(rows[0]), /^\d+ Dec(Claude Code): “Add a yearly plan for Pro and Team, 20% off monthly\.” · 1 file edited · 1 command failed$/);
    assert.match(text(rows[1]), /Codex: “Prorate refunds” · only read here · 1 problem$/);
    // The same place again asks nothing; the row opens the session beside the map.
    ctx.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    assert.equal(asked().length, 1);
    ctx.root.querySelector('.st-bins').dispatch('click', { target: past().querySelectorAll('.bn-tl-pastrow')[0] });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').map(post => post.sessionId), ['c3']);
    assert.ok(ctx.root.querySelector('.bn-av-versions'), 'the session panel');
  } finally { ctx.done(); }
});

test('the timeline strip uses the cool obsidian tones (no hue-less oklch mixes); Paper and high contrast keep their own', () => {
  const { TIMELINE_STYLE } = require('../src/views/timeline-view');
  const rule = selector => {
    const at = TIMELINE_STYLE.indexOf(selector + ' {');
    assert.ok(at >= 0, selector + ' has a rule');
    return TIMELINE_STYLE.slice(at, TIMELINE_STYLE.indexOf('}', at) + 1);
  };
  const tones = rule('.st-bins');
  for (const [name, value] of [['--tl-bg', 'var(--bn-page)'], ['--tl-side', 'var(--bn-chrome)'], ['--tl-grid', 'var(--bn-hair)'], ['--tl-grid-week', 'var(--bn-border)']])
    assert.ok(tones.includes(`${name}: ${value};`), `${name} is ${value}`);
  assert.doesNotMatch(tones, /in oklch/, 'its own mixes in sRGB, which keeps the hue');
  assert.match(rule('.st-bins .bn-tl-river'), /background: var\(--tl-bg, /, 'the river');
  assert.match(rule('.st-bins .bn-tl-river'), /border-top: 1px solid var\(--bn-hair\)/);
  assert.match(rule('.st-bins .bn-tl-plot::before'), /background: var\(--tl-side, [^;]*\); border-right: 1px solid var\(--bn-hair\)/, 'the label column');
  assert.match(rule('.st-bins .bn-tl-grid'), /stroke: var\(--tl-grid, /, 'day lines');
  assert.match(rule('.st-bins .bn-tl-grid.week'), /stroke: var\(--tl-grid-week, /, 'week lines');
  const reset = rule('body[data-palette="paper"] .st-bins, body.vscode-high-contrast .st-bins, body.vscode-high-contrast-light .st-bins');
  for (const name of ['--tl-bg', '--tl-side', '--tl-grid', '--tl-grid-week', '--tl-now', '--tl-hover'])
    assert.ok(reset.includes(`${name}: initial;`), `Paper and high contrast fall back from ${name}`);
});

test('worktrees: a lane each, an agent\'s session in the lane of the worktree it worked in, and a stream from where it was cut', async () => {
  const map = await binsMap();
  try {
    map.view.receive({ type: 'map/timeline', req: 0, ...page() });
    map.view.receive({ type: 'map/timelineCards', req: 0, ...cards() });
    const lanes = () => all(map.root, 'bn-tl-lanelabel').filter(node => node.dataset.lane).map(node => node.dataset.lane);
    assert.deepEqual(lanes(), ['people', 'claude', 'codex']);
    const worktree = (name, sessions, over = {}) => ({ name, forkedAt: name === 'yearly' ? at(4, 9) : at(40, 9), branch: 'feat/' + name, files: [], changed: 1, commits: 1, who: { agent: 'claude', state: 'working' }, uncommitted: 0, stages: [], lastAt: NOW, sessions: sessions.map(([id, agent]) => ({ id, agent })), ...over });
    const say = message => map.view.receive({ type: 'map/worktrees', tag: String(message.worktrees.length), total: 2, overlaps: [], ...message, req: map.posts.filter(post => post.type === 'map/worktrees').at(-1).req });
    const plan = { steps: [{ text: 'Read the plans', status: 'done', at: at(3, 9) }, { text: 'Add the plan', status: 'now' }, ...['Price it', 'Test it', 'Write it up', 'Ship it'].map(text_ => ({ text: text_, status: 'left' }))] };
    say({ worktrees: [worktree('refunds', [['x5', 'codex']], { stages: [{ part: 'seats', stage: 'seats-s' }] }), worktree('yearly', [['c3', 'claude']], { plan })], merges: [{ worktrees: ['refunds', 'yearly'], clean: false, files: ['seats.py'] }, { worktrees: ['refunds', 'gone'], clean: false, files: ['x'] }] });
    await sleep(5);
    // The line above the map says who is at work: the history folds and the logs wait at their tab.
    const fold = all(map.root, 'bn-tl-fold')[0];
    assert.deepEqual(lanes(), []);
    assert.deepEqual([fold.attributes['aria-expanded'], map.root.querySelector('.bn-tl-sidetab').hidden], ['false', false]);
    fold.dispatch('click', { target: fold });
    assert.deepEqual(lanes(), ['people', 'codex', 'wt:refunds', 'wt:yearly'], 'Claude Code worked only in yearly');
    const y = lane => 94 + lanes().indexOf(lane) * 30;
    const trail = id => all(map.root, 'bn-tl-trail').find(node => node.dataset.session === id);
    assert.equal(Number(all(trail('x5'), 'bn-tl-glow')[0].attributes.y), y('wt:refunds') - 3);
    assert.equal(all(trail('x5'), 'bn-tl-fork').length, 0, 'in its own lane there is no fork to draw');
    const label = all(map.root, 'bn-tl-wtlabel').find(node => node.dataset.name === 'yearly');
    await map.enter(label);
    assert.match(text(map.root.querySelector('.bn-wt-bar')), /^Showing yearlyThe project$/, 'its label shows it');
    // Each is a stream: it leaves the line of changes at the commit it was cut from; one cut before
    // the days in view comes in from the left. The picked one stands out, the other steps back.
    const stream = name => all(map.root, 'bn-tl-stream').find(node => node.dataset.worktree === name);
    assert.match(stream('yearly').attributes.d, /^M[\d.]+ 52 C/, 'off the line of changes');
    assert.match(stream('refunds').attributes.d, /^M\d+ \d+ H[\d.]+$/, 'cut before these days');
    assert.deepEqual([stream('yearly').classList.contains('on'), stream('refunds').classList.contains('out')], [true, true]);
    assert.equal(all(map.root, 'bn-tl-wtlabel').find(node => node.dataset.name === 'yearly').attributes['aria-pressed'], 'true');
    // Its agent's task list on the stream: a dot where a step was done, a ring at now, hollow dots for what is left.
    const dots = name => all(all(map.root, 'bn-tl-plan').find(node => node.dataset.worktree === name) || map.root, 'bn-tl-plandot').map(node => node.classList.contains('done') ? 'done' : node.classList.contains('now') ? 'now' : 'left');
    assert.deepEqual(dots('yearly'), ['done', 'now', 'left', 'left', 'left'], 'three of the four left');
    assert.match(text(all(map.root, 'bn-tl-plan')[0]), /yearly: 1 of 6 steps done · now: Add the plan/);
    assert.equal(all(map.root, 'bn-tl-plan').length, 1, 'refunds keeps no list');
    // Two that git cannot merge are tied, and the tie stays while one of the two is picked.
    assert.match(text(all(map.root, 'bn-tl-knot')[0]), /^refunds and yearly: Git cannot merge these two yet$/);
    assert.equal(all(map.root, 'bn-tl-knot')[0].classList.contains('out'), false);
    // The same label again: back to the project as it is now.
    await map.enter(all(map.root, 'bn-tl-wtlabel').find(node => node.dataset.name === 'yearly'));
    assert.equal(stream('yearly').classList.contains('on'), false);
    // A part in focus: the worktree that changes it keeps its lane, the other dims.
    const out = lane => all(map.root, 'bn-tl-lanelabel').find(node => node.dataset.lane === lane).classList.contains('out');
    await map.enter(map.job('seats'));
    assert.deepEqual([out('wt:refunds'), out('wt:yearly')], [false, true]);
    // More than four: the most recent, in the listed order; the picked one always has its lane.
    const recent = [5, 1, 9, 2, 3, 4].map((hours, n) => worktree('w' + n, n === 2 ? [['x5', 'codex']] : [], { lastAt: NOW - hours * 3_600_000 }));
    say({ worktrees: recent, tag: 'six' });
    await sleep(5);
    assert.deepEqual(lanes().filter(lane => lane.startsWith('wt:')), ['wt:w1', 'wt:w3', 'wt:w4', 'wt:w5']);
    assert.match(all(map.root, 'bn-tl-forktext').map(text).join(), /w2/, 'a session of one with no lane says the feature, not that it has a worktree');
    map.click('worktreeOpen', node => node.dataset.name === 'w2');
    await sleep(5);
    assert.deepEqual(lanes().filter(lane => lane.startsWith('wt:')), ['wt:w1', 'wt:w2', 'wt:w3', 'wt:w4']);
    // One left: the lanes are the agents' again.
    say({ worktrees: [worktree('yearly', [['c3', 'claude']])] });
    await sleep(5);
    assert.deepEqual(lanes(), ['people', 'claude', 'codex']);
    assert.equal(all(map.root, 'bn-tl-stream').length, 0);
  } finally { map.done(); }
});
