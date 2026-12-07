'use strict';
// In the webview these come from the page script (stagesClient); in Node from their modules.
const { createCanvas } = require('./canvas');
const { FRAME, frameLayout, framePath, routeRects, nextLevel, sizeLevel, inView } = require('./map-scene');
const { stepSearch } = require('yamori/internal/shared/text');
const { createInsideView } = require('./inside-view');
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
const pathOf = points => points.map((point, index) => (index ? 'L' : 'M') + point[0].toFixed(1) + ' ' + point[1].toFixed(1)).join(' ');

function createLayeredView(env) {
  const { h, s, act, link, go, muted, spacer, plural, fileName, KIND, send, mapClient, ui, render, empty, root, diffBlock, lineDiff, layeredLayout } = env;
  const webState = env.webState || { get: () => undefined, set() {} };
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
        extra.hits ? h('span', { class: 'st-map-hits', 'aria-label': matchText(extra.hits) }, String(extra.hits)) : undefined,
        h('span', { class: 'st-map-gist' }, extra.summary || item.gist),
        h('span', { class: 'st-map-io' }, io),
        h('span', { class: 'st-map-meta' }, plural(item.steps, 'step') + (item.files[0] ? ' · ' + fileName(item.files[0]) + (item.fileCount > 1 ? ' +' + (item.fileCount - 1) : '') : ''))),
      // L1: one line per top-level step under the card.
      extra.outline ? h('ol', { class: 'st-map-outline' }, extra.outline.filter(row => !row.depth).slice(0, 30).map(row => h('li', { title: row.symbol }, row.what || row.symbol))) : undefined,
      act('mapChev', { id: item.id }, '▸', { class: 'st-map-chev', title: 'Open this stage\'s steps (Space)', 'aria-expanded': 'false', 'aria-label': 'Open the steps of ' + item.name }),
      item.stale ? link('refreshStage', { part: sys.part, stage: item.id }, 'Update', { class: 'st-map-update', title: 'Update this stage from its code' }) : undefined);
  }

  // --- Inside a class: its own canvas (inside-view.js), opened from a class box, row or step ---
  const inside = createInsideView({ h, s, act, link, muted, spacer, plural, fileName, flowText: env.flowText, createCanvas, layeredLayout, pathOf, root, ui, announce: text => announce(text) });
  // The class a step opens: itself, or for a method its class.
  const insideKey = row => row?.kind === 'class' ? row.file + '#' + row.symbol : row?.kind === 'method' && row.owner ? row.file + '#' + row.owner : undefined;
  const insideButton = (stage, row, label = '◇ Inside') => insideKey(row) ? act('mapInside', { stage, position: row.position, key: insideKey(row) }, label, { class: 'st-mapbox-inside', title: 'What ' + insideKey(row).split('#').pop() + ' is made of, drawn as a diagram' }) : undefined;
  // A class step (not a method): pressing it opens what it is made of, as the old view did.
  const classRow = (sys, stage, position) => { const row = (stepsOf(sys, stage) || []).find(item => item.position === position); return row?.kind === 'class' ? row : undefined; };
  function openInside(stage, position, key) {
    const sys = system(); if (!sys || !key) return;
    if (!(data.layers?.part === sys.part && data.layers.rev === sys.rev)) mapClient.ask('layers', { part: sys.part }, sys.rev);
    ui.mapInside = { part: sys.part, stage, position, root: key, trail: [] };
    ui.mapStepOpen = undefined; ui.mapTrace = undefined;
    render();
    announce('Inside ' + key.split('#').pop());
  }
  function closeInside() { ui.mapInside = undefined; render(); announce('Back to the map'); }
  function insideLayer(sys) {
    const payload = data.layers?.part === sys.part ? data.layers : undefined;
    if (!payload) return h('p', { class: 'st-muted', role: 'status' }, 'Reading the class from its code…');
    const rows = () => sys.stages.flatMap(stage => (stepsOf(sys, stage.id) || []).map(row => ({ ...row, stage: stage.id })));
    const key = ref => 'map:' + sys.part + ':inside:' + ref;
    return inside.view({ layers: payload.layers || {}, rev: payload.rev, placeOf: ref => { const row = rows().find(item => item.file + '#' + item.symbol === ref); return row ? { file: row.file, line: row.line_start || 1, end: row.line_end || '' } : { file: ref.split('#')[0], line: 1 }; },
      stepOf: ref => rows().find(row => row.file + '#' + row.symbol === ref),
      methodsOf: ref => rows().filter(row => row.kind === 'method' && row.owner === ref.split('#').pop() && row.file === ref.split('#')[0]),
      saved: ref => ui.mapLayouts[key(ref)], save: (ref, all) => { ui.mapLayouts[key(ref)] = all; send('layout', Object.keys(all).length ? { key: key(ref), all } : { key: key(ref), reset: true }); },
      fullButton });
  }

  // --- the canvas: one per part, kept across renders; zoom and pan never re-render ---
  let scene;
  ui.mapLayouts ||= {}; ui.mapViews ||= {}; ui.mapOpenFrames ||= {};
  const frameId = id => 'stage:' + id;
  const layoutKey = (part, mode) => 'map:' + part + ':' + mode;
  const savedFor = (part, mode) => ui.mapLayouts[layoutKey(part, mode)] || {};
  // Pixels the side panel covers when it sits beside the canvas.
  // Wide: the panel sits beside the canvas (the canvas is narrower). Narrow: it overlays the canvas.
  const panelRoom = () => { const width = root.clientWidth || 900; return (ui.mapStage || ui.mapData !== undefined) && width < 760 ? Math.min(width * 0.92, 520) : 0; };
  // Every step of the part (map/steps), once loaded: rows by stage, with their file.
  const stepsOf = (sys, stageId) => { const all = data.steps && data.steps.part === sys.part ? data.steps : undefined; return all ? (all.stages[stageId] || []).map(row => ({ ...row, file: all.files[row.f] })) : undefined; };
  const handOpen = (part, id) => (ui.mapOpenFrames[part] || []).includes(id);
  // How a stage shows on the canvas: a card, a card with its step outline (L1), or an
  // open column of step boxes (L2, Expand all, or opened by hand with its chevron).
  function frameMode(sys, item) {
    if (!stepsOf(sys, item.id)) return 'card';
    if (ui.mapExpanded || handOpen(sys.part, item.id) || scene?.level === 'L2') return 'open';
    return scene?.level === 'L1' ? 'outline' : 'card';
  }
  const layoutMode = () => ui.mapExpanded ? (ui.mapOneRow ? 'all-row' : 'all') : scene?.level === 'L2' ? 'open' : 'overview';
  // Expand all's extras (data boxes, part-of, call links), from map/expand.
  const expandOf = sys => ui.mapExpanded && data.expand?.on && data.expand.part === sys.part ? data.expand : undefined;
  // The files and documents the part reads (inputs) and writes (outputs), at every zoom level.
  // Not in What changed or Trace, where the changed (or traced) stages need the room.
  const assetsOf = sys => ui.mapChanges || ui.mapTrace ? undefined : expandOf(sys)?.partData || (data.assets?.part === sys.part ? data.assets.assets : undefined);
  // Step boxes keep their places relative to their frame, under map:<part>:open (or :all).
  const stepMode = () => ui.mapExpanded ? 'all' : 'open';
  const stepIdOf = (row, rows) => 'step:' + row.file + '#' + row.symbol + (rows.some(other => other !== row && other.symbol === row.symbol && other.file === row.file) ? '#' + row.line_start : '');
  const lineCount = (text, per) => Math.max(1, Math.ceil(String(text || '').length / per));
  // Box sizes from text length (the old diagram's estimator), never measured on zoom.
  const HEAD = 64, BOX_GAP = 10;
  function boxHeight(step, members = []) {
    return 40 + 17 * Math.min(4, lineCount(step.what || step.symbol, 30)) + (step.decisions || []).reduce((sum, item) => sum + 4 + 15 * Math.min(2, lineCount(item.text, 34)), 0) + (step.kinds?.length ? 22 : 0) + (members.length ? 10 + members.length * 20 : 0);
  }
  // The boxes of an open frame, top to bottom: classes hold their methods, sub-steps are indented.
  function frameBoxes(sys, item) {
    const rows = stepsOf(sys, item.id) || [], out = [];
    const classOf = row => row.kind === 'method' && rows.find(other => other.kind === 'class' && other.symbol === row.owner && other.file === row.file);
    let y = HEAD;
    for (const row of rows) {
      if (classOf(row)) continue;
      const members = row.kind === 'class' ? rows.filter(other => classOf(other) === row) : [];
      const indent = Math.min(3, row.depth || 0) * 14, hgt = boxHeight(row, members);
      out.push({ row, members, rel: { x: 10 + indent, y, w: FRAME.W - 20 - indent, h: hgt } });
      y += hgt + BOX_GAP;
    }
    // A dragged step keeps its place in the frame; the frame grows to hold it.
    const saved = savedFor(sys.part, stepMode());
    let bottom = y + 6;
    for (const box of out) { box.id = stepIdOf(box.row, rows); const mine = saved[box.id]; if (mine && Number.isFinite(mine.x) && Number.isFinite(mine.y)) { box.rel = { ...box.rel, x: mine.x, y: Math.max(HEAD, mine.y) }; bottom = Math.max(bottom, box.rel.y + box.rel.h + 10); } }
    return { boxes: out, height: Math.max(FRAME.cardH, bottom) };
  }
  function frameHeight(sys, item, mode) {
    if (mode === 'open') return frameBoxes(sys, item).height;
    if (mode === 'outline') return FRAME.cardH + 10 + 17 * Math.min(30, (stepsOf(sys, item.id) || []).filter(row => !row.depth).length);
    return FRAME.cardH;
  }
  function createScene(sys) {
    const canvas = createCanvas({ h, s, label: 'Map of ' + (sys.parts.find(item => item.id === sys.part)?.name || 'this part') + ', stage overview',
      onView: (k, viewport) => { ui.mapViews[sys.part] = canvas.view; sceneView(k, viewport); },
      onDrag: (id, dx, dy) => dragNode(id, dx, dy), onDrop: id => dropNode(id) });
    const defs = s('defs', {}, ...[['st-map-arrow', 'st-arrowhead'], ['st-map-arrow-in', 'st-map-head-in'], ['st-map-arrow-out', 'st-map-head-out']].map(([id, cls]) =>
      s('marker', { id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: cls }))));
    // The bold path keeps its line width on screen; its arrowheads are sized in world units.
    defs.append(s('marker', { id: 'st-map-arrow-path', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 10, markerHeight: 10, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: 'st-map-head-path' })));
    canvas.svg.insertBefore(defs, canvas.world);
    const back = s('g', { class: 'st-map-frames-bg' }), arrows = s('g', { class: 'st-map-arrows', 'aria-hidden': 'true' }), extra = s('g', { class: 'st-map-extra', 'aria-hidden': 'true' }), paths = s('g', { class: 'st-map-paths', 'aria-hidden': 'true' }), overlay = s('g', { class: 'st-map-overlay', 'aria-hidden': 'true' }), nodes = s('g', { class: 'st-map-nodes', role: 'list' });
    canvas.world.append(back, arrows, extra, paths, overlay, nodes);
    canvas.onFit = () => ui.mapExpanded ? fitExpanded(true) : fitScene(true);
    // Hover a stage, step or file: its file links light up, the rest step back.
    let hovered;
    const hover = id => {
      if (id === hovered) return; hovered = id;
      extra.classList?.toggle('hovering', !!id);
      for (const edge of scene?.edges || []) edge.el.classList?.toggle('hover', !!id && edge.ends?.includes(id));
    };
    canvas.el.addEventListener('pointerover', event => { if (!canvas.el.classList.contains('moving')) hover(event.target.closest?.('[data-drag]')?.dataset.drag); });
    canvas.el.addEventListener('pointerleave', () => hover(undefined));
    const wrap = h('div', { class: 'st-map-canvaswrap' }, canvas.el);
    // A restored zoom starts at its own level, so the first frame does not re-anchor it.
    const saved = ui.mapViews[sys.part];
    return { part: sys.part, canvas, wrap, back, arrows, extra, paths, overlay, nodes, frames: new Map(), boxes: new Map(), data: new Map(), edges: [], sig: '', pathSig: '', fitted: false, level: saved ? nextLevel(saved.k, 'L0') : 'L0', size: saved ? sizeLevel(saved.k, 'full') : 'full', mounted: 0 };
  }
  // The world from the stages, their modes and saved places. DOM work inside the
  // canvas only: never render().
  function buildScene(sys) {
    const mode = layoutMode(), saved = savedFor(sys.part, mode), modes = new Map(sys.stages.map(item => [item.id, frameMode(sys, item)]));
    const layout = frameLayout(sys.stages.map(item => ({ id: frameId(item.id), h: frameHeight(sys, item, modes.get(item.id)) })), { saved, ...(ui.mapExpanded && ui.mapOneRow ? { cols: Math.max(1, sys.stages.length) } : {}) });
    scene.layout = layout; scene.layoutMode = mode; scene.frames.clear(); scene.boxes.clear(); scene.data.clear(); scene.mounted = 0; scene.pathSig = '';
    scene.nodes.replaceChildren(); scene.back.replaceChildren();
    sys.stages.forEach((item, index) => {
      const rect = layout.rects.get(frameId(item.id)), frameMode_ = modes.get(item.id);
      const frame = { rect, index, look: '', mode: frameMode_, item };
      if (frameMode_ === 'open') {
        frame.bg = s('rect', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 6, class: 'st-frame-bg', style: '--stripe:' + color(index) });
        frame.fo = s('foreignObject', { x: rect.x, y: rect.y, width: rect.w, height: HEAD - 6, class: 'st-frame st-frame-head', data: { drag: frameId(item.id), stage: item.id } });
        scene.back.append(frame.bg);
        const { boxes } = frameBoxes(sys, item);
        const seq = [];
        for (const box of boxes) {
          const id = box.id, rel = { ...box.rel };
          const abs = { x: rect.x + rel.x, y: rect.y + rel.y, w: rel.w, h: rel.h };
          const fo = s('foreignObject', { x: abs.x, y: abs.y, width: abs.w, height: abs.h, class: 'st-box', data: { drag: id, stage: item.id } });
          scene.nodes.append(fo);
          scene.boxes.set(id, { id, fo, rect: abs, rel, row: box.row, members: box.members, stage: item.id, index, mounted: false });
          if (!box.row.depth) seq.push(abs);
        }
        frame.seq = seq;
      } else {
        frame.fo = s('foreignObject', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: 'st-frame', data: { drag: frameId(item.id), stage: item.id } });
      }
      scene.nodes.append(frame.fo);
      scene.frames.set(item.id, frame);
    });
    placeData(sys, saved);
    drawArrows(sys);
    applyStyles(sys);
    cull();
    sizeClass();
    // The new boxes fade in (a class on the group, so restyling later does not replay it).
    scene.nodes.classList?.add('fresh'); clearTimeout(scene.freshTimer); scene.freshTimer = setTimeout(() => scene?.nodes.classList?.remove('fresh'), 320);
  }
  // Expand all: documents and data the part reads (left of the frames) and writes (right).
  const DW = 200;
  function placeData(sys, saved) {
    const assets = assetsOf(sys); if (!assets?.length) return;
    const targetOf = refTarget(sys), known = item => [...item.reads, ...item.writes].some(ref => targetOf(ref));
    const inputs = assets.filter(item => !item.writes.length && known(item)), outputs = assets.filter(item => item.writes.length && known(item));
    const rects = [...scene.frames.values()].map(frame => frame.rect), left = Math.min(...rects.map(rect => rect.x)) - FRAME.gapX - DW, right = Math.max(...rects.map(rect => rect.x + rect.w)) + FRAME.gapX;
    const place = (list, x) => {
      let bottom = Math.min(...rects.map(rect => rect.y));
      const top = item => Math.min(...[...item.reads, ...item.writes].map(ref => targetOf(ref)?.rect.y ?? Infinity));
      for (const item of list.slice().sort((a, b) => top(a) - top(b))) {
        const id = 'data:' + item.id, hgt = 52 + 16 * Math.min(3, Math.ceil(String(item.label || item.pattern || '').length / 24)) + 15 * Math.min(2, Math.ceil(String(item.where || item.pattern || '').length / 26));
        const mine = saved[id], rect = mine && Number.isFinite(mine.x) ? { x: mine.x, y: mine.y, w: DW, h: hgt } : { x, y: Math.max(bottom, Number.isFinite(top(item)) ? top(item) : bottom), w: DW, h: hgt };
        if (!mine) bottom = rect.y + hgt + 16;
        const fo = s('foreignObject', { x: rect.x, y: rect.y, width: DW, height: hgt, class: 'st-box st-databox-fo', data: { drag: id } });
        fo.append(dataBox(item));
        scene.nodes.append(fo);
        scene.data.set(id, { id, fo, rect, item });
      }
    };
    place(inputs, left); place(outputs, right);
    // The world grows to hold them (for Fit).
    const all = [...rects, ...[...scene.data.values()].map(entry => entry.rect)], pad = FRAME.pad;
    const minX = Math.min(...all.map(rect => rect.x)) - pad, minY = Math.min(...all.map(rect => rect.y)) - pad;
    scene.layout.bounds = { x: minX, y: minY, w: Math.max(...all.map(rect => rect.x + rect.w)) + pad - minX, h: Math.max(...all.map(rect => rect.y + rect.h)) + pad - minY };
  }
  function dataBox(item) {
    const reads = item.reads.length, writes = item.writes.length;
    return h('div', { class: 'st-databox' + (ui.mapData === item.id ? ' selected' : ''), data: { act: 'mapData', id: item.id }, role: 'button', tabindex: 0, title: item.pattern || '' },
      h('span', { class: 'st-mapbox-kind' }, writes ? 'written' : 'read'),
      h('b', {}, item.label || item.pattern),
      h('div', { class: 'st-node-meta' }, item.where || item.pattern),
      h('div', { class: 'st-node-meta' }, [reads ? 'read by ' + plural(reads, 'step') : '', writes ? 'written by ' + plural(writes, 'step') : ''].filter(Boolean).join(' · ')));
  }
  // What a step ref points at on the canvas: its box when its stage is open, else its stage's frame.
  function refTarget(sys) {
    const refBox = boxByRef(), stageOf = new Map();
    for (const stage of sys.stages) for (const row of stepsOf(sys, stage.id) || []) stageOf.set(row.file + '#' + row.symbol, stage.id);
    return ref => refBox.get(ref) || (stageOf.has(ref) ? scene.frames.get(stageOf.get(ref)) : undefined);
  }
  // Which box shows a step (a method can sit in its class's box).
  function boxByRef() {
    const map = new Map();
    for (const box of scene.boxes.values()) for (const row of [box.row, ...box.members]) map.set(row.file + '#' + row.symbol, box);
    return map;
  }
  // An edge between two boxes: side to side when they sit in different columns, else a bracket on the left.
  function boxPath(a, b) {
    if (b.x >= a.x + a.w) { const y1 = a.y + Math.min(a.h / 2, 40), y2 = b.y + Math.min(b.h / 2, 40), mid = (a.x + a.w + b.x) / 2; return [[a.x + a.w, y1], [mid, y1], [mid, y2], [b.x, y2]]; }
    if (b.x + b.w <= a.x) { const y1 = a.y + Math.min(a.h / 2, 40), y2 = b.y + Math.min(b.h / 2, 40), mid = (b.x + b.w + a.x) / 2; return [[a.x, y1], [mid, y1], [mid, y2], [b.x + b.w, y2]]; }
    const x = Math.min(a.x, b.x) - 8, y1 = a.y + Math.min(a.h / 2, 24), y2 = b.y + Math.min(b.h / 2, 24);
    return [[a.x, y1], [x, y1], [x, y2], [b.x, y2]];
  }
  // Expand all's soft edges: nesting, part of (dashed) and data read/write. Retained paths,
  // re-pointed in place when a box moves.
  function extraEdges(sys) {
    const out = [], targetOf = refTarget(sys), seen = new Set();
    // Data read and write edges, at every level: one per file and box (or stage).
    const add = (data, target, write, title, lane) => { const key = data.id + (write ? '<' : '>') + nodeId(target); if (seen.has(key)) return; seen.add(key); out.push({ from: write ? target : data, to: write ? data : target, data, target, write, kind: 'data', title, lane }); };
    [...scene.data.values()].forEach((entry, index) => {
      const lane = (index % 9) - 4;
      for (const ref of entry.item.reads) { const target = targetOf(ref); if (target) add(entry, target, false, ref.split('#').pop() + ' reads ' + (entry.item.pattern || ''), lane); }
      for (const ref of entry.item.writes) { const target = targetOf(ref); if (target) add(entry, target, true, ref.split('#').pop() + ' writes ' + (entry.item.pattern || ''), lane); }
    });
    const expand = expandOf(sys); if (!expand) return out;
    const refBox = boxByRef();
    for (const box of scene.boxes.values()) if (box.row.parent && refBox.has(box.row.parent) && refBox.get(box.row.parent) !== box) out.push({ from: refBox.get(box.row.parent), to: box, kind: 'nest' });
    for (const [ref, names] of Object.entries(expand.partBuiltFrom || {})) {
      const whole = refBox.get(ref); if (!whole) continue;
      for (const name of names) {
        const piece = [...scene.boxes.values()].find(box => (box.row.kind === 'class' && box.row.symbol === name) || (box.row.kind === 'method' && box.row.owner === name));
        if (piece && piece !== whole) out.push({ from: piece, to: whole, kind: 'partof', label: 'part of', title: name + ' is part of ' + whole.row.symbol });
      }
    }
    return out;
  }
  // The id a node is dragged and hovered by: stage:<id>, step:…, data:<id>.
  const nodeId = node => node.item && !node.row && !String(node.id || '').startsWith('data:') ? 'stage:' + node.item.id : node.id;
  // A file link runs through the gaps: from the file's column along the outer gutter, along the
  // row gap above the target's stage, down the gutter beside it, and into its side. It never
  // crosses a stage card. lane (−4…4) keeps the links of different files apart.
  function dataRoute(edge) {
    const d = edge.data.rect, target = edge.target.rect, frame = (edge.target.stage ? scene.frames.get(edge.target.stage) : edge.target).rect;
    const frames = [...scene.frames.values()].map(item => item.rect), minX = Math.min(...frames.map(rect => rect.x)), maxX = Math.max(...frames.map(rect => rect.x + rect.w));
    const off = (edge.lane || 0) * 4, half = FRAME.gapX / 2, dy = d.y + Math.min(d.h / 2, 26), ty = target.y + Math.min(target.h / 2, 30) + off / 2, yg = frame.y - FRAME.gapY / 2 + off;
    let points;
    if (d.x + d.w <= minX + 1) {
      const xl = minX - half + off, gx = frame.x - half + off;
      points = frame.x <= minX + 1 ? [[d.x + d.w, dy], [xl, dy], [xl, ty], [target.x, ty]] : [[d.x + d.w, dy], [xl, dy], [xl, yg], [gx, yg], [gx, ty], [target.x, ty]];
    } else {
      const xr = maxX + half + off, gx = frame.x + frame.w + half + off;
      points = frame.x + frame.w >= maxX - 1 ? [[d.x, dy], [xr, dy], [xr, ty], [target.x + target.w, ty]] : [[d.x, dy], [xr, dy], [xr, yg], [gx, yg], [gx, ty], [target.x + target.w, ty]];
    }
    return edge.write ? points.reverse() : points;
  }
  const edgePoints = edge => edge.kind === 'data' ? dataRoute(edge) : boxPath(edge.from.rect, edge.to.rect);
  function drawExtras(sys) {
    scene.edges = extraEdges(sys).map(edge => {
      const points = edgePoints(edge), mid = points[Math.floor(points.length / 2)];
      edge.ends = [nodeId(edge.from), nodeId(edge.to)];
      edge.el = s('path', { d: pathOf(points), class: 'st-map-' + edge.kind, 'marker-end': edge.kind === 'nest' ? undefined : 'url(#st-map-arrow)' }, edge.title ? s('title', {}, edge.title) : undefined);
      edge.text = edge.label ? s('text', { x: mid[0] + 4, y: mid[1] - 4, class: 'st-edge-label' }, edge.label) : undefined;
      return edge;
    });
    scene.extra.replaceChildren(...scene.edges.flatMap(edge => [edge.el, edge.text]).filter(Boolean));
  }
  function moveEdges() {
    for (const edge of scene.edges) {
      const points = edgePoints(edge), mid = points[Math.floor(points.length / 2)];
      edge.el.setAttribute('d', pathOf(points));
      if (edge.text) { edge.text.setAttribute('x', mid[0] + 4); edge.text.setAttribute('y', mid[1] - 4); }
    }
  }
  // The selected step's or current hit's path: call links between lit boxes, bold.
  function drawPaths(found) {
    const sig = JSON.stringify([...found.path].sort()) + '|' + found.from + '|' + !!found.journey;
    if (sig === scene.pathSig) return;
    scene.pathSig = sig;
    const refBox = boxByRef(), lines = [];
    if ((found.from || found.journey) && found.calls) {
      const lit = new Set([found.from, ...found.path].filter(Boolean));
      for (const from of lit) for (const to of found.calls[from] || []) {
        const a = refBox.get(from), b = refBox.get(to);
        if (lit.has(to) && a && b && a !== b) lines.push(s('path', { d: pathOf(boxPath(a.rect, b.rect)), class: 'st-map-callpath', 'vector-effect': 'non-scaling-stroke', 'marker-end': 'url(#st-map-arrow-path)' }, s('title', {}, a.row.symbol + ' calls ' + b.row.symbol)));
      }
    }
    scene.paths.replaceChildren(...lines);
  }
  // Expand all zoomed out: titles only (0.35–0.6), then bars without text; text stays ≥ 11 px on screen.
  function sizeClass() {
    if (!scene) return;
    const size = ui.mapExpanded ? scene.size : 'full', el = scene.canvas.el;
    el.classList.toggle('size-title', size === 'title'); el.classList.toggle('size-bar', size === 'bar');
    if (size !== 'full') el.style.setProperty('--k', scene.canvas.view.k.toFixed(3));
  }
  function drawArrows(sys, { extras = true } = {}) {
    const flow = sys.stages.slice(1).map((item, index) => {
      const a = scene.frames.get(sys.stages[index].id).rect, b = scene.frames.get(item.id).rect;
      return s('path', { d: pathOf(framePath(a, b)), class: 'st-map-flow', 'marker-end': 'url(#st-map-arrow)' });
    });
    // In an open frame, faint lines between its top-level steps (reading order).
    const seq = [...scene.frames.values()].flatMap(frame => (frame.seq || []).slice(1).map((box, index) => s('path', { d: pathOf([[frame.seq[index].x + 20, frame.seq[index].y + frame.seq[index].h], [box.x + 20, box.y]]), class: 'st-map-seq' })));
    scene.arrows.replaceChildren(...flow, ...seq);
    if (extras) drawExtras(sys);
  }
  // Only boxes within one screen of the view get their content (culling).
  let cullTimer;
  function cull(viewport = scene?.canvas.viewport()) {
    if (!scene) return;
    const sys = system(); let mounted = 0;
    for (const box of scene.boxes.values()) {
      const show = inView(box.rect, viewport, 1);
      if (show && !box.mounted) { box.fo.replaceChildren(stepBox(box, sys)); box.mounted = true; }
      else if (!show && box.mounted) { box.fo.replaceChildren(); box.mounted = false; }
      if (box.mounted) mounted++;
    }
    scene.mounted = mounted;
  }
  // One step on the canvas: what it does, its decisions, behaviours and code place.
  function stepBox(box, sys) {
    const row = box.row, here = data.here?.file === row.file && data.here.line >= (row.line_start || 0) && data.here.line <= (row.line_end || 0);
    return h('div', { class: 'st-node flowstep st-mapbox' + (row.kind === 'class' ? ' classbox' : '') + (row.depth ? ' sub' : '') + (row.missing ? ' missing' : '') + (here ? ' here' : '') + (ui.mapStep === row.position && ui.mapStage === box.stage ? ' selected' : ''),
      data: { act: 'mapBox', stage: box.stage, position: row.position, file: row.file, line: row.line_start || 1, end: row.line_end || '' }, role: 'button', tabindex: 0,
      style: 'border-left: 4px solid ' + color(box.index), title: row.symbol + ' · ' + row.file + ':' + (row.line_start || '') + (row.kind === 'class' ? '\nClick: what it is made of' : '') },
      row.kind === 'class' || row.kind === 'method' ? h('span', { class: 'st-mapbox-kind' }, row.kind === 'class' ? 'class' : row.owner + '.') : undefined,
      h('b', {}, row.what || row.symbol),
      (row.decisions || []).map(item => h('div', { class: 'st-decision' + (item.kind === 'stops' ? ' stops' : '') }, (item.kind === 'stops' ? '⚠ ' : '◆ ') + item.text)),
      row.kinds?.length ? h('div', { class: 'st-node-kinds' }, row.kinds.map(kind => h('span', { class: 'st-kind k-' + kind }, KIND[kind] || kind))) : undefined,
      box.members.length ? h('ul', { class: 'st-mapbox-members' }, box.members.map(member => h('li', {}, h('code', {}, member.symbol), ' ', member.what || ''))) : undefined,
      h('div', { class: 'st-node-meta' }, row.symbol + ' · ' + fileName(row.file), row.kind === 'class' ? insideButton(box.stage, row) : row.kind === 'method' && row.owner ? insideButton(box.stage, row, '◇ Inside ' + row.owner) : undefined));
  }
  // The level of detail follows the zoom (with hysteresis); the frame under the pointer
  // (or the selected one) keeps its place on screen. Culls once the view is still.
  function sceneView(k) {
    const sys = system(); if (!sys || !scene) return;
    // While a click zooms to a stage, the level it asked for holds.
    const level = ui.mapExpanded || scene.hold > Date.now() ? scene.level : nextLevel(k, scene.level);
    if (level !== scene.level) { relevel(sys, level); return; }
    if (ui.mapExpanded) {
      const size = sizeLevel(k, scene.size);
      if (size !== scene.size) { scene.size = size; announce(size === 'full' ? 'Showing every step' : size === 'title' ? 'Showing step titles' : 'Showing the outline of every step'); }
      sizeClass();
    }
    saveMapViewSoon();
    clearTimeout(cullTimer); cullTimer = setTimeout(() => cull(), 80);
  }
  function relevel(sys, level) {
    anchored(sys, () => { scene.level = level; });
    announced(sys);
  }
  // Rebuild the canvas after change(), keeping one frame where it was on screen.
  function anchored(sys, change) {
    const canvas = scene.canvas, view = canvas.view, pointer = canvas.pointer;
    // The anchor: the frame under the pointer, else the selected one, else the one nearest the middle.
    const at = pointer ? { x: (pointer.x - view.x) / view.k, y: (pointer.y - view.y) / view.k } : undefined;
    const frames = [...scene.frames.entries()];
    let anchor = at && frames.find(([, frame]) => at.x >= frame.rect.x && at.x <= frame.rect.x + frame.rect.w && at.y >= frame.rect.y && at.y <= frame.rect.y + frame.rect.h)?.[0];
    if (!anchor && ui.mapStage && scene.frames.has(ui.mapStage)) anchor = ui.mapStage;
    if (!anchor) { const vp = canvas.viewport(), cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2; anchor = frames.sort(([, a], [, b]) => Math.hypot(a.rect.x + a.rect.w / 2 - cx, a.rect.y + a.rect.h / 2 - cy) - Math.hypot(b.rect.x + b.rect.w / 2 - cx, b.rect.y + b.rect.h / 2 - cy))[0]?.[0]; }
    const before = anchor && { ...scene.frames.get(anchor).rect };
    const offset = before && at ? { x: at.x - before.x, y: at.y - before.y } : { x: 0, y: 0 };
    change();
    buildScene(sys);
    scene.sig = sceneSig(sys);
    const after = anchor && scene.frames.get(anchor)?.rect;
    if (before && after) {
      // Keep the anchor frame's point under the pointer (or its corner) still on screen.
      const sx = (before.x + offset.x) * view.k + view.x, sy = (before.y + offset.y) * view.k + view.y;
      canvas.setView({ k: view.k, x: sx - (after.x + Math.min(offset.x, after.w)) * view.k, y: sy - (after.y + Math.min(offset.y, after.h)) * view.k });
    }
  }
  const levelName = () => scene.level === 'L2' ? 'steps' : scene.level === 'L1' ? 'stage outlines' : 'stage overview';
  function announced(sys) {
    announce('Showing ' + levelName());
    scene.canvas.el.setAttribute('aria-label', 'Map of ' + (sys.parts.find(item => item.id === sys.part)?.name || 'this part') + ', ' + levelName());
  }
  // Click a card: its frame opens and the canvas zooms to it (k ≥ 1.45), beside the panel.
  function zoomToStage(id) {
    const sys = system(); if (!sys || !scene || ui.mapExpanded || !stepsOf(sys, id)) return;
    scene.hold = Date.now() + 600;
    if (scene.level !== 'L2') { scene.level = 'L2'; buildScene(sys); scene.sig = sceneSig(sys); announced(sys); }
    requestAnimationFrame(() => { const rect = rectOf(id); if (rect) scene.canvas.fit(rect, { right: panelRoom(), minK: 1.45, maxK: 1.8, padding: 24, animate: true }); });
  }
  // Show the selected step's box (panel → canvas), keeping the zoom.
  function revealStep() {
    const box = scene && [...scene.boxes.values()].find(item => item.stage === ui.mapStage && item.row.position === ui.mapStep);
    if (box) scene.canvas.reveal(box.rect, { right: panelRoom() });
  }
  // One live region for the whole map (level changes, search counts, list view), kept across renders.
  // Made on first use: the view can be set up where there is no document yet.
  let live;
  const liveRegion = () => live ||= h('span', { class: 'st-map-live', role: 'status', 'aria-live': 'polite' });
  const announce = text => { liveRegion().textContent = text; };
  const sceneSig = sys => JSON.stringify([sys.stages.map(item => [item.id, item.name, item.gist, item.input, item.output, item.steps, item.stale, item.pinned, item.pending, item.files[0], item.fileCount, frameMode(sys, item)]), data.steps?.part === sys.part ? 'r' + data.steps.rev : '-', layoutMode(), savedFor(sys.part, layoutMode()), savedFor(sys.part, stepMode()), expandOf(sys) ? 'r' + expandOf(sys).rev : '-', data.assets?.part === sys.part ? 'a' + data.assets.rev : '-', !!ui.mapExpanded, !!(ui.mapChanges || ui.mapTrace)]);
  // An edge between two stages on the canvas (I/O, trace, changes), from their frames.
  const rectOf = id => scene?.frames.get(id)?.rect;
  const routeStages = (fromId, toId, lane) => { const a = rectOf(fromId), b = rectOf(toId); return a && b ? routeRects(a, b, lane, { rowBottom: Math.max(scene.layout.rowBottoms[a.row] ?? 0, a.y + a.h) }) : undefined; };
  function fitExpanded(animate = false) {
    if (!scene?.layout) return;
    scene.canvas.fit(scene.layout.bounds, { right: panelRoom(), maxK: 1, minK: 0.6, padding: 24, animate, byWidth: true });
    scene.size = 'full'; sizeClass();
  }
  function fitScene(animate = false) { if (scene?.layout) scene.canvas.fit(scene.layout.bounds, { right: panelRoom(), maxK: 1.1, minK: ui.mapExpanded ? 0.15 : 0.5, animate }); }
  // The look the current layer asks for: selection, dimming, changed cards, edges on demand.
  function applyStyles(sys) {
    const { selected, dimOf = () => undefined, overlay = () => [], extraOf } = scene.styleOpts || {};
    const found = searchState(sys);
    drawPaths(found);
    for (const entry of scene.data.values()) {
      const lit = found.journey ? found.journey.files.has(entry.item.id) : found.fileKeys.has(entry.item.id) || [...entry.item.reads, ...entry.item.writes].some(ref => found.path.has(ref) || ref === found.from);
      entry.fo.setAttribute('class', 'st-box st-databox-fo' + (ui.mapData === entry.item.id ? ' current' : found.active && !lit ? ' faded' : lit ? ' onpath' : ''));
    }
    // File links: the journey's links bold, the others faint while a path or journey is lit.
    for (const edge of scene.edges) {
      if (edge.kind !== 'data') continue;
      const refs = edge.target.row ? [edge.target.row, ...edge.target.members].map(row => row.file + '#' + row.symbol) : (stepsOf(sys, edge.target.item.id) || []).map(row => row.file + '#' + row.symbol);
      const on = found.journey ? found.journey.files.has(edge.data.item.id) && refs.some(ref => found.path.has(ref)) : false;
      edge.el.setAttribute('class', 'st-map-data' + (on ? ' hot' : found.active ? ' faint' : ''));
    }
    sys.stages.forEach((item, index) => {
      const frame = scene.frames.get(item.id); if (!frame) return;
      const hits = found.byStage.get(item.id) || 0;
      // A lit path (a picked file, a selected step) keeps the stages it runs through.
      const lit = found.path.size && (stepsOf(sys, item.id) || []).some(row => found.path.has(row.file + '#' + row.symbol) || row.file + '#' + row.symbol === found.from);
      const extra = { selected: item.id === selected, dim: dimOf(item, index) || (found.active && !hits && !lit ? 'nohit' : undefined), ...(hits ? { hits } : {}), ...(extraOf ? extraOf(item) : {}) };
      const look = JSON.stringify([extra, isHere(item.id), data.here?.others, frame.mode]);
      if (look !== frame.look) {
        frame.look = look;
        if (frame.mode === 'open') frame.fo.replaceChildren(frameHead(item, index, sys, extra));
        else frame.fo.replaceChildren(card(item, index, sys, { ...extra, outline: frame.mode === 'outline' ? stepsOf(sys, item.id) : undefined }));
      }
      if (frame.bg) frame.bg.setAttribute('class', 'st-frame-bg' + (extra.dim ? ' dim ' + extra.dim : '') + (extra.selected ? ' on' : ''));
    });
    for (const box of scene.boxes.values()) {
      const keys = [box.row, ...box.members].map(row => box.stage + '|' + row.position), refs = [box.row, ...box.members].map(row => row.file + '#' + row.symbol);
      const hit = keys.some(key => found.keys.has(key)), current = keys.includes(found.current), start = !!found.from && refs.includes(found.from), onPath = !hit && !start && refs.some(ref => found.path.has(ref));
      box.fo.setAttribute('class', 'st-box' + (dimOf(sys.stages[box.index], box.index) ? ' dim' : '') + (hit ? ' hit' : '') + (current ? ' current' : '') + (onPath ? ' onpath' : '') + (found.active && !hit && !onPath && !start ? ' faded' : ''));
      box.fo.children[0]?.classList?.toggle('selected', ui.mapStep === box.row.position && ui.mapStage === box.stage);
    }
    scene.overlay.replaceChildren(...overlay().filter(edge => edge.points).map(edge => s('path', { d: pathOf(edge.points), class: 'st-map-edge ' + edge.kind, 'marker-end': 'url(#st-map-arrow-' + (edge.kind === 'trace' ? 'in' : edge.kind) + ')' }, edge.title ? s('title', {}, edge.title) : undefined)));
  }
  // An open frame's header: the stage, its badge, and a chevron to fold it (when opened by hand).
  function frameHead(item, index, sys, extra) {
    const badge = badgeOf(item);
    return h('div', { class: 'st-frame-headcard' + (extra.selected ? ' on' : '') + (extra.dim ? ' dim ' + extra.dim : ''), style: '--stripe:' + color(index) },
      h('button', { class: 'st-map-headbtn', data: { act: 'mapStage', id: item.id }, 'aria-label': 'Stage ' + (index + 1) + ' of ' + sys.stages.length + ', ' + item.name + ', ' + plural(item.steps, 'step') }, h('span', { class: 'st-map-num' }, String(index + 1)), ' ', h('b', {}, item.name)),
      badge && badge.kind !== 'here' ? h('span', { class: 'st-badge st-map-badge ' + badge.kind }, badge.text) : undefined,
      extra.hits ? h('span', { class: 'st-map-hits', 'aria-label': matchText(extra.hits) }, String(extra.hits)) : undefined,
      handOpen(sys.part, item.id) ? act('mapChev', { id: item.id }, '▾', { class: 'st-map-chev', title: 'Fold this stage (Space)', 'aria-expanded': 'true' }) : undefined);
  }
  // The canvas for a part, styled for the current layer. Rebuilt only when its stages,
  // their modes or saved places change.
  function mapCanvas(sys, opts = {}) {
    if (!scene || scene.part !== sys.part) scene = createScene(sys);
    scene.styleOpts = opts;
    const sig = sceneSig(sys);
    if (sig !== scene.sig) { scene.sig = sig; buildScene(sys); } else applyStyles(sys);
    const saved = Object.keys(savedFor(sys.part, layoutMode())).length;
    const tools = h('div', { class: 'st-zoom st-map-zoom' },
      ui.mapExpanded ? act('mapOneRow', {}, ui.mapOneRow ? 'Grid' : 'One row', { title: ui.mapOneRow ? 'Stages in a grid' : 'Every stage left to right', 'aria-pressed': String(!!ui.mapOneRow) }) : undefined,
      saved ? act('mapResetLayout', {}, 'Reset layout', { title: 'Put the boxes back where Yamori placed them' }) : undefined,
      act('mapZoom', { by: 1.25 }, '+', { title: 'Zoom in (+)' }), act('mapZoom', { by: 0.8 }, '−', { title: 'Zoom out (−)' }), act('mapFit', {}, 'Fit', { title: 'See every stage (0)' }), fullButton());
    scene.wrap.replaceChildren(scene.canvas.el, tools);
    // Size the canvas to the panel's free height once it is on the page, then restore or fit.
    requestAnimationFrame(() => {
      const top = scene.wrap.getBoundingClientRect?.().top || 0, height = Math.max(360, (root.ownerDocument.defaultView?.innerHeight || 800) - top - 16);
      scene.wrap.style.height = height + 'px';
      if (!scene.fitted) { scene.fitted = true; const view = ui.mapViews[sys.part]; if (view) scene.canvas.setView(view); else fitScene(); }
    });
    return scene.wrap;
  }
  // Drag a stage frame (its steps come along) or, in an open frame, one step box.
  function dragNode(id, dx, dy) {
    const sys = system(); if (!sys || !scene) return;
    if (id.startsWith('stage:')) {
      const frame = scene.frames.get(id.slice(6)); if (!frame) return;
      frame.start ||= { x: frame.rect.x, y: frame.rect.y };
      const nx = Math.round(frame.start.x + dx), ny = Math.round(frame.start.y + dy), mx = nx - frame.rect.x, my = ny - frame.rect.y;
      frame.rect.x = nx; frame.rect.y = ny;
      frame.fo.setAttribute('x', nx); frame.fo.setAttribute('y', ny);
      if (frame.bg) { frame.bg.setAttribute('x', nx); frame.bg.setAttribute('y', ny); }
      for (const box of scene.boxes.values()) if (box.stage === frame.item.id) { box.rect.x += mx; box.rect.y += my; box.fo.setAttribute('x', box.rect.x); box.fo.setAttribute('y', box.rect.y); }
    } else if (id.startsWith('data:')) {
      const entry = scene.data.get(id); if (!entry) return;
      entry.start ||= { x: entry.rect.x, y: entry.rect.y };
      entry.rect.x = Math.round(entry.start.x + dx); entry.rect.y = Math.round(entry.start.y + dy);
      entry.fo.setAttribute('x', entry.rect.x); entry.fo.setAttribute('y', entry.rect.y);
    } else {
      const box = scene.boxes.get(id); if (!box) return;
      const frame = scene.frames.get(box.stage);
      box.start ||= { ...box.rel };
      box.rel.x = Math.round(box.start.x + dx); box.rel.y = Math.round(box.start.y + dy);
      box.rect.x = frame.rect.x + box.rel.x; box.rect.y = frame.rect.y + box.rel.y;
      box.fo.setAttribute('x', box.rect.x); box.fo.setAttribute('y', box.rect.y);
    }
    drawArrows(sys, { extras: false }); moveEdges(); scene.pathSig = ''; drawPaths(searchState(sys));
  }
  // Which stage a saved step id belongs to (from map/steps).
  function stageOfStep(sys, id) {
    const all = data.steps?.part === sys.part ? data.steps : undefined; if (!all) return undefined;
    for (const [stage, rows] of Object.entries(all.stages)) { const withFile = rows.map(row => ({ ...row, file: all.files[row.f] })); if (withFile.some(row => stepIdOf(row, withFile) === id)) return stage; }
    return undefined;
  }
  function dropNode(id) {
    const sys = system(); if (!sys || !scene) return;
    const step = id.startsWith('step:'), mode = step ? stepMode() : layoutMode(), key = layoutKey(sys.part, mode);
    const next = { ...(ui.mapLayouts[key] || {}) };
    if (id.startsWith('stage:')) { const frame = scene.frames.get(id.slice(6)); if (!frame) return; frame.start = undefined; next[id] = { x: frame.rect.x, y: frame.rect.y }; }
    else if (id.startsWith('data:')) { const entry = scene.data.get(id); if (!entry) return; entry.start = undefined; next[id] = { x: entry.rect.x, y: entry.rect.y }; }
    else { const box = scene.boxes.get(id); if (!box) return; box.start = undefined; next[id] = { x: box.rel.x, y: box.rel.y }; }
    // Unknown ids (deleted stages or steps) are dropped on this write.
    const known = new Set([...sys.stages.map(item => frameId(item.id)), ...scene.boxes.keys(), ...scene.data.keys()]);
    // Steps of frames that are folded now are kept (they are not on the canvas to check).
    const shown = new Set(sys.stages.filter(item => scene.frames.get(item.id)?.mode === 'open').map(item => item.id));
    const folded = name => name.startsWith('step:') && !shown.has(stageOfStep(sys, name));
    for (const name of Object.keys(next)) if (!known.has(name) && !folded(name)) delete next[name];
    ui.mapLayouts[key] = next;
    send('layout', { key, all: next });
    scene.sig = sceneSig(sys);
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
        h('span', { class: 'st-map-rowtools' }, insideButton(card.id, (stepsOf(sys, card.id) || []).find(item => item.position === step.position)), act('mapTrace', { position: step.position }, '⤳', { class: 'st-map-trace', title: 'Trace this step through the part (T)', 'aria-label': 'Trace step ' + (step.position + 1) }),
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
      tab === 'inside' && payload.layers ? [h('div', { class: 'st-row' }, act('mapInside', { stage: payload.stage, position: payload.position, key: payload.file + '#' + payload.symbol }, '◇ Open the diagram', { title: 'Its parts as a diagram you can zoom, step through and open further' })), layersView()]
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
  // --- What changed: readable pseudocode diffs, and the layer that lists the changes ---
  const titleLine = text => /^\s*#{1,3}\s+\S/.test(text) && !/^\s*#\s*(Context|Why|How|What|Example)/i.test(text);
  const cleanPseudo = text => String(text || '').split('\n').filter(line => !titleLine(line)).join('\n').replace(/\s+$/, '');
  function pseudoDiff(step, key, { full = false, view = 'changes' } = {}) {
    const box = h('div', { class: 'st-pdiff' });
    const lines = view === 'before' ? cleanPseudo(step.before).split('\n').map(text => ({ kind: 'same', text }))
      : view === 'now' ? cleanPseudo(step.after).split('\n').map(text => ({ kind: 'same', text }))
      : lineDiff(cleanPseudo(step.before), cleanPseudo(step.after));
    const open = ui.mapOpenRuns || {}, rows = [];
    // One line, formatted like the Read tab's pseudocode card: field labels (PURPOSE, STEPS…),
    // bullets, numbered steps, warnings; added lines get a green bar, removed ones a red one.
    const lineRow = line => {
      const kind = linesOf(line.text)[0]?.kind || '', raw = line.text.replace(/ -> /g, ' → '), body = raw.trimStart(), indent = Math.min(6, Math.floor((raw.length - body.length) / 2));
      const row = h('div', { class: 'st-pdiff-row ' + line.kind + (kind ? ' ' + kind : '') + (body ? '' : ' blank') });
      const text = h('div', { class: 'st-pdiff-text' }); text.style.paddingLeft = indent * 14 + 'px';
      const field = /^([A-Z][A-Z ]{2,}):\s*(.*)$/.exec(body), bullet = /^[-*•]\s+(.*)$/.exec(body), numbered = /^(\d+)[.)]\s+(.*)$/.exec(body);
      if (field) { row.classList.add('field'); text.append(h('span', { class: 'st-pdiff-label' }, field[1] === 'EDGE CASES' ? 'Worth checking' : field[1].toLowerCase())); if (field[2]) rich(text, field[2]); }
      else if (bullet) { text.append(h('span', { class: 'st-pdiff-bullet', 'aria-hidden': 'true' }, '•')); rich(text, bullet[1]); }
      else if (numbered) { text.append(h('span', { class: 'st-pdiff-bullet num' }, numbered[1] + '.')); rich(text, numbered[2]); }
      else { if (/^⚠/.test(body)) row.classList.add('risk'); rich(text, body.replace(/^#\s*/, '')); }
      if (line.kind !== 'same') row.setAttribute('aria-label', (line.kind === 'add' ? 'Added: ' : 'Removed: ') + body);
      row.append(text); return row;
    };
    // Runs of the same kind, so removed and unchanged stretches can fold.
    const runs = [];
    for (const line of lines) { const last = runs.at(-1); if (last && last.kind === line.kind) last.lines.push(line); else runs.push({ kind: line.kind, lines: [line] }); }
    runs.forEach((run, index) => {
      const id = key + ':' + index;
      if (view === 'changes' && run.kind === 'del' && !open[id]) { rows.push(act('mapRun', { id }, '− ' + plural(run.lines.length, 'line') + ' removed · show', { class: 'st-pdiff-fold del' })); return; }
      if (view === 'changes' && run.kind === 'same' && run.lines.length > (full ? 12 : 4) && !open[id]) {
        const keep = index === 0 ? 0 : 1, tail = index === runs.length - 1 ? 0 : 1;
        run.lines.slice(0, keep).forEach(line => rows.push(lineRow(line)));
        rows.push(act('mapRun', { id }, '… ' + plural(run.lines.length - keep - tail, 'unchanged line') + ' · show', { class: 'st-pdiff-fold' }));
        run.lines.slice(run.lines.length - tail).forEach(line => rows.push(lineRow(line)));
        return;
      }
      if (run.kind === 'del' && open[id]) rows.push(act('mapRun', { id }, 'hide removed lines', { class: 'st-pdiff-fold del' }));
      run.lines.forEach(line => rows.push(lineRow(line)));
    });
    box.append(...rows);
    return box;
  }
  function changeBody(item, full) {
    const tab = (ui.mapChangeView || {})[item.id] || 'changes', data_ = item.partial ? (data.change?.item?.id === item.id ? data.change.item : undefined) : item;
    if (!data_) return link('mapLoadChange', { id: item.id }, 'Show the change');
    const added = data_.steps.reduce((sum, step) => sum + lineDiff(cleanPseudo(step.before), cleanPseudo(step.after)).filter(line => line.kind === 'add').length, 0);
    return [h('div', { class: 'st-row st-map-tabs', role: 'tablist', 'aria-label': 'Show' },
        ['changes', 'before', 'now'].map(name => act('mapChangeView', { id: item.id, view: name }, { changes: 'Changes', before: 'Before', now: 'Now' }[name], { role: 'tab', 'aria-selected': String(tab === name) })),
        spacer(), muted(plural(added, 'line') + ' new or changed')),
      // Changes: only the functions whose pseudocode changed; the rest on one line.
      (() => {
        const changed = step => cleanPseudo(step.before) !== cleanPseudo(step.after);
        const shown = tab === 'changes' ? data_.steps.filter(changed) : data_.steps, same = tab === 'changes' ? data_.steps.filter(step => !changed(step)) : [];
        return [shown.map(step => h('section', { class: 'st-pdiff-step' },
            h('h4', {}, h('code', {}, step.symbol), ' ', act('jump', { file: step.file, line: step.line || 1 }, fileName(step.file) + (step.line ? ':' + step.line : ''), { class: 'st-chip', title: 'Open the source' })),
            cleanPseudo(tab === 'before' ? step.before : step.after) || tab === 'changes' ? pseudoDiff(step, item.id + ':' + data_.steps.indexOf(step) + ':' + tab, { full, view: tab }) : muted('No pseudocode.'))),
          shown.length ? undefined : muted('The pseudocode reads the same; only the code changed.'),
          same.length ? h('p', { class: 'st-muted st-pdiff-same' }, 'Unchanged: ', ...same.map((step, index) => [index ? ', ' : '', h('code', {}, step.symbol)])) : undefined];
      })()];
  }
  // --- What changed: pending changes lit on the map, reviewed in the panel ---
  function changesLayer(sys) {
    const payload = data.changes && data.changes.part === sys.part ? data.changes : undefined;
    if (!payload) return [muted('Loading the changes…')];
    const scoped = ui.mapChanges?.stage, items = payload.items.filter(item => !scoped || item.stage_id === scoped);
    const byStage = new Map(); for (const item of payload.items) (byStage.get(item.stage_id) || byStage.set(item.stage_id, []).get(item.stage_id)).push(item);
    const newest = payload.items[0], when = newest ? new Date(newest.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const shas = newest?.base_sha || newest?.head_sha ? (newest.base_sha || '?').slice(0, 7) + ' → ' + (newest.head_sha || 'now').slice(0, 7) : '';
    const banner = h('div', { class: 'st-upgrade st-map-changes-banner', role: 'status' },
      h('div', {}, h('b', {}, byStage.size + ' of ' + payload.stages + ' stages changed'), ' ', muted((newest?.source ? newest.source + ' · ' : 'Found ') + when + (shas ? ' · ' + shas : ''))),
      h('div', { class: 'st-row' }, payload.items.length > 1 ? go('decideAll', { part: sys.part, status: 'approved' }, 'Approve all') : undefined, link('mapChangesExit', {}, 'Show all stages')));
    const extraOf = item => byStage.has(item.id) ? { changed: true, summary: byStage.get(item.id)[0].summary + (byStage.get(item.id).length > 1 ? ' (+' + (byStage.get(item.id).length - 1) + ' more)' : '') } : {};
    const dimOf = item => byStage.has(item.id) ? undefined : 'far changes';
    const decide = item => h('div', { class: 'st-row st-map-decide' },
      h('textarea', { id: 'st-map-why-' + item.id, rows: 1, placeholder: 'Why (optional, kept in the change log)' }),
      go('mapDecide', { id: item.id, status: 'approved' }, 'Approve'), act('mapDecide', { id: item.id, status: 'rejected' }, 'Reject'), act('diff', { id: item.id }, 'Open diff', { title: 'The code diff in the editor' }));
    const cardFor = item => h('article', { class: 'st-card st-map-change', 'aria-label': 'Change to ' + item.stage_name },
      h('h3', {}, item.stage_name, spacer(), act('mapEnlarge', { id: item.id }, 'Enlarge ⤢', { class: 'st-link', title: 'Read this change full width' })),
      h('p', { class: 'st-map-change-summary' }, item.summary),
      muted(new Date(item.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + (item.files.length ? ' · ' + item.files.map(fileName).join(' · ') : '')),
      changeBody(item, false), decide(item));
    // One change, full width: everything readable, the map out of the way.
    const enlarged = ui.mapChangeFull !== undefined && payload.items.find(item => item.id === ui.mapChangeFull);
    if (enlarged) {
      if (enlarged.partial && data.change?.item?.id !== enlarged.id) mapClient.ask('change', { part: sys.part, id: enlarged.id }, state().rev);
      return [banner, h('article', { class: 'st-map-change full', 'aria-label': 'Change to ' + enlarged.stage_name },
        h('div', { class: 'st-row' }, link('mapEnlarge', { id: '' }, '← All changes'), spacer(), muted(new Date(enlarged.at).toLocaleString())),
        h('h2', {}, enlarged.stage_name), h('p', { class: 'st-map-change-summary' }, enlarged.summary),
        enlarged.files.length ? muted(enlarged.files.join(' · ')) : undefined,
        changeBody(enlarged, true), decide(enlarged))];
    }
    return [banner, h('div', { class: 'st-map-split' },
      h('div', { class: 'st-map-left' }, mapCanvas(sys, { dimOf, extraOf })),
      h('aside', { class: 'st-map-panel', 'aria-label': 'What changed' }, h('p', { class: 'st-eyebrow' }, scoped ? 'Changes to this stage' : 'What changed'),
        scoped ? link('mapChangesAll', {}, 'All changed stages') : undefined, items.map(cardFor)))];
  }
  function enterChanges(stage) {
    ui.mapChanges = { stage }; ui.mapStage = undefined; ui.mapStepOpen = undefined; ui.mapTrace = undefined; ui.mapData = undefined; ui.mapExpanded = false;
    mapClient.ask('changes', { part: partNow() }, state().rev);
    // The changed stages read best as cards: back to the overview, fitted.
    if (scene) { scene.hold = Date.now() + 500; scene.level = 'L0'; scene.sig = ''; }
    render();
    requestAnimationFrame(() => fitScene(true));
  }
  function exitChanges(toast) { ui.mapChanges = undefined; if (toast) { ui.mapToast = toast; setTimeout(() => { if (ui.mapToast === toast) { ui.mapToast = undefined; render(); } }, 3000); } render(); }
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
  function body() { root.classList?.toggle('st-map-full', !!ui.mapFull); return [layerBody(), liveRegion()]; }
  // Enlarge: the map fills the panel (the page header and tools step aside); Esc comes back.
  const fullButton = () => act('mapFull', {}, ui.mapFull ? 'Exit full view' : '⤢ Enlarge', { title: ui.mapFull ? 'Back to the page (Esc)' : 'Fill the whole panel', 'aria-pressed': String(!!ui.mapFull) });
  function toggleFull() { ui.mapFull = !ui.mapFull; render(); announce(ui.mapFull ? 'Full view' : 'Back to the page'); root.querySelector('.st-canvas2')?.focus?.({ preventScroll: true }); }
  function layerBody() {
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
    const openStageCard = ui.mapStage && sys.stages.find(item => item.id === ui.mapStage);
    if (ui.mapTrace) return [header(sys), breadcrumb(sys, openStageCard, 'trace'), notices(sys), traceLayer(sys)];
    if (ui.mapChanges) {
      // The last decision empties the queue: back to the map, with a short note.
      if (data.changes?.part === sys.part && data.changes.items.length === 0) { exitChanges('All changes reviewed.'); return [header(sys)]; }
      return [header(sys), notices(sys), searchBar(sys), changesLayer(sys)];
    }
    if (ui.mapInside) {
      if (ui.mapInside.part !== sys.part) ui.mapInside = undefined;
      else { const stageCard = sys.stages.find(item => item.id === ui.mapInside.stage); return [header(sys), breadcrumb(sys, stageCard, 'inside ' + ui.mapInside.root.split('#').pop()), notices(sys), insideLayer(sys)]; }
    }
    if (openStageCard && ui.mapStepOpen !== undefined) { const row = data.stage?.steps?.find(item => item.position === ui.mapStepOpen); return [header(sys), breadcrumb(sys, openStageCard, row?.symbol || 'step ' + (ui.mapStepOpen + 1)), notices(sys), stepLayer(sys)]; }
    if (openStageCard) return [header(sys), breadcrumb(sys, openStageCard), notices(sys), searchBar(sys), workflowsStrip(sys), stageLayer(sys)];
    const journey = ui.mapData !== undefined ? searchState(sys).journey : undefined;
    const canvas = journey ? h('div', { class: 'st-map-split' + ((root.clientWidth || 900) >= 760 ? '' : ' overlay') }, h('div', { class: 'st-map-left' }, mapCanvas(sys)), journeyPanel(sys, journey)) : mapCanvas(sys);
    return [header(sys), ui.mapToast ? h('p', { class: 'st-notice', role: 'status' }, ui.mapToast) : undefined, notices(sys), oldLayoutNotice(sys), searchBar(sys), workflowsStrip(sys), legend(sys), canvas, hereStatus(sys)];
  }
  // --- Workflows: every workflow on a canvas above the stages (draggable), what flows
  // between them and the code they share. Clicking one shows its stages below. ---
  let partsScene;
  const PW = 230, PH = 112, SH = 74, PARTS_KEY = 'map:_all:parts';
  function workflowsStrip(sys) {
    if (sys.parts.length < 2) return undefined;
    const payload = data.parts;
    if (!payload || payload.rev !== sys.rev) { if (ui.mapPartsAsked !== sys.rev) { ui.mapPartsAsked = sys.rev; mapClient.ask('parts', {}, sys.rev); } }
    const head = h('div', { class: 'st-strip-head' }, h('b', {}, 'Workflows'), muted(' ' + sys.parts.length + ' · arrows: what one hands to another · dashed: shared code · drag to arrange'), spacer(),
      act('mapStrip', {}, ui.mapStripHidden ? 'Show' : 'Hide', { class: 'st-link', 'aria-expanded': String(!ui.mapStripHidden), title: ui.mapStripHidden ? 'Show every workflow' : 'Hide the workflows' }));
    if (ui.mapStripHidden) return h('section', { class: 'st-strip folded', 'aria-label': 'Workflows' }, head);
    if (!payload) return h('section', { class: 'st-strip', 'aria-label': 'Workflows' }, head, h('p', { class: 'st-muted', role: 'status' }, 'Loading every workflow…'));
    if (!partsScene) {
      const canvas = createCanvas({ h, s, label: 'Map of every workflow', minZoom: 0.3, maxZoom: 1.6, onDrag: (id, dx, dy) => dragPart(id, dx, dy), onDrop: id => dropPart(id) });
      const defs = s('defs', {}, s('marker', { id: 'st-parts-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: 'st-arrowhead' })));
      canvas.svg.insertBefore(defs, canvas.world);
      const edges = s('g', { class: 'st-parts-edges', 'aria-hidden': 'true' }), nodes = s('g', { class: 'st-parts-nodes', role: 'list' });
      canvas.world.append(edges, nodes);
      canvas.onFit = () => fitParts(true);
      partsScene = { canvas, edges, nodes, wrap: h('div', { class: 'st-map-canvaswrap st-strip-canvas' }, canvas.el), sig: '', fitted: false, rects: new Map(), cards: new Map() };
    }
    const found = searchState(sys), counts = found.byPart;
    const sig = JSON.stringify([payload.rev, payload.parts.map(part => [part.id, part.pending, part.stale]), sys.part, data.here?.part, ui.mapLayouts[PARTS_KEY] || {}]);
    if (sig !== partsScene.sig) { partsScene.sig = sig; buildParts(sys, payload); }
    // Search hits per workflow: a count on the card, the rest fade.
    for (const [id, card] of partsScene.cards) {
      const hits = counts.get(id) || 0;
      card.classList.toggle('faded', finder.queryWords(ui.mapQuery).length > 0 && !hits);
      const badge = card.querySelector('.st-map-hits');
      if (badge) { badge.textContent = hits ? String(hits) : ''; badge.hidden = !hits; }
    }
    const tools = h('div', { class: 'st-zoom st-map-zoom' }, act('mapZoom', { by: 1.25, scope: 'parts' }, '+', { title: 'Zoom in' }), act('mapZoom', { by: 0.8, scope: 'parts' }, '−', { title: 'Zoom out' }), act('mapFit', { scope: 'parts' }, 'Fit', { title: 'See every workflow' }),
      Object.keys(ui.mapLayouts[PARTS_KEY] || {}).length ? act('mapResetParts', {}, 'Reset layout', { title: 'Put the workflows back where Yamori placed them' }) : undefined);
    partsScene.wrap.replaceChildren(partsScene.canvas.el, tools);
    partsScene.wrap.style.height = (ui.mapStripH || 250) + 'px';
    if (!partsScene.fitted) requestAnimationFrame(() => { if (!partsScene.fitted && partsScene.bounds) { partsScene.fitted = true; fitParts(); } });
    return h('section', { class: 'st-strip', 'aria-label': 'Workflows' }, head, partsScene.wrap);
  }
  function buildParts(sys, payload) {
    const name = id => payload.parts.find(part => part.id === id)?.name || id;
    const nodes = [...payload.parts.map(part => ({ id: part.id, kind: 'part', part })), ...payload.shared.map(box => ({ id: box.id, kind: 'shared', box }))];
    const links = [...payload.links.map(link => ({ ...link, kind: 'flow' })), ...payload.codeLinks.map(link => ({ ...link, kind: 'code', title: name(link.from) + ' uses code from ' + name(link.to) })),
      ...payload.shared.flatMap(box => box.usedBy.map(from => ({ from, to: box.id, kind: 'code', title: name(from) + ' uses ' + box.folder })))];
    // Layers run top to bottom (the canvas is wide and short): lay out sideways, then turn it.
    const turned = layeredLayout(nodes, links, { width: PH, height: PW, gapX: 56, gapY: 28, isolatedBelow: true });
    const layout = { positions: new Map([...turned.positions].map(([id, at]) => [id, { x: at.y, y: at.x }])) };
    const saved = ui.mapLayouts[PARTS_KEY] || {};
    partsScene.rects.clear(); partsScene.cards.clear(); partsScene.links = links; partsScene.name = name;
    partsScene.nodes.replaceChildren(...nodes.map(node => {
      const at = layout.positions.get(node.id), shared = node.kind === 'shared', mine = saved['part:' + node.id];
      const rect = mine && Number.isFinite(mine.x) ? { x: mine.x, y: mine.y, w: shared ? PW - 30 : PW, h: shared ? SH : PH } : { x: at.x + (shared ? 15 : 0), y: at.y + (shared ? (PH - SH) / 2 : 0), w: shared ? PW - 30 : PW, h: shared ? SH : PH };
      const fo = s('foreignObject', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: 'st-parts-node', data: { drag: 'part:' + node.id } });
      const card = shared ? sharedCard(node.box, name) : partCard(node.part, sys);
      fo.append(card);
      partsScene.rects.set(node.id, { rect, fo });
      if (!shared) partsScene.cards.set(node.id, card);
      return fo;
    }));
    drawPartEdges();
    const all = [...partsScene.rects.values()].map(entry => entry.rect), minX = Math.min(...all.map(rect => rect.x)), minY = Math.min(...all.map(rect => rect.y));
    partsScene.bounds = { x: minX - 24, y: minY - 24, w: Math.max(...all.map(rect => rect.x + rect.w)) - minX + 48, h: Math.max(...all.map(rect => rect.y + rect.h)) - minY + 48 };
  }
  function drawPartEdges() {
    const rects = partsScene.rects, name = partsScene.name;
    partsScene.edges.replaceChildren(...(partsScene.links || []).filter(link => rects.has(link.from) && rects.has(link.to) && link.from !== link.to).flatMap(link => {
      const points = partPath(rects.get(link.from).rect, rects.get(link.to).rect), mid = points[Math.floor(points.length / 2)];
      const title = link.title || name(link.from) + ' ' + link.label + ' ' + name(link.to);
      return [s('path', { d: pathOf(points), class: 'st-parts-edge ' + link.kind, 'marker-end': 'url(#st-parts-arrow)' }, s('title', {}, title)),
        link.kind === 'flow' && link.label ? s('text', { x: mid[0] + 6, y: mid[1] - 6, class: 'st-edge-label' }, link.label.length > 28 ? link.label.slice(0, 27) + '…' : link.label) : undefined].filter(Boolean);
    }));
  }
  // Between workflow cards: down from the bottom into the top of a card below, else side to side.
  function partPath(a, b) {
    if (b.y >= a.y + a.h) { const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2, mid = (a.y + a.h + b.y) / 2; return [[x1, a.y + a.h], [x1, mid], [x2, mid], [x2, b.y]]; }
    if (a.y >= b.y + b.h) { const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2, mid = (b.y + b.h + a.y) / 2; return [[x1, a.y], [x1, mid], [x2, mid], [x2, b.y + b.h]]; }
    return boxPath(a, b);
  }
  function dragPart(id, dx, dy) {
    const entry = partsScene?.rects.get(id.slice(5)); if (!entry) return;
    entry.start ||= { x: entry.rect.x, y: entry.rect.y };
    entry.rect.x = Math.round(entry.start.x + dx); entry.rect.y = Math.round(entry.start.y + dy);
    entry.fo.setAttribute('x', entry.rect.x); entry.fo.setAttribute('y', entry.rect.y);
    drawPartEdges();
  }
  function dropPart(id) {
    const entry = partsScene?.rects.get(id.slice(5)); if (!entry) return;
    entry.start = undefined;
    const next = { ...(ui.mapLayouts[PARTS_KEY] || {}), [id]: { x: entry.rect.x, y: entry.rect.y } };
    for (const name of Object.keys(next)) if (!partsScene.rects.has(name.slice(5))) delete next[name];
    ui.mapLayouts[PARTS_KEY] = next;
    send('layout', { key: PARTS_KEY, all: next });
    partsScene.sig = JSON.stringify([data.parts?.rev, data.parts?.parts.map(part => [part.id, part.pending, part.stale]), partNow(), data.here?.part, next]);
  }
  function fitParts(animate = false) { if (partsScene?.bounds) partsScene.canvas.fit(partsScene.bounds, { maxK: 1, minK: 0.45, padding: 16, animate }); }
  function partCard(part, sys) {
    const here = data.here?.part === part.id, current = part.id === sys.part;
    return h('button', { class: 'st-part-card' + (current ? ' current' : '') + (here ? ' here' : ''), role: 'listitem', data: { act: 'mapOpenPart', id: part.id }, title: part.summary,
      'aria-label': part.name + ', ' + plural(part.stages.length, 'stage') + (part.pending ? ', ' + part.pending + ' changes waiting' : '') + (here ? ', your file is here' : '') + (current ? ', shown below' : '') },
      h('span', { class: 'st-part-head' }, h('b', {}, part.name), h('span', { class: 'st-map-hits', hidden: true }),
        part.pending ? h('span', { class: 'st-badge st-map-badge pending' }, part.pending + ' waiting') : part.stale ? h('span', { class: 'st-badge st-map-badge stale' }, 'stale') : undefined,
        here ? h('span', { class: 'st-badge st-map-badge here' }, '●') : undefined),
      h('span', { class: 'st-part-flow' }, part.stages.slice(0, 6).map((stage, index) => [index ? ' → ' : '', h('span', { style: '--stripe:' + color(index) }, stage.name)]), part.stages.length > 6 ? ' → …' : ''),
      h('span', { class: 'st-part-meta' }, Object.keys(part.behaviors || {}).map(kindIcon), ' ', plural(part.stages.length, 'stage') + ' · ' + plural(part.files, 'file')));
  }
  function sharedCard(box, name) {
    return h('div', { class: 'st-part-shared', role: 'listitem', title: (box.about ? box.about + '\n' : '') + 'Used by ' + box.usedBy.map(name).join(', ') },
      h('span', { class: 'st-eyebrow' }, 'Shared code'), h('b', {}, box.name),
      h('span', { class: 'st-part-meta' }, plural(box.files, 'file') + ' · used by ' + plural(box.usedBy.length, 'workflow')));
  }
  function openPart(id) {
    const sys = system(); if (!sys || id === sys.part) return;
    ui.mapStage = undefined; ui.mapStepOpen = undefined; ui.mapTrace = undefined; ui.mapData = undefined;
    mapClient.ask('open', { part: id });
    announce('Showing ' + (sys.parts.find(item => item.id === id)?.name || 'the workflow'));
  }
  // --- Search: every step of the part (or every part), ranked; the canvas shows the hits ---
  const finder = stepSearch();
  const matchText = n => n + (n === 1 ? ' match' : ' matches');
  let searchMemo;
  // The ranked hits for the query: [{ part, stage, stageName, position, what, symbol, file, line }].
  // Search covers every workflow when the project has several (the first view is the whole system).
  const searchAll = sys => sys.parts.length > 1;
  function searchHits(sys) {
    const words = finder.queryWords(ui.mapQuery);
    if (!words.length) return [];
    if (searchAll(sys)) {
      const reply = data.search && data.search.q === ui.mapQuery ? data.search : undefined;
      if (!reply) return [];
      if (searchMemo?.reply !== reply) searchMemo = { reply, hits: groupHits(reply.hits) };
      return searchMemo.hits;
    }
    const steps = data.steps?.part === sys.part ? data.steps : undefined;
    if (!steps) return [];
    const key = JSON.stringify([ui.mapQuery, sys.part, steps.rev]);
    if (searchMemo?.key === key) return searchMemo.hits;
    const entries = sys.stages.flatMap(stage => (steps.stages[stage.id] || []).map(row => ({ stage: stage.id, stageName: stage.name, row: { ...row, file: steps.files[row.f] } })));
    const hits = finder.rank(entries, words, entry => finder.stepFields(entry.row, entry.stageName, fileName(entry.row.file)))
      .map(({ item }) => ({ part: sys.part, stage: item.stage, stageName: item.stageName, position: item.row.position, what: item.row.what, symbol: item.row.symbol, file: item.row.file, line: item.row.line_start }));
    searchMemo = { key, hits: groupHits(hits) };
    return searchMemo.hits;
  }
  // Hits stay in rank order, but each stage's hits sit together (best stage first), so the
  // dropdown has one heading per stage and Enter walks a stage before moving on.
  function groupHits(hits) {
    const groups = new Map();
    for (const hit of hits) { const key = hit.part + '|' + hit.stage; (groups.get(key) || groups.set(key, []).get(key)).push(hit); }
    return [...groups.values()].flat();
  }
  // Files of this workflow that match the search (name, pattern, folder): choosing one shows its journey.
  function fileHits(sys) {
    const words = finder.queryWords(ui.mapQuery), assets = assetsOf(sys) || [];
    if (!words.length || !assets.length) return [];
    return finder.rank(assets, words, item => [[item.label, 3], [item.pattern, 2], [item.where, 1]], { limit: 8 }).map(({ item }) => item);
  }
  const hitIndex = (hits, index) => hits.length ? ((index % hits.length) + hits.length) % hits.length : undefined;
  // What the canvas shows for the search: hit counts per stage, hit keys, the current hit and its path.
  function searchState(sys) {
    const hits = searchHits(sys).filter(hit => hit.part === sys.part), active = finder.queryWords(ui.mapQuery).length > 0;
    const byStage = new Map(), keys = new Set(), path = new Set(), byPart = new Map();
    for (const hit of hits) { byStage.set(hit.stage, (byStage.get(hit.stage) || 0) + 1); keys.add(hit.stage + '|' + hit.position); }
    for (const hit of searchHits(sys)) byPart.set(hit.part, (byPart.get(hit.part) || 0) + 1);
    const all = searchHits(sys), current = ui.mapHit !== undefined ? all[hitIndex(all, ui.mapHit)] : undefined;
    const calls = data.calls?.part === sys.part ? data.calls.calls : expandOf(sys)?.partCalls;
    // The path starts at the current hit, else at the selected step (on the canvas).
    const selected = ui.mapStage && ui.mapStep !== undefined && scene?.boxes.size ? (stepsOf(sys, ui.mapStage) || []).find(row => row.position === ui.mapStep) : undefined;
    const pathFrom = current?.part === sys.part ? current.file + '#' + current.symbol : selected ? selected.file + '#' + selected.symbol : undefined;
    if (pathFrom && calls) {
      const callers = new Map();
      for (const [from, to] of Object.entries(calls)) for (const target of to) (callers.get(target) || callers.set(target, []).get(target)).push(from);
      const walk = (start, next, hops) => { let level = [start]; for (let hop = 0; hop < hops && level.length; hop++) { const out = []; for (const ref of level) for (const other of (next(ref) || [])) if (!path.has(other) && other !== start) { path.add(other); out.push(other); } level = out; } };
      walk(pathFrom, ref => callers.get(ref), 6); walk(pathFrom, ref => calls[ref], current ? 1 : 3);
    }
    // A clicked data box lights the steps that read or write it.
    // A clicked file: its whole journey (what reads it, what that hands on, the files written, and on).
    const pick = !pathFrom && ui.mapData !== undefined ? (assetsOf(sys) || []).find(item => item.id === ui.mapData) : undefined;
    const journey = pick ? journeyOf(sys, pick, calls) : undefined;
    if (journey) for (const ref of journey.refs.keys()) path.add(ref);
    return { active: active || !!pick || (!!selected && !!ui.mapExpanded && !!calls), journey, fileKeys: new Set(fileHits(sys).map(item => item.id)), byStage, byPart, keys, path, from: pathFrom, calls, current: current?.part === sys.part ? current.stage + '|' + current.position : undefined, count: hits.length };
  }
  // A file's journey through the workflow. An input goes forward: the steps that read it, what
  // they call and what calls them, the files those write, then what reads those, and on (four
  // rounds at most). An output goes backward the same way. refs: ref → why it is lit.
  function journeyOf(sys, asset, calls = {}) {
    const assets = assetsOf(sys) || [], callers = new Map(), refs = new Map(), files = new Set([asset.id]);
    for (const [from, to] of Object.entries(calls || {})) for (const target of to) (callers.get(target) || callers.set(target, []).get(target)).push(from);
    const label = item => item.label || item.pattern || item.id, symbol = ref => ref.split('#').pop();
    // Reasons in order: reading or writing a file first, calls after.
    const add = (ref, why) => { if (!refs.has(ref)) refs.set(ref, []); const list = refs.get(ref); if (!list.includes(why)) { list.push(why); list.sort((a, b) => /^(reads|writes) /.test(b) - /^(reads|writes) /.test(a)); } };
    const forward = asset.reads.length > 0 || !asset.writes.length;
    let frontier = [asset];
    for (let round = 0; round < 4 && frontier.length; round++) {
      const touched = [];
      for (const item of frontier) for (const ref of forward ? item.reads : item.writes) { if (!refs.has(ref)) touched.push(ref); add(ref, (forward ? 'reads ' : 'writes ') + label(item)); }
      // What the steps that touch a file call, and what calls them, carry it on.
      for (const ref of touched) { for (const next of calls?.[ref] || []) add(next, 'called by ' + symbol(ref)); for (const prev of callers.get(ref) || []) add(prev, 'calls ' + symbol(ref)); }
      frontier = [];
      for (const item of assets) if (!files.has(item.id) && (forward ? item.writes : item.reads).some(ref => refs.has(ref))) { files.add(item.id); frontier.push(item); for (const ref of forward ? item.writes : item.reads) if (refs.has(ref)) add(ref, (forward ? 'writes ' : 'reads ') + label(item)); }
    }
    return { asset, forward, refs, files };
  }
  // The journey beside the canvas: stage by stage, the steps it passes through and why.
  function journeyPanel(sys, journey) {
    const label = item => item.label || item.pattern || item.id, byId = new Map((assetsOf(sys) || []).map(item => [item.id, item]));
    const why = row => journey.refs.get(row.file + '#' + row.symbol) || [], direct = row => why(row).some(text => /^(reads|writes) /.test(text));
    const stages = sys.stages.map((stage, index) => ({ stage, index, rows: (stepsOf(sys, stage.id) || []).filter(row => journey.refs.has(row.file + '#' + row.symbol)) })).filter(entry => entry.rows.length);
    const others = [...journey.files].filter(id => id !== journey.asset.id).map(id => byId.get(id)).filter(Boolean);
    const touching = stages.reduce((sum, entry) => sum + entry.rows.filter(direct).length, 0), open = ui.mapJourneyOpen || {};
    const stepItem = (stage, row) => h('li', { class: direct(row) ? 'direct' : 'related' }, h('button', { class: 'st-journey-step', data: { act: 'mapJourneyStep', stage: stage.id, position: row.position } }, row.what || row.symbol),
      h('span', { class: 'st-journey-why' }, why(row).slice(0, 2).join(' · ')));
    return h('aside', { class: 'st-map-panel st-journey', 'aria-label': 'Journey of ' + label(journey.asset) },
      h('p', { class: 'st-eyebrow' }, journey.forward ? 'Where this file goes' : 'Where this file comes from'),
      h('h2', {}, label(journey.asset)), muted(journey.asset.where || journey.asset.pattern || ''),
      h('p', { class: 'st-journey-sum' }, plural(touching, 'step') + (journey.forward ? ' read or pass it on' : ' write or feed it') + ' across ' + plural(stages.length, 'stage') + (others.length ? ', ' + (journey.forward ? 'leading to ' : 'coming from ') + plural(others.length, 'other file') : '') + '.'),
      h('div', { class: 'st-row' }, link('mapData', { id: journey.asset.id }, 'Clear (Esc)')),
      stages.length ? h('ol', { class: 'st-journey-stages' }, stages.map(({ stage, index, rows }) => {
        const main = rows.filter(direct), related = rows.filter(row => !direct(row));
        return h('li', { style: '--stripe:' + color(index) },
          h('button', { class: 'st-journey-stage', data: { act: 'mapStage', id: stage.id } }, h('span', { class: 'st-map-num' }, String(index + 1)), ' ', h('b', {}, stage.name)),
          h('ul', {}, main.map(row => stepItem(stage, row)), open[stage.id] ? related.map(row => stepItem(stage, row)) : undefined),
          related.length ? act('mapJourneyMore', { id: stage.id }, open[stage.id] ? 'hide the steps it calls through' : '+ ' + plural(related.length, 'related step') + ' (calls) · show', { class: 'st-pdiff-fold' }) : undefined);
      })) : h('p', { class: 'st-muted' }, 'No step reads or writes this file in this workflow.'),
      others.length ? h('div', { class: 'st-map-io-box' }, h('b', {}, journey.forward ? 'Files it leads to' : 'Files it comes from'), ' ', others.map((item, index) => [index ? ' · ' : '', link('mapData', { id: item.id }, label(item))])) : undefined);
  }
  function searchBar(sys) {
    const hits = searchHits(sys), active = finder.queryWords(ui.mapQuery).length > 0, stagesHit = new Set(hits.map(hit => hit.part + '|' + hit.stage)).size, partsHit = new Set(hits.map(hit => hit.part)).size;
    const current = ui.mapHit !== undefined ? hitIndex(hits, ui.mapHit) : undefined;
    const pending = active && searchAll(sys) && !(data.search && data.search.q === ui.mapQuery);
    const count = !active ? undefined : pending ? 'Searching every part…' : hits.length ? matchText(hits.length) + ' in ' + (partsHit > 1 ? plural(partsHit, 'workflow') : plural(stagesHit, 'stage')) + (current !== undefined ? ' · ' + (current + 1) + ' of ' + hits.length : '') : 'No match';
    let group;
    const files = fileHits(sys);
    const options = ui.mapDrop && hits.length ? hits.map((hit, index) => {
      const head = hit.part + '|' + hit.stage, out = [];
      if (head !== group) { group = head; out.push(h('li', { class: 'grp', role: 'presentation' }, (searchAll(sys) ? hit.partName + ' · ' : '') + hit.stageName)); }
      out.push(h('li', { role: 'presentation' }, h('button', { id: 'st-map-hit-' + index, role: 'option', class: index === (ui.mapDropActive || 0) ? 'active' : '', 'aria-selected': String(index === (ui.mapDropActive || 0)), tabindex: -1, data: { act: 'mapHitPick', index } }, hit.what || hit.symbol, h('code', {}, hit.symbol))));
      return out;
    }) : undefined;
    return h('div', { class: 'st-map-search', role: 'search' },
      h('input', { id: 'st-map-search', type: 'search', value: ui.mapQuery || '', placeholder: sys.parts.length > 1 ? 'Search every workflow: a step, a file, any word (e.g. refunds)' : 'Search this workflow: a step, a file, any word (e.g. refunds)', 'aria-label': 'Find steps (/)', autocomplete: 'off', spellcheck: 'false', role: 'combobox', 'aria-expanded': String(!!options), 'aria-controls': 'st-map-results', 'aria-activedescendant': options ? 'st-map-hit-' + (ui.mapDropActive || 0) : undefined }),
      count ? h('span', { class: 'st-muted', role: 'status' }, count) : undefined,
      hits.length > 1 ? [act('mapHitGo', { by: -1 }, '↑', { title: 'Previous match (Shift+Enter)' }), act('mapHitGo', { by: 1 }, '↓', { title: 'Next match (Enter, F3)' })] : undefined,
      options || (ui.mapDrop && files.length) ? h('ul', { id: 'st-map-results', class: 'st-map-results', role: 'listbox', 'aria-label': 'Matches by stage' }, options,
        ui.mapDrop && files.length ? [h('li', { class: 'grp', role: 'presentation' }, 'Files in this workflow · show where they go'),
          files.map(item => h('li', { role: 'presentation' }, h('button', { role: 'option', tabindex: -1, data: { act: 'mapData', id: item.id } }, item.label || item.pattern, h('code', {}, item.where || item.pattern))))] : undefined) : undefined);
  }
  let searchTimer;
  function input(event) {
    if (event.target.id !== 'st-map-search') return false;
    const value = event.target.value;
    ui.mapQuery = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const sys = system(); if (!sys) return;
      // The view before the search, for Esc twice.
      if (value.trim() && !ui.mapSearchBefore && scene) ui.mapSearchBefore = { view: scene.canvas.view, open: [...(ui.mapOpenFrames[sys.part] || [])] };
      ui.mapHit = undefined; ui.mapDrop = !!value.trim(); ui.mapDropActive = 0;
      if (searchAll(sys) && value.trim()) mapClient.ask('search', { q: value, scope: 'all' });
      render();
      const hits = searchHits(sys);
      if (value.trim()) announce(hits.length ? matchText(hits.length) + ' in ' + plural(new Set(hits.map(hit => hit.stage)).size, 'stage') : 'No match');
    }, 80);
    return true;
  }
  // Make a hit current: open its frame, zoom to k ≥ 1.45 and centre its box (beside the panel).
  function goToHit(index) {
    const sys = system(); if (!sys) return;
    const hits = searchHits(sys); if (!hits.length) return;
    ui.mapHit = hitIndex(hits, index); ui.mapDropActive = ui.mapHit;
    const hit = hits[ui.mapHit];
    if (hit.part !== sys.part) { ui.mapPendingHit = hit; ui.mapStage = undefined; mapClient.ask('open', { part: hit.part }); render(); return; }
    focusHit(sys, hit);
  }
  function focusHit(sys, hit) {
    zoomToStep(sys, hit.stage, hit.position);
    announce('Match ' + (ui.mapHit + 1) + ': ' + (hit.what || hit.symbol) + ', in ' + hit.stageName);
  }
  // Open a step's frame, zoom to k ≥ 1.45 and centre its box (beside a side panel).
  function zoomToStep(sys, stage, position) {
    if (!scene) { render(); return; }
    askCalls(sys);
    const k = Math.max(scene.canvas.view.k, 1.45), hit = { stage, position };
    if (!handOpen(sys.part, hit.stage)) ui.mapOpenFrames[sys.part] = [...(ui.mapOpenFrames[sys.part] || []), hit.stage];
    scene.hold = Date.now() + 600;
    if (!ui.mapExpanded) scene.level = 'L2';
    render();
    const box = [...scene.boxes.values()].find(item => item.stage === hit.stage && (item.row.position === hit.position || item.members.some(member => member.position === hit.position)));
    if (box) scene.canvas.centre(box.rect, { right: panelRoom(), k, animate: true });
  }
  const askCalls = sys => { if (!(data.calls?.part === sys.part && data.calls.rev === sys.rev)) mapClient.ask('calls', { part: sys.part }, sys.rev); };
  function openHit(index) {
    const sys = system(), hits = sys ? searchHits(sys) : []; if (!hits.length) return;
    const hit = hits[hitIndex(hits, index)];
    if (hit.part !== sys.part) { goToHit(index); return; }
    openStage(hit.stage); ui.mapStep = hit.position; render();
  }
  function clearSearch() {
    const before = ui.mapSearchBefore, sys = system();
    ui.mapQuery = ''; ui.mapHit = undefined; ui.mapDrop = false; ui.mapSearchBefore = undefined;
    if (before && sys) ui.mapOpenFrames[sys.part] = before.open;
    render();
    if (before && scene) { scene.hold = Date.now() + 400; scene.level = nextLevel(before.view.k, 'L0'); scene.sig = ''; render(); scene.canvas.setView(before.view, { animate: true }); }
    // render() keeps a focused field's text; the search box is empty now.
    const field = root.querySelector('#st-map-search'); if (field) field.value = '';
    announce('Search cleared');
  }
  function searchKey(event) {
    const target = event.target, inBox = target.id === 'st-map-search', typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    if (!typing && (event.key === '/' || ((event.ctrlKey || event.metaKey) && (event.key === 'f' || event.key === 'F'))) && system()) { event.preventDefault(); root.querySelector('#st-map-search')?.focus(); return true; }
    const active = finder.queryWords(ui.mapQuery).length > 0;
    if (event.key === 'F3' && active) { event.preventDefault(); goToHit((ui.mapHit ?? -1) + (event.shiftKey ? -1 : 1)); return true; }
    if (!inBox) return false;
    const sys = system(), hits = sys ? searchHits(sys) : [];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { if (!hits.length) return true; event.preventDefault(); ui.mapDrop = true; ui.mapDropActive = hitIndex(hits, (ui.mapDropActive || 0) + (event.key === 'ArrowDown' ? 1 : -1)); render(); root.querySelector('#st-map-hit-' + ui.mapDropActive)?.scrollIntoView?.({ block: 'nearest' }); return true; }
    if (event.key === 'Enter' && event.altKey) { event.preventDefault(); openHit(ui.mapDrop ? ui.mapDropActive || 0 : ui.mapHit ?? 0); return true; }
    if (event.key === 'Enter') {
      event.preventDefault(); if (!hits.length) return true;
      if (event.shiftKey) { ui.mapDrop = false; goToHit((ui.mapHit ?? 0) - 1); return true; }
      if (ui.mapDrop) { ui.mapDrop = false; goToHit(ui.mapDropActive || 0); return true; }
      goToHit((ui.mapHit ?? -1) + 1); return true;
    }
    if (event.key === 'Escape') { event.preventDefault(); if (ui.mapDrop) { ui.mapDrop = false; render(); } else if (ui.mapQuery) clearSearch(); return true; }
    return false;
  }

  // Clicks the layered map handles itself; anything else goes to the controller.
  // Open or fold one stage's steps on the canvas, by hand (kept while zooming).
  function toggleFrame(id) {
    const sys = system(); if (!sys) return;
    const open = new Set(ui.mapOpenFrames[sys.part] || []);
    if (open.has(id)) open.delete(id); else open.add(id);
    ui.mapOpenFrames[sys.part] = [...open];
    if (!stepsOf(sys, id)) askSteps(sys);
    render();
  }
  const askSteps = sys => mapClient.ask('steps', { part: sys.part }, sys.rev);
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
    revealStep();
  }
  function click(name, d, target, event) {
    if (inside.click(name, d, render)) return true;
    switch (name) {
      case 'mapInside': openInside(d.stage, Number(d.position), d.key); return true;
      case 'inBack': closeInside(); return true;
      case 'mapStage': { if (scene?.canvas.justDropped()) return true; const onCanvas = !!target.closest?.('.st-canvas2'); openStage(d.id); if (d.id && onCanvas) zoomToStage(d.id); return true; }
      case 'mapZoom': (d.scope === 'parts' ? partsScene : scene)?.canvas.zoomAt(Number(d.by), undefined, undefined, { animate: true }); return true;
      case 'mapStrip': ui.mapStripHidden = !ui.mapStripHidden; render(); return true;
      case 'mapResetParts': ui.mapLayouts[PARTS_KEY] = {}; send('layout', { key: PARTS_KEY, reset: true }); render(); setTimeout(() => fitParts(true), 30); return true;
      case 'mapOpenPart': if (partsScene?.canvas.justDropped()) return true; openPart(d.id); return true;
      case 'mapChev': toggleFrame(d.id); saveMapView(); return true;
      case 'mapData': { if (scene?.canvas.justDropped()) return true; const sys = system(); ui.mapDrop = false; ui.mapData = ui.mapData === d.id ? undefined : d.id; ui.mapStage = undefined; ui.mapStepOpen = undefined; if (sys && ui.mapData !== undefined) askCalls(sys); render(); if (ui.mapData !== undefined) announce('Showing where ' + ((assetsOf(sys) || []).find(item => item.id === ui.mapData)?.label || 'this file') + ' goes'); return true; }
      case 'mapJourneyMore': ui.mapJourneyOpen = { ...(ui.mapJourneyOpen || {}), [d.id]: !(ui.mapJourneyOpen || {})[d.id] }; render(); return true;
      case 'mapJourneyStep': { const sys = system(); if (sys) zoomToStep(sys, d.stage, Number(d.position)); return true; }
      case 'mapOneRow': { const sys = system(); if (!sys || !scene) return true; anchored(sys, () => { ui.mapOneRow = !ui.mapOneRow; }); render(); saveMapView(); setTimeout(() => fitScene(true), 30); return true; }
      case 'mapHitPick': ui.mapDrop = false; if (event?.altKey) openHit(Number(d.index)); else goToHit(Number(d.index)); return true;
      case 'mapHitGo': ui.mapDrop = false; goToHit((ui.mapHit ?? (Number(d.by) > 0 ? -1 : 0)) + Number(d.by)); return true;
      case 'mapBox': { if (scene?.canvas.justDropped()) return true; const sys = system();
        { const cls = sys && classRow(sys, d.stage, Number(d.position)); if (cls) { ui.mapStep = cls.position; openInside(d.stage, cls.position, insideKey(cls)); return true; } } if (sys && !(data.calls?.part === sys.part && data.calls.rev === sys.rev) && !expandOf(sys)) mapClient.ask('calls', { part: sys.part }, sys.rev); ui.mapData = undefined; if (ui.mapStage !== d.stage) openStage(d.stage); ui.mapStep = Number(d.position); send('jump', { file: d.file, line: Number(d.line), endLine: Number(d.end) || undefined, preserveFocus: true }); render(); root.querySelector('.st-map-row.on')?.scrollIntoView?.({ block: 'nearest' }); return true; }
      case 'mapFit': if (d.scope === 'parts') fitParts(true); else if (ui.mapExpanded) fitExpanded(true); else fitScene(true); return true;
      case 'mapResetLayout': { const sys = system(); if (!sys) return true; const key = layoutKey(sys.part, layoutMode()); ui.mapLayouts[key] = {}; send('layout', { key, reset: true }); scene.sig = ''; render(); setTimeout(() => fitScene(true), 30); return true; }
      case 'mapLayoutNotice': ui.mapOldLayoutsSeen = true; send('mapLayoutNotice'); render(); return true;
      case 'mapBack': if (event && target.classList.contains('st-map-grid') && event.target !== target && !event.target.closest?.('.st-map-arrows')) return true; if (ui.mapTrace) { endTrace(); return true; } openStage(undefined); return true;
      case 'mapExpand': toggleExpand(); return true;
      case 'mapFull': toggleFull(); return true;
      case 'mapToggle': ui.mapOpen = { ...(ui.mapOpen || {}), [d.ref]: !(ui.mapOpen || {})[d.ref] }; render(); return true;
      case 'mapStep': {
        if (event?.altKey) { startTrace(data.stage?.steps?.find(item => item.position === Number(d.position))); return true; }
        const sys = system(), cls = sys && ui.mapStage && classRow(sys, ui.mapStage, Number(d.position));
        if (cls) { ui.mapStep = cls.position; openInside(ui.mapStage, cls.position, insideKey(cls)); return true; }
        peek(target); return true;
      }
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
  // Expand all is a mode of the same canvas: every frame open plus the extras. Going in keeps
  // one frame where it was on screen; "Back to stages" returns to the view from before.
  function toggleExpand() {
    const sys = system(); if (!sys) return;
    if (!ui.mapExpanded) {
      ui.mapExpandBefore = scene ? { view: scene.canvas.view, level: scene.level } : undefined;
      mapClient.ask('expand', { part: sys.part, on: true }, state().rev);
      if (!stepsOf(sys, sys.stages[0]?.id)) askSteps(sys);
      // Every stage open, fitted to the width and read from the top.
      ui.mapExpanded = true;
      if (scene) { scene.hold = Date.now() + 500; scene.sig = ''; render(); requestAnimationFrame(() => fitExpanded(true)); }
      else render();
      announce('Showing every step');
    } else {
      const before = ui.mapExpandBefore; ui.mapExpandBefore = undefined;
      ui.mapExpanded = false; ui.mapData = undefined;
      if (scene) { scene.hold = Date.now() + 400; scene.level = before?.level || nextLevel(scene.canvas.view.k, 'L0'); scene.sig = ''; }
      render();
      if (scene && before) scene.canvas.setView(before.view, { animate: true });
      sizeClass();
      announce('Showing stage overview');
    }
    saveMapView();
  }
  // Expand all, one row, the zoom and the hand-opened frames: per part, in the webview's
  // state and in .yamori (meta map_view:<part>), so a reload or a restart restores them.
  const MAP_VIEW_VERSION = 1;
  function mapViewNow(part) {
    const view = scene?.part === part ? scene.canvas.view : ui.mapViews[part];
    return { v: MAP_VIEW_VERSION, expanded: !!ui.mapExpanded, oneRow: !!ui.mapOneRow, ...(view ? { k: +view.k.toFixed(4), x: Math.round(view.x), y: Math.round(view.y) } : {}), open: ui.mapOpenFrames[part] || [] };
  }
  let saveTimer;
  function saveMapView() {
    clearTimeout(saveTimer);
    const part = partNow(); if (!part || !ui.mapViewRestored?.[part]) return;
    const value = mapViewNow(part), last = ui.mapViewSaved?.[part];
    if (JSON.stringify(value) === JSON.stringify(last)) return;
    ui.mapViewSaved = { ...(ui.mapViewSaved || {}), [part]: value };
    try { webState.set({ ...(webState.get() || {}), mapView: ui.mapViewSaved }); } catch { /* State is a convenience. */ }
    send('mapView', { part, value });
  }
  const saveMapViewSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveMapView, 600); };
  // The first System reply for a part restores its saved view (the webview's state first).
  function restoreMapView(sys) {
    ui.mapViewRestored ||= {};
    if (ui.mapViewRestored[sys.part]) return;
    ui.mapViewRestored[sys.part] = true;
    let saved;
    try { saved = webState.get()?.mapView?.[sys.part]; } catch { /* none */ }
    saved = saved?.v === MAP_VIEW_VERSION ? saved : sys.mapView?.v === MAP_VIEW_VERSION ? sys.mapView : undefined;
    if (!saved) return;
    ui.mapViewSaved = { ...(ui.mapViewSaved || {}), [sys.part]: saved };
    ui.mapExpanded = !!saved.expanded; ui.mapOneRow = !!saved.oneRow;
    if (Array.isArray(saved.open)) ui.mapOpenFrames[sys.part] = saved.open.filter(id => sys.stages.some(item => item.id === id));
    if (Number.isFinite(saved.k)) ui.mapViews[sys.part] = { k: saved.k, x: saved.x || 0, y: saved.y || 0 };
    if (ui.mapExpanded) { mapClient.ask('expand', { part: sys.part, on: true }, sys.rev); askSteps(sys); }
  }
  // Keyboard drag: M on a focused card or box, arrows move 8 px (16 with Shift), Enter drops, Esc cancels.
  function moveKey(event) {
    const moving = ui.mapMoving;
    if (moving) {
      const step = event.shiftKey ? 16 : 8, by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
      if (by) { event.preventDefault(); moving.dx += by[0]; moving.dy += by[1]; dragNode(moving.id, moving.dx, moving.dy); return true; }
      if (event.key === 'Enter') { event.preventDefault(); ui.mapMoving = undefined; dropNode(moving.id); announce('Moved'); return true; }
      if (event.key === 'Escape') { event.preventDefault(); ui.mapMoving = undefined; dragNode(moving.id, 0, 0); const node = moving.id.startsWith('stage:') ? scene?.frames.get(moving.id.slice(6)) : scene?.boxes.get(moving.id); if (node) node.start = undefined; announce('Move cancelled'); return true; }
      return false;
    }
    if ((event.key === 'm' || event.key === 'M') && !event.metaKey && !event.ctrlKey && !event.altKey && scene) {
      const handle = event.target.closest?.('[data-drag]'); if (!handle || !scene.canvas.el.contains(handle)) return false;
      event.preventDefault(); ui.mapMoving = { id: handle.dataset.drag, dx: 0, dy: 0 };
      announce('Moving. Arrow keys move, Enter drops, Escape cancels.');
      return true;
    }
    return false;
  }
  function key(event) {
    const target = event.target, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    if (searchKey(event)) return true;
    if (ui.mapInside && inside.key(event, render, closeInside)) return true;
    if (!typing && moveKey(event)) return true;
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
    if (!typing && event.key === 'Escape' && ui.mapData !== undefined && !ui.mapStage) { event.preventDefault(); ui.mapData = undefined; render(); announce('Journey cleared'); return true; }
    if (!typing && event.key === 'Escape' && ui.mapFull && !ui.mapStage && !ui.mapTrace && ui.mapStepOpen === undefined) { event.preventDefault(); toggleFull(); return true; }
    if (target.classList?.contains('st-map-card') && event.key === ' ') { event.preventDefault(); toggleFrame(target.dataset.id); return true; }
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
      if (data.steps) mapClient.ask('steps', { part: partNow() }, message.rev);
      if (data.calls) mapClient.ask('calls', { part: partNow() }, message.rev);
      if (data.assets) mapClient.ask('assets', { part: partNow() }, message.rev);
      if (data.layers) mapClient.ask('layers', { part: partNow() }, message.rev);
      if (data.parts) mapClient.ask('parts', {}, message.rev);
      if (ui.mapStepOpen !== undefined) mapClient.ask('step', { part: partNow(), stage: ui.mapStage, position: ui.mapStepOpen }, message.rev);
      if (ui.mapExpanded) mapClient.ask('expand', { part: partNow(), on: true }, message.rev);
      return;
    }
    if (message?.type === 'map/layoutReset') { for (const key of Object.keys(ui.mapLayouts)) if (key.startsWith('map:' + (message.part ? message.part + ':' : ''))) delete ui.mapLayouts[key]; if (scene) scene.sig = ''; render(); setTimeout(() => fitScene(true), 30); return; }
    // The editor moved: only re-style what is marked "here" (no re-render).
    if (message?.type === 'map/here') { if (mapClient.receive(message)) patchHere(); return; }
    if (mapClient.receive(message)) {
      const sys = system();
      if (sys && (message.type === 'map/system' || message.type === 'map/open')) restoreMapView(sys);
      // Every step of the part, for zooming in: fetched while idle, cached by rev.
      if (sys && message.type === 'map/system' && !(data.assets?.part === sys.part && data.assets.rev === sys.rev)) mapClient.ask('assets', { part: sys.part }, sys.rev);
      if (sys && message.type !== 'map/steps' && !(data.steps?.part === sys.part && data.steps.rev === sys.rev)) { const idle = globalThis.requestIdleCallback || (callback => setTimeout(callback, 200)); idle(() => { const now = system(); if (now && !(data.steps?.part === now.part && data.steps.rev === now.rev)) askSteps(now); }); }
      // A hit in another part: once that part's steps are here, go to it.
      const pendingHit = ui.mapPendingHit;
      if (pendingHit && sys?.part === pendingHit.part && data.steps?.part === sys.part) { ui.mapPendingHit = undefined; render(); focusHit(sys, pendingHit); return; }
      if (pendingHit && sys?.part === pendingHit.part && message.type === 'map/system') askSteps(sys);
      if (sys?.layouts && !ui.mapLayoutsLoaded?.[sys.part]) { ui.mapLayoutsLoaded = { ...(ui.mapLayoutsLoaded || {}), [sys.part]: true }; for (const [key, value] of Object.entries(sys.layouts)) if (!(key in ui.mapLayouts)) ui.mapLayouts[key] = value; }
      render();
    }
  }
  function patchHere() {
    for (const button of root.querySelectorAll('.st-map-card')) button.classList.toggle('here', isHere(button.dataset.id));
    // Step boxes on the canvas (zoomed in, Expand all) that hold the editor's line.
    if (scene) for (const box of scene.boxes.values()) box.fo.children[0]?.classList?.toggle('here', [box.row, ...box.members].some(row => data.here?.file === row.file && data.here.line >= (row.line_start || 0) && data.here.line <= (row.line_end || 0)));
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
    const box = event.target.closest?.('.st-mapbox'); if (box) { openStep(box.dataset.stage, Number(box.dataset.position)); return; }
    const card = event.target.closest?.('.st-map-card');
    if (card) setTimeout(() => { const first = data.stage?.stage === card.dataset.id ? data.stage.steps[0] : undefined; if (first) send('jump', { file: first.file, line: first.line_start || 1, endLine: first.line_end || undefined }); }, 150);
  });
  return { body, click, key, change, receive, input };
}

module.exports = { gridLayout, pathOf, createLayeredView };
