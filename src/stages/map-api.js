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
  const sections = start && view?.sections ? view.sections.filter(section => section.startLine <= end && section.endLine >= start).map(section => ({ title: section.title, startLine: section.startLine, endLine: section.endLine, pseudocode: section.pseudocode })) : [];
  const callers = Object.entries(links.links || {}).filter(([, to]) => to.includes(ref)).map(([from]) => from);
  return { part, stage, position, ref, rev: db.rev(), kind: shape.kind || 'function', ...(shape.owner ? { owner: shape.owner } : {}),
    range: start ? [start, end || start] : null, what: step.what || '', details: step.details || [],
    sections, current: !!view && view.hash === graph.files[step.file]?.hash,
    ...(links.layers?.[ref] ? { layers: links.layers[ref] } : {}), ...(links.builtFrom?.[ref] ? { builtFrom: links.builtFrom[ref] } : {}),
    calls: links.links?.[ref] || [], callers, data: (links.data || []).filter(item => item.reads.includes(ref) || item.writes.includes(ref)) };
}

// Expand all: today's full part payload, only when asked for.
function expandPayload(db, graph, notes, part, links = {}) {
  return { part, rev: db.rev(), partFlow: system.partFlow(db, graph || { files: {} }, part), partDetail: system.partDetail(db, graph || { files: {} }, notes, part),
    partCalls: links.links, partBuiltFrom: links.builtFrom, partLayers: links.layers, partData: links.data };
}

module.exports = { systemPayload, stagePayload, stepPayload, expandPayload };
