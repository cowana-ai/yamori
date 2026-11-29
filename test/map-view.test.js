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

test('stage view styles go through the CSSOM: the panel\'s CSP (style-src nonce) drops style attributes, which once stacked every card at 0,0', () => {
  const { mountStages } = require('../src/views/stages');
  const applied = [], attributes = [];
  const fakeElement = tag => ({ tagName: tag.toUpperCase(), dataset: {}, style: { set cssText(value) { applied.push(value); } }, setAttribute(name) { attributes.push(name); }, append() {}, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } });
  const doc = { createElement: fakeElement, createElementNS: (_ns, tag) => fakeElement(tag), createTextNode: text => ({ text }) };
  const root = { ...fakeElement('section'), ownerDocument: doc, clientWidth: 900, replaceChildren() {}, scrollTop: 0, contains: () => true };
  global.ResizeObserver = undefined;
  const view = mountStages(root, () => {});
  view.update({ layered: true, mapped: true, repo: 'x' });
  view.receive({ type: 'map/system', req: 0, part: 'p', parts: [{ id: 'p', name: 'P' }], stages: [{ id: 'a', position: 0, name: 'A', gist: 'g', input: 'i', output: 'o', steps: 1, files: ['f.py'], fileCount: 1 }], rev: 1 });
  assert.ok(applied.some(value => /left:\s*\d+px/.test(value)), 'card positions are set through element.style');
  assert.ok(!attributes.includes('style'), 'never as a style attribute');
});
