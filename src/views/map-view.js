'use strict';
// The layered map (yamori.map.layered): the System layer (stage cards of one part),
// and later the Stage, Step, Trace and What changed layers. It lives in the stage
// webview: stagesClient() puts these functions into the page script, and
// mountStages() hands createLayeredView its DOM helpers. Every layer renders from
// map/* replies (no AI, no file reads); see src/stages/map-api.js.

// Where each stage card sits: reading order, left to right, wrapping into rows.
// Columns: clamp(floor(width / 280), 2, 5), at most 3 for up to 9 stages.
function gridLayout(count, width, { compact = false } = {}) {
  const cardW = compact ? 180 : 248, cardH = compact ? 118 : 150, gapX = compact ? 40 : 48, gapY = compact ? 44 : 56, pad = 8;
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
const pathOf = points => points.map((point, index) => (index ? 'L' : 'M') + point[0].toFixed(1) + ' ' + point[1].toFixed(1)).join(' ');

function createLayeredView(env) {
  const { h, s, act, link, go, muted, spacer, plural, fileName, KIND, send, mapClient, ui, render, empty, partFlowView, root } = env;
  const state = () => env.getState();
  const data = mapClient.data;
  const system = () => data.open?.req >= (data.system?.req ?? -1) ? data.open : data.system || data.open;
  const partNow = () => system()?.part;
  const color = index => 'var(--st-c' + (index % 7) + ')';
  let lastWidth = 0;
  // A narrower or wider panel re-flows the grid.
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const width = root.clientWidth; if (state().layered && Math.abs(width - lastWidth) > 40) { lastWidth = width; render(); } }).observe(root);

  // The one badge a card shows: changes waiting > stale > you are here > pinned.
  function badgeOf(card) {
    if (card.pending) return { kind: 'pending', text: 'changed · pending' };
    if (card.stale) return { kind: 'stale', text: 'stale' };
    if (data.here?.part === partNow() && data.here?.stage === card.id) return { kind: 'here', text: '● you are here' + (data.here.others ? ' +' + data.here.others : '') };
    if (card.pinned) return { kind: 'pinned', text: 'pinned' };
    return undefined;
  }
  function header(sys) {
    const st = state(), parts = sys?.parts || [], stale = (sys?.stages || []).filter(card => card.stale).length;
    const switcher = parts.length > 1 ? h('label', { class: 'st-map-switch' }, muted('Workflow: '),
      h('select', { id: 'st-map-part', 'aria-label': 'Workflow' }, parts.map(item => { const option = h('option', { value: item.id }, item.name + (item.pending ? ' · ' + item.pending + ' waiting' : '')); if (item.id === sys.part) option.selected = true; return option; }))) : undefined;
    return [h('div', { class: 'st-bar' }, h('h1', { class: 'st-title' }, 'How ' + (st.repo || 'this project') + ' works'), spacer(), switcher,
        st.terminalChat ? act('agentSession', {}, st.agentSession ? 'Chat ↗' : 'Chat', { title: 'Your agent session in the VS Code terminal' }) : undefined),
      sys ? h('div', { class: 'st-map-tools', role: 'toolbar', 'aria-label': 'Map tools' },
        h('span', { class: 'st-muted', role: 'status' }, st.busy || (stale ? plural(stale, 'stage') + ' stale' : plural(sys.stages.length, 'stage'))),
        spacer(),
        stale ? go('refresh', {}, 'Update stale', { disabled: !!st.busy, title: 'Update only the stages whose code changed' }) : act('refresh', {}, 'Update', { disabled: !!st.busy, title: 'Update only what changed in the code' }),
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
  function card(item, index, place, layout, sys, extra = {}) {
    const badge = badgeOf(item), total = sys.stages.length;
    const label = 'Stage ' + (index + 1) + ' of ' + total + ', ' + item.name + ', ' + plural(item.steps, 'step') + (badge ? ', ' + badge.text.replace('● ', '') : '');
    const io = (item.input || '?') + ' → ' + (item.output || '?');
    return h('div', { class: 'st-map-cell' + (extra.dim ? ' dim' + (extra.dim === 'far' ? ' far' : '') : ''), role: 'listitem', style: 'left:' + place.x + 'px;top:' + place.y + 'px;width:' + layout.cardW + 'px;height:' + layout.cardH + 'px;' },
      h('button', { class: 'st-map-card' + (item.stale ? ' stale' : '') + (badge?.kind === 'here' ? ' here' : '') + (extra.selected ? ' on' : '') + (extra.compact ? ' compact' : ''), data: { act: 'mapStage', id: item.id, index },
        'aria-label': label, title: item.gist + '\n' + io, style: '--stripe:' + color(index) },
        h('span', { class: 'st-map-num' }, String(index + 1)),
        h('b', { class: 'st-map-name' }, item.name),
        badge ? h('span', { class: 'st-badge st-map-badge ' + badge.kind }, badge.text) : undefined,
        h('span', { class: 'st-map-gist' }, item.gist),
        extra.compact ? undefined : h('span', { class: 'st-map-io' }, io),
        h('span', { class: 'st-map-meta' }, plural(item.steps, 'step') + (item.files[0] && !extra.compact ? ' · ' + fileName(item.files[0]) + (item.fileCount > 1 ? ' +' + (item.fileCount - 1) : '') : ''))),
      item.stale && !extra.compact ? link('refreshStage', { part: sys.part, stage: item.id }, 'Update', { class: 'st-map-update', title: 'Update this stage from its code' }) : undefined);
  }
  // The System layer: cards in reading order with flow arrows under them.
  function grid(sys, { compact = false, selected, dimOf = () => undefined } = {}) {
    const width = lastWidth = root.clientWidth || 900, layout = gridLayout(sys.stages.length, compact ? Math.min(width, 900) : width - 16, { compact });
    const arrows = flowArrows(layout);
    const svg = s('svg', { class: 'st-map-arrows', width: layout.width, height: layout.height, 'aria-hidden': 'true' },
      s('defs', {}, s('marker', { id: 'st-map-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: 'st-arrowhead' }))),
      arrows.map(arrow => s('path', { d: pathOf(arrow.points), class: 'st-map-flow', 'marker-end': 'url(#st-map-arrow)' })));
    return h('div', { class: 'st-map-grid' + (compact ? ' compact' : ''), role: 'list', 'aria-label': 'Stages of ' + (sys.parts.find(item => item.id === sys.part)?.name || 'this part'), style: 'width:' + layout.width + 'px;height:' + layout.height + 'px' },
      svg, sys.stages.map((item, index) => card(item, index, layout.positions[index], layout, sys, { compact, selected: item.id === selected, dim: dimOf(item, index) })));
  }
  function skeleton() {
    const layout = gridLayout(6, root.clientWidth || 900);
    return h('div', { class: 'st-map-grid', style: 'width:' + layout.width + 'px;height:' + layout.height + 'px', 'aria-busy': 'true', 'aria-label': 'Loading the map' },
      layout.positions.map(place => h('div', { class: 'st-map-cell st-map-skeleton', style: 'left:' + place.x + 'px;top:' + place.y + 'px;width:' + layout.cardW + 'px;height:' + layout.cardH + 'px;' })));
  }
  // The list under the cards in M2 (the Stage panel replaces it).
  function stageList(sys) {
    const stage = data.stage && data.stage.part === sys.part && data.stage.stage === ui.mapStage ? data.stage : undefined;
    if (!ui.mapStage) return undefined;
    return stage ? h('section', { class: 'st-card st-map-stage', 'aria-label': 'Stage steps' },
      h('h2', {}, sys.stages.find(item => item.id === ui.mapStage)?.name || ui.mapStage, spacer(), link('mapStage', { id: '' }, 'Close')),
      stage.missing ? muted('This stage is not in the map any more.') : h('ol', { class: 'st-map-steps' }, stage.steps.map(step => h('li', { style: step.depth ? 'margin-left:' + (step.depth * 16) + 'px' : undefined },
        h('span', {}, step.what || step.symbol), ' ', step.kinds.length ? muted('(' + step.kinds.map(kind => KIND[kind] || kind).join(', ') + ')') : undefined, ' ',
        act('jump', { file: step.file, line: step.line_start || 1 }, fileName(step.file) + ':' + (step.line_start || '?'), { class: 'st-chip' }))))) : muted('Loading the steps…');
  }
  function legend(sys) {
    const on = new Set(sys.stages.map(badgeOf).filter(Boolean).map(badge => badge.kind));
    const items = [on.has('pending') && 'changed · pending: changes wait for review', on.has('stale') && 'dashed: code changed, not updated yet', on.has('here') && '● you are here: the file open in the editor', on.has('pinned') && 'pinned: kept as you set it'].filter(Boolean);
    return items.length ? h('p', { class: 'st-map-legend st-muted' }, items.join(' · ')) : undefined;
  }
  function body() {
    const st = state(), sys = system();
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
    return [header(sys), notices(sys), legend(sys), grid(sys, { selected: ui.mapStage }), stageList(sys)];
  }

  // Clicks the layered map handles itself; anything else goes to the controller.
  function click(name, d) {
    switch (name) {
      case 'mapStage': ui.mapStage = d.id || undefined; if (ui.mapStage) mapClient.ask('stage', { part: partNow(), stage: ui.mapStage }, state().rev); render(); return true;
      case 'mapExpand': toggleExpand(); return true;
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
    if (!typing && (event.key === 'e' || event.key === 'E') && !event.metaKey && !event.ctrlKey && !event.altKey && system()) { event.preventDefault(); toggleExpand(); return true; }
    if (target.classList?.contains('st-map-card')) {
      const cards = [...root.querySelectorAll('.st-map-card')], index = cards.indexOf(target);
      const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: cards.length - 1 }[event.key];
      if (next !== undefined && cards[next]) { event.preventDefault(); cards[next].focus(); return true; }
    }
    return false;
  }
  function change(event) {
    if (event.target.id !== 'st-map-part') return false;
    ui.mapStage = undefined; mapClient.ask('open', { part: event.target.value }); render();
    return true;
  }
  // map/* replies and pushes.
  function receive(message) {
    if (message?.type === 'map/invalidate') {
      mapClient.ask('system', { part: partNow() }, message.rev);
      if (ui.mapStage) mapClient.ask('stage', { part: partNow(), stage: ui.mapStage }, message.rev);
      if (ui.mapExpanded) mapClient.ask('expand', { part: partNow(), on: true }, message.rev);
      return;
    }
    if (mapClient.receive(message)) render();
  }
  return { body, click, key, change, receive };
}

module.exports = { gridLayout, flowArrows, pathOf, createLayeredView };
