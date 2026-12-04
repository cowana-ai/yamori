'use strict';
// Layout rules for the map canvas, kept pure so they can be tested: where stage
// frames sit, how arrows run between them, and which level of detail a zoom shows.
// The stage webview gets these through stagesClient().

const FRAME = { W: 260, cardH: 150, gapX: 56, gapY: 64, pad: 32 };

// Columns for a part: at most 3 for up to 9 stages, otherwise up to 5.
function frameColumns(count) { return count <= 9 ? Math.max(1, Math.min(3, count)) : Math.min(5, Math.ceil(Math.sqrt(count * 1.6))); }

// frames: [{ id, h }] in reading order. Every frame is FRAME.W wide, so opening one only
// changes heights; a row is as tall as its tallest frame. saved: { [id]: { x, y } }
// absolute positions the founder dragged to. A saved frame that would overlap one
// already placed is nudged down by the overlap (not saved). Returns rects by id,
// each row's bottom (for routing under a row) and the world bounds.
function frameLayout(frames, { cols = frameColumns(frames.length), saved = {} } = {}) {
  const { W, gapX, gapY, pad } = FRAME, rects = new Map(), rowBottoms = [];
  const rows = [];
  frames.forEach((frame, index) => { const row = Math.floor(index / cols); (rows[row] || (rows[row] = [])).push({ ...frame, col: index % cols, row }); });
  let y = pad;
  for (const row of rows) {
    const tall = Math.max(...row.map(frame => frame.h));
    for (const frame of row) rects.set(frame.id, { x: pad + frame.col * (W + gapX), y, w: W, h: frame.h, row: frame.row, col: frame.col });
    rowBottoms.push(y + tall); y += tall + gapY;
  }
  // Saved places win; overlaps are pushed down until clear.
  const placed = [];
  for (const frame of frames) {
    const rect = rects.get(frame.id), mine = saved[frame.id];
    if (mine && Number.isFinite(mine.x) && Number.isFinite(mine.y)) { rect.x = mine.x; rect.y = mine.y; rect.saved = true; }
    for (let guard = 0; guard < 50; guard++) {
      const hit = placed.find(other => rect.x < other.x + other.w && other.x < rect.x + rect.w && rect.y < other.y + other.h && other.y < rect.y + rect.h);
      if (!hit || !rect.saved) break;
      rect.y = hit.y + hit.h + 16; rect.nudged = true;
    }
    placed.push(rect);
  }
  const all = [...rects.values()];
  const minX = Math.min(...all.map(rect => rect.x)), minY = Math.min(...all.map(rect => rect.y));
  const bounds = all.length ? { x: Math.min(0, minX - pad), y: Math.min(0, minY - pad), w: Math.max(...all.map(rect => rect.x + rect.w)) + pad - Math.min(0, minX - pad), h: Math.max(...all.map(rect => rect.y + rect.h)) + pad - Math.min(0, minY - pad) } : { x: 0, y: 0, w: 1, h: 1 };
  return { rects, rowBottoms, cols, bounds };
}

// The flow arrow from one frame to the next, orthogonal: along a row through the
// gutter; to a frame below, down into the gap above it, across, and down into it.
function framePath(a, b, { gapY = FRAME.gapY } = {}) {
  const sameRow = Math.abs(a.y - b.y) < Math.min(a.h, b.h) / 2 && b.x >= a.x + a.w;
  if (sameRow) {
    const y1 = a.y + Math.min(a.h, b.h, FRAME.cardH) / 2, y2 = b.y + Math.min(a.h, b.h, FRAME.cardH) / 2, mid = (a.x + a.w + b.x) / 2;
    return y1 === y2 ? [[a.x + a.w, y1], [b.x, y2]] : [[a.x + a.w, y1], [mid, y1], [mid, y2], [b.x, y2]];
  }
  const bus = b.y > a.y + a.h ? b.y - Math.min(gapY / 2, (b.y - (a.y + a.h)) / 2) : Math.max(a.y + a.h, b.y + b.h) + gapY / 2;
  if (b.y > a.y + a.h) return [[a.x + a.w / 2, a.y + a.h], [a.x + a.w / 2, bus], [b.x + b.w / 2, bus], [b.x + b.w / 2, b.y]];
  // Backwards or sideways (frames dragged out of order): under both, then up into the target's left side.
  const gutter = b.x - FRAME.gapX / 2;
  return [[a.x + a.w / 2, a.y + a.h], [a.x + a.w / 2, bus], [gutter, bus], [gutter, b.y + Math.min(b.h, FRAME.cardH) / 2], [b.x, b.y + Math.min(b.h, FRAME.cardH) / 2]];
}

// An edge between two frames on demand (stage I/O, a trace hop): down out of the
// source into the gap under its row (rowBottom), along that gap to the gutter left
// of the target's column, along the gutter, and into the target's left side.
// lane (−6…6) keeps parallel edges apart.
function routeRects(a, b, lane = 0, { rowBottom = a.y + a.h, gapX = FRAME.gapX, gapY = FRAME.gapY } = {}) {
  const x = a.x + a.w / 2 + lane * 6, bus = rowBottom + gapY / 2 + lane * 3, gutter = b.x - gapX / 2 + lane * 3, end = b.y + Math.min(b.h, FRAME.cardH) / 2 + lane * 6;
  return [[x, a.y + a.h], [x, bus], [gutter, bus], [gutter, end], [b.x, end]];
}

// Which level of detail a zoom shows, with hysteresis so a pinch around a threshold
// does not flicker: steps open at 1.45 and close below 1.30; the outline starts at
// 1.15 and ends below 1.05.
function nextLevel(k, current = 'L0') {
  if (current === 'L2') return k >= 1.30 ? 'L2' : k >= 1.05 ? 'L1' : 'L0';
  if (k >= 1.45) return 'L2';
  if (current === 'L1') return k >= 1.05 ? 'L1' : 'L0';
  return k >= 1.15 ? 'L1' : 'L0';
}
// Expand all, zoomed out, degrades by size instead of collapsing.
function sizeLevel(k, current = 'full') {
  if (current === 'full') return k >= 0.56 ? 'full' : k >= 0.35 ? 'title' : 'bar';
  if (current === 'title') return k >= 0.6 ? 'full' : k >= 0.33 ? 'title' : 'bar';
  return k >= 0.6 ? 'full' : k >= 0.37 ? 'title' : 'bar';
}
// Does a world rectangle meet the viewport grown by one screen in every direction?
function inView(rect, viewport, margin = 1) {
  const mx = viewport.w * margin, my = viewport.h * margin;
  return rect.x + rect.w >= viewport.x - mx && rect.x <= viewport.x + viewport.w + mx && rect.y + rect.h >= viewport.y - my && rect.y <= viewport.y + viewport.h + my;
}

module.exports = { FRAME, frameColumns, frameLayout, framePath, routeRects, nextLevel, sizeLevel, inView };
