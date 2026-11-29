'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { gridLayout, flowArrows } = require('../src/views/map-view');

const boxes = layout => layout.positions.map(place => ({ x: place.x, y: place.y, w: layout.cardW, h: layout.cardH }));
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

test('flow arrows go stage n → n+1 through the gutters and row gaps, never over a card', () => {
  for (const [count, width, compact] of [[9, 1200, false], [12, 1400, false], [7, 600, false], [9, 700, true]]) {
    const layout = gridLayout(count, width, { compact }), arrows = flowArrows(layout);
    assert.equal(arrows.length, count - 1);
    assert.deepEqual(arrows.map(arrow => [arrow.from, arrow.to]), Array.from({ length: count - 1 }, (_, index) => [index, index + 1]));
    for (const arrow of arrows) for (let index = 0; index + 1 < arrow.points.length; index++)
      for (const box of boxes(layout)) assert.ok(!crosses(arrow.points[index], arrow.points[index + 1], box), 'arrow ' + arrow.from + '→' + arrow.to + ' crosses a card');
    for (const arrow of arrows) for (let index = 0; index + 1 < arrow.points.length; index++) {
      const [a, b] = [arrow.points[index], arrow.points[index + 1]];
      assert.ok(a[0] === b[0] || a[1] === b[1], 'orthogonal');
    }
  }
});

test('selected-stage edges and trace hops never cross a card, whatever the pair (geometry)', () => {
  const { routeEdge } = require('../src/views/map-view');
  for (const [count, width] of [[9, 700], [8, 520], [12, 900], [5, 400]]) {
    const layout = gridLayout(count, width, { compact: true });
    for (let from = 0; from < count; from++) for (let to = 0; to < count; to++) {
      if (from === to) continue;
      for (const lane of [-6, -3, 0, 3, 6]) {
        const points = routeEdge(layout, from, to, lane);
        for (let index = 0; index + 1 < points.length; index++) {
          const [a, b] = [points[index], points[index + 1]];
          assert.ok(a[0] === b[0] || a[1] === b[1], 'orthogonal');
          for (const box of boxes(layout)) assert.ok(!crosses(a, b, box), `edge ${from}→${to} (lane ${lane}) crosses a card in a ${count}-stage map`);
        }
        assert.equal(points.at(-1)[0], layout.positions[to].x, 'ends on the target card\'s side');
      }
    }
  }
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
async function bigMap({ frames } = {}) {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section'), times = [];
  global.ResizeObserver = undefined;
  global.requestAnimationFrame = callback => setTimeout(() => { const start = performance.now(); callback(); times.push(performance.now() - start); }, 0);
  const view = mountStages(root, () => {});
  view.update({ layered: true, mapped: true, repo: 'x' });
  const stages = Array.from({ length: 12 }, (_, index) => ({ id: 's' + index, position: index, name: 'Stage ' + index, gist: 'g', input: 'i', output: 'o', steps: 50, files: ['f' + index + '.py'], fileCount: 1 }));
  view.receive({ type: 'map/system', req: 0, part: 'p', parts: [{ id: 'p', name: 'P' }], stages, rev: 1 });
  const rows = {};
  stages.forEach((stage, s) => { rows[stage.id] = Array.from({ length: 50 }, (_, i) => ({ position: i, what: 'Step ' + i + ' of stage ' + s + ' does a thing', symbol: 'fn' + i, f: s, line_start: i * 10 + 1, line_end: i * 10 + 9, ...(i % 7 === 3 ? { depth: 1 } : {}) })); });
  view.receive({ type: 'map/steps', req: 0, part: 'p', rev: 1, files: stages.map(stage => stage.files[0]), stages: rows });
  const tick = () => new Promise(resolve => setTimeout(resolve, 15));
  await tick();
  const canvas = root.querySelector('div.st-canvas2'), world = root.querySelector('g.st-world');
  const view_ = () => { const m = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(world.getAttribute('transform') || ''); return m ? { x: +m[1], y: +m[2], k: +m[3] } : { x: 0, y: 0, k: 1 }; };
  // A pinch (wheel + ctrlKey) at a screen point, to exactly the zoom asked.
  const zoomTo = async (k, at = { clientX: 450, clientY: 300 }) => { for (let guard = 0; guard < 20 && Math.abs(view_().k - k) > 0.002; guard++) { const ratio = Math.max(Math.exp(-0.39), Math.min(Math.exp(0.39), k / view_().k)); canvas.dispatch('wheel', { ctrlKey: true, deltaY: -100 * Math.log(ratio), ...at }); await tick(); } };
  const frameAt = id => { const fo = root.querySelectorAll('.st-frame').find(node => node.dataset.stage === id); return { x: +fo.getAttribute('x'), y: +fo.getAttribute('y') }; };
  return { root, view, canvas, world, times, tick, zoomTo, current: view_, frameAt, done: () => { delete global.requestAnimationFrame; } };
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
    assert.ok(Math.max(...map.times) <= 60, 'the switch fits in a frame (' + Math.max(...map.times).toFixed(1) + ' ms)');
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
