'use strict';
// The layered map's replies (yamori.map.layered): small, typed payloads the panel
// asks for one level at a time, instead of one big state. Each is built from
// SQLite, the graph and the pseudocode cache only: no model calls, no file reads.
// Every reply carries the database revision (rev) it was built at, so the panel
// can cache it and ask again only after a write.
const stages = require('./generate');
const system = require('./system');

const clip = (text, max) => { const value = String(text ?? ''); return value.length > max ? value.slice(0, max - 1) + '…' : value; };
const pendingOf = (db, workflowId, stageId) => db.changes(workflowId, { status: 'pending', ...(stageId ? { stageId } : {}) }).length;
const KIND_ORDER = ['ai', 'decides', 'asks', 'writes', 'stops'];

// The parts, and the stage cards of one part.
function systemPayload(db, part) {
  const parts = db.workflows().map(workflow => ({ id: workflow.id, name: workflow.name || workflow.entry_symbol || workflow.id, stale: db.staleStages(workflow.id).length, pending: pendingOf(db, workflow.id) }));
  const id = parts.some(item => item.id === part) ? part : parts[0]?.id;
  const cards = id ? db.stages(id).map(stage => {
    const steps = db.steps(id, stage.id), files = [...new Set(steps.map(step => step.file))];
    return { id: stage.id, position: stage.position, name: stage.name, gist: clip(stage.gist, 300), input: clip(stage.input, 200), output: clip(stage.output, 200),
      steps: steps.length, files: files.slice(0, 1), fileCount: files.length, stale: !!stage.stale, pinned: !!stage.pinned, pending: pendingOf(db, id, stage.id) };
  }) : [];
  return { part: id, parts, stages: cards, rev: db.rev() };
}

// One stage's steps, as rows: text, code place, depth and behaviour kinds.
function stagePayload(db, graph, explanations, part, stage, notes = '') {
  const view = stages.stageView(db, graph || { files: {} }, explanations, part, stage);
  if (!view) return undefined;
  return { part, stage, rev: db.rev(), pending: view.pending, notes: clip(notes, 8000),
    steps: view.steps.map(step => ({ position: step.position, what: step.what || '', symbol: step.symbol, file: step.file, line_start: step.line_start || null, line_end: step.line_end || null,
      depth: step.depth || 0, parent: step.parent || null, missing: !!step.missing,
      kinds: KIND_ORDER.filter(kind => (step.details || []).some(item => item.kind === kind)) })) };
}

// One step up close: its pseudocode sections by line range, what kind of code it is,
// and (when the part's call links are known) what it calls, what calls it and its data.
function stepPayload(db, graph, explanations, part, stage, position, links = {}) {
  const step = db.steps(part, stage).find(item => item.position === position);
  if (!step) return undefined;
  graph = graph || { files: {} };
  const ref = step.file + '#' + step.symbol, shape = system.stepShape(graph, step);
  const def = stages.defFor(graph, step.file, step.symbol);
  const start = def ? def.start || def.line : step.line_start, end = def ? def.end || def.line : step.line_end;
  const saved = explanations?.[step.file], view = saved?.logic || saved?.overview;
  // Sections overlapping the step's lines; when one is named after the function, just that one
  // (an out-of-date cache can have shifted ranges).
  const overlapping = start && view?.sections ? view.sections.filter(section => section.startLine <= end && section.endLine >= start) : [];
  const named = overlapping.filter(section => new RegExp('(^|[^\\w])' + step.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\w]|$)').test(section.title || ''));
  const fresh = !!view && view.hash === graph.files[step.file]?.hash;
  const sections = (named.length ? named : fresh ? overlapping : []).map(section => ({ title: section.title, startLine: section.startLine, endLine: section.endLine, pseudocode: section.pseudocode }));
  const callers = Object.entries(links.links || {}).filter(([, to]) => to.includes(ref)).map(([from]) => from);
  // Every step of the part, to turn refs and class names into places in the map.
  const all = db.steps(part), placeOf = item => ({ ref: item.file + '#' + item.symbol, stage: item.stage_id, position: item.position, symbol: item.symbol, what: item.what || '' });
  const byRef = new Map(all.map(item => [item.file + '#' + item.symbol, item]));
  const place = target => byRef.has(target) ? placeOf(byRef.get(target)) : { ref: target, symbol: target.split('#').pop() };
  const isClass = item => system.stepShape(graph, item).kind === 'class';
  const classStep = name => all.find(item => item.symbol === name && isClass(item));
  const methods = shape.kind === 'class' ? all.filter(item => item.file === step.file && item !== step && system.stepShape(graph, item).owner === step.symbol).map(placeOf) : [];
  const stageRow = db.stage(part, stage);
  return { part, stage, position, ref, rev: db.rev(), kind: shape.kind || 'function', ...(shape.owner ? { owner: shape.owner } : {}),
    symbol: step.symbol, file: step.file, stageName: stageRow?.name || stage, steps: db.steps(part, stage).length,
    range: start ? [start, end || start] : null, what: step.what || '', details: step.details || [],
    sections: sections.map((section, index) => ({ ...section, ...(view.sections.find(item => item.startLine === section.startLine && item.title === section.title)?.lineMap ? { lineMap: view.sections.find(item => item.startLine === section.startLine && item.title === section.title).lineMap } : {}) })),
    current: fresh, outdated: !fresh && overlapping.length > 0,
    ...(links.layers?.[ref] ? { layers: links.layers[ref] } : {}),
    ...(links.builtFrom?.[ref] ? { builtFrom: links.builtFrom[ref].map(name => { const found = classStep(name); return found ? { name, ...placeOf(found) } : { name }; }) } : {}),
    ...(methods.length ? { methods } : {}),
    calls: (links.links?.[ref] || []).map(place), callers: callers.map(place), data: (links.data || []).filter(item => item.reads.includes(ref) || item.writes.includes(ref)) };
}

// Where an editor line sits in the map: the innermost step whose lines contain it
// (largest depth, then smallest range), across parts; others: how many other
// stages also hold that line (or, with no step range, the file).
function herePayload(db, file, line) {
  const rows = db.all('SELECT workflow_id, stage_id, position, depth, line_start, line_end FROM steps WHERE file = ?', file);
  if (!rows.length) return { file, line };
  const inside = rows.filter(row => row.line_start && row.line_end && line >= row.line_start && line <= row.line_end)
    .sort((a, b) => (b.depth || 0) - (a.depth || 0) || (a.line_end - a.line_start) - (b.line_end - b.line_start));
  const best = inside[0];
  const stagesOf = list => [...new Set(list.map(row => row.workflow_id + '\u0000' + row.stage_id))];
  if (best) return { file, line, part: best.workflow_id, stage: best.stage_id, step: best.position, others: stagesOf(inside).length - 1 };
  const [first] = stagesOf(rows).map(key => key.split('\u0000'));
  return { file, line, part: first[0], stage: first[1], others: stagesOf(rows).length - 1, fileOnly: true };
}

// Expand all: today's full part payload, only when asked for.
function expandPayload(db, graph, notes, part, links = {}) {
  return { part, rev: db.rev(), partFlow: system.partFlow(db, graph || { files: {} }, part), partDetail: system.partDetail(db, graph || { files: {} }, notes, part),
    partCalls: links.links, partBuiltFrom: links.builtFrom, partLayers: links.layers, partData: links.data };
}

module.exports = { herePayload, systemPayload, stagePayload, stepPayload, expandPayload };
