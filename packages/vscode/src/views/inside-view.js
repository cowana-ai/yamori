'use strict';
// Inside a class, on a canvas: the parts its constructor makes, in the order its main
// method runs them. Python shows what feeds what (shortcuts, merges, conditions, loops);
// JavaScript/TypeScript, Java, Go and Rust show the parts in the order they are used.
// Read from the code by layers.js (no AI). A part that is a class of its own can be
// opened in place ("Look inside"), the flow can be stepped through, boxes can be dragged.
// It runs in the stage webview (stagesClient() puts it in the page script).

function createInsideView(env) {
  const { h, s, act, link, muted, spacer, plural, fileName, flowText, createCanvas, layeredLayout, pathOf, root, ui, announce } = env;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 16);
  const W = 360, GAP = 44, SLOT = W + 40;
  const shortName = key => String(key || '').split('#').pop();
  const lines = (text, per) => Math.max(1, Math.ceil(String(text || '').length / per));
  let scene;

  // The class shown now: the last one opened along the trail, else the one it started from.
  const keyNow = ctx => { const trail = (ui.mapInside.trail || []).filter(key => ctx.layers[key]); return trail.length ? trail[trail.length - 1] : ui.mapInside.root; };

  // What a part is: its mapped step's description, its docstring, plain words for a
  // known layer, or what it is made of.
  function words(ctx) {
    const madeOf = ref => { const sub = ctx.layers[ref]; const types = sub ? sub.layers.filter(item => !item.op && !item.unused).map(item => item.type) : []; return types.length ? 'Made of ' + [...new Set(types)].join(', ') + '.' : ''; };
    const whatOf = layer => layer.op ? layer.plain || '' : (layer.own && ctx.stepOf(layer.own)?.what) || layer.doc || layer.plain || (layer.own ? madeOf(layer.own) : '') || '';
    return { madeOf, whatOf };
  }
  // A part's own parts, shown in its box when they are building blocks (not only learned numbers).
  const openedIn = (ctx, layer) => { const sub = layer.own && ctx.layers[layer.own]; return sub && sub.layers.filter(item => !item.op && !item.unused && item.type !== 'Parameter').length >= 2 ? sub : undefined; };

  function badges(layer, node, runs) {
    const { times } = flowText;
    return [
      layer.repeat ? h('div', { class: 'st-layer-badge repeat' }, '× ' + times(layer) + ' · the same part, one copy after another') : undefined,
      node?.value ? h('div', { class: 'st-layer-badge' }, 'Read as a value, not run') : undefined,
      node?.method ? h('div', { class: 'st-layer-badge' }, 'Calls its ' + node.method + '()') : undefined,
      ...(node?.when || []).map(when => h('div', { class: 'st-layer-badge when' }, '◇ Only ' + when)),
      ...(node?.loop || []).map(loop => h('div', { class: 'st-layer-badge loop' }, '↻ Runs ' + loop)),
      layer.optional ? h('div', { class: 'st-layer-badge' }, 'Only created when a setting asks for it') : undefined,
      layer.unused ? h('div', { class: 'st-layer-badge' }, runs ? 'Not used by ' + runs : 'Not used by its main method') : undefined].filter(Boolean);
  }
  const argsOf = layer => layer.args?.length ? h('code', { class: 'st-layer-args', title: layer.type + '(' + layer.args.map(arg => (arg.name ? arg.name + '=' : '') + arg.code).join(', ') + ')' },
    '(' + layer.args.map(arg => (arg.name ? arg.name + '=' : '') + (arg.value !== undefined ? arg.value : arg.code)).join(', ') + ')') : undefined;

  // One box of the flow: a part, a math step, a merge, or where data goes in and comes out.
  function nodeBox(ctx, anatomy, node, picked) {
    const { OPERATOR } = flowText, { whatOf } = words(ctx), graph = flowText.links(anatomy.flow || { nodes: [] });
    const pick = { act: 'inPick', name: node.kind === 'part' ? node.name : 'node:' + node.id };
    const selectable = { data: pick, role: 'button', tabindex: 0, 'aria-pressed': String(picked) };
    const on = picked ? ' selected' : '';
    if (node.kind === 'in' || node.kind === 'out') return h('div', { class: 'st-node st-layer-end' + on, ...selectable }, h('b', {}, node.kind === 'in' ? 'Goes in' : 'Comes out'), node.kind === 'in' ? h('code', {}, node.name) : node.names?.length ? h('code', {}, node.names.join(', ')) : undefined);
    if (node.kind === 'merge') return h('div', { class: 'st-node st-layer-merge' + on, ...selectable, title: 'Combines ' + graph.into(node.id).map(flowText.nameOf).join(' and ') }, h('b', {}, node.name), h('span', {}, OPERATOR[node.name] || 'combine'));
    if (node.kind === 'op') return h('div', { class: 'st-node st-layer op' + on, ...selectable, title: node.name },
      h('div', {}, h('span', { class: 'st-opname' }, '∑ ' + node.name)), node.plain ? h('div', { class: 'st-layer-what' }, node.plain) : undefined, ...(node.when || []).map(when => h('div', { class: 'st-layer-badge when' }, '◇ Only ' + when)));
    const layer = anatomy.layers.find(item => !item.op && item.name === node.name) || { name: node.name, type: node.name }, what = whatOf(layer), sub = openedIn(ctx, layer);
    return h('div', { class: 'st-node st-layer' + (layer.own ? ' own' : '') + (layer.repeat ? ' repeat' : '') + on, ...selectable, title: layer.name + ' = ' + layer.type + '(…)' },
      h('div', { class: 'st-layer-head' }, h('span', { class: 'st-classname', title: layer.plain || '' }, layer.type), h('code', { class: 'st-layer-name' }, layer.name)),
      argsOf(layer),
      what ? h('div', { class: 'st-layer-what' }, what) : h('div', { class: 'st-layer-what st-muted' }, 'A part made from ' + layer.type + '.'),
      badges(layer, node, anatomy.runs ? anatomy.runs + '()' : ''),
      sub ? h('div', { class: 'st-layer-inner' }, h('div', { class: 'st-layer-inner-head' }, (layer.repeat ? 'Inside each ' : 'Inside ') + layer.type + ':'),
        sub.layers.filter(item => !item.unused).slice(0, 8).map((item, index) => h('div', { class: 'st-layer-row' + (item.op ? ' op' : '') }, index ? h('span', { class: 'st-layer-down' }, '↓') : undefined,
          h('span', { class: item.op ? 'st-opname' : 'st-classname small' }, item.type), item.op ? undefined : [' ', h('code', {}, item.name)]))) : undefined,
      layer.own && ctx.layers[layer.own] ? act('inLook', { ref: layer.own }, 'Look inside ' + layer.type + ' →', { class: 'st-link st-inside-look', title: 'Open ' + layer.type + ' on its own' }) : undefined);
  }
  const estimate = (ctx, anatomy, node) => {
    if (node.kind === 'merge' || node.kind === 'in' || node.kind === 'out') return 36;
    if (node.kind === 'op') return 34 + 15 * lines(node.plain, 46) + (node.when?.length || 0) * 19;
    const layer = anatomy.layers.find(item => !item.op && item.name === node.name) || {}, sub = openedIn(ctx, layer), what = words(ctx).whatOf(layer);
    return 50 + (layer.args?.length ? 16 : 0) + 17 * lines(what, 46) + badges(layer, node, anatomy.runs).length * 19 + (layer.own && ctx.layers[layer.own] ? 22 : 0) + (sub ? 40 + Math.min(8, sub.layers.filter(item => !item.unused).length) * 30 : 0);
  };
  const widthOf = node => node.kind === 'merge' ? 96 : node.kind === 'in' || node.kind === 'out' ? 220 : node.kind === 'op' ? 300 : W;
  // Heights the boxes take at their widths, in one off-screen layout pass; estimates where the page can't tell.
  function measure(items) {
    if (!root.isConnected) return items.map(() => 0);
    const probes = items.map(([content, width]) => { const probe = h('div', { class: 'st-measure' }, content); probe.style.width = width + 'px'; return probe; });
    const holder = h('div', { class: 'st-measures' }, probes);
    root.append(holder);
    const heights = probes.map(probe => Math.ceil(probe.getBoundingClientRect().height));
    holder.remove();
    return heights;
  }

  // Top to bottom: rows from the flow's order, side by side where it splits; parts the main
  // method never uses sit below. Saved places (dragged boxes) win.
  function layoutOf(ctx, key, anatomy) {
    const flow = anatomy.flow || { nodes: [], edges: [] }, graph = flowText.links(flow), unused = anatomy.layers.filter(layer => !layer.op && layer.unused);
    const nodes = [...flow.nodes, ...unused.map((layer, index) => ({ kind: 'part', name: layer.name, id: 'u' + index, spare: true }))];
    const widths = nodes.map(node => env.docked && nodes.length === 1
      ? Math.min(widthOf(node), Math.max(240, root.clientWidth - 108)) : widthOf(node));
    const heights = measure(nodes.map((node, index) => [nodeBox(ctx, anatomy, node, false), widths[index]]));
    const sized = nodes.map((node, index) => ({ node, w: widths[index], h: heights[index] || estimate(ctx, anatomy, node) }));
    const layout = layeredLayout(flow.nodes.map(node => ({ id: node.id })), (flow.edges || []).map(([from, to]) => ({ from, to })), { width: 1, height: W, gapX: 0, gapY: GAP });
    const row = new Map(flow.nodes.map(node => [node.id, layout.positions.get(node.id)?.layer || 0]));
    // A source other than an input (a part read with nothing fed in) sits just above where it is used.
    for (const node of flow.nodes) {
      if (node.kind === 'in' || graph.into(node.id).length) continue;
      const below = graph.outOf(node.id).map(next => row.get(next.id));
      if (below.length) row.set(node.id, Math.max(0, Math.min(...below) - 1));
    }
    const rows = [];
    for (const item of sized) if (!item.node.spare) (rows[row.get(item.node.id)] ||= []).push(item);
    const rects = new Map();
    let y = 0;
    for (const items of rows) {
      if (!items) continue;
      items.sort((a, b) => (layout.positions.get(a.node.id)?.y || 0) - (layout.positions.get(b.node.id)?.y || 0));
      const tallest = Math.max(...items.map(item => item.h));
      items.forEach((item, index) => rects.set(item.node.id, { x: (index - (items.length - 1) / 2) * SLOT - item.w / 2, y: y + (tallest - item.h) / 2, w: item.w, h: item.h }));
      y += tallest + GAP;
    }
    for (const item of sized.filter(entry => entry.node.spare)) { rects.set(item.node.id, { x: -W / 2, y, w: item.w, h: item.h }); y += item.h + 16; }
    const saved = ctx.saved(key) || {};
    for (const [id, rect] of rects) { const mine = saved['in:' + id]; if (mine && Number.isFinite(mine.x)) { rect.x = mine.x; rect.y = mine.y; } }
    return { nodes, rects, rowOf: id => row.get(id) };
  }
  // An arrow: straight down into the next row, or round the boxes between when it skips rows.
  function edgePoints(a, b, far, between) {
    if (!far) { const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2, mid = (a.y + a.h + b.y) / 2; return x1 === x2 ? [[x1, a.y + a.h], [x2, b.y]] : [[x1, a.y + a.h], [x1, mid], [x2, mid], [x2, b.y]]; }
    const left = Math.min(a.x, b.x, ...between.map(rect => rect.x)) - 26, right = Math.max(a.x + a.w, b.x + b.w, ...between.map(rect => rect.x + rect.w)) + 26, middle = (a.x + a.w / 2 + b.x + b.w / 2) / 2;
    const side = right - middle <= middle - left ? 'right' : 'left', out = side === 'right' ? right : left;
    const ay = a.y + Math.min(a.h / 2, 24), by = b.y + Math.min(b.h / 2, 24);
    return side === 'right' ? [[a.x + a.w, ay], [out, ay], [out, by], [b.x + b.w, by]] : [[a.x, ay], [out, ay], [out, by], [b.x, by]];
  }
  function drawEdges(anatomy) {
    const flow = anatomy.flow || { edges: [] }, rects = scene.rects, current = scene.current;
    scene.edges.replaceChildren(...(flow.edges || []).filter(([from, to]) => rects.has(from) && rects.has(to)).map(([from, to]) => {
      const far = (scene.rowOf(to) ?? 0) - (scene.rowOf(from) ?? 0) > 1;
      const between = far ? [...rects].filter(([id]) => scene.rowOf(id) > scene.rowOf(from) && scene.rowOf(id) < scene.rowOf(to)).map(([, rect]) => rect) : [];
      const lit = current ? to === current || from === current : true;
      return s('path', { d: pathOf(edgePoints(rects.get(from), rects.get(to), far, between)), class: 'st-inside-edge' + (flow.order ? ' order' : '') + (lit ? (current ? ' hot' : '') : ' dim'), 'marker-end': 'url(#st-inside-arrow)' });
    }));
  }

  // The canvas for one class (rebuilt when the class, its data or saved places change).
  function canvasFor(ctx, key, anatomy) {
    if (!scene) {
      const canvas = createCanvas({ h, s, label: 'Inside a class', minZoom: 0.25, maxZoom: 2,
        onDrag: (id, dx, dy) => dragBox(id, dx, dy), onDrop: id => dropBox(id) });
      const defs = s('defs', {}, s('marker', { id: 'st-inside-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0 L8 4 L0 8 z', class: 'st-arrowhead' })));
      canvas.svg.insertBefore(defs, canvas.world);
      const edges = s('g', { class: 'st-inside-edges', 'aria-hidden': 'true' }), nodes = s('g', { class: 'st-inside-nodes', role: 'list' });
      canvas.world.append(edges, nodes);
      canvas.onFit = () => fit(true);
      scene = { canvas, edges, nodes, wrap: h('div', { class: 'st-map-canvaswrap st-inside-canvas' }, canvas.el), sig: '', fittedKey: undefined };
    }
    scene.ctx = ctx;
    const sig = JSON.stringify([key, ctx.rev, ctx.saved(key) || {}]);
    if (sig !== scene.sig) {
      scene.sig = sig; scene.key = key; scene.anatomy = anatomy;
      const { nodes, rects, rowOf } = layoutOf(ctx, key, anatomy);
      scene.rects = rects; scene.rowOf = rowOf; scene.boxes = new Map(); scene.list = nodes;
      scene.canvas.el.setAttribute('aria-label', 'Inside ' + shortName(key) + ': ' + nodes.length + (nodes.length === 1 ? ' box' : ' boxes'));
      scene.nodes.replaceChildren(...nodes.map(node => {
        const rect = rects.get(node.id), fo = s('foreignObject', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: 'st-inside-node', data: { drag: 'in:' + node.id } });
        scene.boxes.set(node.id, { fo, node });
        return fo;
      }));
      const all = [...rects.values()], minX = Math.min(...all.map(rect => rect.x)), minY = Math.min(...all.map(rect => rect.y));
      scene.bounds = all.length ? { x: minX - 40, y: minY - 30, w: Math.max(...all.map(rect => rect.x + rect.w)) - minX + 80, h: Math.max(...all.map(rect => rect.y + rect.h)) - minY + 60 } : { x: 0, y: 0, w: 400, h: 200 };
      scene.looks = new Map();
      scene.nodes.classList?.add('fresh'); setTimeout(() => scene?.nodes.classList?.remove('fresh'), 320);
    }
    // Selection and the walk only restyle.
    const st = ui.mapInside, walking = st.walk !== undefined ? scene.list[Math.max(0, Math.min(scene.list.length - 1, st.walk))] : undefined;
    scene.current = walking?.id;
    for (const [id, box] of scene.boxes) {
      const picked = walking ? walking.id === id : st.pick === (box.node.kind === 'part' ? box.node.name : 'node:' + id);
      const look = String(!!picked);
      if (scene.looks.get(id) !== look) {
        const focused = box.fo.ownerDocument.activeElement;
        const hadFocus = focused?.parentNode === box.fo;
        const element = nodeBox(ctx, anatomy, box.node, picked);
        scene.looks.set(id, look);
        box.fo.replaceChildren(element);
        if (hadFocus) raf(() => element.focus?.({ preventScroll: true }));
      }
    }
    drawEdges(anatomy);
    if (scene.fittedKey !== key) raf(() => {
      if (scene?.key !== key || scene.fittedKey === key || !scene.canvas.el.isConnected) return;
      scene.fittedKey = key;
      fit();
    });
    return scene;
  }
  function fit(animate = false) {
    if (!scene?.bounds) return;
    const single = env.docked && scene.list.length === 1 ? scene.rects.get(scene.list[0].id) : undefined;
    const bounds = single || scene.bounds;
    scene.canvas.fit(bounds, { maxK: 1, minK: 0.45, padding: single ? 20 : 24, animate, byWidth: bounds.h > bounds.w * 1.6 });
  }
  function dragBox(id, dx, dy) {
    const box = scene?.rects.get(id.slice(3)); if (!box) return;
    box.start ||= { x: box.x, y: box.y };
    box.x = Math.round(box.start.x + dx); box.y = Math.round(box.start.y + dy);
    const fo = scene.boxes.get(id.slice(3))?.fo; fo?.setAttribute('x', box.x); fo?.setAttribute('y', box.y);
    drawEdges(scene.anatomy);
  }
  function dropBox(id) {
    const box = scene?.rects.get(id.slice(3)); if (!box) return;
    box.start = undefined;
    const next = { ...(scene.ctx.saved(scene.key) || {}), [id]: { x: box.x, y: box.y } };
    scene.ctx.save(scene.key, next);
    scene.sig = JSON.stringify([scene.key, scene.ctx.rev, next]);
  }

  // The panel beside the canvas: the step being walked, the picked part, or the class itself.
  function detail(ctx, key, anatomy) {
    const st = ui.mapInside, { whatOf, madeOf } = words(ctx), { OPERATOR, times } = flowText, name = shortName(key), file = key.split('#')[0];
    const flow = anatomy.flow || { nodes: [] }, runs = anatomy.runs ? anatomy.runs + '()' : '';
    const graph = flowText.links(flow), sentence = node => flowText.sentence(anatomy, node, { name, whatOf, graph });
    if (st.walk !== undefined && flow.nodes.length) {
      const at = Math.max(0, Math.min(flow.nodes.length - 1, st.walk)), node = flow.nodes[at];
      return h('aside', { class: 'st-map-panel st-inside-panel', 'aria-label': 'Step through ' + name, 'aria-live': 'polite' },
        h('p', { class: 'st-eyebrow' }, 'Step ' + (at + 1) + ' of ' + flow.nodes.length), h('p', { class: 'st-sentence' }, sentence(node)),
        node.line ? h('div', { class: 'st-row' }, act('jump', { file, line: node.line }, fileName(file) + ':' + node.line, { class: 'st-chip', title: 'Open this line' })) : undefined,
        h('div', { class: 'st-row' }, act('inWalk', { at: at - 1 }, '← Back', { disabled: at === 0 }), act('inWalk', { at: at + 1 }, 'Next →', { disabled: at === flow.nodes.length - 1 }), spacer(), link('inWalk', { at: '' }, 'Stop')),
        muted('← and → move through the steps.'));
    }
    const layer = anatomy.layers.find(item => !item.op && item.name === st.pick), node = /^node:/.test(st.pick || '') ? flow.nodes.find(item => item.id === st.pick.slice(5)) : undefined;
    if (layer) {
      const uses = flow.nodes.filter(item => item.kind === 'part' && item.name === layer.name), conditions = [...new Set(uses.flatMap(item => item.when || []))], step = layer.own && ctx.stepOf(layer.own);
      return h('aside', { class: 'st-map-panel st-inside-panel', 'aria-label': layer.type },
        h('p', { class: 'st-eyebrow' }, 'A part of ' + name), h('h2', {}, layer.type, spacer(), link('inPick', { name: '' }, 'Close')),
        muted(name + ' keeps it as ' + layer.name + '.'),
        whatOf(layer) ? h('p', {}, whatOf(layer)) : muted('No plain-words note for ' + layer.type + ' yet.'),
        layer.args?.length ? h('p', {}, 'Made with ', h('code', {}, layer.type + '(' + layer.args.map(arg => (arg.name ? arg.name + '=' : '') + (arg.value !== undefined && arg.value !== arg.code ? arg.value + ' ‹' + arg.code + '›' : arg.code)).join(', ') + ')')) : undefined,
        layer.repeat ? h('p', {}, 'Repeated ' + times(layer) + ' times: the output of one copy goes into the next.') : undefined,
        conditions.length ? h('p', {}, 'Runs only ' + conditions.join('; or ') + '.') : undefined,
        h('div', { class: 'st-row' }, layer.line ? act('jump', { file, line: layer.line }, 'Made at ' + fileName(file) + ':' + layer.line, { class: 'st-chip', title: 'Where it is created' }) : undefined,
          ...uses.filter(item => item.line).map(item => act('jump', { file, line: item.line }, 'Used at ' + fileName(file) + ':' + item.line, { class: 'st-chip', title: 'Where ' + (runs || 'the code') + ' uses it' }))),
        layer.own && ctx.layers[layer.own] ? h('div', { class: 'st-row' }, act('inLook', { ref: layer.own }, 'Look inside ' + layer.type + ' →')) : undefined,
        step && step.stage !== undefined ? h('div', { class: 'st-row' }, link('mapOpenStep', { stage: step.stage, position: step.position }, 'Its step in the map: ' + (step.what || layer.type))) : undefined);
    }
    if (node) return h('aside', { class: 'st-map-panel st-inside-panel' },
      h('h2', {}, node.kind === 'merge' ? node.name + ' ' + (OPERATOR[node.name] || 'combine') : node.kind === 'in' ? 'Goes in: ' + node.name : node.kind === 'out' ? 'Comes out' : '∑ ' + node.name, spacer(), link('inPick', { name: '' }, 'Close')),
      h('p', {}, sentence(node)), node.line ? act('jump', { file, line: node.line }, fileName(file) + ':' + node.line, { class: 'st-chip' }) : undefined);
    const step = ctx.stepOf(key), parts = anatomy.layers.filter(item => !item.op && !item.unused);
    return h('aside', { class: 'st-map-panel st-inside-panel', 'aria-label': name },
      env.docked ? h('h3', {}, 'Inside a class') : [h('p', { class: 'st-eyebrow' }, 'Inside a class'), h('h2', {}, name)],
      !env.docked || key !== st.root ? h('p', {}, step?.what || anatomy.doc || madeOf(key) || 'A class in ' + fileName(file) + '.') : undefined,
      h('p', { class: 'st-muted' }, plural(parts.length, 'part') + (runs ? ', run by ' + runs : '') + (anatomy.inputs?.length ? '; it is given ' + anatomy.inputs.join(', ') : '') + (anatomy.outputs?.length ? ' and gives back ' + anatomy.outputs.join(', ') : '') + '.'),
      anatomy.defaults?.length ? muted('Numbers use ' + anatomy.defaults.join(', ') + '; a run can pass other values.') : undefined,
      h('div', { class: 'st-row' }, anatomy.initLine ? act('jump', { file, line: anatomy.initLine }, 'Where it builds its parts', { class: 'st-chip' }) : undefined, anatomy.runsLine ? act('jump', { file, line: anatomy.runsLine }, runs || 'Main method', { class: 'st-chip' }) : undefined),
      muted('Select a part to see where it is made and used.'));
  }

  // The whole layer: a bar (back, the trail of classes opened, step through), the canvas and its panel.
  function view(ctx) {
    const key = keyNow(ctx), anatomy = ctx.layers[key], st = ui.mapInside, name = shortName(key);
    const trail = [st.root, ...(st.trail || []).filter(item => item !== st.root && ctx.layers[item])];
    const crumbs = env.docked && trail.length === 1 ? undefined : h('span', { class: 'st-crumbs' }, trail.map((item, index) => [index ? ' › ' : '', index === trail.length - 1 ? h('b', {}, shortName(item)) : link('inCrumb', { depth: index }, shortName(item))]));
    if (!anatomy) {
      // No parts found (a class that only has methods, or code the reader could not follow).
      const methods = ctx.methodsOf(key), place = ctx.placeOf(key);
      return [h('div', { class: 'st-flowbar st-inside-bar' }, act('inBack', {}, '← Back to the map'), crumbs, act('jump', { file: place.file, line: place.line, end: place.end || '' }, 'Open the source', { class: 'st-chip' })),
        h('div', { class: 'st-empty st-inside-empty' }, h('p', {}, 'Yamori found no parts that ' + name + ' makes when it is created, so there is nothing to draw inside it.'),
          methods.length ? [h('p', { class: 'st-muted' }, 'Its methods:'), h('ul', {}, methods.map(item => h('li', {}, item.stage !== undefined ? link('mapOpenStep', { stage: item.stage, position: item.position }, item.what || item.symbol) : h('code', {}, item.symbol))))] : undefined)];
    }
    const flow = anatomy.flow || { nodes: [] };
    const place = ctx.placeOf(key), source = act('jump', { file: place.file, line: place.line, end: place.end || '' }, 'Open the source', { class: 'st-chip', title: place.file + ':' + place.line });
    const bar = h('div', { class: 'st-flowbar st-inside-bar' }, env.docked ? undefined : act('inBack', {}, '← Back to the map', { title: 'Back to the stages (Esc)' }), crumbs, source,
      flow.nodes.length > 1 ? act('inWalk', { at: st.walk === undefined ? 0 : '' }, st.walk === undefined ? '▶ Step through' : '■ Stop', { title: 'Follow the data one step at a time (← →)' }) : undefined,
      !env.docked || flow.nodes.length > 1 ? muted(flow.order ? 'Top to bottom in the order ' + (anatomy.runs ? anatomy.runs + '()' : 'it') + ' uses them.' : 'Arrows show what feeds what' + (anatomy.runs ? ' in ' + anatomy.runs + '()' : '') + '.') : undefined);
    const sceneNow = canvasFor(ctx, key, anatomy);
    const tools = h('div', { class: 'st-zoom st-map-zoom' }, act('inZoom', { by: 1.25 }, '+', { title: 'Zoom in' }), act('inZoom', { by: 0.8 }, '−', { title: 'Zoom out' }), act('inFit', {}, 'Fit', { title: 'See the whole class' }),
      Object.keys(ctx.saved(key) || {}).length ? act('inReset', {}, 'Reset layout', { title: 'Put the boxes back' }) : undefined, ctx.fullButton());
    sceneNow.wrap.replaceChildren(sceneNow.canvas.el, tools);
    if (env.docked) return [bar, h('div', { class: 'st-map-split st-inside-docked' }, h('div', { class: 'st-map-left' }, sceneNow.wrap), detail(ctx, key, anatomy))];
    raf(() => { const top = sceneNow.wrap.getBoundingClientRect?.().top || 0; sceneNow.wrap.style.height = Math.max(360, (root.ownerDocument.defaultView?.innerHeight || 800) - top - 16) + 'px'; });
    const wide = (root.clientWidth || 900) >= 760;
    return [bar, h('div', { class: 'st-map-split' + (wide ? '' : ' overlay') }, h('div', { class: 'st-map-left' }, sceneNow.wrap), detail(ctx, key, anatomy))];
  }

  function centreWalk() {
    if (!scene || ui.mapInside?.walk === undefined) return;
    const node = scene.list[Math.max(0, Math.min(scene.list.length - 1, ui.mapInside.walk))], rect = node && scene.rects.get(node.id);
    if (rect) scene.canvas.reveal(rect, { margin: 40 });
  }
  // Clicks inside this layer; true when handled.
  function click(name, d, render) {
    const st = ui.mapInside; if (!st) return false;
    switch (name) {
      case 'inPick': if (scene?.canvas.justDropped()) return true; st.pick = st.pick === d.name || !d.name ? undefined : d.name; st.walk = undefined; render(); return true;
      case 'inLook': st.trail = [...(st.trail || []), d.ref]; st.pick = undefined; st.walk = undefined; render(); announce('Inside ' + shortName(d.ref)); return true;
      case 'inCrumb': st.trail = (st.trail || []).slice(0, Number(d.depth)); st.pick = undefined; st.walk = undefined; render(); return true;
      case 'inWalk': st.walk = d.at === '' || d.at === undefined ? undefined : Number(d.at); st.pick = undefined; render(); centreWalk(); return true;
      case 'inZoom': scene?.canvas.zoomAt(Number(d.by), undefined, undefined, { animate: true }); return true;
      case 'inFit': fit(true); return true;
      case 'inReset': scene?.ctx.save(scene.key, {}); if (scene) { scene.sig = ''; scene.fittedKey = undefined; } render(); return true;
      default: return false;
    }
  }
  // Keys inside this layer: ← → walk; Esc closes a pick or the walk, then goes back one class.
  function key(event, render, back) {
    const st = ui.mapInside; if (!st) return false;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return false;
    if ((event.key === 'Enter' || event.key === ' ') && event.target.dataset?.act === 'inPick') {
      event.preventDefault();
      return click('inPick', event.target.dataset, render);
    }
    // The canvas pans with the arrow keys; elsewhere they step, and [ ] always do.
    const arrows = (event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !event.target.classList?.contains('st-canvas2'), brackets = event.key === ']' || event.key === '[';
    if (st.walk !== undefined && (arrows || brackets)) {
      event.preventDefault(); const last = (scene?.anatomy?.flow?.nodes.length || 1) - 1;
      st.walk = Math.max(0, Math.min(last, st.walk + (event.key === 'ArrowRight' || event.key === ']' ? 1 : -1))); render(); centreWalk(); return true;
    }
    if (event.key !== 'Escape') return false;
    event.preventDefault();
    if (st.walk !== undefined) st.walk = undefined;
    else if (st.pick) st.pick = undefined;
    else if (st.trail?.length) st.trail = st.trail.slice(0, -1);
    else { back(); return true; }
    render(); return true;
  }
  return { view, click, key, reset: () => { scene = undefined; } };
}

module.exports = { createInsideView };
