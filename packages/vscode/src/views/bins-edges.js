'use strict';
// The edges of the map: the line between the map and a panel beside or under it is dragged to give one
// or the other more room, and the arrow keys move it when it has the focus. Two of them: the history's
// top edge, and the edge of whatever is docked beside the map (a feature, a process, a file, Compare,
// an agent, the agents' logs), which is that panel's top edge where the page is narrow and the panel
// sits under the map. The sizes are CSS variables on the map's page (BINS_STYLE, TIMELINE_STYLE), kept
// as long as the page is open. The map draws itself again in the room that is left (its ResizeObserver).
//
// Like the other bins-* parts: createBinsEdges gets what it uses from the map, and the page script
// defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsEdges({ el, h, mapwrap, panels, timelineView }) {
  // An arrow key's step, and what stays of the map and of a panel however far an edge is dragged. The
  // map's own least width is in BINS_STYLE too, for a window made smaller later.
  const STEP = 24, MAP = { w: 360, h: 120 }, PANEL = { w: 260, h: 110 }, NARROW = 760;
  const sizes = {};
  let moved = false;
  const clamp = (value, { min, max }) => Math.round(Math.max(min, Math.min(Math.max(min, max), value)));
  const narrow = () => (mapwrap.clientWidth || 0) <= NARROW;
  const docked = () => panels().find(panel => !panel.hidden);
  // Room above the history, which a panel under the map shares with it.
  const above = () => Math.max(1, (mapwrap.clientHeight || 0) - timelineView.room().now);
  // Which size the side edge moves: a docked panel's (a process has its own, wider one) or the logs'.
  const which = () => (docked() ? (mapwrap.classList.contains('bn-pr-wide') && !narrow() ? 'wide' : 'dock') : 'logs') + (narrow() ? '-h' : '-w');

  const side = {
    vertical: narrow,
    name: () => (narrow() ? 'Panel height' : 'Panel width'),
    room() {
      const panel = docked() || mapwrap.querySelector('.bn-tl-card');
      return narrow()
        ? { now: panel?.offsetHeight || 0, min: PANEL.h, max: above() - MAP.h }
        : { now: panel?.offsetWidth || 0, min: PANEL.w, max: (mapwrap.clientWidth || 0) - MAP.w };
    },
    set(value) {
      const key = which(), size = clamp(value, this.room());
      sizes[key] = size;
      // Under the map it is a share of the room, so the map keeps its own when the history grows.
      el.style.setProperty('--' + key, narrow() ? String(size / above()) : size + 'px');
    },
  };
  const river = {
    vertical: () => true,
    name: () => 'History height',
    room: () => timelineView.room(),
    set: (value, by) => timelineView.resize(value, by),
  };

  function edge(part, className) {
    const node = h('div', { class: 'bn-edge ' + className, role: 'separator', tabindex: '0' });
    let from;
    // What a screen reader says of it: whose edge, and where it stands.
    function sync() {
      const room = part.room();
      node.setAttribute('aria-label', part.name());
      node.setAttribute('aria-orientation', part.vertical() ? 'horizontal' : 'vertical');
      for (const [name, value] of [['valuemin', room.min], ['valuemax', Math.max(room.min, room.max)], ['valuenow', room.now]]) node.setAttribute('aria-' + name, String(Math.round(value)));
    }
    const move = (value, by) => { moved = true; part.set(value, by); sync(); };
    // Up makes what is under the map taller, left makes what is beside it wider.
    const place = event => (part.vertical() ? event.clientY : event.clientX);
    node.addEventListener('pointerdown', event => {
      if (event.button) return;
      // Not the map's or the history's own drag, and no text is selected.
      event.stopPropagation?.();
      event.preventDefault?.();
      node.focus?.({ preventScroll: true });
      from = { at: place(event), size: part.room().now };
      node.setPointerCapture?.(event.pointerId);
      node.classList.add('on');
    });
    node.addEventListener('pointermove', event => {
      if (!from) return;
      const by = from.at - place(event);
      if (by) from.dragged = true;
      if (from.dragged) move(from.size + by);
    });
    const end = () => { from = undefined; node.classList.remove('on'); };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) node.addEventListener(name, end);
    node.addEventListener('keydown', event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const room = part.room(), more = part.vertical() ? 'ArrowUp' : 'ArrowLeft', less = part.vertical() ? 'ArrowDown' : 'ArrowRight';
      const by = { [more]: STEP, [less]: -STEP }[event.key];
      if (!by && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault?.();
      event.stopPropagation?.();
      move(by ? room.now + by : event.key === 'Home' ? room.min : room.max, by);
    });
    node.addEventListener('focus', sync);
    sync();
    return { node, sync };
  }
  const edges = [edge(side, 'side'), edge(river, 'river')];
  mapwrap.append(...edges.map(one => one.node));
  return {
    // The parts keep their places once an edge was moved, however the room changes.
    moved: () => moved,
    sync: () => { for (const one of edges) one.sync(); },
  };
}

const BINS_EDGES_STYLE = `
/* The edge between the map and a panel is its own handle: the pointer changes over it, and a line shows
   while it is under the pointer, dragged or has the keyboard. */
.st-bins .bn-edge { position: absolute; z-index: 32; outline: none; touch-action: none; user-select: none; }
.st-bins .bn-edge::after { content: ''; position: absolute; inset: 0; margin: auto; background: var(--bn-focus); opacity: 0; transition: opacity .12s; }
.st-bins .bn-edge:is(:hover, .on, :focus-visible)::after { opacity: 1; }
.st-bins .bn-edge.river { left: 0; right: 0; bottom: calc(var(--tl-river, 0px) - 5px); height: 9px; cursor: row-resize; }
.st-bins .bn-edge.river::after { height: 2px; }
.st-bins .bn-mapwrap:not(.bn-tl-on) > .bn-edge.river { display: none; }
.st-bins .bn-edge.side { display: none; top: 0; bottom: var(--tl-river, 0px); right: calc(var(--tl-card, var(--br-panel)) - 5px); width: 9px; cursor: col-resize; }
.st-bins .bn-edge.side::after { width: 2px; }
.st-bins .bn-mapwrap:is(.bn-br-docked, .bn-tl-on:not(.bn-tl-sidehid)):not(:has(> .bn-planview:not([hidden]))) > .bn-edge.side { display: block; }
@container (max-width: 760px) {
  .st-bins .bn-edge.side { top: auto; left: 0; right: 0; bottom: calc(var(--tl-river, 0px) + var(--tl-band, 45%) - 5px); width: auto; height: 9px; cursor: row-resize; }
  .st-bins .bn-edge.side::after { width: auto; height: 2px; }
}
@media (prefers-reduced-motion: reduce) { .st-bins .bn-edge::after { transition: none; } }
`;

module.exports = { createBinsEdges, BINS_EDGES_STYLE };
