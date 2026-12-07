'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { budget } = require('./helpers/timing');
const { gridLayout } = require('../src/views/map-view');

// Does the segment a→b pass through the inside of a box (touching its edge is fine)?
function crosses(a, b, box) {
  const minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]), minY = Math.min(a[1], b[1]), maxY = Math.max(a[1], b[1]);
  return maxX > box.x + 0.5 && minX < box.x + box.w - 0.5 && maxY > box.y + 0.5 && minY < box.y + box.h - 0.5;
}

test('System layer: stage cards in reading order, 3 a row for up to 9 stages, 2–5 columns by width', () => {
  const nine = gridLayout(9, 1400);
  assert.equal(nine.cols, 3); assert.equal(nine.rows, 3);
  assert.deepEqual(nine.positions.slice(0, 4).map(place => [place.row, place.col]), [[0, 0], [0, 1], [0, 2], [1, 0]]);
  assert.equal(gridLayout(12, 1400).cols, 5);
  assert.equal(gridLayout(12, 500).cols, 2);
  assert.equal(gridLayout(2, 1400).cols, 2, 'never wider than the stages');
  const compact = gridLayout(9, 700, { compact: true });
  assert.equal(compact.cardW, 180); assert.equal(compact.cardH, 118);
});

test('stage view styles go through the CSSOM: the panel\'s CSP (style-src nonce) drops style attributes, which once stacked every card at 0,0', async () => {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), applied = [], attributes = [];
  const create = doc.createElement;
  doc.createElement = tag => { const el = create(tag); const setAttribute = el.setAttribute.bind(el); el.setAttribute = (name, value) => { attributes.push(name); setAttribute(name, value); }; Object.defineProperty(el.style, 'cssText', { set(value) { applied.push(value); }, get() { return ''; } }); return el; };
  global.ResizeObserver = undefined; global.requestAnimationFrame = callback => setTimeout(callback, 0);
  try {
    const root = doc.createElement('section');
    const view = mountStages(root, () => {});
    view.update({ layered: true, mapped: true, repo: 'x' });
    view.receive({ type: 'map/system', req: 0, part: 'p', parts: [{ id: 'p', name: 'P' }], stages: [{ id: 'a', position: 0, name: 'A', gist: 'g', input: 'i', output: 'o', steps: 1, files: ['f.py'], fileCount: 1 }], rev: 1 });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(applied.some(value => /--stripe/.test(value)), 'inline styles are set through element.style');
    assert.ok(!attributes.includes('style'), 'never as a style attribute');
  } finally { delete global.requestAnimationFrame; }
});

const { frameLayout, framePath, routeRects, nextLevel, sizeLevel, inView, FRAME } = require('../src/views/map-scene');

test('canvas frames: the overview grid, saved places win, overlaps are nudged down (not saved)', () => {
  const frames = Array.from({ length: 8 }, (_, index) => ({ id: 'stage:s' + index, h: FRAME.cardH }));
  const layout = frameLayout(frames);
  assert.equal(layout.cols, 3);
  assert.deepEqual(['stage:s0', 'stage:s1', 'stage:s3'].map(id => [layout.rects.get(id).x, layout.rects.get(id).y]), [[FRAME.pad, FRAME.pad], [FRAME.pad + FRAME.W + FRAME.gapX, FRAME.pad], [FRAME.pad, FRAME.pad + FRAME.cardH + FRAME.gapY]]);
  // Taller frames make taller rows; x never moves.
  const open = frameLayout(frames.map((frame, index) => ({ ...frame, h: index === 1 ? 500 : frame.h })));
  assert.equal(open.rects.get('stage:s4').x, layout.rects.get('stage:s4').x); assert.equal(open.rects.get('stage:s4').y, FRAME.pad + 500 + FRAME.gapY);
  // A saved frame dropped onto another is pushed below it.
  const saved = frameLayout(frames, { saved: { 'stage:s5': { x: FRAME.pad, y: FRAME.pad } } });
  const moved = saved.rects.get('stage:s5'), first = saved.rects.get('stage:s0');
  assert.equal(moved.x, FRAME.pad); assert.ok(moved.y >= first.y + first.h, 'nudged below'); assert.ok(moved.nudged);
});

test('canvas edges: flow arrows and on-demand routes between frames never cross a frame', () => {
  const frames = Array.from({ length: 9 }, (_, index) => ({ id: 's' + index, h: index % 4 === 1 ? 420 : FRAME.cardH }));
  const layout = frameLayout(frames), rects = frames.map(frame => layout.rects.get(frame.id));
  const hits = (points, skip) => { for (let i = 0; i + 1 < points.length; i++) for (const box of rects) if (!skip.includes(box) && crosses(points[i], points[i + 1], box)) return true; return false; };
  for (let i = 0; i + 1 < rects.length; i++) assert.ok(!hits(framePath(rects[i], rects[i + 1]), [rects[i], rects[i + 1]]), 'flow ' + i);
  for (const a of rects) for (const b of rects) if (a !== b) assert.ok(!crosses(...routeRects(a, b, 0, { rowBottom: layout.rowBottoms[a.row] }).slice(1, 3), b), 'route into the target only at its side');
});

test('zoom levels change with hysteresis, so a pinch around a threshold does not flicker', () => {
  let level = 'L0';
  const seq = [1.0, 1.2, 1.46, 1.44, 1.46, 1.44, 1.31, 1.29, 1.1, 1.04];
  const out = seq.map(k => (level = nextLevel(k, level)));
  assert.deepEqual(out, ['L0', 'L1', 'L2', 'L2', 'L2', 'L2', 'L2', 'L1', 'L1', 'L0']);
  assert.equal(sizeLevel(0.58, 'full'), 'full'); assert.equal(sizeLevel(0.58, 'title'), 'title'); assert.equal(sizeLevel(0.3, 'title'), 'bar');
  assert.ok(inView({ x: 0, y: 0, w: 10, h: 10 }, { x: 40, y: 0, w: 50, h: 50 }), 'within one screen of margin');
  assert.ok(!inView({ x: 0, y: 0, w: 10, h: 10 }, { x: 300, y: 0, w: 50, h: 50 }));
});

test('the map canvas: zooming and panning only move the world transform; the page is not re-rendered', async () => {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section');
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(callback, 0);
  try {
    const view = mountStages(root, () => {});
    view.update({ layered: true, mapped: true, repo: 'x' });
    view.receive({ type: 'map/system', req: 0, part: 'p', parts: [{ id: 'p', name: 'P' }], stages: Array.from({ length: 9 }, (_, index) => ({ id: 's' + index, position: index, name: 'S' + index, gist: 'g', input: 'i', output: 'o', steps: 3, files: ['f.py'], fileCount: 1 })), rev: 1 });
    await new Promise(resolve => setTimeout(resolve, 10));
    const canvas = root.querySelector('div.st-canvas2'), world = root.querySelector('g.st-world');
    assert.ok(canvas && world, 'the canvas is on the page');
    assert.equal(root.querySelectorAll('.st-frame').length, 9);
    const renders = root.replaced, before = world.getAttribute('transform');
    canvas.dispatch('wheel', { deltaY: -120, clientX: 300, clientY: 200 });
    canvas.dispatch('wheel', { deltaY: 10, deltaX: 30 });
    canvas.dispatch('keydown', { key: '+', target: canvas });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.notEqual(world.getAttribute('transform'), before, 'the view moved');
    assert.equal(root.replaced, renders, 'no render() for zoom or pan');
  } finally { delete global.requestAnimationFrame; }
});

// A part with 12 stages and 600 steps, mounted in the fake DOM, for the zoom tests.
async function bigMap({ webState, mapView, rev = 1, parts = [{ id: 'p', name: 'P' }] } = {}) {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), times = [], posts = [];
  global.ResizeObserver = undefined;
  global.CSS ||= { escape: text => String(text) };
  // Frames still to run: tick() waits for them, so a read never sees a view one frame old (a re-anchor lands a frame later).
  let pending = 0;
  global.requestAnimationFrame = callback => { pending++; setTimeout(() => { pending--; const start = performance.now(); callback(); times.push(performance.now() - start); }, 0); };
  const view = mountStages(root, message => posts.push(message), webState);
  view.update({ layered: true, mapped: true, repo: 'x' });
  const stages = Array.from({ length: 12 }, (_, index) => ({ id: 's' + index, position: index, name: 'Stage ' + index, gist: 'g', input: 'i', output: 'o', steps: 50, files: ['f' + index + '.py'], fileCount: 1 }));
  view.receive({ type: 'map/system', req: 0, part: 'p', parts, stages, rev, ...(mapView ? { mapView } : {}) });
  const rows = {};
  stages.forEach((stage, s) => { rows[stage.id] = Array.from({ length: 50 }, (_, i) => ({ position: i, what: 'Step ' + i + ' of stage ' + s + ' does a thing', symbol: i === 7 && (s === 2 || s === 5) ? 'scrape_page' : 'fn' + i, f: s, line_start: i * 10 + 1, line_end: i * 10 + 9, ...(i % 7 === 3 ? { depth: 1 } : {}), ...(s === 1 && i < 2 ? { kind: 'class', symbol: i ? 'Layer' : 'Model' } : {}) })); });
  view.receive({ type: 'map/steps', req: 0, part: 'p', rev, files: stages.map(stage => stage.files[0]), stages: rows });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tick = async () => { await sleep(15); for (let guard = 0; pending && guard < 100; guard++) await sleep(5); };
  await tick();
  const canvas = root.querySelector('div.st-canvas2'), world = root.querySelector('g.st-world');
  const view_ = () => { const m = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(world.getAttribute('transform') || ''); return m ? { x: +m[1], y: +m[2], k: +m[3] } : { x: 0, y: 0, k: 1 }; };
  // A pinch (wheel + ctrlKey) at a screen point, to exactly the zoom asked.
  const zoomTo = async (k, at = { clientX: 450, clientY: 300 }) => { for (let guard = 0; guard < 20 && Math.abs(view_().k - k) > 0.002; guard++) { const ratio = Math.max(Math.exp(-0.39), Math.min(Math.exp(0.39), k / view_().k)); canvas.dispatch('wheel', { ctrlKey: true, deltaY: -100 * Math.log(ratio), ...at }); await tick(); } };
  const frameAt = id => { const fo = root.querySelectorAll('.st-frame').find(node => node.dataset.stage === id); return { x: +fo.getAttribute('x'), y: +fo.getAttribute('y') }; };
  // The Stage panel's payload for one stage.
  const stagePanel = id => view.receive({ type: 'map/stage', req: 9999, part: 'p', stage: id, rev: 1, steps: rows[id].map(row => ({ kinds: [], ...row, file: stages[row.f].files[0] })) });
  const boxOf = (stage, position) => root.querySelectorAll('.st-mapbox').find(node => node.dataset.stage === stage && Number(node.dataset.position) === position);
  const foOf = id => root.querySelectorAll('.st-box').find(node => node.dataset.drag === id);
  // Expand all's extras for the part.
  const expand = () => view.receive({ type: 'map/expand', req: 99999, part: 'p', rev, on: true, partCalls: { 'f3.py#fn9': ['f3.py#fn10'], 'f3.py#fn10': ['f3.py#fn11'] }, partBuiltFrom: { 'f1.py#Model': ['Layer'] },
    partData: [{ id: 'd1', label: 'Terms', pattern: 'terms.md', where: 'billing/', reads: ['f0.py#fn1'], writes: [] }, { id: 'd2', label: 'Invoices', pattern: 'invoices.json', where: 'billing/', reads: [], writes: ['f2.py#fn3'] }] });
  // The part's input and output files (map/assets), shown at every level.
  const assets = () => view.receive({ type: 'map/assets', req: 99999, part: 'p', rev, assets: [{ id: 'd1', label: 'Terms', pattern: 'terms.md', where: 'billing/', reads: ['f0.py#fn1', 'f4.py#fn2'], writes: [] }, { id: 'd2', label: 'Invoices', pattern: 'invoices.json', where: 'billing/', reads: [], writes: ['f2.py#fn3'] }] });
  return { root, view, canvas, world, times, tick, zoomTo, current: view_, frameAt, posts, expand, assets, rows, stages, stagePanel, boxOf, foOf, done: () => { delete global.requestAnimationFrame; } };
}

test('semantic zoom: steps open at L2 with at most 120 boxes mounted, no page render, in one fast frame', async () => {
  const map = await bigMap();
  try {
    assert.equal(map.root.querySelectorAll('.st-mapbox').length, 0, 'the overview shows cards only');
    await map.zoomTo(1.3);
    const renders = map.root.replaced; map.times.length = 0;
    await map.zoomTo(1.6);
    await new Promise(resolve => setTimeout(resolve, 120));
    const mounted = map.root.querySelectorAll('.st-mapbox').length;
    assert.ok(mounted > 0, 'step boxes are on the canvas');
    assert.ok(mounted <= 120, 'only boxes near the view are mounted (' + mounted + ')');
    assert.ok(map.root.querySelectorAll('.st-box').length > 500, 'every box has its place');
    assert.equal(map.root.replaced, renders, 'the level switch does not re-render the page');
    assert.ok(Math.max(...map.times) <= budget(60), 'the switch fits in a frame (' + Math.max(...map.times).toFixed(1) + ' ms)');
  } finally { map.done(); }
});

test('semantic zoom: no flicker between 1.44 and 1.46 once steps are open', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1.5);
    const nodes = map.root.querySelector('g.st-map-nodes'), built = nodes.replaced;
    for (const k of [1.44, 1.46, 1.44, 1.46, 1.44]) await map.zoomTo(k);
    assert.equal(nodes.replaced, built, 'the scene was not rebuilt');
    assert.ok(map.root.querySelectorAll('.st-box').length > 500, 'still at L2');
  } finally { map.done(); }
});

test('semantic zoom: zooming out folds every frame except the ones opened by hand', async () => {
  const map = await bigMap();
  try {
    const chev = map.root.querySelectorAll('.st-map-chev').find(node => node.dataset.id === 's2');
    map.root.dispatch('click', { target: chev });
    await map.tick();
    assert.equal(map.root.querySelectorAll('rect.st-frame-bg').length, 1, 'one frame open by hand at L0');
    await map.zoomTo(1.6);
    assert.equal(map.root.querySelectorAll('rect.st-frame-bg').length, 12, 'all open at L2');
    await map.zoomTo(0.6);
    const open = map.root.querySelectorAll('rect.st-frame-bg');
    assert.equal(open.length, 1, 'back to the hand-opened frame only');
  } finally { map.done(); }
});

test('semantic zoom: the frame under the pointer keeps its place within 4 px', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1.4);
    // The pointer over stage 4's card, then pinch past the L2 threshold there.
    const before = map.frameAt('s4'), v = map.current(), at = { clientX: before.x * v.k + v.x + 60, clientY: before.y * v.k + v.y + 40 };
    const offset = { x: (at.clientX - v.x) / v.k - before.x, y: (at.clientY - v.y) / v.k - before.y };
    await map.zoomTo(1.5, at);
    const after = map.frameAt('s4'), w = map.current();
    const screen = { x: (after.x + offset.x) * w.k + w.x, y: (after.y + offset.y) * w.k + w.y };
    assert.ok(Math.abs(screen.x - at.clientX) <= 4 && Math.abs(screen.y - at.clientY) <= 4, 'anchored: ' + JSON.stringify([screen, at]));
  } finally { map.done(); }
});

test('panel and canvas: clicking a card opens the panel and zooms to its open frame; closing keeps the zoom', async () => {
  const map = await bigMap();
  try {
    const card = map.root.querySelectorAll('.st-map-card').find(node => node.dataset.id === 's4');
    map.root.dispatch('click', { target: card });
    map.stagePanel('s4');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(map.current().k >= 1.45, 'zoomed to the steps (k ' + map.current().k + ')');
    assert.ok(map.root.querySelectorAll('rect.st-frame-bg').length === 12, 'frames open');
    assert.ok(map.root.querySelector('.st-map-panel'), 'the Stage panel is open');
    const before = map.world.getAttribute('transform');
    map.root.dispatch('keydown', { key: 'Escape', target: map.root });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.ok(!map.root.querySelector('.st-map-panel'), 'the panel closed');
    assert.equal(map.world.getAttribute('transform'), before, 'the zoom and position stay');
  } finally { map.done(); }
});

test('panel and canvas: a row selects and reveals its box, a box selects its row', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1.6);
    // Box → row.
    const box = map.boxOf(map.root.querySelectorAll('.st-mapbox')[0].dataset.stage, Number(map.root.querySelectorAll('.st-mapbox')[0].dataset.position));
    map.root.dispatch('click', { target: box });
    map.stagePanel(box.dataset.stage);
    await map.tick();
    const row = map.root.querySelectorAll('.st-map-row').find(node => node.classList.contains('on'));
    assert.equal(row?.dataset.position, box.dataset.position, 'the row is highlighted');
    assert.ok(map.posts.some(message => message.type === 'jump' && message.preserveFocus), 'the source is peeked');
    // Row → box: a step far down the frame is revealed and highlighted.
    const far = map.root.querySelectorAll('.st-map-row').find(node => node.dataset.position === '40');
    map.root.dispatch('click', { target: far });
    await new Promise(resolve => setTimeout(resolve, 400));
    const id = 'step:' + map.stages[Number(box.dataset.stage.slice(1))].files[0] + '#fn40', fo = map.foOf(id), v = map.current();
    const top = +fo.getAttribute('y') * v.k + v.y;
    assert.ok(top >= 0 && top <= 600, 'the box is on screen (' + top + ')');
    assert.ok(map.boxOf(box.dataset.stage, 40).classList.contains('selected'), 'and selected');
  } finally { map.done(); }
});

test('step drag: steps keep their place relative to their frame, by a stable id, under map:<part>:open', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1.6);
    const target = map.root.querySelectorAll('.st-mapbox').find(node => node.dataset.position === '5'), stage = target.dataset.stage;
    const file = map.stages[Number(stage.slice(1))].files[0], id = 'step:' + file + '#fn5';
    const start = { x: +map.foOf(id).getAttribute('x'), y: +map.foOf(id).getAttribute('y') }, k = map.current().k;
    map.canvas.dispatch('pointerdown', { target, clientX: 100, clientY: 100, pointerId: 1 });
    map.canvas.dispatch('pointermove', { target, clientX: 100 + 40 * k, clientY: 100 + 30 * k, pointerId: 1 });
    map.canvas.dispatch('pointerup', { target, clientX: 100 + 40 * k, clientY: 100 + 30 * k, pointerId: 1 });
    await map.tick();
    const saved = map.posts.filter(message => message.type === 'layout').pop();
    assert.equal(saved.key, 'map:p:open');
    const rel = saved.all[id], frame = map.frameAt(stage);
    assert.ok(rel && Math.abs(frame.x + rel.x - (start.x + 40)) <= 1 && Math.abs(frame.y + rel.y - (start.y + 30)) <= 1, 'saved relative to the frame');
    // Dragging the frame carries the dragged step.
    const head = map.root.querySelectorAll('.st-frame-headcard')[Number(stage.slice(1))];
    map.canvas.dispatch('pointerdown', { target: head, clientX: 300, clientY: 300, pointerId: 2 });
    map.canvas.dispatch('pointermove', { target: head, clientX: 300 + 100 * k, clientY: 300, pointerId: 2 });
    map.canvas.dispatch('pointerup', { target: head, clientX: 300 + 100 * k, clientY: 300, pointerId: 2 });
    await map.tick();
    const moved = map.frameAt(stage);
    assert.ok(Math.abs(+map.foOf(id).getAttribute('x') - (moved.x + rel.x)) <= 1, 'the step moved with its frame');
    // A step added above it: the id and the place hold.
    const rows = Object.fromEntries(Object.entries(map.rows).map(([key, list]) => [key, key === stage ? [{ position: 0, what: 'New first step', symbol: 'fresh', f: Number(stage.slice(1)), line_start: 1, line_end: 2 }, ...list.map(row => ({ ...row, position: row.position + 1 }))] : list]));
    map.view.receive({ type: 'map/steps', req: 99999, part: 'p', rev: 2, files: map.stages.map(item => item.files[0]), stages: rows });
    await map.tick();
    const after = map.frameAt(stage), fo = map.foOf(id);
    assert.ok(Math.abs(+fo.getAttribute('x') - (after.x + rel.x)) <= 1 && Math.abs(+fo.getAttribute('y') - (after.y + rel.y)) <= 1, 'same place in its frame');
  } finally { map.done(); }
});

test('keyboard drag: M, arrows, Enter saves; Esc cancels', async () => {
  const map = await bigMap();
  try {
    const card = map.root.querySelectorAll('.st-map-card').find(node => node.dataset.id === 's1'), start = map.frameAt('s1');
    for (const key of ['m', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'Enter']) map.root.dispatch('keydown', { key, target: card, shiftKey: false });
    await map.tick();
    const saved = map.posts.filter(message => message.type === 'layout').pop();
    assert.equal(saved.key, 'map:p:overview');
    assert.deepEqual(saved.all['stage:s1'], { x: start.x + 16, y: start.y + 8 });
    const count = map.posts.length;
    for (const key of ['m', 'ArrowLeft', 'Escape']) map.root.dispatch('keydown', { key, target: map.root.querySelectorAll('.st-map-card').find(node => node.dataset.id === 's1') });
    await map.tick();
    assert.deepEqual(map.frameAt('s1'), { x: start.x + 16, y: start.y + 8 }, 'Esc puts it back');
    assert.ok(!map.posts.slice(count).some(message => message.type === 'layout'), 'nothing saved');
  } finally { map.done(); }
});

test('search on the canvas: badges and fading, Enter zooms to and centres the hit, Esc twice restores the view', async () => {
  const map = await bigMap();
  try {
    const before = map.world.getAttribute('transform');
    const type = async value => { const field = map.root.querySelector('#st-map-search'); field.value = value; map.root.dispatch('input', { target: field }); await new Promise(resolve => setTimeout(resolve, 120)); };
    const press = (key, extra = {}) => map.root.dispatch('keydown', { key, target: map.root.querySelector('#st-map-search'), ...extra });
    await type('scrape page');
    const badges = map.root.querySelectorAll('.st-map-hits');
    assert.equal(badges.length, 2, 'two stages have hits');
    assert.equal(map.root.querySelectorAll('.st-map-cell').filter(cell => cell.classList.contains('nohit')).length, 10, 'the rest fade');
    assert.equal(map.root.querySelector('#st-map-results').querySelectorAll('button').length, 2, 'the dropdown lists the hits');
    assert.ok(map.root.querySelector('.st-map-search').querySelectorAll('span').some(node => /2 matches in 2 stages/.test(node.children?.[0]?.text || '')), 'the count');
    press('Escape');
    await map.tick();
    assert.ok(!map.root.querySelector('#st-map-results'), 'Esc once closes the dropdown');
    assert.equal(map.root.querySelector('#st-map-search').value, 'scrape page', 'and keeps the query');
    press('Enter');
    await new Promise(resolve => setTimeout(resolve, 400));
    const v = map.current();
    assert.ok(v.k >= 1.45, 'zoomed to the steps');
    const current = map.root.querySelectorAll('.st-box').find(node => node.classList.contains('current'));
    assert.ok(current, 'the hit is current');
    assert.equal(current.dataset.drag, 'step:f2.py#scrape_page');
    const cx = (+current.getAttribute('x') + +current.getAttribute('width') / 2) * v.k + v.x, cy = (+current.getAttribute('y') + +current.getAttribute('height') / 2) * v.k + v.y;
    assert.ok(Math.abs(cx - 450) <= 2 && Math.abs(cy - 300) <= 2, 'centred: ' + [cx, cy]);
    assert.ok(map.root.querySelectorAll('.st-box').filter(node => node.classList.contains('faded')).length > 500, 'other steps fade');
    press('Enter');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(map.root.querySelectorAll('.st-box').find(node => node.classList.contains('current'))?.dataset.drag, 'step:f5.py#scrape_page', 'Enter again: the next hit');
    press('Escape');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(map.root.querySelector('#st-map-search').value, '', 'cleared');
    assert.equal(map.world.getAttribute('transform'), before, 'the view before the search is back');
    assert.equal(map.root.querySelectorAll('rect.st-frame-bg').length, 0, 'and its folded frames');
  } finally { map.done(); }
});

test('Expand all: data boxes and part-of edges only in this mode; clicking a step lights its call path', async () => {
  const map = await bigMap();
  try {
    const count = () => ({ data: map.root.querySelectorAll('.st-databox-fo').length, partof: map.root.querySelectorAll('.st-map-partof').length });
    await map.zoomTo(1.6);
    assert.deepEqual(count(), { data: 0, partof: 0 }, 'not at L2');
    map.root.dispatch('keydown', { key: 'E', target: map.root });
    map.expand();
    await map.tick();
    assert.deepEqual(count(), { data: 2, partof: 1 });
    assert.ok(map.root.querySelectorAll('.st-map-data').length >= 2, 'read and write edges');
    // Click fn10 in stage 3: its caller and callee light up, the call links are drawn, the rest fades.
    map.canvas.dispatch('keydown', { key: '0', target: map.canvas });
    await new Promise(resolve => setTimeout(resolve, 400));
    const target = map.boxOf('s3', 10);
    assert.ok(target, 'the box is on the canvas');
    map.root.dispatch('click', { target });
    await map.tick();
    const cls = id => map.foOf(id)?.className || '';
    assert.match(cls('step:f3.py#fn9'), /onpath/); assert.match(cls('step:f3.py#fn11'), /onpath/);
    assert.match(cls('step:f3.py#fn20'), /faded/);
    assert.equal(map.root.querySelectorAll('.st-map-callpath').length, 2);
    map.root.dispatch('keydown', { key: 'Escape', target: map.root });
    map.root.dispatch('keydown', { key: 'e', target: map.root });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(count(), { data: 0, partof: 0 }, 'gone after Back to stages');
  } finally { map.done(); }
});

test('Expand all is restored after a reload: from the webview state, else from .yamori', async () => {
  let stored;
  const webState = { get: () => stored, set: value => { stored = value; } };
  const first = await bigMap({ webState });
  let saved;
  try {
    await first.zoomTo(0.8);
    first.root.dispatch('keydown', { key: 'e', target: first.root });
    first.expand();
    await new Promise(resolve => setTimeout(resolve, 700));
    saved = first.posts.filter(message => message.type === 'mapView').pop();
    assert.ok(saved && saved.part === 'p' && saved.value.expanded === true && saved.value.v === 1, 'saved to .yamori');
    assert.deepEqual(stored.mapView.p, saved.value, 'and to the webview state');
  } finally { first.done(); }
  // A reload: the webview state comes back.
  const second = await bigMap({ webState });
  try {
    await second.tick();
    assert.ok(second.root.querySelectorAll('button').some(node => /Back to stages/.test(node.children?.[0]?.text || '')), 'Expand all is on');
    const v = second.current();
    assert.ok(Math.abs(v.k - saved.value.k) < 0.01 && Math.abs(v.x - saved.value.x) <= 1 && Math.abs(v.y - saved.value.y) <= 1, 'the zoom and position: ' + JSON.stringify([v, saved.value]));
  } finally { second.done(); }
  // A new window: no webview state, the System reply carries meta('map_view:p').
  const third = await bigMap({ mapView: saved.value });
  try {
    await third.tick();
    assert.ok(third.root.querySelectorAll('button').some(node => /Back to stages/.test(node.children?.[0]?.text || '')), 'restored from .yamori');
    assert.ok(Math.abs(third.current().k - saved.value.k) < 0.01);
  } finally { third.done(); }
});

test('Expand all: 600 steps pan within a 20 ms frame', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1);
    map.root.dispatch('keydown', { key: 'e', target: map.root });
    map.expand();
    await new Promise(resolve => setTimeout(resolve, 150));
    map.times.length = 0;
    for (let i = 0; i < 30; i++) { map.canvas.dispatch('wheel', { deltaX: 20, deltaY: 15 }); await new Promise(resolve => setTimeout(resolve, 2)); }
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(map.times.length > 5, 'frames ran');
    const worst = Math.max(...map.times);
    assert.ok(worst <= 20, 'worst pan frame ' + worst.toFixed(1) + ' ms');
  } finally { map.done(); }
});

test('a project at database revision 0 still rebuilds the canvas when steps and extras arrive', async () => {
  const map = await bigMap({ rev: 0 });
  try {
    map.root.dispatch('keydown', { key: 'e', target: map.root });
    map.expand();
    await map.tick();
    assert.equal(map.root.querySelectorAll('.st-databox-fo').length, 2);
    assert.equal(map.root.querySelectorAll('rect.st-frame-bg').length, 12);
  } finally { map.done(); }
});

test('What changed: the changed stages light up on the canvas and the panel lists the changes', async () => {
  const map = await bigMap();
  try {
    const button = map.root.ownerDocument.createElement('button'); button.dataset.act = 'mapChanges';
    map.root.dispatch('click', { target: button });
    map.view.receive({ type: 'map/changes', req: 99999, part: 'p', rev: 1, stages: 12, items: [{ id: 5, stage_id: 's2', stage_name: 'Stage 2', summary: 'Now retries the fetch.', at: Date.now(), files: ['f2.py'],
      steps: [{ file: 'f2.py', symbol: 'fn1', line: 11, before: 'PURPOSE: Fetch the page.\nSTEPS:\n- fetch once', after: 'PURPOSE: Fetch the page.\nSTEPS:\n- fetch once\n- retry twice with `backoff`' }] }] });
    await map.tick();
    assert.equal(map.root.querySelectorAll('.st-map-change').length, 1, 'the change is listed');
    assert.ok(map.root.querySelector('div.st-canvas2'), 'beside the canvas');
    const changed = map.root.querySelectorAll('.st-map-card').filter(node => node.classList.contains('changed'));
    assert.deepEqual(changed.map(node => node.dataset.id), ['s2'], 'only the changed stage is lit');
    assert.equal(map.root.querySelectorAll('.st-map-cell').filter(cell => cell.classList.contains('far')).length, 11, 'the others fade');
    // The pseudocode reads like the Read tab: field labels and bullets, added lines marked, no raw markers.
    assert.deepEqual(map.root.querySelectorAll('.st-pdiff-label').map(node => node.children[0].text), ['purpose', 'steps']);
    const added = map.root.querySelectorAll('.st-pdiff-row').filter(row => row.classList.contains('add'));
    assert.equal(added.length, 1); assert.ok(added[0].querySelector('.st-pdiff-bullet'), 'a bullet');
    assert.ok(!map.root.querySelector('.st-pdiff-mark') && !map.root.querySelector('.st-pdiff-num'), 'no + marks or line numbers');
  } finally { map.done(); }
});

test('you are here: the step box holding the editor line is marked on the canvas, without a render', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(1.6);
    await map.tick();
    const mounted = map.root.querySelectorAll('.st-mapbox')[0], stage = mounted.dataset.stage, position = Number(mounted.dataset.position);
    const row = map.rows[stage][position], renders = map.root.replaced;
    map.view.receive({ type: 'map/here', req: 99999, part: 'p', stage, step: position, file: map.stages[row.f].files[0], line: row.line_start + 1 });
    await map.tick();
    assert.ok(map.boxOf(stage, position).classList.contains('here'), 'marked');
    assert.equal(map.root.querySelectorAll('.st-mapbox').filter(node => node.classList.contains('here')).length, 1, 'only that one');
    assert.equal(map.root.replaced, renders, 'no render');
  } finally { map.done(); }
});

test('input and output files show at every level: beside the stage cards, linked to the stages that use them', async () => {
  const map = await bigMap();
  try {
    assert.ok(map.posts.some(message => message.type === 'map/assets' && message.part === 'p'), 'asked with the System layer');
    map.assets();
    await map.tick();
    assert.equal(map.root.querySelectorAll('.st-databox-fo').length, 2, 'at the overview');
    assert.equal(map.root.querySelectorAll('.st-map-data').length, 3, 'one edge per file and stage');
    const input = map.root.querySelectorAll('.st-box').find(node => node.dataset.drag === 'data:d1'), output = map.root.querySelectorAll('.st-box').find(node => node.dataset.drag === 'data:d2');
    assert.ok(+input.getAttribute('x') < map.frameAt('s0').x, 'inputs on the left');
    assert.ok(+output.getAttribute('x') > map.frameAt('s2').x, 'outputs on the right');
    // Click the terms: the stages that read it stay, the rest fade.
    map.root.dispatch('click', { target: input.children[0] });
    await map.tick();
    const faded = map.root.querySelectorAll('.st-map-cell').filter(cell => cell.classList.contains('nohit')).map(cell => cell.children[0].dataset.id).sort();
    assert.equal(faded.length, 10); assert.ok(!faded.includes('s0') && !faded.includes('s4'));
    // Zoomed in, the edges go to the step boxes.
    await map.zoomTo(1.6);
    assert.equal(map.root.querySelectorAll('.st-databox-fo').length, 2, 'still there at L2');
  } finally { map.done(); }
});

const buttonWith = (root, act) => root.querySelectorAll('button').find(node => node.dataset.act === act);

test('Enlarge: the map fills the panel (page header aside), Esc comes back, the view stays', async () => {
  const map = await bigMap();
  try {
    const before = map.world.getAttribute('transform');
    map.root.dispatch('click', { target: buttonWith(map.root, 'mapFull') });
    await map.tick();
    assert.ok(map.root.classList.contains('st-map-full'), 'full view');
    assert.match(buttonWith(map.root, 'mapFull').children[0].text, /Exit full view/);
    map.root.dispatch('keydown', { key: 'Escape', target: map.root });
    await map.tick();
    assert.ok(!map.root.classList.contains('st-map-full'), 'Esc: back to the page');
    assert.equal(map.world.getAttribute('transform'), before, 'same zoom and place');
  } finally { map.done(); }
});


test('Expand all: every stage open, fitted to the width from the top; Back to stages returns to the view before', async () => {
  const map = await bigMap();
  try {
    await map.zoomTo(0.9);
    const before = map.world.getAttribute('transform');
    map.root.dispatch('keydown', { key: 'e', target: map.root });
    map.expand();
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(map.root.querySelectorAll('rect.st-frame-bg').length, 12, 'every frame open');
    const v = map.current(), first = map.frameAt('s0');
    assert.ok(v.k >= 0.6 - 1e-6 && v.k <= 1, 'readable: k ' + v.k);
    assert.ok(Math.abs(first.y * v.k + v.y - 24) <= 40, 'the first row at the top');
    map.root.dispatch('keydown', { key: 'e', target: map.root });
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(map.world.getAttribute('transform'), before, 'the view from before');
  } finally { map.done(); }
});

test('Workflows canvas above the stages: draggable cards, links and shared code, search counts; a click opens one', async () => {
  const map = await bigMap({ parts: [{ id: 'p', name: 'Billing' }, { id: 'q', name: 'Publish' }, { id: 'r', name: 'Report' }] });
  try {
    assert.ok(map.posts.some(message => message.type === 'map/parts'), 'asks for the workflows');
    map.view.receive({ type: 'map/parts', req: 99999, rev: 1,
      parts: [{ id: 'p', name: 'Billing', summary: 'Finds invoices.', files: 4, stages: [{ id: 's0', name: 'Set up' }, { id: 's1', name: 'Propose' }], behaviors: { ai: 3 } },
        { id: 'q', name: 'Publish', summary: 'Writes posts.', files: 2, pending: 2, stages: [{ id: 't0', name: 'Draft' }], behaviors: {} },
        { id: 'r', name: 'Report', summary: 'Sums up.', files: 1, stages: [{ id: 'u0', name: 'Count' }], behaviors: {} }],
      links: [{ from: 'p', to: 'q', label: 'hands invoices to' }], codeLinks: [{ from: 'r', to: 'p' }],
      shared: [{ id: 'code:lib', folder: 'lib', name: 'lib', files: 3, about: '', usedBy: ['p', 'q'] }] });
    await map.tick();
    assert.equal(map.root.querySelectorAll('.st-part-card').length, 3, 'every workflow');
    assert.ok(map.root.querySelector('div.st-canvas2.st-map-canvaswrap') || map.root.querySelectorAll('div.st-canvas2').length === 2, 'its own canvas, beside the stages canvas');
    assert.equal(map.root.querySelectorAll('.st-part-shared').length, 1);
    assert.equal(map.root.querySelectorAll('.st-parts-edge').length, 4, 'a flow link, a code link, two shared-code uses');
    assert.ok(map.root.querySelectorAll('.st-part-card').some(card => card.dataset.id === 'p' && card.classList.contains('current')), 'the one shown below is marked');
    // Drag a workflow: saved for the whole project.
    const strip = map.root.querySelectorAll('div.st-canvas2')[0], card = map.root.querySelectorAll('.st-part-card').find(node => node.dataset.id === 'r');
    strip.dispatch('pointerdown', { target: card, clientX: 10, clientY: 10, pointerId: 3 });
    strip.dispatch('pointermove', { target: card, clientX: 90, clientY: 40, pointerId: 3 });
    strip.dispatch('pointerup', { target: card, clientX: 90, clientY: 40, pointerId: 3 });
    const saved = map.posts.filter(message => message.type === 'layout').pop();
    assert.equal(saved.key, 'map:_all:parts'); assert.ok(saved.all['part:r'], 'its place is saved');
    // Search covers every workflow: counts on the cards, the others fade.
    const field = map.root.querySelector('#st-map-search'); field.value = 'draft post'; map.root.dispatch('input', { target: field });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.ok(map.posts.some(message => message.type === 'map/search' && message.q === 'draft post'), 'searched across workflows');
    map.view.receive({ type: 'map/search', req: 99999, q: 'draft post', scope: 'all', rev: 1, hits: [{ part: 'q', partName: 'Publish', stage: 't0', stageName: 'Draft', position: 0, what: 'Drafts the post', symbol: 'draft', file: 'q.py', line: 1 }] });
    await map.tick();
    const cards = map.root.querySelectorAll('.st-part-card');
    assert.equal(cards.find(node => node.dataset.id === 'q').querySelector('.st-map-hits').textContent, '1');
    assert.ok(cards.find(node => node.dataset.id === 'p').classList.contains('faded'));
    // Click a workflow: it opens below.
    await new Promise(resolve => setTimeout(resolve, 320));
    map.root.dispatch('click', { target: cards.find(node => node.dataset.id === 'q') });
    assert.ok(map.posts.some(message => message.type === 'map/open' && message.part === 'q'), 'opens that workflow');
  } finally { map.done(); }
});

test('a file\'s journey: what reads it, what that hands on, the files written and their readers, listed stage by stage', async () => {
  const map = await bigMap();
  try {
    map.assets();
    map.view.receive({ type: 'map/calls', req: 99999, part: 'p', rev: 1, calls: { 'f0.py#fn1': ['f0.py#fn2'], 'f2.py#fn0': ['f2.py#fn3'] } });
    await map.tick();
    const terms = map.root.querySelectorAll('.st-box').find(node => node.dataset.drag === 'data:d1');
    map.root.dispatch('click', { target: terms.children[0] });
    await map.tick();
    const panel = map.root.querySelector('.st-journey');
    assert.ok(panel, 'the journey panel');
    const stages = panel.querySelectorAll('.st-journey-stage').map(node => node.dataset.id);
    assert.deepEqual(stages, ['s0', 's4'], 'the stages that read the terms, in order');
    const listed = () => map.root.querySelector('.st-journey').querySelectorAll('.st-journey-step').map(node => node.dataset.stage + ':' + node.dataset.position);
    assert.ok(listed().includes('s0:1') && !listed().includes('s0:2'), 'the reader first; what it calls folded');
    map.root.dispatch('click', { target: map.root.querySelectorAll('button').find(node => node.dataset.act === 'mapJourneyMore' && node.dataset.id === 's0') });
    await map.tick();
    assert.ok(listed().includes('s0:2'), 'and shown on request');
    assert.ok(map.root.querySelectorAll('.st-map-data').some(edge => edge.classList.contains('hot')), 'its links are bold');
    const faded = map.root.querySelectorAll('.st-map-cell').filter(cell => cell.classList.contains('nohit')).length;
    assert.equal(faded, 10, 'other stages fade');
    // Esc clears it.
    map.root.dispatch('keydown', { key: 'Escape', target: map.root });
    await map.tick();
    assert.ok(!map.root.querySelector('.st-journey'));
  } finally { map.done(); }
});

// One small model per language the map reads: a GPT-like class whose parts include a Block.
const INSIDE_FIXTURES = {
  'model.py': ['GPT', 'Block', `import torch.nn as nn

class Block(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.ln = nn.LayerNorm(n)
        self.attn = nn.Linear(n, n)
        self.mlp = nn.Linear(n, n)

    def forward(self, x):
        x = x + self.attn(self.ln(x))
        x = x + self.mlp(x)
        return x

class GPT(nn.Module):
    def __init__(self, n=8):
        super().__init__()
        self.wte = nn.Embedding(10, n)
        self.block = Block(n)
        self.head = nn.Linear(n, 10)

    def forward(self, idx):
        x = self.wte(idx)
        x = self.block(x)
        return self.head(x)
`],
  'model.js': ['GPT', 'Block', `class Block {
  constructor(n) {
    this.attn = new Attention(n);
    this.mlp = new Mlp(n);
  }
  forward(x) {
    x = this.attn.forward(x);
    return this.mlp.forward(x);
  }
}
class GPT {
  constructor(n) {
    this.wte = new Embedding(10, n);
    this.block = new Block(n);
    this.head = new Linear(n, 10);
  }
  forward(idx) {
    const x = this.wte.forward(idx);
    return this.head.forward(this.block.forward(x));
  }
}
`],
  'model.ts': ['GPT', 'Block', `class Block {
  private attn: Attention;
  private mlp: Mlp;
  constructor(n: number) {
    this.attn = new Attention(n);
    this.mlp = new Mlp(n);
  }
  forward(x: Tensor): Tensor {
    x = this.attn.forward(x);
    return this.mlp.forward(x);
  }
}
export class GPT {
  private wte: Embedding;
  private block: Block;
  private head: Linear;
  constructor(n: number) {
    this.wte = new Embedding(10, n);
    this.block = new Block(n);
    this.head = new Linear(n, 10);
  }
  forward(idx: Tensor): Tensor {
    const x = this.wte.forward(idx);
    return this.head.forward(this.block.forward(x));
  }
}
`],
  'Gpt.java': ['Gpt', 'Block', `package nano;
class Block {
  private final Attention attn;
  private final Mlp mlp;
  Block(int n) { attn = new Attention(n); mlp = new Mlp(n); }
  Tensor forward(Tensor x) { return mlp.forward(attn.forward(x)); }
}
public class Gpt {
  private final Embedding wte;
  private final Block block;
  private Linear head;
  public Gpt(int n) {
    this.wte = new Embedding(10, n);
    this.block = new Block(n);
    head = new Linear(n, 10);
  }
  public Tensor forward(Tensor idx) {
    Tensor x = wte.forward(idx);
    x = block.forward(x);
    return head.forward(x);
  }
}
`],
  'model.go': ['Model', 'Block', `package nano

type Model struct {
	wte    *Embedding
	blocks []*Block
	head   *Linear
}

func NewModel(cfg Config) *Model {
	m := &Model{
		wte:  NewEmbedding(cfg.Vocab, cfg.Dim),
		head: NewLinear(cfg.Dim, cfg.Vocab),
	}
	for i := 0; i < cfg.Layers; i++ {
		m.blocks = append(m.blocks, NewBlock(cfg))
	}
	return m
}

func (g *Model) Forward(idx []int) []float32 {
	x := g.wte.Lookup(idx)
	for _, b := range g.blocks {
		x = b.Apply(x)
	}
	return g.head.Apply(x)
}

type Block struct {
	attn *Attention
	mlp  *Mlp
}

func NewBlock(cfg Config) *Block { return &Block{attn: NewAttention(cfg), mlp: NewMlp(cfg)} }

func (b *Block) Apply(x []float32) []float32 { return b.mlp.Apply(b.attn.Apply(x)) }
`],
  'model.rs': ['Gpt', 'Block', `pub struct Block {
    attn: CausalSelfAttention,
    mlp: Mlp,
}

impl Block {
    pub fn new(cfg: &Config) -> Result<Self> {
        let attn = CausalSelfAttention::new(cfg)?;
        Ok(Self { attn, mlp: Mlp::new(cfg)? })
    }
    fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        let xs = self.attn.forward(xs)?;
        self.mlp.forward(&xs)
    }
}

pub struct Gpt { wte: Embedding, h: Vec<Block>, lm_head: Linear }

impl Gpt {
    pub fn load(cfg: &Config) -> Result<Self> {
        let wte = embedding(cfg.vocab, cfg.n_embd)?;
        let h = (0..cfg.n_layer).map(|_| Block::new(cfg)).collect::<Result<Vec<_>>>()?;
        Ok(Self { wte, h, lm_head: linear(cfg.n_embd, cfg.vocab)? })
    }
    pub fn forward(&self, idx: &Tensor) -> Result<Tensor> {
        let mut x = self.wte.forward(idx)?;
        for block in self.h.iter() { x = block.forward(&x)?; }
        self.lm_head.forward(&x)
    }
}
`]
};

for (const [file, [root, part, text]] of Object.entries(INSIDE_FIXTURES)) {
  test('inside a class on the map (' + file.split('.').pop() + '): its parts as a diagram, Look inside ' + part + ', step through, Esc back', async () => {
    const projectMap = require('yamori/internal/project/graph.cjs');
    const { partLayers } = require('yamori/internal/stages/layers');
    const record = await new projectMap.Indexer().extract(file, text);
    const layers = partLayers(record.defs.filter(def => def.kind === 'class').map(def => ({ file, def })), new Map([[file, text]]));
    const rootKey = file + '#' + root, partKey = file + '#' + part, anatomy = layers[rootKey];
    assert.ok(anatomy, 'the class is read in ' + file);
    assert.ok(anatomy.layers.some(layer => layer.own === partKey), root + ' is built from ' + part);
    const map = await bigMap();
    try {
      map.view.receive({ type: 'map/layers', req: 99999, part: 'p', rev: 1, layers });
      const open = map.root.ownerDocument.createElement('button');
      Object.assign(open.dataset, { act: 'mapInside', stage: 's1', position: '0', key: rootKey });
      map.root.dispatch('click', { target: open });
      await map.tick();
      const nodes = map.root.querySelectorAll('.st-inside-node'), flow = anatomy.flow;
      assert.equal(nodes.length, flow.nodes.length + anatomy.layers.filter(layer => !layer.op && layer.unused).length, 'a box per step of its flow');
      assert.ok(map.root.querySelectorAll('.st-inside-edge').length >= 1, 'arrows between them');
      assert.equal(map.root.querySelector('.st-inside-panel').querySelector('h2').children[0].text, root, 'the class in the panel');
      // Look inside the part that is a class of its own.
      const look = map.root.querySelectorAll('button').find(node => node.dataset.act === 'inLook' && node.dataset.ref === partKey);
      assert.ok(look, 'Look inside ' + part);
      map.root.dispatch('click', { target: look });
      await map.tick();
      assert.equal(map.root.querySelector('.st-inside-panel').querySelector('h2').children[0].text, part, 'now inside ' + part);
      assert.equal(map.root.querySelectorAll('.st-inside-node').length, layers[partKey].flow.nodes.length + layers[partKey].layers.filter(layer => !layer.op && layer.unused).length);
      // Step through it.
      map.root.dispatch('click', { target: map.root.querySelectorAll('button').find(node => node.dataset.act === 'inWalk') });
      await map.tick();
      assert.match(map.root.querySelector('.st-inside-panel').querySelector('.st-eyebrow').children[0].text, /^Step 1 of \d+/);
      map.root.dispatch('keydown', { key: ']', target: map.root });
      await map.tick();
      assert.match(map.root.querySelector('.st-inside-panel').querySelector('.st-eyebrow').children[0].text, /^Step 2 of/);
      // Esc: stop the walk, back to the class, back to the map.
      for (let i = 0; i < 3; i++) map.root.dispatch('keydown', { key: 'Escape', target: map.root });
      await map.tick();
      assert.ok(!map.root.querySelector('.st-inside-node') && map.root.querySelector('div.st-canvas2'), 'back on the map');
    } finally { map.done(); }
  });
}

test('a class step offers its diagram: ◇ Inside on its row in the Stage panel', async () => {
  const map = await bigMap();
  try {
    map.root.dispatch('click', { target: map.root.querySelectorAll('.st-map-card').find(node => node.dataset.id === 's1') });
    map.stagePanel('s1');
    await map.tick();
    const buttons = map.root.querySelectorAll('button').filter(node => node.dataset.act === 'mapInside');
    assert.deepEqual([...new Set(buttons.map(node => node.dataset.key))].sort(), ['f1.py#Layer', 'f1.py#Model'], 'on its row (and on its box once the stage is zoomed in)');
  } finally { map.done(); }
});

test('pressing a class (its box or its row) opens what it is made of, not its source', async () => {
  const map = await bigMap();
  try {
    map.root.dispatch('click', { target: map.root.querySelectorAll('.st-map-card').find(node => node.dataset.id === 's1') });
    map.stagePanel('s1');
    await new Promise(resolve => setTimeout(resolve, 300));
    const jumps = () => map.posts.filter(message => message.type === 'jump').length, before = jumps();
    const box = map.boxOf('s1', 0);
    assert.ok(box, 'the Model class box is on the canvas');
    map.root.dispatch('click', { target: box });
    map.view.receive({ type: 'map/layers', req: 99999, part: 'p', rev: 1, layers: {} });
    await map.tick();
    assert.ok(map.posts.some(message => message.type === 'map/layers'), 'asks for the class');
    assert.equal(jumps(), before, 'no source peek');
    const bar = map.root.querySelector('.st-inside-bar');
    assert.ok(bar, 'the Inside layer is open');
    assert.ok(bar.querySelectorAll('button').some(node => node.dataset.act === 'jump' && node.dataset.file === 'f1.py'), 'the source is one click away');
    // Back, then the row of the other class.
    map.root.dispatch('click', { target: bar.querySelectorAll('button').find(node => node.dataset.act === 'inBack') });
    await map.tick();
    const row = map.root.querySelectorAll('.st-map-row').find(node => node.dataset.position === '1');
    map.root.dispatch('click', { target: row });
    await map.tick();
    assert.ok(map.root.querySelector('.st-inside-bar'), 'its row opens it too');
    assert.equal(jumps(), before, 'still no source peek');
  } finally { map.done(); }
});
