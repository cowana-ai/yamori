'use strict';
// The map's pan / zoom / drag surface (one per part), taken from the stage view's
// graphView. Retained-mode: the scene creates its nodes once and updates them in
// place; wheel, pinch and pan only set the transform of the world <g>, inside
// requestAnimationFrame, and never re-render the page. onView(k, viewport) fires at
// most once a frame so the scene can change level of detail and cull.
// It runs in the stage webview (stagesClient() puts it in the page script).
// html: the world is a <div> moved by a CSS transform (the bins map) instead of an
// SVG <g>. onTap fires for a press on empty space that did not move 4 px.

function createCanvas({ h, s, label = 'Map', minZoom = 0.15, maxZoom = 2.5, onView, onDrag, onDrop, onTap, reducedMotion, html = false }) {
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 16);
  const box = h('div', { class: 'st-canvas2' + (html ? ' st-canvas-html' : ''), tabindex: 0, role: 'application', 'aria-roledescription': 'zoomable map', 'aria-label': label });
  const svg = html ? undefined : s('svg', { class: 'st-canvas2-svg' }), world = html ? h('div', { class: 'st-world st-world-html' }) : s('g', { class: 'st-world' });
  if (svg) { svg.append(world); box.append(svg); } else box.append(world);
  let view = { k: 1, x: 0, y: 0 }, scheduled = false, notified = false, animation = 0, lastDrop = 0;
  const reduced = () => typeof reducedMotion === 'function' ? reducedMotion() : typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const size = () => ({ w: box.clientWidth || 900, h: box.clientHeight || 500 });
  // The part of the world on screen, in world units.
  const viewport = () => { const { w, h: height } = size(); return { x: -view.x / view.k, y: -view.y / view.k, w: w / view.k, h: height / view.k, k: view.k }; };
  const apply = html ? () => { world.style.transform = 'translate(' + view.x.toFixed(2) + 'px,' + view.y.toFixed(2) + 'px) scale(' + view.k.toFixed(5) + ')'; }
    : () => world.setAttribute('transform', 'translate(' + view.x.toFixed(1) + ' ' + view.y.toFixed(1) + ') scale(' + view.k.toFixed(4) + ')');
  function schedule() {
    if (scheduled) return; scheduled = true;
    raf(() => { scheduled = false; apply(); if (onView) onView(view.k, viewport()); });
  }
  const clamp = k => Math.max(minZoom, Math.min(maxZoom, k));
  // Resolves true when the view arrives, false when a newer gesture cancelled it.
  function setView(next, { animate = false, ms = 200 } = {}) {
    const target = { k: clamp(next.k ?? view.k), x: next.x ?? view.x, y: next.y ?? view.y };
    cancelAnimation();
    if (!animate || reduced()) { view = target; schedule(); return Promise.resolve(true); }
    const from = { ...view }, start = Date.now(), token = ++animation;
    return new Promise(resolve => {
      const step = () => {
        if (token !== animation) { resolve(false); return; }
        const t = Math.min(1, (Date.now() - start) / ms), e = t * (2 - t);
        view = { k: from.k + (target.k - from.k) * e, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e };
        apply(); if (onView) onView(view.k, viewport());
        if (t < 1) raf(step); else resolve(true);
      };
      raf(step);
    });
  }
  const cancelAnimation = () => { animation++; };
  // Zoom by a factor, keeping the world point under (px, py) on screen still.
  function zoomAt(factor, px, py, { animate = false } = {}) {
    const k = clamp(view.k * factor);
    if (px === undefined) { const { w, h: height } = size(); px = w / 2; py = height / 2; }
    const next = { k, x: px - (px - view.x) * k / view.k, y: py - (py - view.y) * k / view.k };
    if (animate) { setView(next, { animate: true }); return; }
    view = next; schedule();
  }
  const panBy = (dx, dy) => { view = { ...view, x: view.x + dx, y: view.y + dy }; schedule(); };
  // Fit a world rectangle in the free area (right: pixels covered by a side panel).
  // byWidth: fit the width only (a tall world is read from the top, panning down).
  function fit(rect, { right = 0, padding = 32, maxK = 1.1, minK, animate = false, byWidth = false, ms } = {}) {
    const { w, h: height } = size(), room = Math.max(120, w - right);
    let k = Math.min(maxK, (room - padding * 2) / Math.max(1, rect.w), byWidth ? Infinity : (height - padding * 2) / Math.max(1, rect.h));
    if (minK !== undefined) k = Math.max(k, minK);
    k = clamp(k);
    // Wider than the room even at the readable minimum: start at the left edge, not cropped on both sides.
    const x = rect.w * k > room - padding * 2 ? padding - rect.x * k : (room - rect.w * k) / 2 - rect.x * k;
    return setView({ k, x, y: Math.max(padding, (height - rect.h * k) / 2) - rect.y * k }, { animate, ms });
  }
  // Centre a world rectangle (centerHit), offset for a side panel; k optional.
  function centre(rect, { right = 0, k = view.k, animate = false } = {}) {
    const { w, h: height } = size(), room = w - right;
    setView({ k, x: room / 2 - (rect.x + rect.w / 2) * k, y: height / 2 - (rect.y + rect.h / 2) * k }, { animate });
  }
  // Pan just enough to show a world rectangle (revealSelected).
  function reveal(rect, { right = 0, margin = 24 } = {}) {
    const { w, h: height } = size(), room = w - right;
    const left = rect.x * view.k + view.x, top = rect.y * view.k + view.y, width = rect.w * view.k, tall = rect.h * view.k;
    let dx = 0, dy = 0;
    if (left < margin) dx = margin - left; else if (left + width > room - margin) dx = Math.max(margin - left, room - margin - (left + width));
    if (top < margin) dy = margin - top; else if (top + tall > height - margin) dy = Math.max(margin - top, height - margin - (top + tall));
    if (dx || dy) setView({ x: view.x + dx, y: view.y + dy }, { animate: true });
  }

  // --- pointer: drag a box (after 4 px), else pan; wheel: zoom or trackpad pan ---
  let pan, moving;
  box.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    const handle = event.target.closest?.('[data-drag]');
    if (handle && !event.target.closest('button.st-map-chev, a, input, textarea, select, summary')) { moving = { id: handle.dataset.drag, x: event.clientX, y: event.clientY, moved: false, pointer: event.pointerId }; return; }
    if (event.target.closest?.('button, [role="button"], a, input, textarea, select, summary, [data-bins="sourceOpen"], [data-act]')) return;
    cancelAnimation();
    pan = { x: event.clientX, y: event.clientY, v: { ...view }, moved: false }; box.setPointerCapture?.(event.pointerId); box.classList.add('dragging');
  });
  let pointer;
  const track = event => { const rect = box.getBoundingClientRect(); pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
  box.addEventListener('pointermove', event => {
    track(event);
    if (moving) {
      const dx = (event.clientX - moving.x) / view.k, dy = (event.clientY - moving.y) / view.k;
      if (!moving.moved && Math.hypot(dx * view.k, dy * view.k) < 4) return;
      if (!moving.moved) { moving.moved = true; box.setPointerCapture?.(moving.pointer); box.classList.add('moving'); }
      if (onDrag) onDrag(moving.id, dx, dy, false);
      return;
    }
    if (!pan) return;
    if (Math.hypot(event.clientX - pan.x, event.clientY - pan.y) >= 4) pan.moved = true;
    view = { ...pan.v, x: pan.v.x + event.clientX - pan.x, y: pan.v.y + event.clientY - pan.y }; schedule();
  });
  const stop = event => {
    if (moving?.moved) { lastDrop = Date.now(); if (onDrop) onDrop(moving.id, (event.clientX - moving.x) / view.k, (event.clientY - moving.y) / view.k); }
    const tap = pan && !pan.moved && event.type === 'pointerup';
    moving = undefined; pan = undefined;
    if (tap && onTap) onTap(event); box.classList.remove('dragging', 'moving');
  };
  box.addEventListener('pointerup', stop); box.addEventListener('pointercancel', stop);
  box.addEventListener('wheel', event => {
    // A scrolling document inside the map (a diff, a file) scrolls itself.
    if (event.target?.closest?.('[data-wheel="own"]')) return;
    event.preventDefault(); cancelAnimation();
    // A trackpad two-finger scroll pans; a wheel, Ctrl/⌘+wheel or a pinch (wheel + ctrlKey) zooms.
    if (!event.ctrlKey && !event.metaKey && !event.altKey && Math.abs(event.deltaY) < 40) { panBy(-event.deltaX, -event.deltaY); return; }
    const rect = box.getBoundingClientRect(), factor = event.ctrlKey && Math.abs(event.deltaY) < 40 ? Math.exp(-event.deltaY * 0.01) : event.deltaY < 0 ? 1.12 : 0.89;
    track(event);
    zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });
  box.addEventListener('pointerleave', () => { pointer = undefined; });
  // --- keyboard (the canvas itself has focus) ---
  box.addEventListener('keydown', event => {
    if (event.target !== box) return;
    const keys = { '+': () => zoomAt(1.2), '=': () => zoomAt(1.2), '-': () => zoomAt(1 / 1.2), '_': () => zoomAt(1 / 1.2), '0': () => api.onFit && api.onFit(),
      ArrowLeft: () => panBy(event.shiftKey ? 320 : 80, 0), ArrowRight: () => panBy(event.shiftKey ? -320 : -80, 0), ArrowUp: () => panBy(0, event.shiftKey ? 320 : 80), ArrowDown: () => panBy(0, event.shiftKey ? -320 : -80) };
    const run = keys[event.key];
    if (run && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); run(); }
  });
  const api = {
    el: box, svg, world,
    get view() { return { ...view }; },
    // Where the pointer is over the canvas (screen pixels), or undefined.
    get pointer() { return pointer; },
    size,
    setView, zoomAt, panBy, fit, centre, reveal, viewport,
    // A click right after a drag is not a click.
    justDropped: () => Date.now() - lastDrop < 300,
    toScreen: (x, y) => ({ x: x * view.k + view.x, y: y * view.k + view.y }),
    notifyOnce() { if (!notified) { notified = true; schedule(); } else schedule(); },
    onFit: undefined
  };
  return api;
}

module.exports = { createCanvas };
