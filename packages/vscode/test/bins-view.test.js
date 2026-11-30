'use strict';
// The bins map (yamori.map.bins, docs/specs/bins-map-ui-spec.md), in the fake DOM.
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const { fakeDocument } = require('./helpers/fake-dom');

const text = node => !node ? '' : typeof node === 'object' && 'text' in node && !node.tagName ? node.text : (node.textContent !== undefined && !node.children?.length ? String(node.textContent) : (node.children || []).map(text).join(''));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

test('B1: yamori.map.bins is contributed, boolean, default off, with the spec\'s description', () => {
  const manifest = require('../package.json'), setting = manifest.contributes.configuration.properties['yamori.map.bins'];
  assert.equal(setting.type, 'boolean'); assert.equal(setting.default, false);
  assert.equal(setting.description, 'Your System as zoomable bins: system, job, stage, step, file. Off: the current layered map.');
  assert.ok(manifest.capabilities.untrustedWorkspaces.restrictedConfigurations.includes('yamori.map.bins'));
  assert.equal(manifest.version, '0.28.0', 'no version bump');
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
    assert.match(world.style.transform, /translate\(0\.00px,0\.00px\) scale\(1\.00000\)/, 'fitted');
    assert.equal(text(ctx.root.querySelector('.bn-crumbs')), 'System');
    // A shell update (busy, a notice) keeps the same view: no rebuild.
    const renders = ctx.root.replaced;
    ctx.view.update({ layered: true, bins: true, mapped: true, repo: 'nanoGPT', notice: 'Hello' });
    assert.equal(ctx.root.replaced, renders, 'the mounted view is kept');
    assert.match(text(ctx.root.querySelector('.bn-notices')), /Hello/);
    canvas.dispatch('wheel', { deltaY: -120, clientX: 300, clientY: 200 });
    await sleep(10);
    assert.doesNotMatch(world.style.transform, /scale\(1\.00000\)/, 'the wheel zooms');
    const zoomed = world.style.transform;
    canvas.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, target: canvas });
    canvas.dispatch('pointermove', { clientX: 160, clientY: 130, pointerId: 1, target: canvas });
    canvas.dispatch('pointerup', { clientX: 160, clientY: 130, pointerId: 1, type: 'pointerup', target: canvas });
    await sleep(10);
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

test('B1: the page script defines the bins view (stagesClient), and the panel styles include it', () => {
  const { stagesClient, stagesHTML } = require('../src/views/stages');
  assert.equal(new Function(stagesClient() + '\nreturn typeof createBinsView;')(), 'function');
  assert.match(stagesHTML(), /\.st-bins \{/);
  assert.match(require('node:fs').readFileSync(path.join(__dirname, '../src/views/guide.js'), 'utf8'), /\$\{BINS_STYLE\}/);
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
test('B2 groupBins: pending and here stay first-class, groups roll their marks up, ids are stable', () => {
  const items = stagesN(15); items[12].pending = 2; items[10].here = true; items[13].stale = true;
  const out = groupBins(items, { soft: 9, hard: 12, level: 'job' });
  const keys = out.visible.map(item => item.key);
  assert.ok(keys.includes('stage:s12') && keys.includes('stage:s10'), 'the only pending and here items are never hidden');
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
  const bins = () => ctx.root.querySelector('.st-world-html').children.filter(node => node.dataset.bin && !node.className.includes('sibling'));
  const probe = () => ctx.root.querySelector('.st-bins') && ctx.view.__probe?.();
  return { ...ctx, parts, system, bins, probe };
}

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
    assert.ok(one.posts.every(post => /^map\//.test(post.type)), 'only map/* messages: no model calls');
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
