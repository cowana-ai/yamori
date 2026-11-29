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
