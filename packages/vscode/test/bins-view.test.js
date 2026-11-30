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
