import { stepSearch } from '../shared/text.ts';
// The layered map's replies (yamori.map.layered): small, typed payloads the panel
// asks for one level at a time, instead of one big state. Each is built from
// SQLite, the graph and the pseudocode cache only: no model calls, no file reads.
// Every reply carries the database revision (rev) it was built at, so the panel
// can cache it and ask again only after a write.
import engine from '../engine/engine.cjs';
import project from '../project/graph.cjs';
import * as stages from './generate.ts';
import { definitions, docOf } from './callgraph.ts';
import * as system from './system.ts';
import { cachedWalkthrough } from './walkthrough.ts';

const clip = (text: any, max: any) => { const value = String(text ?? ''); return value.length > max ? value.slice(0, max - 1) + '…' : value; };
const pendingOf = (db: any, workflowId: any, stageId?: any) => db.changes(workflowId, { status: 'pending', ...(stageId ? { stageId } : {}) }).length;
// Came in with commits, not marked seen yet (landed.ts): shown, nothing to decide.
const landedOf = (db: any, workflowId: any, stageId?: any) => db.landedCount(workflowId, stageId);
const KIND_ORDER = ['ai', 'decides', 'asks', 'writes', 'stops'];

// The parts, and the stage cards of one part.
function systemPayload(db: any, part: any) {
  const parts = db.workflows().map((workflow: any) => ({ id: workflow.id, name: workflow.name || workflow.entry_symbol || workflow.id, stale: db.staleStages(workflow.id).length, pending: pendingOf(db, workflow.id), landed: landedOf(db, workflow.id) }));
  const id = parts.some((item: any) => item.id === part) ? part : parts[0]?.id;
  const cards = id ? db.stages(id).map((stage: any) => {
    const steps = db.steps(id, stage.id), files = [...new Set(steps.map((step: any) => step.file))];
    return { id: stage.id, position: stage.position, name: stage.name, gist: clip(stage.gist, 300), input: clip(stage.input, 200), output: clip(stage.output, 200),
      steps: steps.length, files: files.slice(0, 1), fileCount: files.length, stale: !!stage.stale, pinned: !!stage.pinned, pending: pendingOf(db, id, stage.id), landed: landedOf(db, id, stage.id) };
  }) : [];
  return { part: id, parts, stages: cards, rev: db.rev() };
}

// One stage's steps, as rows: text, code place, depth and behaviour kinds.
function stagePayload(db: any, graph: any, explanations: any, part: any, stage: any, notes = '') {
  const view = stages.stageView(db, graph || { files: {} }, explanations, part, stage);
  if (!view) return undefined;
  return { part, stage, rev: db.rev(), pending: view.pending, notes: clip(notes, 8000),
    steps: view.steps.map((step: any) => ({ position: step.position, what: step.what || '', symbol: step.symbol, file: step.file, line_start: step.line_start || null, line_end: step.line_end || null,
      depth: step.depth || 0, parent: step.parent || null, missing: !!step.missing,
      kinds: KIND_ORDER.filter(kind => (step.details || []).some((item: any) => item.kind === kind)) })) };
}

// Every step of a part, for the canvas's outline and step boxes: the stage rows
// without notes, plus each step's kind (class / method / function), owner class and
// up to two decisions or stop conditions to print on its box. Kept small (< 40 KB
// for ~155 steps).
function stepsPayload(db: any, graph: any, explanations: any, part: any) {
  graph = graph || { files: {} };
  // Files once, steps point at them (f); empty fields are left out.
  const files: any = [], fileIndex = new Map(), fileOf = (file: any) => { if (!fileIndex.has(file)) { fileIndex.set(file, files.length); files.push(file); } return fileIndex.get(file); };
  const stages_: any = {}, texts = db.stepTexts?.(part) || {};
  for (const stage of db.stages(part)) {
    const view = stages.stageView(db, graph, explanations, part, stage.id);
    stages_[stage.id] = (view?.steps || []).map((step: any) => {
      const hand = texts[step.file + '#' + step.symbol];
      const shape: any = system.stepShape(graph, step), kinds = KIND_ORDER.filter(kind => (step.details || []).some((item: any) => item.kind === kind));
      const decisions = (step.details || []).filter((item: any) => item.kind === 'decides' || item.kind === 'stops').slice(0, 2).map((item: any) => ({ kind: item.kind, text: clip(item.text, 80) }));
      return { position: step.position, what: clip(step.what || '', hand ? 240 : 110), ...(hand ? { byHand: hand.by === 'agent' ? 'agent' : 'founder' } : {}), symbol: step.symbol, f: fileOf(step.file), line_start: step.line_start || null, line_end: step.line_end || null,
        ...(step.depth ? { depth: step.depth } : {}), ...(step.parent ? { parent: step.parent } : {}), ...(step.missing ? { missing: true } : {}), ...(kinds.length ? { kinds } : {}),
        ...(shape.kind && shape.kind !== 'function' ? { kind: shape.kind } : {}), ...(shape.owner ? { owner: shape.owner } : {}), ...(decisions.length ? { decisions } : {}) };
    });
  }
  return { part, rev: db.rev(), files, stages: stages_ };
}

// Every workflow on one map (the All workflows layer): each part with its stages and
// key behaviors, what flows between parts, and the code they share. From systemView.
function partsPayload(view: any, rev: any) {
  const cut = (text: any, n: any) => { text = String(text || ''); return text.length > n ? text.slice(0, n - 1) + '…' : text; };
  return { rev,
    parts: view.parts.map((part: any) => ({ id: part.id, name: part.name, summary: cut(part.summary, 220), folder: part.folder, files: part.files, ...(part.coverage !== undefined ? { coverage: part.coverage } : {}), ...(part.entry?.file ? { entry: part.entry.file } : {}), pending: part.pending || 0, landed: part.landed || 0, stale: part.stale || 0, outdated: !!part.outdated,
      stages: part.stages.map((stage: any) => ({ id: stage.id, name: cut(stage.name, 40), ...(stage.landed ? { landed: stage.landed } : {}) })),
      behaviors: Object.fromEntries(['ai', 'decides', 'asks', 'writes'].filter(kind => part.behaviors?.[kind]).map(kind => [kind, part.behaviors[kind]])) })),
    links: (view.links || []).map((link: any) => ({ from: link.from, to: link.to, label: cut(link.label, 60) })),
    codeLinks: (view.codeLinks || []).map((link: any) => ({ from: link.from, to: link.to })),
    // Calls between parts found in code and config (wiring.ts): kinds, names, and a label.
    wired: (view.wired || []).map((link: any) => ({ from: link.from, to: link.to, kinds: link.kinds, names: (link.names || []).slice(0, 6).map((name: any) => cut(name, 80)), count: link.count, exact: link.confidence === 'exact', label: cut(link.label, 80) })),
    shared: (view.shared || []).map((box: any) => ({ id: box.id, folder: box.folder, name: box.name, files: box.files, about: cut(box.about, 160), usedBy: box.usedBy })) };
}

// The files wiring found a part reading or writing (wiring.ts), as the map's file boxes
// have them: each tied to the step that reads or writes it, or, when that line is outside
// every step (a module of constants, say), to the steps whose files import that module.
// Files the part's own data scan already shows are left out.
function wiringAssets(wiring: any, steps: any[], part: string, existing: any[] = [], graph: any = { files: {} }) {
  if (!wiring?.assets?.length || !steps.length) return [];
  const refOf = (step: any) => step.file + '#' + step.symbol;
  const importers = (file: string) => new Set((graph.edges || []).filter((edge: any) => edge.to === file).map((edge: any) => edge.from));
  // The step a site is in (by name, then by lines, then its file's first step).
  const direct = (site: any): string[] => {
    const exact = steps.find(step => step.file === site.file && step.symbol === site.symbol);
    if (exact) return [refOf(exact)];
    const holding = steps.find(step => step.file === site.file && step.line_start && site.line >= step.line_start && site.line <= (step.line_end || step.line_start));
    if (holding) return [refOf(holding)];
    const sameFile = steps.find(step => step.file === site.file);
    return sameFile ? [refOf(sameFile)] : [];
  };
  // Only when no site is in a step: the steps of the files importing the module named.
  const refsFor = (sites: any[]): string[] => {
    const found = [...new Set(sites.flatMap(direct))];
    if (found.length) return found;
    const from = new Set(sites.flatMap((site: any) => [...importers(site.file)]));
    return [...new Set(steps.filter(step => from.has(step.file)).map(refOf))].slice(0, 3);
  };
  const shown = new Set(existing.flatMap((item: any) => [item.pattern, ...(item.examples || [])]));
  const out: any[] = [];
  for (const asset of wiring.assets) {
    const name = asset.path || asset.pattern;
    if (!name || shown.has(name)) continue;
    const mine = (site: any) => site.part === part;
    const readers = [...(asset.readers || []), ...(asset.users || [])].filter(mine), writers = (asset.writers || []).filter(mine);
    if (!readers.length && !writers.length) continue;
    const reads = refsFor(readers), writes = refsFor(writers);
    if (!reads.length && !writes.length) continue;
    const others = [...new Set([...(asset.readers || []), ...(asset.writers || []), ...(asset.users || [])].map((site: any) => site.part).filter((id: any) => id && id !== part))];
    out.push({
      id: 'wire:' + asset.id, pattern: name, format: (String(name).split('.').pop() || '').toLowerCase(), label: String(name).split('/').pop(),
      where: asset.path || 'made while it runs', reads, writes,
      at: [...readers, ...writers].slice(0, 8).map((site: any) => ({ file: site.file, line: site.line })),
      examples: asset.path ? [asset.path] : [], matches: asset.path ? 1 : 0,
      ...(asset.path ? { path: asset.path } : {}), kind: asset.kind, ...(others.length ? { others } : {}),
    });
  }
  return out;
}

// How reliable each part's map is (no AI): how much of its code is on it, whether its
// stages and pseudocode match the code now, whether every step is described and still
// found, what waits for review, and when it was made. coverage: per part, measured by the
// controller (stages.measureCoverage). The score weighs code on the map most.
function healthPayload(db: any, graph: any, explanations: any, coverage: any, rev: any) {
  graph = graph || { files: {} };
  const view = system.systemView(db, graph, {}), names = new Map(view.parts.map((part: any) => [part.id, part]));
  const parts = db.workflows().map((workflow: any) => {
    const id = workflow.id, stagesList = db.stages(id), texts = db.stepTexts?.(id) || {};
    const steps = stagesList.flatMap((stage: any) => (stages.stageView(db, graph, explanations, id, stage.id)?.steps || []).map((step: any) => ({ ...step, stage: stage.name })));
    const unique: any[] = [...new Map<string, any>(steps.map((step: any) => [step.file + '#' + step.symbol, step])).values()];
    const pseudo = { current: 0, outdated: 0, none: 0 };
    for (const step of unique) { const found = stages.pseudocodeFor(graph, explanations, step.file, step.symbol); if (!found) pseudo.none++; else if (found.current) pseudo.current++; else pseudo.outdated++; }
    const stale = db.staleStages(id).length, missing = unique.filter((step: any) => step.missing), described = unique.filter((step: any) => step.what).length;
    const cover = coverage?.[id];
    const mapped = new Set(steps.map((step: any) => step.file + '#' + step.symbol));
    const entries = Object.entries(graph.files).flatMap(([file, record]: [string, any]) => {
      if (record.test || !(file === workflow.entry_file || (workflow.folder === '(root)' ? !file.includes('/') : workflow.folder && file.startsWith(workflow.folder + '/')))) return [];
      return (record.inputPaths || []).filter((fact: any) => ['entry', 'handler'].includes(fact.kind))
        .map((fact: any) => ({ file, line: fact.line, symbol: fact.symbol, name: fact.name, mapped: mapped.has(file + '#' + fact.symbol) }));
    });
    const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 100);
    const scores = { code: cover ? cover.percent : undefined, fresh: pct(stagesList.length - stale, stagesList.length), pseudocode: pct(pseudo.current, unique.length), found: pct(unique.length - missing.length, unique.length), described: pct(described, unique.length) };
    const weights: any = { code: 0.4, fresh: 0.25, found: 0.15, pseudocode: 0.1, described: 0.1 };
    const used = Object.keys(weights).filter(key => (scores as any)[key] !== undefined), total = used.reduce((n, key) => n + weights[key], 0);
    const score = Math.round(used.reduce((n, key) => n + weights[key] * (scores as any)[key], 0) / total);
    let fallback: any = {};
    try { fallback = JSON.parse(db.meta('fallback:' + id) || '{}') || {}; } catch { /* None. */ }
    return { id, name: (names.get(id) as any)?.name || workflow.name || id, score, scores,
      entryPoints: entries.length ? { total: entries.length, missing: entries.filter(entry => !entry.mapped) } : undefined,
      coverage: cover ? { percent: cover.percent, functions: cover.functions, covered: cover.covered, files: cover.files, coveredFiles: cover.coveredFiles, gaps: cover.gaps || [] } : undefined,
      stages: stagesList.length, stale, steps: unique.length, described, handWritten: Object.keys(texts).length,
      pseudocode: pseudo, missing: missing.slice(0, 8).map((step: any) => ({ file: step.file, symbol: step.symbol, stage: step.stage })), missingCount: missing.length,
      pending: db.pendingCount(id), reviewedAt: workflow.reviewed_at || null, mappedAt: fallback.at || workflow.updated_at || null, outdated: !!(names.get(id) as any)?.outdated };
  });
  return { rev, parts };
}

// Every step of every part, flat, for search across parts (cached by the controller per rev).
function searchRows(db: any, graph: any, explanations: any) {
  const rows = [];
  for (const workflow of db.workflows()) {
    const payload = stepsPayload(db, graph, explanations, workflow.id), names = new Map(db.stages(workflow.id).map((stage: any) => [stage.id, stage.name]));
    for (const stage of db.stages(workflow.id)) for (const row of payload.stages[stage.id] || []) rows.push({ ...row, file: payload.files[row.f], part: workflow.id, partName: workflow.name, stage: stage.id, stageName: names.get(stage.id) || '' });
  }
  return rows;
}
// Ranked steps for a query over those rows (the webview's rank(), all parts).
function searchPayload(rows: any, q: any, rev: any) {
  const finder = stepSearch(), words = finder.queryWords(q);
  const hits = finder.rank(rows, words, (row: any) => finder.stepFields(row, row.stageName, String(row.file || '').split('/').pop()));
  return { q, scope: 'all', rev, hits: hits.map(({ item }: any) => ({ part: item.part, partName: item.partName, stage: item.stage, stageName: item.stageName, position: item.position, what: item.what, symbol: item.symbol, file: item.file, line: item.line_start })) };
}

function stepPseudocode(graph: any, explanations: any, step: any, shape: any, textOf?: (file: string) => string | undefined, sourceHash?: string) {
  const def = definitions(graph, step.file).find(item => item.name === step.symbol && item.start === shape.line_start)
    || stages.defFor(graph, step.file, step.symbol);
  const start = def ? def.start || def.line : step.line_start, end = def ? def.end || def.line : step.line_end;
  const saved = explanations?.[step.file], view = saved?.logic || saved?.overview;
  const owner = def?.owner || undefined;
  const stored = saved?.walkthroughs?.filter((item: any) => item.title === step.symbol && item.owner === owner);
  const focused = start && end && stored?.length && cachedWalkthrough(stored, step.symbol, owner, start, end,
    graph.files[step.file]?.hash, textOf?.(step.file));
  const fileFresh = !!view && view.hash === (sourceHash ?? graph.files[step.file]?.hash);
  // Per block: an edit elsewhere in the file leaves this step's pseudocode current, and a
  // block that only moved is shown at its new lines (with its links moved too).
  const blocks = !focused && view?.sections && !fileFresh && textOf ? project.blockFreshness(view, textOf(step.file)) : undefined;
  const now = (focused ? [] : view?.sections || []).map((section: any, index: number) => {
    const at = blocks?.[index], delta = at ? at.startLine - section.startLine : 0;
    return { ...section, ...(at ? { startLine: at.startLine, endLine: at.endLine } : {}), ...(delta && section.lineMap ? { lineMap: project.shiftLineMap(section.lineMap, delta) } : {}), fresh: at ? at.fresh : fileFresh };
  });
  // Sections overlapping the step's lines; when one is named after the function, just that one
  // (an out-of-date cache can have shifted ranges).
  const overlapping = start ? now.filter((section: any) => section.startLine <= end && section.endLine >= start) : [];
  const named = overlapping.filter((section: any) => new RegExp('(^|[^\\w])' + step.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\w]|$)').test(section.title || ''));
  const chosen = named.length ? named : overlapping;
  const fresh = !!view && (fileFresh || (chosen.length > 0 && chosen.every((section: any) => section.fresh)));
  const sections = (named.length ? named : fresh ? overlapping : []).map((section: any) => ({ title: section.title, startLine: section.startLine, endLine: section.endLine, pseudocode: section.pseudocode, ...(section.lineMap ? { lineMap: section.lineMap } : {}) }));
  return { range: start ? [start, end || start] : null, sections: focused ? [focused] : sections,
    current: !!focused || fresh, outdated: !focused && !fresh && (overlapping.length > 0 || !!stored?.length) };
}

// One step up close: its pseudocode sections by line range, what kind of code it is,
// and (when the part's call links are known) what it calls, what calls it and its data.
function stepPayload(db: any, graph: any, explanations: any, part: any, stage: any, position: any, links: any = {}, textOf?: (file: string) => string | undefined) {
  const step = db.steps(part, stage).find((item: any) => item.position === position);
  if (!step) return undefined;
  graph = graph || { files: {} };
  const ref = step.file + '#' + step.symbol, shape: any = system.stepShape(graph, step);
  const pseudocode = stepPseudocode(graph, explanations, step, shape, textOf);
  const callers = Object.entries<any>(links.links || {}).filter(([, to]: any) => to.includes(ref)).map(([from]) => from);
  // Every step of the part, to turn refs and class names into places in the map.
  const all = db.steps(part), placeOf = (item: any) => ({ ref: item.file + '#' + item.symbol, stage: item.stage_id, position: item.position, symbol: item.symbol, what: item.what || '' });
  const byRef = new Map(all.map((item: any) => [item.file + '#' + item.symbol, item]));
  const place = (target: any) => byRef.has(target) ? placeOf(byRef.get(target)) : { ref: target, symbol: target.split('#').pop() };
  const isClass = (item: any) => system.stepShape(graph, item).kind === 'class';
  const classStep = (name: any) => all.find((item: any) => item.symbol === name && isClass(item));
  const methods = shape.kind === 'class' ? all.filter((item: any) => item.file === step.file && item !== step && system.stepShape(graph, item).owner === step.symbol).map(placeOf) : [];
  const stageRow = db.stage(part, stage);
  return { part, stage, position, ref, rev: db.rev(), kind: shape.kind || 'function', ...(shape.owner ? { owner: shape.owner } : {}),
    symbol: step.symbol, file: step.file, stageName: stageRow?.name || stage, steps: db.steps(part, stage).length,
    what: step.what || '', details: step.details || [],
    ...pseudocode,
    ...(links.layers?.[ref] ? { layers: links.layers[ref] } : {}),
    ...(links.builtFrom?.[ref] ? { builtFrom: links.builtFrom[ref].map((name: any) => { const found = classStep(name); return found ? { name, ...placeOf(found) } : { name }; }) } : {}),
    ...(methods.length ? { methods } : {}),
    calls: (links.links?.[ref] || []).map(place), callers: callers.map(place), data: (links.data || []).filter((item: any) => item.reads.includes(ref) || item.writes.includes(ref)) };
}

// Resolve the line against the saved walkthrough and the current bytes on disk.
const MAX_SOURCE_LINES = 64;
const MAX_SOURCE_CHARS = 16_000;
function sourcePayload(graph: any, explanations: any, step: any, text: string, selection: any) {
  const { section: index, pseudocodeLine: row, sectionStart, sectionEnd } = selection;
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(row) || row < 1) return { status: 'missing' };
  const saved = stepPseudocode(graph, explanations, step, system.stepShape(graph, step), () => text, engine.hash(text));
  const section = saved.sections[index];
  if (saved.outdated) return { status: 'outdated' };
  if (!section || section.startLine !== sectionStart || section.endLine !== sectionEnd) return { status: 'changed' };
  if (!section.pseudocode.split(/\r?\n/)[row - 1]?.trim()) return { status: 'missing' };
  const source = text.split(/\r?\n/);
  const link = Array.isArray(section.lineMap) ? section.lineMap.find((item: any) => (item?.pseudocodeLine ?? item?.[0]) === row) : undefined;
  const from = link?.startLine ?? link?.[1], to = link?.endLine ?? link?.[2] ?? from;
  const valid = (start: number, end: number) => Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && end <= source.length;
  const exact = valid(from, to);
  const line = exact ? from : section.startLine, end = exact ? to : section.endLine;
  if (!valid(line, end) || !valid(section.startLine, section.endLine)) return { status: 'changed' };
  const full = selection.full === true;
  const first = full ? section.startLine : exact ? Math.max(1, line - 2) : line;
  const last = full ? section.endLine : exact ? Math.min(source.length, end + 2) : end;
  const lines = [];
  let remaining = MAX_SOURCE_CHARS, truncated = false;
  for (let n = first; n <= last; n++) {
    if (!full && (lines.length === MAX_SOURCE_LINES || remaining <= 0)) { truncated = true; break; }
    const code = source[n - 1] || '', limit = Math.min(1500, remaining);
    const shown = full ? code : clip(code, limit);
    if (shown !== code) truncated = true;
    lines.push({ number: n, text: shown, matched: exact && line <= n && n <= end });
    remaining -= shown.length + 1;
  }
  return { status: 'found', file: step.file, language: graph.files[step.file]?.language, line, end, exact, full,
    blockStart: section.startLine, blockEnd: section.endLine, lines, truncated };
}

// Resolve a pseudocode name from the function being read. Stay with its direct
// references, file, and indexed imports so a common method name cannot open unrelated code.
function functionReferences(graph: any, step: any, links: any = {}) {
  const nodes = links.tree?.nodes || [];
  const caller = nodes.find((node: any) => node.file === step.file && node.symbol === step.symbol && node.line === step.range?.[0]);
  const direct = new Set(caller?.calls || []);
  const callable = (entry: any) => ['function', 'method', 'class'].includes(entry.kind);
  const known = [
    ...nodes.filter((node: any) => direct.has(node.id) && callable(node)).map((node: any) => ({ name: node.symbol, file: node.file, line: node.line, end: node.end, rank: 0 })),
    ...definitions(graph, step.file).filter(callable).map(def => ({ name: def.name, file: step.file, line: def.start, end: def.end, rank: 1 })),
  ];
  const used = new Set((graph.files[step.file]?.refs || []).map(([name]: [string]) => name));
  for (const edge of graph.edges || []) {
    if (edge.from !== step.file || edge.to === step.file) continue;
    const imported = new Set(edge.names || []);
    for (const def of definitions(graph, edge.to)) {
      if (callable(def) && (imported.has(def.name) || used.has(def.name))) {
        known.push({ name: def.name, file: edge.to, line: def.start, end: def.end, rank: imported.has(def.name) ? 2 : 3 });
      }
    }
  }
  return known;
}
async function functionPayload(db: any, graph: any, explanations: any, primary: any, name: string, links: any, read: (file: string) => Promise<string>) {
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name) || name.length > 160) return { name, status: 'unresolved' };
  const parts = name.split('.'), symbol = parts.at(-1);
  const matches = functionReferences(graph, primary, links).filter(ref => ref.name === symbol || ref.name === name);
  // Qualified names may refer to a receiver whose type is only known at runtime.
  // A qualified reference is useful when it resolves on an immediate call path.
  const candidates = parts.length > 1 && !matches.some(ref => ref.name === name) ? matches.filter(ref => ref.rank === 0) : matches;
  const best = Math.min(...candidates.map(ref => ref.rank));
  const unique = new Map(candidates.filter(ref => ref.rank === best).map(ref => [ref.file + ':' + ref.line, ref]));
  if (unique.size !== 1) return { name, status: unique.size ? 'ambiguous' : 'unresolved' };
  const hit = unique.values().next().value!;
  const mapped = db.steps(primary.part).find((step: any) => step.file === hit.file && step.symbol === hit.name && step.line_start === hit.line);
  let source;
  try { source = project.sourceView(hit.file, await read(hit.file)).text; } catch { /* Cached knowledge still applies. */ }
  const def = definitions(graph, hit.file).find(item => item.start === hit.line && item.name === hit.name);
  const pseudocode = def && stages.defFor(graph, hit.file, hit.name)?.line === def.line
    ? stages.pseudocodeFor(graph, explanations, hit.file, hit.name, source) : undefined;
  const summary = mapped?.what || (def && source ? docOf(source.split('\n'), def) : '');
  return { name, status: 'found', file: hit.file, line: hit.line, end: hit.end,
    summary: clip(summary, 500),
    details: (mapped?.details || []).filter((item: any) => item.text).slice(0, 5).map((item: any) => ({ kind: item.kind, text: clip(item.text, 280) })),
    ...(pseudocode?.current ? { pseudocode: clip(pseudocode.text, 3600) } : {}),
    ...(pseudocode && !pseudocode.current ? { outdated: true } : {}) };
}

// Where an editor line sits in the map: the innermost step whose lines contain it
// (largest depth, then smallest range), across parts; others: how many other
// stages also hold that line (or, with no step range, the file).
function herePayload(db: any, file: any, line: any) {
  const rows = db.all('SELECT workflow_id, stage_id, position, depth, line_start, line_end FROM steps WHERE file = ?', file);
  if (!rows.length) return { file, line };
  const inside = rows.filter((row: any) => row.line_start && row.line_end && line >= row.line_start && line <= row.line_end)
    .sort((a: any, b: any) => (b.depth || 0) - (a.depth || 0) || (a.line_end - a.line_start) - (b.line_end - b.line_start));
  const best = inside[0];
  const stagesOf = (list: any) => [...new Set(list.map((row: any) => row.workflow_id + '\u0000' + row.stage_id))];
  if (best) return { file, line, part: best.workflow_id, stage: best.stage_id, step: best.position, others: stagesOf(inside).length - 1 };
  const [first] = stagesOf(rows).map((key: any) => key.split('\u0000'));
  return { file, line, part: first[0], stage: first[1], others: stagesOf(rows).length - 1, fileOnly: true };
}

// Stage-to-stage edges of one part, from the call tree, nesting and data files
// (no AI): calls (a step calls a step of another stage), nesting (steps.parent
// across stages) and data (a file one stage writes and another reads). Flow
// (n → n+1) is drawn by the view. Each edge: { from, to, kind, label, weight }.
function stageEdges(db: any, part: any, links: any = {}) {
  const steps = db.steps(part), stagesOf = new Map(), order: Map<any, any> = new Map(db.stages(part).map((stage: any) => [stage.id, stage]));
  for (const step of steps) { const ref = step.file + '#' + step.symbol; (stagesOf.get(ref) || stagesOf.set(ref, new Set()).get(ref)).add(step.stage_id); }
  const edges = new Map();
  const add = (from: any, to: any, kind: any, label: any) => {
    if (!from || !to || from === to) return;
    const key = from + '\u0000' + to + '\u0000' + kind + '\u0000' + (label || ''), edge = edges.get(key) || edges.set(key, { from, to, kind, label, weight: 0 }).get(key);
    edge.weight++;
  };
  const noun = (id: any) => { const first = String(order.get(id)?.input || '').split(',')[0]!.trim(); return first && first.length <= 16 ? first : undefined; };
  for (const [from, list] of Object.entries<any>(links.links || {})) for (const to of list)
    for (const a of stagesOf.get(from) || []) for (const b of stagesOf.get(to) || []) add(a, b, 'calls', noun(b));
  for (const step of steps) if (step.parent) for (const a of stagesOf.get(step.parent) || []) add(a, step.stage_id, 'calls', noun(step.stage_id));
  for (const item of links.data || []) {
    const label = String(item.pattern || '').split('/').pop();
    for (const writer of item.writes || []) for (const reader of item.reads || []) for (const a of stagesOf.get(writer) || []) for (const b of stagesOf.get(reader) || []) add(a, b, 'data', label);
  }
  return [...edges.values()];
}
// The I/O of one stage: at most 6 each way, the strongest first; the rest counted.
function edgesPayload(db: any, part: any, stage: any, links = {}) {
  const all = stageEdges(db, part, links), rank = (a: any, b: any) => b.weight - a.weight || (a.kind === 'data' ? -1 : 1);
  const inbound = all.filter(edge => edge.to === stage).sort(rank), outbound = all.filter(edge => edge.from === stage).sort(rank);
  return { part, stage, rev: db.rev(), in: inbound.slice(0, 6), out: outbound.slice(0, 6), moreIn: Math.max(0, inbound.length - 6), moreOut: Math.max(0, outbound.length - 6) };
}
// Trace one step through the part: callers and callees over the call links (up to
// 12 hops each way) plus data hops (writer → reader). One hop per stage (the
// nearest), in reading order; other routes go to alsoVia.
function tracePayload(db: any, part: any, ref: any, links: any = {}) {
  const steps = db.steps(part), stageRows = db.stages(part), stagePos: Map<any, any> = new Map(stageRows.map((stage: any) => [stage.id, stage.position]));
  const byRef = new Map(); for (const step of steps) (byRef.get(step.file + '#' + step.symbol) || byRef.set(step.file + '#' + step.symbol, []).get(step.file + '#' + step.symbol)).push(step);
  const forward = new Map(), backward = new Map(), link = (map: any, a: any, b: any, via: any) => (map.get(a) || map.set(a, []).get(a)).push({ ref: b, via });
  for (const [from, list] of Object.entries<any>(links.links || {})) for (const to of list) { link(forward, from, to, 'calls'); link(backward, to, from, 'calls'); }
  for (const step of steps) if (step.parent) { const ref2 = step.file + '#' + step.symbol; link(forward, step.parent, ref2, 'calls'); link(backward, ref2, step.parent, 'calls'); }
  for (const item of links.data || []) for (const writer of item.writes || []) for (const reader of item.reads || []) { link(forward, writer, reader, 'data'); link(backward, reader, writer, 'data'); }
  const reached: Map<any, any> = new Map([[ref, { hops: 0, via: 'start', side: 0 }]]);
  for (const [graph, side] of [[forward, 1], [backward, -1]] as any[]) {
    const queue: any[] = [[ref, 0]], seen = new Set([ref]);
    while (queue.length) {
      const [current, depth] = queue.shift(); if (depth >= 12) continue;
      for (const next of graph!.get(current) || []) {
        if (seen.has(next.ref)) continue; seen.add(next.ref);
        if (!reached.has(next.ref) || reached.get(next.ref)!.hops > depth + 1) reached.set(next.ref, { hops: depth + 1, via: next.via, side });
        queue.push([next.ref, depth + 1]);
      }
    }
  }
  const candidates = [];
  for (const [target, info] of reached) for (const step of byRef.get(target) || []) candidates.push({ stage: step.stage_id, position: step.position, file: step.file, line: step.line_start, what: step.what || step.symbol, symbol: step.symbol, ref: target, via: info.via, hops: info.hops, side: info.side });
  const best = new Map(), alsoVia = [];
  for (const item of candidates.sort((a, b) => a.hops - b.hops)) { if (!best.has(item.stage)) best.set(item.stage, item); else alsoVia.push(item); }
  const order = (a: any, b: any) => (stagePos.get(a.stage) ?? 0) - (stagePos.get(b.stage) ?? 0) || a.position - b.position;
  return { part, ref, rev: db.rev(), hops: [...best.values()].sort(order), alsoVia: alsoVia.sort(order).slice(0, 20) };
}

// What changed in one part: the pending changes with their stage, summary, commits and
// step diffs (before/after pseudocode). The diffs travel only for the first `full`
// items; the rest come one at a time (changePayload) when opened.
function changeItem(db: any, graph: any, change: any, names: any, withDiff: any) {
  const detail = change.detail || {};
  const line = (step: any) => { const def = graph && stages.defFor(graph, step.file, step.symbol); return def ? def.start || def.line : undefined; };
  // Older records list every step of the changed files: there, the steps whose pseudocode
  // reads the same are left out (the change is not theirs), unless none differs.
  const listed = detail.steps || [], read = (text: any) => String(text || '').trim();
  const differ = detail.codeChecked ? listed : listed.filter((step: any) => read(step.before) !== read(step.after));
  const steps = differ.length ? differ : listed;
  return { id: change.id, stage_id: change.stage_id, stage_name: names.get(change.stage_id) || change.stage_id, summary: change.summary, at: change.at, base_sha: change.base_sha, head_sha: change.head_sha,
    source: detail.source || '', files: detail.files || [], partial: !withDiff,
    steps: steps.map((step: any) => ({ file: step.file, symbol: step.symbol, line: line(step), ...(withDiff ? { before: step.before || '', after: step.after || '' } : {}) })) };
}
function changesPayload(db: any, graph: any, part: any, { full = 3 }: any = {}) {
  const names = new Map(db.stages(part).map((stage: any) => [stage.id, stage.name]));
  const pending = db.changes(part, { status: 'pending' }).sort((a: any, b: any) => a.at < b.at ? 1 : -1);
  // What came in with commits and is not marked seen yet: listed apart, nothing to decide.
  const landed = db.changes(part, { status: 'landed' }).sort((a: any, b: any) => a.at < b.at ? 1 : -1);
  return { part, rev: db.rev(), stages: db.stages(part).length, items: pending.map((change: any, index: any) => changeItem(db, graph, change, names, index < full)),
    landed: landed.map((change: any) => ({ ...changeItem(db, graph, change, names, false), landed: true, why: change.why || '', commits: change.detail?.commits || null })) };
}
function changePayload(db: any, graph: any, part: any, id: any) {
  const change = db.change(id);
  if (!change || change.workflow_id !== part) return { part, id, missing: true, rev: db.rev() };
  return { part, rev: db.rev(), item: changeItem(db, graph, change, new Map(db.stages(part).map((stage: any) => [stage.id, stage.name])), true) };
}

// Where lines of a file sit on the map: the mapped steps they overlap, else the nearest
// step in that file (every step of the file when no lines are given). The plan and the
// local agent's "working" marks use it.
function placesFor(db: any, file: string, from = 0, to = from) {
  const rows = file ? db.all('SELECT workflow_id AS part, stage_id AS stage, position, symbol, line_start, line_end, depth FROM steps WHERE file = ?', file) : [];
  let hits = from ? rows.filter((row: any) => row.line_start && row.line_end && row.line_start <= to && row.line_end >= from) : [];
  if (!hits.length && rows.length) {
    const distance = (row: any) => !from || !row.line_start ? 1e9 : row.line_end < from ? from - row.line_end : row.line_start - to;
    const near = Math.min(...rows.map(distance));
    hits = near < 1e9 ? rows.filter((row: any) => distance(row) === near) : rows;
  }
  const seen = new Set(), places: { part: string; stage: string; position: number; symbol: string }[] = [];
  for (const row of hits) { const key = row.part + '\u0000' + row.stage + '\u0000' + row.position; if (!seen.has(key)) { seen.add(key); places.push({ part: row.part, stage: row.stage, position: row.position, symbol: row.symbol }); } }
  return places;
}

// The current plan (Plan tab or the agent's own plan mode) placed on the map: each plan
// step on the mapped steps whose lines it overlaps (else the nearest step in its file),
// so the bins map can mark what will change. SQLite only; the plan is the panel's.
function planPayload(db: any, plan: any, { busy, error }: any = {}) {
  if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return { rev: db.rev(), plan: null };
  const steps = plan.steps.slice(0, 60).map((step: any) => {
    const file = typeof step.file === 'string' ? step.file : '';
    const from = Number(step.startLine) || 0, to = Number(step.endLine) || from;
    const places = placesFor(db, file, from, to);
    return { id: String(step.id || ''), title: clip(step.title, 140), change: clip(step.change, 700), why: clip(step.why, 300), status: step.status || 'todo', file,
      startLine: from || null, endLine: to || null, ...(step.newFile ? { newFile: true } : {}), places,
      // Your note on the step, and its pseudocode now and as proposed (the Plan tab's Generate pseudocode).
      ...(step.note ? { note: clip(step.note, 2000) } : {}), ...(step.before ? { before: clip(step.before, 6000) } : {}), ...(step.after ? { after: clip(step.after, 6000) } : {}) };
  });
  // From an agent's plan mode: what it decided on its own and why it says so (problems/plan-review.ts).
  const review = plan.review && typeof plan.review === 'object' ? {
    asked: clip(plan.review.asked, 300), model: !!plan.review.model,
    decided: (Array.isArray(plan.review.decided) ? plan.review.decided : []).slice(0, 4).map((item: any) => ({ behaviour: clip(item?.behaviour, 220), asked: clip(item?.asked, 160), line: clip(item?.line, 300), quote: clip(item?.quote, 300) })),
    reasons: (Array.isArray(plan.review.reasons) ? plan.review.reasons : []).slice(0, 3).map((item: any) => ({ line: clip(item?.line, 300), quote: clip(item?.quote, 300) })),
    said: (Array.isArray(plan.review.said) ? plan.review.said : []).slice(0, 3).map((text: any) => clip(text, 300)),
  } : undefined;
  // From an agent's plan mode: whether a model or the rules listed its steps, and what it changes
  // in files that are not on the map.
  const native = plan.native && typeof plan.native === 'object' && ['model', 'rules'].includes(plan.native.steps) ? { stepsBy: plan.native.steps } : {};
  const unmapped = Array.isArray(plan.unmapped) && plan.unmapped.length ? { unmapped: plan.unmapped.slice(0, 12).map((text: any) => clip(text, 200)) } : {};
  return { rev: db.rev(), plan: { id: String(plan.id || ''), goal: clip(plan.goal, 300), summary: clip(plan.summary, 700), origin: plan.origin || '', steps, ...(review ? { review } : {}), ...native, ...unmapped },
    ...(busy?.stage === 'detail' ? { busy: { stage: busy.stage, text: clip(busy.text, 200) } } : {}), ...(error ? { error: clip(error, 400) } : {}) };
}

// Expand all: today's full part payload, only when asked for.
function expandPayload(db: any, graph: any, notes: any, part: any, links: any = {}) {
  return { part, rev: db.rev(), partFlow: system.partFlow(db, graph || { files: {} }, part), partDetail: system.partDetail(db, graph || { files: {} }, notes, part),
    partCalls: links.links, partBuiltFrom: links.builtFrom, partLayers: links.layers, partData: links.data };
}

export {
  placesFor,
  planPayload,
  stepsPayload,
  changesPayload,
  changePayload,
  stageEdges,
  edgesPayload,
  tracePayload,
  herePayload,
  systemPayload,
  stagePayload,
  stepPayload,
  sourcePayload,
  functionPayload,
  functionReferences,
  expandPayload,
  searchRows,
  searchPayload,
  partsPayload,
  healthPayload,
  wiringAssets,
};
