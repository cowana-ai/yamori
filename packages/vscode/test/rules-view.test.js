'use strict';
// Rules for agents on the map (views/rules-view.js, v8 U4), in the fake DOM with example data
// (Ledgerly). The suggested rule under a sent problem; the sheet the first time (the exact
// diff, where it applies, Add to rules or Not now); one click after that, with Undo; the
// rules of a part and of the whole repo (edit in place, ⋯ Delete / Move, a pin, where it came
// from); Restricted Mode reads only and copies; Settings says who reads the file.
const test = require('node:test'), assert = require('node:assert/strict');
const { fakeDocument } = require('./helpers/fake-dom');

const text = node => !node ? '' : typeof node === 'string' ? node : typeof node === 'object' && 'text' in node && !node.tagName ? node.text : (node.children || []).map(text).join('');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.parse('2026-12-05T23:10:00Z'), M = 60_000;

async function binsMap() {
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), posts = [];
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(callback, 0);
  global.matchMedia = () => ({ matches: true });
  const view = mountStages(root, message => posts.push(message));
  view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', rev: 1 });
  await sleep(5);
  const parts = ['billing', 'login'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1), summary: 'Does ' + id, entry: id + '.ts', pending: 0, stale: 0, stages: [{ id: id + '-s', name: 'S' }] }));
  view.receive({ type: 'map/parts', req: 0, rev: 1, parts, links: [], codeLinks: [], shared: [] });
  await sleep(10);
  const side = () => root.querySelector('#bn-side');
  const posted = type => posts.filter(post => post.type === type);
  const rules = (over = {}) => view.receive({ type: 'map/rules', req: 0, view: { ok: true, trusted: true, confirmed: false, claude: 'add', rules: [], parts: { billing: { name: 'Billing', folder: 'src/billing/', dirs: ['src/billing/'] } }, ...over }, ...(over.answer ? { answer: over.answer } : {}) });
  const answer = (answer, over = {}) => view.receive({ type: 'map/rules', req: 0, view: { ok: true, trusted: true, confirmed: false, claude: 'add', rules: [], parts: { billing: { name: 'Billing', folder: 'src/billing/', dirs: ['src/billing/'] } }, ...over }, answer });
  return { root, view, posts, side, posted, rules, answer, done: () => { delete global.requestAnimationFrame; delete global.matchMedia; } };
}

const SUGGESTION = { words: 'Add the tests you say you will add before you stop.', by: 'you', again: false, source: { sessionId: 'c1', agent: 'claude', ts: T0 + 100 * M } };
const agentData = (problem = {}) => ({
  from: T0, to: T0 + 220 * M,
  sessions: [{ id: 'c1', agent: 'claude', title: 'Add a Family plan', startedAt: T0, lastEventAt: T0 + 220 * M, state: 'done' }],
  moves: { c1: [{ ts: T0 + 186 * M, kind: 'edit', file: 'src/plans.ts', label: 'Changing plans.ts' }] },
  changed: [{ sessionId: 'c1', file: 'src/plans.ts', ts: T0 + 186 * M }],
  sentences: [],
  places: { 'src/plans.ts': [{ part: 'billing', stage: 'billing-s' }] },
  problems: [{ id: 'p1', kind: 'promise', group: 'contradiction', sessionId: 'c1', agent: 'claude', agentName: 'Claude Code', ts: T0 + 190 * M, file: 'src/plans.ts', sentence: 'Claude Code said it would add a refund test for Family, and didn’t.',
    evidence: [], message: 'Add it now.', route: { how: 'resume', subtitle: 'Into the same session.' }, canPutBack: false,
    sent: { to: 'resume', ts: T0 + 200 * M }, sentLine: 'Sent to Claude Code, in the same session (resumed in a terminal).', suggestion: SUGGESTION, ...problem }],
  accepted: { sessions: {}, sentences: [] },
});
const DIFF = '--- /dev/null\n+++ b/AGENTS.md\n@@ -0,0 +1,6 @@\n+<!-- yamori:rules start -->\n+## Rules for agents\n+\n+### When working in src/billing/\n+- Add the tests you say you will add before you stop. <!--y:3f1a-->\n+<!-- yamori:rules end -->\n--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -1,1 +1,3 @@\n # Ledgerly\n+\n+@AGENTS.md\n';

test('a suggestion under the sent item; the first Add to rules opens the sheet (the exact diff, where it applies); Not now writes nothing; Add sends the diff it showed; then an Undo', async () => {
  const ctx = await binsMap();
  try {
    ctx.rules();
    ctx.view.receive({ type: 'map/agentView', req: 0, agentView: agentData() });
    await sleep(10);
    const item = ctx.side().querySelector('li.bn-pb');
    assert.equal(text(item.querySelector('.bn-pb-sent')), 'Sent to Claude Code, in the same session (resumed in a terminal).');
    const line = item.querySelector('.bn-rl-suggest');
    assert.equal(text(line), 'Suggested rule: Add the tests you say you will add before you stop.Add to rulesDismiss');
    line.querySelectorAll('button')[0].dispatch('click');
    // The sheet: nothing written; the diff is asked for (this part, by default).
    assert.deepEqual(ctx.posted('agentView/rulePreview'), [{ type: 'agentView/rulePreview', text: SUGGESTION.words, scope: { folder: 'src/billing/' } }]);
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), []);
    let sheet = ctx.side().querySelector('.bn-rl-sheet');
    assert.match(text(sheet), /Working out the change…/);
    assert.equal(sheet.querySelectorAll('button').find(node => text(node) === 'Add to rules').disabled, true, 'not before the diff is shown');
    ctx.answer({ type: 'agentView/rulePreview', ok: true, diff: DIFF, claude: 'add' });
    sheet = ctx.side().querySelector('.bn-rl-sheet');
    assert.equal(text(sheet.querySelector('.bn-rl-diff')), DIFF);
    assert.deepEqual(sheet.querySelectorAll('.bn-rl-scope').map(text), ['This part: Billing (src/billing)', 'The whole repo']);
    assert.equal(sheet.querySelectorAll('input')[0].checked, true, 'this part, by default');
    assert.match(text(sheet), /one line, @AGENTS\.md, added at the end of your CLAUDE\.md/);
    // The whole repo instead: the diff is asked for again.
    sheet.querySelectorAll('input')[1].dispatch('change');
    assert.deepEqual(ctx.posted('agentView/rulePreview').at(-1).scope, 'repo');
    ctx.answer({ type: 'agentView/rulePreview', ok: true, diff: DIFF.replace('### When working in src/billing/\n+', ''), claude: 'add' });
    // Not now: the sheet closes; nothing is sent to be written.
    ctx.side().querySelector('.bn-rl-sheet').querySelectorAll('button').find(node => text(node) === 'Not now').dispatch('click');
    assert.equal(ctx.side().querySelector('.bn-rl-sheet'), null);
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), []);
    // Again, and Add to rules: the diff it showed goes with it.
    ctx.side().querySelector('.bn-rl-suggest').querySelectorAll('button')[0].dispatch('click');
    ctx.answer({ type: 'agentView/rulePreview', ok: true, diff: DIFF, claude: 'add' });
    ctx.side().querySelector('.bn-rl-sheet').querySelectorAll('button').find(node => text(node) === 'Add to rules').dispatch('click');
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), [{ type: 'agentView/ruleAdd', text: SUGGESTION.words, scope: { folder: 'src/billing/' }, confirm: true, expect: DIFF, source: SUGGESTION.source }]);
    ctx.answer({ type: 'agentView/ruleAdd', ok: true, notice: 'Added to AGENTS.md, and @AGENTS.md to CLAUDE.md.', undo: 'u1' }, { confirmed: true });
    assert.equal(ctx.side().querySelector('.bn-rl-sheet'), null);
    const toast = ctx.side().querySelector('.bn-rl-toast');
    assert.equal(text(toast), 'Added to AGENTS.md, and @AGENTS.md to CLAUDE.md.Undo');
    toast.querySelector('button').dispatch('click');
    assert.deepEqual(ctx.posted('agentView/ruleUndo'), [{ type: 'agentView/ruleUndo', undo: 'u1' }]);
  } finally { ctx.done(); }
});

test('after the first yes, Add to rules is one click; Dismiss hides the suggestion and is passed on; one that came up again says so', async () => {
  const ctx = await binsMap();
  try {
    ctx.rules({ confirmed: true });
    ctx.view.receive({ type: 'map/agentView', req: 0, agentView: agentData() });
    await sleep(10);
    ctx.side().querySelector('.bn-rl-suggest').querySelectorAll('button')[0].dispatch('click');
    assert.equal(ctx.side().querySelector('.bn-rl-sheet'), null, 'no sheet');
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), [{ type: 'agentView/ruleAdd', text: SUGGESTION.words, scope: { folder: 'src/billing/' }, source: SUGGESTION.source }]);
    ctx.side().querySelector('.bn-rl-suggest').querySelectorAll('button')[1].dispatch('click');
    assert.deepEqual(ctx.posted('agentView/suggestionDismiss'), [{ type: 'agentView/suggestionDismiss', text: SUGGESTION.words }]);
    assert.equal(ctx.side().querySelector('.bn-rl-suggest'), null);
    // The same correction in a later session: under that (unsent) item.
    ctx.view.receive({ type: 'map/agentView', req: 0, agentView: agentData({ id: 'p9', sent: undefined, sentLine: undefined, suggestion: { ...SUGGESTION, words: 'Run the refund tests after each change.', again: true } }) });
    await sleep(10);
    assert.match(text(ctx.side().querySelector('.bn-rl-suggest')), /^This came up again\. Suggested rule: Run the refund tests after each change\./);
    assert.ok(ctx.side().querySelector('li.bn-pb').querySelector('.bn-pb-send'), 'still with its Send button');
  } finally { ctx.done(); }
});

test('the rules of a part: each one plain sentence; click to edit (Enter saves, Esc cancels); ⋯ Delete / Move; a pin; the source link jumps the river to that moment; Written by you; + Add in your own words', async () => {
  const ctx = await binsMap();
  try {
    const RULES = [
      { id: 'a1b2', text: 'Ask before adding a package.', scope: 'repo', pinned: false, by: 'you' },
      { id: 'c3d4', text: 'Run the billing tests after every edit.', scope: { folder: 'src/billing/' }, pinned: true, by: 'message', source: { sessionId: 'c1', agent: 'claude', agentName: 'Claude Code', ts: T0 + 100 * M } },
    ];
    ctx.rules({ confirmed: true, rules: RULES });
    ctx.view.receive({ type: 'map/timeline', req: 0, page: { commits: [{ sha: 'b'.repeat(40), ts: T0 + 170 * M, subject: 'Shorter sessions', author: { name: 'Ada Okafor', initials: 'AO' }, lane: 'you', merge: false }] }, sessions: [], now: T0 + 300 * M });
    const billing = (ctx.root.querySelector('.bn-binlist')?.children || []).find(node => node.dataset.bin === 'job:billing');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: billing });
    await sleep(500);
    const card = () => ctx.root.querySelector('.bn-tl-card');
    assert.deepEqual(card().querySelectorAll('.bn-tl-sub').map(text).slice(0, 2), ['Rules for agents here', 'Whole repo, applies here too']);
    const rows = () => card().querySelectorAll('.bn-rl-rule');
    assert.deepEqual(rows().map(row => text(row.querySelector('.bn-rl-text'))), ['Run the billing tests after every edit.', 'Ask before adding a package.'], 'this part’s, then the whole repo’s');
    assert.match(text(rows()[0].querySelector('.bn-rl-src')), /^From a message to Claude Code · \d+ Dec$/);
    assert.equal(text(rows()[1].querySelector('.bn-rl-src')), 'Written by you');
    assert.equal(rows()[0].querySelector('.bn-rl-pinbtn').attributes['aria-pressed'], 'true');
    assert.doesNotMatch(text(card()), /\d+ times|broken|Ask me|Tell me|Allow/, 'no counts, no modes');
    // Edit in place: Esc cancels, Enter saves.
    rows()[1].querySelector('.bn-rl-text').dispatch('click');
    let input = rows()[1].querySelector('input');
    input.value = 'Ask me before adding any package.';
    input.dispatch('input');
    input.dispatch('keydown', { key: 'Escape' });
    assert.equal(rows()[1].querySelector('input'), null);
    assert.deepEqual(ctx.posted('agentView/ruleEdit'), []);
    rows()[1].querySelector('.bn-rl-text').dispatch('click');
    input = rows()[1].querySelector('input');
    input.value = 'Ask me before adding any package.';
    input.dispatch('input');
    input.dispatch('keydown', { key: 'Enter' });
    assert.deepEqual(ctx.posted('agentView/ruleEdit'), [{ type: 'agentView/ruleEdit', id: 'a1b2', text: 'Ask me before adding any package.' }]);
    ctx.answer({ type: 'agentView/ruleEdit', ok: true, notice: 'Changed in AGENTS.md.', undo: 'u2' }, { confirmed: true, rules: RULES });
    assert.equal(text(card().querySelector('.bn-rl-toast')), 'Changed in AGENTS.md.Undo');
    // ⋯: Delete, Move; the pin.
    rows()[0].querySelector('.bn-pb-more').dispatch('click');
    assert.deepEqual(rows()[0].querySelector('.bn-pb-menu').children.map(text), ['Delete', 'Move to the whole repo']);
    rows()[0].querySelector('.bn-pb-menu').children[1].dispatch('click');
    assert.deepEqual(ctx.posted('agentView/ruleMove'), [{ type: 'agentView/ruleMove', id: 'c3d4', scope: 'repo' }]);
    rows()[1].querySelector('.bn-pb-more').dispatch('click');
    assert.deepEqual(rows()[1].querySelector('.bn-pb-menu').children.map(text), ['Delete', 'Move to Billing (src/billing)']);
    rows()[1].querySelector('.bn-pb-menu').children[0].dispatch('click');
    assert.deepEqual(ctx.posted('agentView/ruleDelete'), [{ type: 'agentView/ruleDelete', id: 'a1b2' }]);
    rows()[0].querySelector('.bn-rl-pinbtn').dispatch('click');
    assert.deepEqual(ctx.posted('agentView/rulePin'), [{ type: 'agentView/rulePin', id: 'c3d4', on: false }]);
    // In your own words: one click opens the line; Enter adds (confirmed: no sheet).
    card().querySelector('.bn-rl-add').dispatch('click');
    const own = card().querySelector('.bn-rl-adding').querySelector('input');
    own.value = 'Use date-fns, not moment.js.';
    own.dispatch('input');
    own.dispatch('keydown', { key: 'Enter' });
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), [{ type: 'agentView/ruleAdd', text: 'Use date-fns, not moment.js.', scope: { folder: 'src/billing/' } }]);
    // The source link: the river at that moment (the map as it was).
    rows()[0].querySelector('.bn-rl-src').dispatch('click');
    assert.match(text(ctx.root.querySelector('.bn-tl-banner')), /as it was on/);
    assert.equal(ctx.root.querySelector('.bn-tl-banner').hidden, false);
  } finally { ctx.done(); }
});

test('Restricted Mode: the rules read only; Add to rules becomes Copy rule (nothing to be written); Settings says who reads the file; the pill shows every rule', async () => {
  const ctx = await binsMap();
  try {
    ctx.rules({ trusted: false, confirmed: true, claude: 'offer', rules: [{ id: 'a1b2', text: 'Ask before adding a package.', scope: 'repo', pinned: false, by: 'you' }, { id: 'c3d4', text: 'Run the billing tests after every edit.', scope: { folder: 'src/billing/' }, pinned: false, by: 'you' }] });
    ctx.view.receive({ type: 'map/agentView', req: 0, agentView: agentData() });
    await sleep(10);
    const line = ctx.side().querySelector('.bn-rl-suggest');
    assert.deepEqual(line.querySelectorAll('button').map(text), ['Copy rule', 'Dismiss']);
    line.querySelectorAll('button')[0].dispatch('click');
    assert.deepEqual(ctx.posted('agentView/copy').map(post => post.text), [SUGGESTION.words]);
    assert.deepEqual(ctx.posted('agentView/ruleAdd'), []);
    assert.deepEqual(ctx.posted('agentView/rulePreview'), [], 'no sheet');
    // The pill: the whole repo's rules, then each folder's; read only.
    const pill = ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === 'rules');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: pill });
    const card = ctx.root.querySelector('.bn-tl-card');
    assert.equal(text(card.querySelector('h2')), 'Rules for agents');
    assert.deepEqual(card.querySelectorAll('.bn-tl-sub').map(text), ['Whole repo', 'When working in src/billing (Billing)']);
    assert.match(text(card), /Restricted Mode: you can read the rules here; Yamori changes nothing in this folder\./);
    assert.equal(card.querySelectorAll('.bn-rl-pinbtn').length + card.querySelectorAll('.bn-rl-add').length + card.querySelectorAll('button.bn-rl-text').length, 0, 'no pin, no add, no edit');
    // Settings: which agents read the file.
    const gear = ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === 'agentsToggle');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: gear });
    const next = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    ctx.view.receive({ type: 'map/agents', req: next.req, providers: [] });
    const panel = ctx.root.querySelector('#bn-agents-panel');
    assert.match(text(panel), /Rules for agentsKept in a marked block of AGENTS\.md, at the root of this repo\.Codex reads AGENTS\.md\. Claude Code reads it through the @AGENTS\.md line in CLAUDE\.md\. Codex ignores project files in projects it doesn’t trust\.There is no CLAUDE\.md here, so Claude Code does not read the rules\./);
  } finally { ctx.done(); }
});
