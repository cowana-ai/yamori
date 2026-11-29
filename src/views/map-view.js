'use strict';
// In the webview these come from the page script (stagesClient); in Node from their modules.
const { createCanvas } = require('./canvas');
const { FRAME, frameLayout, framePath, routeRects, nextLevel, sizeLevel, inView } = require('./map-scene');
// The layered map (yamori.map.layered): the System layer (stage cards of one part),
// and later the Stage, Step, Trace and What changed layers. It lives in the stage
// webview: stagesClient() puts these functions into the page script, and
// mountStages() hands createLayeredView its DOM helpers. Every layer renders from
// map/* replies (no AI, no file reads); see src/stages/map-api.js.

// Where each stage card sits: reading order, left to right, wrapping into rows.
// Columns: clamp(floor(width / 280), 2, 5), at most 3 for up to 9 stages.
function gridLayout(count, width, { compact = false } = {}) {
  const cardW = compact ? 180 : 248, cardH = compact ? 118 : 150, gapX = compact ? 40 : 48, gapY = compact ? 44 : 56, pad = compact ? 24 : 8;
  let cols = Math.max(2, Math.min(5, Math.floor((width || 900) / (compact ? 220 : 280))));
  if (count <= 9 && !compact) cols = Math.min(cols, 3);
  cols = Math.max(1, Math.min(cols, count || 1));
  const positions = Array.from({ length: count }, (_, index) => ({ x: pad + (index % cols) * (cardW + gapX), y: pad + Math.floor(index / cols) * (cardH + gapY), row: Math.floor(index / cols), col: index % cols }));
  const rows = Math.ceil(count / cols) || 1;
  return { cols, rows, positions, cardW, cardH, gapX, gapY, pad, width: pad * 2 + cols * cardW + (cols - 1) * gapX, height: pad * 2 + rows * cardH + (rows - 1) * gapY };
}
// The stage flow arrows (stage n → n + 1), orthogonal and only through the gaps
// between cards: along a row through the column gutter; at a row's end down into
// the row gap, across, and down into the next row's first card.
function flowArrows(layout) {
  const out = [];
  for (let index = 0; index + 1 < layout.positions.length; index++) {
    const a = layout.positions[index], b = layout.positions[index + 1], { cardW, cardH, gapY } = layout;
    if (a.row === b.row) out.push({ from: index, to: index + 1, points: [[a.x + cardW, a.y + cardH / 2], [b.x, b.y + cardH / 2]] });
    else {
      const busY = a.y + cardH + gapY / 2;
      out.push({ from: index, to: index + 1, points: [[a.x + cardW / 2, a.y + cardH], [a.x + cardW / 2, busY], [b.x + cardW / 2, busY], [b.x + cardW / 2, b.y]] });
    }
  }
  return out;
}
// An edge between two cards (stage I/O, a trace hop), orthogonal and only through
// gaps: down out of the source into the row gap below it, along that gap to the
// gutter left of the target's column, along the gutter, and into the target's
// left side. lane (−6…6) keeps parallel edges apart inside the gaps.
function routeEdge(layout, from, to, lane = 0) {
  const a = layout.positions[from], b = layout.positions[to], { cardW, cardH, gapX, gapY } = layout;
  const x = a.x + cardW / 2 + lane * 6, bus = a.y + cardH + gapY / 2 + lane * 3, gutter = b.x - gapX / 2 + lane * 3, end = b.y + cardH / 2 + lane * 6;
  return [[x, a.y + cardH], [x, bus], [gutter, bus], [gutter, end], [b.x, end]];
}
const pathOf = points => points.map((point, index) => (index ? 'L' : 'M') + point[0].toFixed(1) + ' ' + point[1].toFixed(1)).join(' ');

function createLayeredView(env) {
  const { h, s, act, link, go, muted, spacer, plural, fileName, KIND, send, mapClient, ui, render, empty, partFlowView, root, diffBlock, lineDiff } = env;
  const requestAnimationFrame = typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame.bind(globalThis) : callback => setTimeout(callback, 16);
  const state = () => env.getState();
  const data = mapClient.data;
  const system = () => data.open?.req >= (data.system?.req ?? -1) ? data.open : data.system || data.open;
  const partNow = () => system()?.part;
  const color = index => 'var(--st-c' + (index % 7) + ')';

  // The one badge a card shows: changes waiting > stale > you are here > pinned.
  function badgeOf(card) {
    if (card.pending) return { kind: 'pending', text: 'changed · pending' };
    if (card.stale) return { kind: 'stale', text: 'stale' };
    if (isHere(card.id)) return { kind: 'here', text: hereText() };
    if (card.pinned) return { kind: 'pinned', text: 'pinned' };
    return undefined;
  }
  const isHere = stageId => data.here?.part === partNow() && data.here?.stage === stageId;
  const hereText = () => '● you are here' + (data.here?.others ? ' +' + data.here.others : '');
  function header(sys) {
    const st = state(), parts = sys?.parts || [], stale = (sys?.stages || []).filter(card => card.stale).length;
    const switcher = parts.length > 1 ? h('label', { class: 'st-map-switch' }, muted('Workflow: '),
      h('select', { id: 'st-map-part', 'aria-label': 'Workflow', title: data.here?.part && data.here.part !== sys.part ? 'Your file is in ' + (parts.find(item => item.id === data.here.part)?.name || data.here.part) : '' }, parts.map(item => { const option = h('option', { value: item.id }, (data.here?.part === item.id && item.id !== sys.part ? '● ' : '') + item.name + (item.pending ? ' · ' + item.pending + ' waiting' : '')); if (item.id === sys.part) option.selected = true; return option; }))) : undefined;
    return [h('div', { class: 'st-bar' }, h('h1', { class: 'st-title' }, 'How ' + (st.repo || 'this project') + ' works'), spacer(), switcher,
        st.terminalChat ? act('agentSession', {}, st.agentSession ? 'Chat ↗' : 'Chat', { title: 'Your agent session in the VS Code terminal' }) : undefined),
      sys ? h('div', { class: 'st-map-tools', role: 'toolbar', 'aria-label': 'Map tools' },
        h('span', { class: 'st-muted', role: 'status' }, st.busy || (stale ? plural(stale, 'stage') + ' stale' : plural(sys.stages.length, 'stage'))),
        spacer(),
        stale ? go('refresh', {}, 'Update stale', { disabled: !!st.busy, title: 'Update only the stages whose code changed' }) : act('refresh', {}, 'Update', { disabled: !!st.busy, title: 'Update only what changed in the code' }),
        sys.parts.find(item => item.id === sys.part)?.pending && !ui.mapChanges ? go('mapChanges', {}, 'What changed · ' + sys.parts.find(item => item.id === sys.part).pending) : undefined,
        act('mapExpand', {}, ui.mapExpanded ? 'Back to stages' : 'Expand all', { title: ui.mapExpanded ? 'The stage cards (E)' : 'Every step of this part on one diagram (E)', 'aria-pressed': String(!!ui.mapExpanded) })) : undefined];
  }
  function notices(sys) {
    const st = state(), part = sys?.parts?.find(item => item.id === sys.part);
    return [st.error ? h('p', { class: 'st-error', role: 'alert' }, st.error) : undefined,
      sys?.error ? h('p', { class: 'st-error', role: 'alert' }, sys.error) : undefined,
      st.notice ? h('p', { class: 'st-notice' }, st.notice) : undefined,
      st.changes?.pending ? h('p', { class: 'st-notice st-changing' }, 'Your code is changing (' + plural(st.changes.pending, 'file') + ' edited). ', st.changes.auto ? 'The map updates by itself once the edits stop.' : 'Update the map when you are done.') : undefined,
      st.vaultMove ? h('div', { class: 'st-upgrade', role: 'status' }, h('div', {}, h('b', {}, 'Your notes folder changed.'), ' ', muted('Notes are still in ' + st.vaultMove.from + '. Move them to ' + st.vaultMove.to + '? Nothing is overwritten, and the old folder is renamed, not deleted.')), h('div', { class: 'st-row' }, go('moveNotes', {}, 'Move notes'), act('keepNotes', {}, 'Keep where they are'))) : undefined,
      part?.outdated && !st.busy ? h('div', { class: 'st-upgrade' }, h('div', {}, h('b', {}, 'This part was mapped the old way.'), ' ', muted('Map it again to see inner steps and behaviours. Unchanged functions are reused.')), go('upgradeParts', {}, 'Upgrade', { disabled: !!st.busy })) : undefined,
      part?.undescribed && !part.outdated && !st.busy ? h('div', { class: 'st-upgrade' }, h('div', {}, h('b', {}, plural(part.undescribed, 'step') + ' have no description yet.')), go('describeParts', { id: part.id }, 'Describe the missing steps', { disabled: !!st.busy })) : undefined];
  }
  // One stage card: number, name, gist, input → output, size, main file, one badge.
  // On the canvas it fills its frame (a foreignObject); its look follows extra.
  function card(item, index, sys, extra = {}) {
    const badge = badgeOf(item), total = sys.stages.length;
    const label = 'Stage ' + (index + 1) + ' of ' + total + ', ' + item.name + ', ' + plural(item.steps, 'step') + (badge ? ', ' + badge.text.replace('● ', '') : '');
    const io = (item.input || '?') + ' → ' + (item.output || '?');
    return h('div', { class: 'st-map-cell oncanvas' + (extra.dim ? ' dim ' + extra.dim : ''), role: 'listitem' },
      h('button', { class: 'st-map-card' + (item.stale ? ' stale' : '') + (isHere(item.id) ? ' here' : '') + (extra.selected ? ' on' : '') + (extra.changed ? ' changed' : ''), data: { act: extra.changed ? 'mapChangeStage' : 'mapStage', id: item.id, index },
        'aria-label': label, title: item.gist + '\n' + io, style: '--stripe:' + color(index) },
        h('span', { class: 'st-map-num' }, String(index + 1)),
        h('b', { class: 'st-map-name' }, item.name),
        badge && badge.kind !== 'here' ? h('span', { class: 'st-badge st-map-badge ' + badge.kind }, badge.text) : undefined,
        // Shown by the .here class only when no stronger badge is on the card.
        !item.pending && !item.stale ? h('span', { class: 'st-badge st-map-badge here st-map-herebadge' }, hereText()) : undefined,
        h('span', { class: 'st-map-gist' }, extra.summary || item.gist),
        h('span', { class: 'st-map-io' }, io),
        h('span', { class: 'st-map-meta' }, plural(item.steps, 'step') + (item.files[0] ? ' · ' + fileName(item.files[0]) + (item.fileCount > 1 ? ' +' + (item.fileCount - 1) : '') : ''))),
      item.stale ? link('refreshStage', { part: sys.part, stage: item.id }, 'Update', { class: 'st-map-update', title: 'Update this stage from its code' }) : undefined);
  }

  // --- the canvas: one per part, kept across renders; zoom and pan never re-render ---
  let scene;
  ui.mapLayouts ||= {}; ui.mapViews ||= {};
  const frameId = id => 'stage:' + id;
  const layoutKey = (part, mode) => 'map:' + part + ':' + mode;
  const savedFor = (part, mode) => ui.mapLayouts[layoutKey(part, mode)] || {};
  // Pixels the side panel covers when it sits beside the canvas.
  const panelRoom = () => { const width = root.clientWidth || 900; return ui.mapStage && width >= 760 ? Math.max(360, Math.min(520, width * 0.4)) + 14 : 0; };
  function createScene(sys) {
    const canvas = createCanvas({ h, s, label: 'Map of ' + (sys.parts.find(item => item.id === sys.part)?.name || 'this part') + ', stage overview',
      onView: (k, viewport) => { ui.mapViews[sys.part] = canvas.view; sceneView(k, viewport); },
      onDrag: (id, dx, dy) => dragFrame(id, dx, dy), onDrop: (id, dx, dy) => dropFrame(id, dx, dy) });
    const defs = s('defs', {}, ...[['st-map-arrow', 'st-arrowhead'], ['st-map-arrow-in', 'st-map-head-in'], ['st-map-arrow-out', 'st-map-head-out']].map(([id, cls]) =>
      s('marker', { id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: cls }))));
    canvas.svg.insertBefore(defs, canvas.world);
    const arrows = s('g', { class: 'st-map-arrows', 'aria-hidden': 'true' }), overlay = s('g', { class: 'st-map-overlay', 'aria-hidden': 'true' }), nodes = s('g', { class: 'st-map-nodes', role: 'list' });
    canvas.world.append(arrows, overlay, nodes);
    canvas.onFit = () => fitScene();
    const wrap = h('div', { class: 'st-map-canvaswrap' }, canvas.el);
    return { part: sys.part, canvas, wrap, arrows, overlay, nodes, frames: new Map(), sig: '', fitted: false };
  }
  // The scene's view changed (zoom or pan): nothing to re-render at the overview level.
  function sceneView() {}
  function buildScene(sys) {
    const saved = savedFor(sys.part, 'overview');
    const layout = frameLayout(sys.stages.map(item => ({ id: frameId(item.id), h: FRAME.cardH })), { saved });
    scene.layout = layout; scene.frames.clear(); scene.nodes.replaceChildren();
    sys.stages.forEach((item, index) => {
      const rect = layout.rects.get(frameId(item.id));
      const fo = s('foreignObject', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: 'st-frame', data: { drag: frameId(item.id), stage: item.id } });
      scene.nodes.append(fo);
      scene.frames.set(item.id, { fo, rect, index, look: '' });
    });
    drawArrows(sys);
  }
  function drawArrows(sys) {
    scene.arrows.replaceChildren(...sys.stages.slice(1).map((item, index) => {
      const a = scene.frames.get(sys.stages[index].id).rect, b = scene.frames.get(item.id).rect;
      return s('path', { d: pathOf(framePath(a, b)), class: 'st-map-flow', 'marker-end': 'url(#st-map-arrow)' });
    }));
  }
  // An edge between two stages on the canvas (I/O, trace, changes), from their frames.
  const rectOf = id => scene?.frames.get(id)?.rect;
  const routeStages = (fromId, toId, lane) => { const a = rectOf(fromId), b = rectOf(toId); return a && b ? routeRects(a, b, lane, { rowBottom: Math.max(scene.layout.rowBottoms[a.row] ?? 0, a.y + a.h) }) : undefined; };
  function fitScene(animate = false) { if (scene?.layout) scene.canvas.fit(scene.layout.bounds, { right: panelRoom(), maxK: 1.1, minK: 0.5, animate }); }
  // The canvas for a part, styled for the current layer: selection, dimming, changed
  // cards and the edges on demand. Rebuilt only when its stages or saved places change.
  function mapCanvas(sys, { selected, dimOf = () => undefined, overlay = () => [], extraOf } = {}) {
    if (!scene || scene.part !== sys.part) scene = createScene(sys);
    const sig = JSON.stringify([sys.stages.map(item => [item.id, item.name, item.gist, item.input, item.output, item.steps, item.stale, item.pinned, item.pending, item.files[0], item.fileCount]), savedFor(sys.part, 'overview')]);
    if (sig !== scene.sig) { scene.sig = sig; buildScene(sys); }
    sys.stages.forEach((item, index) => {
      const frame = scene.frames.get(item.id), extra = { selected: item.id === selected, dim: dimOf(item, index), ...(extraOf ? extraOf(item) : {}) };
      const look = JSON.stringify([extra, isHere(item.id), data.here?.others]);
      if (look !== frame.look) { frame.look = look; frame.fo.replaceChildren(card(item, index, sys, extra)); }
    });
    scene.overlay.replaceChildren(...overlay().filter(edge => edge.points).map(edge => s('path', { d: pathOf(edge.points), class: 'st-map-edge ' + edge.kind, 'marker-end': 'url(#st-map-arrow-' + (edge.kind === 'trace' ? 'in' : edge.kind) + ')' }, edge.title ? s('title', {}, edge.title) : undefined)));
    const saved = Object.keys(savedFor(sys.part, 'overview')).length;
    const tools = h('div', { class: 'st-zoom st-map-zoom' },
      saved ? act('mapResetLayout', {}, 'Reset layout', { title: 'Put the stages back where Yamori placed them' }) : undefined,
      act('mapZoom', { by: 1.25 }, '+', { title: 'Zoom in (+)' }), act('mapZoom', { by: 0.8 }, '−', { title: 'Zoom out (−)' }), act('mapFit', {}, 'Fit', { title: 'See every stage (0)' }));
    scene.wrap.replaceChildren(scene.canvas.el, tools);
    // Size the canvas to the panel's free height once it is on the page, then restore or fit.
    requestAnimationFrame(() => {
      const top = scene.wrap.getBoundingClientRect?.().top || 0, height = Math.max(360, (root.ownerDocument.defaultView?.innerHeight || 800) - top - 16);
      scene.wrap.style.height = height + 'px';
      if (!scene.fitted) { scene.fitted = true; const view = ui.mapViews[sys.part]; if (view) scene.canvas.setView(view); else fitScene(); }
    });
    return scene.wrap;
  }
  // Drag a stage frame: its card and arrows follow; dropped, its place is saved.
  function dragFrame(id, dx, dy) {
    const stageId = id.replace(/^stage:/, ''), frame = scene.frames.get(stageId), sys = system();
    if (!frame || !sys) return;
    frame.start ||= { x: frame.rect.x, y: frame.rect.y };
    frame.rect.x = Math.round(frame.start.x + dx); frame.rect.y = Math.round(frame.start.y + dy);
    frame.fo.setAttribute('x', frame.rect.x); frame.fo.setAttribute('y', frame.rect.y);
    drawArrows(sys);
  }
  function dropFrame(id) {
    const stageId = id.replace(/^stage:/, ''), frame = scene.frames.get(stageId), sys = system();
    if (!frame || !sys) return;
    frame.start = undefined;
    const key = layoutKey(sys.part, 'overview'), known = new Set(sys.stages.map(item => frameId(item.id)));
    // Unknown ids (deleted stages) are dropped on this write.
    const next = Object.fromEntries(Object.entries({ ...(ui.mapLayouts[key] || {}), [id]: { x: frame.rect.x, y: frame.rect.y } }).filter(([name]) => known.has(name)));
    ui.mapLayouts[key] = next; scene.sig = JSON.stringify([JSON.parse(scene.sig)[0], next]);
    send('layout', { key, all: next });
    render();
  }
  function skeleton() {
    const layout = gridLayout(6, root.clientWidth || 900);
    return h('div', { class: 'st-map-grid', style: 'width:' + layout.width + 'px;height:' + layout.height + 'px', 'aria-busy': 'true', 'aria-label': 'Loading the map' },
      layout.positions.map(place => h('div', { class: 'st-map-cell st-map-skeleton', style: 'left:' + place.x + 'px;top:' + place.y + 'px;width:' + layout.cardW + 'px;height:' + layout.cardH + 'px;' })));
  }
  // --- the Stage layer: the compact map beside one stage's panel ---
  const stageIndex = (sys, id) => sys.stages.findIndex(item => item.id === id);
  // Stages that feed or use this one: the flow neighbours (and, once known, the edges).
  function neighbours(sys, id) {
    const index = stageIndex(sys, id), edges = data.edges && data.edges.part === sys.part && data.edges.stage === id ? data.edges : undefined;
    const before = new Set(index > 0 ? [sys.stages[index - 1].id] : []), after = new Set(index >= 0 && index + 1 < sys.stages.length ? [sys.stages[index + 1].id] : []);
    for (const edge of edges?.in || []) before.add(edge.from);
    for (const edge of edges?.out || []) after.add(edge.to);
    return { before: [...before], after: [...after], edges };
  }
  function breadcrumb(sys, stage, step) {
    const partName = sys.parts.find(item => item.id === sys.part)?.name || sys.part, index = stageIndex(sys, stage?.id);
    return h('nav', { class: 'st-map-crumbs', 'aria-label': 'Where you are' },
      link('mapBack', {}, partName, { title: 'Back to the stages (Alt+←)' }),
      stage ? [muted(' › '), step ? link('mapStepBack', {}, (index + 1) + ' ' + stage.name) : h('b', {}, (index + 1) + ' ' + stage.name)] : undefined,
      step ? [muted(' › '), h('b', {}, step)] : undefined);
  }
  const kindIcon = kind => h('span', { class: 'st-kind k-' + kind, title: KIND[kind] || kind }, ({ ai: 'AI', decides: '◆', asks: '?', writes: '✎', stops: '⚠' })[kind] || kind);
  function stagePanel(sys) {
    const st = state(), card = sys.stages.find(item => item.id === ui.mapStage);
    if (!card) return muted('This stage is not in the map any more.');
    const index = stageIndex(sys, card.id), payload = data.stage && data.stage.part === sys.part && data.stage.stage === card.id ? data.stage : undefined;
    const near = neighbours(sys, card.id), number = id => stageIndex(sys, id) + 1;
    const pick = ids => ids.length ? ids.map(id => link('mapStage', { id }, String(number(id)), { title: sys.stages[number(id) - 1]?.name })) : [muted('—')];
    const steps = payload?.steps || [];
    const symbols = [...new Set(steps.map(step => step.symbol))];
    const filter = ui.mapFilter && symbols.includes(ui.mapFilter) ? ui.mapFilter : '';
    const kids = new Map();
    for (const step of steps) if (step.depth && step.parent) (kids.get(step.parent) || kids.set(step.parent, []).get(step.parent)).push(step);
    const refOf = step => step.file + '#' + step.symbol;
    const visible = steps.filter(step => (!filter || step.symbol === filter) && (!step.depth || !step.parent || filter || (ui.mapOpen || {})[step.parent]));
    const here = isHere(card.id) && Number.isInteger(data.here?.step) ? data.here.step : undefined;
    const row = step => {
      const children = kids.get(refOf(step)) || [], open = (ui.mapOpen || {})[refOf(step)];
      return h('li', { class: 'st-map-row-item', style: step.depth ? 'margin-left:' + Math.min(4, step.depth) * 16 + 'px' : undefined },
        children.length && !filter ? act('mapToggle', { ref: refOf(step) }, open ? '▾' : '▸', { class: 'st-map-twist', 'aria-label': (open ? 'Hide ' : 'Show ') + plural(children.length, 'sub-step'), 'aria-expanded': String(!!open) }) : h('span', { class: 'st-map-twist' }),
        h('button', { class: 'st-map-row' + (ui.mapStep === step.position ? ' on' : '') + (here === step.position ? ' here' : '') + (step.missing ? ' missing' : ''), data: { act: 'mapStep', position: step.position, file: step.file, line: step.line_start || 1, end: step.line_end || '' },
          'aria-label': 'Step ' + (step.position + 1) + ': ' + (step.what || step.symbol) + (step.missing ? ', function not found' : '') },
          h('span', { class: 'st-map-stepnum' }, String(step.position + 1)),
          step.what ? h('span', {}, step.what) : [h('code', {}, step.symbol), ' ', muted('not described')],
          step.kinds.length ? h('span', { class: 'st-map-kinds' }, step.kinds.map(kindIcon)) : undefined),
        h('span', { class: 'st-map-rowtools' }, act('mapTrace', { position: step.position }, '⤳', { class: 'st-map-trace', title: 'Trace this step through the part (T)', 'aria-label': 'Trace step ' + (step.position + 1) }),
          act('jump', { file: step.file, line: step.line_start || 1, end: step.line_end || '' }, step.missing ? 'function not found — Update' : fileName(step.file) + ':' + (step.line_start || '?'), { class: 'st-chip', title: step.missing ? 'Update this stage' : 'Open the source (focus moves to the editor)' })));
    };
    const undescribed = steps.filter(step => !step.what).length;
    return h('aside', { class: 'st-map-panel', 'aria-label': 'Stage ' + (index + 1) + ' of ' + sys.stages.length },
      h('p', { class: 'st-eyebrow' }, 'Stage ' + (index + 1) + ' of ' + sys.stages.length),
      h('h2', {}, card.name, ' ', badgeOf(card) ? h('span', { class: 'st-badge st-map-badge ' + badgeOf(card).kind }, badgeOf(card).text) : undefined),
      card.stale ? h('p', { class: 'st-notice st-map-stale', role: 'status' }, 'Code changed in ' + plural(card.fileCount, 'file') + ' of this stage since it was read; lines may be off. ', link('refreshStage', { part: sys.part, stage: card.id }, 'Update')) : undefined,
      card.pending ? h('p', { class: 'st-notice st-map-pending', role: 'status' }, plural(card.pending, 'change') + ' waiting · ', link('mapChanges', { stage: card.id }, 'Review')) : undefined,
      h('p', {}, card.gist),
      h('div', { class: 'st-map-io-box', 'aria-label': 'Inputs and outputs' },
        h('div', {}, h('b', {}, 'IN '), card.input || '—', ' ', muted('from'), ' ', ...pick(near.before)),
        h('div', {}, h('b', {}, 'OUT '), card.output || '—', ' ', muted('to'), ' ', ...pick(near.after)),
        near.edges ? [...near.edges.in.map(edge => h('div', { class: 'st-map-edge-line in' }, '← ', link('mapStage', { id: edge.from }, number(edge.from) + ' ' + (sys.stages[number(edge.from) - 1]?.name || '')), muted(' ' + edge.kind + (edge.label ? ': ' + edge.label : '')))),
            ...near.edges.out.map(edge => h('div', { class: 'st-map-edge-line out' }, '→ ', link('mapStage', { id: edge.to }, number(edge.to) + ' ' + (sys.stages[number(edge.to) - 1]?.name || '')), muted(' ' + edge.kind + (edge.label ? ': ' + edge.label : '')))),
            near.edges.moreIn || near.edges.moreOut ? muted('+' + (near.edges.moreIn + near.edges.moreOut) + ' more') : undefined]
          : h('div', { class: 'st-muted', role: 'status' }, 'Finding connections…')),
      h('div', { class: 'st-row st-map-panel-tools' }, muted(plural(card.steps, 'step')),
        symbols.length > 1 ? h('select', { id: 'st-map-filter', 'aria-label': 'Show one function' }, [h('option', { value: '' }, 'All functions'), ...symbols.map(symbol => { const option = h('option', { value: symbol }, symbol); if (symbol === filter) option.selected = true; return option; })]) : undefined,
        spacer(),
        card.stale ? act('refreshStage', { part: sys.part, stage: card.id }, 'Update') : undefined,
        act('pin', { part: sys.part, stage: card.id }, card.pinned ? 'Unpin' : 'Pin', { title: 'A pinned stage keeps its name and steps when the map updates' }),
        act('rename', { part: sys.part, stage: card.id }, 'Rename')),
      !payload ? h('ol', { class: 'st-map-steps', 'aria-busy': 'true' }, Array.from({ length: Math.min(card.steps, 40) }, () => h('li', { class: 'st-map-skeleton-row' }))) :
      payload.missing ? muted('This stage is not in the map any more.') :
      [undescribed ? h('p', { class: 'st-muted' }, plural(undescribed, 'step') + ' not described. ', link('describeParts', { id: sys.part }, 'Describe missing steps')) : undefined,
        h('ol', { class: 'st-map-steps', 'aria-label': 'Steps' }, visible.map(row))],
      h('section', { class: 'st-map-notes', 'aria-label': 'Notes' }, h('h3', {}, 'Notes'),
        payload?.notes ? h('div', { class: 'st-map-notes-text' }, payload.notes) : muted('No notes yet. Rules you add here reach your agents.'),
        h('textarea', { id: 'st-map-note', rows: 2, placeholder: 'Add a note or rule for this stage' }),
        act('mapAddNote', { part: sys.part, stage: card.id }, 'Add note')));
  }
  // --- the Step layer: one function, class or model as numbered pseudocode ---
  // Text with math and emphasis as Read draws it (the project panel has KaTeX); plain elsewhere.
  const rich = (parent, text) => { if (typeof appendInline === 'function') appendInline(parent, text); else parent.append(env.doc.createTextNode(text)); return parent; };
  const linesOf = text => typeof pseudocodeLines === 'function' ? pseudocodeLines(text) : String(text || '').split('\n').map(line => ({ text: line, kind: /^\s*#/.test(line) ? 'note' : '' }));
  const goStep = item => item && item.stage !== undefined && item.position !== undefined ? link('mapOpenStep', { stage: item.stage, position: item.position }, item.what || item.symbol, { title: item.symbol }) : h('code', {}, item?.symbol || item?.name || '?');
  function stepPanel(sys) {
    const payload = data.step && data.step.part === sys.part && data.step.stage === ui.mapStage && data.step.position === ui.mapStepOpen ? data.step : undefined;
    const row = data.stage?.steps?.find(item => item.position === ui.mapStepOpen);
    if (!payload) return h('aside', { class: 'st-map-panel wide', 'aria-busy': 'true' }, h('h2', {}, row?.what || row?.symbol || 'Loading…'), ...Array.from({ length: 8 }, () => h('div', { class: 'st-map-skeleton-row' })));
    if (payload.missing) return h('aside', { class: 'st-map-panel wide' }, muted('This step is not in the map any more.'));
    const range = payload.range ? payload.file.split('/').pop() + ':' + payload.range[0] + (payload.range[1] !== payload.range[0] ? '–' + payload.range[1] : '') : fileName(payload.file);
    const kinds = [...new Set(payload.details.map(item => item.kind))].filter(kind => KIND[kind] && kind !== 'other');
    const isClass = payload.kind === 'class', tab = isClass ? (ui.mapTab && (ui.mapTab !== 'inside' || payload.layers) ? ui.mapTab : payload.layers ? 'inside' : 'code') : 'code';
    const hereLine = data.here?.file === payload.file ? data.here.line : undefined;
    const sectionView = section => {
      const block = h('section', { class: 'st-map-section' }, h('h3', {}, act('jump', { file: payload.file, line: section.startLine, end: section.endLine }, section.title, { class: 'st-link', title: 'Lines ' + section.startLine + '–' + section.endLine })));
      const pre = h('div', { class: 'st-map-pseudo' }); let number = 0;
      linesOf(section.pseudocode).forEach(({ text, kind }, index) => {
        const mapping = Array.isArray(section.lineMap) ? section.lineMap.find(item => (item.pseudocodeLine ?? item[0]) === index + 1) : undefined;
        const from = mapping ? mapping.startLine ?? mapping[1] : undefined, to = mapping ? mapping.endLine ?? mapping[2] : undefined;
        const lit = hereLine && from && hereLine >= from && hereLine <= to;
        const line = h('button', { class: 'st-map-pline' + (kind ? ' ' + kind : '') + (lit ? ' here' : ''), data: { act: 'jump', file: payload.file, line: from || section.startLine, end: to || '' }, title: from ? 'Line ' + from + (to && to !== from ? '–' + to : '') : 'Lines ' + section.startLine + '–' + section.endLine },
          h('span', { class: 'st-map-stepnum' }, text.trim() && kind !== 'note' ? String(++number) : ''));
        rich(line, text);
        pre.append(line);
      });
      block.append(pre); return block;
    };
    const layersView = () => h('ol', { class: 'st-map-layers' }, payload.layers.layers.filter(layer => !layer.unused).map(layer => h('li', {},
      h('code', {}, layer.name || layer.type), ' ', muted(layer.type && layer.type !== layer.name ? layer.type : ''), ' ',
      h('span', {}, layer.plain || layer.doc || ''),
      layer.own && payload.builtFrom?.find(item => item.ref === layer.own) ? [' ', goStep(payload.builtFrom.find(item => item.ref === layer.own))] : undefined)));
    const foot = (label, list) => list?.length ? h('div', { class: 'st-row st-map-foot' }, h('b', {}, label), ...list.map(goStep)) : undefined;
    return h('aside', { class: 'st-map-panel wide', 'aria-label': 'Step ' + (payload.position + 1) + ' of ' + payload.steps },
      h('p', { class: 'st-eyebrow' }, 'Step ' + (payload.position + 1) + ' of ' + payload.steps + ' · ' + payload.stageName),
      h('h2', {}, payload.what || payload.symbol),
      h('div', { class: 'st-row' }, act('jump', { file: payload.file, line: payload.range?.[0] || 1, end: payload.range?.[1] || '' }, range, { class: 'st-chip', title: 'Open the source' }),
        muted(payload.kind + (payload.owner ? ' of ' + payload.owner : '')), ...kinds.map(kindIcon), spacer(),
        act('mapStepGo', { by: -1 }, '[', { title: 'Previous step', disabled: payload.position === 0 }), act('mapStepGo', { by: 1 }, ']', { title: 'Next step', disabled: payload.position + 1 >= payload.steps })),
      isClass ? h('div', { class: 'st-row st-map-tabs', role: 'tablist' },
        payload.layers ? act('mapTab', { tab: 'inside' }, 'Inside', { role: 'tab', 'aria-selected': String(tab === 'inside') }) : undefined,
        act('mapTab', { tab: 'code' }, 'Pseudocode', { role: 'tab', 'aria-selected': String(tab === 'code') }),
        payload.methods?.length ? act('mapTab', { tab: 'methods' }, 'Methods · ' + payload.methods.length, { role: 'tab', 'aria-selected': String(tab === 'methods') }) : undefined) : undefined,
      payload.builtFrom?.length ? h('div', { class: 'st-row' }, h('b', {}, 'Built from'), ...payload.builtFrom.map(goStep)) : undefined,
      tab === 'inside' && payload.layers ? layersView()
        : tab === 'methods' ? h('ol', { class: 'st-map-steps' }, (payload.methods || []).map(item => h('li', {}, goStep(item))))
        : payload.sections.length ? [payload.current ? undefined : h('p', { class: 'st-notice' }, 'Out of date: the code changed since this pseudocode was written. ', link('flow', { file: payload.file, line: payload.range?.[0] || 1 }, 'Refresh')), ...payload.sections.map(sectionView)]
        : [payload.details.length ? h('ul', { class: 'st-behaviors' }, payload.details.map(item => h('li', {}, kindIcon(item.kind), ' ', item.text))) : undefined,
          h('p', { class: 'st-muted' }, payload.outdated ? 'The pseudocode for this file is older than the code, so it is not shown here. ' : 'No pseudocode for this function yet. '), go('flow', { file: payload.file, line: payload.range?.[0] || 1 }, payload.outdated ? 'Refresh the pseudocode' : 'Write pseudocode for this function', { title: 'Opens Read beside the code, which writes it (one AI request)' })],
      foot('Called by', payload.callers), foot('Calls', payload.calls),
      payload.data?.length ? h('div', { class: 'st-row st-map-foot' }, h('b', {}, 'Data'), ...payload.data.map(item => h('span', { class: 'st-chip', title: item.pattern }, (item.reads.length && item.writes.length ? 'reads & writes ' : item.writes.includes(payload.ref) ? 'writes ' : 'reads ') + (item.label || item.pattern)))) : undefined);
  }
  function stepLayer(sys) {
    const strip = h('nav', { class: 'st-map-strip', 'aria-label': 'Stages' }, sys.stages.map((item, index) => act('mapStage', { id: item.id }, (index + 1) + ' ' + item.name, { class: 'st-map-chipstage' + (item.id === ui.mapStage ? ' on' : ''), style: '--stripe:' + color(index) })));
    return [strip, stepPanel(sys)];
  }
  function openStep(stage, position) {
    const sys = system(); if (!sys) return;
    if (stage !== ui.mapStage) { ui.mapStage = stage; mapClient.ask('stage', { part: sys.part, stage }, state().rev); mapClient.ask('edges', { part: sys.part, stage }, state().rev); }
    ui.mapTrace = undefined;
    ui.mapStepOpen = position; ui.mapStep = position; ui.mapTab = undefined;
    mapClient.ask('step', { part: sys.part, stage, position }, state().rev);
    send('map/locate', { part: sys.part, stage });
    render();
  }
  function closeStep() {
    const position = ui.mapStepOpen;
    ui.mapStepOpen = undefined; render();
    root.querySelector('.st-map-row[data-position="' + position + '"]')?.focus();
  }
  // The selected stage's inputs (blue, into it) and outputs (amber, out of it).
  function ioOverlay(sys) {
    const edges = data.edges && data.edges.part === sys.part && data.edges.stage === ui.mapStage ? data.edges : undefined;
    if (!edges) return [];
    return [...edges.in.map((edge, index) => ({ kind: 'in', points: routeStages(edge.from, ui.mapStage, index - 3), title: (edge.label || edge.kind) + ' into this stage' })),
      ...edges.out.map((edge, index) => ({ kind: 'out', points: routeStages(ui.mapStage, edge.to, index - 2), title: (edge.label || edge.kind) + ' out of this stage' }))];
  }
  function stageLayer(sys) {
    const wide = (root.clientWidth || 900) >= 760, near = neighbours(sys, ui.mapStage), close = new Set([...near.before, ...near.after]);
    const dimOf = item => item.id === ui.mapStage ? undefined : close.has(item.id) ? 'near' : 'far';
    return h('div', { class: 'st-map-split' + (wide ? '' : ' overlay') },
      h('div', { class: 'st-map-left' }, mapCanvas(sys, { selected: ui.mapStage, dimOf, overlay: () => ioOverlay(sys) })),
      stagePanel(sys));
  }
  // --- Trace: one step's path through the part, as hops ---
  function traceLayer(sys) {
    const trace = data.trace && data.trace.part === sys.part && data.trace.ref === ui.mapTrace.ref ? data.trace : undefined;
    const hops = trace?.hops || [], hopStage = new Map(hops.map((hop, index) => [hop.stage, index]));
    const dimOf = item => hopStage.has(item.id) ? undefined : 'far trace';
    const overlay = () => hops.slice(1).map((hop, index) => ({ kind: 'trace', points: hops[index].stage === hop.stage ? undefined : routeStages(hops[index].stage, hop.stage, 0), title: 'via ' + hop.via }));
    const start = ui.mapTrace;
    const timeline = !trace ? h('p', { class: 'st-muted', role: 'status' }, 'Tracing… (waiting for the call tree)')
      : hops.length <= 1 ? h('p', {}, "This step doesn't call or feed any other stage's steps.")
      : h('ol', { class: 'st-map-timeline', 'aria-label': 'Hops' }, hops.map((hop, index) => h('li', { 'aria-current': hop.ref === start.ref ? 'step' : undefined, class: hop.ref === start.ref ? 'on' : '' },
          h('span', { class: 'st-badge' }, 'hop ' + (index + 1)), ' ', h('b', {}, sys.stages[stageIndex(sys, hop.stage)]?.name || hop.stage), muted(hop.via === 'start' ? ' · start' : ' · via ' + hop.via), h('br'),
          link('mapOpenStep', { stage: hop.stage, position: hop.position }, hop.what), ' ', act('jump', { file: hop.file, line: hop.line || 1 }, fileName(hop.file) + ':' + (hop.line || '?'), { class: 'st-chip' }))));
    const travels = trace ? [...new Set(hops.filter(hop => hop.via === 'data').map(hop => hop.what))] : [];
    return h('div', { class: 'st-map-split' },
      h('div', { class: 'st-map-left' }, mapCanvas(sys, { selected: start.stage, dimOf, overlay })),
      h('aside', { class: 'st-map-panel', 'aria-label': 'Trace' }, h('p', { class: 'st-eyebrow' }, 'Trace'), h('h2', {}, start.what || start.symbol || 'This step'),
        h('div', { class: 'st-row' }, act('mapEndTrace', {}, 'End trace', { title: 'Back (Esc)' })), timeline,
        trace?.alsoVia?.length ? h('p', { class: 'st-muted' }, 'Also via: ' + trace.alsoVia.slice(0, 6).map(item => (sys.stages[stageIndex(sys, item.stage)]?.name || item.stage) + ' (' + item.what + ')').join(' · ')) : undefined,
        travels.length ? h('div', { class: 'st-map-io-box' }, h('b', {}, 'What travels'), travels.join(' · ')) : undefined));
  }
  function startTrace(step) {
    const sys = system(); if (!sys || !step) return;
    ui.mapTrace = { ref: step.file + '#' + step.symbol, stage: ui.mapStage, position: step.position, what: step.what, symbol: step.symbol, back: { stepOpen: ui.mapStepOpen } };
    mapClient.ask('trace', { part: sys.part, ref: ui.mapTrace.ref }, state().rev);
    render();
  }
  function endTrace() {
    const back = ui.mapTrace?.back; ui.mapTrace = undefined;
    if (back) ui.mapStepOpen = back.stepOpen;
    render();
  }
  // "<file> isn't in this workflow", or which part it is in.
  // Saved boxes from the earlier diagram do not carry over: say so once.
  function oldLayoutNotice(sys) {
    if (!sys.oldLayouts || ui.mapOldLayoutsSeen) return undefined;
    return h('p', { class: 'st-notice', role: 'status' }, 'Layout reset for the new map: boxes you had moved in the earlier diagram start at their default places. ', link('mapLayoutNotice', {}, 'OK'));
  }
  function hereStatus(sys) {
    const here = data.here;
    if (!here?.file || here.part === sys.part) return undefined;
    const other = here.part && sys.parts.find(item => item.id === here.part);
    return h('p', { class: 'st-muted st-map-herestatus', role: 'status' }, other ? 'Your file is in ' + other.name + '.' : fileName(here.file) + " isn't in this workflow.");
  }
  function legend(sys) {
    const on = new Set(sys.stages.map(badgeOf).filter(Boolean).map(badge => badge.kind));
    const items = [on.has('pending') && 'changed · pending: changes wait for review', on.has('stale') && 'dashed: code changed, not updated yet', on.has('here') && '● you are here: the file open in the editor', on.has('pinned') && 'pinned: kept as you set it'].filter(Boolean);
    return items.length ? h('p', { class: 'st-map-legend st-muted' }, items.join(' · ')) : undefined;
  }
  function body() {
    const st = state(), sys = system();
    // New changes waiting (after an update or a Steer apply): show them.
    if (sys && st.pending > (ui.mapPendingSeen ?? st.pending) && !ui.mapChanges) { ui.mapPendingSeen = st.pending; enterChanges(undefined); return [header(sys)]; }
    if (st.pending !== undefined) ui.mapPendingSeen = st.pending;
    // Reopening the panel returns to the stage that was open.
    if (!ui.mapRestored && sys) { ui.mapRestored = true; if (st.stage && !ui.mapStage && sys.stages.some(item => item.id === st.stage)) { ui.mapStage = st.stage; mapClient.ask('stage', { part: sys.part, stage: st.stage }, st.rev); } }
    if (st.unavailable) return [h('div', { class: 'st-empty' }, h('p', { class: 'st-error' }, st.unavailable))];
    if (!st.mapped) return [header(), notices(), empty()];
    // The controller pushes the System layer on open; if that reply was missed, ask (at most every 2 s).
    if (!sys) { if (!ui.mapAskedAt || Date.now() - ui.mapAskedAt > 2000) { ui.mapAskedAt = Date.now(); setTimeout(() => { if (!system()) { mapClient.ask('system', { part: st.part }); } }, 300); } return [header(), notices(), skeleton()]; }
    if (ui.mapExpanded) {
      const expand = data.expand?.on && data.expand.part === sys.part ? data.expand : undefined;
      if (!expand) return [header(sys), notices(sys), muted('Loading every step of this part…')];
      Object.assign(env.getState(), { partFlow: expand.partFlow, partDetail: expand.partDetail, partCalls: expand.partCalls, partBuiltFrom: expand.partBuiltFrom, partLayers: expand.partLayers, partData: expand.partData, layouts: expand.layouts || {} });
      const part = { id: sys.part, name: sys.parts.find(item => item.id === sys.part)?.name || sys.part, stages: sys.stages };
      env.getState().system = { parts: [part], shared: [] };
      return [header(sys), notices(sys), partFlowView(part)];
    }
    const openStageCard = ui.mapStage && sys.stages.find(item => item.id === ui.mapStage);
    if (ui.mapTrace) return [header(sys), breadcrumb(sys, openStageCard, 'trace'), notices(sys), traceLayer(sys)];
    if (ui.mapChanges) {
      // The last decision empties the queue: back to the map, with a short note.
      if (data.changes?.part === sys.part && data.changes.items.length === 0) { exitChanges('All changes reviewed.'); return [header(sys)]; }
      return [header(sys), notices(sys), changesLayer(sys)];
    }
    if (openStageCard && ui.mapStepOpen !== undefined) { const row = data.stage?.steps?.find(item => item.position === ui.mapStepOpen); return [header(sys), breadcrumb(sys, openStageCard, row?.symbol || 'step ' + (ui.mapStepOpen + 1)), notices(sys), stepLayer(sys)]; }
    if (openStageCard) return [header(sys), breadcrumb(sys, openStageCard), notices(sys), stageLayer(sys)];
    return [header(sys), ui.mapToast ? h('p', { class: 'st-notice', role: 'status' }, ui.mapToast) : undefined, notices(sys), legend(sys), oldLayoutNotice(sys), mapCanvas(sys), hereStatus(sys)];
  }

  // Clicks the layered map handles itself; anything else goes to the controller.
  function openStage(id, { focusCard } = {}) {
    const from = ui.mapStage;
    ui.mapStage = id || undefined; ui.mapStep = undefined; ui.mapStepOpen = undefined; ui.mapFilter = '';
    if (ui.mapStage) { mapClient.ask('stage', { part: partNow(), stage: ui.mapStage }, state().rev); mapClient.ask('edges', { part: partNow(), stage: ui.mapStage }, state().rev); }
    ui.mapTrace = undefined;
    send('map/locate', { part: partNow(), stage: ui.mapStage });
    render();
    // Back to the stages: focus returns to the card you came from.
    if (!ui.mapStage && focusCard !== false && from) root.querySelector('.st-map-card[data-id="' + CSS.escape(from) + '"]')?.focus();
  }
  function peek(target) {
    ui.mapStep = Number(target.dataset.position);
    send('jump', { file: target.dataset.file, line: Number(target.dataset.line), endLine: Number(target.dataset.end) || undefined, preserveFocus: true });
    render();
    root.querySelector('.st-map-row[data-position="' + ui.mapStep + '"]')?.focus();
  }
  function click(name, d, target, event) {
    switch (name) {
      case 'mapStage': if (scene?.canvas.justDropped()) return true; openStage(d.id); return true;
      case 'mapZoom': scene?.canvas.zoomAt(Number(d.by)); return true;
      case 'mapFit': fitScene(true); return true;
      case 'mapResetLayout': { const sys = system(); if (!sys) return true; const key = layoutKey(sys.part, 'overview'); ui.mapLayouts[key] = {}; send('layout', { key, reset: true }); scene.sig = ''; render(); setTimeout(() => fitScene(true), 30); return true; }
      case 'mapLayoutNotice': ui.mapOldLayoutsSeen = true; send('mapLayoutNotice'); render(); return true;
      case 'mapBack': if (event && target.classList.contains('st-map-grid') && event.target !== target && !event.target.closest?.('.st-map-arrows')) return true; if (ui.mapTrace) { endTrace(); return true; } openStage(undefined); return true;
      case 'mapExpand': toggleExpand(); return true;
      case 'mapToggle': ui.mapOpen = { ...(ui.mapOpen || {}), [d.ref]: !(ui.mapOpen || {})[d.ref] }; render(); return true;
      case 'mapStep': if (event?.altKey) { startTrace(data.stage?.steps?.find(item => item.position === Number(d.position))); return true; } peek(target); return true;
      case 'mapTrace': startTrace(data.stage?.steps?.find(item => item.position === Number(d.position))); return true;
      case 'mapEndTrace': endTrace(); return true;
      case 'mapOpenStep': openStep(d.stage, Number(d.position)); return true;
      case 'mapStepBack': closeStep(); return true;
      case 'mapStepGo': { const next = (ui.mapStepOpen ?? 0) + Number(d.by); if (next >= 0 && next < (data.stage?.steps?.length || 0)) openStep(ui.mapStage, next); return true; }
      case 'mapTab': ui.mapTab = d.tab; render(); return true;
      case 'mapChanges': enterChanges(d.stage || undefined); return true;
      case 'mapChangesAll': enterChanges(undefined); return true;
      case 'mapChangeStage': ui.mapChanges = { stage: d.id }; render(); return true;
      case 'mapChangesExit': exitChanges(); return true;
      case 'mapRun': ui.mapOpenRuns = { ...(ui.mapOpenRuns || {}), [d.id]: !(ui.mapOpenRuns || {})[d.id] }; render(); return true;
      case 'mapChangeView': ui.mapChangeView = { ...(ui.mapChangeView || {}), [d.id]: d.view }; render(); return true;
      case 'mapEnlarge': ui.mapChangeFull = d.id ? Number(d.id) : undefined; render(); if (!d.id) root.scrollTop = 0; return true;
      case 'mapDiffAll': ui.mapDiffAll = { ...(ui.mapDiffAll || {}), [d.id]: !(ui.mapDiffAll || {})[d.id] }; render(); return true;
      case 'mapLoadChange': mapClient.ask('change', { part: partNow(), id: Number(d.id) }, state().rev); return true;
      case 'mapDecide': { const why = root.querySelector('#st-map-why-' + d.id)?.value || ''; send('decide', { id: Number(d.id), status: d.status, why }); return true; }
      case 'jump': send('jump', { file: d.file, line: Number(d.line), endLine: Number(d.end) || undefined }); return true;
      case 'mapAddNote': { const field = root.querySelector('#st-map-note'), text = field?.value.trim(); if (!text) return true; send('addNote', { part: d.part, stage: d.stage, text }); field.value = ''; return true; }
      default: return false;
    }
  }
  function toggleExpand() {
    ui.mapExpanded = !ui.mapExpanded;
    if (ui.mapExpanded) mapClient.ask('expand', { part: partNow(), on: true }, state().rev);
    render();
  }
  function key(event) {
    const target = event.target, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    if (!typing && ui.mapTrace && event.key === 'Escape') { event.preventDefault(); endTrace(); return true; }
    if (!typing && (event.key === 't' || event.key === 'T') && !event.metaKey && !event.ctrlKey && ui.mapStage) {
      const position = target.classList?.contains('st-map-row') ? Number(target.dataset.position) : ui.mapStepOpen ?? ui.mapStep;
      const step = data.stage?.steps?.find(item => item.position === position);
      if (step) { event.preventDefault(); startTrace(step); return true; }
    }
    if (!typing && event.key === 'Escape' && ui.mapStage && !ui.mapTrace && ui.mapStepOpen === undefined) { event.preventDefault(); openStage(undefined); return true; }
    // Back one layer: Backspace or Alt+← (not while typing).
    if (!typing && ui.mapStepOpen !== undefined && (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowLeft'))) { event.preventDefault(); closeStep(); return true; }
    if (!typing && ui.mapStage && (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowLeft'))) { event.preventDefault(); openStage(undefined); return true; }
    if (!typing && ui.mapStepOpen !== undefined && (event.key === '[' || event.key === ']')) { event.preventDefault(); click('mapStepGo', { by: event.key === ']' ? 1 : -1 }); return true; }
    if (target.classList?.contains('st-map-row') && event.key === 'Enter') { event.preventDefault(); openStep(ui.mapStage, Number(target.dataset.position)); return true; }
    if (target.classList?.contains('st-map-row')) {
      const rows = [...root.querySelectorAll('.st-map-row')], index = rows.indexOf(target), position = Number(target.dataset.position);
      const step = data.stage?.steps?.find(item => item.position === position), ref = step && step.file + '#' + step.symbol;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus(); return true; }
      if (event.key === 'ArrowRight' && ref) { event.preventDefault(); ui.mapOpen = { ...(ui.mapOpen || {}), [ref]: true }; render(); root.querySelector('.st-map-row[data-position="' + position + '"]')?.focus(); return true; }
      if (event.key === 'ArrowLeft' && ref && !event.altKey) { event.preventDefault(); ui.mapOpen = { ...(ui.mapOpen || {}), [ref]: false }; render(); root.querySelector('.st-map-row[data-position="' + position + '"]')?.focus(); return true; }
    }
    if (!typing && (event.key === 'e' || event.key === 'E') && !event.metaKey && !event.ctrlKey && !event.altKey && system()) { event.preventDefault(); toggleExpand(); return true; }
    if (target.classList?.contains('st-map-card')) {
      const cards = [...root.querySelectorAll('.st-map-card')], index = cards.indexOf(target);
      const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: cards.length - 1 }[event.key];
      if (next !== undefined && cards[next]) { event.preventDefault(); cards[next].focus(); return true; }
    }
    return false;
  }
  function change(event) {
    if (event.target.id === 'st-map-filter') { ui.mapFilter = event.target.value; render(); return true; }
    if (event.target.id !== 'st-map-part') return false;
    ui.mapStage = undefined; mapClient.ask('open', { part: event.target.value }); render();
    return true;
  }
  // map/* replies and pushes.
  function receive(message) {
    if (message?.type === 'map/invalidate') {
      mapClient.ask('system', { part: partNow() }, message.rev);
      if (ui.mapStage) mapClient.ask('stage', { part: partNow(), stage: ui.mapStage }, message.rev);
      if (ui.mapStage) mapClient.ask('edges', { part: partNow(), stage: ui.mapStage }, message.rev);
      if (ui.mapChanges) mapClient.ask('changes', { part: partNow() }, message.rev);
      if (ui.mapStepOpen !== undefined) mapClient.ask('step', { part: partNow(), stage: ui.mapStage, position: ui.mapStepOpen }, message.rev);
      if (ui.mapExpanded) mapClient.ask('expand', { part: partNow(), on: true }, message.rev);
      return;
    }
    if (message?.type === 'map/layoutReset') { for (const key of Object.keys(ui.mapLayouts)) if (key.startsWith('map:' + (message.part ? message.part + ':' : ''))) delete ui.mapLayouts[key]; if (scene) scene.sig = ''; render(); setTimeout(() => fitScene(true), 30); return; }
    // The editor moved: only re-style what is marked "here" (no re-render).
    if (message?.type === 'map/here') { if (mapClient.receive(message)) patchHere(); return; }
    if (mapClient.receive(message)) {
      const sys = system();
      if (sys?.layouts && !ui.mapLayoutsLoaded?.[sys.part]) { ui.mapLayoutsLoaded = { ...(ui.mapLayoutsLoaded || {}), [sys.part]: true }; for (const [key, value] of Object.entries(sys.layouts)) if (!(key in ui.mapLayouts)) ui.mapLayouts[key] = value; }
      render();
    }
  }
  function patchHere() {
    for (const button of root.querySelectorAll('.st-map-card')) button.classList.toggle('here', isHere(button.dataset.id));
    for (const badge of root.querySelectorAll('.st-map-herebadge')) badge.textContent = hereText();
    const here = Number.isInteger(data.here?.step) && isHere(ui.mapStage) ? data.here.step : undefined;
    for (const row of root.querySelectorAll('.st-map-row')) row.classList.toggle('here', Number(row.dataset.position) === here);
    // Follow the editor: scroll the step into view, only when this stage is already open.
    if (here !== undefined && state().followEditor !== false) root.querySelector('.st-map-row.here')?.scrollIntoView?.({ block: 'nearest' });
    // The status line changes only when the file is outside this part.
    const sys = system(), status = root.querySelector('.st-map-herestatus'), wanted = sys && !ui.mapStage ? hereStatus(sys)?.textContent : undefined;
    if ((status?.textContent || undefined) !== wanted) render();
  }
  // Double-click a step: its Step layer. Double-click a card: its stage, and its first step's source.
  root.addEventListener('dblclick', event => {
    if (!state().layered) return;
    const row = event.target.closest?.('.st-map-row'); if (row) { openStep(ui.mapStage, Number(row.dataset.position)); return; }
    const card = event.target.closest?.('.st-map-card');
    if (card) setTimeout(() => { const first = data.stage?.stage === card.dataset.id ? data.stage.steps[0] : undefined; if (first) send('jump', { file: first.file, line: first.line_start || 1, endLine: first.line_end || undefined }); }, 150);
  });
  return { body, click, key, change, receive };
}

module.exports = { gridLayout, flowArrows, routeEdge, pathOf, createLayeredView };
