'use strict';
// The bins map (yamori.map.bins, docs/specs/bins-map-ui-spec.md), in the fake DOM.
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const { fakeDocument } = require('./helpers/fake-dom');
const { budget } = require('./helpers/timing');

const text = node => !node ? '' : typeof node === 'object' && 'text' in node && !node.tagName ? node.text : (node.textContent !== undefined && !node.children?.length ? String(node.textContent) : (node.children || []).map(text).join(''));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Waits for what a timer draws (a busy CI runner can take longer than a fixed sleep).
async function until(check, ms = 2000) {
  for (const end = Date.now() + ms; !check() && Date.now() < end;) await sleep(5);
}

// mountStages in the fake DOM with a shell; posts are recorded.
function mount(shell, { webState } = {}) {
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), posts = [];
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(callback, 0);
  const view = mountStages(root, message => posts.push(message), webState);
  view.update(shell);
  return { root, view, posts, done: () => { delete global.requestAnimationFrame; } };
}

// On by default (2026-12-06), so VS Code shows the same map as the browser map.
test('one map: no setting brings an earlier map view back, and the manifest lists no command of a removed screen', () => {
  const manifest = require('../package.json');
  assert.deepEqual(Object.keys(manifest.contributes.configuration.properties).filter(key => /^yamori\.map\.(bins|layered)$/.test(key)), []);
  const commands = manifest.contributes.commands.map(item => item.command);
  for (const gone of ['yamori.reviewChanges', 'yamori.browse', 'yamori.project', 'yamori.map', 'yamori.switchFile', 'yamori.refinement']) assert.ok(!commands.includes(gone), gone);
  const used = [...Object.values(manifest.contributes.menus).flat(), ...manifest.contributes.keybindings].map(item => item.command);
  assert.deepEqual(used.filter(command => !commands.includes(command)), [], 'menus and keys name real commands');
});

test('B1: with the setting off the panel is the layered map, untouched', async () => {
  const ctx = mount({ layered: true, mapped: true, repo: 'x' });
  try {
    ctx.view.receive({ type: 'map/system', req: 0, part: 'p', parts: [{ id: 'p', name: 'P' }], stages: [{ id: 'a', position: 0, name: 'A', gist: 'g', input: 'i', output: 'o', steps: 1, files: ['f.py'], fileCount: 1 }], rev: 1 });
    await sleep(10);
    assert.equal(ctx.root.querySelector('.st-bins'), null, 'no bins');
    assert.ok(ctx.root.querySelector('.st-frame'), 'the layered canvas draws its stage frames');
    assert.ok(!ctx.root.className.includes('st-bins-on'));
  } finally { ctx.done(); }
});

test('B1: with the setting on the panel mounts one empty canvas, fits it, pans and zooms it, and shows "System"', async () => {
  const ctx = mount({ layered: true, bins: true, mapped: true, repo: 'nanoGPT' });
  try {
    await sleep(10);
    const bins = ctx.root.querySelector('.st-bins');
    assert.ok(bins, 'the bins view is mounted');
    assert.ok(ctx.root.className.includes('st-bins-on'));
    assert.equal(ctx.root.querySelectorAll('.st-frame').length, 0, 'no layered map');
    const canvas = ctx.root.querySelector('.st-canvas-html'), world = ctx.root.querySelector('.st-world-html');
    assert.ok(canvas && world, 'an html canvas and world');
    assert.equal(canvas.attributes.role, 'application'); assert.equal(canvas.attributes['aria-roledescription'], 'zoomable map');
    await until(() => !!world.style.transform);
    assert.match(world.style.transform, /translate\(0\.00px,0\.00px\) scale\(1\.00000\)/, 'fitted');
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System');
    // A shell update (busy, a notice) keeps the same view: no rebuild.
    const renders = ctx.root.replaced;
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'nanoGPT', notice: 'Hello' });
    assert.equal(ctx.root.replaced, renders, 'the mounted view is kept');
    assert.match(text(ctx.root.querySelector('.bn-notices')), /Hello/);
    canvas.dispatch('wheel', { deltaY: -120, clientX: 300, clientY: 200 });
    await until(() => !/scale\(1\.00000\)/.test(world.style.transform));
    assert.doesNotMatch(world.style.transform, /scale\(1\.00000\)/, 'the wheel zooms');
    const zoomed = world.style.transform;
    canvas.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: canvas });
    canvas.dispatch('pointermove', { clientX: 160, clientY: 130, pointerId: 1, target: canvas });
    canvas.dispatch('pointerup', { clientX: 160, clientY: 130, pointerId: 1, type: 'pointerup', target: canvas });
    await until(() => world.style.transform !== zoomed);
    assert.notEqual(world.style.transform, zoomed, 'dragging empty space pans');
    assert.equal(ctx.root.replaced, renders, 'no page render for zoom or pan');
    assert.ok(!ctx.posts.some(post => /model|explain|describe/i.test(post.type)), 'no model calls');
  } finally { ctx.done(); }
});

test('B1: an unmapped project with the setting on still gets the map-this-project screen', () => {
  const ctx = mount({ layered: true, bins: true, mapped: false, repo: 'x', estimate: { tokens: 1000, calls: 2 } });
  try { assert.equal(ctx.root.querySelector('.st-bins'), null); }
  finally { ctx.done(); }
});

// VS Code's Your System tab and the browser map both serve stagesHTML (bundle.test.js).
test('B1: the page script defines the bins view (stagesClient), and the map page styles include it', () => {
  const { stagesClient, stagesHTML } = require('../src/views/stages');
  assert.equal(new Function(stagesClient() + '\nreturn typeof createBinsView;')(), 'function');
  // Its parts in their own files, defined beside it.
  assert.deepEqual(new Function(stagesClient() + '\nreturn [typeof createBinsAi, typeof createBinsProcess, typeof createBinsSearch, typeof createBinsAsks, typeof createBinsWorktrees, typeof createBinsEdges];')(), ['function', 'function', 'function', 'function', 'function', 'function']);
  assert.match(stagesHTML(), /\.st-bins \{/);
});

test('the map\'s parts in their own files use only what they are given and the page script\'s names', () => {
  // Each factory is put into the page as its source: a name it would take from its module
  // (not given, not a page script name) would be undefined there.
  const { stagesClient } = require('../src/views/stages');
  for (const name of ['createBinsAi', 'createBinsProcess', 'createBinsSearch', 'createBinsAsks', 'createBinsWorktrees', 'createBinsEdges']) {
    const source = new Function(stagesClient() + '\nreturn ' + name + '.toString();')();
    assert.match(source, new RegExp('^function ' + name + '\\('), name);
    assert.doesNotMatch(source, /\brequire\(/, name + ' requires nothing');
  }
});

// --- B2: grouping, the system and job levels ---
const { groupBins, binGrid, fitRect, BIN_CAPS } = require('../src/views/bins-group');
const stagesN = n => Array.from({ length: n }, (_, index) => ({ key: 'stage:s' + index, title: 'Stage ' + index }));

test('B2 groupBins: under the soft cap and at it, the items as they are', () => {
  for (const n of [0, 3, 9]) { const out = groupBins(stagesN(n), { soft: 9, hard: 12, level: 'job' }); assert.equal(out.visible.length, n); assert.equal(out.groups.length, 0); }
});
test('B2 groupBins: over the cap, the earliest stay and a run becomes one group, labelled by its stage numbers', () => {
  const out = groupBins(stagesN(15), { soft: 9, hard: 12, level: 'job' });
  assert.ok(out.visible.length <= 9, 'within the soft cap: ' + out.visible.length);
  assert.equal(out.groups.length, 1);
  assert.equal(out.groups[0].title, 'Stages 9–15'); assert.equal(out.groups[0].members.length, 7);
  assert.deepEqual(out.visible.slice(0, 8).map(item => item.key), stagesN(8).map(item => item.key));
});
test('B2 groupBins: a stop of a process on screen (keep) stays out of the groups, without counting as "here"', () => {
  const items = stagesN(15); items[11].keep = true; items[13].keep = true;
  const out = groupBins(items, { soft: 9, hard: 12, level: 'job' });
  const keys = out.visible.map(item => item.key);
  assert.ok(keys.includes('stage:s11') && keys.includes('stage:s13'), 'both stops shown by name');
  assert.ok(out.groups.every(group => !group.here), 'a group of the others is not "here"');
});
test('B2 groupBins: here stays first-class, groups roll their marks up, ids are stable', () => {
  const items = stagesN(15); items[10].here = true; items[13].stale = true;
  const out = groupBins(items, { soft: 9, hard: 12, level: 'job' });
  const keys = out.visible.map(item => item.key);
  assert.ok(keys.includes('stage:s10'), 'the here item is never hidden');
  assert.ok(out.visible.length <= 12);
  const again = groupBins(items.map(item => ({ ...item })), { soft: 9, hard: 12, level: 'job' });
  assert.deepEqual(again.visible.map(item => item.key), keys, 'same membership, same ids');
  const withStale = out.groups.find(group => group.members.some(item => item.key === 'stage:s13'));
  assert.ok(!withStale || withStale.stale === 1, 'a group counts the stale stages inside');
  // Steps of one file group as "N steps in file".
  const steps = Array.from({ length: 20 }, (_, index) => ({ key: 'step:m.py#f' + index, title: 'f' + index, file: index < 10 ? 'a.py' : 'pkg/model.py' }));
  const stepped = groupBins(steps, { ...BIN_CAPS.stage, level: 'stage' });
  assert.ok(stepped.visible.length <= 16);
  assert.match(stepped.groups.at(-1).title, /^\d+ steps in model\.py$/);
});
test('B2 binGrid and fitRect: reading order, at most 3 columns for up to 9, a fitted rect keeps its aspect', () => {
  const grid = binGrid(8, 1376, 700, { aspect: 1.65, maxCols: 3 });
  assert.equal(grid.cols, 3);
  assert.deepEqual(grid.cells.slice(0, 4).map(cell => [cell.row, cell.col]), [[0, 0], [0, 1], [0, 2], [1, 0]]);
  assert.equal(binGrid(8, 630, 300, { aspect: 3, maxCols: 4, minW: 190 }).cols, 3, 'minW: no more columns than keep cards 190 wide');
  assert.equal(binGrid(3, 150, 300, { minW: 190 }).cols, 1, 'one column always fits');
  const rect = fitRect(2, 1000, 600);
  assert.ok(Math.abs(rect.w / rect.h - 2) < 1e-9); assert.ok(rect.x >= 32 && rect.y >= 32);
});

// A bins panel with N jobs (and the first job's 5 stages), in the fake DOM.
async function binsMap(jobs, { webState, stages = 5 } = {}) {
  const ctx = mount({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 }, { webState });
  await sleep(5);
  const parts = Array.from({ length: jobs }, (_, index) => ({ id: 'j' + index, name: 'Job ' + index, summary: 'Does thing ' + index, entry: 'j' + index + '.py', pending: 0, stale: 0, stages: Array.from({ length: stages }, (_, s) => ({ id: 'j' + index + 's' + s, name: 'Stage ' + s })) }));
  ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts, links: [], codeLinks: [], shared: [] });
  const system = part => ctx.view.receive({ type: 'map/system', req: 0, part, rev: 1, parts, stages: Array.from({ length: stages }, (_, s) => ({ id: part + 's' + s, position: s, name: 'Stage ' + s, gist: 'g', input: 'i', output: 'o', steps: 3, files: ['f.py'], fileCount: 1, stale: false, pinned: false, pending: 0 })) });
  await sleep(10);
  const bins = () => (ctx.root.querySelector('.bn-binlist')?.children || []).filter(node => node.dataset.bin);
  const probe = () => ctx.root.querySelector('.st-bins') && ctx.view.__probe?.();
  return { ...ctx, parts, system, bins, probe };
}

// One screen (U1): the list, Map health and Suggestions open from the search box's menu.
const fromMenu = (root, action) => {
  root.querySelector('#st-map-search').dispatch('focus');
  return root.querySelector('.st-bins').querySelectorAll('button').find(node => node.dataset.bins === action);
};

test('Agent settings shows readiness and saves the pseudocode preferences; no local model in it', async () => {
  const ctx = await binsMap(2);
  try {
    const shell = ctx.root.querySelector('.st-bins');
    const panel = ctx.root.querySelector('#bn-agents-panel');
    const button = action => shell.querySelectorAll('button').find(node => node.dataset.bins === action);
    const click = action => shell.dispatch('click', { target: button(action) });
    assert.equal(panel.hidden, true);
    // The bottom bar's agent chips ask once on their own; Settings asks for itself when it opens.
    assert.equal(ctx.posts.filter(post => post.type === 'map/agents').length, 1);
    click('agentsToggle');
    assert.equal(panel.hidden, false);
    const request = ctx.posts.at(-1);
    assert.equal(request.type, 'map/agents');
    assert.match(text(panel), /Checking agent status/);
    const status = { pseudocode: { provider: 'claude', quick: 'haiku' }, providers: [
      { id: 'claude', label: 'Claude Code', state: 'ready' }, { id: 'codex', label: 'Codex', state: 'ready' },
      { id: 'cursor', label: 'Cursor', state: 'missing' },
    ] };
    ctx.view.receive({ type: 'map/agents', req: request.req, ...status });
    assert.match(text(panel), /Claude Code · Signed in.*Codex · Signed in.*Cursor · CLI unavailable.*Haiku.*CLI default/);
    assert.doesNotMatch(text(panel), /Yamori’s model|Background watcher|Canvas note activity|On-device/);
    assert.equal(panel.querySelector('#bn-agent-local-model'), null);
    assert.match(text(panel), /Runs without AI.*Rules and Value flow/);
    const provider = panel.querySelector('#bn-agent-provider');
    provider.value = 'codex';
    panel.querySelector('#bn-agent-speed').value = 'main';
    shell.dispatch('change', { target: provider });
    panel.querySelector('#bn-agent-model').value = 'codex-test';
    shell.dispatch('change', { target: panel.querySelector('#bn-agent-model') });
    shell.dispatch('submit', { target: provider.closest('form') });
    const saved = ctx.posts.at(-1);
    assert.deepEqual(saved.save, { scope: 'pseudocode', value: { provider: 'codex', model: 'codex-test', speed: 'main' } });
    ctx.view.receive({ type: 'map/agents', req: saved.req, ...status, saved: 'pseudocode', profile: saved.save.value });
    assert.match(text(panel), /Pseudocode settings saved/);
    click('agentsRefresh');
    assert.equal(ctx.posts.at(-1).fresh, true);
    ctx.view.receive({ type: 'map/agents', req: request.req, error: 'old error' });
    assert.doesNotMatch(text(panel), /Couldn’t check agent status/);
    shell.dispatch('keydown', { target: button('agentsClose'), key: 'Escape' });
    assert.equal(panel.hidden, true);
    assert.equal(button('agentsToggle').getAttribute('aria-expanded'), 'false');
    assert.ok(ctx.posts.every(post => (/^map\//.test(post.type) || post.type === 'agentView/timeline') && post.type !== 'map/describeStep'));
  } finally { ctx.done(); }
});

test('Map health: per part, how much code is on the map and whether it matches the code; gaps peek at the code; Map the rest remaps; job cards say when code is missing', async () => {
  const ctx = await binsMap(3);
  try {
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 2, parts: ctx.parts.map((part, index) => ({ ...part, ...(index === 0 ? { coverage: 77 } : { coverage: 100 }) })), links: [], codeLinks: [], shared: [] });
    await sleep(10);
    assert.match(text(ctx.bins().find(node => node.dataset.bin === 'job:j0')), /77% mapped/, 'a job with code off the map says so');
    assert.doesNotMatch(text(ctx.bins().find(node => node.dataset.bin === 'job:j1')), /mapped/, 'a complete one does not');
    const shell = ctx.root.querySelector('.st-bins'), button = fromMenu(ctx.root, 'health');
    shell.dispatch('click', { target: button });
    assert.ok(ctx.posts.some(post => post.type === 'map/health'), 'asks map/health');
    const box = () => ctx.root.querySelector('.bn-health');
    assert.match(text(box()), /Measuring/);
    const part = (id, name, score, extra = {}) => ({ id, name, score, scores: { code: 77, fresh: 88, pseudocode: 60, found: 100, described: 100 }, coverage: { percent: 77, functions: 111, covered: 85, files: 33, coveredFiles: 25, gaps: [{ file: 'tools/create_invoice_file_tool.py', symbol: 'create_invoice_file', line: 12, size: 5 }] },
      stages: 8, stale: 1, steps: 68, described: 68, handWritten: 2, pseudocode: { current: 40, outdated: 8, none: 20 }, missing: [], missingCount: 0, pending: 1, reviewedAt: null, mappedAt: new Date().toISOString(), outdated: false, ...extra });
    ctx.view.receive({ type: 'map/health', req: 0, rev: 2, parts: [part('j0', 'Job 0', 83, { entryPoints: { total: 2, missing: [] } }), part('j1', 'Job 1', 55, { entryPoints: { total: 3, missing: [{ name: 'main', file: 'app.py', line: 3 }] }, coverage: undefined, scores: { code: undefined, fresh: 40, pseudocode: 0, found: 50, described: 90 }, missing: [{ file: 'a.py', symbol: 'gone', stage: 'S' }], missingCount: 1 })] });
    const shown = text(box());
    assert.match(shown, /Map health/);
    assert.ok(box().querySelectorAll('p').some(node => text(node).includes('2 of 2 detected entry points')));
    assert.ok(box().querySelectorAll('summary').some(node => text(node).includes('2 of 3 detected entry points')));
    assert.match(shown, /Job 0.*83%/); assert.match(shown, /Entry-point coverage.*77%.*85 of 111 functions its entry reaches · 25 of 33 files/);
    assert.match(shown, /Up to date.*88%.*7 of 8 stages match the code/);
    assert.match(shown, /Pseudocode current.*60%.*40 current · 8 out of date · 20 none yet/);
    assert.match(shown, /Steps described.*68 of 68 steps · 2 in your words/);
    assert.match(shown, /Not on the map.*create_invoice_file · 5 functions/);
    assert.match(shown, /Gone from the code: gone/); assert.match(shown, /Not measured yet/);
    const chip = box().querySelectorAll('button').find(node => /create_invoice_file/.test(text(node)));
    shell.dispatch('click', { target: chip });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'jump').at(-1)?.file, 'tools/create_invoice_file_tool.py', 'a gap peeks at its code');
    shell.dispatch('click', { target: box().querySelectorAll('button').find(node => text(node) === 'Map the rest') });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'remapPart').at(-1), { type: 'remapPart', id: 'j0' });
    const map = shell.querySelectorAll('button').find(node => node.dataset.bins === 'map');
    assert.equal(map.hidden, false, 'Map shows while Map health does');
    shell.dispatch('click', { target: map });
    assert.equal(box().hidden, true, 'Map closes it');
    assert.equal(map.hidden, true);
  } finally { ctx.done(); }
});

test('Map health while a part is mapped again: the numbers stay, its progress shows there, Map the rest waits; a failed measure says so and asks again', async () => {
  const ctx = await binsMap(2);
  try {
    const shell = ctx.root.querySelector('.st-bins'), click = node => shell.dispatch('click', { target: node });
    click(fromMenu(ctx.root, 'health'));
    const box = () => ctx.root.querySelector('.bn-health'), remap = () => box().querySelectorAll('button').find(node => text(node) === 'Map the rest');
    const part = { id: 'j0', name: 'Job 0', score: 70, scores: { code: 60, fresh: 100, pseudocode: 50, found: 100, described: 100 }, coverage: { percent: 60, functions: 10, covered: 6, files: 3, coveredFiles: 2, gaps: [{ file: 'a.py', symbol: 'later', line: 3, size: 4 }] },
      stages: 3, stale: 0, steps: 6, described: 6, handWritten: 0, pseudocode: { current: 3, outdated: 0, none: 3 }, missing: [], missingCount: 0, pending: 0, reviewedAt: null, mappedAt: null, outdated: false };
    ctx.view.receive({ type: 'map/health', req: 0, rev: 1, parts: [part] });
    click(remap());
    assert.deepEqual(ctx.posts.filter(post => post.type === 'remapPart').length, 1);
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, busy: 'Planning the stages from 230 functions…' });
    assert.match(text(box()), /Job 0.*70%/, 'the numbers stay while it maps');
    assert.match(text(box()), /Planning the stages from 230 functions…/, 'its progress shows on the part');
    assert.equal(remap().disabled, true, 'a second click waits');
    click(remap());
    assert.equal(ctx.posts.filter(post => post.type === 'remapPart').length, 1, 'no second remap');
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, busy: '' });
    assert.doesNotMatch(text(box()), /Planning the stages/);
    // A measure that fails says why and asks again.
    ctx.view.receive({ type: 'map/health', req: 0, rev: 1, parts: [], error: 'Could not measure the map: disk is gone' });
    assert.match(text(box()), /Could not measure the map: disk is gone/);
    const asked = ctx.posts.filter(post => post.type === 'map/health').length;
    click(box().querySelectorAll('button').find(node => text(node) === 'Try again'));
    assert.equal(ctx.posts.filter(post => post.type === 'map/health').length, asked + 1, 'asked again');
    assert.match(text(box()), /Measuring/);
  } finally { ctx.done(); }
});

test('B2: a 3-job project lands on the system grid; a 1-job project lands inside its job', async () => {
  const three = await binsMap(3);
  try {
    assert.deepEqual(three.bins().map(node => node.dataset.bin), ['job:j0', 'job:j1', 'job:j2']);
    assert.equal(text(three.root.querySelector('.bn-crumbs')), 'System');
    assert.ok(three.posts.some(post => post.type === 'map/parts'), 'the jobs come from map/parts');
  } finally { three.done(); }
  const one = await binsMap(1);
  try {
    assert.match(text(one.root.querySelector('.bn-crumbs')), /^System›Job 0$/);
    assert.ok(one.posts.some(post => post.type === 'map/system' && post.part === 'j0'), 'its stages are asked for');
    one.system('j0'); await sleep(10);
    assert.deepEqual(one.bins().map(node => node.dataset.bin), ['stage:j0s0', 'stage:j0s1', 'stage:j0s2', 'stage:j0s3', 'stage:j0s4']);
    assert.match(one.bins()[1].attributes['aria-label'], /^Stage 2 of 5, Stage 1, 3 steps/);
    assert.ok(one.posts.every(post => (/^map\//.test(post.type) || ['agentView/timeline', 'agentView/rules'].includes(post.type))), 'only map/* messages: no model calls');
  } finally { one.done(); }
});

test('B2: 15 jobs show at most 12 bins, groups included; a group opens to its members and closes to the same grouping', async () => {
  const ctx = await binsMap(15);
  try {
    const before = ctx.bins().map(node => node.dataset.bin);
    assert.ok(before.length <= 12, before.length + ' bins');
    const group = before.find(key => key.startsWith('group:'));
    assert.ok(group, 'a group bin');
    const groupNode = ctx.bins().find(node => node.dataset.bin === group);
    assert.match(groupNode.attributes['aria-label'], /grouped as/);
    ctx.root.querySelector('.st-bins').dispatch('click', { clientX: 10, clientY: 10, target: groupNode });
    await sleep(350);
    const inside = ctx.bins().map(node => node.dataset.bin);
    assert.ok(inside.length > 1 && inside.every(key => key.startsWith('job:')), 'the group\'s jobs: ' + inside);
    assert.match(text(ctx.root.querySelector('.bn-crumbs')), /^System›\d+ more jobs$/);
    ctx.root.querySelector('.st-bins').dispatch('keydown', { key: 'Escape', target: ctx.root.querySelector('.st-canvas-html') });
    await sleep(350);
    assert.deepEqual(ctx.bins().map(node => node.dataset.bin), before, 'the same grouping after zooming out');
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System');
  } finally { ctx.done(); }
});

test('B2: keyboard: arrows move focus between bins in reading order, Enter enters, Esc returns focus to that bin', async () => {
  const ctx = await binsMap(4);
  try {
    const shell = ctx.root.querySelector('.st-bins'), bins = ctx.bins();
    assert.deepEqual(bins.map(node => node.attributes.tabindex), ['0', '-1', '-1', '-1'], 'one bin in the tab order');
    let focused; for (const node of bins) node.focus = () => { focused = node.dataset.bin; };
    shell.dispatch('keydown', { key: 'ArrowRight', target: bins[0] });
    assert.equal(focused, 'job:j1');
    shell.dispatch('keydown', { key: 'End', target: ctx.bins()[1] });
    assert.equal(focused, 'job:j3');
    shell.dispatch('keydown', { key: 'Enter', target: ctx.bins()[3] });
    await sleep(350);
    assert.match(text(ctx.root.querySelector('.bn-crumbs')), /Job 3$/);
    ctx.system('j3'); await sleep(10);
    shell.dispatch('keydown', { key: 'ArrowLeft', altKey: true, target: ctx.root.querySelector('.st-canvas-html') });
    await sleep(10);
    const back = ctx.bins().find(node => node.dataset.bin === 'job:j3');
    assert.equal(back.attributes.tabindex, '0', 'focus goes back to the job we came from');
  } finally { ctx.done(); }
});

// --- B3: stage and step levels, zoom, breadcrumbs, drag, saved layout ---
// One job, `stages` stages of `per` steps each (every 4th with two inner steps), mounted at the job.
// A reader who chose to read pseudocode step by step, beside its code (the map opens on In short).
const stepByStep = () => ({ value: { bins: { pseudoView: 'detailed' } }, get() { return this.value; }, set(next) { this.value = next; } });

async function deepMap({ stages = 3, per = 5, webState, reduced = false } = {}) {
  if (reduced) global.matchMedia = query => ({ matches: /reduce/.test(query) });
  const ctx = await binsMap(1, { webState, stages });
  ctx.system('j0');
  const rows = {}, files = ['train.py', 'model.py'];
  for (let s = 0; s < stages; s++) {
    rows['j0s' + s] = [];
    for (let i = 0; i < per; i++) {
      rows['j0s' + s].push({ position: rows['j0s' + s].length, what: 'Step ' + i + ' of stage ' + s, symbol: 'fn' + s + '_' + i, f: i % 2, line_start: 10 * i + 1, line_end: 10 * i + 8 });
      if (i % 4 === 0) for (let j = 0; j < 2; j++) rows['j0s' + s].push({ position: rows['j0s' + s].length, what: 'Inner ' + j, symbol: 'inner' + s + '_' + i + '_' + j, f: i % 2, line_start: 10 * i + 2 + j, line_end: 10 * i + 3 + j, depth: 1, parent: files[i % 2] + '#fn' + s + '_' + i });
    }
  }
  ctx.view.receive({ type: 'map/steps', req: 0, part: 'j0', rev: 1, files, stages: rows });
  await sleep(10);
  const shell = () => ctx.root.querySelector('.st-bins'), canvas = () => ctx.root.querySelector('.st-canvas-html');
  const probe = () => ctx.view.binsProbe();
  const crumbs = () => text(ctx.root.querySelector('.bn-crumbs'));
  const click = (node, at = { clientX: 50, clientY: 50 }) => shell().dispatch('click', { ...at, target: node });
  const binOf = key => ctx.bins().find(node => node.dataset.bin === key);
  return { ...ctx, rows, shell, canvas, probe, crumbs, click, binOf, done: () => { delete global.matchMedia; ctx.done(); } };
}

test('Lanes: a part\'s stages and a stage\'s steps in the order the code runs them, each lane from what starts it, with arrows; boxes started on their own sit apart; no lanes, the grid', async () => {
  const ctx = await deepMap({ stages: 4 });
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic'));
    const at = node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top) });
    const labels = () => ctx.root.querySelectorAll('div').filter(node => String(node.className).includes('bn-lane-label')).map(text);
    const arrows = kind => ctx.root.querySelectorAll('path').filter(node => String(node.getAttribute('class')).includes(kind)).length;
    const before = ctx.bins().map(node => node.dataset.bin);
    assert.ok(arrows('bn-order') > 0 && !labels().length, 'without an order: the grid and its dotted line');
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: {}, stages: {}, steps: {}, total: { ai: 0, ml: 0, rules: 0 },
      order: {
        parts: { j0: [{ items: ['j0s2', 'j0s0', 'j0s1'], from: [{ kind: 'tool', name: 'write' }, { kind: 'command', name: 'run' }], uses: ['j0s3'] }, { items: ['j0s3'], from: [{ kind: 'command', name: 'fix' }] }] },
        // fn1_3 is a command around fn1_1, folded into its box: its lane is fn1_1's.
        stages: { 'j0/j0s1': [{ items: ['model.py#fn1_1', 'train.py#fn1_0', 'train.py#fn1_2'], from: [{ kind: 'tool', name: 'draft' }] }, { items: ['model.py#fn1_3'], from: [{ kind: 'command', name: 'draft' }] }, { items: ['train.py#fn1_4'], alone: true }] },
      }, wraps: { 'model.py#fn1_3': ['model.py#fn1_1'] } });
    await sleep(50);
    assert.deepEqual(ctx.bins().map(node => node.dataset.bin).sort(), before.sort(), 'the same boxes');
    // The lane, in the order it runs, with what starts it and what else it uses.
    assert.deepEqual(labels(), ['Starts whenasked to write or the “run” command3 in orderalso uses Stage 3', 'Starts whenthe “fix” command']);
    const [first, second, third, apart] = ['stage:j0s2', 'stage:j0s0', 'stage:j0s1', 'stage:j0s3'].map(key => at(ctx.binOf(key)));
    assert.ok(first.y === second.y && first.x < second.x && (third.y > second.y || third.x > second.x), 'run order, left to right');
    assert.ok(apart.y > Math.max(first.y, third.y), 'a box another command starts sits under the lane');
    assert.equal(arrows('bn-lane-step'), 2, 'an arrow from each box to the next');
    assert.equal(arrows('bn-order'), 0, 'no dotted grid order');
    const frameOf = () => ctx.root.querySelectorAll('div').filter(node => String(node.className).split(' ').includes('bn-lane'));
    assert.equal(frameOf().length, 1, 'the lane is framed');
    // A box in a lane can be dragged: its frame and title follow, the arrows too, and the place is
    // kept apart from the grid's.
    const wide = parseFloat(frameOf()[0].style.width), moving = ctx.binOf('stage:j0s1');
    ctx.canvas().dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: moving });
    ctx.canvas().dispatch('pointermove', { clientX: 400, clientY: 100, pointerId: 1, target: moving });
    ctx.canvas().dispatch('pointerup', { clientX: 400, clientY: 100, pointerId: 1, type: 'pointerup', target: moving });
    assert.ok(Math.abs(at(ctx.binOf('stage:j0s1')).x - third.x - 300) < 1, 'it moved');
    assert.ok(parseFloat(frameOf()[0].style.width) > wide + 100, 'the frame stretched to keep it');
    assert.equal(ctx.posts.filter(post => post.type === 'layout' && post.key === 'bins').at(-1).id, 'job:j0|lanes>stage:j0s1');
    assert.equal(arrows('bn-lane-step'), 2);
    // A stage: the step that runs the others leads them; steps nothing here runs, on their own.
    // (Right after a drop a click is the drop's own, and does not open the box.)
    await sleep(320);
    ctx.click(ctx.binOf('stage:j0s1'), { clientX: 400, clientY: 100 });
    await sleep(350);
    assert.deepEqual(labels(), ['Starts whenasked to draft or the “draft” command3 in order', 'On their own'], 'the folded command joins the lane of the step it runs');
    assert.ok(!ctx.binOf('step:model.py#fn1_3'), 'no box of its own');
    const [runner, next] = ['step:model.py#fn1_1', 'step:train.py#fn1_0'].map(key => at(ctx.binOf(key)));
    assert.ok(runner.y === next.y && runner.x < next.x);
    // The lane's title stays clear of the via tab on its first box.
    const title = ctx.root.querySelectorAll('div').find(node => String(node.className).includes('bn-lane-label'));
    assert.ok(parseFloat(title.style.top) + 20 <= runner.y - 12, 'room for the via tab under the title');
  } finally { ctx.done(); }
});

test('Lanes that wrap turn back on the next row: the arrow at the turn is a short one down, and no line crosses the boxes', async () => {
  const ctx = await deepMap({ stages: 6 });
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic'));
    const at = node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top) });
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: {}, stages: {}, steps: {}, total: { ai: 0, ml: 0, rules: 0 },
      order: { parts: { j0: [{ items: ['j0s0', 'j0s1', 'j0s2', 'j0s3', 'j0s4'], from: [{ kind: 'tool', name: 'write' }] }, { items: ['j0s5'], alone: true }] }, stages: {} } });
    await sleep(50);
    const [a, b, c, d, e] = ['j0s0', 'j0s1', 'j0s2', 'j0s3', 'j0s4'].map(id => at(ctx.binOf('stage:' + id)));
    assert.ok(a.y === b.y && b.y === c.y && a.x < b.x && b.x < c.x, 'the first row runs left to right');
    assert.ok(Math.abs(d.x - c.x) < 1 && d.y > c.y, 'the turn: straight down');
    assert.ok(e.y === d.y && e.x < d.x, 'the next row runs back');
  } finally { ctx.done(); }
});

test('Wrappers: a step that only hands the work to another step of its stage is a tab on that step\'s box, not a box; one around a step of another stage says where the work goes', async () => {
  const ctx = await deepMap();
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic'));
    // fn1_3 is a command around fn1_1 (itself a tool around fn1_2... not here): fn1_3 → fn1_1;
    // fn1_4 wraps fn0_2 in stage 0.
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: {}, stages: {},
      // fn1_4 has no AI of its own: the two it reaches are fn0_2's.
      steps: { 'train.py#fn1_4': { ai: 2, ml: 0, rules: 5, models: ['model-x'], own: { ai: 0, ml: 0, rules: 0 } } }, total: { ai: 0, ml: 0, rules: 0 },
      wraps: { 'model.py#fn1_3': ['model.py#fn1_1'], 'train.py#fn1_4': ['train.py#fn0_2'] } });
    ctx.click(ctx.binOf('stage:j0s1'));
    await sleep(350);
    assert.deepEqual(ctx.bins().map(node => node.dataset.bin), ['step:train.py#fn1_0', 'step:model.py#fn1_1', 'step:train.py#fn1_2', 'step:train.py#fn1_4'], 'the wrapper is not a box of its own');
    const host = ctx.binOf('step:model.py#fn1_1');
    assert.match(text(host.querySelector('.bn-entries')), /^viafn1_3$/);
    const entry = host.querySelectorAll('button').find(button => button.className.includes('bn-entry'));
    assert.equal(entry.dataset.bins, 'jump', 'the tab opens the wrapper\'s code');
    assert.equal(entry.dataset.file, 'model.py');
    // Around a step of another stage: where the work goes, and it shows that step.
    // It shows no AI of its own: one quiet mark says where the AI it reaches is.
    const marks = ctx.binOf('step:train.py#fn1_4').querySelectorAll('button').filter(button => button.className.includes('bn-badge'));
    assert.deepEqual(marks.map(button => [text(button), button.className.includes('passed')]), [['→ AI 2', true]]);
    assert.match(marks[0].getAttribute('title'), /No AI of its own: it hands the work to fn0_2, which reaches 2 AI calls/);
    const away = ctx.binOf('step:train.py#fn1_4').querySelectorAll('button').find(button => button.className.includes('bn-handsto'));
    assert.match(text(away), /hands the work to fn0_2 · Stage 0/);
  } finally { ctx.done(); }
});

test('B3: a click and Enter each enter one level: job › stage › step, the step\'s inner steps inside it; breadcrumbs jump back', async () => {
  const ctx = await deepMap();
  try {
    assert.match(ctx.crumbs(), /^System›Job 0$/);
    ctx.click(ctx.binOf('stage:j0s1'));
    await sleep(350);
    assert.equal(ctx.crumbs(), 'System›Job 0›Stage 1');
    assert.deepEqual(ctx.bins().map(node => node.dataset.bin), ['step:train.py#fn1_0', 'step:model.py#fn1_1', 'step:train.py#fn1_2', 'step:model.py#fn1_3', 'step:train.py#fn1_4'], 'the top-level steps in order');
    assert.match(ctx.binOf('step:train.py#fn1_0').attributes['aria-label'], /^Step 1 of 5, Step 0 of stage 1, 2 inner steps/);
    ctx.shell().dispatch('keydown', { key: 'Enter', target: ctx.binOf('step:train.py#fn1_0') });
    await sleep(350);
    assert.equal(ctx.crumbs(), 'System›Job 0›Stage 1›fn1_0');
    assert.deepEqual(ctx.bins().map(node => node.dataset.bin), ['step:train.py#inner1_0_0', 'step:train.py#inner1_0_1']);
    const crumb = ctx.root.querySelector('.bn-crumbs').children.find(node => node.dataset?.depth === '1');
    ctx.shell().dispatch('click', { target: crumb });
    await sleep(350);
    assert.equal(ctx.crumbs(), 'System›Job 0', 'the breadcrumb jumps two levels');
    assert.equal(ctx.binOf('stage:j0s1').attributes.tabindex, '0', 'focus is back on the stage we came from');
  } finally { ctx.done(); }
});

test('B3: a drag of 4 px or more moves a bin and does not enter it; the place is saved and still there after a reload; under 4 px is a click', async () => {
  const webState = { value: undefined, get() { return this.value; }, set(next) { this.value = next; } };
  const ctx = await deepMap({ webState });
  try {
    const node = ctx.binOf('stage:j0s0'), before = ctx.probe().rects().get('stage:j0s0');
    ctx.canvas().dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: node });
    ctx.canvas().dispatch('pointermove', { clientX: 103, clientY: 100, pointerId: 1, target: node });
    assert.equal(ctx.probe().rects().get('stage:j0s0').x, before.x, 'under 4 px nothing moves');
    ctx.canvas().dispatch('pointermove', { clientX: 300, clientY: 40, pointerId: 1, target: node });
    ctx.canvas().dispatch('pointerup', { clientX: 300, clientY: 40, pointerId: 1, type: 'pointerup', target: node });
    ctx.click(node, { clientX: 300, clientY: 40 });
    await sleep(350);
    assert.match(ctx.crumbs(), /^System›Job 0$/, 'the drag did not enter the stage');
    const after = ctx.probe().rects().get('stage:j0s0');
    assert.ok(Math.abs(after.x - before.x - 200) < 1 && Math.abs(after.y - before.y + 60) < 1, 'it moved with the pointer, free of every slot');
    const saved = ctx.posts.filter(post => post.type === 'layout' && post.key === 'bins');
    assert.equal(saved.at(-1).id, 'job:j0>stage:j0s0');
    assert.ok(webState.value.bins.layout['job:j0>stage:j0s0'], 'kept in the webview state');
    ctx.done();
    // A reload: a new panel with the same webview state lands in the same place, the bin where it was dropped.
    const again = await deepMap({ webState });
    try {
      assert.match(again.crumbs(), /^System›Job 0$/);
      const reloaded = again.probe().rects().get('stage:j0s0');
      assert.ok(Math.abs(reloaded.x - after.x) < 1 && Math.abs(reloaded.y - after.y) < 1, 'still there after a reload');
      // From .yamori alone (no webview state) too: the shell carries the places.
      const fromShell = mount({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, binsLayout: { 'system>job:j0': { x: 5000, y: 5000 } } });
      await sleep(5);
      fromShell.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: [{ id: 'j0', name: 'J0', stages: [] }, { id: 'j1', name: 'J1', stages: [] }], shared: [] });
      await sleep(5);
      const probe = fromShell.view.binsProbe(), frame = probe.frame;
      assert.ok(Math.abs(probe.rects().get('job:j0').x - (frame.layout.inner.x + frame.layout.inner.w / 2)) < 1);
      fromShell.done();
      // A click (under 4 px) still enters.
      const stage = again.binOf('stage:j0s2');
      again.canvas().dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: stage });
      again.canvas().dispatch('pointerup', { clientX: 102, clientY: 101, pointerId: 1, type: 'pointerup', target: stage });
      again.click(stage, { clientX: 102, clientY: 101 });
      await sleep(350);
      assert.match(again.crumbs(), /Stage 2$/);
    } finally { again.done(); }
  } finally { ctx.done(); }
});

test('B3: dragging onto a sibling\'s slot swaps them, with the flow connectors redrawn every move; Reset layout puts back the default grid', async () => {
  const ctx = await deepMap();
  try {
    const home = ctx.probe().rects(), a = ctx.binOf('stage:j0s0'), b = home.get('stage:j0s1'), start = home.get('stage:j0s0');
    const paths = () => ctx.root.querySelector('.bn-links').children.filter(node => node.className?.includes?.('bn-flow') || node.attributes?.class?.includes('bn-flow')).map(node => node.attributes.d);
    const firstLinks = paths();
    assert.equal(firstLinks.length, 2, 'stage → stage connectors at the job level');
    ctx.canvas().dispatch('pointerdown', { clientX: 0, clientY: 0, pointerId: 1, target: a });
    ctx.canvas().dispatch('pointermove', { clientX: b.x - start.x, clientY: b.y - start.y, pointerId: 1, target: a });
    assert.notDeepEqual(paths(), firstLinks, 'connectors follow the drag live');
    assert.equal(ctx.probe().rects().get('stage:j0s1').x, start.x, 'the sibling eases into the vacated home');
    ctx.canvas().dispatch('pointerup', { clientX: b.x - start.x + 5, clientY: b.y - start.y, pointerId: 1, type: 'pointerup', target: a });
    assert.equal(ctx.probe().rects().get('stage:j0s0').x, b.x, 'the dragged bin snaps to the slot');
    ctx.shell().dispatch('click', { target: ctx.shell().querySelectorAll('button').find(node => node.dataset.bins === 'reset') });
    const reset = ctx.probe().rects();
    assert.deepEqual([reset.get('stage:j0s0').x, reset.get('stage:j0s1').x], [start.x, b.x], 'back to the default grid');
    assert.ok(ctx.posts.some(post => post.type === 'layout' && post.key === 'bins' && post.reset), 'and .yamori forgets the places');
    assert.match(ctx.crumbs(), /^System›Job 0$/, 'without leaving the level');
  } finally { ctx.done(); }
});

test('B3: wheel and pan only move the world: no page render, no redraw of the bins', async () => {
  const ctx = await deepMap();
  try {
    const renders = ctx.root.replaced, draws = ctx.probe().draws, world = ctx.root.querySelector('.st-world-html'), before = world.style.transform;
    ctx.canvas().dispatch('wheel', { deltaY: 10, deltaX: 30 });
    ctx.canvas().dispatch('wheel', { deltaY: -60, clientX: 10, clientY: 10, ctrlKey: true });
    ctx.canvas().dispatch('pointerdown', { clientX: 10, clientY: 10, pointerId: 2, target: ctx.canvas() });
    ctx.canvas().dispatch('pointermove', { clientX: 90, clientY: 50, pointerId: 2, target: ctx.canvas() });
    ctx.canvas().dispatch('pointerup', { clientX: 90, clientY: 50, pointerId: 2, type: 'pointerup', target: ctx.canvas() });
    await sleep(20);
    assert.notEqual(world.style.transform, before);
    assert.equal(ctx.root.replaced, renders, 'no render()');
    assert.equal(ctx.probe().draws, draws, 'no redraw');
  } finally { ctx.done(); }
});

test('B3: wheel zoom past a bin\'s fit enters it and out past the level\'s fit leaves it (hysteresis); reduced motion jumps', async () => {
  const ctx = await deepMap({ reduced: true });
  try {
    const rect = ctx.probe().rects().get('stage:j0s1');
    const at = { clientX: rect.x + rect.w / 2, clientY: rect.y + rect.h / 2 };
    ctx.canvas().dispatch('pointermove', { ...at, pointerId: 3, target: ctx.canvas() });
    for (let i = 0; i < 30 && /Job 0$/.test(ctx.crumbs()); i++) { ctx.canvas().dispatch('wheel', { deltaY: -100, ...at }); await sleep(5); }
    assert.match(ctx.crumbs(), /Stage 1$/, 'zoomed into the stage under the pointer');
    assert.equal(ctx.probe().view.k, 1, 'reduced motion: the camera jumps, no animation');
    await sleep(420);
    for (let i = 0; i < 30 && /Stage 1$/.test(ctx.crumbs()); i++) { ctx.canvas().dispatch('wheel', { deltaY: 100, ...at }); await sleep(5); }
    assert.match(ctx.crumbs(), /Job 0$/, 'zoomed back out');
    ctx.shell().dispatch('keydown', { key: 'Enter', target: ctx.binOf('stage:j0s2') });
    await sleep(0);
    assert.match(ctx.crumbs(), /Stage 2$/, 'Enter jumps in at once');
  } finally { ctx.done(); }
});

test('B3: a 155-step job enters a stage in under 80 ms with its steps cached', async () => {
  const ctx = await deepMap({ stages: 9, per: 13 });
  try {
    const steps = Object.values(ctx.rows).flat().length;
    assert.ok(steps >= 155, steps + ' steps');
    const start = performance.now();
    await ctx.probe().enter('stage:j0s4', { animate: false });
    const took = performance.now() - start;
    assert.match(ctx.crumbs(), /Stage 4$/);
    assert.ok(ctx.bins().length >= 12 && ctx.bins().length <= 16, ctx.bins().length + ' bins');
    assert.ok(took < budget(80), 'entered in ' + took.toFixed(1) + ' ms');
  } finally { ctx.done(); }
});

// --- B4: the file level ---
test('learning trail distinguishes opening a step from marking it understood and shows it in settings', async () => {
  const ctx = await deepMap();
  try {
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: ctx.parts, links: [], shared: [], canRemember: true, trail: { version: 0, visits: [] } });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const last = () => ctx.posts.filter(p => p.type === 'map/learning').at(-1);
    assert.equal(last().action, 'visit');
    assert.equal(last().symbol, 'fn0_1');
    const button = ctx.root.querySelector('.bn-learning-mark');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    ctx.shell().dispatch('click', { target: button });
    assert.equal(last().action, 'mark');
    const visit = { ...last(), title: 'fn0_1', stageName: 'Stage 0' };
    ctx.view.receive({ type: 'map/learning', trail: { version: 2, visits: [visit] } });
    ctx.view.receive({ type: 'map/learning', trail: { version: 1, visits: [] } });
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    ctx.shell().dispatch('click', { target: ctx.root.querySelectorAll('button').find(b => b.dataset.bins === 'agentsToggle') });
    const trailPanel = ctx.root.querySelector('.bn-learning');
    assert.match(text(trailPanel), /Your learning trail.*Stage 0.*Marked understood/);
    ctx.click(trailPanel.querySelectorAll('button').find(b => b.dataset.bins === 'learningOpen'));
    await until(() => /fn0_1›model.py$/.test(ctx.crumbs()));
    const reopened = ctx.root.querySelector('.bn-learning-mark');
    assert.equal(reopened.getAttribute('aria-pressed'), 'true');
    ctx.click(reopened);
    assert.equal(last().understood, false);
  } finally { ctx.done(); }
});

test('Pseudocode two ways: plain pseudocode in the program\'s words (a line opens its code under it), or the detailed walkthrough beside one code column that lights the step\'s lines; the choice stays', async () => {
  const webState = { value: undefined, get() { return this.value; }, set(next) { this.value = next; } };
  const ctx = await deepMap({ webState });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step');
    ctx.view.receive({ type: 'map/step', req: asked[0].req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function',
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Sum up an order.\nSTEPS:\n- Takes the items from the order\n- The order is paid when nothing is owed', lineMap: [[3, 12, 12], [4, 14, 16]] }] });
    await sleep(5);
    const sheet = () => ctx.root.querySelector('.bn-sheet');
    const code = { start: 11, language: 'python', lines: ['def settle(order):', '    items = order.items or []', '    total = sum(items)', '    if not order.owed:', '        state = "paid"', '    else: state = "waiting"', '    return state, total', ''] };
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'logicTab' && node.dataset.tab === 'pseudocode'));
    // Plain, first: asked once of the host.
    const plain = ctx.posts.filter(post => post.type === 'map/plain');
    assert.equal(plain.length, 1);
    assert.deepEqual([plain[0].part, plain[0].stage, plain[0].position], ['j0', 'j0s0', 3]);
    // While it is written: where it is, how long it has taken, and the shape of what is to come.
    assert.match(text(sheet().querySelector('.bn-plainpc-status')), /Reading who calls it and with what…\d+ s/);
    assert.ok(sheet().querySelectorAll('div').filter(node => String(node.className).includes('bn-plainpc-skel')).length >= 2, 'lines still to come, as shapes');
    assert.equal(sheet().querySelector('.bn-plainpc').getAttribute('aria-busy'), 'true');
    ctx.view.receive({ type: 'map/plainProgress', req: plain[0].req, phase: 'think' });
    await sleep(5);
    assert.match(text(sheet().querySelector('.bn-plainpc-status')), /Thinking it through/);
    // Lines come in as they are written; the last one carries the caret.
    ctx.view.receive({ type: 'map/plainProgress', req: plain[0].req, phase: 'write', lines: [{ text: 'IF nothing is left to pay', depth: 0, from: 14, to: 14 }] });
    await sleep(5);
    assert.match(text(sheet().querySelector('.bn-plainpc-status')), /Writing it in plain words · 1 line/);
    const streamed = sheet().querySelectorAll('div').filter(node => String(node.className).includes('bn-plainpc-line'));
    assert.deepEqual(streamed.map(text), ['1IF nothing is left to pay']);
    assert.ok(streamed[0].className.includes(' last'), 'the caret on the line just written');
    ctx.view.receive({ type: 'map/plain', req: plain[0].req, status: 'written', file: 'model.py', symbol: 'fn0_1', code, lines: [
      { text: 'IF nothing is left to pay', depth: 0, from: 14, to: 14 },
      { text: 'the order is paid', depth: 1, from: 15, to: 15 },
      { text: 'RETURN its state and total to whoever asked', depth: 0, from: 17, to: 17 },
    ] });
    await sleep(5);
    const lines = () => sheet().querySelectorAll('div').filter(node => String(node.className).includes('bn-plainpc-line'));
    assert.deepEqual(lines().map(text), ['1IF nothing is left to pay', '2the order is paid', '3RETURN its state and total to whoever asked']);
    assert.ok(parseFloat(lines()[1].querySelector('.bn-code').style.paddingLeft) > parseFloat(lines()[0].querySelector('.bn-code').style.paddingLeft || '0'), 'the words step in under their IF; the numbers stay in one column');
    assert.doesNotMatch(text(sheet()), /Takes the items|Decides|Gives back/, 'no walkthrough plumbing, no labels');
    assert.ok(!sheet().querySelector('.bn-plainpc-status') && !sheet().querySelectorAll('div').some(node => String(node.className).includes('bn-plainpc-skel')), 'done: no status, no shapes');
    assert.ok(!lines()[0].className.includes(' in') && lines()[1].className.includes(' in'), 'only the lines not shown while it was written come in');
    // A line opens its code under it, with no second request.
    const posts = ctx.posts.length;
    ctx.click(lines()[0]);
    const peek = () => sheet().querySelector('.bn-peek');
    assert.match(text(peek()), /14\s*if not order\.owed:/);
    assert.doesNotMatch(text(peek()), /total = sum/, 'only that line');
    assert.equal(ctx.posts.filter(post => post.type === 'map/source').length, ctx.posts.slice(0, posts).filter(post => post.type === 'map/source').length);
    ctx.click(lines()[0]);
    assert.ok(!peek(), 'a second click closes it');
    // Detailed: the walkthrough steps beside one column of the block's code.
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'pseudoView' && node.dataset.view === 'detailed'));
    assert.equal(webState.value.bins.pseudoView, 'detailed', 'the choice stays');
    const full = ctx.posts.filter(post => post.type === 'map/source' && post.full);
    assert.equal(full.length, 1, 'the block\'s code, asked once');
    ctx.view.receive({ type: 'map/source', req: full[0].req, status: 'found', full: true, file: 'model.py', language: 'python', line: 11, end: 18, blockStart: 11, blockEnd: 18,
      lines: code.lines.map((line, at) => ({ number: 11 + at, text: line })) });
    await sleep(5);
    const column = sheet().querySelector('.bn-walk-code');
    assert.ok(column, 'one code column');
    const codeLines = column.querySelectorAll('div').filter(node => String(node.className).includes('bn-walk-line'));
    assert.equal(codeLines.length, 8, 'the whole block, once');
    assert.match(text(codeLines[0]), /^11def settle\(order\):$/, 'its shared indentation gone');
    const firstStep = sheet().querySelectorAll('div').find(node => node.dataset?.pcfrom === '12');
    assert.equal(text(codeLines[1].querySelector('.bn-walk-step')), text(firstStep.querySelector('.bn-num')), 'each step numbered where its code starts, as on its left');
    // Choosing a step lights its lines there.
    const step = sheet().querySelectorAll('div').find(node => node.dataset?.pcfrom === '14');
    ctx.click(step);
    assert.deepEqual(codeLines.filter(line => line.classList.contains('lit')).map(line => line.dataset.line), ['14', '15', '16']);
    assert.ok(!sheet().querySelector('#bn-function-reference') || sheet().querySelector('#bn-function-reference').hidden, 'the side pane stays closed: the code is already beside it');
    // A real press on a line stays on the line: the map must not take it for a press on its background (which goes back).
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'pseudoView' && node.dataset.view === 'plain'));
    const pressed = sheet().querySelectorAll('div').find(node => node.dataset.bins === 'plainLine'), map = ctx.root.querySelector('.st-canvas2');
    assert.ok(pressed && map);
    for (const type of ['pointerdown', 'pointerup']) map.dispatch(type, { type, target: pressed, button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    await sleep(5);
    assert.ok(sheet()?.querySelector('.bn-plainpc'), 'still on the step');
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'pseudoView' && node.dataset.view === 'detailed'));
    // Back to Plain: kept, not asked again.
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'pseudoView' && node.dataset.view === 'plain'));
    assert.match(text(sheet()), /RETURN its state and total/);
    assert.equal(ctx.posts.filter(post => post.type === 'map/plain').length, 1);
  } finally { ctx.done(); }
});

test('the page\'s styles are whole: every brace opened is closed, so no rule is swallowed by an unfinished @media', () => {
  const { BINS_STYLE } = require('../src/views/bins-view.js');
  let depth = 0, line = 1, opened = [];
  const text = BINS_STYLE.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' ')).replace(/(["'])(?:\\.|(?!\1).)*\1/g, quoted => quoted.replace(/[{}]/g, ' '));
  for (const ch of text) {
    if (ch === '\n') line++;
    else if (ch === '{') { depth++; opened.push(line); }
    else if (ch === '}') { depth--; opened.pop(); assert.ok(depth >= 0, 'a brace closed that was never opened, line ' + line); }
  }
  assert.equal(depth, 0, 'braces left open, from style lines ' + opened.join(', '));
});

test('Where it sits: above the pseudocode, what starts it → the steps down to it → its caller → it → the AI its result feeds; boxes open what they name', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step');
    ctx.view.receive({ type: 'map/step', req: asked[0].req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function',
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Brief one part.\nSTEPS:\n- Build it', lineMap: [[3, 12, 12]] }] });
    await sleep(5);
    const sheet = () => ctx.root.querySelector('.bn-sheet');
    ctx.click(sheet().querySelectorAll('button').find(node => node.dataset.bins === 'logicTab' && node.dataset.tab === 'pseudocode'));
    const where = ctx.posts.filter(post => post.type === 'map/where');
    assert.equal(where.length, 1, 'asked once, with no model');
    const node = (key, symbol, does) => ({ key, symbol, file: key.split('#')[0], line: 1, ...(does ? { does } : {}) });
    ctx.view.receive({ type: 'map/where', req: where[0].req, status: 'found', file: 'model.py', symbol: 'fn0_1', where: {
      entries: [{ kind: 'tool', name: 'write', key: 'tools.py#write_tool' }, { kind: 'command', name: 'fix', key: 'cli.py#fix_cmd' }],
      // fn0_0 is a step of the map; run_all is not.
      paths: [[node('tools.py#write_tool', 'write_tool'), node('train.py#fn0_0', 'fn0_0', 'Writes every part'), node('draft.py#draft_part', 'draft_part', 'Drafts one part')], [node('cli.py#fix_cmd', 'fix_cmd'), node('draft.py#draft_part', 'draft_part', 'Drafts one part')]],
      callers: [{ ...node('draft.py#draft_part', 'draft_part', 'Drafts one part'), at: 20, code: 'messages = build(part, fn0_1(part))', feeds: { symbol: 'draft_part', models: ['model-x'] } }, { ...node('other.py#other', 'other'), at: 4 }],
    } });
    await sleep(5);
    const strip = () => sheet().querySelector('.bn-where');
    const flow = () => strip().querySelector('.bn-where-flow').children.map(text).filter(words => words !== '→');
    assert.deepEqual(flow(), ['tool write+1', '⋯ 1 step', 'draft_partDrafts one part', 'fn0_1Step 1 of stage 0', 'model-xgets it in what draft_part sends']);
    assert.match(text(strip()), /Also called by other/);
    // Every way to it, and the steps between, on demand.
    ctx.click(strip().querySelectorAll('button').find(button => button.dataset.bins === 'whereMore'));
    assert.deepEqual(flow(), ['tool write+1', 'fn0_0Writes every part', 'draft_partDrafts one part', 'fn0_1Step 1 of stage 0', 'model-xgets it in what draft_part sends']);
    assert.match(text(strip().querySelector('.bn-where-ways')), /command fix→draft_part.*→fn0_1/);
    // A box that is not a step of the map opens how it works beside the map: the place stays.
    ctx.click(strip().querySelectorAll('button').find(button => button.dataset.bins === 'whereGo' && button.dataset.symbol === 'draft_part'));
    const process = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.deepEqual([process.file, process.symbol], ['draft.py', 'draft_part']);
    assert.match(ctx.crumbs(), /fn0_1/);
    // A step of the map: one click goes to its box; the back arrow (or the button beside the
    // breadcrumbs) comes back to where it was opened from.
    ctx.click(strip().querySelectorAll('button').find(button => button.dataset.bins === 'whereGo' && button.dataset.symbol === 'fn0_0'));
    await sleep(400);
    assert.match(ctx.crumbs(), /Stage 0›fn0_0/);
    const returning = () => ctx.root.querySelectorAll('button').find(button => button.dataset.bins === 'returnBack');
    assert.match(text(returning()), /← Back to fn0_1/);
    const arrow = ctx.root.querySelectorAll('button').find(button => button.dataset.bins === 'back');
    assert.match(arrow.getAttribute('title'), /Back to fn0_1/);
    ctx.click(arrow);
    await sleep(400);
    assert.match(ctx.crumbs(), /fn0_1›model\.py$/, 'back where it was opened from');
    assert.ok(!returning(), 'nothing more to go back to');
    assert.match(ctx.root.querySelectorAll('button').find(button => button.dataset.bins === 'back').getAttribute('title'), /Back one level/);
  } finally { ctx.done(); }
});

test('B4: a step with no inner steps opens as its file: cached pseudocode in the bin; line clicks show source in place without a model call', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    assert.equal(ctx.crumbs(), 'System›Job 0›Stage 0›fn0_1›model.py', 'the file is the last breadcrumb');
    const asked = ctx.posts.filter(post => post.type === 'map/step');
    assert.deepEqual(asked.map(post => [post.part, post.stage, post.position]), [['j0', 'j0s0', 3]], 'its pseudocode comes from map/step (cache only)');
    ctx.view.receive({ type: 'map/step', req: asked[0].req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function', details: [],
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Count things.\nSTEPS:\n- Add one\n- Return it', lineMap: [[3, 12, 12], [4, 17, 18]] }] });
    await sleep(5);
    const sheet = ctx.root.querySelector('.bn-sheet');
    assert.ok(sheet, 'the file bin');
    assert.match(text(sheet), /Count things\./);
    const lines = sheet.querySelectorAll('.bn-pline');
    assert.equal(lines.length, 4);
    ctx.shell().dispatch('click', { target: lines[2] });
    const request = ctx.posts.at(-1);
    assert.deepEqual(request, { type: 'map/source', req: request.req, part: 'j0', stage: 'j0s0', position: 3,
      section: 0, pseudocodeLine: 3, sectionStart: 11, sectionEnd: 18 });
    ctx.view.receive({ type: 'map/source', req: request.req, status: 'found', exact: true, file: 'model.py', line: 12, end: 12, lines: [
      { number: 11, text: 'def count():' }, { number: 12, text: '    n += 1', matched: true }, { number: 13, text: '    return n' },
    ] });
    const pane = sheet.querySelector('#bn-function-reference');
    assert.equal(pane.hidden, false);
    assert.match(text(pane.querySelector('.is-match')), /12    n \+= 1/);
    assert.equal(lines[2].querySelector('.bn-source-line').getAttribute('aria-pressed'), 'true');
    assert.equal(lines[1].querySelector('.bn-source-line').getAttribute('aria-pressed'), 'false');
    ctx.click(pane.querySelectorAll('button').find(button => text(button) === 'Expand block'));
    const full = ctx.posts.at(-1);
    assert.deepEqual(full, { ...request, req: full.req, full: true });
    ctx.view.receive({ type: 'map/source', req: full.req, status: 'found', exact: true, full: true, file: 'model.py', line: 12, end: 12,
      blockStart: 11, blockEnd: 18, language: 'python', lines: [
        { number: 11, text: 'def count():' }, { number: 12, text: '    n += 1', matched: true }, { number: 18, text: '    return n' },
      ] });
    assert.ok(pane.parentNode.classList.contains('has-expanded-source'));
    assert.match(text(pane.querySelector('.bn-source-code')), /return n/);
    assert.equal(text(pane.querySelector('.bn-t-key')), 'def');
    assert.equal(text(pane.querySelector('.bn-t-num')), '1');
    ctx.click(pane.querySelectorAll('button').find(button => text(button) === 'Open in editor'));
    const editor = ctx.posts.at(-1);
    assert.deepEqual(editor, { ...request, type: 'map/sourceEditor', req: editor.req });
    ctx.view.receive({ type: 'map/sourceEditor', req: editor.req, status: 'unavailable', error: 'No editor found.' });
    assert.match(text(pane.querySelector('.bn-source-status')), /No editor found/);
    ctx.shell().dispatch('click', { target: sheet.querySelector('.bn-chipbtn') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'jump', file: 'model.py', line: 11, endLine: 18, preserveFocus: true });
    assert.ok(!ctx.posts.some(post => post.type === 'map/describeStep'), 'the cache exists: no request to write pseudocode');
    assert.ok(ctx.posts.every(post => (/^map\//.test(post.type) || ['agentView/timeline', 'agentView/rules'].includes(post.type)) || post.type === 'jump'), 'no model calls');
  } finally { ctx.done(); }
});

test('a step\'s description can be edited on its page: Save sends describeStep and shows your words at once; Cancel keeps it', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const sheet = () => ctx.root.querySelector('.bn-sheet'), button = label => sheet().querySelectorAll('button').find(node => text(node) === label);
    ctx.shell().dispatch('click', { target: button('Edit description') });
    const box = sheet().querySelector('textarea');
    assert.equal(box.value ?? text(box), 'Step 1 of stage 0', 'starts from the description shown');
    ctx.shell().dispatch('click', { target: button('Cancel') });
    assert.equal(sheet().querySelector('textarea'), null);
    assert.ok(!ctx.posts.some(post => post.type === 'describeStep'), 'Cancel sends nothing');
    ctx.shell().dispatch('click', { target: button('Edit description') });
    const again = sheet().querySelector('textarea');
    again.value = 'Also an entry point:  ledgerly run starts here.';
    ctx.shell().dispatch('input', { target: again });
    ctx.shell().dispatch('click', { target: button('Save') });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'describeStep').at(-1), { type: 'describeStep', part: 'j0', stage: 'j0s0', file: 'model.py', symbol: 'fn0_1', what: 'Also an entry point: ledgerly run starts here.' });
    assert.match(text(sheet().querySelector('.bn-logic-purpose')), /Also an entry point: ledgerly run starts here\./, 'shown at once');
    assert.match(text(sheet()), /Written by you/);
    assert.match(ctx.view.binsProbe().live(), /Yamori keeps this description/);
  } finally { ctx.done(); }
});

test('Behavior opens by default, scopes a check request and shows the preview without applying it', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', ...asked, rev: 1, file: 'model.py', symbol: 'fn0_1', current: true,
      sections: [{ title: 'fn0_1', startLine: 12, endLine: 13, pseudocode: 'INPUTS: A script.\nRETURNS: Findings.' }],
      details: [{ kind: 'decides', text: 'Checks whether the script fits.' }],
      logic: { outcomes: [{ kind: 'Fallback', file: 'model.py', line: 12, cases: [{ when: 'pace is missing', outcome: 'Use the configured pace.' }] }],
        settings: ['video.wpm'], settingValues: { 'video.wpm': { value: 140, file: 'config.json' } },
        rules: [{ file: 'rules.py', line: 4, symbol: '_runtime', title: 'runtime', limits: [{ name: 'grace', value: '15' }],
          findings: [{ level: 'Warning', label: 'nearly over', message: 'Leave room for pauses.' }] }] } });
    const byId = id => ctx.root.querySelector('#bn-step-' + id);
    const button = (action, match = () => true) => ctx.shell().querySelectorAll('button').find(node => node.dataset.bins === action && match(node.dataset));
    const click = node => ctx.shell().dispatch('click', { target: node });
    assert.equal(!!byId('behavior').hidden, false);
    assert.equal(byId('pseudocode').getAttribute('hidden'), '');
    assert.match(text(byId('behavior')), /Pace is missing.*Use the configured pace.*Runtime.*Leave room for pauses.*140 in config.json/);
    assert.doesNotMatch(text(byId('behavior')), /A script|RETURNS/);
    assert.match(text(byId('pseudocode')), /Execution walkthrough.*A script.*Findings/);
    click(button('logicRequest', data => data.rule === '0'));
    const field = ctx.root.querySelector('#bn-logic-intent');
    field.value = 'Allow another five seconds.';
    ctx.shell().dispatch('input', { target: field });
    click(button('logicSubmit', data => data.action === 'preview'));
    const sent = ctx.posts.find(post => post.type === 'steerPreview');
    assert.deepEqual(sent.targets, [{ file: 'rules.py', symbol: '_runtime', line: 4 }]);
    assert.match(sent.intent, /Allow another five seconds/);
    ctx.view.update({ layered: true, bins: true, mapped: true, rev: 1, canApplySteer: false,
      steer: { intent: sent.intent, phase: 'preview', summary: 'Adds five seconds of grace.', files: [] } });
    assert.match(text(byId('changes')), /Adds five seconds of grace/);
    assert.equal(button('logicSteer', data => data.action === 'steerApply'), undefined);
    click(button('logicSubmit', data => data.action === 'save'));
    assert.deepEqual(ctx.posts.find(post => post.type === 'handToAgent').targets, [{ part: 'j0', stage: 'j0s0' }]);
    assert.ok(!ctx.posts.some(post => post.type === 'steerApply'));
  } finally { ctx.done(); }
});

test('B4: a step with no cached pseudocode shows an explicit Describe button, and only a click asks for it', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_3', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', req: asked.req, part: 'j0', stage: 'j0s0', position: asked.position, rev: 1, file: 'model.py', symbol: 'fn0_3', range: [31, 38], current: false, outdated: false, kind: 'function', details: [], sections: [] });
    await sleep(5);
    const sheet = ctx.root.querySelector('.bn-sheet'), describe = sheet.querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'describe');
    assert.ok(describe, 'a Describe button');
    assert.match(text(sheet), /No pseudocode for this step yet\./);
    assert.ok(!ctx.posts.some(post => post.type === 'map/describeStep'), 'nothing is written by itself');
    ctx.shell().dispatch('click', { target: describe });
    assert.deepEqual(ctx.posts.at(-1), { type: 'map/describeStep', part: 'j0', stage: 'j0s0', position: asked.position });
  } finally { ctx.done(); }
});

test('Branch: the river\'s branch chip lists branches; picking one makes the river that branch\'s and marks new and edited code up the map, the rest fades; the summary heads its panel; hovering a card shows the commits; Stop comparing ends it', async () => {
  const webState = { value: undefined, get() { return this.value; }, set(next) { this.value = next; } };
  const ctx = await deepMap({ webState });
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    assert.ok(ctx.root.querySelector('.bn-tl-river').contains?.(byBins('branchMenu')) ?? true, 'the chip is in the river\'s label');
    click(byBins('branchMenu'));
    assert.ok(ctx.posts.some(post => post.type === 'map/branches'), 'asks for branches');
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feature/x', base: 'main', refs: [{ name: 'feature/x', kind: 'local', subject: 'Speed up' }, { name: 'main', kind: 'local' }, { name: 'origin/pr-7', kind: 'pr', subject: 'Faster', pr: { number: 7, title: 'Faster loop', branch: 'pr-7', fetched: true } }] });
    const menu = () => ctx.root.querySelector('.bn-branch-menu');
    assert.match(text(menu()), /^.*Follow your checked-out branch.*Now feature\/x/, 'following your checkout comes first');
    assert.match(text(menu()), /Pull requests.*#7 Faster loop/); assert.match(text(menu()), /feature\/x.*checked out: includes changes not committed yet/);
    click(menu().querySelectorAll('button').find(node => node.dataset.ref === 'feature/x'));
    const asked = ctx.posts.filter(post => post.type === 'map/branch').at(-1);
    assert.deepEqual([asked.ref, asked.base], ['feature/x', 'main']);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/timeline').at(-1), { type: 'agentView/timeline', ref: 'feature/x' }, 'the river reads that branch');
    ctx.view.receive({ type: 'map/branch', req: asked.req, ref: 'feature/x', base: 'main', working: true,
      commits: [{ sha: 'a'.repeat(40), short: 'abc1234', subject: 'Speed up the first step', author: 'Dev One', date: new Date().toISOString(), body: 'Caches the reads.' }],
      files: [{ path: 'train.py', status: 'M', onMap: true, commits: ['abc1234'], added: [[1, 30]], defs: [
        { name: 'fn0_0', start: 1, end: 8, state: 'changed', commits: ['abc1234'] }, { name: 'fn0_2', start: 21, end: 28, state: 'new', commits: ['abc1234'] }, { name: 'helper', start: 40, end: 44, state: 'new', commits: ['working'] }] },
        { path: 'extra/new.py', status: 'A', onMap: false, commits: ['working'], added: [[1, 5]], defs: [] }] });
    await sleep(10);
    const bar = () => ctx.root.querySelector('.bn-branch-bar');
    assert.match(text(bar()), /feature\/x\s*into\s*main/); assert.match(text(bar()), /1 commit · 1 edited · 2 new · incl\. uncommitted/);
    assert.doesNotMatch(text(bar()), /not on the map/, 'the bar stays one line: the lists are in the side panel');
    assert.match(text(ctx.binOf('stage:j0s0')), /1 new · 1 edited in branch/, 'the stage counts its steps in words');
    assert.ok(ctx.binOf('stage:j0s1').className.includes('br-dim'), 'an untouched stage fades back');
    assert.ok(!ctx.binOf('stage:j0s0').className.includes('br-dim'));
    await ctx.probe().enter('stage:j0s0', { animate: false });
    assert.match(text(ctx.binOf('step:train.py#fn0_0')), /Edited in branch/); assert.match(text(ctx.binOf('step:train.py#fn0_2')), /New in branch/);
    assert.match(ctx.binOf('step:train.py#fn0_0').getAttribute('aria-label'), /Edited in branch on feature\/x/);
    // Hover: the commits and their messages.
    shell.dispatch('pointerover', { target: ctx.binOf('step:train.py#fn0_0') });
    const card = ctx.root.querySelector('.bn-branch-card');
    assert.equal(card.hidden, false);
    assert.match(text(card), /Edited in feature\/x, by this commit/); assert.match(text(card), /abc1234 Speed up the first step/); assert.match(text(card), /Caches the reads\./);
    // Remembered for the next time the map opens.
    assert.deepEqual(webState.value.bins.branch, { ref: 'feature/x', base: 'main', follow: false, chosen: false });
    assert.ok(ctx.root.querySelector('.bn-branch-panel').contains?.(bar()) ?? true, 'no bar over the map: the summary heads the panel');
    click(byBins('branchClear'));
    assert.equal(ctx.root.querySelector('.bn-branch-panel').hidden, true);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/timeline').at(-1), { type: 'agentView/timeline' }, 'the river is the checkout\'s again');
    assert.doesNotMatch(text(ctx.binOf('step:train.py#fn0_0')), /in branch/);
    assert.equal(webState.value.bins.branch, undefined);
  } finally { ctx.done(); }
});

test('Branch: a pull request stacked on another is compared with the branch it merges into, as on GitHub; a base you choose wins; Automatic goes back', async () => {
  const ctx = await deepMap();
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    const bar = () => text(ctx.root.querySelector('.bn-branch-bar')), asked = () => ctx.posts.filter(post => post.type === 'map/branch').at(-1);
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feat/search', base: 'origin/main', refs: [
      { name: 'feat/search', kind: 'pr', subject: 'Search by keyword', pr: { number: 21, title: 'Search by keyword', branch: 'feat/search', fetched: true, base: 'origin/feat/filters', baseName: 'feat/filters' } },
      { name: 'origin/feat/export', kind: 'pr', subject: 'Export', pr: { number: 7, title: 'Export', branch: 'feat/export', fetched: true, baseName: 'feat/gone' } },
      { name: 'feat/search', kind: 'local' }, { name: 'feat/filters', kind: 'local' }, { name: 'origin/feat/filters', kind: 'remote' }, { name: 'origin/feat/export', kind: 'remote' }, { name: 'origin/main', kind: 'remote' }] });
    const menu = () => ctx.root.querySelector('.bn-branch-menu');
    assert.match(text(menu()), /#21 Search by keyword\s*feat\/search into feat\/filters/, 'the menu says where a stacked PR merges');
    // Following the checkout: its PR's base, not main.
    click(byBins('branchFollow'));
    assert.deepEqual([asked().ref, asked().base], ['feat/search', 'origin/feat/filters']);
    ctx.view.receive({ type: 'map/branch', req: asked().req, ref: 'feat/search', base: 'origin/feat/filters', working: true, commits: [], files: [] });
    assert.match(bar(), /feat\/search\s*into\s*origin\/feat\/filters\s*\(PR #21's base\)/);
    // A base you choose wins, for every branch, until you pick Automatic again.
    click(byBins('branchMenu'));
    const select = () => menu().querySelector('select');
    assert.match(text(select()), /^Automatic · the PR's base, else origin\/main/);
    select().value = 'origin/main'; shell.dispatch('change', { target: select() });
    assert.deepEqual([asked().ref, asked().base], ['feat/search', 'origin/main']);
    assert.doesNotMatch(bar(), /PR #21's base/);
    select().value = ''; shell.dispatch('change', { target: select() });
    assert.equal(asked().base, 'origin/feat/filters', 'Automatic: the PR\'s base again');
    // A PR whose base is not fetched: the default, and the bar says why.
    click(menu().querySelectorAll('button').find(node => node.dataset.ref === 'origin/feat/export' && /#7/.test(text(node))));
    assert.equal(asked().base, 'origin/main');
    assert.match(bar(), /PR #7 merges into feat\/gone, not fetched yet/);
  } finally { ctx.done(); }
});

test('Branch menu: one row per branch (a PR takes its branch, a local branch and its origin/ copy at one commit are one row), commits ahead counted, those already in the base folded away, and a find field', async () => {
  const ctx = await deepMap();
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    click(byBins('branchMenu'));
    const refs = [
      { name: 'feat/search', kind: 'pr', sha: 's1', ahead: 4, behind: 2, pr: { number: 21, title: 'Search by keyword', branch: 'feat/search', fetched: true, base: 'origin/main', baseName: 'main' } },
      { name: 'main', kind: 'local', sha: 'm0', ahead: 0, behind: 6, subject: 'Merge #20' },
      { name: 'feat/search', kind: 'local', sha: 's1', ahead: 4, behind: 2 },
      { name: 'feat/export', kind: 'local', sha: 'e1', ahead: 3, behind: 0, subject: 'Export to CSV' },
      { name: 'feat/old', kind: 'local', sha: 'o1', ahead: 0, behind: 40, subject: 'Old work' },
      { name: 'origin/feat/search', kind: 'remote', sha: 's1', ahead: 4, behind: 2 },
      { name: 'origin/feat/export', kind: 'remote', sha: 'e0', ahead: 2, behind: 0, subject: 'Export, pushed' },
      { name: 'origin/feat/old', kind: 'remote', sha: 'o1', ahead: 0, behind: 40 },
      { name: 'origin/feat/gone', kind: 'remote', sha: 'g1', ahead: 0, behind: 90, subject: 'Merged long ago' },
      ...Array.from({ length: 6 }, (_, index) => ({ name: 'origin/old-' + index, kind: 'remote', sha: 'x' + index, ahead: 0, behind: 9, subject: 'Old ' + index })),
      { name: 'origin/main', kind: 'remote', sha: 'm1', ahead: 0, behind: 0 },
    ];
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'main', base: 'origin/main', refs });
    const menu = () => ctx.root.querySelector('.bn-branch-menu'), rows = () => menu().querySelectorAll('.bn-branch-row').filter(node => node.dataset.ref);
    assert.deepEqual(rows().map(node => node.dataset.ref), ['feat/search', 'main', 'feat/export', 'origin/feat/export', 'feat/old', 'origin/feat/gone', ...Array.from({ length: 6 }, (_, index) => 'origin/old-' + index)]);
    assert.match(text(menu()), /Pull requests#21 Search by keyword4 commitsfeat\/search by|Pull requests#21 Search by keyword4 commitsfeat\/search/, 'the PR, with what it adds');
    assert.match(text(menu()), /Branchesmainchecked out: includes changes not committed yet.*feat\/export3 commitsExport to CSV/, 'the checkout stays with the branches');
    assert.match(text(menu()), /Remote branchesorigin\/feat\/export2 commits/, 'a copy at another commit is its own row');
    const merged = menu().querySelector('.bn-branch-merged');
    assert.match(text(merged), /^Already in origin\/main · 8feat\/oldOld work.*same as origin\/feat\/old/);
    assert.ok(!merged.open, 'folded until asked');
    // Find: by name, PR title or last commit; the folded group opens to show matches.
    const find = menu().querySelector('.bn-branch-find');
    assert.ok(find, 'many branches: a find field');
    find.value = 'csv'; shell.dispatch('input', { target: find });
    assert.deepEqual(rows().map(node => node.dataset.ref), ['feat/export']);
    find.value = 'old work'; shell.dispatch('input', { target: find });
    assert.deepEqual(rows().map(node => node.dataset.ref), ['feat/old']);
    assert.equal(menu().querySelector('.bn-branch-merged').open, true, 'opened to show the match');
    find.value = 'nothing like it'; shell.dispatch('input', { target: find });
    assert.match(text(menu()), /No branch or pull request matches “nothing like it”\./);
    find.value = 'keyword'; shell.dispatch('input', { target: find });
    shell.dispatch('keydown', { key: 'Enter', target: find });
    const asked = ctx.posts.filter(post => post.type === 'map/branch').at(-1);
    assert.deepEqual([asked.ref, asked.base], ['feat/search', 'origin/main'], 'Enter picks the first match');
    // Another base: the counts are asked for again, against it.
    click(byBins('branchMenu'));
    const select = menu().querySelector('select');
    select.value = 'feat/export'; shell.dispatch('change', { target: select });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'map/branches').at(-1).against, 'feat/export');
  } finally { ctx.done(); }
});

// A branch with two commits, compared while checked out.
const TWO_COMMITS = {
  type: 'map/branch', ref: 'feature/x', base: 'main', working: true,
  commits: [{ sha: 'b'.repeat(40), short: 'bcd2345', subject: 'Add the second step', author: 'Dev One', date: new Date().toISOString() },
    { sha: 'a'.repeat(40), short: 'abc1234', subject: 'Speed up the first step', author: 'Dev One', date: new Date().toISOString(), body: 'Caches the reads.' }],
  files: [{ path: 'train.py', status: 'M', onMap: true, commits: ['bcd2345', 'abc1234'], added: [[1, 8], [21, 28], [40, 44]], defs: [
    { name: 'fn0_0', start: 1, end: 8, state: 'changed', commits: ['abc1234'] }, { name: 'fn0_2', start: 21, end: 28, state: 'new', commits: ['bcd2345'] }, { name: 'helper', start: 40, end: 44, state: 'new', commits: ['working'] }] },
  { path: 'model.py', status: 'M', onMap: true, commits: ['abc1234'], added: [[12, 12]], defs: [{ name: 'fn0_1', start: 11, end: 18, state: 'changed', commits: ['abc1234'] }] },
  { path: 'extra/new.py', status: 'A', onMap: false, commits: ['working'], added: [[1, 5]], defs: [] },
  // Never on the map: counted apart, not listed as missing.
  { path: 'README.md', status: 'M', onMap: false, commits: ['working'], added: [[1, 2]], defs: [] },
  { path: 'tests/test_train.py', status: 'M', onMap: false, commits: ['working'], added: [[1, 2]], defs: [] },
  { path: 'docs/guide.md', status: 'A', onMap: false, commits: ['working'], added: [[1, 2]], defs: [] }],
};

test('Branch: a branch already in its base says there is nothing to compare; the bar names the jobs a branch touches', async () => {
  const ctx = await deepMap();
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'main', base: 'main', refs: [{ name: 'feat/old', kind: 'local', ahead: 0 }, { name: 'feature/x', kind: 'local', ahead: 2 }, { name: 'main', kind: 'local' }] });
    click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feat/old'));
    ctx.view.receive({ type: 'map/branch', req: ctx.posts.filter(post => post.type === 'map/branch').at(-1).req, ref: 'feat/old', base: 'main', working: false, behind: 40, commits: [], files: [] });
    const bar = () => ctx.root.querySelector('.bn-branch-bar');
    assert.match(text(bar()), /feat\/old\s*into\s*main\s*Nothing to compare: main already has everything on feat\/old\./);
    assert.match(text(ctx.root.querySelector('.bn-branch-panel')), /^feat\/old\s*into\s*main\s*Nothing to compare/, 'no lists: only the summary');
    click(byBins('branchMenu'));
    click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feature/x'));
    ctx.view.receive({ ...TWO_COMMITS, ref: 'feature/x', behind: 12, req: ctx.posts.filter(post => post.type === 'map/branch').at(-1).req });
    await sleep(10);
    assert.match(text(bar()), /2 commits · 2 edited · 2 new · incl\. uncommitted · in Job 0/);
    assert.match(bar().querySelector('.bn-branch-summary').getAttribute('title'), /main is 12 commits ahead of it/);
    assert.match(text(ctx.root.querySelector('.bn-branch-panel')), /started just now · main is 12 commits ahead of it/);
    const mapwrap = ctx.root.querySelector('.bn-mapwrap');
    assert.ok(mapwrap.className.includes('bn-br-docked'), 'docked: the canvas ends where the panel starts (in place of the map\'s panel)');
    click(byBins('branchClear'));
    assert.ok(!mapwrap.className.includes('bn-br-docked'));
  } finally { ctx.done(); }
});

test('Branch: the side panel lists what changed on the map by job and stage (a click goes there), the commits (a click shows only what one touched), and what is not on the map', async () => {
  const ctx = await deepMap();
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feature/x', base: 'main', refs: [{ name: 'feature/x', kind: 'local' }, { name: 'main', kind: 'local' }] });
    click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feature/x'));
    ctx.view.receive({ ...TWO_COMMITS, req: ctx.posts.filter(post => post.type === 'map/branch').at(-1).req });
    await sleep(10);
    const panel = () => ctx.root.querySelector('.bn-branch-panel');
    assert.equal(panel().hidden, false, 'open while comparing');
    assert.match(text(panel()), /On the map.*Job 0.*3 steps.*Stage 0.*Step 0 of stage 0.*edited.*Step 1 of stage 0.*edited.*Step 2 of stage 0.*new/);
    assert.match(text(panel()), /Commits · newest first.*bcd2345 Add the second step.*abc1234 Speed up the first step/);
    assert.match(text(panel()), /Not on the map yet · 2.*extra\/new\.py.*new.*helper\(\) · train\.py.*new/);
    assert.doesNotMatch(text(panel()).split('Also changed')[0], /README\.md|test_train\.py/, 'docs and tests are not listed as missing from the map');
    assert.match(text(panel()), /Also changed, not part of the map: 2 docs, 1 test\.README\.md.*tests\/test_train\.py.*docs\/guide\.md/, 'they are listed apart, each opens');
    assert.match(text(panel()), /What feature\/x changes2 commits by Dev One · started just now/, 'who made it and since when');
    // A commit: only what it touched, on the map and in the panel.
    click(panel().querySelectorAll('button').find(node => node.dataset.short === 'bcd2345'));
    assert.match(text(ctx.root.querySelector('.bn-branch-bar')), /Only bcd2345\s*show all/);
    assert.match(text(panel()), /Step 2 of stage 0/); assert.doesNotMatch(text(panel()), /Step 0 of stage 0/);
    assert.doesNotMatch(text(panel()), /Not on the map yet/, 'what is not on the map came from other work');
    await ctx.probe().enter('stage:j0s0', { animate: false });
    assert.match(text(ctx.binOf('step:train.py#fn0_2')), /New in branch/); assert.doesNotMatch(text(ctx.binOf('step:train.py#fn0_0')), /in branch/, 'another commit\'s step is not marked');
    click(ctx.root.querySelector('.bn-branch-bar').querySelectorAll('button').find(node => node.dataset.bins === 'branchCommit'));
    assert.match(text(ctx.binOf('step:train.py#fn0_0')), /Edited in branch/, 'show all again');
    // A row goes to its step.
    await ctx.probe().goUp(0);
    click(panel().querySelectorAll('button').find(node => /Step 1 of stage 0/.test(text(node))));
    await sleep(120);
    assert.match(ctx.crumbs(), /Stage 0›fn0_1/);
    click(byBins('branchClear'));
    assert.equal(panel().hidden, true);
  } finally { ctx.done(); }
});

test('Branch: a pseudocode page marks the changed blocks and lines and names their commits; hovering it shows no commit card over the text', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    const shell = ctx.shell(), click = node => shell.dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feature/x', base: 'main', refs: [{ name: 'feature/x', kind: 'local' }, { name: 'main', kind: 'local' }] });
    click(ctx.root.querySelector('.bn-branch-menu').querySelectorAll('button').find(node => node.dataset.ref === 'feature/x'));
    ctx.view.receive({ ...TWO_COMMITS, req: ctx.posts.filter(post => post.type === 'map/branch').at(-1).req });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', req: asked.req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function', details: [],
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Count things.\nSTEPS:\n- Add one\n- Return it', lineMap: [[3, 12, 12], [4, 17, 18]] }] });
    await sleep(5);
    const sheet = ctx.root.querySelector('.bn-sheet');
    const block = sheet.querySelector('.bn-section');
    assert.ok(block.className.includes('br-sec'), 'the block is marked');
    assert.match(text(block.querySelector('.bn-br-note')), /Edited in feature\/x: the marked lines changed.*abc1234\s*Speed up the first step/);
    const lines = sheet.querySelectorAll('.bn-pline');
    assert.deepEqual(lines.map(line => line.className.includes('br-line')), [false, false, true, false], 'only the line whose source changed');
    assert.match(lines[2].getAttribute('title'), /changed in feature\/x/);
    // Reading: the commit card stays away from the text.
    shell.dispatch('pointerover', { target: lines[2] });
    assert.equal(ctx.root.querySelector('.bn-branch-card').hidden, true);
  } finally { ctx.done(); }
});

test('Branch: following your checkout compares the branch you have checked out, moves along when you check out another, and comes back after a reload', async () => {
  const webState = { value: undefined, get() { return this.value; }, set(next) { this.value = next; } };
  let ctx = await deepMap({ webState });
  try {
    const click = node => ctx.shell().dispatch('click', { target: node }), byBins = name => ctx.root.querySelectorAll('button').find(node => node.dataset?.bins === name);
    click(byBins('branchMenu'));
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feature/x', base: 'main', refs: [{ name: 'feature/x', kind: 'local' }, { name: 'feature/y', kind: 'local' }, { name: 'main', kind: 'local' }] });
    click(byBins('branchFollow'));
    const last = () => ctx.posts.filter(post => post.type === 'map/branch').at(-1);
    assert.equal(last().ref, 'feature/x');
    assert.deepEqual(webState.value.bins.branch, { ref: 'feature/x', base: 'main', follow: true, chosen: false });
    ctx.view.receive({ type: 'map/branch', req: last().req, ref: 'feature/x', base: 'main', working: true, commits: [], files: [] });
    assert.match(text(ctx.root.querySelector('.bn-branch-bar')), /feature\/x\s*into\s*main.*following checkout/);
    // git checkout feature/y
    ctx.view.receive({ type: 'map/head', req: 0, branch: 'feature/y' });
    assert.equal(last().ref, 'feature/y', 'compares the new checkout');
    assert.match(text(ctx.root.querySelector('.bn-branch-bar')), /feature\/y/);
    // A detached checkout: nothing to follow, said plainly.
    ctx.view.receive({ type: 'map/head', req: 0, branch: null });
    assert.match(text(ctx.root.querySelector('.bn-branch-bar')), /Not on a branch/);
    ctx.done();
    // The map opens again: it asks which branch is checked out, and follows it.
    ctx = await deepMap({ webState });
    assert.ok(ctx.posts.some(post => post.type === 'map/branches'), 'asks which branch is checked out');
    ctx.view.receive({ type: 'map/branches', req: 0, current: 'feature/z', base: 'main', refs: [{ name: 'feature/z', kind: 'local' }, { name: 'main', kind: 'local' }] });
    assert.equal(ctx.posts.filter(post => post.type === 'map/branch').at(-1).ref, 'feature/z');
  } finally { ctx.done(); }
});

test('B4: a step\'s file chip and a double-click open its file and peek at the source', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s1', { animate: false });
    const chip = ctx.binOf('step:model.py#fn1_1').querySelector('.bn-chipbtn');
    ctx.shell().dispatch('click', { target: chip });
    await sleep(350);
    assert.deepEqual(ctx.posts.find(post => post.type === 'jump'), { type: 'jump', file: 'model.py', line: 11, endLine: 18, preserveFocus: true });
    assert.match(ctx.crumbs(), /fn1_1›model\.py$/);
    await ctx.probe().goUp(2);
    await sleep(350);
    ctx.shell().dispatch('dblclick', { target: ctx.binOf('step:model.py#fn1_3') });
    await sleep(350);
    assert.match(ctx.crumbs(), /fn1_3›model\.py$/);
  } finally { ctx.done(); }
});

test('U1: one screen, no tabs or modes: the toolbar is back, the branch, where you are, search, Rules for agents and the gear; nothing waits for review', async () => {
  const ctx = await binsMap(3);
  try {
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: ctx.parts, links: [], codeLinks: [], shared: [] });
    await sleep(5);
    const shell = ctx.root.querySelector('.st-bins');
    const toolbar = shell.querySelector('.bn-top');
    const shownButtons = toolbar.querySelectorAll('button').filter(node => !node.hidden && !node.closest?.('.bn-results'));
    assert.deepEqual(shownButtons.map(node => node.dataset.bins || node.className), ['back', 'rules', 'agentsToggle'], 'back, Rules for agents, the gear (search is a box)');
    assert.equal(text(toolbar.querySelectorAll('button').find(node => node.dataset.bins === 'rules')), 'Rules for agents');
    for (const gone of ['changed', 'history', 'list', 'health', 'map', 'branchMenu']) assert.ok(!toolbar.querySelectorAll('button').some(node => node.dataset.bins === gone && !node.hidden), gone + ' is not a toolbar button');
    assert.equal(shell.querySelector('.bn-modes'), null, 'no view tabs');
    assert.equal(shell.querySelector('.bn-av-bar'), null, 'no agent strip');
    assert.doesNotMatch(text(ctx.root), /pending|Approve all|Reject all/, 'nothing waits for review');
    assert.ok(shell.querySelector('.bn-tl-river'), 'the river is there from the start');
    const { BINS_STYLE } = require('../src/views/bins-view');
    const hc = /body\.vscode-high-contrast \.st-bins \.bn-bin\.bn-dim \{ opacity: ([\d.]+);[^}]*repeating-linear-gradient/.exec(BINS_STYLE);
    assert.ok(hc && Number(hc[1]) >= 0.5, 'high contrast dims with a hatch at 50% or more');
    assert.match(BINS_STYLE, /prefers-reduced-motion: reduce\) \{ \.st-bins \* \{ transition: none !important; animation: none !important; \}/, 'no flash or glow animation under reduced motion');
  } finally { ctx.done(); }
});

test('B5: following the editor marks "here" by patching bins, never moving the camera to another job or stage', async () => {
  const ctx = await binsMap(3);
  try {
    const probe = ctx.view.binsProbe(), view = { ...probe.view }, draws = probe.draws;
    ctx.view.receive({ type: 'map/here', req: 0, part: 'j2', stage: 'j2s1', step: 0, file: 'x.py', line: 3 });
    const here = ctx.bins().find(node => node.dataset.bin === 'job:j2');
    assert.ok(here.className.includes('here'));
    assert.match(here.attributes['aria-label'], /you are here/);
    assert.deepEqual(ctx.view.binsProbe().view, view, 'the camera did not move');
    assert.equal(ctx.view.binsProbe().draws, draws, 'a patch, not a redraw');
    assert.deepEqual(ctx.view.binsProbe().path, [], 'still on the system');
    // With yamori.map.followEditor off there is no mark.
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, followEditor: false });
    ctx.view.receive({ type: 'map/here', req: 0, part: 'j1', stage: 'j1s0' });
    assert.ok(!ctx.bins().some(node => node.className.includes('here')));
  } finally { ctx.done(); }
});

// --- B6: decisions in the touched bin ---
// Job j0 with three stages, opened at stage j0s0.
async function stageMap() {
  const ctx = await deepMap({ stages: 3, per: 3 });
  const cards = Array.from({ length: 3 }, (_, s) => ({ id: 'j0s' + s, position: s, name: 'Stage ' + s, gist: 'g', steps: 3, files: ['train.py'], fileCount: 1 }));
  ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: ctx.parts, links: [], codeLinks: [], shared: [] });
  ctx.view.receive({ type: 'map/system', req: 0, part: 'j0', rev: 1, parts: ctx.parts, stages: cards });
  await ctx.probe().enter('stage:j0s0', { animate: false });
  return ctx;
}

test('files a stage\'s steps read and write sit outside its box, drag and keep their place, and a click opens a readable card', async () => {
  const ctx = await stageMap();
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/assets' && post.part === 'j0'));
    ctx.view.receive({ type: 'map/assets', req: 0, part: 'j0', rev: 1, assets: [
      { id: 'd0', pattern: 'assets/billing/{month}/invoices.json', label: 'invoices JSON in a month folder in the billing folder', reads: ['train.py#fn0_0'], writes: [], at: [{ file: 'train.py', line: 3 }], examples: ['assets/billing/2026-11/invoices.json'], matches: 4 },
      { id: 'd1', pattern: 'out/terms.md', label: 'terms Markdown', reads: ['model.py#fn0_1'], writes: ['train.py#fn0_0'], at: [{ file: 'train.py', line: 7 }] },
      { id: 'd2', pattern: 'elsewhere.csv', label: 'not here', reads: ['other.py#x'], writes: [], at: [] }] });
    await until(() => ctx.root.querySelectorAll('.bn-data').length === 2);
    const box = name => ctx.root.querySelectorAll('.bn-data').find(node => text(node).includes(name));
    const read = box('invoices JSON'), written = box('terms Markdown');
    assert.ok(read.className.includes(' in') && written.className.includes(' out'), 'read on one side, written on the other');
    assert.match(text(written), /Written · read/);
    assert.ok(!box('not here'), 'a file no step here touches is left out');
    // Outside the stage's box: the steps keep all of it.
    const { R, files } = ctx.probe().frame;
    for (const file of files) assert.ok(file.rect.x + file.rect.w <= R.x || file.rect.x >= R.x + R.w || file.rect.y + file.rect.h <= R.y || file.rect.y >= R.y + R.h, 'outside the box: ' + JSON.stringify([file.rect, R]));
    assert.equal(ctx.root.querySelectorAll('.bn-data-link').length, 3, 'one dashed link per step and file');
    // A click opens the card: the whole name and path, real files, who uses it, the code.
    ctx.shell().dispatch('click', { target: read });
    const card = () => ctx.root.querySelector('.bn-file-card');
    assert.equal(card().hidden, false);
    assert.match(text(card()), /invoices JSON in a month folder in the billing folder/);
    assert.match(text(card()), /assets\/billing\/\{month\}\/invoices\.json/);
    assert.match(text(card()), /assets\/billing\/2026-11\/invoices\.json/);
    assert.match(text(card()), /Read by.*Step 0 of stage 0/);
    assert.ok(ctx.binOf('step:train.py#fn0_0').className.includes('uses'), 'the steps using it are marked');
    ctx.shell().dispatch('click', { target: card().querySelectorAll('.bn-chipbtn')[0] });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'jump').at(-1)?.file, 'train.py', 'the card shows the code');
    ctx.shell().dispatch('keydown', { key: 'Escape', target: read });
    assert.equal(card().hidden, true, 'Esc closes it');
    assert.ok(!ctx.binOf('step:train.py#fn0_0').className.includes('uses'));
    // Drag: it moves alone, and its place is kept relative to the box.
    const id = read.dataset.id, before = { ...ctx.probe().frame.files.find(file => file.drag === id).rect };
    ctx.canvas().dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: read });
    ctx.canvas().dispatch('pointermove', { clientX: 160, clientY: 130, pointerId: 1, target: read });
    ctx.canvas().dispatch('pointerup', { clientX: 160, clientY: 130, pointerId: 1, type: 'pointerup', target: read });
    const after = ctx.probe().frame.files.find(file => file.drag === id).rect;
    assert.ok(Math.abs(after.x - before.x - 60) < 1 && Math.abs(after.y - before.y - 30) < 1, 'moved with the pointer');
    assert.equal(ctx.posts.filter(post => post.type === 'layout' && post.key === 'bins').at(-1).id, id, 'the place is saved');
    ctx.shell().dispatch('click', { target: read });
    assert.equal(card().hidden, true, 'the click that ends a drag does not open the card');
  } finally { ctx.done(); }
});

test('calls between parts found in code draw under the system bins; pointing at a part lights its lines and a card beside it says what each line is, naming the other part', async () => {
  const ctx = await binsMap(3);
  try {
    const wired = [
      { from: 'j0', to: 'j1', kinds: ['tool', 'command'], names: ['summarize'], count: 2, exact: true, label: 'calls tool summarize', say: 'asks it to sum up the week\'s sales' },
      { from: 'j1', to: 'j2', kinds: ['route'], names: ['/api/x'], count: 1, exact: false, label: 'requests /api/x' },
    ];
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: ctx.parts, links: [], codeLinks: [], shared: [], wired });
    await until(() => ctx.root.querySelectorAll('.bn-wire').length === 2);
    const line = (from, to) => ctx.root.querySelectorAll('.bn-wire').find(node => node.dataset.from === from && node.dataset.to === to);
    assert.ok(line('j0', 'j1').getAttribute('class').includes('k-tool'), 'a tool call is marked as one');
    assert.ok(line('j1', 'j2').getAttribute('class').includes('maybe'), 'a match several parts could take is faded');
    assert.equal(ctx.root.querySelectorAll('.bn-wire-tag').length, 0, 'no labels until a part is in focus');
    const shell = ctx.root.querySelector('.st-bins'), bin = ctx.bins().find(node => node.dataset.bin === 'job:j0');
    shell.dispatch('pointerover', { target: bin });
    assert.ok(line('j0', 'j1').getAttribute('class').includes(' on'), 'its line lights');
    assert.ok(line('j0', 'j1').parentNode.getAttribute('class').includes('bn-wire-top'), 'drawn over the bins, whole');
    assert.ok(line('j1', 'j2').getAttribute('class').includes('dim'), 'the others step back');
    const card = () => ctx.root.querySelector('.bn-wire-card');
    assert.equal(ctx.root.querySelectorAll('.bn-wire-tag').length, 0, 'no labels floating on the lines');
    assert.equal(card().hidden, false);
    assert.equal(text(card().querySelector('.bn-wire-head')), 'Job 0');
    const rows = () => card().querySelectorAll('.bn-wire-row');
    assert.deepEqual(rows().map(text), ['→asks Job 1 to sum up the week\'s sales'], 'what it does, with the other part named, not the tool\'s name');
    assert.match(rows()[0].attributes.title, /calls tool summarize/, 'the call behind it, on hover');
    // Pointing at a row keeps the card and lights only that line.
    shell.dispatch('pointerover', { target: rows()[0] });
    assert.equal(card().hidden, false);
    shell.dispatch('focusin', { target: ctx.bins().find(node => node.dataset.bin === 'job:j2') });
    assert.deepEqual(rows().map(text), ['←maybe Job 1 requests /api/x · Job 2'], 'focus does the same; what others do with it; an uncertain one says so; no words: the call');
    shell.dispatch('pointerleave', { target: shell });
    assert.equal(card().hidden, true);
  } finally { ctx.done(); }
});

test('a file the code names opens in the docked reader: Markdown as Markdown, the editor on request, Escape closes it', async () => {
  const ctx = await stageMap();
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/assets' && post.part === 'j0'));
    ctx.view.receive({ type: 'map/assets', req: 0, part: 'j0', rev: 1, assets: [
      { id: 'wire:g', pattern: 'assets/style/guide.md', label: 'guide.md', where: 'assets/style/guide.md', reads: ['train.py#fn0_0'], writes: [], at: [{ file: 'train.py', line: 9 }], examples: ['assets/style/guide.md'], matches: 1, path: 'assets/style/guide.md', kind: 'text', others: ['j1'] }] });
    await until(() => ctx.root.querySelectorAll('.bn-data').length === 1);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-data') });
    const card = ctx.root.querySelector('.bn-file-card');
    assert.match(text(card), /Also used by.*j1/, 'the other parts that name it');
    const read = card.querySelectorAll('button').find(node => node.dataset.bins === 'assetOpen');
    assert.equal(read?.dataset.file, 'assets/style/guide.md');
    ctx.shell().dispatch('click', { target: read });
    const asked = ctx.posts.filter(post => post.type === 'map/asset').at(-1);
    assert.deepEqual([asked.file, asked.open], ['assets/style/guide.md', undefined]);
    const panel = ctx.root.querySelector('#bn-asset-panel');
    assert.equal(panel.hidden, false);
    assert.match(text(panel), /Reading…/);
    assert.ok(ctx.root.querySelector('.bn-mapwrap').className.includes('bn-br-docked'), 'docked: the map makes room');
    ctx.view.receive({ type: 'map/asset', req: asked.req, status: 'found', file: 'assets/style/guide.md', size: 60, text: '# Guide\n\nDraw **one** idea.\n\n<script>x()</script>' });
    assert.ok(panel.querySelector('.bn-md'), 'read as Markdown');
    assert.match(text(panel), /Guide/);
    assert.match(text(panel), /<script>x\(\)<\/script>/, 'HTML shows as text');
    ctx.shell().dispatch('click', { target: panel.querySelectorAll('button').find(node => node.dataset.bins === 'assetEditor') });
    assert.equal(ctx.posts.filter(post => post.type === 'map/asset').at(-1).open, true, 'Open in editor asks the host');
    ctx.shell().dispatch('keydown', { key: 'Escape', target: panel });
    assert.equal(panel.hidden, true, 'Esc closes it');
    assert.ok(!ctx.root.querySelector('.bn-mapwrap').className.includes('bn-br-docked'), 'and the map takes the room back');
  } finally { ctx.done(); }
});

test('a YAML file opens as a readable page: its comment as an introduction, its entries as cards; As written shows the file itself', async () => {
  const ctx = await stageMap();
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/assets' && post.part === 'j0'));
    ctx.view.receive({ type: 'map/assets', req: 0, part: 'j0', rev: 1, assets: [
      { id: 'wire:q', pattern: 'checks/questions.yaml', label: 'questions.yaml', where: 'checks/questions.yaml', reads: ['train.py#fn0_0'], writes: [], at: [{ file: 'train.py', line: 9 }], examples: ['checks/questions.yaml'], matches: 1, path: 'checks/questions.yaml' }] });
    await until(() => ctx.root.querySelectorAll('.bn-data').length === 1);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-data') });
    const read = ctx.root.querySelector('.bn-file-card').querySelectorAll('button').find(node => node.dataset.bins === 'assetOpen');
    ctx.shell().dispatch('click', { target: read });
    const asked = ctx.posts.filter(post => post.type === 'map/asset').at(-1);
    const panel = ctx.root.querySelector('#bn-asset-panel');
    ctx.view.receive({ type: 'map/asset', req: asked.req, status: 'found', file: 'checks/questions.yaml', size: 200,
      text: '# The questions a reviewer asks.\nquestions:\n  - id: clear\n    asked_of: [chapter]\n    question: "Does the first paragraph say what the chapter is about, before any detail?"\n' });
    assert.ok(panel.querySelector('.bn-yaml'), 'read as a page');
    assert.match(text(panel.querySelector('.bn-yaml-intro')), /The questions a reviewer asks\./);
    assert.match(text(panel.querySelector('.bn-yaml-card')), /clearDoes the first paragraph say.*asked of chapter/);
    const raw = () => panel.querySelectorAll('button').find(node => node.dataset.bins === 'assetRaw');
    assert.equal(text(raw()), 'As written');
    ctx.shell().dispatch('click', { target: raw() });
    assert.ok(panel.querySelector('.bn-yaml-raw'), 'the file as it is written');
    assert.deepEqual(panel.querySelectorAll('.y-key').map(text), ['questions', 'id', 'asked_of', 'question']);
    assert.equal(text(raw()), 'Readable');
    ctx.shell().dispatch('click', { target: raw() });
    assert.ok(panel.querySelector('.bn-yaml-card'), 'and back');
  } finally { ctx.done(); }
});

test('after a change the AI list and logic marks the page holds are asked for with their tag, and an unchanged one comes back as the tag alone', async () => {
  const ctx = await binsMap(4);
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/models') && ctx.posts.some(post => post.type === 'map/logic'));
    const last = type => ctx.posts.filter(post => post.type === type).at(-1);
    ctx.view.receive({ type: 'map/models', req: last('map/models').req, rev: 1, tag: 'models-1', saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s1', stageName: 'Stage 1', file: 'a.py', line: 3, symbol: 'plan', output: 'text', models: [], prompts: [], pieces: 1, saved: [] }] });
    const counts = { ai: 1, ml: 0, rules: 0, models: ['gpt-5.2'], aiIds: ['a1'] };
    ctx.view.receive({ type: 'map/logic', req: last('map/logic').req, rev: 1, tag: 'logic-1', parts: { j0: counts }, stages: { 'j0/j0s1': counts }, steps: {}, total: { ai: 1, ml: 0, rules: 0 } });
    const mark = () => text(ctx.bins().find(node => node.dataset.bin === 'job:j0').querySelectorAll('button').find(item => item.dataset.bins === 'aiFor'));
    await until(() => mark() === 'AI 1');
    const [models, logics] = [ctx.posts.filter(post => post.type === 'map/models').length, ctx.posts.filter(post => post.type === 'map/logic').length];
    // The code changed: both are asked for again, saying which copy the page holds.
    ctx.view.receive({ type: 'map/wiring', req: 0, hash: 'after-an-edit' });
    await until(() => ctx.posts.filter(post => post.type === 'map/models').length > models && ctx.posts.filter(post => post.type === 'map/logic').length > logics);
    assert.equal(last('map/models').have, 'models-1');
    assert.equal(last('map/logic').have, 'logic-1');
    // Nothing in them changed: the tag alone comes back and the page keeps what it shows.
    ctx.view.receive({ type: 'map/models', req: last('map/models').req, rev: 1, tag: 'models-1', same: true });
    ctx.view.receive({ type: 'map/logic', req: last('map/logic').req, rev: 1, tag: 'logic-1', same: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(mark(), 'AI 1', 'the AI list is kept');
  } finally { ctx.done(); }
});

test('AI & models: a search that matches lists them beside the map and lights up where they are; marks on the parts; cards say what each is told', async () => {
  const ctx = await binsMap(4);
  const shell = () => ctx.root.querySelector('.st-bins');
  const click = target => shell().dispatch('click', { target });
  const button = (action, where = shell()) => where.querySelectorAll('button').find(node => node.dataset.bins === action);
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/models'));
    const asked = ctx.posts.filter(post => post.type === 'map/models').at(-1);
    const model = (value, key) => ({ value, key, file: 'config.json', line: 2 });
    ctx.view.receive({ type: 'map/models', req: asked.req, rev: 1, saved: [],
      ai: [
        { id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s1', stageName: 'Stage 1', file: 'a.py', line: 3, symbol: 'plan', does: 'Plans each picture', output: 'text', json: true, models: [model('openai/gpt-5.2', 'planner.model')], prompts: ['prompts/plan.md'], pieces: 2, saved: [] },
        { id: 'a2', part: 'j0', partName: 'Job 0', stage: 'j0s2', stageName: 'Stage 2', file: 'a.py', line: 30, symbol: 'paint', does: 'Draws one picture', output: 'image', models: [model('openai/gpt-image-1', 'image.model')], prompts: [], pieces: 1, saved: [] },
        { id: 'a3', part: 'j1', partName: 'Job 1', file: 'b.py', line: 5, symbol: 'judge', output: 'text', models: [{ value: 'google/gemini-4-pro', key: '', file: 'b.py', line: 7 }], prompts: [], pieces: 1, saved: [] }],
      ml: [{ id: 'm1', part: 'j2', partName: 'Job 2', name: 'Net', kind: 'class', framework: 'PyTorch', file: 'model.py', line: 10, base: 'nn.Module', parts: ['Block'],
        built: [{ file: 'train.py', line: 4 }], weights: [{ mode: 'write', file: 'ckpt.pt', at: { file: 'train.py', line: 20 } }], trained: [{ file: 'train.py', line: 12, data: ['train.bin'] }], used: [{ file: 'sample.py', line: 8 }] }] });
    assert.equal(ctx.root.querySelector('.bn-ai-pill'), null, 'no button of its own: the search and the marks reach it');
    // Each part says how many it holds; a part with none says nothing.
    const marks = () => ctx.bins().map(node => [node.dataset.bin, text(node.querySelectorAll('button').find(item => item.dataset.bins === 'aiFor'))]);
    await until(() => marks().some(([, mark]) => mark));
    assert.deepEqual(marks(), [['job:j0', 'AI 2'], ['job:j1', 'AI 1'], ['job:j2', 'ML 1'], ['job:j3', '']]);
    // Typing a search that matches keeps the side list shut. The popover holds the hits, and the
    // bins that hold them light up, counting the matches; the rest step back.
    const panel = ctx.root.querySelector('#bn-ai-panel');
    const rows = () => panel.querySelectorAll('.bn-ai-row');
    const search = ctx.root.querySelector('#st-map-search');
    const type = value => { search.value = value; search.dispatch('input'); };
    type('gpt-image');
    await until(() => ctx.bins().some(node => node.className.includes('bn-ai-has')));
    assert.equal(panel.hidden, true, 'the AI list stays shut while the search is typed');
    assert.match(text(ctx.root.querySelector('#bn-map-results')), /AI call\s*Draws one picture/);
    assert.deepEqual(ctx.bins().map(node => [node.dataset.bin, node.className.includes('bn-ai-has'), node.className.includes('bn-ai-off')]),
      [['job:j0', true, false], ['job:j1', false, true], ['job:j2', false, true], ['job:j3', false, true]]);
    assert.equal(marks()[0][1], 'AI 1', 'the mark counts what the search matches');
    // Words that mean all of them list everything in the popover, still without the side list.
    type('ai');
    await until(() => text(ctx.root.querySelector('#bn-map-results')).includes('Every AI call and model'));
    assert.equal(panel.hidden, true, '“ai” stays in the popover until a result is picked');
    // Clearing the search turns the lights off; the list was never opened.
    type('');
    await until(() => !ctx.bins().some(node => node.className.includes('bn-ai-off')));
    assert.equal(panel.hidden, true);
    // A part's mark lists that part's only; Show all brings the rest back.
    click(button('aiFor', ctx.bins().find(node => node.dataset.bin === 'job:j1')));
    await until(() => panel.hidden === false);
    assert.deepEqual(rows().map(row => row.id), ['bn-ai-a3']);
    assert.match(text(panel.querySelector('.bn-ai-scope')), /In Job 1/);
    click(button('aiScopeClear', panel));
    assert.equal(rows().length, 4);
    assert.match(text(panel), /3 AI calls and 1 model in 3 parts/);
    assert.match(text(rows()[0]), /AI · JSON.*Plans each picture.*Stage 1 · plan.*openai\/gpt-5\.2 \(planner\.model\).*Told by plan\.md/);
    assert.match(text(rows()[1]), /AI · picture.*Draws one picture/);
    assert.match(text(rows()[2]), /judge.*Not on the map · judge.*google\/gemini-4-pro \(in the code\)/, 'a model written at the call has no setting');
    assert.match(text(rows()[3]), /PyTorch.*Net.*Model class \(nn\.Module\).*Made of Block.*Saved to ckpt\.pt.*Trained in train\.py:12 on train\.bin.*Asked in sample\.py:8/);
    // A row opens its card (what it is told) and takes the map to its stage.
    click(button('aiGo', rows()[1]));
    await until(() => ctx.probe()?.path?.join(',') === 'job:j0,stage:j0s2');
    const cardAsk = ctx.posts.filter(post => post.type === 'map/aiCall').at(-1);
    assert.equal(cardAsk.id, 'a2');
    assert.match(text(panel), /Reading the code…/);
    ctx.view.receive({ type: 'map/aiCall', req: cardAsk.req, id: 'a2', rev: 1, card: {
      id: 'a2', part: 'j0', partName: 'Job 0', stage: 'j0s2', stageName: 'Stage 2', file: 'a.py', line: 30, symbol: 'paint', does: 'Draws one picture', output: 'image', models: [model('openai/gpt-image-1', 'image.model'), { value: 'openai/gpt-image-1-mini', key: '', file: 'a.py', line: 33 }], prompts: ['prompts/paint.ts'], pieces: 2, saved: [],
      callers: [{ name: 'makePicture', what: 'Draws the picture for one slide.', file: 'a.py', line: 40, depth: 1 }, { name: 'run', file: 'a.py', line: 60, depth: 2 }],
      from: [{ partName: 'Job 1', label: 'calls tool make_picture', say: 'asks it to draw a picture', file: 'b.py', line: 3 }],
      pieceList: [
        { role: 'system', kind: 'code', file: 'prompts/paint.ts', line: 1, end: 9, symbol: 'RULES', slots: [], text: 'You draw one flat picture.\nUse only the numbers given.' },
        { role: 'template', kind: 'code', file: 'prompts/paint.ts', line: 11, end: 14, symbol: 'paintPrompt', slots: ['request'], via: 'makePicture', text: 'What the picture must show:\n⟨request⟩' }],
      inputs: ['style/tone.md'], savedPatterns: ['visual.json'],
      lastPrompts: [{ file: 'runs/first/visual.json', at: '2026-12-16T11:08:40.981Z', key: 'prompt', text: 'Eight experts, two used', copies: 3, linked: true, named: false }],
      pastSessions: [{ sessionId: 'c3', agent: 'claude', title: 'Make the pictures flatter', ts: Date.UTC(2026, 11, 3, 10, 0), files: ['prompts/paint.ts'] }],
      shared: { symbol: 'askModel', file: 'llm.py', line: 4, count: 3 } } });
    await until(() => text(panel).includes('What it is told'));
    // The agent sessions that changed its prompt files, newest first, each opening that session.
    assert.match(text(panel), /Changed in past sessions.*Claude Code: Make the pictures flatter · paint\.ts/s);
    click(panel.querySelectorAll('button').find(node => node.dataset.bins === 'sessionOpen'));
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').map(post => post.sessionId), ['c3']);
    // Its summary: asked of the AI CLI when the card opens, shown with marks to its lines.
    const summaryAsk = ctx.posts.filter(post => post.type === 'map/aiSummary').at(-1);
    assert.equal(summaryAsk.id, 'a2');
    assert.match(text(panel), /Writing a short summary with your AI CLI…/);
    ctx.view.receive({ type: 'map/aiSummary', req: summaryAsk.req, id: 'a2', status: 'written', points: [
      { text: 'It draws one flat picture.', lines: [{ piece: 0, from: 1, to: 1 }] },
      { text: 'It shows what the request asks.', lines: [{ piece: 1, from: 1, to: 2 }] }] });
    await until(() => text(panel).includes('In short'));
    assert.match(text(panel), /In short.*written by AI.*It draws one flat picture\.\s*1:1.*It shows what the request asks\.\s*2:1–2/s);
    click(panel.querySelectorAll('button').find(node => node.dataset.bins === 'aiCite' && node.dataset.piece === '1'));
    assert.ok(panel.querySelector('#bn-ai-piece-1'), 'a mark goes to its piece');
    assert.match(text(panel), /← All AI & models.*AI call.*AI · picture.*Draws one picture.*Job 0 › Stage 2 · paint/);
    assert.match(text(panel), /Models: openai\/gpt-image-1 \(set by image\.model\), openai\/gpt-image-1-mini \(written in the code\)/);
    // Every file it is told, at a glance under the model.
    assert.match(text(panel.querySelector('.bn-ai-files')), /^Told by paint\.ts · Pasted in tone\.md$/);
    // Sent through a function other AI calls share: which one (it opens its code), and how many.
    assert.match(text(panel), /Models: openai\/gpt-image-1.*Sent through askModel, which 3 AI calls share; each hands it its own prompt\./s);
    assert.ok(panel.querySelectorAll('button').some(node => text(node) === 'askModel'), 'the shared function opens its code');
    assert.match(text(panel), /Called by Draws the picture for one slide, which is called by run.*Reached from Job 1, which asks it to draw a picture/, 'by what they do; no words: the name');
    assert.doesNotMatch(text(panel).split('Who calls it')[1].split('What it is told')[0], /calls tool make_picture|makePicture/, 'the names only on hover');
    assert.match(text(panel), /System.*RULES.*You draw one flat picture\.\nUse only the numbers given\..*Template.*paintPrompt.*sent by makePicture.*What the picture must show:\nrequest/s);
    assert.deepEqual(panel.querySelectorAll('.bn-ai-slot').map(text), ['request'], 'a slot is a mark, not text');
    assert.match(text(panel), /Files pasted in.*tone\.md/);
    assert.match(text(panel), /Latest saved copy.*visual\.json.*its prompt field.*saved by this call’s code.*newest of 3.*Eight experts, two used/);
    // Escape goes back to the list first, then closes it.
    shell().dispatch('keydown', { key: 'Escape', target: panel });
    await until(() => !text(panel).includes('What it is told'));
    assert.equal(panel.hidden, false);
    assert.ok(rows()[1].className.includes('on'), 'the row you picked stays marked');
    // A model's card: what it is made of, and its lines of code.
    click(button('aiGo', rows()[3]));
    const mlAsk = ctx.posts.filter(post => post.type === 'map/mlModel').at(-1);
    assert.equal(mlAsk.id, 'm1');
    ctx.view.receive({ type: 'map/mlModel', req: mlAsk.req, id: 'm1', rev: 1, card: {
      id: 'm1', part: 'j2', partName: 'Job 2', name: 'Net', kind: 'class', framework: 'PyTorch', file: 'model.py', line: 10, base: 'nn.Module', parts: ['Block'], built: [], weights: [], trained: [], used: [],
      runs: 'forward', defaults: ['NetConfig'], layers: [{ name: 'blocks', type: 'Block', args: 'config', times: 6 }, { name: 'head', type: 'Linear', args: '128, 2', plain: 'Mixes numbers.' }],
      lines: { built: [{ file: 'train.py', line: 4, code: 'model = Net(cfg)' }], weights: [{ file: 'train.py', line: 20, code: 'torch.save(model.state_dict(), "ckpt.pt")', mode: 'write', file2: 'ckpt.pt' }], trained: [{ file: 'train.py', line: 12, code: 'loss.backward()', data: ['train.bin'] }], used: [{ file: 'sample.py', line: 8, code: 'y = model(x)', next: { file: 'sample.py', line: 9, code: 'if y.max() > 0.7:' } }] } } });
    await until(() => text(panel).includes('Made of'));
    assert.match(text(panel), /ML model · PyTorch.*Net.*A model class made from nn\.Module\..*Made of · run by forward.*blocks: Block\(config\) ×6.*head: Linear\(128, 2\)Mixes numbers\..*Sizes from the defaults of NetConfig/s);
    assert.match(text(panel), /Built.*model = Net\(cfg\).*Weights.*saved.*ckpt\.pt.*Trained.*on train\.bin.*loss\.backward\(\).*Asked.*y = model\(x\).*Its answer is used: if y\.max\(\) > 0\.7:/s);
    click(button('aiBack', panel));
    await until(() => !text(panel).includes('Made of'));
    // Search finds them by model and by the map's words; "ai" offers the whole list.
    search.value = 'gpt-5.2';
    search.dispatch('input');
    await until(() => text(ctx.root.querySelector('#bn-map-results')).includes('Plans each picture'));
    assert.match(text(ctx.root.querySelector('#bn-map-results')), /AI call\s*Plans each picture\s*Job 0 › Stage 1 · openai\/gpt-5\.2/);
    search.value = 'ai';
    search.dispatch('input');
    await until(() => text(ctx.root.querySelector('#bn-map-results')).includes('Every AI call and model'));
    assert.match(text(ctx.root.querySelector('#bn-map-result-0')), /AI & models\s*Every AI call and model\s*3 AI calls · 1 model/);
    // Escape closes the list; the bins come back.
    search.value = '';
    search.dispatch('input');
    shell().dispatch('keydown', { key: 'Escape', target: panel });
    await until(() => panel.hidden === true && !ctx.bins().some(node => node.className.includes('bn-ai-off')));
    assert.ok(!ctx.bins().some(node => node.className.includes('bn-ai-off')));
  } finally {
    ctx.cleanup?.();
  }
});

test('a search shows how it runs: a Process result first, then a docked panel with the stops, their AI calls and files, numbered on the map', async () => {
  const ctx = await binsMap(3);
  const shell = () => ctx.root.querySelector('.st-bins');
  try {
    const flow = { q: 'images', words: ['imag'], score: 160, ai: 2, alternatives: [{ part: 'j0', partName: 'Job 0', stage: 'j0s2', stageName: 'Stage 2', score: 90 }], hops: [
      { part: 'j0', partName: 'Job 0', stage: 'j0s1', stageName: 'Stage 1', role: 'start', matched: [], ai: [], reads: [], writes: [] },
      { part: 'j1', partName: 'Job 1', stage: 'j1s3', stageName: 'Stage 3', role: 'here', matched: ['Draws'], via: { kind: 'tool', label: 'calls tool make_set', names: ['make_set'], from: { file: 'a.py', line: 1 }, to: { file: 'b.ts', line: 2 } },
        ai: [{ step: 'Sends a prompt to the image model', file: 'b.ts', line: 21, symbol: 'drawOne', output: 'image', models: [{ value: 'openai/gpt-image-1', key: 'art.model', file: 'b/config.json', line: 3, source: 'config' }], prompts: [] },
          { step: 'Plans a prompt for each part', file: 'b.ts', line: 11, symbol: 'planSet', output: 'text', models: [{ value: 'openai/gpt-5.2', key: 'planner.model', file: 'b/config.json', line: 2, source: 'config' }], prompts: ['b/plan_prompt.ts'] }],
        reads: ['style/visuals.md', 'structure.md'], writes: [] },
      { part: 'j2', partName: 'Job 2', stage: 'j2s0', stageName: 'Stage 0', role: 'related', shares: ['style/visuals.md', 'style/rubric.yaml'], matched: [],
        ai: [{ step: 'Judges one image', file: 'c.py', line: 5, symbol: 'judge_image', output: 'text', models: [{ value: 'm-judge', key: 'judges.image.model', file: 'c/config.json', line: 4, source: 'config' }], likely: true, prompts: ['c/judge-image.md'] }],
        reads: [], writes: [] }] };
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'images';
    search.dispatch('input');
    await until(() => ctx.posts.some(post => post.type === 'map/flow' && post.q === 'images'));
    const asked = ctx.posts.filter(post => post.type === 'map/flow').at(-1);
    ctx.view.receive({ type: 'map/flow', req: asked.req, q: 'images', rev: 1, flow });
    const first = ctx.root.querySelector('#bn-map-result-0');
    assert.match(text(first), /^Process.*How “images” runs: Job 0 → Job 1 · Stage 3/, 'the Process result comes first');
    assert.match(text(first), /3 stops · 2 AI calls/);
    search.dispatch('keydown', { key: 'Enter' });
    await until(() => ctx.root.querySelector('#bn-flow-panel')?.hidden === false);
    const panel = ctx.root.querySelector('#bn-flow-panel');
    assert.ok(ctx.root.querySelector('.bn-mapwrap').className.includes('bn-br-docked'), 'docked like Compare');
    // AI on this path at a glance: each call with its model and where that is set, and the prompt.
    const glance = text(panel.querySelector('.bn-flow-glance'));
    assert.match(glance, /AI · picture.*Job 1: Sends a prompt to the image model.*openai\/gpt-image-1.*art\.model/);
    assert.match(glance, /openai\/gpt-5\.2.*planner\.model.*Prompt.*plan_prompt\.ts/);
    assert.match(glance, /m-judge.*judges\.image\.model.*likely/, 'matched by name: only likely');
    const stops = panel.querySelectorAll('.bn-flow-stop');
    assert.deepEqual(stops.map(stop => text(stop.querySelector('.bn-kicker'))), ['Starts here', 'Where it happens', 'Related: reads the same files']);
    assert.match(text(stops[1]), /Reached by: Job 0 calls tool make_set/);
    assert.match(text(stops[2]), /Reads the same: visuals\.md, rubric\.yaml/);
    // On the map: the stops numbered, the rest stepping back.
    await until(() => ctx.bins().some(node => node.className.includes('bn-on-path')));
    const marks = ctx.bins().map(node => [node.dataset.bin, node.className.includes('bn-on-path'), text(node.querySelector('.bn-path-n'))]);
    assert.deepEqual(marks, [['job:j0', true, '1'], ['job:j1', true, '2'], ['job:j2', true, '3']]);
    // A stop opens its stage; a prompt opens in the reader; "not this?" asks for another stage.
    shell().dispatch('click', { target: panel.querySelectorAll('button').find(node => node.dataset.bins === 'flowAlt') });
    assert.deepEqual([ctx.posts.at(-1).type, ctx.posts.at(-1).focusPart, ctx.posts.at(-1).focusStage], ['map/flow', 'j0', 'j0s2']);
    shell().dispatch('click', { target: panel.querySelectorAll('button').find(node => node.dataset.bins === 'assetOpen' && node.dataset.file === 'b/plan_prompt.ts') });
    assert.equal(ctx.posts.filter(post => post.type === 'map/asset').at(-1).file, 'b/plan_prompt.ts');
    shell().dispatch('keydown', { key: 'Escape', target: panel });
    shell().dispatch('keydown', { key: 'Escape', target: panel });
    assert.equal(panel.hidden, true, 'Esc closes the file, then the process');
    assert.ok(!ctx.bins().some(node => node.className.includes('bn-off-path') || node.className.includes('bn-on-path')), 'the map is as it was');
  } finally { ctx.done(); }
});

test('saved processes come first; a search path gets its account from the AI CLI, with marks that go to the stops', async () => {
  const ctx = await binsMap(3);
  const shell = () => ctx.root.querySelector('.st-bins');
  try {
    const hop = (part, stage, role, extra = {}) => ({ part, partName: 'Job ' + part.slice(1), stage, stageName: 'Stage ' + stage.slice(-1), role, matched: [], ai: [], reads: [], writes: [], ...extra });
    const path = { q: 'images', words: ['imag'], score: 90, ai: 0, alternatives: [], hops: [hop('j0', 'j0s1', 'start'), hop('j1', 'j1s2', 'here', { via: { kind: 'tool', label: 'calls tool draw', names: ['draw'], from: { part: 'j0', file: 'a', line: 1 }, to: { part: 'j1', file: 'b', line: 2 } } })] };
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'images';
    search.dispatch('input');
    await until(() => ctx.posts.some(post => post.type === 'map/flow' && post.q === 'images'));
    const asked = ctx.posts.filter(post => post.type === 'map/flow').at(-1);
    ctx.view.receive({ type: 'map/flow', req: asked.req, q: 'images', rev: 1, flow: path, processes: [{ id: 'make-pictures', name: 'Make the pictures', story: 'Draws them.', stops: 3, ai: 2 }] });
    assert.match(text(ctx.root.querySelector('#bn-map-result-0')), /^Process.*Make the pictures.*Named by AI · 3 stops · 2 AI calls/);
    assert.match(text(ctx.root.querySelector('#bn-map-result-1')), /^Process.*How “images” runs/);
    // A saved process: asked by its id, shown with its name and its own story; no account asked.
    search.dispatch('keydown', { key: 'Enter' });
    const byId = ctx.posts.filter(post => post.type === 'map/flow').at(-1);
    assert.deepEqual([byId.process, byId.q], ['make-pictures', 'images']);
    ctx.view.receive({ type: 'map/flow', req: byId.req, q: 'images', rev: 1, flow: { ...path, q: 'images', process: { id: 'make-pictures', name: 'Make the pictures' }, story: 'It starts [1] and draws [2].', hops: path.hops.map(item => ({ ...item, role: item.role === 'here' ? 'then' : item.role })) } });
    await until(() => ctx.root.querySelector('#bn-flow-panel')?.hidden === false);
    const panel = ctx.root.querySelector('#bn-flow-panel');
    assert.equal(text(panel.querySelector('#bn-flow-heading')), 'Make the pictures');
    assert.match(text(panel), /Named by AI from the calls the code shows/);
    assert.match(text(panel.querySelector('.bn-flow-story')), /In plain words.*written by AI.*It starts 1 and draws 2\./);
    assert.ok(!ctx.posts.some(post => post.type === 'map/flowStory'), 'a saved process has its story');
    // The path the code shows: its account is asked when it opens, and arrives later.
    shell().dispatch('keydown', { key: 'Escape', target: panel });
    search.value = 'images';
    search.dispatch('input');
    await until(() => ctx.posts.filter(post => post.type === 'map/flow' && !post.process).length >= 2);
    const again = ctx.posts.filter(post => post.type === 'map/flow' && !post.process).at(-1);
    ctx.view.receive({ type: 'map/flow', req: again.req, q: 'images', rev: 1, flow: path });
    search.dispatch('keydown', { key: 'Enter' });
    await until(() => ctx.posts.some(post => post.type === 'map/flowStory'));
    const story = ctx.posts.find(post => post.type === 'map/flowStory');
    assert.equal(story.q, 'images');
    assert.match(text(panel), /Writing a short account with your AI CLI…/);
    ctx.view.receive({ type: 'map/flowStory', req: story.req, q: 'images', status: 'written', story: 'It starts in Job 0 [1], then Job 1 draws [2].' });
    const marks = panel.querySelectorAll('.bn-flow-cite');
    assert.deepEqual(marks.map(mark => [text(mark), mark.getAttribute('aria-label')]), [['1', 'Stop 1: Job 0'], ['2', 'Stop 2: Job 1']]);
    assert.equal(marks[1].dataset.bins, 'flowGo');
    assert.deepEqual(JSON.parse(marks[1].dataset.path), ['job:j1', 'stage:j1s2']);
    // Not trusted, or no answer: said in one line, the path still there.
    ctx.view.receive({ type: 'map/flow', req: 0, q: 'x' });
    shell().dispatch('click', { target: panel.querySelectorAll('button').find(node => node.dataset.bins === 'flowClose') });
    assert.equal(panel.hidden, true);
  } finally { ctx.done(); }
});

// --- B7: list view, keyboard-only path, performance budgets ---
const countNodes = node => !node || typeof node !== 'object' || !node.tagName ? 0 : 1 + (node.children || []).reduce((n, child) => n + countNodes(child), 0);

test('B7: a 12-job system paints in under 150 ms with under 300 DOM nodes; a level never mounts more than 120 bins', async () => {
  const start = performance.now();
  const ctx = await binsMap(12, { stages: 9 });
  try {
    const took = performance.now() - start - 15;
    assert.ok(ctx.bins().length <= 12 && ctx.bins().some(node => node.dataset.bin.startsWith('group:')), 'over the soft cap of 9, grouped');
    const nodes = countNodes(ctx.root.querySelector('.st-world-html'));
    assert.ok(nodes <= 300, nodes + ' DOM nodes in the map');
    assert.ok(took < budget(150), 'painted in ' + took.toFixed(1) + ' ms');
  } finally { ctx.done(); }
  // The biggest level: 16 stages (grouped to ≤12) and a 155-step stage (grouped to ≤16), siblings included.
  const deep = await deepMap({ stages: 16, per: 30 });
  try {
    const mounted = () => deep.root.querySelectorAll('.bn-bin').length;
    assert.ok(mounted() <= 120, mounted() + ' bins mounted');
    await deep.probe().enter('stage:j0s3', { animate: false });
    assert.ok(deep.bins().length <= 16, deep.bins().length + ' steps shown');
    assert.ok(mounted() <= 120, mounted() + ' bins mounted');
  } finally { deep.done(); }
});

test('B7: the list view (L) lists every job, stage and step, and a click goes to that bin', async () => {
  const ctx = await deepMap({ stages: 2, per: 2 });
  try {
    ctx.shell().dispatch('keydown', { key: 'l', target: ctx.canvas() });
    const list = ctx.root.querySelector('.bn-list');
    assert.ok(!list.hidden && ctx.canvas().hidden, 'the list replaces the canvas');
    const rows = list.querySelectorAll('.bn-list-go').map(text);
    assert.ok(rows.some(row => /Job 0/.test(row)) && rows.some(row => /Stage 1/.test(row)) && rows.some(row => /Inner 1/.test(row)), rows.join(' | '));
    const target = list.querySelectorAll('.bn-list-go').find(node => /Step 1 of stage 1/.test(text(node)));
    ctx.shell().dispatch('click', { target });
    await sleep(20);
    assert.ok(list.hidden, 'the list closes');
    assert.equal(ctx.crumbs(), 'System›Job 0›Stage 1›fn1_1›model.py');
  } finally { ctx.done(); }
});

test('pseudocode in colour: section keys, flow words, calls, names, types, strings, numbers, notes', () => {
  const { pseudoTokens } = require('../src/views/bins-group');
  const kinds = line => pseudoTokens(line).filter(token => token.kind).map(token => token.kind + ':' + token.text.trim());
  assert.deepEqual(kinds('PURPOSE: Count model parameters.'), ['key:PURPOSE:']);
  assert.deepEqual(kinds('- If non_embedding, subtract wpe weight'), ['flow:If', 'var:non_embedding']);
  assert.deepEqual(kinds('- Return n_params'), ['out:Return', 'var:n_params']);
  assert.deepEqual(kinds('Score it with model.forward(idx) on a GPTConfig'), ['fn:model.forward', 'type:GPTConfig']);
  assert.deepEqual(kinds('config: "hello", block_size = 1024'), ['key:config', 'str:"hello"', 'var:block_size', 'op:=', 'num:1024']);
  assert.deepEqual(kinds('  # shared tensors are tied'), ['note:# shared tensors are tied']);
  assert.deepEqual(kinds('a band and an orange'), [], 'plain words stay plain');
});

// --- Describe progress, coloured pseudocode, classes from the inside ---
test('Describe: the file bin shows the pseudocode being written, follows its progress, and fills in when it is saved', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = () => ctx.posts.filter(post => post.type === 'map/step').at(-1);
    const empty = { part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: false, kind: 'function', details: [], sections: [] };
    ctx.view.receive({ type: 'map/step', req: asked().req, ...empty });
    await sleep(5);
    const sheet = () => ctx.root.querySelector('.bn-sheet');
    ctx.shell().dispatch('click', { target: sheet().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'describe') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'map/describeStep', part: 'j0', stage: 'j0s0', position: 3 }, 'the current mapped function is sent');
    assert.ok(sheet().querySelector('.bn-describing'), 'the bin says it is being written');
    assert.equal(sheet().querySelectorAll('.bn-skel').length, 5, 'with lines to come');
    assert.match(text(sheet().querySelector('.bn-describe-status')), /^Reading the selected function · \d+ s$/);
    ctx.view.receive({ type: 'map/describe', req: 0, file: 'model.py', symbol: 'fn0_1', phase: 'writing', words: 42 });
    assert.match(text(sheet().querySelector('.bn-describe-status')), /^Writing the pseudocode · 42 words so far/);
    ctx.view.receive({ type: 'map/describe', req: 0, file: 'model.py', symbol: 'fn0_3', phase: 'writing', words: 70 });
    assert.match(text(sheet().querySelector('.bn-describe-status')), /^Writing the pseudocode · 42 words so far/);
    ctx.view.receive({ type: 'map/describe', req: 0, file: 'model.py', symbol: 'fn0_1', phase: 'checking', detail: 'Saving the walkthrough' });
    assert.match(text(sheet().querySelector('.bn-describe-status')), /^Saving the walkthrough/);
    const before = ctx.posts.length;
    ctx.view.receive({ type: 'map/explained', req: 0, file: 'model.py', symbol: 'fn0_1' });
    const again = ctx.posts.slice(before).find(post => post.type === 'map/step');
    assert.ok(again, 'asks again for the step');
    ctx.view.receive({ type: 'map/step', req: again.req, ...empty, current: true, sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Count.\n- Return n' }] });
    await sleep(5);
    assert.equal(sheet().querySelector('.bn-describing'), null);
    const lines = sheet().querySelectorAll('.bn-pline');
    assert.equal(lines.length, 2);
    assert.ok(lines.every(line => line.className.includes('bn-reveal')), 'the new lines come in one after another');
    assert.ok(lines[0].querySelector('.bn-t-key'), 'in colour');
    assert.match(ctx.view.binsProbe().live(), /pseudocode for fn0_1 is ready/);
  } finally { ctx.done(); }
});

test('Describe again over out-of-date pseudocode: the bin says the new one is being written, the old one stays dimmed', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = () => ctx.posts.filter(post => post.type === 'map/step').at(-1);
    const old = { part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: false, kind: 'function', details: [], sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'PURPOSE: Count.\n- Return n' }] };
    ctx.view.receive({ type: 'map/step', req: asked().req, ...old });
    await sleep(5);
    const sheet = () => ctx.root.querySelector('.bn-sheet');
    const again = sheet().querySelectorAll('button').find(node => node.dataset.bins === 'describe');
    assert.equal(text(again), 'Describe again');
    ctx.shell().dispatch('click', { target: again });
    assert.deepEqual(ctx.posts.at(-1), { type: 'map/describeStep', part: 'j0', stage: 'j0s0', position: 3 });
    assert.ok(sheet().className.includes('describing'), 'the old lines dim');
    assert.match(text(sheet().querySelector('.bn-describing')), /Writing pseudocode for fn0_1/);
    assert.match(text(sheet().querySelector('.bn-describe-status')), /^Reading the selected function · \d+ s$/, 'with a running clock');
    assert.ok(!sheet().querySelectorAll('button').some(node => node.dataset.bins === 'describe'), 'no second Describe again while it is written');
    assert.equal(sheet().querySelectorAll('.bn-pline').length, 2, 'the old version is still there to read');
    ctx.view.receive({ type: 'map/describe', req: 0, file: 'model.py', symbol: 'fn0_1', error: 'Claude is not signed in' });
    assert.match(text(sheet()), /The walkthrough could not be savedClaude is not signed in/);
    assert.ok(sheet().querySelectorAll('button').some(node => text(node) === 'Try again'));
  } finally { ctx.done(); }
});

test('a class opens as the extension\'s Inside diagram (step through, parts, look inside), with its methods and pseudocode a click away', async () => {
  const ctx = await deepMap();
  try {
    const files = ['model.py'];
    ctx.view.receive({ type: 'map/steps', req: 0, part: 'j0', rev: 1, files, stages: {
      j0s0: [{ position: 0, what: 'Builds the network.', symbol: 'Net', f: 0, line_start: 1, line_end: 40, kind: 'class' }, { position: 1, what: 'Counts weights.', symbol: 'count', f: 0, line_start: 10, line_end: 12, depth: 1, parent: 'model.py#Net', kind: 'method', owner: 'Net' }],
      j0s1: [{ position: 0, what: 'Runs the network.', symbol: 'forward', f: 0, line_start: 20, line_end: 30, kind: 'method', owner: 'Net' }], j0s2: [] } });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#Net', { animate: false });
    assert.ok(ctx.posts.some(post => post.type === 'map/layers' && post.part === 'j0'), 'its parts come from map/layers');
    const box = () => ctx.root.querySelector('.bn-inside');
    assert.ok(!box().hidden && ctx.canvas().hidden, 'the diagram replaces the bins');
    assert.match(text(box()), /Reading the class from its code/);
    ctx.view.receive({ type: 'map/layers', req: 0, part: 'j0', rev: 1, layers: {
      'model.py#Net': { runs: 'forward', inputs: ['x'], outputs: ['y'], initLine: 2, layers: [{ name: 'emb', type: 'Embedding', plain: 'A lookup table.', line: 3 }, { name: 'blocks', type: 'Block', own: 'model.py#Block', line: 4 }],
        flow: { nodes: [{ kind: 'in', name: 'x', id: 'a' }, { kind: 'part', name: 'emb', id: 'b', line: 21 }, { kind: 'part', name: 'blocks', id: 'c', line: 22 }, { kind: 'out', names: ['y'], id: 'd' }], edges: [['a', 'b'], ['b', 'c'], ['c', 'd']] } },
      'model.py#Block': { runs: 'forward', inputs: ['x'], layers: [{ name: 'attn', type: 'Attention', plain: 'Looks back.' }], flow: { nodes: [{ kind: 'in', name: 'x', id: 'p' }, { kind: 'part', name: 'attn', id: 'q' }, { kind: 'out', names: ['x'], id: 'r' }], edges: [['p', 'q'], ['q', 'r']] } } } });
    await sleep(10);
    assert.equal(box().querySelectorAll('.st-inside-node').length, 4, 'the same boxes as the layered map\'s Inside view');
    assert.ok(box().querySelectorAll('button').some(node => node.dataset.act === 'inWalk'), 'Step through');
    assert.match(text(box()), /2 parts, run by forward/);
    const health = fromMenu(ctx.root, 'health');
    ctx.shell().dispatch('click', { target: health });
    assert.ok(box().hidden && ctx.canvas().hidden, 'health replaces the class diagram');
    ctx.shell().dispatch('keydown', { target: health, key: 'Escape' });
    assert.ok(!box().hidden && ctx.canvas().hidden, 'Escape restores the diagram, without revealing the bins beneath it');
    const methods = box().querySelectorAll('.bn-method').map(text);
    assert.deepEqual(methods, ['count()', 'forward()'], 'its methods, inner and elsewhere');
    // A part that is a class of its own opens in place (the view's own trail).
    const look = { dataset: { act: 'inLook', ref: 'model.py#Block' }, closest: () => look };
    box().contains = () => true;
    ctx.shell().dispatch('click', { target: look });
    await sleep(10);
    assert.match(text(box()), /Attention/, 'Look inside Block');
    // A method opens its step's file, in its own stage.
    ctx.shell().dispatch('click', { target: box().querySelectorAll('.bn-method')[1] });
    await sleep(60);
    assert.match(ctx.crumbs(), /Stage 1›forward›model\.py$/);
    assert.ok(box().hidden, 'back on the bins');
    // Back into the class: Pseudocode opens its file.
    await ctx.probe().goUp(1); await sleep(350);
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#Net', { animate: false });
    ctx.shell().dispatch('click', { target: box().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'classDoc') });
    assert.match(ctx.crumbs(), /Net›model\.py$/, 'Pseudocode opens the class\'s file');
  } finally { ctx.done(); }
});

test('search: names of jobs and stages here, steps through map/search; hits badge their bins; Enter goes to the hit, again to the next', async () => {
  const ctx = await binsMap(3, { stages: 3 });
  try {
    const input = ctx.root.querySelector('.bn-search');
    input.value = 'stage 1';
    input.dispatch('input', { target: input });
    await sleep(140);
    const asked = ctx.posts.filter(post => post.type === 'map/search').at(-1);
    assert.equal(asked.q, 'stage 1');
    ctx.view.receive({ type: 'map/search', req: asked.req, q: 'stage 1', scope: 'all', rev: 1, hits: [{ part: 'j2', partName: 'Job 2', stage: 'j2s1', stageName: 'Stage 1', position: 0, what: 'Reads the input', symbol: 'read', file: 'a.py', line: 3 }] });
    await sleep(5);
    const options = ctx.root.querySelectorAll('.bn-result');
    assert.equal(options.length, 4, 'three stages named "Stage 1" and one step');
    assert.match(text(ctx.root.querySelector('.bn-counter')), /^1 of 4$/);
    const job = key => ctx.bins().find(node => node.dataset.bin === key);
    assert.match(text(job('job:j2')), /2 found/, 'a job counts the hits inside it');
    input.dispatch('keydown', { key: 'Enter', target: input });
    await sleep(200);
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System›Job 0›Stage 1', 'Enter goes to the first hit');
    input.dispatch('keydown', { key: 'Enter', target: input });
    await sleep(200);
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System›Job 1›Stage 1', 'again: the next one');
    input.dispatch('keydown', { key: 'Escape', target: input });
    assert.equal(input.value, '');
    assert.equal(ctx.root.querySelectorAll('.bn-badge').filter(node => node.className.includes('found')).length, 0, 'Esc clears the hits');
  } finally { ctx.done(); }
});

test('the plan on the map: the bins a plan step will change are marked up to the job, a touched stage lists the plan steps, and Open the plan opens it on that step', async () => {
  const { mountStages } = require('../src/views/stages');
  void mountStages;
  const ctx = await deepMap();
  try {
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:1' });
    const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
    assert.ok(asked, 'a moved plan signature asks for map/plan');
    ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan: { id: 'p1', goal: 'Make it faster', steps: [
      { id: 's1', title: 'Cache the reads', change: 'Keep the last read in memory.', why: 'Fewer disk reads.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] },
      { id: 's2', title: 'Batch writes', change: 'Write once per batch.', status: 'todo', file: 'train.py', startLine: 1, endLine: 8, places: [{ part: 'j0', stage: 'j0s0', position: 0, symbol: 'fn0_0' }] }] } });
    await sleep(5);
    const marked = () => ctx.bins().filter(node => node.className.includes('willchange')).map(node => node.dataset.bin + ' ' + text(node.querySelector('.planned')));
    assert.deepEqual(marked(), ['stage:j0s0 2 planned'], 'the stage counts both, the others none');
    assert.match(text(ctx.root.querySelector('.bn-container')), /2 planned/, 'and the job');
    const toggle = ctx.root.querySelector('.bn-plan-toggle');
    assert.match(text(toggle), /Plan · 2 steps/);
    await ctx.probe().enter('stage:j0s0', { animate: false });
    assert.deepEqual(marked(), ['step:train.py#fn0_0 1 planned', 'step:model.py#fn0_1 1 planned']);
    let sheet = ctx.root.querySelector('.bn-review');
    assert.match(text(sheet), /Planned here · 2/); assert.match(text(sheet), /Cache the reads/);
    assert.doesNotMatch(text(sheet), /Why:/, 'calm: a card shows its title, where and a line of the change');
    ctx.shell().dispatch('toggle', { target: { dataset: { plancard: 's1' }, open: true } });
    sheet = ctx.root.querySelector('.bn-review');
    assert.match(text(sheet), /Why: Fewer disk reads\./, 'opened, the whole step');
    ctx.shell().dispatch('click', { target: sheet.querySelectorAll('.bn-link').find(node => node.dataset.bins === 'openPlan') });
    // The plan on its own canvas, inside the map: no other screen is asked for.
    const view = ctx.root.querySelector('.bn-planview');
    assert.ok(!ctx.posts.some(post => post.type === 'openPlan'));
    assert.ok(!view.hidden && ctx.canvas().hidden, 'the plan canvas replaces the bins');
    const files = view.querySelectorAll('.bn-pl-file').map(node => node.dataset.planfile);
    assert.deepEqual(files.sort(), ['model.py', 'train.py']);
    const ideas = view.querySelectorAll('.bn-pl-idea').map(text);
    assert.deepEqual(ideas, ['Cache the reads', 'Batch writes']);
    assert.match(text(view.querySelectorAll('.bn-pl-file').find(node => node.dataset.planfile === 'model.py')), /^1model\.py/, 'the step number on its file');
    assert.equal(view.querySelector('.bn-pl-links').children.length, 2, 'each idea tied to its file');
    assert.equal(view.querySelectorAll('.bn-pl-step').length, 2, 'every step beside the canvas');
    // A file lists its own steps; Show on the map goes to the bin it changes.
    ctx.shell().dispatch('click', { target: view.querySelectorAll('.bn-pl-file').find(node => node.dataset.planfile === 'model.py') });
    assert.equal(ctx.root.querySelector('.bn-planview').querySelectorAll('.bn-pl-step').length, 1);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-planview').querySelectorAll('.bn-link').find(node => node.dataset.bins === 'planShow') });
    await sleep(80);
    assert.ok(ctx.root.querySelector('.bn-planview').hidden, 'back on the map');
    assert.match(ctx.crumbs(), /Stage 0›fn0_1›model\.py$/, 'at the step the plan changes');
    assert.ok(ctx.posts.every(post => (/^map\//.test(post.type) || ['agentView/timeline', 'agentView/rules'].includes(post.type)) || post.type === 'layout'), 'no model calls');
  } finally { ctx.done(); }
});

test("a plan from an agent's plan mode opens on its own canvas by itself, whether it arrives before or after the host says so", async () => {
  // Both hosts (VS Code's Your System and the browser map) send map/showPlan for a new plan-mode plan.
  const ctx = await deepMap();
  try {
    const plan = { id: 'p1', goal: 'Skip empty goals', origin: 'native', native: { agent: 'claude' }, steps: [
      { id: 's1', title: 'Return no steps for an empty goal', change: 'Check the goal first.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] }] };
    const view = () => ctx.root.querySelector('.bn-planview');
    // The host's word first, then the plan.
    ctx.view.receive({ type: 'map/showPlan' });
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:1' });
    const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
    ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan });
    await sleep(5);
    assert.equal(view()?.hidden, false, 'open on its canvas');
    assert.match(text(view()), /Plan · from your agent's plan mode.*Skip empty goals/);
    ctx.shell().dispatch('click', { target: view().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planClose') });
    assert.ok(view().hidden, 'back on the map');
    // The plan already here: the host's word opens it at once.
    ctx.view.receive({ type: 'map/showPlan' });
    await sleep(5);
    assert.equal(view().hidden, false);
    assert.ok(ctx.posts.every(post => post.type !== 'planDetail'), 'no model calls');
  } finally { ctx.done(); }
});

test("the plan view says what you asked, what the plan decided on its own and why the agent says so", async () => {
  // As a commit's You asked / It decided (core problems/plan-review.ts): facts with their sources.
  const ctx = await deepMap();
  try {
    const step = { id: 's1', title: 'Refuse late refunds', change: 'Refuse refunds after 30 days.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] };
    const show = review => {
      ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:' + Math.random() });
      const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
      ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan: { id: 'p1', goal: 'Add a refund window', origin: 'native', steps: [step], review } });
    };
    show({ asked: 'Add a refund window to Ledgerly.', model: true, said: [],
      decided: [{ behaviour: 'Refunds asked for more than 30 days after payment are refused.', asked: '', line: 'Refuse refunds requested more than 30 days after payment.', quote: 'I will assume 30 days, the usual card dispute window.' }],
      reasons: [{ line: 'Show "Refund window closed" to the customer.', quote: 'Customers should see why a refund was refused.' }] });
    await sleep(5);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    const review = () => text(ctx.root.querySelector('.bn-pl-review'));
    assert.match(review(), /You asked.*Add a refund window to Ledgerly\./);
    assert.match(review(), /It decided on its own.*Refunds asked for more than 30 days after payment are refused\..*Your request didn’t mention this\..*In the planRefuse refunds requested more than 30 days.*It saidI will assume 30 days/);
    assert.match(review(), /Why it says so.*Customers should see why a refund was refused\..*In the planShow "Refund window closed"/);
    // No model: its own words only.
    show({ asked: 'Add a refund window to Ledgerly.', model: false, decided: [], reasons: [], said: ['I will assume 30 days, the usual card dispute window.'] });
    await sleep(5);
    assert.match(review(), /It said.*I will assume 30 days/);
    assert.doesNotMatch(review(), /It decided on its own/);
  } finally { ctx.done(); }
});

test("an agent's plan says whether AI listed its steps or file names matched them, and lists what it changes off the map", async () => {
  // core project/plan-steps.ts: the model's steps, else the plan's Markdown; files the map lacks are listed, not drawn.
  const ctx = await deepMap();
  try {
    const step = { id: 's1', title: 'Refuse late refunds', change: 'Refuse refunds after 30 days.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] };
    const show = extra => {
      ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:' + Math.random() });
      const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
      ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan: { id: 'p1', goal: 'Add a refund window', origin: 'native', steps: [step], ...extra } });
    };
    show({ stepsBy: 'model', unmapped: ['prompts/refund.md: Mention the window', 'docs/refunds.md: Explain the window'] });
    await sleep(5);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    const side = () => ctx.root.querySelector('.bn-pl-side');
    assert.match(text(side().querySelector('.bn-kicker')), /^1 step · listed by AI$/);
    const off = side().querySelector('.bn-pl-unmapped');
    assert.match(text(off), /2 changes not on the map.*prompts\/refund\.md: Mention the window.*docs\/refunds\.md: Explain the window/);
    show({ stepsBy: 'rules' });
    await sleep(5);
    assert.match(text(side().querySelector('.bn-kicker')), /^1 step · matched by file name$/);
    assert.equal(side().querySelector('.bn-pl-unmapped'), null, 'nothing off the map: no list');
    show({});
    await sleep(5);
    assert.match(text(side().querySelector('.bn-kicker')), /^1 step$/, 'a plan saved with save_plan says neither');
  } finally { ctx.done(); }
});

test('opened at a place (the editor\'s button, a link, an agent): the bins down to it, a group on the way included; a file off the map says so until you move', async () => {
  const ctx = await deepMap();
  try {
    ctx.view.receive({ type: 'map/go', req: 0, file: 'model.py', line: 12, keys: ['job:j0', 'stage:j0s1', 'step:model.py#fn1_1'], title: 'fn1_1' });
    await until(() => /fn1_1/.test(ctx.crumbs()));
    assert.match(ctx.crumbs(), /Stage 1›fn1_1/);
    // A file only: its stage, with the file's steps lit.
    ctx.view.receive({ type: 'map/go', req: 0, file: 'model.py', line: 90, keys: ['job:j0', 'stage:j0s2'], flash: ['step:model.py#fn2_1'], title: 'model.py' });
    await until(() => /Stage 2$/.test(ctx.crumbs()));
    // Not on the map: said where you are, and gone once you move.
    ctx.view.receive({ type: 'map/go', req: 0, file: 'tools/new.py', line: 1, missing: true });
    await until(() => /new\.py is not on the map yet/.test(text(ctx.root)));
    assert.match(ctx.crumbs(), /Stage 2$/, 'you stay where you are');
    await ctx.probe().enter('step:model.py#fn2_1', { animate: false });
    await sleep(20);
    assert.ok(!ctx.root.querySelectorAll('.bn-notice').some(node => /is not on the map yet/.test(text(node))));
  } finally { ctx.done(); }
});

test('a place asked for before the map has its parts waits for them', async () => {
  const ctx = mount({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 });
  try {
    ctx.view.receive({ type: 'map/go', req: 0, file: 'a.py', line: 1, keys: ['job:p2'], title: 'Second' });
    ctx.view.receive({ type: 'map/system', req: 0, rev: 1, parts: [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }], stages: [] });
    await until(() => /Second/.test(text(ctx.root.querySelector('.bn-crumbs'))));
  } finally { ctx.done(); }
});

test('Approve & implement only where your agent has a terminal and steps are left, and a step\'s words are said once', async () => {
  const ctx = await deepMap();
  try {
    const step = { id: 's1', title: 'Refuse refunds after 30 days.', change: 'Refuse refunds after 30 days.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] };
    const show = shell => {
      ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:' + Math.random(), ...shell });
      const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
      ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan: { id: 'p1', goal: 'Refund window', origin: 'native', steps: [step] } });
    };
    const buttons = () => ctx.root.querySelector('.bn-pl-head').querySelectorAll('.bn-btn').map(text);
    show({});
    await sleep(5);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    assert.ok(!buttons().some(label => /Approve/.test(label)), 'the browser map has no agent terminal');
    assert.ok(buttons().includes('Back to the map'));
    // A plan-mode step's title is its change: the card says it once.
    const card = ctx.root.querySelector('.bn-pl-card');
    assert.equal(card.querySelector('.bn-pl-preview'), null);
    show({ canApprovePlan: true });
    await sleep(5);
    assert.ok(buttons().includes('Approve & implement'), 'VS Code has one');
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-pl-head').querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planApprove') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'planApprove', plan: 'p1' });
    step.status = 'done';
    show({ canApprovePlan: true });
    await sleep(5);
    assert.ok(!buttons().some(label => /Approve/.test(label)), 'nothing left to do');
  } finally { ctx.done(); }
});

test('Delete plan in the plan view asks first; Keep it keeps it; Delete sends planDelete and the map loses the plan marks', async () => {
  const ctx = await deepMap();
  try {
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:1' });
    const asked = ctx.posts.filter(post => post.type === 'map/plan').at(-1);
    ctx.view.receive({ type: 'map/plan', req: asked.req, rev: 1, plan: { id: 'p1', goal: 'Make it faster', steps: [
      { id: 's1', title: 'Cache the reads', change: 'Keep the last read in memory.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] }] } });
    await sleep(5);
    const marked = () => ctx.bins().filter(node => node.className.includes('willchange')).length;
    assert.equal(marked(), 1);
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    const button = name => ctx.root.querySelector('.bn-planview').querySelectorAll('.bn-btn').find(node => node.dataset.bins === name);
    ctx.shell().dispatch('click', { target: button('planDelete') });
    assert.match(text(ctx.root.querySelector('.bn-pl-head')), /Delete this plan\? Its steps, notes and pseudocode are removed; your code is not touched\./);
    assert.ok(!ctx.posts.some(post => post.type === 'planDelete'), 'nothing is deleted on the first click');
    ctx.shell().dispatch('click', { target: button('planDeleteNo') });
    assert.ok(button('planDelete'), 'Keep it: back to the Delete plan button');
    ctx.shell().dispatch('click', { target: button('planDelete') });
    ctx.shell().dispatch('click', { target: button('planDeleteYes') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'planDelete', plan: 'p1' });
    assert.ok(ctx.root.querySelector('.bn-planview').hidden, 'back on the map');
    assert.equal(marked(), 0, 'no bin is marked as planned');
    assert.equal(ctx.root.querySelector('.bn-plan-toggle'), null, 'no Plan button');
    assert.match(ctx.view.binsProbe().live(), /^Deleted the plan: Make it faster\.$/);
  } finally { ctx.done(); }
});

test('plan steps take your note (saved with the plan) and Generate pseudocode, shown as a diff against today\'s', async () => {
  const ctx = await deepMap();
  try {
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:1' });
    const asked = () => ctx.posts.filter(post => post.type === 'map/plan').at(-1);
    const plan = { id: 'p1', goal: 'Faster', steps: [{ id: 's1', title: 'Cache the reads', change: 'Keep the last read.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [{ part: 'j0', stage: 'j0s0', position: 3, symbol: 'fn0_1' }] }] };
    ctx.view.receive({ type: 'map/plan', req: asked().req, rev: 1, plan });
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    const step = () => ctx.root.querySelector('.bn-planview').querySelectorAll('.bn-pl-step')[0];
    ctx.shell().dispatch('toggle', { target: { dataset: { plancard: 's1' }, open: true } });
    ctx.shell().dispatch('click', { target: step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planNote') });
    const area = step().querySelector('textarea');
    area.value = 'Only for the eval loop.';
    ctx.shell().dispatch('input', { target: area });
    ctx.shell().dispatch('click', { target: step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planNoteSave') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'planNote', step: 's1', note: 'Only for the eval loop.' });
    assert.match(text(step().querySelector('.bn-plan-note')), /Only for the eval loop\./);
    ctx.shell().dispatch('click', { target: step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planDetail') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'planDetail', step: 's1' });
    assert.match(text(ctx.root.querySelector('.bn-plan-busy')), /Writing pseudocode for “Cache the reads”/);
    // The panel saves it: the plan's signature moves, the view asks again and draws the diff.
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:2' });
    ctx.view.receive({ type: 'map/plan', req: asked().req, rev: 1, plan: { ...plan, steps: [{ ...plan.steps[0], note: 'Only for the eval loop.', before: 'PURPOSE: Read it.\n- Open the file', after: 'L11 PURPOSE: Read it.\nL12 - Open the file\nL13 - Keep it for next time' }] } });
    const lines = step().querySelectorAll('.bn-pp-line');
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.map(node => node.className.includes('diff-add')), [false, false, true], 'the new line is marked added');
    assert.equal(text(lines[2].querySelector('.bn-pp-src')), 'L13', 'its source line, a peek away');
    assert.equal(text(step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planDetail')), 'Regenerate pseudocode');
    assert.equal(ctx.root.querySelector('.bn-plan-busy'), null);
  } finally { ctx.done(); }
});

test('Generate pseudocode that never starts stops saying "Writing…" after 15 seconds and says so; one that started keeps its progress', async (t) => {
  const ctx = await deepMap();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:1' });
    const asked = () => ctx.posts.filter(post => post.type === 'map/plan').at(-1);
    const plan = { id: 'p1', goal: 'Faster', steps: [{ id: 's1', title: 'Cache the reads', change: 'Keep the last read.', status: 'todo', file: 'model.py', startLine: 11, endLine: 18, places: [] }] };
    ctx.view.receive({ type: 'map/plan', req: asked().req, rev: 1, plan });
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-plan-toggle') });
    const step = () => ctx.root.querySelector('.bn-planview').querySelectorAll('.bn-pl-step')[0];
    ctx.shell().dispatch('toggle', { target: { dataset: { plancard: 's1' }, open: true } });
    const generate = () => ctx.shell().dispatch('click', { target: step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planDetail') });
    generate();
    assert.match(text(ctx.root.querySelector('.bn-plan-busy')), /Writing pseudocode for “Cache the reads”/);
    t.mock.timers.tick(15000);
    assert.equal(ctx.root.querySelector('.bn-plan-busy'), null, 'no longer "Writing…"');
    assert.match(text(ctx.root.querySelector('.bn-planview')), /Yamori did not start writing this pseudocode/);
    assert.equal(step().querySelectorAll('.bn-btn').find(node => node.dataset.bins === 'planDetail').disabled, undefined, 'the button works again');
    // Started: the host's own busy state (with progress) is never cleared by the wait.
    generate();
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 1, planSig: 'p1:2' });
    ctx.view.receive({ type: 'map/plan', req: asked().req, rev: 1, plan, busy: { stage: 'detail', text: '“Cache the reads”: writing, 40 words · 9 s' } });
    t.mock.timers.tick(15000);
    assert.match(text(ctx.root.querySelector('.bn-plan-busy')), /writing, 40 words/);
  } finally { t.mock.timers.reset(); ctx.done(); }
});

test('a job\'s stage chips name their stage on hover, and a click opens that stage', async () => {
  const ctx = await binsMap(2, { stages: 3 });
  try {
    const job = ctx.bins().find(node => node.dataset.bin === 'job:j1');
    const chips = job.querySelectorAll('.bn-chip');
    assert.equal(chips.length, 3);
    ctx.root.querySelector('.st-bins').dispatch('pointerover', { target: chips[1] });
    const tip = job.querySelector('.bn-chip-tip');
    assert.equal(text(tip), 'Stage 2Stage 1', 'the hint: its number and name');
    assert.ok(tip.className.includes('on'));
    const { BINS_STYLE } = require('../src/views/bins-view');
    assert.match(BINS_STYLE, /\.bn-chip:hover::before \{ opacity: 1; transform: scaleY\(2\.2\); \}/, 'it grows with a transform, not a layout change');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: chips[2] });
    await sleep(150);
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System›Job 1›Stage 2', 'straight into that stage');
  } finally { ctx.done(); }
});

// --- The local agent's activity (docs/specs/local-agent §6, W2) ---
function agentMap() {
  const ctx = mount({ layered: true, bins: true, mapped: true, repo: 'nanoGPT' });
  ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: [{ id: 'billing', name: 'Billing', stages: [{ id: 'charge', name: 'Charge' }] }, { id: 'auth', name: 'Auth', stages: [] }], links: [], codeLinks: [], shared: [] });
  return ctx;
}
const working = (over = {}) => ({ type: 'map/activity', req: 0, activity: { state: 'working', word: 'Reading', kind: 'draft', where: 'Billing', target: 'retry()', file: 'billing.ts', line: 40, end: 84, steps: ['Reading billing.ts L40–80'], index: 3, total: 12, attempt: 1, places: [{ part: 'billing', stage: 'charge', position: 0, symbol: 'retry' }], ...over } });
const agentBin = (ctx, key) => ctx.root.querySelectorAll('.bn-bin').find(node => node.dataset?.bin === key);

test('W2: the activity card shows the live line, progress and tries (on the gecko, not over the river), marks the bin, then goes quiet after 800 ms', async () => {
  const ctx = agentMap();
  try {
    await sleep(10);
    const probe = () => ctx.view.binsProbe().agent();
    assert.deepEqual(probe(), { word: '', strip: false, card: false, keys: [], still: false }, 'completely quiet when idle');
    assert.equal(ctx.root.querySelector('.bn-agent-strip').hidden, true);
    ctx.view.receive(working());
    assert.equal(probe().word, 'Reading');
    assert.equal(probe().strip, true);
    const strip = ctx.root.querySelector('.bn-agent-strip');
    assert.equal(strip.hidden, true, 'nothing covers the river: the card opens on the gecko');
    assert.match(ctx.view.binsProbe().live(), /^Yamori: Billing · retry\(\)\.$/, 'a new job is said once');
    // Pointing at the gecko on Yamori's button (or focusing it) opens it; leaving closes it.
    const button = ctx.root.querySelector('.bn-yamori-dock').querySelector('button');
    button.dispatch('pointerenter');
    assert.equal(probe().card, true);
    assert.ok(strip.style.left && strip.style.width, 'placed next to the gecko');
    button.dispatch('pointerleave');
    strip.dispatch('pointerenter');
    await sleep(350);
    assert.equal(probe().card, true, 'still open while you are on the card');
    strip.dispatch('pointerleave');
    await sleep(350);
    assert.equal(probe().card, false);
    button.dispatch('focus');
    assert.equal(probe().card, true);
    assert.match(text(strip), /Billing · retry\(\) · working/);
    assert.match(text(strip), /Reading billing\.ts L40–80/);
    assert.match(text(strip), /3 of 12/);
    assert.match(text(strip), /try 1 of 3/);
    const scene = () => ctx.root.querySelector('.bn-ag-scene');
    assert.equal(scene().dataset.stage, 'read', 'the gecko reads');
    assert.equal(text(scene()), '≡');
    const job = agentBin(ctx, 'job:billing');
    assert.ok(job.className.includes('agent-working'), 'the bin pulses');
    assert.match(text(job), /working/, 'and says so in words');
    assert.ok(!agentBin(ctx, 'job:auth').className.includes('agent-working'), 'not a sibling');
    assert.deepEqual(ctx.view.binsProbe().agent().keys.sort(), ['job:billing', 'stage:charge', 'step:billing.ts#retry']);
    ctx.view.receive(working({ places: [{ part: 'billing', stage: 'charge', position: -1, symbol: '' }] }));
    assert.deepEqual(ctx.view.binsProbe().agent().keys.sort(), ['job:billing', 'stage:charge'], 'a note: its stage and job only');
    ctx.view.receive(working());
    ctx.view.receive(working({ word: 'Drafting', attempt: 2, steps: ['Reading billing.ts L40–80', 'Checking who calls retry()', 'Try 2 of 3', 'Drafting card for retry()'] }));
    assert.equal(scene().dataset.stage, 'write', 'and drafts');
    const lis = () => [...ctx.root.querySelector('.bn-ag-steps').children];
    const items = lis().map(text);
    assert.deepEqual(items, ['Checking who calls retry()', 'Try 2 of 3', 'Drafting card for retry()'], 'the last 3 steps');
    assert.match(text(strip), /earlier steps · 1/);
    assert.ok(lis().at(-1).className.includes('now'));
    assert.match(text(strip), /try 2 of 3/);
    ctx.view.receive(working({ state: 'done', word: 'Drafting', steps: ['Drafting card for retry()', 'Drafted card for retry()'] }));
    await sleep(500);
    assert.equal(probe().strip, true, 'held');
    await sleep(700);
    assert.equal(probe().word, '', 'quiet after the hold');
    assert.equal(probe().keys.length, 0);
    assert.ok(!agentBin(ctx, 'job:billing').className.includes('agent-working'), 'the marker leaves');
    await sleep(320);
    assert.equal(ctx.root.querySelector('.bn-agent-strip').hidden, true, 'and the strip leaves the map');
    assert.equal(ctx.root.querySelector('.bn-ag-scene'), null, 'the gecko leaves with it: idle is quiet');
  } finally { ctx.done(); }
});

test('W2: a give-up shows a quiet "skipped", holds 1500 ms, then fades; no error red', async () => {
  const ctx = agentMap();
  try {
    await sleep(10);
    ctx.view.receive(working({ state: 'skipped', word: 'Giving up', attempt: 3, steps: ['Try 3 of 3', 'Skipped drafting retry()'] }));
    const strip = ctx.root.querySelector('.bn-agent-strip');
    assert.ok(ctx.root.querySelector('.bn-ag-skipped'));
    assert.match(text(strip), /skipped/);
    assert.doesNotMatch(text(strip), /try 3 of 3/, 'the ticks became the word');
    assert.equal(ctx.view.binsProbe().agent().word, 'Giving up');
    assert.ok(!/danger|error/.test(strip.className + text(strip)), 'no error treatment');
    await sleep(1200);
    assert.equal(ctx.view.binsProbe().agent().strip, true, 'held 1500 ms');
    await sleep(700);
    assert.equal(ctx.view.binsProbe().agent().word, '');
  } finally { ctx.done(); }
});

test('W2: with reduced motion there is no pulse, slide or fade: the static marks only', async () => {
  const ctx = agentMap();
  try {
    await sleep(10);
    ctx.view.receive(working({ reduceMotion: true }));
    assert.equal(ctx.view.binsProbe().agent().still, true);
    assert.ok(ctx.root.querySelector('.st-bins').className.includes('bn-still'), 'animations off');
    assert.equal([...ctx.root.querySelector('.bn-ag-steps').children].filter(li => li.className.includes('fresh')).length, 0, 'no slide-in');
    assert.match(text(agentBin(ctx, 'job:billing')), /working/, 'the static marker stays');
    const { BINS_STYLE } = require('../src/views/bins-view');
    assert.match(BINS_STYLE, /\.st-bins\.bn-still \.bn-bin\.agent-working[^{]*\{ animation: none/);
    assert.match(BINS_STYLE, /bn-agent-pulse \{ 0%, 100% \{ opacity: 1; \} 50% \{ opacity: \.72; \} \}/);
    assert.match(BINS_STYLE, /animation: bn-agent-pulse 1600ms/);
    assert.match(BINS_STYLE, /bn-ag-line 200ms/);
    assert.match(BINS_STYLE, /\.st-bins\.bn-still \.bn-ag-gecko, \.st-bins\.bn-still \.bn-ag-prop \{ animation: none; \}/, 'the gecko holds still');
    ctx.view.receive(working({ state: 'quiet' }));
    assert.equal(ctx.root.querySelector('.bn-agent-strip').hidden, true, 'reduced motion: gone at once');
  } finally { ctx.done(); }
});

test('W3: trust on the map: "code changed" and when, only where the map is behind the code, only while the watcher is on', async () => {
  const today = new Date(); today.setHours(14, 5, 0, 0);
  const at = today.getTime(), old = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 9, 9, 41).getTime();
  const ctx = mount({ layered: true, bins: true, mapped: true, repo: 'nanoGPT', trust: { files: { 'crm.py': at }, stages: { 'sales|load': { trust: 'stale', changedAt: at }, 'mail|send': { trust: 'fresh' }, 'mail|draft': { trust: 'mixed', changedAt: old } }, parts: { sales: { trust: 'stale', changedAt: at }, mail: { trust: 'mixed', changedAt: old }, shop: { trust: 'fresh' } }, system: 'mixed' } });
  try {
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: [{ id: 'sales', name: 'Sales', stages: [{ id: 'load', name: 'Load' }] }, { id: 'mail', name: 'Mail', stages: [{ id: 'send', name: 'Send' }, { id: 'draft', name: 'Draft' }] }, { id: 'shop', name: 'Shop', stages: [] }], links: [], codeLinks: [], shared: [] });
    await sleep(10);
    const sales = agentBin(ctx, 'job:sales'), mail = agentBin(ctx, 'job:mail'), shop = agentBin(ctx, 'job:shop');
    assert.match(text(sales), /code changed 14:05/, 'today: the time');
    assert.ok(sales.className.includes('stale'), 'dashed, not colour alone');
    const day = new Date(old);
    assert.match(text(mail), new RegExp('code changed ' + day.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()]), 'an older change: its day, never a bare time');
    assert.match(mail.querySelector('.bn-trust').attributes.title, /The code of 1 of its stages changed after the map last read it, last on .* at 09:41\./);
    assert.doesNotMatch(text(mail) + text(sales) + text(shop), /fresh|mixed|stale/i, 'no internal words');
    assert.doesNotMatch(text(shop), /code changed/, 'nothing while the map matches the code');
    assert.match(sales.attributes['aria-label'], /code changed since the map read it/);
    assert.doesNotMatch(shop.attributes['aria-label'], /code changed/);
  } finally { ctx.done(); }
  const off = mount({ layered: true, bins: true, mapped: true, repo: 'nanoGPT' });
  try {
    off.view.receive({ type: 'map/parts', req: 0, rev: 1, parts: [{ id: 'sales', name: 'Sales', stages: [] }], links: [], codeLinks: [], shared: [] });
    await sleep(10);
    assert.doesNotMatch(text(agentBin(off, 'job:sales')), /fresh|stale|mixed|code changed/, 'nothing new with the watcher off');
  } finally { off.done(); }
});

test('questions already there when the map opens wait in the pill; they do not cover the map', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    ctx.view.update({ ...base, questions: [{ id: 1, kind: 'shared-change', text: 'Does fn1() still work?', place: { part: 'j0' }, phrased: false }] });
    assert.equal(ctx.root.querySelector('.bn-asks').hidden, true);
    const pill = ctx.root.querySelector('.bn-asks-pill');
    assert.equal(pill.hidden, false);
    assert.ok(pill.className.includes('new'), 'the pill pulses');
  } finally { ctx.done(); }
});

test('Yamori asks: a stack of at most 3 that flows in word by word, goes to its place, and settles', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    ctx.view.update({ ...base, questions: [] });
    assert.equal(ctx.root.querySelector('.bn-asks').hidden, true, 'quiet with no questions');
    const q = (id, text, extra = {}) => ({ id, kind: 'shared-change', text, place: { part: 'j0', stage: 'j0s1', file: 'model.py', line: 12 }, phrased: false, ...extra });
    ctx.view.update({ ...base, questions: [q(4, 'fn1() just changed. Do Stage 1 and Stage 2 still work the way you expect?'), q(3, 'Second?'), q(2, 'Third?'), q(1, 'Fourth?')] });
    const box = ctx.root.querySelector('.bn-asks');
    assert.equal(box.hidden, false);
    const cards = box.querySelectorAll('.bn-ask');
    assert.equal(cards.length, 3, 'at most 3');
    assert.ok(cards[0].className.includes('flowing'), 'a new question flows in');
    const words = cards[0].querySelectorAll('.bn-w');
    assert.equal(words.length, 15);
    assert.equal(words[3].style.cssText, '--i:3', 'each word in turn');
    assert.match(text(box), /Yamori asks/);
    assert.match(text(cards[0]), /model\.py:12/);
    assert.equal(text(ctx.root.querySelector('.bn-asks-pill')), 'Yamori asks3', 'a pill in the top bar, with how many');
    assert.equal(ctx.probe().asks().open, true, 'new questions drop down');
    ctx.canvas().dispatch('pointerdown', {});
    assert.equal(box.hidden, true, 'a press on the map folds them away');
    const pill = ctx.root.querySelector('.bn-asks-pill');
    assert.equal(pill.getAttribute('aria-expanded'), 'false');
    ctx.shell().dispatch('click', { target: pill });
    assert.equal(box.hidden, false, 'the pill opens them again');
    ctx.shell().dispatch('click', { target: pill });
    assert.equal(box.hidden, true, 'and folds them');
    ctx.shell().dispatch('click', { target: pill });
    ctx.view.update({ ...base, questions: [q(4, 'fn1() just changed. Do Stage 1 and Stage 2 still work the way you expect?'), q(3, 'Second?'), q(2, 'Third?')] });
    assert.ok(!ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask')[0].className.includes('flowing'), 'the same words do not flow again');
    ctx.view.update({ ...base, questions: [q(4, 'You changed fn1(): do Stage 1 and Stage 2 still behave?', { phrased: true }), q(3, 'Second?')] });
    assert.ok(ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask')[0].className.includes('flowing'), 'a rephrased question flows again');
    const acts = ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask')[0].querySelectorAll('button').filter(node => node.dataset.bins === 'question');
    assert.deepEqual(acts.map(node => node.dataset.action), ['yes', 'ask', 'dismiss']);
    ctx.shell().dispatch('click', { target: acts[1] });
    assert.deepEqual(ctx.posts.at(-1), { type: 'watchQuestion', id: 4, action: 'ask' });
    await sleep(400);
    assert.equal(ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask').length, 1, 'it flows away');
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-ask-text') });
    await sleep(80);
    assert.deepEqual(ctx.probe().path, ['job:j0', 'stage:j0s1'], 'a question takes you to its place');
    ctx.view.update({ ...base, questions: [] });
    assert.equal(ctx.root.querySelector('.bn-asks').hidden, true);
  } finally { ctx.done(); }
});

test('a commit\'s behaviour change: the plain sentence until the casual words are written, asked for once', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    ctx.view.update({ ...base, questions: [] });
    const origin = { commit: 'abc1234def567', subject: 'Stop on a blank price list', author: 'Sam Lee', mine: false, at: Date.UTC(2026, 11, 19, 11, 30) };
    const behaviour = { commit: 'abc1234def567', changes: [{ key: 'model.py#load', file: 'model.py', symbol: 'load', line: 1, part: 'j0', affects: 13, parts: [{ id: 'j0', name: 'Job 0' }], stages: [], ai: [], decisions: [], code: { fn: 'load()', file: 'model.py', diff: [], callers: [] } }] };
    const plain = 'This changes how Job 0 works: 13 functions run the changed code.';
    const question = { id: 7, kind: 'behaviour', text: plain, place: { part: 'j0' }, phrased: false, detail: { origin, behaviour } };
    ctx.view.update({ ...base, questions: [question] });
    const card = () => ctx.root.querySelector('.bn-asks').querySelector('.bn-ask');
    assert.equal(text(card().querySelector('.bn-ask-say')), plain, 'the plain sentence while the words are written');
    const asked = () => ctx.posts.filter(post => post.type === 'map/asksWords');
    assert.deepEqual(asked().map(post => post.id), [7], 'asked for once');
    ctx.view.update({ ...base, questions: [question] });
    assert.equal(asked().length, 1, 'not asked again on the next draw');
    const words = { message: 'Heads up: the price list reader now stops on a blank list, and 13 parts of Job 0 lean on it.', question: 'Should a blank list stop everything?' };
    ctx.view.update({ ...base, questions: [{ ...question, detail: { ...question.detail, words } }] });
    assert.equal(text(card().querySelector('.bn-ask-say')), words.message + ' ' + words.question);
  } finally { ctx.done(); }
});

test('a commit\'s behaviour change folded in the pill asks no AI: the words are asked for when the Yamori asks box opens', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    const origin = { commit: 'abc1234def567', subject: 'Stop on a blank price list', author: 'Sam Lee', mine: false, at: Date.UTC(2026, 11, 19, 11, 30) };
    const behaviour = { commit: 'abc1234def567', changes: [{ key: 'model.py#load', file: 'model.py', symbol: 'load', line: 1, part: 'j0', affects: 13, parts: [{ id: 'j0', name: 'Job 0' }], stages: [], ai: [], decisions: [] }] };
    // Already there when the map opens: it waits in the pill, folded.
    ctx.view.update({ ...base, questions: [{ id: 8, kind: 'behaviour', text: 'This changes how Job 0 works.', place: { part: 'j0' }, phrased: false, detail: { origin, behaviour } }] });
    const asked = () => ctx.posts.filter(post => post.type === 'map/asksWords');
    const pill = ctx.root.querySelector('.bn-asks-pill');
    assert.equal(pill.hidden, false);
    assert.equal(pill.getAttribute('aria-expanded'), 'false');
    assert.equal(asked().length, 0, 'no AI call while it is folded');
    ctx.shell().dispatch('click', { target: pill });
    assert.equal(pill.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(asked().map(post => post.id), [8], 'asked for when the box opens');
    ctx.shell().dispatch('click', { target: pill }); ctx.shell().dispatch('click', { target: pill });
    assert.equal(asked().length, 1, 'once');
  } finally { ctx.done(); }
});

test('a commit\'s behaviour card: whose commit, the words, chips that open each place, See the code closed, no code names up front', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    ctx.view.update({ ...base, questions: [] });
    const origin = { commit: 'abc1234def567', subject: 'Load one shared price list in every stage', author: 'Sam Lee', mine: false, at: Date.UTC(2026, 11, 19, 11, 30) };
    const change = (symbol, extra = {}) => ({ key: 'model.py#' + symbol, file: 'model.py', symbol, line: 3, part: 'j0', stage: 'j0s1', affects: 13,
      parts: [{ id: 'j0', name: 'Job 0' }, { id: 'j1', name: 'Job 1' }], stages: [{ part: 'j0', stage: 'j0s1', name: 'Stage 1' }],
      ai: [{ id: 'ai1', symbol: 'draft', file: 'train.py', words: 'Asks the AI writer for a draft of one section', models: ['fast-model'], how: 'feeds' }],
      decisions: [{ change: 'added', kind: 'check', after: 'Stops when the list is blank' }],
      code: { fn: symbol + '()', file: 'model.py', raises: { before: [], after: ['raise A'] }, diff: ['+     if not prices:', '+         raise A'], callers: [] }, ...extra });
    const behaviour = { commit: origin.commit, changes: [change('load_prices'), change('tidy', { affects: 4, ai: [{ id: 'ai2', symbol: 'judge', file: 'eval.py', words: 'Asks a model to judge the draft', models: [], how: 'feeds' }], decisions: [{ change: 'changed', kind: 'limit', before: 'At most 3 tries', after: 'At most 5 tries' }] })] };
    const words = { message: 'Heads up: the price list reader now stops if the list is blank, where it used to carry on, and both jobs lean on it.', question: 'Did you mean for a blank list to stop the drafts?' };
    ctx.view.update({ ...base, questions: [{ id: 5, kind: 'behaviour', text: 'This changes how Job 0 and Job 1 work: 13 functions run the changed code.', place: { part: 'j0', stage: 'j0s1', file: 'model.py', line: 3 }, phrased: false, detail: { origin, behaviour, words } }] });
    const card = ctx.root.querySelector('.bn-asks').querySelector('.bn-ask');
    assert.ok(card.className.includes('bn-ask-b'));
    assert.match(text(card.querySelector('.bn-ask-from')), /^⎇Sam Lee · /);
    assert.equal(text(card.querySelector('.bn-ask-title')), origin.subject);
    assert.equal(text(card.querySelector('.bn-ask-say')), words.message + ' ' + words.question);
    assert.equal(text(card.querySelector('.bn-ask-say').querySelector('strong')), words.question, 'the question stands out');
    assert.deepEqual(card.querySelector('.bn-ask-chips').children.map(text), ['Job 0', 'Job 1', '13 functions', 'AI · Asks the AI writer for a draft of…', 'AI · Asks a model to judge the draft']);
    const shown = text(card.querySelector('.bn-ask-from')) + text(card.querySelector('.bn-ask-say')) + text(card.querySelector('.bn-ask-chips'));
    assert.doesNotMatch(shown, /load_prices|model\.py|\(\)/, 'no code names up front');
    assert.ok(!card.querySelector('.bn-ask-where'), 'no file and line');
    const code = card.querySelector('.bn-ask-code');
    assert.ok(!code.open, 'See the code starts closed');
    assert.equal(text(code.querySelector('summary')), 'See the code');
    assert.deepEqual(code.querySelectorAll('.bn-ask-item')[0].querySelectorAll('li').map(text), ['New rule: Stops when the list is blank', 'The errors it raises changed']);
    assert.deepEqual(code.querySelectorAll('.bn-ask-item')[1].querySelectorAll('li').map(text), ['Rule changed: At most 3 tries → At most 5 tries', 'The errors it raises changed']);
    assert.deepEqual(card.querySelector('.bn-ask-acts').querySelectorAll('button').map(text), ['Looks right', 'Ask my agent', 'Dismiss']);
    ctx.shell().dispatch('click', { target: card.querySelector('.bn-ask-acts').querySelectorAll('button')[1] });
    assert.deepEqual(ctx.posts.at(-1), { type: 'watchQuestion', id: 5, action: 'ask' });
    // A part chip goes to that part; an AI chip opens how that AI call works.
    const chip = kind => ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask-chip').find(one => one.className.split(' ').includes(kind));
    ctx.shell().dispatch('click', { target: chip('part') });
    await sleep(80);
    assert.deepEqual(ctx.probe().path, ['job:j0']);
    ctx.shell().dispatch('click', { target: chip('ai') });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'map/aiCall').at(-1)?.id, 'ai1');
    // Without the local agent on, the questions still show.
    assert.equal(ctx.root.querySelector('.bn-asks-pill').hidden, false);
  } finally { ctx.done(); }
});

test('settings: how big a change must be before Yamori asks about it', async () => {
  const ctx = await deepMap();
  try {
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('.bn-gear') });
    const asked = ctx.posts.filter(post => post.type === 'map/agents').at(-1);
    ctx.view.receive({ type: 'map/agents', req: asked.req, providers: [], asks: { min: 10 }, editable: true });
    const input = ctx.root.querySelector('#bn-agent-asks-min');
    assert.equal(input.value, '10');
    input.value = '25';
    ctx.shell().dispatch('click', { target: ctx.root.querySelector('#bn-agents-panel').querySelectorAll('button').find(button => button.dataset?.bins === 'asksMinSave') });
    assert.deepEqual(ctx.posts.at(-1), { type: 'asksMin', value: 25 });
    assert.match(text(ctx.root.querySelector('#bn-agents-panel')), /Yamori asks about changes at least 25 functions run, from the next commit\./);
  } finally { ctx.done(); }
});
test('Yamori walks to a note with a six-pose gait and stops when motion is reduced', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const layer = ctx.root.querySelector('.bn-yamori');
    const note = layer.querySelector('#bn-yamori-pin');
    const dock = layer.querySelector('.bn-yamori-dock').querySelector('.bn-yamori-gecko');
    const traveller = layer.querySelector('.bn-yamori-traveller');
    const actions = [];
    const animate = (frames, options) => {
      const animation = { frames, options, cancelled: false, cancel() { this.cancelled = true; } };
      actions.push(animation);
      return animation;
    };
    dock.getBoundingClientRect = () => ({ left: 760, top: 540, width: 30, height: 23 });
    note.getBoundingClientRect = () => ({ left: 420, top: 180, width: 282, height: 160 });
    traveller.animate = animate;
    traveller.querySelector('.bn-yamori-gecko').animate = animate;

    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const req = ctx.posts.findLast(post => post.type === 'map/connections');
    ctx.view.receive({ type: 'map/connections', req: req.req, status: 'found', related: [
      { id: 'a', kind: 'fallback', title: 'fn0_2', detail: 'Same fallback', related: 'train.py' },
    ] });
    assert.equal(traveller.hidden, false);
    assert.ok(layer.classList.contains('is-visiting'));
    const [motion, sprite] = actions;
    assert.ok(motion.frames.some(frame => frame.transform.startsWith('translate3d(435px,161px,0)')));
    assert.deepEqual(motion.frames[0].transform, motion.frames.at(-1).transform, 'it returns to the dock');
    assert.ok(motion.options.duration >= 4500, 'the across-canvas walk has time for visible footfalls');
    const walkingPoses = new Set(sprite.frames.map(frame => frame.backgroundPosition));
    assert.equal(walkingPoses.size, 8, 'rest, six walking poses, and the blink are all shown');
    assert.ok(walkingPoses.has('100% 0'), 'the arrival includes the blink pose');
    assert.equal(sprite.options.duration, motion.options.duration);
    motion.onfinish();
    assert.equal(traveller.hidden, true);
    assert.ok(!layer.classList.contains('is-visiting'));

    const button = layer.querySelector('.bn-yamori-dock').querySelector('button');
    ctx.click(button);
    ctx.click(button);
    assert.equal(traveller.hidden, false);
    ctx.view.receive(working({ kind: 'connection', reduceMotion: true }));
    assert.equal(traveller.hidden, true);
    assert.ok(actions.slice(-2).every(animation => animation.cancelled));
    assert.equal(actions.length, 4, 'reduced motion does not start another visit');
    assert.equal(note.hidden, false, 'the note remains available');
  } finally { ctx.done(); }
});

test('Yamori at a job: its gecko walks from its button to the job’s step, reads, writes along its description, glows when done and walks back', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s1', { animate: false });
    const layer = ctx.root.querySelector('.bn-yamori');
    const dock = layer.querySelector('.bn-yamori-dock').querySelector('.bn-yamori-gecko');
    const gecko = () => ctx.probe().localGecko();
    const rect = node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top), w: parseFloat(node.style.width), h: parseFloat(node.style.height) });
    const step = ctx.binOf('step:train.py#fn1_2'), r = rect(step), view = ctx.probe().view;
    // The button's gecko sits a little below and right of the step, on screen.
    const home = [r.x + 120, r.y + r.h + 60];
    dock.getBoundingClientRect = () => ({ left: view.x + home[0] * view.k - 15, top: view.y + home[1] * view.k - 11.5, width: 30, height: 23 });
    const job = over => working({ kind: 'step', where: 'Stage 1', target: 'fn1_2()', file: 'train.py', line: 21, end: 28, places: [{ part: 'j0', stage: 'j0s1', position: -1, symbol: '' }], ...over });
    assert.equal(gecko(), undefined, 'no job, no walk');

    ctx.view.receive(job({ word: 'Reading', steps: ['Reading train.py L21–28'] }));
    let g = gecko();
    assert.ok(layer.classList.contains('is-out'), 'the button’s own gecko is the one that left');
    assert.equal(g.s, 'crawl');
    assert.deepEqual(g.at.map(Math.round), home.map(Math.round), 'it starts on the button');
    assert.deepEqual(g.to, [r.x + 26, r.y + r.h - 2], 'to the job’s own step (from its function), not just its stage');
    assert.deepEqual([g.next, g.nextLabel], ['read', 'Reading'], 'it reads there (the strip says what)');
    const walker = () => ctx.root.querySelectorAll('.bn-av-gk').find(node => node.classList.contains('local'));
    assert.ok(walker(), 'drawn on the map, in its coordinates');
    const body = walker().querySelector('.bn-av-body');
    body.dispatch('pointerenter');
    assert.equal(ctx.probe().agent().card, true, 'pointing at the walking gecko opens what it is doing');
    body.dispatch('pointerleave');

    // The job moves on while it is still walking: it keeps walking (no restart) and writes on arrival.
    ctx.view.receive(job({ word: 'Drafting', steps: ['Reading train.py L21–28', 'Wording the step for fn1_2()'] }));
    g = gecko();
    assert.equal(g.s, 'crawl');
    assert.deepEqual([g.next, g.nextLabel], ['edit', 'Writing'], 'along the step’s description');
    // A check is a look around, not writing.
    ctx.view.receive(job({ kind: 'place', word: 'Checking' }));
    assert.deepEqual([gecko().next, gecko().nextLabel], ['scan', 'Checking']);

    // Done: a mint glow at the step, then back to the button, where it was.
    ctx.view.receive(job({ kind: 'place', state: 'done', word: 'Checking' }));
    assert.equal(gecko().next, 'done');
    await sleep(1500);
    g = gecko();
    assert.ok(g.homeward && g.s === 'crawl', 'on its way back');
    assert.deepEqual(g.to.map(Math.round), home.map(Math.round));
    await sleep(g.d + 120);
    assert.equal(gecko(), undefined);
    assert.ok(!layer.classList.contains('is-out'), 'the button has its gecko again');
    assert.equal(walker(), undefined);

    // A job whose bins are not on the map now stays on the button; a skipped one walks straight back.
    ctx.view.receive(job({ target: 'elsewhere()', file: 'other.py', places: [{ part: 'zz', stage: 'zz-s', position: -1, symbol: '' }] }));
    assert.equal(gecko(), undefined);
    ctx.view.receive(job({}));
    assert.ok(gecko());
    ctx.view.receive(job({ state: 'skipped', word: 'Giving up' }));
    assert.ok(gecko().homeward);
    ctx.view.receive(job({}));
    assert.equal(gecko().homeward, false, 'a new job turns it round');
    // A canvas note has its own visit: the walking gecko goes home for it.
    ctx.view.receive(job({ kind: 'connection' }));
    assert.ok(gecko().homeward);
  } finally { ctx.done(); }
});

test('Yamori’s own gecko stays on its button when motion is reduced', async () => {
  const ctx = await deepMap({ reduced: true });
  try {
    await ctx.probe().enter('stage:j0s1', { animate: false });
    const layer = ctx.root.querySelector('.bn-yamori');
    layer.querySelector('.bn-yamori-dock').querySelector('.bn-yamori-gecko').getBoundingClientRect = () => ({ left: 700, top: 500, width: 30, height: 23 });
    ctx.view.receive(working({ kind: 'enrich', target: 'its note', file: 'train.py', places: [{ part: 'j0', stage: 'j0s1', position: -1, symbol: '' }] }));
    assert.equal(ctx.probe().localGecko(), undefined);
    assert.ok(!layer.classList.contains('is-out'));
    assert.equal(ctx.probe().agent().strip, true, 'the card on Yamori’s button still says what it is doing');
  } finally { ctx.done(); }
});

test('Yamori pins a verified link on the graph and keeps its own title, evidence and position', async () => {
  let persisted = {};
  const ctx = await deepMap({ webState: { get: () => persisted, set: value => { persisted = value; } } });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const button = (what, field, value) => ctx.root.querySelectorAll('button').find(node =>
      node.dataset.bins === what && (!field || node.dataset[field] === value));
    const pinned = () => ctx.root.querySelector('#bn-yamori-pin');
    const noteButton = () => button('connectionsOpen', 'key', 'step:model.py#fn0_1');
    await until(noteButton);
    ctx.click(noteButton());
    const req = ctx.posts.at(-1);
    assert.equal(req.type, 'map/connections');
    assert.equal(req.position, 3);
    assert.equal(ctx.probe().path.at(-1), 'stage:j0s0', 'opens on the graph without entering a step');
    const related = [
      { id: 'a', kind: 'fallback', title: 'fn0_2', detail: 'Same fallback', overview: 'Both choose the canvas theme.', related: 'train.py' },
      { id: 'b', kind: 'import', title: 'Imports theme.mjs', detail: 'Import in export.mjs.', related: 'theme.mjs' },
      { id: 'c', kind: 'caller', title: 'create_mcp_server', detail: 'This function calls register_mcp_prompts.', related: 'server.py',
        sites: [{ file: 'prompts.py', symbol: 'register_mcp_prompts' }, { file: 'server.py', symbol: 'create_mcp_server' }],
        handoff: { inputs: ['mcp'] }, work: { files: [], prompts: ['drafting_workflow'], tools: [] } },
    ];
    ctx.view.receive({ type: 'map/connections', req: req.req, status: 'found', related });
    assert.match(text(pinned()), /Makes the same choice.*Both places try the first value first.*they use the backup value instead.*1 \/ 2/);
    assert.doesNotMatch(text(pinned()), /Imports theme\.mjs|Pinned by Yamori|each make that choice on their own/);
    assert.ok(ctx.root.querySelector('.bn-yamori-edge').getAttribute('d'), 'the verified relationship has a line to the other visible step');
    const handle = pinned().querySelector('.bn-yamori-handle');
    const x = parseFloat(pinned().style.left), initialPath = ctx.root.querySelector('.bn-yamori-trail').querySelectorAll('path')[1].getAttribute('d');
    handle.dispatch('pointerdown', { clientX: 720, clientY: 150, pointerId: 7 });
    handle.dispatch('pointermove', { clientX: 565, clientY: 190, pointerId: 7 });
    handle.dispatch('pointerup', { clientX: 565, clientY: 190, pointerId: 7 });
    const moved = parseFloat(pinned().style.left);
    assert.equal(moved, x - 155);
    assert.notEqual(ctx.root.querySelector('.bn-yamori-trail').querySelectorAll('path')[1].getAttribute('d'), initialPath);
    assert.ok(persisted.bins.yamoriPins.a.x < 1, 'drag position is stored separately from the source');
    ctx.click(button('yamoriGuide'));
    assert.equal(ctx.posts.at(-1).prefer, 'a', 'the opened note is prioritized for a detailed guide');
    assert.match(text(pinned()), /each make that choice on their own.*different results for the same input/);
    assert.doesNotMatch(text(pinned()), /Loading cited lines/);
    const update = ctx.posts.at(-1);
    const annotation = { title: 'Picks a theme for the export', comment: 'Each export tries the canvas theme first.',
      story: ['A dark canvas keeps its dark theme in either export. If there’s no canvas theme, both exports use the supplied backup.'],
    };
    ctx.view.receive({ type: 'map/connections', req: update.req, status: 'found', related: [
      { ...related[0], annotation, note: annotation.comment }, ...related.slice(1),
    ] });
    assert.match(text(pinned()), /Pinned by Yamori.*Picks a theme for the export.*Each export tries the canvas theme first/);
    assert.match(text(pinned()), /A dark canvas keeps its dark theme in either export/);
    assert.doesNotMatch(text(pinned()), /Step by step|Words to know|Why it matters/);
    ctx.click(button('yamoriGuide'));
    assert.doesNotMatch(text(pinned()), /A dark canvas/);
    assert.equal(parseFloat(pinned().style.left), moved, 'expanding the note preserves the saved pin location');
    ctx.click(button('connectionEvidence', 'edge', 'a'));
    const source = ctx.posts.at(-1);
    assert.equal(source.edge, 'a');
    assert.match(text(pinned()), /Loading cited lines/);
    ctx.view.receive({ type: 'map/connections', req: source.req, status: 'found', source: [
      { file: 'model.py', line: 12, end: 12, symbol: 'fn0_1', language: 'python',
        lines: [{ number: 12, text: 'return theme', matched: true }] },
    ] });
    assert.match(text(pinned()), /model\.py 12.*return theme/);
    ctx.click(button('yamoriPage', 'delta', '1'));
    assert.match(text(pinned()), /Adds prompts to the server.*sets up the server.*drafting prompt.*2 \/ 2/);
    assert.doesNotMatch(text(pinned()), /return theme|Calls this step|gives “mcp”/);
    ctx.click(button('yamoriGuide'));
    assert.match(text(pinned()), /Create MCP server hands the server to the setup in prompts\.py/);
    ctx.click(button('yamoriGuide'));
    ctx.click(button('yamoriPage', 'delta', '-1'));
    assert.equal(parseFloat(pinned().style.left), moved);
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    assert.equal(button('logicTab', 'tab', 'connections'), undefined, 'there is no Connections tab');
    const sheet = ctx.posts.findLast(post => post.type === 'map/connections');
    ctx.view.receive({ type: 'map/connections', req: sheet.req, status: 'found', related });
    assert.equal(pinned().hidden, false, 'pins also show automatically on step details');
    assert.equal(parseFloat(pinned().style.left), moved);
    assert.equal(button('logicTab', 'tab', 'behavior').getAttribute('aria-pressed'), 'true');
    ctx.click(button('yamoriToggle'));
    assert.equal(pinned().hidden, true);
  } finally { ctx.done(); }
});

test('Yamori’s notes on connections: plain words first, one note at a time', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const button = (action, key) => ctx.root.querySelectorAll('button').find(node => node.dataset.bins === action && (!key || node.dataset.key === key));
    ctx.click(button('connectionsOpen', 'step:model.py#fn0_1'));
    const list = ctx.posts.at(-1);
    ctx.view.receive({ type: 'map/connections', req: list.req, status: 'found', related: [
      { id: 'client', kind: 'call', title: 'clientOf', sites: [{ file: 'image.mjs', symbol: 'draw' }],
        choice: { supplied: 'opts.client', otherwise: 'clientFor', scope: { subject: 'invoice', field: 'ledger' },
          lookup: { overview: 'The client (billing account id) for a ledger.' } },
        handoff: { inputs: ['invoice', 'opts'], result: { kind: 'store', name: 'client' } },
        annotation: { title: 'Chooses the client', comment: 'It picks a client for Draw.', story: [] } },
      { id: 'other', kind: 'call', title: 'clientOf', sites: [{ file: 'image.mjs', symbol: 'draw' }],
        choice: { supplied: 'opts.client', otherwise: 'clientFor', scope: { subject: 'invoice', field: 'ledger' },
          lookup: { overview: 'The client (network connection) for a ledger.' } },
        handoff: { inputs: ['invoice', 'opts'], result: { kind: 'store', name: 'client' } },
        annotation: { title: 'Client Of', comment: 'Draw gives invoice and opts to Client Of.', story: [] } },
      { id: 'parse', kind: 'call', title: 'parserHelper', overview: 'Parse the script into sections.', handoff: { inputs: ['text'] } },
    ] });
    const note = ctx.root.querySelector('#bn-yamori-pin');
    // Its own plain words first (no special case for any one project's terms).
    assert.equal(text(note.querySelector('h3')), 'Chooses the client');
    assert.match(text(note), /It picks a client for Draw\./);
    ctx.click(button('yamoriPage'));
    assert.equal(text(note.querySelector('h3')), 'Chooses the client', 'the disabled previous control does not move from note one');
    const next = () => note.querySelectorAll('button').find(node => node.dataset.bins === 'yamoriPage' && node.dataset.delta === '1');
    ctx.click(next());
    assert.equal(text(note.querySelector('h3')), 'Chooses the client for the invoice', 'a title that only repeats the code name is written from the source');
    ctx.click(next());
    assert.equal(text(note.querySelector('h3')), 'Parses the script into sections');
  } finally { ctx.done(); }
});

test('Yamori’s customers reference previews the mapped file and links back to the variable', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const button = (action, field, value) => ctx.root.querySelectorAll('button').find(node =>
      node.dataset.bins === action && (!field || node.dataset[field] === value));
    const note = () => ctx.root.querySelector('#bn-yamori-pin');
    ctx.click(button('connectionsOpen', 'key', 'step:model.py#fn0_1'));
    const list = ctx.posts.at(-1);
    ctx.view.receive({ type: 'map/connections', req: list.req, status: 'found', related: [
      { id: 'aud', kind: 'call', title: 'customers_section', callName: 'customers_section',
        handoff: { inputs: ['customers'] }, sites: [{ file: 'model.py', symbol: 'build_month_terms' }] },
    ] });
    const lookup = ctx.posts.at(-1);
    assert.equal(lookup.type, 'map/connectionReferences');
    assert.equal(lookup.edge, 'aud');
    const file = 'assets/customers/pricing.md';
    ctx.view.receive({ type: lookup.type, req: lookup.req, status: 'found', files: [], values: [
      { name: 'customers', binding: { file: 'model.py', line: 11, end: 12 },
        origins: [{ file: 'invoices.py', line: 5, symbol: 'read_customers' }], assets: [{ file, access: 'read' }], complete: true },
    ] });
    assert.equal(text(button('yamoriReference', 'refname', 'customers')), 'customers');
    assert.equal(text(button('yamoriReference', 'reffile', file)), 'pricing.md');
    ctx.click(button('yamoriReference', 'refname', 'customers'));
    const preview = ctx.posts.at(-1);
    assert.equal(preview.type, 'map/connectionAsset');
    assert.equal(preview.file, file);
    assert.match(text(note()), /Mapped source for customers.*Loading file/);
    ctx.view.receive({ type: preview.type, req: preview.req, status: 'found', file, text: '# Customers\nTeams paying monthly.' });
    assert.match(text(note()), /# Customers.*Teams paying monthly/s);
    const binding = ctx.root.querySelector('#bn-yamori-context').querySelectorAll('button').find(node => node.dataset.bins === 'jump' && node.dataset.file === 'model.py');
    ctx.click(binding);
    assert.equal(ctx.posts.at(-1).line, 11);
    ctx.click(button('yamoriAssetOpen'));
    const open = ctx.posts.at(-1);
    assert.equal(open.open, true);
    assert.equal(open.file, file);
    ctx.click(button('yamoriReferenceClose'));
    assert.equal(ctx.root.querySelector('#bn-yamori-context'), null);
  } finally { ctx.done(); }
});

test('Value flow is visible before it loads, filters the current step, and highlights cited source', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const step = ctx.posts.findLast(post => post.type === 'map/step');
    ctx.view.receive({ ...step, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], sections: [], details: [] });
    const valueTab = () => ctx.root.querySelectorAll('button').find(node => node.dataset.bins === 'logicTab' && node.dataset.tab === 'value');
    await until(valueTab);
    assert.equal(text(valueTab()), 'Value flow');
    assert.equal(valueTab().getAttribute('aria-pressed'), 'false');
    assert.ok(!ctx.posts.some(post => post.type === 'map/valueFlow'), 'analysis starts on demand');
    const all = () => ctx.root.querySelectorAll('button');
    const act = (bins, value) => all().find(node => node.dataset.bins === bins && (value === undefined || node.dataset.target === value));
    ctx.click(valueTab());
    assert.equal(valueTab().getAttribute('aria-pressed'), 'true');
    const request = ctx.posts.at(-1);
    assert.equal(request.type, 'map/valueFlow');
    assert.equal(request.position, 3);
    assert.equal(request.start, undefined, 'the tab starts with the full step');
    ctx.view.receive({ type: 'map/valueFlow', req: request.req, status: 'found', candidates: [
      { target: 'theme', name: 'themeId', kind: 'Value', line: 12 },
      { target: 'fallback', name: 'opts.theme', kind: 'Field', line: 11 },
    ] });
    const input = ctx.root.querySelector('.bn-value-search');
    input.value = 'themeId';
    ctx.shell().dispatch('input', { target: input });
    assert.equal(act('valuePick', 'fallback').hidden, true);
    ctx.shell().dispatch('keydown', { target: input, key: 'Enter' });
    const trace = ctx.posts.at(-1);
    assert.equal(trace.target, 'theme');
    const sample = { name: 'themeId', kind: 'Value', origins: [
      { title: 'Take opts.theme', condition: 'When the canvas theme is missing', site: { file: 'model.py', line: 12, end: 12 },
        evidence: 'e12', follow: { target: 'fallback', name: 'opts.theme' } },
    ], uses: [
      { title: 'Pass into render()', site: { file: 'model.py', line: 17, end: 17 }, evidence: 'e17', depth: 1 },
    ] };
    ctx.view.receive({ type: 'map/valueFlow', req: trace.req, status: 'found', trace: sample });
    const card = id => all().find(node => node.dataset.bins === 'valueEvidence' && node.dataset.id === id);
    const preview = () => ctx.root.querySelector('.bn-value-source');
    ctx.click(card('e12').querySelector('strong'));
    const originEvidence = ctx.posts.at(-1);
    assert.equal(originEvidence.evidence, 'e12');
    assert.equal(card('e12').getAttribute('aria-pressed'), 'true');
    assert.equal(text(preview().querySelector('h3')), 'Take opts.theme');
    assert.match(text(preview()), /When the canvas theme is missing/);
    assert.match(text(preview()), /Loading source/);
    ctx.click(card('e17').querySelector('strong'));
    const useEvidence = ctx.posts.at(-1);
    assert.equal(useEvidence.evidence, 'e17');
    assert.equal(card('e12').getAttribute('aria-pressed'), 'false');
    assert.equal(card('e17').getAttribute('aria-pressed'), 'true');
    assert.match(text(card('e17')), /Through another value/);
    ctx.view.receive({ type: 'map/valueFlow', req: originEvidence.req, status: 'found',
      source: { file: 'model.py', line: 12, end: 12, language: 'python', lines: [{ number: 12, text: 'themeId = opts.theme', matched: true }] } });
    assert.equal(text(preview().querySelector('h3')), 'Pass into render()');
    assert.equal(preview().querySelector('.is-match'), null, 'the older source response is ignored');
    ctx.view.receive({ type: 'map/valueFlow', req: useEvidence.req, status: 'found',
      source: { file: 'model.py', line: 17, end: 17, language: 'python', lines: [{ number: 17, text: 'render(themeId)', matched: true }] } });
    assert.match(text(preview().querySelector('.is-match')), /render\(themeId\)/);
    ctx.click(act('valueEvidenceClose'));
    assert.equal(preview(), null);
    assert.equal(card('e17').getAttribute('aria-pressed'), 'false');
    ctx.click(all().find(node => node.dataset.bins === 'valuePick' && text(node) === 'Follow opts.theme'));
    const follow = ctx.posts.at(-1);
    assert.equal(follow.target, 'fallback');
    ctx.view.receive({ type: 'map/valueFlow', req: follow.req, status: 'found', trace: { ...sample, name: 'opts.theme', origins: [] } });
    assert.match(text(ctx.root.querySelector('.bn-value-trail')), /themeId›opts.theme/);
    ctx.click(ctx.root.querySelector('.bn-value-trail').querySelector('button'));
    assert.equal(ctx.posts.at(-1).target, 'theme');
  } finally { ctx.done(); }
});

test('source syntax keeps code verbatim and colours strings, calls and comments', () => {
  const { sourceTokens } = require('../src/views/source-syntax');
  const lines = ['def read(name):', '    value = parse(name, "literal # text", 42)', '    return value  # done', '    """Multiple', '    lines"""'];
  const tokens = sourceTokens(lines, 'python');
  assert.deepEqual(tokens.map(line => line.map(token => token.text).join('')), lines);
  assert.equal(tokens[0].find(token => token.text === 'def').kind, 'key');
  assert.equal(tokens[1].find(token => token.text === 'parse').kind, 'fn');
  assert.equal(tokens[1].find(token => token.text === '"literal # text"').kind, 'str');
  assert.equal(tokens[1].find(token => token.text === '42').kind, 'num');
  assert.equal(tokens[2].find(token => token.text === '# done').kind, 'note');
  assert.equal(tokens[4][0].kind, 'str');
});

test('pseudocode lets you switch between function details and source without a jump', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const { req } = ctx.posts.findLast(post => post.type === 'map/step');
    ctx.view.receive({ type: 'map/step', req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1',
      range: [11, 18], current: true, kind: 'function', details: [], references: ['readProfile', 'load', 'reply'],
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18,
        pseudocode: '- Run readProfile then reply(). Use `load` to load results and pass them to missingCall(value).\n# missingCall(comment)' }] });
    await until(() => ctx.root.querySelectorAll('.bn-reference-name').length === 4);
    ctx.click(ctx.root.querySelectorAll('button').find(node => node.dataset.bins === 'logicTab' && node.dataset.tab === 'pseudocode'));
    const pane = () => ctx.root.querySelector('#bn-function-reference');
    const crumbs = ctx.crumbs();
    const [read, reply, load, missing] = ctx.root.querySelectorAll('.bn-reference-name');
    assert.deepEqual([read, reply, load, missing].map(node => text(node)), ['readProfile', 'reply', 'load', 'missingCall']);
    assert.ok(pane().hidden);
    ctx.click(read);
    const lookup = ctx.posts.at(-1);
    assert.deepEqual(lookup, { type: 'map/symbol', req: lookup.req, part: 'j0', stage: 'j0s0', position: 3, name: 'readProfile' });
    assert.match(text(pane()), /Finding the project definition/);
    ctx.click(load);
    const next = ctx.posts.at(-1);
    ctx.view.receive({ type: 'map/symbol', req: lookup.req, status: 'found', summary: 'Ignored earlier selection' });
    assert.doesNotMatch(text(pane()), /Ignored earlier selection/);
    ctx.view.receive({ type: 'map/symbol', req: next.req, status: 'found', name: 'load', file: 'settings.py', line: 4, end: 7,
      summary: 'Reads the active profile.', details: [{ text: 'Falls back to defaults.' }], pseudocode: 'PURPOSE: Read settings.\n- Return the profile' });
    assert.equal(pane().hidden, false);
    assert.match(text(pane()), /load.*Reads the active profile.*Falls back to defaults.*Return the profile/);
    assert.equal(load.getAttribute('aria-pressed'), 'true');
    assert.equal(ctx.crumbs(), crumbs);
    const source = ctx.root.querySelector('.bn-source-line');
    ctx.click(source);
    const sourceRequest = ctx.posts.at(-1);
    assert.equal(sourceRequest.type, 'map/source');
    ctx.view.receive({ type: 'map/symbol', req: next.req, status: 'found', summary: 'Late function details' });
    assert.doesNotMatch(text(pane()), /Late function details/);
    ctx.view.receive({ type: 'map/source', req: sourceRequest.req, status: 'found', exact: false, file: 'model.py',
      line: 11, end: 18, lines: [{ number: 11, text: 'def fn0_1():' }] });
    assert.match(text(pane()), /links to the whole block/);
    assert.equal(load.getAttribute('aria-pressed'), 'false');
    assert.equal(source.getAttribute('aria-pressed'), 'true');
    ctx.click(pane().querySelectorAll('button').find(node => node.dataset.bins === 'valueStart'));
    assert.equal(ctx.posts.at(-1).type, 'map/valueFlow');
    assert.deepEqual([ctx.posts.at(-1).start, ctx.posts.at(-1).end], [11, 18]);
    const valuePanel = ctx.root.querySelector('#bn-step-value');
    assert.match(text(valuePanel), /Lines 11–18/);
    ctx.click(valuePanel.querySelectorAll('button').find(node => text(node) === 'Show all values'));
    assert.equal(ctx.posts.at(-1).start, undefined);
    assert.equal(ctx.posts.at(-1).end, undefined);
    ctx.shell().dispatch('keydown', { key: 'Escape', target: valuePanel });
    assert.equal(ctx.root.querySelector('#bn-step-value').getAttribute('hidden'), '');
    ctx.shell().dispatch('keydown', { key: 'Escape', target: source });

    assert.ok(pane().hidden);
    assert.equal(ctx.crumbs(), crumbs);
    ctx.click(missing);
    ctx.view.receive({ type: 'map/symbol', req: ctx.posts.at(-1).req, status: 'unresolved' });
    assert.match(text(pane()), /couldn’t resolve this name/);
  } finally { ctx.done(); }
});

test('pseudocode math and inline code: $…$, a bare-LaTeX FORMULA and `code` are not shown raw', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', req: asked.req, part: 'j0', stage: 'j0s0', position: 3, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function', details: [],
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 18, pseudocode: 'Scale by $\\sqrt{d}$ inside `with ctx`\n    FORMULA: \\text{logits} \\leftarrow \\text{logits}/\\tau\n    FORMULA: x ← x + attn(x)' }] });
    await sleep(5);
    const lines = ctx.root.querySelector('.bn-sheet').querySelectorAll('.bn-pline');
    const maths = lines.flatMap(line => line.querySelectorAll('.bn-t-math')).map(node => text(node));
    assert.deepEqual(maths, ['\\sqrt{d}', '\\text{logits} \\leftarrow \\text{logits}/\\tau'], 'math without its $, a bare FORMULA as math');
    assert.equal(text(lines[0].querySelector('.bn-ic')), 'with ctx');
    assert.doesNotMatch(text(lines[0]), /[$`]/);
    assert.equal(lines[2].querySelectorAll('.bn-t-math').length, 0, 'a FORMULA in plain symbols stays text');
  } finally { ctx.done(); }
});

test('Needs update: quiet while a background update is coming, a button when it will not come', async () => {
  const ctx = await binsMap(2);
  try {
    ctx.parts[0].stale = 2;
    ctx.view.receive({ type: 'map/parts', req: 0, rev: 2, parts: ctx.parts, links: [], codeLinks: [], shared: [] });
    await sleep(10);
    const update = () => ctx.root.querySelectorAll('button').find(node => node.dataset.bins === 'update');
    assert.equal(text(update()), 'Needs update · Update');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: update() });
    assert.deepEqual(ctx.posts.at(-1), { type: 'refreshPart', part: 'j0' });
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 2, busy: 'Updating the steps whose code changed…' });
    await sleep(5);
    assert.equal(text(update()), 'Updating…');
    assert.equal(update().disabled, true, 'one update at a time');
    const shell = extra => ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'demo', rev: 2, ...extra });
    shell({ changes: { pending: 0, auto: true, background: { on: true, waiting: true, queued: ['j0'], perHour: 20 } } });
    await sleep(5);
    assert.equal(text(update()), 'Updating soon', 'on its way in the background: quiet');
    assert.ok(update().className.includes('soon') && !update().className.includes('stale'));
    assert.ok(!ctx.root.querySelector('.bn-bin.stale'), 'no amber outline while it is coming');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: update() });
    assert.deepEqual(ctx.posts.at(-1), { type: 'refreshPart', part: 'j0' }, 'a click does it now');
    shell({ changes: { pending: 0, auto: true, background: { on: true, blocked: 'budget', perHour: 20 } } });
    await sleep(5);
    assert.equal(text(update()), 'Needs update · Update');
    assert.match(update().title, /paused: 20 quick AI requests in the last hour/);
  } finally { ctx.done(); }
});

test('stage reviews still supply suggestions without a manual decision panel', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const paths = ['format', 'template'].map(input => ({ stage: 'j0s0', input, references: [], evidence: [
      { kind: 'doc', symbol: 'fn0_1', description: 'With a ' + input + ', use its layout.', file: 'model.py', line: 12 },
    ] }));
    ctx.view.receive({ type: 'map/inputPaths', part: 'j0', rev: 1, paths });
    assert.equal(ctx.root.querySelector('.bn-input-paths'), null);
    await sleep(1250);
    const request = ctx.posts.find(p => p.type === 'map/pathHighlights');
    assert.equal(request?.stage, 'j0s0');
    ctx.view.receive({ ...request, picks: [{ id: 1, title: 'Choose your layout', explanation: 'Your template supplies the layout.', citations: [0] }], reviewed: 2 });
    await sleep(250);
    const dock = ctx.root.querySelector('.bn-mapwrap').querySelector('.bn-prediction');
    assert.equal(dock.hidden, false);
    assert.equal(text(dock.querySelector('.bn-pred-title')), 'Choose your layout');
    assert.match(dock.querySelector('.bn-pred-follow').getAttribute('aria-label'), /Your template supplies the layout/);
    let searched = false; ctx.root.querySelectorAll('input').forEach(input => { input.focus = () => { searched = true; }; });
    ctx.click(dock.querySelector('.bn-pred-close'));
    assert.equal(searched, false, 'closing it does not open the search');
    assert.equal(dock.hidden, true);
  } finally { ctx.done(); }
});

test('in-canvas suggestions leave the camera in place until followed and lead to the cited source', async () => {
  const ctx = await deepMap({ reduced: true });
  try {
    const camera = { ...ctx.probe().view };
    ctx.view.receive({ type: 'map/inputPaths', part: 'j0', rev: 1, paths: [
      { stage: 'j0s1', input: 'template', evidence: [
        { kind: 'doc', symbol: 'fn1_1', description: 'With a template, use its layout.', file: 'model.py', line: 12 },
      ], references: [] },
    ] });
    await sleep(1550);
    const panel = ctx.root.querySelector('.bn-prediction');
    assert.equal(panel.hidden, false);
    assert.equal(ctx.root.querySelector('.bn-mapwrap').querySelector('.bn-prediction'), panel);
    assert.equal(text(panel.querySelector('.bn-pred-title')), 'Template');
    assert.equal(text(panel.querySelector('.bn-pred-action')), 'Follow');
    assert.deepEqual({ ...ctx.probe().view }, camera);
    assert.ok(ctx.binOf('stage:j0s1').classList.contains('bn-predicted'));
    const follow = () => ctx.click(panel.querySelectorAll('button').find(b => b.dataset.bins === 'predictionFollow'));
    follow(); await sleep(350);
    assert.equal(ctx.probe().path.at(-1), 'stage:j0s1');
    assert.match(panel.querySelector('.bn-pred-follow').getAttribute('aria-label'), /Open step.*Step 1 of stage 1/);
    follow(); await sleep(350);
    assert.match(ctx.probe().path.at(-1), /model.py#fn1_1/);
    follow();
    assert.equal(panel.hidden, true);
    assert.ok(ctx.posts.some(p => p.type === 'jump' && p.file === 'model.py' && p.line === 12));
  } finally { ctx.done(); }
});

test('a hover suggestion waits for its reader and survives crossing other bins to Follow', async () => {
  const ctx = await deepMap();
  try {
    const stage = ctx.binOf('stage:j0s0'), other = ctx.binOf('stage:j0s1');
    const shell = ctx.shell(), panel = ctx.root.querySelector('.bn-prediction');
    shell.dispatch('pointerover', { target: stage });
    const paths = { type: 'map/inputPaths', part: 'j0', rev: 1, stamp: 'layout', paths: [
      { stage: 'j0s0', input: 'layout', evidence: [{ kind: 'doc', symbol: 'fn0_1', file: 'model.py', line: 12 }], references: [] },
    ] };
    ctx.view.receive(paths);
    await sleep(1500);
    const timer = panel.querySelector('.bn-pred-time');
    assert.equal(timer.textContent, 'Paused');
    await sleep(12100);
    assert.equal(panel.hidden, false, 'the trigger stays readable past the usual deadline');
    shell.dispatch('pointerout', { target: stage, relatedTarget: other });
    shell.dispatch('pointerover', { target: other });
    assert.equal(timer.textContent, '12s');
    ctx.view.receive({ ...paths });
    assert.equal(panel.hidden, false, 'an identical background reply keeps the route');
    const follow = panel.querySelector('.bn-pred-follow');
    shell.dispatch('pointerover', { target: follow });
    shell.dispatch('focusin', { target: follow });
    shell.dispatch('pointerout', { target: follow, relatedTarget: other });
    assert.equal(timer.textContent, 'Paused', 'keyboard focus continues the hold');
    shell.dispatch('focusout', { target: follow, relatedTarget: null });
    assert.equal(timer.textContent, '12s');
    ctx.click(follow);
    await sleep(350);
    assert.equal(ctx.probe().path.at(-1), 'stage:j0s0');
  } finally { ctx.done(); }
});

test('unanswered canvas predictions expire and clear the automatic stage highlight', async () => {
  const ctx = await deepMap();
  try {
    ctx.view.receive({ type: 'map/inputPaths', part: 'j0', rev: 1, paths: [
      { stage: 'j0s0', input: 'choice', evidence: [{ kind: 'doc', description: 'Choose a layout.', symbol: 'fn0_1', file: 'model.py', line: 12 }], references: [] },
    ] });
    await sleep(1600);
    const panel = ctx.root.querySelector('.bn-prediction');
    assert.equal(panel.hidden, false);
    assert.ok(panel.querySelector('.bn-pred-clock'));
    const timer = panel.querySelector('.bn-pred-time');
    const before = parseInt(timer.textContent);
    assert.ok(before > 0 && before <= 12);
    await sleep(1100);
    assert.ok(parseInt(timer.textContent) < before);
    await sleep(10900);
    assert.equal(panel.hidden, true);
    assert.ok(!ctx.binOf('stage:j0s0').classList.contains('bn-predicted'));
    assert.equal(ctx.probe().path.at(-1), 'job:j0');
    const launcher = fromMenu(ctx.root, 'suggestions');
    ctx.click(launcher);
    assert.equal(panel.hidden, false);
    assert.match(text(panel), /Choice/);
    assert.equal(panel.querySelector('.bn-pred-clock'), null, 'a requested suggestion stays available');
  } finally { ctx.done(); }
});

test('Suggestions explains an empty map result and clears it on navigation', async () => {
  const ctx = await deepMap();
  try {
    const button = fromMenu(ctx.root, 'suggestions'), panel = ctx.root.querySelector('.bn-prediction');
    ctx.click(button);
    assert.match(text(panel), /Checking/);
    ctx.view.receive({ type: 'map/inputPaths', part: 'j0', rev: 1, paths: [] });
    await sleep(1500);
    assert.match(text(panel), /No mapped decision/);
    await ctx.probe().enter('stage:j0s0', { animate: false });
    assert.equal(panel.hidden, true);
  } finally { ctx.done(); }
});

test('Logic everywhere: stages and steps say AI, ML and rules; a step\'s lines mark each where it happens; marks open the rule, the function and its AI call', async () => {
  const ctx = await deepMap({ webState: stepByStep() });
  const sheet = () => ctx.root.querySelector('.bn-sheet');
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  // The page's own classes: an element with every one of them.
  const both = (where, ...names) => where.querySelectorAll('.' + names[0]).find(node => names.every(name => node.className.split(/\s+/).includes(name)));
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: ctx.posts.filter(post => post.type === 'map/models').at(-1).req, rev: 1, saved: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s2', stageName: 'Stage 2', file: 'helpers.py', line: 44, symbol: 'plan_one', does: 'Plans one section', output: 'text',
        models: [{ value: 'acme/claude-x', key: 'planner.model', file: 'config.json', line: 2 }], prompts: [], pieces: 1, saved: [] }], ml: [] });
    // The call is written in a helper; the stage whose step calls it holds it (map/logic).
    const counts = (ai, rules) => ({ ai, ml: 0, rules, ...(ai ? { models: ['claude-x'], aiIds: ['a1'] } : {}) });
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1,
      parts: { j0: counts(1, 9) }, stages: { 'j0/j0s0': counts(1, 4), 'j0/j0s1': counts(0, 2) },
      steps: { 'model.py#fn0_1': { ...counts(1, 4), own: { ai: 0, ml: 0, rules: 2 } } }, total: counts(1, 9) });
    await until(() => ctx.binOf('stage:j0s0')?.querySelector('.bn-badge.rules'));
    const marks = key => ctx.binOf(key).querySelectorAll('.bn-badge').filter(node => /\b(ai|rules)\b/.test(node.className)).map(text);
    assert.deepEqual(marks('stage:j0s0'), ['AI 1', '4 rules'], 'it counts what its steps call');
    assert.deepEqual(marks('stage:j0s1'), ['2 rules']);
    assert.deepEqual(marks('stage:j0s2'), [], 'where a call is written is not where it is reached from');
    assert.match(both(ctx.binOf('stage:j0s0'), 'bn-badge', 'ai').attributes.title, /1 AI call \(claude-x\) in its code or what it calls/);
    // A search for rules lights the bins whose code decides; it is not about AI calls.
    const search = ctx.root.querySelector('#st-map-search');
    const type = value => { search.value = value; search.dispatch('input'); };
    type('rules');
    await until(() => ctx.binOf('stage:j0s0').className.includes('bn-rules-has'));
    assert.deepEqual(['stage:j0s0', 'stage:j0s1', 'stage:j0s2'].map(key => [ctx.binOf(key).className.includes('bn-rules-has'), ctx.binOf(key).className.includes('bn-ai-off')]),
      [[true, false], [true, false], [false, true]]);
    assert.equal(ctx.root.querySelector('#bn-ai-panel').hidden, true, 'the AI list stays shut');
    type('');
    await until(() => !ctx.binOf('stage:j0s0').className.includes('bn-rules-has'));

    await ctx.probe().enter('stage:j0s0', { animate: false });
    await until(() => ctx.binOf('step:model.py#fn0_1'));
    assert.deepEqual(marks('step:model.py#fn0_1'), ['AI 1', '4 rules'], 'a step says it too');
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', req: asked.req, part: 'j0', stage: 'j0s0', position: asked.position, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 30], current: true, kind: 'function', details: [], references: ['plan_one'],
      sections: [{ title: 'fn0_1', startLine: 11, endLine: 30, pseudocode: 'PURPOSE: Plan every section.\nSTEPS:\n- Pick the idea file by section kind\n- Plan each section with plan_one()\n- Stop when the plan is empty',
        lineMap: [[2, 11, 30], [3, 12, 14], [4, 16, 16], [5, 18, 19]] }] });
    const forReq = ctx.posts.filter(post => post.type === 'map/logicFor').at(-1);
    assert.deepEqual([forReq.file, forReq.symbol, forReq.line], ['model.py', 'fn0_1', 11]);
    const calls = { ai: 1, ml: 0, rules: 2, models: ['claude-x'] };
    ctx.view.receive({ type: 'map/logicFor', req: forReq.req, rev: 1, file: 'model.py', symbol: 'fn0_1', key: 'model.py#fn0_1@11',
      marks: [
        { kind: 'rule', line: 13, end: 14, rule: 'table', text: 'Picks by kind: INTRO → intro-notes · otherwise main-notes', cases: [{ when: 'INTRO', outcome: 'intro-notes' }, { when: 'otherwise', outcome: 'main-notes' }] },
        { kind: 'call', line: 16, end: 16, key: 'helpers.py#plan_one@40', symbol: 'plan_one', text: 'plan_one: asks claude-x, 2 rules', counts: calls },
        { kind: 'rule', line: 18, end: 18, rule: 'check', text: 'Rejects when plan is nothing: "No plan"' }],
      names: { plan_one: { key: 'helpers.py#plan_one@40', counts: calls } } });
    await until(() => sheet()?.querySelector('.bn-lg-found'));
    // Rules (the tab it opens on): everything in its code, in the order of its lines, no AI.
    const found = sheet().querySelector('.bn-lg-found');
    assert.match(text(found), /In the code2 rules · 1 call into more/);
    assert.deepEqual(found.querySelectorAll('.bn-lg-row').map(row => [text(row.querySelector('.bn-lg-pill')), text(row.querySelector('.bn-lg-line'))]), [['table', '13'], ['→ AI', '16'], ['check', '18']]);
    // Pseudocode: each mark on the line that holds it most closely; the name says it holds more.
    ctx.click(pick('logicTab', sheet(), node => node.dataset.tab === 'pseudocode'));
    const lines = () => sheet().querySelectorAll('.bn-pline');
    assert.deepEqual(lines().map(line => line.querySelectorAll('.bn-lg-pill').map(text)), [[], [], ['table'], ['→ AI'], ['check']]);
    const name = lines()[3].querySelector('.bn-reference-name');
    assert.ok(name.className.includes('has-logic'));
    assert.deepEqual(name.querySelector('.bn-lg-dots').querySelectorAll('i').map(dot => dot.className), ['ai', 'rule']);
    assert.match(name.attributes.title, /Explain plan_one · asks claude-x, 2 rules/);
    // A rule opens under its line: what it decides on, and each case.
    ctx.click(both(lines()[2], 'bn-lg-pill', 'rule'));
    const box = () => sheet().querySelector('.bn-lg-rule-box');
    assert.match(text(box()), /Picks by kind/);
    assert.deepEqual(box().querySelector('.bn-lg-cases').querySelectorAll('li').map(text), ['INTRO → intro-notes', 'otherwise → main-notes']);
    assert.equal(both(lines()[2], 'bn-lg-pill', 'rule').getAttribute('aria-expanded'), 'true');
    ctx.click(both(lines()[2], 'bn-lg-pill', 'rule'));
    assert.equal(box(), null, 'and closes again');
    // A call into more shows how it works, in one click…
    ctx.click(both(lines()[3], 'bn-lg-pill', 'call'));
    assert.equal(ctx.posts.filter(post => post.type === 'map/process').at(-1).key, 'helpers.py#plan_one@40');
    ctx.click(pick('aiClose', ctx.root.querySelector('#bn-ai-panel')));
    // …and its name opens that function beside the lines, with the logic inside it…
    ctx.click(lines()[3].querySelector('.bn-reference-name'));
    const symbol = ctx.posts.filter(post => post.type === 'map/symbol').at(-1);
    assert.equal(symbol.name, 'plan_one');
    ctx.view.receive({ type: 'map/symbol', req: symbol.req, status: 'found', file: 'helpers.py', line: 40, end: 52, summary: 'Plans one section.' });
    const inner = ctx.posts.filter(post => post.type === 'map/logicFor').at(-1);
    assert.deepEqual([inner.file, inner.symbol, inner.line], ['helpers.py', 'plan_one', 40]);
    ctx.view.receive({ type: 'map/logicFor', req: inner.req, rev: 1, file: 'helpers.py', symbol: 'plan_one', key: 'helpers.py#plan_one@40',
      marks: [{ kind: 'ai', line: 44, end: 44, id: 'a1', models: ['claude-x'], text: 'Asks claude-x' }, { kind: 'rule', line: 46, end: 46, rule: 'retry', text: 'Asks again to fix an answer that fails its check, up to 3 rounds' }], names: {} });
    const pane = () => sheet().querySelector('#bn-function-reference');
    await until(() => pane()?.querySelector('.bn-lg-found'));
    assert.match(text(pane()), /Logic inside1 AI call · 1 rule/);
    // …and its AI call opens what it is told (the AI card), one more click.
    ctx.click(both(pane(), 'bn-lg-pill', 'ai'));
    const card = ctx.posts.filter(post => post.type === 'map/aiCall').at(-1);
    assert.equal(card.id, 'a1');
    assert.equal(ctx.root.querySelector('#bn-ai-panel').hidden, false, 'beside the map');
    assert.ok(ctx.posts.every(post => post.type !== 'map/aiSummary'), 'nothing asks a model until the card says so');
  } finally { ctx.done(); }
});

test('an AI call\'s run on the map: its boxes numbered in the order they run, the call ringed, the way drawn, the rest stepped back; the card lists each step and takes you to it; Show the run opens the level that holds it all', async () => {
  const ctx = await deepMap();
  const panel = () => ctx.root.querySelector('#bn-ai-panel');
  const last = type => ctx.posts.filter(post => post.type === type).at(-1);
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  const svgs = cls => ['g', 'path'].flatMap(tag => ctx.root.querySelectorAll(tag)).filter(node => String(node.getAttribute?.('class') || '').split(/\s+/).includes(cls));
  const tags = () => svgs('bn-run-n').map(text);
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: last('map/models').req, rev: 1, saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s1', stageName: 'Stage 1', file: 'model.py', line: 14, symbol: 'fn1_1', output: 'text', models: [], prompts: [], pieces: 0, saved: [] }] });
    const counts = { ai: 1, ml: 0, rules: 0, models: [], aiIds: ['a1'] };
    ctx.view.receive({ type: 'map/logic', req: last('map/logic').req, rev: 1, parts: { j0: counts }, stages: { 'j0/j0s1': counts }, steps: { 'model.py#fn1_1': { ...counts, own: { ai: 1, ml: 0, rules: 0 } } }, total: counts });
    // A stage's AI mark lists its calls; a call opens its card and its stage, and asks for the run beside it.
    await until(() => pick('aiFor', ctx.binOf('stage:j0s1')));
    ctx.click(pick('aiFor', ctx.binOf('stage:j0s1')));
    await until(() => pick('aiGo', panel()));
    ctx.click(pick('aiGo', panel()));
    await until(() => ctx.probe().path.join() === 'job:j0,stage:j0s1');
    const card = last('map/aiCall'), asked = last('map/aiRun');
    assert.deepEqual([card.id, asked.id], ['a1', 'a1']);
    ctx.view.receive({ type: 'map/aiCall', req: card.req, id: 'a1', rev: 1, card: { id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s1', stageName: 'Stage 1', file: 'model.py', line: 14, symbol: 'fn1_1',
      does: 'Asks a model for the plan', output: 'text', models: [], prompts: [], pieces: 0, saved: [], callers: [], from: [], pieceList: [], inputs: [], savedPatterns: [], lastPrompts: [] } });
    assert.match(text(panel()), /Finding how it runs…/);
    // What starts it (stage 0), the step that runs it and an inner step folded into it (stage 1), the call,
    // then a step of stage 2 and one more of stage 1.
    const stop = (role, stage, file, symbol, extra = {}) => ({ role, part: 'j0', partName: 'Job 0', stage, stageName: 'Stage ' + stage.slice(-1), file, symbol, line: 1, ref: file + '#' + symbol, what: 'Does ' + symbol, ...extra });
    ctx.view.receive({ type: 'map/aiRun', req: asked.req, id: 'a1', rev: 1, run: { stops: [
      stop('way', 'j0s0', 'model.py', 'fn0_1', { entry: { kind: 'command', name: 'make' } }), stop('way', 'j0s1', 'train.py', 'fn1_0'),
      stop('before', 'j0s1', 'train.py', 'inner1_0_0', { gives: ['meeting_notes'] }), stop('call', 'j0s1', 'model.py', 'fn1_1'),
      stop('after', 'j0s2', 'model.py', 'fn2_1'), stop('after', 'j0s1', 'train.py', 'fn1_2', { ai: true })], also: [{ kind: 'tool', name: 'make' }] } });
    await until(() => tags().length);
    // On the stage: each box with its numbers (an inner step on the box that holds it), the call's box ringed.
    assert.deepEqual(tags(), ['2, 3', '4', '6']);
    assert.ok(ctx.binOf('step:model.py#fn1_1').className.includes('bn-run-call'));
    assert.ok(ctx.binOf('step:train.py#fn1_0').className.includes('bn-on-run'));
    assert.ok(ctx.binOf('step:model.py#fn1_3').className.includes('bn-off-run'), 'the rest step back');
    // The way from box to box: dashed where a step of another stage runs between (5 is in stage 2).
    assert.deepEqual(svgs('bn-run-line').map(line => line.getAttribute('class').includes('gap')), [false, true]);
    // The card lists every step in run order, what starts it first, the call marked.
    const rows = panel().querySelectorAll('.bn-run-stop');
    assert.equal(rows.length, 6);
    assert.match(text(panel()), /How it runsWriting how it runs with your AI CLI…6 steps, numbered as on the map/);
    assert.match(text(rows[0]), /^1Starts it · command makeDoes fn0_1Stage 0$/);
    assert.match(text(rows[2]), /Just before.*Stage 1 · gives it its meeting notes/);
    assert.ok(rows[3].className.includes('role-call'));
    assert.match(text(rows[3]), /The AI callAsks a model for the plan/);
    assert.match(text(rows[5]), /asks AI too/);
    assert.match(text(panel()), /Also started by tool make/);
    // No account of the run yet: the AI CLI is asked once. Its sentences come first, each with its steps'
    // numbers; the steps fold away under them.
    const told = last('map/aiRunStory');
    assert.equal(told.id, 'a1');
    assert.match(text(panel()), /Writing how it runs with your AI CLI…/);
    assert.ok(!panel().querySelector('.bn-run-all'), 'no account yet: the steps show open');
    ctx.view.receive({ type: 'map/aiRunStory', req: told.req, id: 'a1', status: 'written', story: [
      { text: 'A command starts it, and the plan step leads to the call.', steps: [1, 2] },
      { text: 'The AI writes the plan from the notes it is given.', steps: [3, 4] },
      { text: 'Then the plan is saved.', steps: [5, 6] }] });
    await until(() => panel().querySelector('.bn-run-story'));
    const sentences = panel().querySelector('.bn-run-story').children;
    assert.deepEqual(sentences.map(text), ['A command starts it, and the plan step leads to the call. 1, 2', 'The AI writes the plan from the notes it is given. 3, 4', 'Then the plan is saved. 5, 6']);
    assert.match(text(panel().querySelector('.bn-run')), /^How it runs written by AI/);
    assert.equal(text(panel().querySelector('.bn-run-all').querySelector('summary')), 'Every step, numbered as on the map (6)');
    assert.equal(ctx.posts.filter(post => post.type === 'map/aiRunStory').length, 1);
    // A sentence's numbers show its steps on the map: steps 5 and 6 sit in two stages, so the part.
    ctx.click(pick('runCite', panel(), button => button.dataset.steps === '5,6'));
    await until(() => ctx.probe().path.join() === 'job:j0');
    await ctx.probe().enter('stage:j0s1', { animate: false });
    await until(() => tags().length === 3);
    // Show the run: its steps sit in three stages, so the part, each stage numbered.
    ctx.click(pick('runShow', panel()));
    await until(() => ctx.probe().path.join() === 'job:j0' && tags().length === 3);
    assert.deepEqual(tags(), ['1', '2–4, 6', '5']);
    assert.ok(ctx.binOf('stage:j0s1').className.includes('bn-run-call'));
    // A step of the list takes you to its box.
    ctx.click(pick('runStop', panel(), button => button.dataset.ref === 'model.py#fn2_1'));
    await until(() => ctx.probe().path.join() === 'job:j0,stage:j0s2');
    assert.deepEqual(tags(), ['5']);
    // Closing the card takes the run off the map.
    ctx.click(pick('aiClose', panel()));
    await until(() => !tags().length);
    assert.ok(!ctx.bins().some(node => /bn-(on|off)-run/.test(node.className)));
  } finally { ctx.done(); }
});

test('How it works: from a step, a step\'s AI mark, a search or an AI card, one picture of the process: what starts it, the files it uses, decisions as forks, each AI call with its prompts as pages, and what it leaves; Back walks the way you came', async () => {
  const ctx = await deepMap();
  const sheet = () => ctx.root.querySelector('.bn-sheet');
  const panel = () => ctx.root.querySelector('#bn-ai-panel');
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  const nodes = () => panel().querySelectorAll('.bn-fl-node');
  const node = kind => nodes().find(one => one.className.split(/\s+/).includes('k-' + kind));
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: ctx.posts.filter(post => post.type === 'map/models').at(-1).req, rev: 1, saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0', file: 'model.py', line: 14, symbol: 'planSet', output: 'text', models: [], prompts: [], pieces: 1, saved: [] }] });
    const counts = { ai: 2, ml: 0, rules: 7, models: ['gpt-5.2', 'gpt-image-1'], aiIds: ['a1', 'a2'] };
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: { j0: counts }, stages: { 'j0/j0s0': counts },
      steps: { 'model.py#fn0_1': { ...counts, own: { ai: 0, ml: 0, rules: 1 } } }, total: counts });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    // A step's AI mark on the map: one click.
    await until(() => ctx.binOf('step:model.py#fn0_1')?.querySelectorAll('button').some(button => button.dataset.bins === 'processOpen'));
    ctx.click(pick('processOpen', ctx.binOf('step:model.py#fn0_1')));
    const fromMark = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.deepEqual([fromMark.file, fromMark.symbol, fromMark.line], ['model.py', 'fn0_1', 11]);
    ctx.click(pick('aiClose', panel()));
    // From the step's page: See how it works, next to its name.
    await ctx.probe().enter('step:model.py#fn0_1', { animate: false });
    const asked = ctx.posts.filter(post => post.type === 'map/step').at(-1);
    ctx.view.receive({ type: 'map/step', req: asked.req, part: 'j0', stage: 'j0s0', position: asked.position, rev: 1, file: 'model.py', symbol: 'fn0_1', range: [11, 18], current: true, kind: 'function', details: [], sections: [] });
    await until(() => pick('processOpen', sheet()));
    assert.match(text(pick('processOpen', sheet())), /See how it works/);
    ctx.click(pick('processOpen', sheet()));
    const first = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.deepEqual([first.file, first.symbol, first.line], ['model.py', 'fn0_1', 11]);
    await until(() => panel().hidden === false);
    assert.match(text(panel()), /Following it through the code/);
    const rule = (line, text, kind = 'check', extra = {}) => ({ kind: 'rule', file: 'model.py', line, end: line, rule: kind, text, ...extra });
    const ai = { kind: 'ai', file: 'model.py', line: 14, id: 'a1', text: 'Asks gpt-5.2 for JSON', json: true, output: 'text', does: 'An AI model writes one prompt per part.',
      models: [{ value: 'openai/gpt-5.2', key: 'planner.model', file: 'config.json', line: 2 }], inputs: ['art/style.md'],
      // What it is told, wherever it is read: a checklist its caller loads, and a file read here too.
      told: [{ file: 'art/style.md', at: new Date().toISOString() }, { file: 'rules/checklist.yaml', at: new Date().toISOString() }],
      prompts: [{ file: 'prompts/chart-prompt.md', role: 'file', line: 1, end: 9, kind: 'file', first: 'Plan one chart about ⟨topic⟩.\nKeep it short.', lines: 7, slots: ['topic'] },
        { file: 'model.py', role: 'system', line: 3, end: 5, kind: 'code', first: 'You plan pictures.', lines: 1, slots: [] }] };
    const call = (line, symbol, steps, extra = {}) => ({ kind: 'call', file: 'model.py', line, key: 'model.py#' + symbol + '@' + line * 10, symbol, at: line * 10, counts: extra.counts || { ai: 0, ml: 0, rules: 1 }, ...(steps ? { steps } : {}), ...extra });
    const process = {
      key: 'model.py#fn0_1@11', symbol: 'fn0_1', file: 'model.py', line: 11, end: 18, what: 'Starts drawing the set', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0',
      counts: { ai: 2, ml: 0, rules: 7, models: ['gpt-5.2', 'gpt-image-1'] }, size: 120,
      callers: [{ key: 'main.py#main@1', symbol: 'main', file: 'main.py', line: 1, depth: 1 }],
      programs: [{ partName: 'Command-line tool', label: 'calls tool make_set', file: 'cli.py', line: 3 }],
      steps: [
        call(13, 'planSet', [
          { kind: 'read', file: 'model.py', line: 14, pattern: 'art/style.md', latest: { file: 'art/style.md', at: new Date().toISOString() } },
          rule(14, 'Picks by kind: chart → chart-prompt · otherwise photo-prompt', 'table', { cases: [{ when: 'chart', outcome: 'chart-prompt' }, { when: 'otherwise', outcome: 'photo-prompt' }] }),
          call(15, 'pickStyle', [rule(16, 'When tone is "dark": "night" · otherwise "day"', 'choice')]),
          ai,
        ], { counts: { ai: 1, ml: 0, rules: 2, models: ['gpt-5.2'] }, what: 'Plans a prompt for each part' }),
        rule(12, 'Runs drawOne for each part at the same time', 'parallel'),
        call(17, 'drawOne', [
          { ...ai, line: 25, id: 'a2', text: 'Asks gpt-image-1 for a picture', json: undefined, output: 'image', prompts: [], inputs: [] },
          rule(26, 'Asks again to fix an answer that fails its check, up to `ctx.settings.agent("art").repair_rounds` rounds (withRepair)', 'retry'), rule(27, 'Rejects when the picture is empty: "Nothing was drawn"'),
          call(25, 'withRepair', [rule(30, 'Tries again up to 3 times', 'retry')], { counts: { ai: 0, ml: 0, rules: 1 } }),
          { kind: 'write', file: 'model.py', line: 30, pattern: 'runs/*/picture.png', latest: { file: 'runs/b/picture.png', at: new Date().toISOString() } },
        ], { counts: { ai: 1, ml: 0, rules: 4, models: ['gpt-image-1'] } }),
        call(18, 'planSet', undefined, { seen: true, counts: { ai: 1, ml: 0, rules: 2 } }),
      ],
    };
    ctx.view.receive({ type: 'map/process', req: first.req, rev: 1, process });
    // Every detail of every step (the flow at a glance is its own test).
    await until(() => pick('flowView', panel(), button => button.dataset.view === 'all'));
    ctx.click(pick('flowView', panel(), button => button.dataset.view === 'all'));
    await until(() => panel().querySelector('.bn-fl'));
    assert.match(text(panel()), /How it worksStarts drawing the set/);
    // What starts it, and the files it uses and leaves, as tiles that open.
    assert.match(text(panel().querySelector('.bn-fl-starts')), /Starts fromCommand-line toolmain/);
    const tiles = panel().querySelectorAll('.bn-fl-doc').map(tile => [text(tile.querySelector('.bn-fl-doc-name')), tile.dataset.file]);
    assert.deepEqual(tiles, [['style.md', 'art/style.md'], ['checklist.yaml', 'rules/checklist.yaml'], ['picture.png', 'runs/b/picture.png']], 'what an AI call is told is used, each file once');
    // Work run at the same time comes first: it is how the rest runs.
    assert.match(text(nodes()[0]), /Runs drawOne for each part at the same time/);
    // A decision is a fork; an outcome that names a prompt file opens it.
    const fork = node('decide');
    assert.match(text(fork), /Picks by kind/);
    const branches = fork.querySelectorAll('.bn-fl-branch').map(text);
    assert.deepEqual(branches, ['chart→chart-prompt.md', 'otherwise→photo-prompt']);
    assert.equal(fork.querySelector('.bn-fl-chip').dataset.file, 'prompts/chart-prompt.md');
    // An AI call: its model, the setting naming it, its prompts as pages that open, what is pasted in.
    const card = node('ai');
    assert.match(text(card), /Asks AIgpt-5\.2JSONplanner\.model/);
    const pages = card.querySelectorAll('.bn-fl-page');
    assert.deepEqual(pages.map(page => text(page.querySelector('.bn-fl-page-name'))), ['chart-prompt.md', 'model.py']);
    assert.equal(pages[0].dataset.bins, 'assetOpen', 'a prompt file opens in the reader');
    assert.deepEqual([pages[1].dataset.bins, pages[1].dataset.id], ['logicAi', 'a1'], 'text in the code opens the call\'s card');
    assert.ok(pages[0].querySelector('.bn-ai-slot'), 'slots marked');
    assert.match(text(card), /Pasted instyle\.md/);
    // The other call: its retries, the helper it asks through and the checks on its answer, on the card.
    const drawCard = nodes().filter(one => one.className.split(/\s+/).includes('k-ai'))[1];
    assert.deepEqual(drawCard.querySelectorAll('.bn-fl-badge').map(text), ['Retries to fix an answer that fails a check · up to repair_rounds', 'Stops with an error: Nothing was drawn']);
    assert.ok(drawCard.querySelectorAll('button').some(button => button.dataset.bins === 'processRoot' && button.dataset.key === 'model.py#withRepair@250'), 'the helper it asks through');
    // Helpers that only prepare things fold into chips; a chip opens what it does in place.
    assert.ok(!/When tone is "dark"/.test(text(panel())));
    const chip = pick('processToggle', panel(), button => /pickStyle/.test(text(button)));
    ctx.click(chip);
    assert.match(text(panel()), /When tone is "dark"/);
    assert.match(text(panel()), /shown above/, 'a function opens once');
    // Its account: asked of the AI CLI when none is saved; the first sentence leads; names for the unnamed.
    const storyAsk = ctx.posts.filter(post => post.type === 'map/processStory').at(-1);
    assert.deepEqual([storyAsk.file, storyAsk.symbol, storyAsk.line], ['model.py', 'fn0_1', 11]);
    assert.match(text(panel()), /Writing a short account with your AI CLI/);
    const ruleId = '>model.py#planSet@130@13>model.py#pickStyle@150@15|16';
    ctx.view.receive({ type: 'map/processStory', req: storyAsk.req, status: 'written', story: {
      story: [{ text: 'It plans the set with a style picked by the tone.', ids: [ruleId] }, { text: 'Then it draws each picture and keeps it.', ids: ['>model.py#drawOne@170@17|30'] }],
      names: { 'model.py#pickStyle@150': 'Picks the colour style', 'model.py#planSet@130': 'Already described' } } });
    await until(() => panel().querySelector('.bn-fl-lead'));
    assert.match(text(panel().querySelector('.bn-fl-lead')), /^It plans the set with a style picked by the tone\. showwritten by AI$/);
    assert.match(text(panel()), /pickStylePicks the colour styleAI/);
    assert.ok(!/Already described/.test(text(panel())), 'a function with words keeps its own');
    ctx.click(pick('processStoryMore', panel()));
    assert.match(text(panel()), /Then it draws each picture and keeps it\./);
    // "show" opens the calls holding the step it points at, and lights it.
    ctx.click(pick('processToggle', panel(), button => /pickStyle/.test(text(button))));
    assert.ok(!/When tone is "dark"/.test(text(panel())));
    ctx.click(pick('processCite', panel(), button => button.dataset.id === ruleId));
    assert.match(text(panel()), /When tone is "dark"/);
    const lit = panel().querySelectorAll('.bn-fl-node').filter(one => one.className.split(/\s+/).includes('lit'));
    assert.deepEqual(lit.map(one => one.dataset.prid), [ruleId]);
    // Start from a call: a new picture; Back returns to the one before, with nothing asked again.
    ctx.click(pick('processRoot', panel(), button => button.dataset.key === 'model.py#drawOne@170'));
    const second = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.equal(second.key, 'model.py#drawOne@170');
    ctx.view.receive({ type: 'map/process', req: second.req, rev: 1, process: { ...process, key: second.key, symbol: 'drawOne', what: undefined, callers: [], programs: [], steps: [rule(26, 'Tries again when it fails, up to 3', 'retry')], size: 1 } });
    await until(() => /Back to fn0_1/.test(text(panel())));
    const sent = ctx.posts.filter(post => post.type === 'map/process').length;
    ctx.click(pick('aiBack', panel()));
    await until(() => /Starts drawing the set/.test(text(panel())));
    assert.equal(ctx.posts.filter(post => post.type === 'map/process').length, sent, 'Back asks nothing again');
    // Everything it is told: the AI call's card; Back returns to the picture.
    ctx.click(pick('logicAi', panel(), button => /Open everything it is told/.test(text(button))));
    assert.equal(ctx.posts.filter(post => post.type === 'map/aiCall').at(-1).id, 'a1');
    assert.match(text(pick('aiBack', panel())), /Back to fn0_1/);
    ctx.click(pick('aiBack', panel()));
    await until(() => /Starts drawing the set/.test(text(panel())));
    // The code changed and a new copy of the wiring landed: the marks, the list and the open
    // picture catch up, with what was opened kept open and no new account asked for.
    const count = type => ctx.posts.filter(post => post.type === type).length;
    const [models, logics, stories] = [count('map/models'), count('map/logic'), count('map/processStory')];
    const styleChip = () => pick('processToggle', panel(), button => /pickStyle/.test(text(button)));
    if (styleChip().getAttribute('aria-expanded') !== 'true') ctx.click(styleChip());
    assert.match(text(panel()), /When tone is "dark"/);
    ctx.view.receive({ type: 'map/wiring', req: 0, hash: 'after-an-edit' });
    assert.ok(count('map/models') > models && count('map/logic') > logics, 'the marks and the AI list ask again');
    const again = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.deepEqual([again.file, again.symbol], ['model.py', 'fn0_1'], 'the open picture asks again');
    ctx.view.receive({ type: 'map/process', req: again.req, rev: 2, process });
    await until(() => /written before the last change/.test(text(panel())));
    assert.match(text(panel()), /When tone is "dark"/, 'what was opened stays open');
    assert.equal(count('map/processStory'), stories, 'no account asked for every edit');
    // A search for a function's name offers how it works first.
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'fn0_1';
    search.dispatch('input');
    await until(() => ctx.root.querySelector('#bn-map-result-0'));
    assert.match(text(ctx.root.querySelector('#bn-map-result-0')), /ProcessHow fn0_1 works, step by step/);
    ctx.click(ctx.root.querySelector('#bn-map-result-0'));
    const third = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.deepEqual([third.file, third.symbol], ['model.py', 'fn0_1']);
  } finally { ctx.done(); }
});

test('What it got last run: the message a call was really sent, part by part with its size, its file and the helper that made it; a part opens as it was sent; a helper shows what it makes beside one it made', async () => {
  const ctx = await deepMap();
  const panel = () => ctx.root.querySelector('#bn-ai-panel');
  const reader = () => ctx.root.querySelector('#bn-asset-panel');
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: ctx.posts.filter(post => post.type === 'map/models').at(-1).req, rev: 1, saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0', file: 'model.py', line: 22, symbol: 'fn0_1', output: 'text', models: [], prompts: [], pieces: 1, saved: [] }] });
    const counts = { ai: 1, ml: 0, rules: 0, models: ['gpt-5.2'], aiIds: ['a1'] };
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: { j0: counts }, stages: { 'j0/j0s0': counts },
      steps: { 'model.py#fn0_1': { ...counts, own: { ai: 1, ml: 0, rules: 0 } } }, total: counts });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await until(() => ctx.binOf('step:model.py#fn0_1')?.querySelectorAll('button').some(button => button.dataset.bins === 'processOpen'));
    ctx.click(pick('processOpen', ctx.binOf('step:model.py#fn0_1')));
    const asked = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    const got = { file: 'runs/r1/02-write.prompt.md', at: new Date().toISOString(), lines: 40, words: 1200, match: 'text',
      roles: [{ role: 'system', line: 1, end: 12, words: 700 }, { role: 'user', line: 13, end: 40, words: 500 }],
      blocks: [
        { role: 'system', kind: 'text', line: 3, end: 6, words: 300, sample: ['Write one part.'], source: { file: 'prompts/writer.md', line: 1 }, sources: [{ file: 'prompts/writer.md', line: 1 }, { file: 'prompts/writer-tests.md', line: 1 }] },
        { role: 'system', kind: 'tag', tag: 'skill', name: 'tone', line: 8, end: 11, words: 400, sample: ['# Tone', 'Warm and plain.'], source: { file: 'skills/tone/SKILL.md', line: 1 }, by: { key: 'model.py#skillBlock@200', symbol: 'skillBlock' } },
        { role: 'user', kind: 'tag', tag: 'structure', line: 15, end: 30, words: 450, sample: ['### Part one'], by: { key: 'model.py#inputBlock@210', symbol: 'inputBlock' } },
        { role: 'user', kind: 'text', heading: 'TASK', line: 32, end: 40, words: 50, sample: ['## TASK', 'Return it.'] },
      ] };
    const helper = (line, symbol, makes) => ({ kind: 'call', file: 'model.py', line, key: 'model.py#' + symbol + '@' + line * 10, symbol, at: line * 10, counts: { ai: 0, ml: 0, rules: 0 }, makes, steps: [] });
    const process = { key: 'model.py#fn0_1@11', symbol: 'fn0_1', file: 'model.py', line: 11, end: 18, what: 'Writes one part', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0',
      counts: { ai: 1, ml: 0, rules: 0, models: ['gpt-5.2'] }, size: 3, callers: [], programs: [],
      steps: [helper(20, 'skillBlock', '<skill name="⟨name⟩">\n⟨body⟩\n</skill>'), helper(21, 'inputBlock', '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>'),
        { kind: 'ai', file: 'model.py', line: 22, id: 'a1', text: 'Asks gpt-5.2', output: 'text', models: [{ value: 'openai/gpt-5.2' }], inputs: [], prompts: [{ file: 'model.py', role: 'system', line: 3, end: 5, kind: 'code', first: 'You write.', lines: 1, slots: [] }], got },
        // A call no run saved: traced from its code.
        { kind: 'ai', file: 'model.py', line: 30, id: 'a2', text: 'Asks gpt-5.2', output: 'text', models: [{ value: 'openai/gpt-5.2' }], inputs: ['style.md'], prompts: [{ file: 'prompts/intro.md', role: 'file', line: 1, end: 9, kind: 'file', first: 'You write the intro.', lines: 4, slots: [] }],
          traced: { parts: [
            { kind: 'text', label: 'intro.md', file: 'prompts/intro.md', line: 4, end: 6, words: 40, sample: ['You write the intro.'], alt: 2 },
            { kind: 'ref', label: 'skill · tone', file: 'skills/tone/SKILL.md', words: 120, by: { key: 'model.py#skillBlock@200', symbol: 'skillBlock' } },
            { kind: 'input', label: 'style.md', file: 'style.md', words: 3 },
            { kind: 'gap', label: '<⟨tag⟩>', by: { key: 'model.py#inputBlock@210', symbol: 'inputBlock' } },
            { kind: 'task', label: 'Task · intro.md', file: 'prompts/intro.md', line: 8, end: 9, words: 12, slots: ['topic', 'words'], alt: 2 },
          ] } }] };
    ctx.view.receive({ type: 'map/process', req: asked.req, rev: 1, process });
    await until(() => pick('flowView', panel(), button => button.dataset.view === 'all'));
    ctx.click(pick('flowView', panel(), button => button.dataset.view === 'all'));
    await until(() => panel().querySelector('.bn-got'));
    const got1 = panel().querySelectorAll('.bn-got').find(section => !section.className.includes('traced'));
    // What it got, not the pieces of text the code holds: the run's copy is the truth.
    assert.ok(!panel().querySelector('.bn-fl-page'));
    assert.match(text(got1.querySelector('.bn-got-head')), /^Recorded in a runwhat it was sent/, 'said first: recorded, not traced');
    assert.equal(got1.querySelector('.bn-got-bar').children.length, 4, 'a bar of where the words go');
    assert.deepEqual(got1.querySelectorAll('.bn-got-name').map(text), ['Instructions', 'skill · tone', 'structure', 'Task']);
    assert.deepEqual(got1.querySelectorAll('.bn-got-role-head').map(head => text(head.querySelector('b'))), ['System · how to act', 'User · this job']);
    assert.match(text(got1.querySelectorAll('.bn-got-role-head')[0]), /made byskillBlock×1/);
    assert.deepEqual(got1.querySelectorAll('.bn-got-src').map(button => button.dataset.file), ['prompts/writer.md', 'prompts/writer-tests.md', 'skills/tone/SKILL.md'], 'a part made of two files names both');
    assert.deepEqual(got1.querySelectorAll('.bn-got-src').map(text), ['writer.md', 'writer-tests.md', 'SKILL.md'], 'whole names');
    // A call no run saved: traced from its code, said first and drawn dashed; the gaps filled while it runs hatched.
    const traced = panel().querySelectorAll('.bn-got').find(section => section.className.includes('traced'));
    assert.match(text(traced.querySelector('.bn-got-head')), /^Traced from codewhat the code puts in · no run saved a copy$/);
    assert.deepEqual(traced.querySelectorAll('.bn-got-name').map(text), ['intro.md', 'skill · tone', 'style.md', 'Each input it is given, in <tag>…', 'Task · intro.md']);
    assert.deepEqual(traced.querySelectorAll('.bn-got-row').filter(row => row.className.includes(' gap')).length, 1);
    assert.deepEqual(traced.querySelectorAll('.bn-got-alt').map(text), ['one of 2', 'one of 2'], 'a rule picks one of the prompt files');
    assert.deepEqual(traced.querySelectorAll('.bn-ai-slot').map(text), ['tag', 'topic', 'words'], 'the gap of the wrapper, then those of the task');
    assert.deepEqual(pick('assetOpen', traced, button => /Task/.test(text(button))).dataset.line, '8', 'a part of a file opens at its lines');
    assert.ok(!/Pasted in/.test(text(panel())), 'the files pasted in are in the picture');
    // A part opens as it was sent: just its lines, the whole file a click away.
    ctx.click(pick('assetOpen', got1, button => button.className.includes('bn-got-open') && /tone/.test(text(button))));
    const read = ctx.posts.filter(post => post.type === 'map/asset').at(-1);
    assert.equal(read.file, 'runs/r1/02-write.prompt.md');
    const saved = Array.from({ length: 40 }, (_, at) => (at === 7 ? '<skill name="tone">' : at === 8 ? '# Tone' : at === 10 ? '</skill>' : 'line ' + (at + 1))).join('\n');
    ctx.view.receive({ type: 'map/asset', req: read.req, status: 'found', file: read.file, size: saved.length, text: saved });
    assert.match(text(reader()), /Part of a fileskill · toneLines 8–11 of runs\/r1\/02-write\.prompt\.md/);
    assert.match(text(reader()), /Tone/);
    assert.ok(!/line 20/.test(text(reader())), 'only its lines');
    ctx.click(pick('assetWhole', reader()));
    assert.match(text(reader()), /line 20/, 'the whole file');
    ctx.click(pick('assetClose', reader()));
    // A helper that makes text: a page mark and how many parts it made; opened, its template beside one it made.
    const chip = pick('processToggle', panel(), button => /skillBlock/.test(text(button)));
    assert.match(text(chip), /skillBlock×1/);
    ctx.click(chip);
    const makes = panel().querySelector('.bn-makes');
    assert.ok(makes.querySelector('.bn-ai-slot'), 'its gaps marked');
    assert.match(text(makes), /^Makes<skill name="name">\s*body\s*<\/skill>Last run<skill name="tone">\s*# Tone\s*Warm and plain\.\s*…\s*<\/skill>$/, 'cut short: there is more');
    // "made by" opens that helper where it is in the process, and lights it.
    ctx.click(pick('processKey', panel(), button => button.dataset.key === 'model.py#inputBlock@210'));
    assert.equal(panel().querySelectorAll('.bn-makes').length, 2);
    assert.ok(pick('processToggle', panel(), button => /inputBlock/.test(text(button))).className.includes('lit'));
  } finally { ctx.done(); }
});

test('Flow: a process at a glance, in the order of the code: AI calls, decisions with their branches, checks, files, loops; calls as groups, a runner around one call sharing its header; a node opens its detail in place', async () => {
  const ctx = await deepMap();
  const panel = () => ctx.root.querySelector('#bn-ai-panel');
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: ctx.posts.filter(post => post.type === 'map/models').at(-1).req, rev: 1, saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0', file: 'model.py', line: 22, symbol: 'fn0_1', output: 'text', models: [], prompts: [], pieces: 1, saved: [] }] });
    const counts = { ai: 1, ml: 0, rules: 0, models: ['model-x'], aiIds: ['a1'] };
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: { j0: counts }, stages: { 'j0/j0s0': counts },
      steps: { 'model.py#fn0_1': { ...counts, own: { ai: 1, ml: 0, rules: 0 } } }, total: counts });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await until(() => ctx.binOf('step:model.py#fn0_1')?.querySelectorAll('button').some(button => button.dataset.bins === 'processOpen'));
    ctx.click(pick('processOpen', ctx.binOf('step:model.py#fn0_1')));
    const asked = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    const ai = (line, id, name) => ({ kind: 'ai', file: 'model.py', line, id, text: 'Asks model-x', output: 'text', models: [{ value: 'vendor/model-x' }], inputs: [], prompts: [], answer: { name } });
    const call = (line, symbol, steps, extra = {}) => ({ kind: 'call', file: 'model.py', line, key: 'model.py#' + symbol + '@' + line, symbol, at: line, counts: { ai: 1, ml: 0, rules: 0 }, steps, ...extra });
    const rule = (line, kind, text, cases) => ({ kind: 'rule', rule: kind, file: 'model.py', line, end: line, text, ...(cases ? { cases } : {}) });
    const process = { key: 'model.py#fn0_1@11', symbol: 'fn0_1', file: 'model.py', line: 11, end: 90, what: 'Writes the talk', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0',
      counts: { ai: 2, ml: 0, rules: 4, models: ['model-x'] }, size: 9, callers: [], programs: [],
      steps: [
        call(20, 'planAll', [
          call(21, 'one', [rule(30, 'table', 'Picks by part: INTRO → intro-notes, otherwise → body-notes', [{ when: 'INTRO', outcome: 'intro-notes' }, { when: 'otherwise', outcome: 'body-notes' }]), ai(34, 'a0', 'outline')], { what: 'Plans one part' }),
          rule(25, 'parallel', 'Runs one for each of parts at the same time'),
        ], { what: 'Plans every part at once' }),
        call(40, 'writeAll', [
          rule(41, 'choice', 'Chooses between 2 ways', [{ when: 'kept is new', outcome: 'sets kept part to text' }, { when: 'otherwise', outcome: 'returns kept' }]),
          ai(44, 'a1', 'section'),
          rule(46, 'check', 'Rejects when budget is at most 0: "No time left [value]"'),
          { kind: 'write', file: 'model.py', line: 48, pattern: 'out/{part}.md', latest: { file: 'out/one.md', at: new Date().toISOString() } },
          { ...call(49, 'shape', []), counts: { ai: 0, ml: 0, rules: 0 } },
        ], { what: 'Writes every part' }),
      ] };
    ctx.view.receive({ type: 'map/process', req: asked.req, rev: 1, process });
    await until(() => panel().querySelector('.bn-ch'));
    const chart = panel().querySelector('.bn-ch');
    assert.ok(!panel().querySelector('.bn-fl-node'), 'no detail until a node is opened');
    // The runner around one call shares its header, with the loop it runs.
    assert.deepEqual(chart.querySelectorAll('.bn-ch-group-head').map(text), ['planAll›onePlans one partfor each of parts, at onceAI 1', 'writeAllWrites every partAI 1+1 small choice']);
    assert.deepEqual(chart.querySelectorAll('.bn-ch-node').map(node => text(node.querySelector('.bn-ch-label'))), [
      'Picks by partINTRO → intro-notesotherwise → body-notes',
      'x makes an outline',
      'x makes a section1 check',
      'saves one.md',
    ].map(one => one.replace(/^x/, 'model-x')));
    assert.ok(!/shape/.test(text(chart)), 'a helper that only prepares things is left out');
    // A node opens its detail in place: the AI call as in All details.
    ctx.click(pick('flowPick', chart, button => /makes a section/.test(text(button))));
    const open = panel().querySelectorAll('.bn-ch-item').find(item => item.className.includes(' open'));
    assert.ok(open.querySelectorAll('li').some(item => item.className.includes('k-ai')), 'its full card');
    assert.match(text(open), /Stops with an error: No time left …/, 'its check, in plain words');
    // Every detail of every step is a switch away, and the choice stays.
    ctx.click(pick('flowView', panel(), button => button.dataset.view === 'all'));
    assert.ok(panel().querySelector('.bn-fl') && !panel().querySelector('.bn-ch'));
    ctx.click(pick('flowView', panel(), button => button.dataset.view === 'flow'));
    assert.ok(panel().querySelector('.bn-ch'));
  } finally { ctx.done(); }
});

test('Where its prompt comes from: each part with what its text comes from, beside the recorded copy and as its own picture; another call\'s answer opens that call\'s process', async () => {
  const ctx = await deepMap();
  const panel = () => ctx.root.querySelector('#bn-ai-panel');
  const pick = (action, where, extra = () => true) => where.querySelectorAll('button').find(node => node.dataset.bins === action && extra(node));
  try {
    await until(() => ctx.posts.some(post => post.type === 'map/logic') && ctx.posts.some(post => post.type === 'map/models'));
    ctx.view.receive({ type: 'map/models', req: ctx.posts.filter(post => post.type === 'map/models').at(-1).req, rev: 1, saved: [], ml: [],
      ai: [{ id: 'a1', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0', file: 'model.py', line: 22, symbol: 'fn0_1', output: 'text', models: [], prompts: [], pieces: 1, saved: [] }] });
    const counts = { ai: 1, ml: 0, rules: 0, models: ['gpt-5.2'], aiIds: ['a1'] };
    ctx.view.receive({ type: 'map/logic', req: ctx.posts.filter(post => post.type === 'map/logic').at(-1).req, rev: 1, parts: { j0: counts }, stages: { 'j0/j0s0': counts },
      steps: { 'model.py#fn0_1': { ...counts, own: { ai: 1, ml: 0, rules: 0 } } }, total: counts });
    await ctx.probe().enter('stage:j0s0', { animate: false });
    await until(() => ctx.binOf('step:model.py#fn0_1')?.querySelectorAll('button').some(button => button.dataset.bins === 'processOpen'));
    ctx.click(pick('processOpen', ctx.binOf('step:model.py#fn0_1')));
    const asked = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    const at = { file: 'model.py', line: 40 };
    const lineage = {
      unresolved: 1, nodes: 30,
      rows: [
        { role: 'system', name: 'system', chips: [{ kind: 'prompt', files: ['prompts/intro.md', 'prompts/body.md'], field: 'system', via: 'loadAgent', ...at }], more: 0 },
        { role: 'user', name: 'structure', each: true, from: { symbol: 'gatherInputs', key: 'model.py#gatherInputs@50' }, wrap: { symbol: 'inputBlock', key: 'model.py#inputBlock@210' },
          chips: [{ kind: 'file', pattern: '{dir}/structure.md', via: 'read', example: { file: 'talks/one/structure.md', at: new Date().toISOString() }, ...at }, { kind: 'file', pattern: '{dir}/notes.md', via: 'read', ...at }], more: 0 },
        { role: 'user', name: 'lesson_plan', each: true, from: { symbol: 'gatherInputs', key: 'model.py#gatherInputs@50' }, wrap: { symbol: 'inputBlock', key: 'model.py#inputBlock@210' },
          chips: [{ kind: 'ai', id: 'a0', symbol: 'outlinePart', key: 'model.py#outlinePart@60', ...at }, { kind: 'caller', param: 'plan', symbol: 'reviseOne', key: 'model.py#reviseOne@70', ...at }], more: 0 },
        { role: 'user', name: 'delivery', chips: [{ kind: 'config', key: 'settings.video.wpm', ...at }, { kind: 'text', text: 'Use ⟨wpm⟩ words a minute.', ...at }], more: 0 },
      ] };
    const got = { file: 'runs/r1/02-write.prompt.md', at: new Date().toISOString(), lines: 40, words: 900, match: 'text',
      roles: [{ role: 'system', line: 1, end: 12, words: 400 }, { role: 'user', line: 13, end: 40, words: 500 }],
      blocks: [
        { role: 'system', kind: 'text', line: 3, end: 6, words: 400, sample: ['Write one part.'], source: { file: 'prompts/intro.md', line: 1 } },
        { role: 'user', kind: 'tag', tag: 'structure', line: 15, end: 30, words: 450, sample: ['### Part one'] },
        { role: 'user', kind: 'tag', tag: 'lesson_plan', line: 31, end: 40, words: 50, sample: ['Teach it in order.'] },
      ] };
    const ai = (line, id, extra) => ({ kind: 'ai', file: 'model.py', line, id, text: 'Asks gpt-5.2', output: 'text', models: [{ value: 'openai/gpt-5.2' }], inputs: [], prompts: [], ...extra });
    const process = { key: 'model.py#fn0_1@11', symbol: 'fn0_1', file: 'model.py', line: 11, end: 18, what: 'Writes one part', part: 'j0', partName: 'Job 0', stage: 'j0s0', stageName: 'Stage 0',
      counts: { ai: 2, ml: 0, rules: 0, models: ['gpt-5.2'] }, size: 2, callers: [], programs: [],
      steps: [ai(22, 'a1', { got, lineage }), ai(30, 'a2', { lineage, usedBy: [{ id: 'a9', part: 'lesson_plan', symbol: 'reviewPart', file: 'model.py' }],
          answer: { name: 'lesson plan', about: { text: 'Plans why each part is needed.', from: 'doc' }, asked: ['Return a readable Markdown document, not a field schema.'], last: { file: 'runs/r1/02-plan.reply.md', at: new Date().toISOString(), words: 1200, sample: ['# The plan', '', 'First we look.'] } } }),
        { kind: 'rule', rule: 'check', file: 'model.py', line: 31, text: 'Rejects when round is 1: "The plan stayed broken: [value]"' },
        { kind: 'write', file: 'model.py', line: 33, pattern: 'out/{id}.png', latest: { file: 'out/one.png', at: new Date().toISOString() } },
        // A template filled by name: a fixed value, one no caller hands in, one it has no gap for.
        ai(50, 'a3', { lineage: { unresolved: 1, nodes: 9, rows: [
          { role: 'prompt', name: 'instructions', chips: [{ kind: 'text', text: 'Plan {n} talks. Avoid: {skip}', read: 'Plan {n} talks.\nAvoid: {skip}', ...at }], more: 0 },
          { role: 'prompt', name: 'n', chips: [{ kind: 'constant', name: 'TALKS', value: '3', ...at }], more: 0 },
          { role: 'prompt', name: 'skip', chips: [], why: 'default', more: 0 },
          { role: 'prompt', name: 'depth', chips: [{ kind: 'constant', name: 'DEPTH', value: '2', ...at }], more: 0 },
        ] } })] };
    ctx.view.receive({ type: 'map/process', req: asked.req, rev: 1, process });
    await until(() => pick('flowView', panel(), button => button.dataset.view === 'all'));
    ctx.click(pick('flowView', panel(), button => button.dataset.view === 'all'));
    await until(() => panel().querySelector('.bn-got'));
    const [recorded, traced] = panel().querySelectorAll('.bn-fl-node').filter(node => node.className.includes('k-ai'));
    // A recorded copy is the same picture: In (each part as sent, with where its text comes from on
    // the left), the model, Out; only the badge and the sizes say it was recorded.
    const rec = recorded.querySelector('section.bn-lin');
    assert.match(text(rec.querySelector('.bn-got-head')), /^Recorded in a runwhat it was sent/);
    assert.match(text(rec.querySelector('.bn-lin-stage')), /^InWhat it is sent3 parts · 900 words/);
    assert.deepEqual(rec.querySelectorAll('.bn-got-name').map(text), ['Instructions', 'structure', 'lesson plan']);
    assert.deepEqual(rec.querySelectorAll('.bn-lin-row').map(row => row.querySelector('.bn-lin-srcs').querySelectorAll('button').map(button => button.className.match(/k-(\w+)/)[1]).join(',')), ['file', 'file,file', 'ai,caller']);
    assert.ok(rec.querySelector('.bn-lin-model') && rec.querySelector('.bn-lin-product'), 'the model and what comes out, as for a traced call');
    const aiNodes = () => panel().querySelectorAll('.bn-fl-node').filter(node => node.className.includes('k-ai'));
    assert.ok(traced);
    // No copy: the picture is what it shows, under the same "Traced from code" badge.
    const lin = aiNodes()[1].querySelector('section.bn-lin');
    assert.match(text(lin.querySelector('.bn-got-head')), /^Traced from codewhat goes in, and what comes out$/);
    assert.deepEqual(lin.querySelectorAll('.bn-lin-stage')[0].querySelectorAll('.bn-lin-part').map(text), ['system', 'structure', 'lesson plan', 'delivery']);
    assert.deepEqual(lin.querySelectorAll('.bn-got-role-head').map(head => text(head.querySelector('b'))), ['System · how to act', 'User · this job']);
    assert.match(text(lin.querySelectorAll('.bn-got-role-head')[1]), /made bygatherInputseach wrapped byinputBlock/);
    // In, the model, out: every part flows into the model; what comes back, and where it goes on to.
    assert.match(text(lin.querySelectorAll('.bn-lin-stage')[0]), /^InWhat it is sent4 parts/);
    assert.ok(lin.querySelector('.bn-lin-funnel'));
    assert.match(text(lin.querySelector('.bn-lin-model')), /^Modelgpt-5\.2reads all 4 parts above · 1 value not followed$/);
    // What comes back as a card under the model: what its prompt asks for, and its last real answer
    // (its first lines; the whole of it opens in the reader); then where it goes, in plain words.
    // What it is: the name the code gives it and the function's own words, until the AI CLI says it plainly.
    const product = lin.querySelector('.bn-lin-product');
    assert.match(text(product), /^OutA lesson planMarkdown text · what the model sends backPlans why each part is needed\. · its docstring/);
    assert.match(text(product), /Its prompt asks forReturn a readable Markdown document, not a field schema\.Its last answer · .* · 1\.2k wordsThe planFirst we look\.Read the whole answer$/);
    assert.equal(pick('assetOpen', product).dataset.file, 'runs/r1/02-plan.reply.md');
    const meaningAsks = ctx.posts.filter(post => post.type === 'map/answerMeaning');
    assert.deepEqual(meaningAsks.map(post => post.id).sort(), ['a1', 'a2', 'a3'], 'asked once for each call shown');
    ctx.view.receive({ type: 'map/answerMeaning', req: 0, id: 'a2', status: 'written', what: 'a lesson plan', meaning: 'A plan of why each part is needed and what comes before it.' });
    const told = panel().querySelectorAll('.bn-fl-node').filter(node => node.className.includes('k-ai'))[1].querySelector('.bn-lin-product');
    assert.match(text(told), /^OutA lesson planMarkdown text · what the model sends backA plan of why each part is needed and what comes before it\.AI/);
    assert.equal(ctx.posts.filter(post => post.type === 'map/answerMeaning').length, meaningAsks.length, 'not asked again on redraw');
    const out = lin.querySelectorAll('.bn-lin-stage')[1];
    // Where it goes, in rows like In's: the input it becomes → the call it goes into; a file it is saved as.
    assert.match(text(out), /^Where it goesit becomes part of what 1 other AI call is sentlesson plan→an input ofreviewPartsaved as a file→one\.png/);
    // If it goes wrong, in plain words: the check's message, not its code.
    assert.match(text(out.querySelector('.bn-lin-wrong')), /^If it goes wrongStops with an error: The plan stayed broken: …$/);
    // A template filled by name: each gap's row shows as the gap; a value with no gap is never sent.
    const named = aiNodes()[2].querySelector('section.bn-lin');
    assert.deepEqual(named.querySelectorAll('.bn-lin-part').map(text), ['instructions', 'n', 'skip', 'depth not in the text']);
    assert.ok(named.querySelectorAll('.bn-lin-part').filter(part => part.className.includes('gap')).length === 2);
    assert.match(text(named), /TALKS = 3/);
    assert.match(text(named), /Left empty: no caller hands it in/);
    assert.match(text(named.querySelector('.bn-lin-model')), /reads the 3 parts in its text/);
    ctx.click(named.querySelectorAll('button').find(button => button.className.includes('k-text')));
    assert.match(text(ctx.root.querySelector('#bn-asset-panel').querySelector('.bn-lin-fills')), /^What fills its gapsn←TALKS = 3skip←Left empty: no caller hands it in$/);
    ctx.click(pick('assetClose', ctx.root.querySelector('#bn-asset-panel')));
    ctx.click(pick('processAi', out));
    assert.equal(ctx.posts.filter(post => post.type === 'map/process').at(-1).id, 'a9');
    ctx.click(pick('aiBack', panel()));
    // Every chip opens what it names: a prompt file (one of two), the newest real file, a setting's line.
    const prompt = pick('assetOpen', lin, button => button.className.includes('k-prompt'));
    assert.equal(prompt.dataset.file, 'prompts/intro.md');
    assert.match(text(prompt), /intro\.md1 of 2/);
    assert.equal(pick('assetOpen', lin, button => button.className.includes('k-file')).dataset.file, 'talks/one/structure.md');
    // A file the project doesn't have yet: the reader says so (where it is read is a link).
    const none = pick('linRead', lin, button => /notes\.md/.test(text(button)));
    assert.match(text(none), /notes\.mdnone yet/);
    ctx.click(none);
    assert.match(text(ctx.root.querySelector('#bn-asset-panel')), /There is no such file in the project yet/);
    ctx.click(pick('assetClose', ctx.root.querySelector('#bn-asset-panel')));
    assert.equal(pick('jump', lin, button => button.className.includes('k-config')).dataset.line, '40');
    const words = lin.querySelectorAll('button').find(button => button.className.includes('k-text'));
    assert.ok(words.querySelector('.bn-ai-slot'), 'text written in the code, its gaps marked');
    // It opens as the text it makes, to read, with the code a link away; not the code itself.
    ctx.click(words);
    const reader = ctx.root.querySelector('#bn-asset-panel');
    assert.match(text(reader), /^Prompt written in the code/);
    assert.ok(reader.querySelector('.bn-md'), 'read as Markdown');
    assert.doesNotMatch(text(reader), /undefined/);
    assert.equal(pick('jump', reader).dataset.line, '40');
    assert.ok(!ctx.posts.some(post => post.type === 'map/asset' && post.file === 'model.py'), 'no code file asked for');
    ctx.click(pick('assetClose', reader));
    // Another call's answer: that call's process, with Back.
    ctx.click(pick('processRoot', lin, button => button.className.includes('k-ai')));
    const next = ctx.posts.filter(post => post.type === 'map/process').at(-1);
    assert.equal(next.key, 'model.py#outlinePart@60');
    assert.match(text(panel()), /Back to fn0_1/);
  } finally { ctx.done(); }
});

// --- past agent sessions (core agentwatch/text-index.ts, past.ts) ---
test('search: from 3 characters, a Sessions group after the changes: the day, the agent and the matched words marked; a hit opens the session', async () => {
  const ctx = await binsMap(3, { stages: 3 });
  try {
    const input = ctx.root.querySelector('.bn-search');
    const type = async value => { input.value = value; input.dispatch('input', { target: input }); await sleep(140); };
    await type('in');
    assert.equal(ctx.posts.filter(post => post.type === 'map/sessions').length, 0, 'not under 3 characters');
    await type('invoice');
    const asked = ctx.posts.filter(post => post.type === 'map/sessions').at(-1);
    assert.equal(asked.q, 'invoice');
    const search = ctx.posts.filter(post => post.type === 'map/search').at(-1);
    ctx.view.receive({ type: 'map/search', req: search.req, q: 'invoice', scope: 'all', rev: 1, hits: [] });
    const at = new Date(new Date().getFullYear(), 11, 3, 10, 0).getTime();
    const marks = ['\uE000', '\uE001'];
    ctx.view.receive({ type: 'map/sessions', req: asked.req - 1, q: 'invoice', marks, hits: [{ sessionId: 'old', agent: 'claude', title: 'x', ts: at, kind: 'prompt', snippet: 'stale', files: [], steps: [] }] });
    assert.equal(ctx.root.querySelectorAll('.bn-result').length, 0, 'an older reply is dropped');
    ctx.view.receive({ type: 'map/sessions', req: asked.req, q: 'invoice', marks, hits: [
      { sessionId: 's1', agent: 'codex', title: 'Fix the invoice rounding', ts: at, kind: 'prompt', snippet: 'Fix the \uE000invoice\uE001 rounding in billing', files: ['billing.py'], steps: [] },
      { sessionId: 's2', agent: 'claude', title: 'Logs', ts: at - 1, kind: 'run', snippet: '…2026-12-17T10:47:148 severity INFO event sent for the \uE000invoice\uE001 job', files: [], steps: [] }] });
    const options = ctx.root.querySelectorAll('.bn-result');
    assert.equal(options.length, 2);
    // A long run of words before the match is cut, so the match shows in one line.
    assert.equal(text(options[1].querySelector('.bn-result-title')), '…event sent for the invoice job');
    assert.equal(text(options[0]), 'SessionFix the invoice rounding in billing3 Dec · Codex');
    assert.deepEqual(options[0].querySelectorAll('.bn-result-mark').map(text), ['invoice'], 'the matched words marked');
    input.dispatch('keydown', { key: 'Enter', target: input });
    await sleep(20);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').map(post => post.sessionId), ['s1'], 'the session opens beside the map');
  } finally { ctx.done(); }
});

test('a commit\'s behaviour card says which agent session it came from, in one line that opens it; nothing when none matches', async () => {
  const ctx = await deepMap();
  try {
    const base = { layered: true, bins: true, mapped: true, repo: 'demo', rev: 1 };
    ctx.view.update({ ...base, questions: [] });
    const origin = (commit, subject) => ({ commit, subject, author: 'Sam Lee', mine: false, at: Date.UTC(2026, 11, 19, 11, 30) });
    const behaviour = commit => ({ commit, changes: [{ key: 'model.py#load', file: 'model.py', symbol: 'load', line: 1, part: 'j0', affects: 13, parts: [{ id: 'j0', name: 'Job 0' }], stages: [], ai: [], decisions: [] }] });
    const words = { message: 'Heads up: the price list reader now stops on a blank list.', question: null };
    ctx.view.update({ ...base, questions: [
      { id: 1, kind: 'behaviour', text: 'One.', place: { part: 'j0' }, detail: { origin: origin('a'.repeat(40), 'Stop on blank prices'), behaviour: behaviour('a'.repeat(40)), words } },
      { id: 2, kind: 'behaviour', text: 'Two.', place: { part: 'j0' }, detail: { origin: origin('b'.repeat(40), 'Tidy'), behaviour: behaviour('b'.repeat(40)), words } }] });
    const asked = () => ctx.posts.filter(post => post.type === 'map/commitSession');
    assert.deepEqual(asked().map(post => post.sha), ['a'.repeat(40), 'b'.repeat(40)], 'asked once per commit while the box shows them');
    ctx.view.receive({ type: 'map/commitSession', req: asked()[0].req, sha: 'a'.repeat(40), session: { sessionId: 'c3', agent: 'claude', rule: 'trailer', prompt: 'Stop the price list reader when the list is blank, please' } });
    ctx.view.receive({ type: 'map/commitSession', req: asked()[1].req, sha: 'b'.repeat(40), session: null });
    const cards = ctx.root.querySelector('.bn-asks').querySelectorAll('.bn-ask');
    assert.equal(text(cards[0].querySelector('.bn-ask-session')), 'Claude Code, asked to “Stop the price list reader when the list is blank, please”');
    assert.equal(cards[1].querySelector('.bn-ask-session'), null, 'no line when no session matches');
    ctx.root.querySelector('.st-bins').dispatch('click', { target: cards[0].querySelector('.bn-ask-session') });
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').map(post => post.sessionId), ['c3']);
    ctx.view.update({ ...base, questions: [] });
    assert.equal(asked().length, 2, 'not asked again');
  } finally { ctx.done(); }
});

test('Agent settings: one quiet line while past sessions are read, none once done; Cursor said to be not read yet', async () => {
  const ctx = await binsMap(2);
  try {
    const shell = ctx.root.querySelector('.st-bins');
    const panel = ctx.root.querySelector('#bn-agents-panel');
    shell.dispatch('click', { target: shell.querySelectorAll('button').find(node => node.dataset.bins === 'agentsToggle') });
    assert.ok(ctx.posts.some(post => post.type === 'map/sessionIndex'), 'its progress asked for when the panel opens');
    ctx.view.receive({ type: 'map/agents', req: ctx.posts.at(-1).req, providers: [] });
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 67, total: 223, enabled: true, cursor: false });
    assert.match(text(panel), /Reading past agent sessions · 67 of 223/);
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 223, total: 223, enabled: true, cursor: true });
    assert.doesNotMatch(text(panel), /Reading past agent sessions/);
    assert.match(text(panel), /Cursor sessions are not read yet\./);
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 0, total: 0, enabled: false, cursor: true });
    assert.doesNotMatch(text(panel), /Cursor sessions/, 'nothing when reading past sessions is off');
  } finally { ctx.done(); }
});

test('a changed notes folder asks in the map whether to move the notes, and the answer goes to Yamori', async () => {
  const ctx = await binsMap(2);
  try {
    const from = '/home/me/ledgerly/.yamori/notes', to = '/home/me/Vault/Yamori/ledgerly';
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', vaultMove: { from, to }, vault: { obsidian: true, where: 'Vault › Yamori › ledgerly', dir: to } });
    const notice = ctx.root.querySelector('.bn-notes-move');
    assert.ok(notice, 'the question shows in the bins map');
    assert.match(text(notice), /Your notes folder changed\. Yamori writes no notes until you choose\./);
    assert.match(text(notice), /Notes are still in \.yamori\/notes in this project\. Move them to Vault › Yamori › ledgerly\?/);
    const button = (what) => notice.querySelectorAll('button').find((node) => node.dataset.bins === what);
    assert.equal(text(button('notesMove')), 'Move notes');
    assert.equal(text(button('notesKeep')), 'Keep where they are');
    const shell = ctx.root.querySelector('.st-bins');
    shell.dispatch('click', { target: button('notesKeep') });
    assert.equal(ctx.posts.at(-1).type, 'keepNotes');
    shell.dispatch('click', { target: button('notesMove') });
    assert.equal(ctx.posts.at(-1).type, 'moveNotes');
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'ledgerly', vault: { obsidian: true, where: 'Vault › Yamori › ledgerly', dir: to } });
    assert.equal(ctx.root.querySelector('.bn-notes-move'), null, 'gone once answered');
  } finally { ctx.done(); }
});

test('the footer: the project name, then each fact after a hairline, the name brighter than the facts', async () => {
  const ctx = await binsMap(2);
  try {
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 223, total: 223, enabled: true, cursor: false });
    const where = ctx.root.querySelector('.bn-status-where');
    assert.ok(where, 'the footer has its own holder');
    assert.ok(!where.classList.contains('bn-where'), "not the 'Where it sits' card's class, whose box would wrap it");
    const items = where.querySelectorAll('span').filter(node => node.parentNode === where);
    assert.deepEqual(items.map(node => node.className), ['bn-status-repo', 'bn-status-idx']);
    assert.deepEqual(items.map(node => text(node)), [text(items[0]), 'Past sessions indexed · 223']);
    const { BINS_STYLE } = require('../src/views/bins-view');
    assert.match(BINS_STYLE, /\.st-bins \.bn-status-where > \* \+ \* \{ margin-left: 9px; padding-left: 9px; border-left: 1px solid var\(--bn-hair\); \}/, 'a hairline and space before each fact');
    assert.match(BINS_STYLE, /\.st-bins \.bn-status-repo \{[^}]*color: var\(--bn-ink\)/, 'the name in ink');
    assert.match(BINS_STYLE, /\.st-bins \.bn-status \{[^}]*color: var\(--bn-muted\)/, 'the facts muted');
    for (const [token, value] of [['--bn-ink', '#e6ebf5'], ['--bn-muted', '#8b94a8'], ['--bn-hair', '#232836']])
      assert.ok(BINS_STYLE.includes(`  ${token}: ${value};`), `${token} is ${value} in obsidian`);
  } finally { ctx.done(); }
});

test('a session Yamori history has no snapshots of opens on what its log says: the request and prompts, files and steps, failed commands, problems; a quiet note that diffs need snapshots', async () => {
  const ctx = await binsMap(3, { stages: 3 });
  try {
    const input = ctx.root.querySelector('.bn-search');
    input.value = 'retries';
    input.dispatch('input', { target: input });
    await sleep(140);
    const asked = ctx.posts.filter(post => post.type === 'map/sessions').at(-1);
    const at = new Date(new Date().getFullYear(), 9, 21, 15, 13).getTime();
    ctx.view.receive({ type: 'map/sessions', req: asked.req, q: 'retries', marks: ['\uE000', '\uE001'], hits: [
      { sessionId: 'old1', agent: 'claude', title: 'Speed up the stage loop retries', ts: at, kind: 'prompt', snippet: 'Speed up the stage loop \uE000retries\uE001', files: [], steps: [] }] });
    input.dispatch('keydown', { key: 'Enter', target: input });
    await sleep(20);
    assert.deepEqual(ctx.posts.filter(post => post.type === 'agentView/versions').map(post => post.sessionId), ['old1']);
    const panel = ctx.root.querySelector('.bn-av-versions');
    assert.match(text(panel), /Reading Yamori history…/, 'waiting for the answer');
    ctx.view.receive({ type: 'map/agentVersions', req: 0, view: { sessionId: 'old1', past: {
      sessionId: 'old1', agent: 'claude', title: 'Speed up the stage loop retries', startedAt: at - 50_000, ts: at,
      request: 'Speed up the stage loop retries', prompts: ['Speed up the stage loop retries', 'Keep the old retry count for paid runs'],
      files: ['orchestrator/runner.py'], edits: [{ file: 'orchestrator/runner.py', edits: 2, added: 12, removed: 3 }],
      steps: [{ id: 'j0/j0s1/0', label: 'Job 0 › Stage 1 · Runs the stage loop' }],
      failed: [{ cmd: 'pytest orchestrator -q', exit: 1 }], problems: ['It said the tests pass; its last test run failed.'], more: { files: 0, failed: 0 } } } });
    const said = text(panel);
    assert.doesNotMatch(said, /has no snapshots of this session\./, 'no dead end');
    assert.match(said, /From its log on this computer/);
    assert.match(said, /File diffs aren’t available for this session: Yamori history has no snapshots of it\./);
    assert.match(said, /What you asked“Speed up the stage loop retries”“Keep the old retry count for paid runs”/);
    assert.match(said, /Files it editedorchestrator\/runner\.py · 2 edits · \+12 −3/);
    assert.match(said, /Steps it changed on the mapJob 0 › Stage 1 · Runs the stage loop/);
    assert.match(said, /Commands that failedpytest orchestrator -q · exit 1/);
    assert.match(said, /Problems found in itIt said the tests pass; its last test run failed\./);
    // Back to the map closes it.
    panel.querySelector('.bn-av-vback').dispatch('click');
    assert.equal(panel.hidden, true);
  } finally { ctx.done(); }
});

test('Yamori’s gecko while past agent sessions are read: it walks to the stage the session worked in, reads there, and glows when the last one is in', async () => {
  const ctx = await deepMap();
  try {
    const layer = ctx.root.querySelector('.bn-yamori');
    const gecko = () => ctx.probe().localGecko();
    assert.equal(gecko(), undefined);
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 2, total: 5, enabled: true, cursor: false, part: 'j0', stage: 'j0s1' });
    const g = gecko();
    assert.ok(g, 'it leaves its button');
    assert.ok(layer.classList.contains('is-out'));
    assert.deepEqual([g.next, g.nextLabel], ['read', 'Reading'], 'it reads on that part');
    assert.match(text(ctx.root.querySelector('.bn-agent-strip')), /Job 0 · Reading past agent sessions · 2 of 5 · working/);
    // The last one in: done.
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 5, total: 5, enabled: true, cursor: false });
    assert.match(text(ctx.root.querySelector('.bn-agent-strip')), /Reading past agent sessions · 5 of 5 · done/);
    // Nothing read (off, or nothing left): no walk.
    ctx.view.receive({ type: 'map/sessionIndex', req: 0, done: 0, total: 0, enabled: true, cursor: false });
    assert.match(text(ctx.root.querySelector('.bn-agent-strip')), /5 of 5 · done/, 'no new job');
  } finally { ctx.done(); }
});

test('Yamori’s gecko at an AI CLI wording job (map/activity from core cheapAskFor): it walks to the job’s stage while the words are written', async () => {
  const ctx = await deepMap();
  try {
    await ctx.probe().enter('job:j0', { animate: false });
    const gecko = () => ctx.probe().localGecko();
    ctx.view.receive({ type: 'map/activity', req: 0, activity: { kind: 'wording', state: 'working', word: 'Drafting', where: 'Job 0 › Stage 1', target: 'How it works, in plain words', attempt: 1, steps: [], places: [{ part: 'j0', stage: 'j0s1', position: -1, symbol: '' }] } });
    assert.ok(gecko(), 'out at the job');
    assert.match(text(ctx.root.querySelector('.bn-agent-strip')), /Job 0 › Stage 1 · How it works, in plain words · working/);
    ctx.view.receive({ type: 'map/activity', req: 0, activity: { kind: 'wording', state: 'done', word: 'Done', where: 'Job 0 › Stage 1', target: 'How it works, in plain words', attempt: 1, steps: [], places: [{ part: 'j0', stage: 'j0s1', position: -1, symbol: '' }] } });
    assert.match(text(ctx.root.querySelector('.bn-agent-strip')), /· done/);
  } finally { ctx.done(); }
});

// --- Who is working, and where: agents in two or more checkouts at once (views/bins-worktrees.js) ---
const worktree = (name, over = {}) => ({ name, branch: 'feat/' + name, base: 'main', commits: 1, files: [], changed: 1, uncommitted: 0, stages: [], places: [], sessions: [], lastAt: Date.now() - 120_000, ...over });
const PLACE0 = { part: 'j0', stage: 'j0s0' }, PLACE1 = { part: 'j1', stage: 'j1s1' };
// "cheaper" is on Job 0 and "students" on Job 1; `both` puts students on Job 0 as well.
const features = (over = {}, both = false) => ({ type: 'map/worktrees', tag: 't1', total: 5, base: 'main', worktrees: [
  worktree('cheaper', { who: { agent: 'claude', state: 'working' }, files: ['j0.py'], stages: [PLACE0], places: [{ file: 'j0.py', at: [PLACE0] }] }),
  worktree('students', { who: { agent: 'codex', state: 'failed' }, files: both ? ['j0.py', 'j1.py'] : ['j1.py'], stages: both ? [PLACE0, PLACE1] : [PLACE1],
    places: [...(both ? [{ file: 'j0.py', at: [PLACE0] }] : []), { file: 'j1.py', at: [PLACE1] }], sessions: [{ id: 'c1', agent: 'codex', state: 'done' }], asked: 'Student price' }),
], overlaps: both ? [{ file: 'j0.py', worktrees: ['cheaper', 'students'], stages: [PLACE0] }] : [], ...over });
const merging = clean => ({ merges: [{ worktrees: ['cheaper', 'students'], clean, files: clean ? [] : ['j0.py'] }] });
const lastPost = (ctx, type, name) => ctx.posts.filter(post => post.type === type && (!name || post.name === name)).at(-1);
const press = (ctx, action, match = () => true) => {
  const shell = ctx.root.querySelector('.st-bins'), target = shell.querySelectorAll('button').find(node => node.dataset.bins === action && match(node));
  assert.ok(target, action + ' is there');
  shell.dispatch('click', { target });
  return target;
};
async function worktreeMap(message = features(), made = binsMap(3)) {
  const ctx = await made;
  ctx.view.receive({ ...message, req: lastPost(ctx, 'map/worktrees').req });
  await sleep(10);
  const shell = ctx.root.querySelector('.st-bins');
  return { ...ctx, shell, probe: () => ctx.view.binsProbe(), bin: key => ctx.bins().find(node => node.dataset.bin === key), panel: ctx.root.querySelector('.bn-wt-panel'), bar: ctx.root.querySelector('.bn-wt-bar'),
    line: () => ctx.root.querySelectorAll('.bn-wt-feature').map(text), names: key => ctx.bins().find(node => node.dataset.bin === key).querySelectorAll('.bn-wt-names').map(text),
    click: key => shell.dispatch('click', { target: ctx.bins().find(node => node.dataset.bin === key) }),
    say: (name, rows, words, account = { lines: [], plain: true, writes: words ? 'untrusted' : 'asked' }) => ctx.view.receive({ type: 'map/worktreeChanges', status: 'read', name, asked: rows.length, writes: words ? 'done' : 'asked', changes: rows.map(row => ({ ...row })), ...(words ? { words } : {}), account, req: lastPost(ctx, 'map/worktreeChanges', name).req }) };
}
// What the map reads of a feature's changes (core stages/worktree-changes.ts): `words` is the project's own sentence.
const PRICE = { key: 'j0.py#price', file: 'j0.py', symbol: 'price', line: 4, part: 'j0', stage: 'j0s0', partName: 'Job 0', stageName: 'Stage 0', step: true, words: 'Works out the price', affects: 3, ai: [] };
const TIDY = { ...PRICE, key: 'j0.py#tidy_up', symbol: 'tidy_up', line: 9, words: undefined, step: undefined, affects: 1 };
const RECEIPT = { ...PRICE, key: 'j1.py#receipt', file: 'j1.py', symbol: 'receipt', part: 'j1', stage: 'j1s1', partName: 'Job 1', stageName: 'Stage 1', words: 'Writes the receipt' };
const HELPER = { key: 'x.py#is_student', file: 'x.py', symbol: 'is_student', line: 1, added: true, affects: 0, ai: [] };
// The words this screen does not use, in what is read or said aloud on it.
const FOOT = 'Codex’s session: what it was asked and what it changed';
const AVOID = /everything it did|overlap|won.t merge|as it will be|changed in a worktree|what changed|all of them together|the project now|nothing on record|worktree/i;
function plainWords(ctx, state) {
  const parts = ['.bn-wt-line', '.bn-wt-bar', '.bn-wt-panel', '.bn-binlist', '.bn-canvas-key', '.bn-status', '.bn-top'].map(name => ctx.root.querySelector(name)).filter(Boolean);
  const said = parts.flatMap(part => [part, ...part.querySelectorAll('*')].flatMap(node => [node.attributes?.title, node.title, node.attributes?.['aria-label']])).filter(value => typeof value === 'string');
  for (const words of [...parts.map(text), ...said]) assert.doesNotMatch(words, AVOID, state);
}

test('who is working: one checkout is just the project, with nothing added to the map', async () => {
  const ctx = await worktreeMap(features({ worktrees: [{ ...features().worktrees[0], main: true, branch: 'main' }] }));
  try {
    assert.equal(ctx.root.querySelector('.bn-wt-line').hidden, true);
    assert.deepEqual([ctx.panel.hidden, ctx.bar.hidden], [true, true]);
    assert.equal(ctx.root.querySelectorAll('.bn-wt-names').length, 0);
    assert.ok(!ctx.posts.some(post => post.type === 'map/worktreeChanges'), 'nothing is asked for');
    ctx.click('job:j0');
    await until(() => ctx.probe().path.length === 1);
  } finally { ctx.done(); }
});

test('who is working: two features are two rows, each with its agent’s gecko, its name and how it stands; the part carries the name', async () => {
  const ctx = await worktreeMap();
  try {
    assert.equal(ctx.root.querySelector('.bn-wt-line').hidden, false);
    assert.equal(ctx.root.querySelector('.bn-wt-line').attributes['aria-label'], 'Everyone’s work');
    assert.deepEqual(ctx.line(), ['cheaper · still working', 'students · tests failed'], 'no part and no brand on the line');
    // The gecko is the chat's and the footer's: each agent its own, and its name for who cannot see it.
    const rows = ctx.root.querySelectorAll('.bn-wt-feature');
    const geckos = rows.map(node => node.querySelector('.bn-av-icon').style.backgroundImage);
    assert.ok(geckos.every(Boolean) && geckos[0] !== geckos[1], 'Claude’s is not Codex’s');
    assert.deepEqual(rows.map(node => node.children[0].className), ['bn-av-icon', 'bn-av-icon'], 'with the name, before it');
    assert.deepEqual(rows.map(node => [node.attributes['aria-label'], node.attributes.title || node.title]), [['cheaper, Claude, still working', 'Claude · still working'], ['students, Codex, tests failed', 'Codex · tests failed']]);
    assert.deepEqual(['job:j0', 'job:j1', 'job:j2'].map(ctx.names), [['cheaper'], ['students'], []]);
    assert.match(ctx.bin('job:j0').attributes['aria-label'], /cheaper is changing this/);
    // The name is all: no pill, no second border, no count, no legend of it.
    for (const key of ['job:j0', 'job:j1']) assert.doesNotMatch(ctx.bin(key).className, /br-mark|bn-wt|br-dim/);
    assert.equal(text(ctx.root.querySelector('.bn-canvas-key')), 'AI call insideRuleChanged on this branch');
    assert.equal(ctx.panel.hidden, true, 'no card until something is opened');
    // A button of this screen stays words under the pointer: the page's own hover fill is taken off.
    const css = require('../src/views/bins-worktrees').BINS_WORKTREES_STYLE;
    assert.match(css, /button:is\(\.bn-wt-names, \.bn-wt-back, \.bn-wt-link\):hover:not\(:disabled\) \{ background: none;/);
    assert.ok(!ctx.posts.some(post => /worktree(Words|Thread|Review|Plan)/.test(post.type)), 'no model, no conversation');
    plainWords(ctx, 'two features');
  } finally { ctx.done(); }
});

test('who is working: every feature at work is in the line, what waits for you first; the main checkout by its branch', async () => {
  const at = (n, state) => worktree('f' + n, { who: { agent: 'grok', state }, stages: [PLACE1], places: [{ file: 'j1.py', at: [PLACE1] }], files: ['j1.py'] });
  const ctx = await worktreeMap(features({ worktrees: [worktree('shop', { main: true, branch: 'main', who: { agent: 'claude', state: 'working' }, files: ['j0.py'], places: [{ file: 'j0.py', at: [PLACE0, PLACE1] }] }), at(1, 'done'), at(2, 'waiting'), at(3, 'working'), at(4, 'working')] }));
  try {
    // j0.py holds steps of two parts: until the map has read which one is changed, neither is named.
    assert.deepEqual(ctx.names('job:j0'), []);
    assert.deepEqual(ctx.line(), ['f2 · waiting for you', 'main · still working', 'f3 · still working', 'f4 · still working', 'f1 · done']);
    ctx.say('shop', [PRICE]);
    assert.deepEqual(ctx.names('job:j0'), ['main']);
    assert.deepEqual(ctx.names('job:j1'), ['f2, f3, f4 and f1']);
    ctx.click('job:j1');
    assert.match(text(ctx.panel), /^f2, f3, f4 and f1 are changing Job 1×/);
    plainWords(ctx, 'five features');
  } finally { ctx.done(); }
});

test('who is working: a checkout nobody is on, or whose work ended days ago, is not on the line or the map; the search still finds it', async () => {
  const DAY = 24 * 60 * 60_000, on0 = { stages: [PLACE0], places: [{ file: 'j0.py', at: [PLACE0] }], files: ['j0.py'], sessions: [{ id: 'o1', agent: 'claude', state: 'done' }] };
  const [cheaper, students] = features().worktrees;
  const ctx = await worktreeMap(features({ worktrees: [worktree('old-idea', { ...on0, who: { agent: 'claude', state: 'done' }, lastAt: Date.now() - 6 * DAY }), worktree('asked-long-ago', { ...on0, who: { agent: 'claude', state: 'waiting' }, lastAt: Date.now() - 2 * DAY }),
    worktree('only-a-folder', on0), cheaper, { ...students, lastAt: Date.now() - DAY / 3 }, { ...students, name: 'yesterday', lastAt: Date.now() - DAY * .6 }] }));
  try {
    assert.deepEqual(ctx.line(), ['cheaper · still working', 'students · tests failed']);
    assert.deepEqual(ctx.names('job:j0'), ['cheaper']);
    assert.deepEqual([...new Set(ctx.posts.filter(post => post.type === 'map/worktreeChanges').map(post => post.name))], ['cheaper', 'students'], 'nor is it read');
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'old-idea';
    search.dispatch('input');
    await until(() => /old-idea/.test(text(ctx.root.querySelector('.bn-results'))));
    press(ctx, 'hit', node => node.className.includes('kind-worktree'));
    await sleep(5);
    assert.equal(text(ctx.bar), 'Showing old-ideaThe project');
    ctx.say('old-idea', [PRICE], { 'j0.py#price': { now: 'A year is free.' } });
    assert.match(text(ctx.panel), /^old-ideaClaude · done×How it changesChatJob 0Now A year is free\.cheaper is changing this too\./);
    assert.deepEqual([ctx.line().length, ctx.names('job:j0')], [2, ['cheaper and old-idea']], 'named while it is shown, and still not on the line');
    press(ctx, 'worktreeClose', node => node.className.includes('bn-wt-back'));
    assert.deepEqual(ctx.names('job:j0'), ['cheaper']);
  } finally { ctx.done(); }
  // Why each is there is said before them: at work now, or stopped earlier.
  const both = await worktreeMap(features({ worktrees: [{ ...students, lastAt: Date.now() }, cheaper] }));
  try { assert.equal(text(both.root.querySelector('.bn-wt-row')), 'Nowcheaper · still workingEarlier todaystudents · tests failed'); } finally { both.done(); }
  // One feature beside a quiet project is still news.
  const one = await worktreeMap(features({ worktrees: [cheaper, worktree('only-a-folder', on0)] }));
  try { assert.deepEqual(one.line(), ['cheaper · still working']); } finally { one.done(); }
});

test('who is working: the line is one row; what does not fit waits behind how many there are', async () => {
  const at = (n, state = 'working') => worktree('f' + n, { who: { agent: 'grok', state } });
  const ctx = await worktreeMap(features({ worktrees: [at(1), at(2), at(3), at(4)] }));
  try {
    const WHEN = new Date(Date.now() - 120_000).getDate() === new Date().getDate() ? 'Earlier today' : 'Earlier';
    const row = ctx.root.querySelector('.bn-wt-row'), more = ctx.root.querySelector('.bn-wt-others'), list = ctx.root.querySelector('.bn-wt-list');
    const seen = () => row.children.filter(node => !node.hidden).map(node => node.dataset.name || text(node));
    assert.deepEqual([seen(), more.hidden, list.hidden], [['Now', 'f1', 'f2', 'f3', 'f4'], true, true], 'they fit: no control');
    // 370 wide; a feature takes 100, and so do the words before them (and 6 between).
    row.clientWidth = 370;
    const measured = () => { for (const node of row.children) node.scrollWidth = 100; };
    const make = row.replaceChildren.bind(row);
    row.replaceChildren = (...nodes) => { make(...nodes); measured(); };
    ctx.view.receive({ ...features({ tag: 't2', worktrees: [at(1), at(2), at(3), at(4, 'done')] }), req: lastPost(ctx, 'map/worktrees').req });
    assert.deepEqual([seen(), more.hidden, text(more), more.attributes['aria-expanded']], [['Now', 'f1', 'f2'], false, '2 more', 'false']);
    press(ctx, 'worktreeOthers');
    assert.deepEqual([list.hidden, list.children.map(text), more.attributes['aria-expanded']], [false, ['Now', 'f3 · still working', WHEN, 'f4 · done'], 'true']);
    ctx.root.querySelector('.bn-wt-line').dispatch('keydown', { key: 'Escape', target: more });
    assert.deepEqual([list.hidden, more.attributes['aria-expanded']], [true, 'false']);
    // Opened from there, it comes into the row.
    press(ctx, 'worktreeOthers');
    press(ctx, 'worktreeOpen', node => list.contains(node) && node.dataset.name === 'f4');
    assert.deepEqual([text(ctx.bar), seen(), text(more), list.hidden], ['Showing f4The project', [WHEN, 'f4'], '3 more', true]);
    assert.match(require('../src/views/bins-worktrees').BINS_WORKTREES_STYLE, /\.bn-wt-row \.bn-wt-feature \{[^}]*white-space: nowrap/);
    plainWords(ctx, 'more than fit');
  } finally { ctx.done(); }
});

test('who is working: a feature clicked shows its work, each changed step in what it does now; The project brings it back', async () => {
  const ctx = await worktreeMap();
  try {
    ctx.say('cheaper', [PRICE, TIDY, HELPER]);
    assert.ok(!lastPost(ctx, 'map/worktreeWords'), 'no sentence is asked for before it is opened');
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    assert.deepEqual([ctx.bar.hidden, text(ctx.bar)], [false, 'Showing cheaperThe project']);
    assert.equal(ctx.root.querySelectorAll('.bn-wt-feature').find(node => node.dataset.name === 'cheaper').attributes['aria-pressed'], 'true');
    assert.deepEqual(['job:j0', 'job:j1', 'job:j2'].map(key => /br-dim/.test(ctx.bin(key).className)), [false, true, true], 'the rest is quieter, and still there');
    assert.ok(ctx.panel.querySelector('.bn-wt-sub').querySelector('.bn-av-icon'), 'the same gecko under its name');
    // Until its sentence is written: which step it is, not that this is what it does now.
    assert.equal(text(ctx.panel), 'cheaperClaude · still working×How it changesChatReading how it changes the system…Job 0 cheaper is changing this step: “Works out the price”.');
    plainWords(ctx, 'a feature, not worded');
    const asked = lastPost(ctx, 'map/worktreeWords');
    assert.equal(asked.name, 'cheaper');
    ctx.view.receive({ type: 'map/worktreeWords', status: 'written', name: 'cheaper', req: asked.req, words: { 'j0.py#price': { was: 'A year gets 10% off', now: 'A year gets 20% off.' }, 'j0.py#tidy_up': { same: true }, 'x.py#is_student': { now: 'Tells a student by their mail address.' } } });
    // A changed step: what it did, and what it does now. A new one only says what it does.
    const FACTS = 'Job 0Did A year gets 10% offNow A year gets 20% off.';
    assert.equal(text(ctx.panel), 'cheaperClaude · still working×How it changesChatReading how it changes the system…' + FACTS, 'a step that was only tidied is not listed');
    // The account comes before them, its first two sentences: the change as a whole.
    const whole = lastPost(ctx, 'map/worktreeAccount');
    assert.equal(whole.name, 'cheaper');
    ctx.view.receive({ type: 'map/worktreeAccount', status: 'written', name: 'cheaper', req: whole.req, account: { writes: 'done', lines: [{ text: 'A year costs 20% less.', part: 'j0' }, { text: 'A student is known by their mail address.', off: true }, { text: 'A third thing.', part: 'j0' }, { text: 'A letter says so.', off: true }] } });
    assert.equal(text(ctx.panel), 'cheaperClaude · still working×How it changesChatA year costs 20% less.A student is known by their mail address.' + FACTS + 'Not on the map yetA letter says so.', 'what is on no part is told in the account’s words, not step by step');
    // Nothing to send, approve or merge, and no files.
    assert.deepEqual(ctx.panel.querySelectorAll('button').map(text), ['×', 'How it changes', 'Chat', 'Job 0', 'Did A year gets 10% offNow A year gets 20% off.']);
    assert.doesNotMatch(text(ctx.panel), /\.py/);
    press(ctx, 'worktreeClose', node => node.className.includes('bn-wt-back'));
    assert.deepEqual([ctx.bar.hidden, ctx.panel.hidden], [true, true]);
    assert.ok(!ctx.bins().some(node => /br-dim/.test(node.className)));
    // The same row twice, and Esc, go back as well.
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    press(ctx, 'worktreeOpen', node => node.className.includes('bn-wt-feature') && node.dataset.name === 'students');
    assert.equal(ctx.panel.hidden, true);
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    ctx.shell.dispatch('keydown', { key: 'Escape', target: ctx.bin('job:j2') });
    assert.equal(ctx.panel.hidden, true);
  } finally { ctx.done(); }
});

test('who is working: a step on the map says what it does in the feature shown, and the project’s own sentence otherwise', async () => {
  const ctx = await worktreeMap(features(), deepMap());
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const first = ctx.bins()[0], key = first.dataset.bin, { item } = ctx.probe().frame.layout.kids.find(kid => kid.item.key === key), own = text(first.querySelector('.bn-title'));
    ctx.say('cheaper', [{ ...PRICE, key: 'k', file: item.file, symbol: item.symbol, words: own }]);
    assert.deepEqual([text(ctx.bin(key).querySelector('.bn-title')), ctx.names(key).join()], [own, 'cheaper'], 'the project: its own words, and who is changing it');
    // Its name on the box: the map is where the feature is, and stays there.
    press(ctx, 'worktreeOpen', node => node.className.includes('bn-wt-names') && node.dataset.name === 'cheaper');
    assert.equal(text(ctx.bin(key).querySelector('.bn-title')), 'cheaper is changing this');
    ctx.view.receive({ type: 'map/worktreeWords', status: 'written', name: 'cheaper', req: lastPost(ctx, 'map/worktreeWords').req, words: { k: { now: 'A year gets 20% off.' } } });
    assert.equal(text(ctx.bin(key).querySelector('.bn-title')), 'A year gets 20% off.');
    assert.match(ctx.bin(key).attributes['aria-label'], /A year gets 20% off\./);
    press(ctx, 'worktreeClose', node => node.className.includes('bn-close'));
    assert.equal(text(ctx.bin(key).querySelector('.bn-title')), own);
  } finally { ctx.done(); }
});

for (const [clean, line] of [[true, 'These two can be merged.'], [false, 'Git cannot merge these two yet.']])
  test('who is working: two on one part: both names on it, what the step does in each, and git’s answer: ' + line, async () => {
    const ctx = await worktreeMap(features(merging(clean), true));
    try {
      assert.deepEqual(['job:j0', 'job:j1'].map(ctx.names), [['cheaper and students'], ['students']]);
      ctx.say('cheaper', [PRICE], { 'j0.py#price': { now: 'A year gets 20% off.' } });
      ctx.say('students', [PRICE, RECEIPT], { 'j0.py#price': { now: 'Students get 15% off.' }, 'j1.py#receipt': { now: 'Says who paid.' } });
      ctx.click('job:j0');
      assert.equal(text(ctx.panel), 'Both are changing Job 0×cheaperA year gets 20% off.studentsStudents get 15% off.' + line);
      assert.deepEqual([ctx.bar.hidden, ctx.probe().path.length], [true, 0], 'the map stays the project');
      assert.ok(!ctx.posts.some(post => post.type === 'map/worktreeThread'), 'the conversation is one feature’s');
      plainWords(ctx, 'two on one part');
      // From the card to one of them, which says who else is there; and from there back to the two.
      press(ctx, 'worktreeOpen', node => node.className.includes('bn-wt-link') && node.dataset.name === 'students');
      assert.equal(text(ctx.panel), 'studentsCodex · tests failed×How it changesChatJob 0Now Students get 15% off.cheaper is changing this too. ' + line + 'Job 1Now Says who paid.');
      plainWords(ctx, 'one of the two');
      press(ctx, 'worktreeMeet', node => node.className.includes('bn-wt-link'));
      assert.match(text(ctx.panel), /^Both are changing Job 0/);
      // The part again goes inside it, as it does with nobody there.
      ctx.click('job:j0');
      await until(() => ctx.probe().path.length === 1);
    } finally { ctx.done(); }
  });

test('who is working: when they change different steps of a part, each one’s own; with no answer from git, nothing is said of merging', async () => {
  const ctx = await worktreeMap(features({}, true));
  try {
    ctx.say('cheaper', [PRICE], { 'j0.py#price': { now: 'A year gets 20% off.' } });
    ctx.say('students', [{ ...TIDY, key: 'j0.py#total', symbol: 'total' }]);
    ctx.click('job:j0');
    assert.equal(text(ctx.panel), 'Both are changing Job 0×cheaperA year gets 20% off.studentsstudents is changing this');
    // They no longer meet: the card goes, and the map is the project.
    ctx.view.receive({ ...features({ tag: 't2' }), req: lastPost(ctx, 'map/worktrees').req });
    assert.equal(ctx.panel.hidden, true);
    assert.deepEqual(ctx.names('job:j0'), ['cheaper']);
  } finally { ctx.done(); }
});

test('who is working: a folder that is not trusted never asks for a sentence, and a failed one leaves which step it changes', async () => {
  const ctx = await worktreeMap();
  try {
    ctx.view.receive({ type: 'map/worktreeChanges', status: 'read', name: 'cheaper', asked: 1, writes: 'untrusted', changes: [{ ...PRICE }], req: lastPost(ctx, 'map/worktreeChanges', 'cheaper').req });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    assert.ok(!lastPost(ctx, 'map/worktreeWords') && !lastPost(ctx, 'map/worktreeAccount'));
    ctx.say('students', [RECEIPT]);
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    ctx.view.receive({ type: 'map/worktreeWords', status: 'failed', name: 'students', req: lastPost(ctx, 'map/worktreeWords').req });
    ctx.view.receive({ type: 'map/worktreeAccount', status: 'failed', name: 'students', req: lastPost(ctx, 'map/worktreeAccount').req });
    assert.match(text(ctx.panel), /Job 1 students is changing this step: “Writes the receipt”\.$/);
  } finally { ctx.done(); }
});

test('who is working: changes that are not on the map: the card says so once, and still how the system changes', async () => {
  const ctx = await worktreeMap(features({ worktrees: [...features().worktrees, worktree('papers', { who: { agent: 'claude', state: 'done' }, files: ['docs/a.md', 'docs/b.md', 'c.md'], changed: 3 })] }));
  try {
    const card = () => text(ctx.panel.querySelector('.bn-wt-note')), again = name => press(ctx, 'worktreeOpen', node => node.dataset.name === name);
    const OFF = 'What it is changing is not on the map yet.';
    again('students');
    assert.equal(card(), 'Reading how it changes the system…Job 1students is changing this part.');
    const off = { ...features({ tag: 't2', worktrees: [features().worktrees[0], { ...features().worktrees[1], places: [], stages: [] }] }) };
    ctx.view.receive({ ...off, req: lastPost(ctx, 'map/worktrees').req });
    // What the commits say stands until the account is written.
    const CARD = { ...HELPER, key: 'y.py#card', symbol: 'card', added: undefined }, MORE = { ...CARD, key: 'y.py#more', symbol: 'more' };
    ctx.say('students', [HELPER, CARD, MORE], undefined, { plain: true, writes: 'asked', lines: [{ text: 'Students pay less.' }] });
    assert.equal(card(), 'Students pay less.Reading how it changes the system…' + OFF);
    const lines = ['A student pays 15% less.', 'The receipt says why it costs less.', 'Two prices never add up.', 'A teacher pays the full price.'];
    ctx.view.receive({ type: 'map/worktreeAccount', status: 'written', name: 'students', req: lastPost(ctx, 'map/worktreeAccount').req, account: { writes: 'done', lines: lines.map(line => ({ text: line, off: true })) } });
    // The account, all of it, and that is all: the changed steps are the inside of the program.
    const TOLD = lines.slice(0, 2).join('') + OFF + lines.slice(2).join('');
    assert.equal(card(), TOLD);
    ctx.say('students', [HELPER, CARD, MORE], { 'x.py#is_student': { now: 'Tells a student by their mail address.' } }, { writes: 'done', lines: lines.map(line => ({ text: line, off: true })) });
    assert.equal(card(), TOLD);
    // No part is made up, and there is nothing to press that would open nothing.
    assert.deepEqual([ctx.panel.querySelectorAll('.bn-wt-part').length, ctx.panel.querySelector('.bn-wt-note').querySelectorAll('button').length], [0, 0]);
    // A feature that only writes documents.
    ctx.view.receive({ type: 'map/worktrees', ...features({ tag: 't3', worktrees: [features().worktrees[0], worktree('papers', { who: { agent: 'claude', state: 'done' }, files: ['docs/a.md', 'docs/b.md', 'c.md'], changed: 3 })] }), req: lastPost(ctx, 'map/worktrees').req });
    again('papers');
    ctx.say('papers', [], {}, { lines: [], quiet: true, writes: 'done' });
    assert.equal(card(), 'It does the same as before.');
    plainWords(ctx, 'not on the map');
  } finally { ctx.done(); }
});

test('who is working: the note never falls back to a file’s name, whatever could not be read or written', async () => {
  const files = ['src/store.ts', 'src/worktree-thread.ts', 'docs/live-alerts.md'];
  const ctx = await worktreeMap(features({ worktrees: [features().worktrees[0], worktree('papers', { who: { agent: 'claude', state: 'done' }, files, changed: 3 })] }));
  try {
    const note = () => ctx.panel.querySelector('.bn-wt-note');
    const clean = state => { for (const words of [text(note()), ...note().querySelectorAll('*').map(node => node.attributes?.title || node.title || '')]) assert.doesNotMatch(words, /[Ss]tore|worktree-thread|live-alerts|\.(ts|md)\b|It changes |is_student|\d+ steps?/, state); };
    const OFF = 'What it is changing is not on the map yet.', NONE = 'How it changes the system is not known yet.', WAIT = 'Reading how it changes the system…';
    const answer = message => ctx.view.receive({ type: 'map/worktreeChanges', name: 'papers', ...message, req: lastPost(ctx, 'map/worktreeChanges', 'papers').req });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'papers');
    assert.equal(text(note()), WAIT);
    // Right after a start the project's own code is still being read: that is no answer, and it asks again.
    answer({ status: 'later' });
    assert.equal(text(note()), WAIT);
    const row = { ...HELPER, file: files[0] };
    const states = {
      'the model is asked': [{ status: 'read', changes: [row], writes: 'asked', account: { lines: [], plain: true, writes: 'asked' } }, WAIT + OFF],
      'the folder is not trusted': [{ status: 'read', changes: [row], writes: 'untrusted', account: { lines: [], plain: true, writes: 'untrusted' } }, OFF + NONE],
      'nothing but files is known': [{ status: 'read', changes: [], writes: 'done', account: { lines: [], plain: true, writes: 'untrusted' } }, OFF + NONE],
      'it cannot be read': [{ status: 'missing' }, OFF + NONE],
    };
    for (const [state, [message, said]] of Object.entries(states)) { answer(message); assert.equal(text(note()), said, state); clean(state); }
    // The model's answer was no good.
    answer(states['the model is asked'][0]);
    ctx.view.receive({ type: 'map/worktreeAccount', status: 'failed', name: 'papers', req: lastPost(ctx, 'map/worktreeAccount').req });
    assert.equal(text(note()), OFF + NONE);
    clean('it failed');
  } finally { ctx.done(); }
});

test('who is working: how it changes is a sentence or two, then each part with the steps that change what it does', async () => {
  const ctx = await worktreeMap();
  try {
    const at = (key, part, over) => ({ ...PRICE, part, partName: part, key, symbol: key, ...over }), said = (words, part) => ({ text: words, ...(part ? { part } : { off: true }) });
    const many = Array.from({ length: 14 }, (_, n) => at('m' + n, 'j0'));
    ctx.say('cheaper', [at('e', 'j2'), at('later', 'j0', { words: 'Counts the seats.' }), ...many, at('fresh', 'j0', { added: true, words: 'Sends a letter' }), at('inside', 'j0'), at('alone', 'j1'), at('home', 'j0', { step: undefined }), at('type', 'j0', { detail: true }), HELPER],
      { e: { was: 'Does e.', now: 'Does e.' }, type: { now: 'Names a type.' }, home: { now: 'Helps out.' }, inside: { was: 'Reads one line.', now: 'Reads two lines.', inner: true }, alone: { now: 'Counts lines.', inner: true }, ...Object.fromEntries(many.map(row => [row.key, { was: 'Did ' + row.key + '.', now: 'Does ' + row.key + '.' }])) },
      { writes: 'done', lines: [said('Does x.'), said('Does b.', 'j0'), said('Does y.'), said('Does c.', 'j0')] });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    const note = () => ctx.panel.querySelector('.bn-wt-note');
    const list = () => note().querySelectorAll('section').map(node => [text(node.querySelector('h4')), node.querySelectorAll('li').map(text)]);
    assert.equal(text(note().children[0]), 'Does x.Does b.');
    // All of them, with nothing to press for the rest. One with no sentence yet comes last, and says so.
    assert.deepEqual(list().filter(([name]) => name !== 'Job 1'), [
      ['Job 0', [...many.map(({ key }) => `Did Did ${key}.Now Does ${key}.`), 'New Sends a letter', 'Now Helps out.', ' cheaper is changing this step: “Counts the seats”.']],
      ['Job 2', ['Now Does e.']], ['Not on the map yet', ['Does y.']]]);
    assert.doesNotMatch(text(note()), /Reads two lines|Counts lines/, 'one that only supports another change stays out');
    assert.deepEqual(list().find(([name]) => name === 'Job 1'), ['Job 1', []]);
    assert.match(text(note()), /Job 1Only how it works inside changes here\./);
    assert.ok(!note().querySelectorAll('button').some(node => node.dataset.bins === 'worktreeMore'));
    // Only a step the map has can be pressed.
    assert.deepEqual(note().querySelectorAll('li').filter(node => !node.querySelector('button')).map(text), ['Now Helps out.', 'Does y.']);
    // The card is drawn anew while you read: you stay where you were.
    note().scrollTop = 120;
    ctx.view.receive(talked([message(1, 'said', 'codex', 'Codex', 'Done.')], { name: 'cheaper' }));
    assert.equal(note().scrollTop, 120);
    plainWords(ctx, 'the list');
  } finally { ctx.done(); }
});

test('who is working: a step in the card opens that step on the map, with how it works, and the way back; a part opens the part', async () => {
  const ctx = await worktreeMap(features(), deepMap());
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const { item } = ctx.probe().frame.layout.kids.find(kid => kid.item.kind === 'step');
    const row = { ...PRICE, key: 'k', file: item.file, symbol: item.symbol };
    ctx.say('cheaper', [row, { ...row, key: 'gone', symbol: 'no_longer_there' }], { k: { was: 'A year gets 10% off.', now: 'A year gets 20% off.' }, gone: { now: 'Is gone.' } }, { writes: 'done', lines: [] });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    const at = () => ctx.probe().path, how = ctx.root.querySelector('.bn-ai-panel');
    press(ctx, 'worktreePlace', node => node.dataset.part === 'j0');
    await until(() => at().join() === 'job:j0');
    // No AI, model or rule in it to follow: its own page is how it works.
    const step = () => press(ctx, 'worktreeStep', node => node.dataset.symbol === item.symbol);
    step();
    await until(() => at().join() === ['job:j0', 'stage:j0s0', item.key].join());
    await sleep(20);
    assert.ok(!lastPost(ctx, 'map/process'));
    // With something to follow, that opens beside the map, over the card.
    ctx.view.receive({ type: 'map/logic', req: lastPost(ctx, 'map/logic').req, parts: {}, stages: {}, steps: { [item.file + '#' + item.symbol]: { ai: 0, ml: 0, rules: 2 } }, total: {} });
    step();
    await until(() => lastPost(ctx, 'map/process'));
    assert.deepEqual([at().at(-1), lastPost(ctx, 'map/process').file, lastPost(ctx, 'map/process').symbol], [item.key, item.file, item.symbol]);
    assert.match(text(how), /← cheaper.*How it works/);
    assert.equal(ctx.panel.hidden, false, 'the card is still there, under it');
    press(ctx, 'aiBack');
    assert.deepEqual([how.hidden, ctx.panel.hidden, text(ctx.bar)], [true, false, 'Showing cheaperThe project']);
    // Another feature, or the project, is not shown under a step of this one.
    step();
    await until(() => !how.hidden);
    press(ctx, 'worktreeClose', node => node.className.includes('bn-wt-back'));
    assert.deepEqual([how.hidden, ctx.panel.hidden], [true, true]);
    // A step the map no longer has: its stage, and nothing opens over the card.
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    press(ctx, 'worktreeStep', node => node.dataset.symbol === 'no_longer_there');
    await until(() => at().join() === 'job:j0,stage:j0s0');
    await sleep(20);
    assert.equal(how.hidden, true);
    // Nothing is sent to an agent or written: it only asks the map.
    assert.ok(!ctx.posts.some(post => /describeStep|agentView\/send|orca/i.test(post.type)));
    plainWords(ctx, 'a step opened');
  } finally { ctx.done(); }
});

test('who is working: opening a feature takes the map out of the step it was in; its name on a box, and the card’s ×, do not', async () => {
  const ctx = await worktreeMap(features({}, true), deepMap());
  try {
    await ctx.probe().enter('stage:j0s0', { animate: false });
    const { item } = ctx.probe().frame.layout.kids.find(kid => kid.item.kind === 'step'), at = () => ctx.probe().path.length;
    ctx.say('cheaper', [{ ...PRICE, key: 'k', file: item.file, symbol: item.symbol }], { k: { now: 'A year gets 20% off.' } });
    ctx.say('students', [], {});
    const row = name => press(ctx, 'worktreeOpen', node => node.className.includes('bn-wt-feature') && node.dataset.name === name);
    row('cheaper');
    assert.equal(at(), 0, 'from inside a part: the project');
    const step = async () => { press(ctx, 'worktreeStep'); await until(() => at() === 3); await sleep(20); };
    await step();
    row('students');
    assert.deepEqual([at(), text(ctx.bar), ctx.bins().some(node => node.dataset.bin === 'job:j0')], [0, 'Showing studentsThe project', true]);
    assert.equal(ctx.root.ownerDocument?.activeElement?.id ?? 'bn-wt-heading', 'bn-wt-heading');
    // On its way to a step when another is opened: it does not get there.
    row('cheaper');
    press(ctx, 'worktreeStep');
    row('students');
    await sleep(80);
    assert.equal(at(), 0);
    // The search does the same.
    row('cheaper');
    await step();
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'students';
    search.dispatch('input');
    await until(() => /students/.test(text(ctx.root.querySelector('.bn-results'))));
    press(ctx, 'hit', node => node.className.includes('kind-worktree'));
    await sleep(5);
    assert.deepEqual([at(), text(ctx.bar)], [0, 'Showing studentsThe project']);
    // The card put away, the map stays where you are; The project is all of it.
    row('cheaper');
    await step();
    press(ctx, 'worktreeClose', node => node.className.includes('bn-close'));
    assert.deepEqual([at(), ctx.panel.hidden], [3, true]);
    row('cheaper');
    await step();
    press(ctx, 'worktreeClose', node => node.className.includes('bn-wt-back'));
    assert.deepEqual([at(), ctx.panel.hidden, ctx.bar.hidden], [0, true, true]);
  } finally { ctx.done(); }
});

test('who is working: two tabs, one open at a time, each with the whole card under them', async () => {
  const ctx = await worktreeMap();
  try {
    const tabs = () => ctx.panel.querySelectorAll('.bn-wt-tab'), shown = () => ctx.panel.querySelector('.bn-wt-body');
    const open = () => tabs().filter(node => node.attributes['aria-selected'] === 'true').map(text), key = name => { const target = tabs().find(node => node.attributes['aria-selected'] === 'true'); ctx.panel.dispatch('keydown', { key: name, target }); };
    ctx.say('students', [RECEIPT], { 'j1.py#receipt': { now: 'Says who paid.' } }, { writes: 'done', lines: [{ text: 'Says one.' }, { text: 'Says two.' }] });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    ctx.view.receive(talked([message(1, 'asked', 'you', 'You', 'Students pay less'), message(2, 'said', 'codex', 'Codex', 'Done.')]));
    assert.deepEqual([tabs().map(text), open()], [['How it changes', 'Chat'], ['How it changes']], 'both are named from the start');
    // The name, the tabs, the open one: the other is not in the card at all, so it takes no room.
    const boxes = () => ctx.panel.children.map(node => node.className.split(' ')[0]);
    assert.deepEqual(boxes(), ['bn-asset-head', 'bn-wt-tabs', 'bn-wt-body']);
    assert.equal(text(shown()), 'Says one.Says two.Job 1Now Says who paid.');
    assert.equal(ctx.panel.querySelector('.bn-wt-thread'), null);
    press(ctx, 'worktreeTab', node => node.dataset.tab === 'chat');
    assert.deepEqual([open(), boxes()], [['Chat'], ['bn-asset-head', 'bn-wt-tabs', 'bn-wt-body']]);
    assert.equal(ctx.panel.querySelector('.bn-wt-note'), null);
    const log = ctx.panel.querySelector('.bn-wt-thread');
    assert.deepEqual([log.scrollTop, log.attributes.tabindex], [log.scrollHeight, '0'], 'at the newest message, and the keys scroll it');
    assert.equal(text(log.querySelectorAll('li').at(-1)), FOOT);
    // Work goes on while you read: the tab stays.
    ctx.say('students', [RECEIPT], {}, { writes: 'done', lines: [{ text: 'Says one thing.', part: 'j1' }] });
    assert.deepEqual(open(), ['Chat']);
    // The arrow keys, and Home and End; only the open tab is a stop for the Tab key.
    for (const [name, now] of [['ArrowRight', 'How it changes'], ['ArrowLeft', 'Chat'], ['Home', 'How it changes'], ['End', 'Chat']]) { key(name); assert.deepEqual(open(), [now], name); }
    assert.deepEqual(tabs().map(node => node.attributes.tabindex), ['-1', '0']);
    assert.deepEqual(['role', 'aria-labelledby'].map(name => shown().attributes[name]), ['tabpanel', 'bn-wt-tab-chat']);
    plainWords(ctx, 'the tabs');
    // A feature always opens at how it changes.
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    assert.deepEqual(open(), ['How it changes']);
    const css = require('../src/views/bins-worktrees').BINS_WORKTREES_STYLE;
    assert.match(css, /\.bn-wt-body \{ flex: 1 1 0; min-height: 0;/, 'all the room under the tabs, however short the card');
    assert.match(css, /\.bn-wt-thread \{ flex: 1 1 0; min-height: 0;[^}]*overflow: auto/);
    assert.match(css, /\.bn-wt-note \{ overflow: auto/);
    assert.ok(!/bn-wt-(note|thread|body)[^{]*\{[^}]*(max-height|display: none)/.test(css), 'neither is cut short');
    // Under the map in a narrow pane the card is taller than other panels. The rule asks about .st-bins, so
    // it has to stand on something inside it: on .st-bins itself it would never hold.
    const narrow = /@container \(max-width: 760px\) \{ \.st-bins (\S+?):has\(\.bn-wt-panel\.chat[^{]*\{ --dock-rest: \.(\d+)/.exec(css);
    assert.ok(narrow && narrow[1] === '.bn-mapwrap' && Number('.' + narrow[2]) >= 0.6);
  } finally { ctx.done(); }
});

test('who is working: the foot of the card says what it opens, by whose session it is, and opens it', async () => {
  const ctx = await worktreeMap();
  try {
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    press(ctx, 'worktreeTab', node => node.dataset.tab === 'chat');
    assert.equal(text(ctx.panel.querySelector('.bn-wt-foot')), FOOT);
    press(ctx, 'sessionOpen', node => node.closest?.('.bn-wt-foot') || node.dataset.id === 'c1');
    assert.equal(lastPost(ctx, 'agentView/versions').sessionId, 'c1');
  } finally { ctx.done(); }
});

const talked = (messages, over = {}) => ({ type: 'map/worktreeThread', name: 'students', messages, earlier: 0, live: [], ...over });
const message = (id, kind, from, fromName, words, over = {}) => ({ id: String(id), at: Date.now() - 600_000 + id * 1000, from, fromName, worktree: 'students', kind, text: words, ...over });

test('who is working: a feature has its chat, asked for as it opens: who said what and when, and who is at it now', async () => {
  const ctx = await worktreeMap();
  try {
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    const asked = lastPost(ctx, 'map/worktreeThread');
    assert.equal(asked.name, 'students', 'asked for at once, with nothing to press');
    press(ctx, 'worktreeTab', node => node.dataset.tab === 'chat');
    assert.equal(text(ctx.panel.querySelector('.bn-wt-body')), 'Reading the chat…' + FOOT);
    assert.ok(!ctx.panel.querySelectorAll('button').some(node => text(node) === 'Conversation'));
    const first = [message(1, 'asked', 'agent', 'Another agent', '# Student price\n\nGive them **15%** off.', { toName: 'Codex' }), message(2, 'said', 'codex', 'Codex', 'Looking at the price.'),
      message(3, 'said', 'codex', 'Codex', 'Students get 15% off.'), message(4, 'mail', 'codex', 'Codex', 'Should they keep the yearly discount?', { toName: 'Grok' })];
    ctx.view.receive({ ...talked(first, { earlier: 3, live: [{ worktree: 'students', agent: 'codex', state: 'working' }] }), req: asked.req });
    const log = ctx.panel.querySelector('.bn-wt-thread');
    assert.equal(log.attributes.role, 'log');
    const rows = log.querySelectorAll('li');
    assert.deepEqual(rows.map(node => node.className.replace(/bn-wt-/g, '')), ['day', 'day', 'msg out first', 'msg in first', 'msg in', 'msg in first', 'live', 'foot']);
    assert.deepEqual(rows.map(node => text(node).replace(/\d+:\d\d.*$/, '@')), ['3 earlier messages not shown', new Date(Date.now() - 600_000).getDate() === new Date().getDate() ? 'Today' : 'Yesterday', 'Another agentStudent priceGive them 15% off.@', 'CodexLooking at the price.@',
      'CodexStudents get 15% off.@', 'Codex to GrokShould they keep the yearly discount?@', 'Codex is still working', FOOT]);
    assert.equal(log.querySelectorAll('time').length, 4, 'each with its time');
    assert.deepEqual(log.querySelectorAll('.bn-wt-who').map(node => node.className.includes('same')), [false, false, true, false], 'a name is seen when the speaker changes');
    assert.ok(!rows.some(node => node.className.includes(' new')), 'the first ones do not come in');
    // What you say is on the same side as what was asked, and only what is new comes in.
    ctx.view.receive({ type: 'map/worktrees', same: true, req: lastPost(ctx, 'map/worktrees').req });
    assert.notEqual(lastPost(ctx, 'map/worktreeThread').req, asked.req, 'read again as the agents work');
    ctx.view.receive({ ...talked([...first, message(5, 'asked', 'you', 'You', 'Keep it, yes', { toName: 'Codex' })]), req: asked.req });
    const now = ctx.panel.querySelector('.bn-wt-thread').querySelectorAll('li');
    assert.deepEqual(now.filter(node => node.className.includes(' new')).map(node => text(node).slice(0, 15)), ['YouKeep it, yes'], 'a slow answer still counts');
    assert.match(now.at(-2).className, /bn-wt-msg out first new/);
    plainWords(ctx, 'the conversation');
    ctx.view.receive(talked([]));
    assert.match(text(ctx.panel), /Nothing has been said here yet\./);
    // Another feature has its own.
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'cheaper');
    assert.equal(lastPost(ctx, 'map/worktreeThread').name, 'cheaper');
    press(ctx, 'worktreeTab', node => node.dataset.tab === 'chat');
    ctx.view.receive(talked(first));
    assert.equal(ctx.panel.querySelector('.bn-wt-thread'), null);
    // Nothing on this screen tells an agent anything or writes a file: it only asks the map.
    assert.deepEqual([...new Set(ctx.posts.map(post => post.type).filter(type => /worktree/i.test(type)))].sort(), ['map/worktreeChanges', 'map/worktreeThread', 'map/worktrees']);
  } finally { ctx.done(); }
});

test('who is working: the messages only, at the newest unless you scrolled up; and a long one folds', async () => {
  const ctx = await worktreeMap();
  try {
    ctx.say('students', [RECEIPT, HELPER],
      { 'j1.py#receipt': { now: 'Says who paid.' } }, { writes: 'done', lines: [{ text: 'A student is known by their mail.', off: true }] });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    const note = () => text(ctx.panel.querySelector('.bn-wt-note'));
    assert.equal(note(), 'A student is known by their mail.Job 1Now Says who paid.');
    press(ctx, 'worktreeTab', node => node.dataset.tab === 'chat');
    const long = Array.from({ length: 20 }, (_, at) => 'Line ' + at).join('\n');
    const words = [message(1, 'asked', 'you', 'You', long), message(2, 'did', 'codex', 'Codex', 'Changed Job 0'), message(3, 'tests', 'codex', 'Codex', 'Ran the tests'), message(4, 'said', 'codex', 'Codex', 'Done.')];
    ctx.view.receive(talked(words));
    const log = () => ctx.panel.querySelector('.bn-wt-thread');
    assert.doesNotMatch(text(log()), /Changed Job 0|Ran the tests/, 'what it did is not in the chat');
    const scrolled = (top, node = log()) => { Object.assign(node, { scrollHeight: 1000, clientHeight: 300, scrollTop: top }); node.dispatch('scroll'); };
    // Up to read an older one: it stays there when the card is drawn again.
    scrolled(200);
    ctx.view.receive(talked([...words, message(5, 'said', 'codex', 'Codex', 'One more.')]));
    assert.equal(log().scrollTop, 200);
    assert.ok(log().querySelector('.cut'));
    const more = press(ctx, 'worktreeLong');
    assert.deepEqual([text(more), log().querySelector('.cut'), text(ctx.panel.querySelectorAll('button').find(node => node.dataset.bins === 'worktreeLong'))], ['Read more', null, 'Show less']);
    // Back at the end, it follows again: also when the card gets another size.
    scrolled(690);
    log().scrollTop = 0;
    ctx.view.receive(talked(words));
    assert.equal(log().scrollTop, log().scrollHeight);
  } finally { ctx.done(); }
});

// --- The edges of the map (views/bins-edges.js): dragged, or moved with the arrow keys ---
async function edgesMap(message, size = { w: 1200, h: 800 }) {
  const ctx = message ? await worktreeMap(message) : await binsMap(3);
  const shell = ctx.root.querySelector('.st-bins'), wrap = shell.querySelector('.bn-mapwrap'), vars = {};
  Object.assign(wrap, { clientWidth: size.w, clientHeight: size.h });
  shell.style.setProperty = (name, value) => { vars[name] = value; };
  const edge = name => wrap.querySelectorAll('.bn-edge').find(node => node.className.includes(name));
  const now = name => Number(edge(name).attributes['aria-valuenow']);
  let stopped = 0;
  const event = (x, y, more = {}) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, stopPropagation: () => { stopped++; }, preventDefault: () => { stopped++; }, ...more });
  return { ...ctx, wrap, vars, edge, now, stopped: () => stopped,
    drag: (name, dx, dy) => { const node = edge(name); node.dispatch('pointerdown', event(600, 400)); node.dispatch('pointermove', event(600 + dx / 2, 400 + dy / 2)); node.dispatch('pointermove', event(600 + dx, 400 + dy)); node.dispatch('pointerup', event(600 + dx, 400 + dy)); },
    key: (name, key) => edge(name).dispatch('keydown', event(0, 0, { key })) };
}
const riverHeight = ctx => Number.parseInt(ctx.root.querySelector('.bn-tl-river').style.height, 10);

test('the map’s edges: the history is dragged from a thin strip to most of the page, and back', async () => {
  const ctx = await edgesMap();
  try {
    const edge = ctx.edge('river');
    assert.deepEqual(['role', 'tabindex', 'aria-orientation', 'aria-label'].map(name => edge.attributes[name]), ['separator', '0', 'horizontal', 'History height']);
    const start = riverHeight(ctx);
    ctx.drag('river', 0, -100);
    assert.equal(riverHeight(ctx), start + 100);
    assert.ok(ctx.stopped() >= 2, 'neither the map nor the history is dragged with it, and no text is selected');
    ctx.drag('river', 0, -5000);
    assert.equal(riverHeight(ctx), 800 - 180, 'the map keeps some of the page');
    ctx.drag('river', 0, 5000);
    assert.equal(riverHeight(ctx), 98, 'a strip, never nothing');
    assert.ok(ctx.root.querySelector('.bn-tl-river').className.includes('folded'));
    // The keys: from the strip up to the first lane, a step more, and down to the strip again.
    ctx.key('river', 'ArrowUp');
    assert.equal(riverHeight(ctx), 148);
    ctx.key('river', 'ArrowUp');
    assert.deepEqual([riverHeight(ctx), ctx.now('river')], [172, 172]);
    ctx.key('river', 'ArrowDown');
    ctx.key('river', 'ArrowDown');
    assert.equal(riverHeight(ctx), 98);
    ctx.key('river', 'End');
    assert.equal(riverHeight(ctx), 620);
    // Its button still folds and unfolds it; folded by a drag, it opens as tall as its lanes.
    ctx.drag('river', 0, 5000);
    ctx.root.querySelector('.bn-tl-fold').dispatch('click', { stopPropagation() {} });
    assert.equal(riverHeight(ctx), start);
    // A smaller window: it gives the map its room.
    ctx.drag('river', 0, -5000);
    ctx.wrap.clientHeight = 500;
    ctx.edge('river').dispatch('focus');
    assert.deepEqual([ctx.now('river'), ctx.edge('river').attributes['aria-valuemax']], [320, '320']);
  } finally { ctx.done(); }
});

test('the map’s edges: the panel beside the map is dragged wider and narrower, whichever it is, and the parts stay', async () => {
  const ctx = await edgesMap(features());
  try {
    const width = (panel, name) => Object.defineProperty(panel, 'offsetWidth', { get: () => Number.parseInt(ctx.vars[name] || '380', 10) });
    width(ctx.panel, '--dock-w');
    width(ctx.root.querySelector('.bn-tl-card'), '--logs-w');
    const kept = () => ctx.bins().map(node => node.dataset.bin);
    const before = kept();
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    ctx.drag('side', -150, 0);
    assert.equal(ctx.vars['--dock-w'], '530px');
    assert.deepEqual([ctx.edge('side').attributes['aria-orientation'], ctx.now('side')], ['vertical', 530]);
    ctx.drag('side', -5000, 0);
    assert.equal(ctx.vars['--dock-w'], '840px', 'the map keeps 360');
    ctx.drag('side', 5000, 0);
    assert.equal(ctx.vars['--dock-w'], '260px', 'never gone');
    ctx.key('side', 'ArrowLeft');
    assert.equal(ctx.vars['--dock-w'], '284px');
    ctx.key('side', 'ArrowRight');
    assert.equal(ctx.vars['--dock-w'], '260px');
    assert.equal(ctx.panel.hidden, false, 'the arrows and the drag do nothing else');
    // Closed, the edge is the agents' logs'; opened again, the card is as it was left.
    press(ctx, 'worktreeClose');
    ctx.drag('side', -50, 0);
    assert.deepEqual([ctx.vars['--logs-w'], ctx.vars['--dock-w']], ['430px', '260px']);
    assert.deepEqual(kept(), before);
    // Everything else on the page still works.
    ctx.click('job:j2');
    await until(() => ctx.probe().path.length === 1);
  } finally { ctx.done(); }
});

test('the map’s edges: in a narrow pane the panel is under the map, and its top edge moves up and down', async () => {
  const ctx = await edgesMap(features(), { w: 600, h: 900 });
  try {
    const room = 900 - 98;
    Object.defineProperty(ctx.panel, 'offsetHeight', { get: () => Math.round(room * Number(ctx.vars['--dock-h'] || 0.45)) });
    press(ctx, 'worktreeOpen', node => node.dataset.name === 'students');
    ctx.drag('side', 0, -100);
    assert.deepEqual([ctx.panel.offsetHeight, ctx.edge('side').attributes['aria-orientation'], ctx.edge('side').attributes['aria-label']], [461, 'horizontal', 'Panel height']);
    ctx.drag('side', 0, -5000);
    assert.equal(ctx.panel.offsetHeight, room - 120, 'the map keeps some');
    ctx.drag('side', 0, 5000);
    assert.equal(ctx.panel.offsetHeight, 110);
    ctx.key('side', 'ArrowUp');
    assert.equal(ctx.panel.offsetHeight, 134);
  } finally { ctx.done(); }
});

test('who is working: search finds a feature by its name or what it was asked, and opens it', async () => {
  const ctx = await worktreeMap();
  try {
    const search = ctx.root.querySelector('#st-map-search');
    search.value = 'student price';
    search.dispatch('input');
    await until(() => /Everyone’s work/.test(text(ctx.root.querySelector('.bn-results'))));
    assert.match(text(ctx.root.querySelector('.bn-results')), /Everyone’s work1.*FeaturestudentsCodex · tests failed · Job 1/);
    press(ctx, 'hit', node => node.className.includes('kind-worktree'));
    await sleep(5);
    assert.match(text(ctx.panel), /^studentsCodex · tests failed/);
    // Its code could not be read: who, and where its files are.
    ctx.view.receive({ type: 'map/worktreeChanges', status: 'missing', name: 'students', req: lastPost(ctx, 'map/worktreeChanges', 'students').req });
    assert.match(text(ctx.panel), /Job 1students is changing this part\.$/);
  } finally { ctx.done(); }
});

test('who is working: the parts keep their places when the card takes some of the width', () => {
  const wide = binGrid(4, 1376, 620, { aspect: 1.65, maxCols: 3 }), narrow = binGrid(4, 996, 620, { aspect: 1.65, maxCols: 3 }), kept = binGrid(4, 996, 620, { aspect: 1.65, maxCols: 3, cols: wide.cols });
  assert.notEqual(narrow.cols, wide.cols, 'left alone, the part in the corner would move');
  assert.deepEqual(kept.cells.map(cell => [cell.col, cell.row]), wide.cells.map(cell => [cell.col, cell.row]));
});
