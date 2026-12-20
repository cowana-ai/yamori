// Stage generation: group a workflow's code into 3–7 named stages.
//
// Token rules this module enforces (see docs/stages.md):
// - Cheapest input first: AI notes and definition names. Cached pseudocode
//   outlines only for files whose note is too coarse. Never raw source by
//   default; a refresh falls back to one bounded symbol excerpt only when a
//   changed file has neither current pseudocode nor a current note.
// - Zero-call reads and zero-call reruns: nothing here calls a model unless
//   code behind a stage changed or the user explicitly asked.
// - Deterministic, cache-friendly prompts: fixed instructions and schema
//   first, data sorted by file path and step position, changing parts last.
// - Bounded structured output with hard caps.
import { cachedWalkthrough } from './walkthrough.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR } from '../shared/constants.ts';
import { estimatePrompt } from './budget.ts';
import { branchText, callTree, coverage, treeText } from './callgraph.ts';
import { render } from '../prompts/index.ts';
import project from '../project/graph.cjs';
import { lineDiff } from '../watch/diff.ts';

const STAGE_PROMPT_VERSION = 5;
const LIMITS = { what: 110, detail: 170, details: 4, deepCode: 42000, deepFunctionLines: 70, deepStages: 8, gapStages: 6, treeNodes: 600, minStages: 3, maxStages: 7, name: 40, gist: 240, io: 90, summary: 160, stepsPerStage: 14, files: 30, symbolsPerFile: 40, excerptLines: 60 };

const STAGES_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['stages'],
  properties: {
    stages: { type: 'array', minItems: LIMITS.minStages, maxItems: LIMITS.maxStages, items: {
      type: 'object', additionalProperties: false, required: ['id', 'name', 'gist', 'input', 'output', 'steps'],
      properties: {
        id: { type: 'string', maxLength: 40, description: 'Short lowercase slug, e.g. plan. Reuse a previous id when the stage is the same.' },
        name: { type: 'string', maxLength: LIMITS.name },
        gist: { type: 'string', maxLength: LIMITS.gist },
        input: { type: 'string', maxLength: LIMITS.io },
        output: { type: 'string', maxLength: LIMITS.io },
        steps: { type: 'array', minItems: 1, maxItems: LIMITS.stepsPerStage, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol', 'what'], properties: { file: { type: 'string' }, symbol: { type: 'string' }, what: { type: 'string', maxLength: LIMITS.what, description: 'What this code does, in 3–10 everyday words, no code names.' } } } }
      } } },
    lowConfidence: { type: 'array', maxItems: 10, items: { type: 'string' } }
  }
};
const REFRESH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['name', 'gist', 'input', 'output', 'steps', 'behaviorChanged', 'summary'],
  properties: {
    name: { type: 'string', maxLength: LIMITS.name },
    gist: { type: 'string', maxLength: LIMITS.gist },
    input: { type: 'string', maxLength: LIMITS.io },
    output: { type: 'string', maxLength: LIMITS.io },
    steps: { type: 'array', minItems: 1, maxItems: LIMITS.stepsPerStage, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol', 'what', 'details'], properties: { file: { type: 'string' }, symbol: { type: 'string' }, what: { type: 'string', maxLength: LIMITS.what, description: 'What this code does, in 3–10 everyday words, no code names.' }, details: { type: 'array', maxItems: LIMITS.details, items: { type: 'object', additionalProperties: false, required: ['kind', 'text'], properties: { kind: { type: 'string', enum: ['decides', 'ai', 'asks', 'writes', 'reads', 'loops', 'fallback', 'stops', 'limit', 'other'] }, text: { type: 'string', maxLength: LIMITS.detail } } }, description: 'Key behaviors visible in the code (decides, ai, asks, writes, reads, loops, fallback, stops, limit). Keep the previous ones that still hold.' } } } },
    behaviorChanged: { type: 'boolean' },
    summary: { type: 'string', maxLength: LIMITS.summary, description: 'One plain sentence on how the stage behaves differently, e.g. "Evaluate now retries twice before failing". Empty when behaviorChanged is false.' }
  }
};

const STAGE_RULES = render('stages/stage-rules', { LIMITS_minStages: LIMITS.minStages, LIMITS_maxStages: LIMITS.maxStages, LIMITS_name: LIMITS.name, LIMITS_gist: LIMITS.gist });

const REFRESH_RULES = render('stages/refresh-rules', { LIMITS_summary: LIMITS.summary });

const slug = (text: any) => String(text || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 40) || 'stage';
const byPath = (a: any, b: any) => a < b ? -1 : a > b ? 1 : 0;
const clip = (text: any, max: any) => { const value = String(text || '').replace(/\s+/g, ' ').trim(); return value.length > max ? value.slice(0, max - 1).trimEnd() + '…' : value; };
const parseJson = (raw: any, label: any) => {
  const value = readJson(raw);
  if (value === undefined) throw new Error(label + ' returned incomplete JSON.');
  return value;
};
// The JSON in a reply: the whole reply, a fenced block in it, or the outermost braces.
function readJson(raw: any) {
  const text = String(raw ?? '').trim(), tries = [text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) tries.push(fenced[1]!);
  const open = text.indexOf('{'), close = text.lastIndexOf('}');
  if (open >= 0 && close > open) tries.push(text.slice(open, close + 1));
  for (const item of tries) { try { return JSON.parse(item); } catch { /* Next. */ } }
  return undefined;
}
const STEP_KINDS = new Set(['function', 'method', 'class', 'constant', 'type', 'interface', 'enum', 'block']);

// The symbols a file offers as steps, in source order.
function symbolsOf(file: any) {
  const seen = new Set(), out = [];
  for (const def of [...(file?.defs || []), ...(file?.blocks || [])]) {
    if (!STEP_KINDS.has(def.kind) || seen.has(def.name)) continue;
    seen.add(def.name); out.push(def);
  }
  return out;
}
function defFor(graph: any, file: any, symbol: any) { return symbolsOf(graph.files[file]).find(def => def.name === symbol); }

// --- step code: what decides, on a save, whether a stage's own code changed ---
// A step's code is its definition's lines (trailing spaces ignored), hashed. The baseline
// is recorded when a stage is known to be current (generated, refreshed, its note
// confirmed); a save marks a stage stale only when one of its steps' code differs.
// Blank lines and whole-line comments do not count: a comment edit is not a code change.
const stepHash = (lines: string[]) => crypto.createHash('sha256').update(lines.filter(line => line.trim() && !/^\s*(?:#|\/\/)/.test(line)).map(line => line.trimEnd()).join('\n')).digest('hex').slice(0, 16);
// The code of each symbol in one file, from its index record and its current text.
// DEFS stands for the file's list of definitions: one added or removed may belong to a
// stage that uses the file, so it marks them all.
const DEFS = '\u0000defs';
// codeOf(…)(symbol) is the hash; codeOf(…).source(symbol) the definition's text.
function codeOf(record: any, text: string | undefined) {
  const lines = text?.split('\n');
  const linesOf = (symbol: string) => {
    const def = lines && symbolsOf(record).find(item => item.name === symbol);
    return def ? lines!.slice((def.start || def.line) - 1, def.end || def.line) : undefined;
  };
  const code = (symbol: string): string | undefined => {
    if (symbol === DEFS) return lines && record ? stepHash(symbolsOf(record).map(item => item.name).sort()) : undefined;
    const found = linesOf(symbol);
    return found ? stepHash(found) : undefined;
  };
  return Object.assign(code, { source: (symbol: string) => linesOf(symbol)?.join('\n') });
}
// The project folder a map's database belongs to (<root>/.yamori/yamori.db).
function rootOf(db: any): string | undefined {
  const file = String(db?.file || '');
  return file && file !== ':memory:' && path.basename(path.dirname(file)) === PROJECT_DIR ? path.dirname(path.dirname(file)) : undefined;
}
function readSource(root: string | undefined, file: string) {
  if (!root) return undefined;
  try { return fs.readFileSync(path.join(root, ...file.split('/')), 'utf8'); } catch { return undefined; }
}
// The file's text, only when it is what the graph indexed (its line ranges fit it).
// The graph's hash of a file's text.
const contentHash = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
function indexedSource(root: string | undefined, graph: any, file: string) {
  const text = readSource(root, file);
  return text !== undefined && contentHash(text) === graph?.files?.[file]?.hash ? text : undefined;
}
// A part none of whose stages is stale is current for its files: their hashes move on.
function settleFiles(db: any, workflowId: any) {
  if (db.staleStages(workflowId).length) return 0;
  const root = rootOf(db);
  let moved = 0;
  for (const row of db.files(workflowId)) {
    const text = readSource(root, row.path), hash = text === undefined ? undefined : contentHash(text);
    if (hash && hash !== row.hash) { db.setFileHash(workflowId, row.path, hash); moved++; }
  }
  return moved;
}
// Record the current code of a stage's steps (or every stage of a workflow) as current.
function recordStepCode(db: any, graph: any, workflowId: any, stageId?: any) {
  const root = rootOf(db), codes = new Map<string, ReturnType<typeof codeOf>>();
  for (const step of db.steps(workflowId, ...(stageId === undefined ? [] : [stageId]))) {
    if (!codes.has(step.file)) codes.set(step.file, codeOf(graph?.files?.[step.file], indexedSource(root, graph, step.file)));
    const code = codes.get(step.file)!, hash = code(step.symbol);
    if (hash !== undefined) db.setStepCode(workflowId, step.file, step.symbol, hash, code.source(step.symbol));
  }
  for (const [file, code] of codes) { const defs = code(DEFS); if (defs !== undefined) db.setStepCode(workflowId, file, DEFS, defs); }
}
// Maps made before step code: steps with no baseline whose file is unchanged since the
// map last saw it (its recorded hash still matches) get today's code as their baseline.
function backfillStepCode(db: any, graph: any) {
  const root = rootOf(db);
  if (!root || db.readOnly) return 0;
  let added = 0;
  for (const row of db.all('SELECT workflow_id, path, hash FROM files')) {
    if (graph?.files?.[row.path]?.hash !== row.hash) continue;
    const steps = db.all('SELECT stage_id, symbol FROM steps WHERE workflow_id = ? AND file = ?', row.workflow_id, row.path).filter((step: any) => db.stepCode(row.workflow_id, row.path, step.symbol) === undefined);
    if (!steps.length && db.stepCode(row.workflow_id, row.path, DEFS) !== undefined) continue;
    const code = codeOf(graph.files[row.path], indexedSource(root, graph, row.path));
    const defs = code(DEFS);
    if (defs !== undefined && db.stepCode(row.workflow_id, row.path, DEFS) === undefined) db.setStepCode(row.workflow_id, row.path, DEFS, defs);
    for (const step of steps) {
      if (db.stage(row.workflow_id, step.stage_id)?.stale) continue;
      const hash = code(step.symbol);
      if (hash !== undefined) { db.setStepCode(row.workflow_id, row.path, step.symbol, hash, code.source(step.symbol)); added++; }
    }
  }
  return added;
}

// Pseudocode for one symbol from the per-file cache, without any model call.
// With the file's text, current per block: an edit elsewhere in the file leaves it current.
function pseudocodeFor(graph: any, explanations: any, file: any, symbol: any, text?: string) {
  const def = defFor(graph, file, symbol), saved = explanations?.[file];
  if (!def) return undefined;
  const focused = cachedWalkthrough(saved?.walkthroughs, symbol, def.owner || undefined,
    def.start || def.line, def.end || def.line, graph.files[file]?.hash, text);
  if (focused) return { text: focused.pseudocode, current: true, startLine: focused.startLine, endLine: focused.endLine };
  const view = saved?.logic || saved?.overview;
  if (!view?.sections) return undefined;
  const whole = view.hash === graph.files[file]?.hash;
  const blocks = !whole && text !== undefined ? project.blockFreshness(view, text) : undefined;
  const sections = view.sections
    .map((section: any, index: number) => blocks ? { ...section, startLine: blocks[index]!.startLine, endLine: blocks[index]!.endLine, fresh: blocks[index]!.fresh } : { ...section, fresh: whole })
    .filter((section: any) => section.startLine <= (def.end || def.line) && section.endLine >= def.line);
  if (!sections.length) return undefined;
  return { text: sections.map((section: any) => '## ' + section.title + '\n' + section.pseudocode).join('\n\n'), current: sections.every((section: any) => section.fresh), startLine: sections[0].startLine, endLine: sections.at(-1).endLine };
}

// Which files a workflow covers: the entry file and what it reaches, nearest first.
function workflowFiles(graph: any, entryFile: any, limit = LIMITS.files) {
  if (!graph.files[entryFile]) throw new Error(`"${entryFile}" is not in the project map.`);
  const out = new Map();
  for (const edge of graph.edges || []) { if (!out.has(edge.from)) out.set(edge.from, []); out.get(edge.from).push(edge.to); }
  const depth = new Map([[entryFile, 0]]), queue = [entryFile];
  while (queue.length) {
    const current = queue.shift();
    for (const next of (out.get(current) || []).slice().sort(byPath)) {
      if (depth.has(next) || !graph.files[next] || graph.files[next].test) continue;
      depth.set(next, depth.get(current)! + 1); queue.push(next);
    }
  }
  return [...depth.keys()].sort((a, b) => depth.get(a)! - depth.get(b)! || (graph.files[b].rank || 0) - (graph.files[a].rank || 0) || byPath(a, b)).slice(0, limit).sort(byPath);
}

// A note is too coarse when it is missing or outdated, or when one note has
// to stand for many definitions (the file likely spans several stages).
function coarse(graph: any, notes: any, file: any) {
  const note = notes?.files?.[file], info = graph.files[file];
  if (!note?.purpose || note.hash !== info.hash) return true;
  return symbolsOf(info).length > 8;
}

// Everything the clustering prompt sees, sorted for stable prompt caching.
function stageInput(graph: any, notes: any, explanations: any, files: any, lowConfidence = []) {
  const escalate: Set<any> = new Set(lowConfidence);
  let escalated = 0;
  const items = files.slice().sort(byPath).map((file: any) => {
    const info = graph.files[file], note = notes?.files?.[file];
    const symbols = symbolsOf(info).slice(0, LIMITS.symbolsPerFile);
    const item: any = { file, purpose: note?.purpose || '', role: note?.role || '', symbols: symbols.map(def => def.name) };
    if (escalate.has(file) || coarse(graph, notes, file)) {
      const view = explanations?.[file]?.logic || explanations?.[file]?.overview;
      if (view?.sections?.length) {
        escalated++;
        item.outline = view.sections.slice(0, 30).map((section: any) => ({ block: clip(section.title, 80), symbols: symbols.filter(def => def.line >= section.startLine && def.line <= section.endLine).map(def => def.name), steps: clip(section.pseudocode.split('\n').filter((line: any) => line.trim() && !/^\s*#/.test(line)).slice(0, 4).join(' / '), 240) }));
      }
    }
    return item;
  });
  return { items, escalated, coarseFiles: files.filter((file: any) => coarse(graph, notes, file)).length };
}

function stagesPrompt({ items, entryFile, entrySymbol, previous }: any) {
  // Stable prefix first: rules, schema and the file data sorted by path.
  return render('stages/stages', { STAGE_RULES, schema_json: JSON.stringify(STAGES_SCHEMA), files_json: JSON.stringify(items), entry_json: JSON.stringify({ file: entryFile, symbol: entrySymbol }), previousStages: previous?.length ? 'PREVIOUS STAGES: ' + JSON.stringify(previous.map((stage: any) => ({ id: stage.id, name: stage.name, pinned: !!stage.pinned }))) + '\n' : '' });
}

// Keep only steps that name a real symbol of a workflow file; give each a line range.
// Behaviors as { kind, text }; older maps and models gave plain text.
function typedDetails(list: any) {
  return (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? { kind: 'other', text: clip(item, LIMITS.detail) } : item && { kind: BEHAVIOR_KINDS.includes(item.kind) ? item.kind : 'other', text: clip(item.text, LIMITS.detail) })
    .filter(item => item?.text).slice(0, LIMITS.details);
}
function resolveSteps(graph: any, files: any, steps: any, taken = new Set()) {
  const allowed = new Set(files), out = [];
  for (const step of steps || []) {
    if (!allowed.has(step?.file)) continue;
    const def = defFor(graph, step.file, step.symbol), key = step.file + '#' + step.symbol;
    if (!def || taken.has(key)) continue;
    taken.add(key);
    const details = typedDetails(step.details);
    out.push({ file: step.file, symbol: step.symbol, line_start: def.start || def.line, line_end: def.end || def.line, what: clip(step.what, LIMITS.what) || null, details });
    if (out.length >= LIMITS.stepsPerStage) break;
  }
  return out;
}

function parseStages(raw: any, graph: any, files: any, { previous = [], pinnedSteps = new Set() }: any = {}) {
  const value = parseJson(raw, 'The stage mapper');
  if (!Array.isArray(value?.stages)) throw new Error('The stage mapper returned no stages.');
  const pinned = new Set(previous.filter((stage: any) => stage.pinned).map((stage: any) => stage.id));
  const ids = new Set(pinned), taken = new Set(pinnedSteps), stages: any = [];
  for (const stage of value.stages.slice(0, Math.max(LIMITS.maxStages, LIMITS.deepStages))) {
    // A pinned stage keeps its content; the model only gives its place.
    if (pinned.has(stage?.id) && !stages.some((item: any) => item.id === stage.id)) { stages.push({ id: stage.id, pinnedPlace: true }); continue; }
    const steps = resolveSteps(graph, files, stage.steps, taken);
    if (!steps.length || !String(stage.name || '').trim()) continue;
    let id = slug(stage.id || stage.name), n = 2;
    while (ids.has(id)) id = slug(stage.id || stage.name).slice(0, 36) + '-' + n++;
    ids.add(id);
    stages.push({ id, name: clip(stage.name, LIMITS.name), gist: clip(stage.gist, LIMITS.gist), input: clip(stage.input, LIMITS.io), output: clip(stage.output, LIMITS.io), steps });
  }
  if (!stages.some((stage: any) => !stage.pinnedPlace)) throw new Error('The stage mapper returned no stage that matches the code.');
  const lowConfidence = (Array.isArray(value.lowConfidence) ? value.lowConfidence : []).filter((file: any) => files.includes(file));
  return { stages, lowConfidence };
}

// What generation is about to cost, before anything is sent.
function estimateWorkflow({ graph, notes, explanations, entryFile, entrySymbol, files, provider, model }: any) {
  const chosen = files || workflowFiles(graph, entryFile);
  const input = stageInput(graph, notes, explanations, chosen);
  const prompt = stagesPrompt({ items: input.items, entryFile, entrySymbol });
  const missingNotes = chosen.filter((file: any) => !notes?.files?.[file]?.purpose || notes.files[file].hash !== graph.files[file].hash);
  return { files: chosen, missingNotes, escalated: input.escalated, tokens: estimatePrompt(prompt, provider, model) };
}

const versionKey = (id: any) => 'workflow:' + id + ':version';
const currentVersion = (model: any) => STAGE_PROMPT_VERSION + '|' + (model || '');

// Has the code under a workflow changed since generation? Pure lookups.
function workflowStatus(db: any, graph: any, id: any, model?: any) {
  const workflow = db.workflow(id);
  if (!workflow) return { exists: false };
  const changedFiles = db.files(id).filter((file: any) => graph.files[file.path]?.hash !== file.hash).map((file: any) => file.path);
  const version = db.meta(versionKey(id));
  return { exists: true, changedFiles, stale: db.staleStages(id).length, outdated: !!version && model !== undefined && version !== currentVersion(model) };
}

/**
 * Generate (or reuse) the stages of a workflow.
 * request({ prompt, schema, tier }) → { raw, usage, model }
 * Returns { workflow, stages, calls }.
 */
async function generateWorkflow({ db, graph, notes, explanations, entryFile, entrySymbol, id, files, request, run, provider, model, headSha, force = false, signal, readText, scope, part, onProgress }: any) {
  const workflowId = id || slug(entrySymbol || entryFile.split('/').at(-1).replace(/\.[^.]+$/, ''));
  const status = workflowStatus(db, graph, workflowId, model);
  // Rerunning with no code change costs nothing.
  if (status.exists && !force && !status.changedFiles.length && !status.stale) return { workflowId, stages: db.stages(workflowId), calls: 0, reused: true, outdated: status.outdated };
  // Some files changed: regenerate the delta, not the workflow.
  if (status.exists && !force) {
    for (const file of status.changedFiles) db.markStaleForFile(file);
    const result = await refreshStale({ db, graph, notes, explanations, workflowId, request, run, provider, model, headSha, signal });
    return { workflowId, stages: db.stages(workflowId), calls: result.calls, refreshed: result.refreshed, skipped: result.skipped };
  }
  if (readText) return generateDeep({ db, graph, explanations, entryFile, entrySymbol, workflowId, request, run, provider, model, headSha, signal, readText, scope, part, onProgress });
  const chosen = files?.length ? files.filter((file: any) => graph.files[file]) : workflowFiles(graph, entryFile);
  if (!chosen.includes(entryFile)) chosen.push(entryFile);
  const previous = db.stages(workflowId);
  const pinnedSteps = new Set(previous.filter((stage: any) => stage.pinned).flatMap((stage: any) => db.steps(workflowId, stage.id).map((step: any) => step.file + '#' + step.symbol)));
  const input = stageInput(graph, notes, explanations, chosen);
  const prompt = stagesPrompt({ items: input.items, entryFile, entrySymbol, previous });
  const estimate = run.estimate(estimatePrompt(prompt, provider, model));
  if (signal?.aborted) throw new Error('Cancelled.');
  // `about`: what this call works on, for whoever shows the work (the map's geckos).
  const response = await request({ prompt, schema: STAGES_SCHEMA, tier: 'cheap', signal, about: { kind: 'plan', workflowId, files: chosen.slice(0, 8) } });
  run.log({ model: response.model || model, usage: response.usage, workflowId, estimate, note: `generate · ${chosen.length} files · ${input.escalated} via pseudocode outline`, trigger: 'stages.generate' });
  const parsed = parseStages(response.raw, graph, chosen, { previous, pinnedSteps });
  db.transaction(() => {
    db.upsertWorkflow({ id: workflowId, entry_file: entryFile, entry_symbol: entrySymbol || '', base_sha: headSha || null });
    db.replaceStages(workflowId, parsed.stages);
    db.setFiles(workflowId, chosen.map((file: any) => [file, graph.files[file].hash]));
    recordStepCode(db, graph, workflowId);
    // The review baseline starts at what the founder sees now.
    for (const stage of parsed.stages) for (const step of stage.steps || []) db.setSnapshot(workflowId, step.file, step.symbol, pseudocodeFor(graph, explanations, step.file, step.symbol)?.text ?? null);
    db.setMeta(versionKey(workflowId), currentVersion(model));
    db.setMeta('fallback:' + workflowId, JSON.stringify({ files: chosen.length, escalated: input.escalated, lowConfidence: parsed.lowConfidence.length, at: new Date().toISOString() }));
  });
  return { workflowId, stages: db.stages(workflowId), calls: 1, escalated: input.escalated, lowConfidence: parsed.lowConfidence };
}

// --- deep mapping: the part's call tree, docs and code ---
const DEEP_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['stages'],
  properties: { stages: { type: 'array', minItems: LIMITS.minStages, maxItems: LIMITS.deepStages, items: {
    type: 'object', additionalProperties: false, required: ['id', 'name', 'gist', 'input', 'output', 'steps'],
    properties: {
      id: { type: 'string', maxLength: 40 }, name: { type: 'string', maxLength: LIMITS.name }, gist: { type: 'string', maxLength: LIMITS.gist },
      input: { type: 'string', maxLength: LIMITS.io }, output: { type: 'string', maxLength: LIMITS.io },
      steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol', 'what', 'details'], properties: {
        file: { type: 'string' }, symbol: { type: 'string' }, what: { type: 'string', maxLength: LIMITS.what },
        details: { type: 'array', maxItems: LIMITS.details, items: { type: 'string', maxLength: LIMITS.detail } } } } } } } } }
};
const DEEP_RULES = render('stages/deep-rules', { LIMITS_minStages: LIMITS.minStages, LIMITS_deepStages: LIMITS.deepStages, LIMITS_details: LIMITS.details });

// The material the deep mapper reads, bounded: docs, the call tree, then code in call order.
function deepInput({ graph, explanations, tree, texts, docs = '' }: any) {
  let budget = LIMITS.deepCode;
  const code = [];
  for (const node of tree.nodes) {
    if (budget <= 0) break;
    if (node.kind === 'class' || node.end - node.line < 2) continue;
    const pseudo = pseudocodeFor(graph, explanations, node.file, node.symbol);
    let text;
    if (pseudo?.current) text = 'PSEUDOCODE:\n' + pseudo.text;
    else {
      const lines = (texts.get(node.file) || '').split('\n').slice(node.line - 1, Math.min(node.end, node.line - 1 + LIMITS.deepFunctionLines));
      text = lines.join('\n') + (node.end - node.line + 1 > LIMITS.deepFunctionLines ? '\n… (' + (node.end - node.line + 1 - LIMITS.deepFunctionLines) + ' more lines)' : '');
    }
    text = text.slice(0, Math.min(budget, 6000));
    budget -= text.length;
    code.push('### ' + node.symbol + ' (' + node.file + ':' + node.line + ')\n' + text);
  }
  return { tree: treeText(tree), code: code.join('\n\n'), docs: String(docs || '').slice(0, 6000), functions: tree.nodes.length, coded: code.length };
}
function deepPrompt({ input, entryFile, entrySymbol, previous, part }: any) {
  return render('stages/deep', { DEEP_RULES, schema_json: JSON.stringify(DEEP_SCHEMA), partLine: part ? 'PART: ' + JSON.stringify(part) + '\n' : '', docs: input.docs || '(none)', entrySymbol_json: JSON.stringify(entrySymbol), entryFile_json: JSON.stringify(entryFile), tree: input.tree, code: input.code, previousStages: previous?.length ? 'PREVIOUS STAGES: ' + JSON.stringify(previous.map((stage: any) => ({ id: stage.id, name: stage.name, pinned: !!stage.pinned }))) + '\n' : '' });
}
// The docs of a part: README-like files in its folder or the nearest folder above.
function partDocs(graph: any, entryFile: any, readText: any) {
  const dirs = [];
  for (let dir = entryFile.split('/').slice(0, -1).join('/'); ; dir = dir.split('/').slice(0, -1).join('/')) { dirs.push(dir); if (!dir) break; }
  const candidates = dirs.slice(0, 4).flatMap(dir => Object.keys(graph.files).filter(file => (dir ? file.startsWith(dir + '/') : !file.includes('/')) && file.split('/').length === (dir ? dir.split('/').length + 1 : 1) && /^readme(\.|$)/i.test(file.split('/').at(-1)!)));
  return candidates[0] ? Promise.resolve(readText(candidates[0])).then(text => 'README ' + candidates[0] + ':\n' + String(text || '').slice(0, 6000)).catch(() => '') : Promise.resolve('');
}

// --- finding where workflows start (no model call) ---
const ORCHESTRATOR = /^(main|run|start|serve|app|cli|handler|handle|execute|loop|pipeline|workflow|agent|orchestrate|activate|lambda_handler|create_app)$|(^run_|_loop$|agent|pipeline|workflow|orchestrat)/i;
// Rank functions that start a workflow: in entry files (and the most central
// files), the function that calls the most names from other project files,
// is called from module-level code, or is named like an orchestrator.
function suggestEntries(graph: any, { texts = new Map(), limit = 5 }: any = {}) {
  const outgoing = new Map();
  for (const edge of graph.edges || []) { if (!outgoing.has(edge.from)) outgoing.set(edge.from, new Set()); for (const name of edge.names || []) outgoing.get(edge.from).add(name); }
  const ranked = Object.entries(graph.files).filter(([, file]: any) => !file.test && !file.contextFile).sort(([a, fa]: any, [b, fb]: any) => (fb.rank || 0) - (fa.rank || 0) || byPath(a, b));
  const candidates = [...new Set([...(graph.entries || []), ...Object.entries(graph.files).filter(([, file]: any) => file.entry && !file.test).map(([rel]) => rel), ...(graph.readingPath || []).slice(0, 4).map((step: any) => step.id), ...ranked.slice(0, 4).map(([rel]) => rel)])]
    .filter(rel => graph.files[rel] && !graph.files[rel].test);
  const out = [];
  for (const file of candidates) {
    const defs = symbolsOf(graph.files[file]).filter(def => ['function', 'method'].includes(def.kind));
    if (!defs.length) continue;
    const lines = texts.get(file)?.split('\n'), imported = outgoing.get(file) || new Set();
    const reach = workflowFiles(graph, file).length;
    const inside = (line: any) => defs.some(def => line >= (def.start || def.line) && line <= (def.end || def.line));
    const moduleText = lines ? lines.filter((_: any, index: any) => !inside(index + 1)).join('\n') : '';
    const bodies = new Map(defs.map(def => [def, lines ? lines.slice((def.start || def.line) - 1, def.end || def.line).join('\n') : '']));
    const uses = (name: any) => new RegExp('\\b' + name.replace(/[$]/g, '\\$') + '\\b');
    const direct = new Map(defs.map(def => [def, [...imported].filter(name => uses(name).test(bodies.get(def)))]));
    const callees = new Map(defs.map(def => [def, defs.filter(other => other !== def && new RegExp('\\b' + other.name + '\\s*\\(').test(bodies.get(def)))]));
    const called = new Set([...callees.values()].flat());
    let best;
    for (const def of defs) {
      // Everything this function reaches through the file's own functions.
      const seen = new Set([def]), queue = [def], calls = new Set();
      while (queue.length) { const current = queue.shift(); direct.get(current)!.forEach(name => calls.add(name)); for (const next of callees.get(current)!) if (!seen.has(next)) { seen.add(next); queue.push(next); } }
      const fromModule = !!moduleText && new RegExp('\\b' + def.name + '\\s*\\(').test(moduleText);
      const root = !called.has(def);
      const score = Math.min(calls.size, 12) * 3 + Math.min(seen.size - 1, 6) + (root ? 5 : 0) + (fromModule ? 4 : 0) + (ORCHESTRATOR.test(def.name) ? 4 : 0) + (graph.files[file].entry || (graph.entries || []).includes(file) ? 2 : 0);
      if (!best || score > best.score) best = { file, symbol: def.name, line: def.start || def.line, score, calls: direct.get(def)!.length ? direct.get(def) : [...calls], fromModule };
    }
    if (!best) continue;
    const why = [graph.files[file].entry || (graph.entries || []).includes(file) ? 'entry point' : 'central file', best.calls!.length ? 'calls ' + best.calls!.slice(0, 4).join(', ') + (best.calls!.length > 4 ? '…' : '') : '', 'reaches ' + reach + ' file' + (reach === 1 ? '' : 's')].filter(Boolean).join(' · ');
    out.push({ file, symbol: best.symbol, line: best.line, files: reach, score: best.score + Math.min(reach, 40) * 0.75, why });
  }
  out.sort((a, b) => b.score - a.score || b.files - a.files || byPath(a.file, b.file));
  // Weak candidates (a leaf helper file) are noise next to a real entry point.
  const kept: any = [];
  for (const item of out) {
    if (kept.length && (item.files < 2 || item.score < out[0]!.score * 0.35)) continue;
    // A helper file inside a better workflow is a part of it, not a separate start.
    const isEntry = graph.files[item.file].entry || (graph.entries || []).includes(item.file);
    if (!isEntry && kept.some((better: any) => workflowFiles(graph, better.file).includes(item.file))) continue;
    kept.push(item);
  }
  return kept.slice(0, limit);
}

// The deep map of one part, as a small team of cheap calls:
// 1. a planner reads the call tree and docs (no code) and decides the stages
//    and which functions belong to each;
// 2. step writers, one per stage and in parallel, read only that stage's code
//    and say what each function does and the details that matter;
// 3. what a function does is cached against its code, so a remap or update
//    reuses every unchanged function without a call.
// A small part (a short script) may have fewer functions than the usual minimum of stages.
const planSchema = (functions: any) => ({ ...PLAN_SCHEMA, properties: { stages: { ...PLAN_SCHEMA.properties.stages, minItems: Math.max(1, Math.min(LIMITS.minStages, functions)) } } });
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['stages'],
  properties: { stages: { type: 'array', minItems: LIMITS.minStages, maxItems: LIMITS.deepStages, items: {
    type: 'object', additionalProperties: false, required: ['id', 'name', 'gist', 'input', 'output', 'steps'],
    properties: {
      id: { type: 'string', maxLength: 40 }, name: { type: 'string', maxLength: LIMITS.name }, gist: { type: 'string', maxLength: LIMITS.gist },
      input: { type: 'string', maxLength: LIMITS.io }, output: { type: 'string', maxLength: LIMITS.io },
      steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol'], properties: { file: { type: 'string' }, symbol: { type: 'string' } } } } } } } }
};
const PLAN_RULES = render('stages/plan-rules', { LIMITS_minStages: LIMITS.minStages, LIMITS_deepStages: LIMITS.deepStages });
// The gap planner: places the branches the plan left out, in existing or new stages.
const GAPS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['placements'],
  properties: { placements: { type: 'array', maxItems: 24, items: {
    type: 'object', additionalProperties: false, required: ['stage', 'name', 'gist', 'input', 'output', 'after', 'steps'],
    properties: {
      stage: { type: 'string', maxLength: 40 }, name: { type: 'string', maxLength: LIMITS.name }, gist: { type: 'string', maxLength: LIMITS.gist },
      input: { type: 'string', maxLength: LIMITS.io }, output: { type: 'string', maxLength: LIMITS.io }, after: { type: 'string', maxLength: 40 },
      steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol'], properties: { file: { type: 'string' }, symbol: { type: 'string' } } } } } } } }
};
const stepRefs = (stagesList: any) => stagesList.flatMap((stage: any) => (stage.steps || []).map((step: any) => step.file + '#' + step.symbol));
// How much of the code the part's entry reaches is on its map (no AI), as stored with it.
function partCoverage(tree: any, stagesList: any) {
  const value = coverage(tree, stepRefs(stagesList), trivial);
  return { percent: value.percent, functions: value.functions, covered: value.covered, files: value.files, coveredFiles: value.coveredFiles,
    gaps: value.gaps.slice(0, 12).map((gap: any) => ({ file: gap.file, symbol: gap.symbol, line: gap.line, size: gap.size })), at: new Date().toISOString() };
}
// Coverage for a part already on the map (no AI): measured again only when its files or
// steps changed since (sig), so a map made before coverage existed gets one too.
async function measureCoverage({ db, graph, workflowId, readText }: any) {
  const workflow = db.workflow(workflowId);
  if (!workflow?.entry_file || !graph?.files?.[workflow.entry_file]) return undefined;
  const files = [...new Set([...db.files(workflowId).map((row: any) => row.path), ...workflowFiles(graph, workflow.entry_file, 80), workflow.entry_file])]
    .filter((file: any) => graph.files[file] && !graph.files[file].test && !graph.files[file].contextFile).sort();
  const steps = db.steps(workflowId), sig = codeHash(files.map((file: any) => file + ':' + graph.files[file].hash).join('|') + '#' + steps.map((step: any) => step.file + '#' + step.symbol).sort().join('|'));
  try { const saved = JSON.parse(db.meta('coverage:' + workflowId) || 'null'); if (saved?.sig === sig) return saved; } catch { /* Measured again. */ }
  const texts = new Map();
  for (const file of files) { try { texts.set(file, await readText(file)); } catch { /* Unreadable: left out. */ } }
  const tree = callTree(graph, texts, files, workflow.entry_file, workflow.entry_symbol, { maxNodes: LIMITS.treeNodes });
  if (!tree.nodes.length) return undefined;
  const value = { ...partCoverage(tree, [{ steps }]), sig };
  db.setMeta('coverage:' + workflowId, JSON.stringify(value));
  return value;
}
// What the plan left out: one more cheap call places every missing branch in a stage,
// existing or new (at most LIMITS.gapStages new ones).
async function fillGaps({ tree, gaps, stagesList, graph, files, part, request, run, provider, model, workflowId, signal }: any) {
  const listed = gaps.slice(0, 16);
  const prompt = render('stages/plan-gaps', { PLAN_RULES, schema_json: JSON.stringify(GAPS_SCHEMA), partLine: part ? 'PART: ' + JSON.stringify(part) + '\n' : '', maxNew: String(LIMITS.gapStages),
    stages: stagesList.filter((stage: any) => !stage.pinnedPlace).map((stage: any) => '- ' + stage.id + ': ' + stage.name + ' — ' + (stage.gist || '') + '\n  steps: ' + (stage.steps || []).map((step: any) => step.symbol).join(', ')).join('\n'),
    missing: listed.map((gap: any) => branchText(tree, gap.id, 12)).join('\n') });
  const estimate = run.estimate(estimatePrompt(prompt, provider, model));
  if (signal?.aborted) throw new Error('Cancelled.');
  const answer = await request({ prompt, schema: GAPS_SCHEMA, tier: 'cheap', signal, about: { kind: 'gaps', workflowId, part: part?.name, files: [...new Set(listed.map((gap: any) => tree.nodes.find((node: any) => node.id === gap.id)?.file).filter(Boolean))].slice(0, 8) } });
  run.log({ model: answer.model || model, usage: answer.usage, workflowId, estimate, note: `plan gaps · ${listed.length} branches`, trigger: 'stages.plan' });
  const value = parseJson(answer.raw, 'The gap planner');
  const taken = new Set(stepRefs(stagesList)), ids = new Set(stagesList.map((stage: any) => stage.id));
  let made = 0;
  for (const place of Array.isArray(value?.placements) ? value.placements : []) {
    const steps = resolveSteps(graph, files, place.steps, taken);
    if (!steps.length) continue;
    const existing = stagesList.find((stage: any) => stage.id === place.stage && !stage.pinnedPlace);
    const fallback = () => [...stagesList].reverse().find((stage: any) => !stage.pinnedPlace);
    if (existing || made >= LIMITS.gapStages || !String(place.name || '').trim()) { (existing || fallback())?.steps.push(...steps); continue; }
    let id = slug(place.stage || place.name), n = 2;
    while (ids.has(id)) id = slug(place.stage || place.name).slice(0, 36) + '-' + n++;
    ids.add(id); made++;
    const stage = { id, name: clip(place.name, LIMITS.name), gist: clip(place.gist, LIMITS.gist), input: clip(place.input, LIMITS.io), output: clip(place.output, LIMITS.io), steps };
    const at = stagesList.findIndex((item: any) => item.id === place.after);
    stagesList.splice(at >= 0 ? at + 1 : stagesList.length, 0, stage);
  }
  return { calls: 1, made };
}
const BEHAVIOR_KINDS = ['decides', 'ai', 'asks', 'writes', 'reads', 'loops', 'fallback', 'stops', 'limit', 'other'];
const STEPS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['steps'],
  properties: { steps: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: false, required: ['file', 'symbol', 'what', 'details'], properties: {
    file: { type: 'string' }, symbol: { type: 'string' }, what: { type: 'string', maxLength: LIMITS.what },
    details: { type: 'array', maxItems: LIMITS.details, items: { type: 'object', additionalProperties: false, required: ['kind', 'text'], properties: {
      kind: { type: 'string', enum: BEHAVIOR_KINDS }, text: { type: 'string', maxLength: LIMITS.detail } } } } } } } }
};
const STEPS_RULES = render('stages/steps-rules', { LIMITS_details: LIMITS.details });
const MAX_PER_WRITER = 10, WRITERS = 4;
const bodyOf = (texts: any, file: any, def: any) => (texts.get(file) || '').split('\n').slice((def.start || def.line) - 1, def.end || def.line).join('\n');
const codeHash = (text: any) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

function planPrompt({ tree, docs, entryFile, entrySymbol, previous, part, functions = LIMITS.minStages }: any) {
  return render('stages/plan', { PLAN_RULES, schema_json: JSON.stringify(planSchema(functions)), partLine: part ? 'PART: ' + JSON.stringify(part) + '\n' : '', docs: docs || '(none)', entrySymbol_json: JSON.stringify(entrySymbol), entryFile_json: JSON.stringify(entryFile), tree, previousStages: previous?.length ? 'PREVIOUS STAGES: ' + JSON.stringify(previous.map((stage: any) => ({ id: stage.id, name: stage.name, pinned: !!stage.pinned }))) + '\n' : '' });
}
function stepsPrompt({ part, stage, items }: any) {
  return render('stages/steps', { STEPS_RULES, schema_json: JSON.stringify(STEPS_SCHEMA), partLine: part ? 'PART: ' + JSON.stringify(part) + '\n' : '', stage_json: JSON.stringify({ name: stage.name, does: stage.gist }), functions: items.map((item: any) => '### ' + item.symbol + ' (' + item.file + ':' + item.line + ')\n' + item.code).join('\n\n') });
}
// The code a step writer reads for one function: saved pseudocode when current, else bounded source.
function stepCode(graph: any, explanations: any, texts: any, file: any, def: any) {
  const pseudo = pseudocodeFor(graph, explanations, file, def.name);
  if (pseudo?.current) return 'PSEUDOCODE:\n' + pseudo.text.slice(0, 5000);
  const lines = bodyOf(texts, file, def).split('\n');
  return lines.slice(0, LIMITS.deepFunctionLines).join('\n') + (lines.length > LIMITS.deepFunctionLines ? '\n… (' + (lines.length - LIMITS.deepFunctionLines) + ' more lines)' : '');
}
const SUB_DEPTH = 2, MAX_STAGE_STEPS = 40;
const PLUMBING = /(^|_)(log|logger|logging|trace|tracer|track|telemetry|metrics?|opik)(_|$)|^(is_\w+_enabled|update_thread_id|initialize_thread_id|configure_\w+|get_settings|settings|__\w+__|to_dict|from_dict|model_dump|validate_\w+|read_file_safe)$/i;
// Helper folders (utils, config, settings…) are plumbing when they show up inside a step.
const HELPER_DIRS = /(^|\/)(utils?|config|configs|settings|logging|helpers?|common|tracing)\//i;
const trivial = (node: any) => node.kind === 'class' || node.end - node.line < 2 || PLUMBING.test(node.symbol) || /(_kwargs|_client|_configs?)$|^ainvoke$/.test(node.symbol) || HELPER_DIRS.test(node.file);
// A step that only passes through to one function (an MCP tool registered as a
// thin wrapper, a command handler) is replaced by the function that does the work.
function unwrap(stagesList: any, tree: any, graph: any) {
  const byKey = new Map(tree.nodes.map((node: any) => [node.file + '#' + node.symbol, node]));
  const byId = new Map(tree.nodes.map((node: any) => [node.id, node]));
  const taken = new Set(stagesList.flatMap((stage: any) => (stage.steps || []).map((step: any) => step.file + '#' + step.symbol)));
  for (const stage of stagesList) {
    if (!stage.steps) continue;
    const out: any = [];
    for (const step of stage.steps) {
      let node: any = byKey.get(step.file + '#' + step.symbol), via;
      for (let hop = 0; node && hop < 3; hop++) {
        const real = node.calls.map((key: any) => byId.get(key)).filter((child: any) => child && !trivial(child));
        if (node.kind === 'block' || node.end - node.line > 40 || real.length !== 1) break;
        const next = real[0], key = next.file + '#' + next.symbol;
        // Already a step elsewhere: keep this one as it is rather than empty a stage.
        if (taken.has(key) && key !== step.file + '#' + step.symbol) break;
        via ||= node.symbol; node = next;
      }
      const key = node.file + '#' + node.symbol;
      if (via) { taken.add(key); out.push({ ...step, file: node.file, symbol: node.symbol, line_start: node.line, line_end: node.end, via }); }
      else out.push(step);
    }
    stage.steps = out.filter((step: any, index: any) => out.findIndex((other: any) => other.file === step.file && other.symbol === step.symbol) === index);
  }
  void graph;
}
function addSubSteps(stagesList: any, tree: any) {
  const byKey = new Map(tree.nodes.map((node: any) => [node.file + '#' + node.symbol, node]));
  const byId = new Map(tree.nodes.map((node: any) => [node.id, node]));
  const owned = new Set(stagesList.flatMap((stage: any) => (stage.steps || []).map((step: any) => step.file + '#' + step.symbol)));
  for (const stage of stagesList) {
    if (!stage.steps) continue;
    const out = [];
    for (const step of stage.steps) {
      out.push({ ...step, depth: 0 });
      const walk = (node: any, depth: any, parent: any) => {
        if (depth > SUB_DEPTH) return;
        for (const key of node.calls) {
          const child: any = byId.get(key);
          if (!child || trivial(child)) continue;
          const id = child.file + '#' + child.symbol;
          if (owned.has(id) || out.length >= MAX_STAGE_STEPS) continue;
          owned.add(id);
          out.push({ file: child.file, symbol: child.symbol, line_start: child.line, line_end: child.end, what: null, details: [], depth, parent });
          walk(child, depth + 1, id);
        }
      };
      const node = byKey.get(step.file + '#' + step.symbol);
      if (node) walk(node, 1, step.file + '#' + step.symbol);
    }
    stage.steps = out;
  }
}
async function pool(items: any, size: any, work: any) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) await work(items[next++]); }));
}

async function generateDeep({ db, graph, explanations, entryFile, entrySymbol, workflowId, request, run, provider, model, headSha, signal, readText, scope, part, onProgress }: any) {
  const say = (text: string) => { try { onProgress?.(text); } catch { /* Progress is best effort. */ } };
  const files = [...new Set([...(scope || []), ...workflowFiles(graph, entryFile, 80), entryFile])].filter(file => graph.files[file] && !graph.files[file].test && !graph.files[file].contextFile);
  const texts = new Map();
  for (const file of files) { try { texts.set(file, await readText(file)); } catch { /* Unreadable: left out. */ } }
  // The whole reach of the entry (the planner reads it as text, every branch its share of lines).
  const tree = callTree(graph, texts, files, entryFile, entrySymbol, { maxNodes: LIMITS.treeNodes });
  if (!tree.nodes.length) throw new Error(`Could not find ${entrySymbol} in ${entryFile}.`);
  const treeFiles = [...new Set(tree.nodes.map(node => node.file))];
  const previous = db.stages(workflowId);
  const pinnedSteps = new Set(previous.filter((stage: any) => stage.pinned).flatMap((stage: any) => db.steps(workflowId, stage.id).map((step: any) => step.file + '#' + step.symbol)));
  // 1. The planner: structure from the call tree and docs only.
  say(`Planning the stages from ${tree.nodes.length} functions…`);
  const prompt = planPrompt({ tree: treeText(tree), docs: await partDocs(graph, entryFile, readText), entryFile, entrySymbol, previous, part, functions: tree.nodes.length });
  const estimate = run.estimate(estimatePrompt(prompt, provider, model));
  if (signal?.aborted) throw new Error('Cancelled.');
  const planned = await request({ prompt, schema: planSchema(tree.nodes.length), tier: 'cheap', signal, about: { kind: 'plan', workflowId, part: part?.name, files: treeFiles.slice(0, 8) } });
  run.log({ model: planned.model || model, usage: planned.usage, workflowId, estimate, note: `plan · ${tree.nodes.length} functions`, trigger: 'stages.plan' });
  const parsed = parseStages(planned.raw, graph, treeFiles, { previous, pinnedSteps });
  // 1a. Coverage, without AI: branches of the code the plan left out are placed in one more call.
  const gaps = coverage(tree, [...stepRefs(parsed.stages), ...pinnedSteps], trivial).gaps;
  if (gaps.length) say(`Placing ${Math.min(gaps.length, 16)} parts of the code the plan left out…`);
  const filled = gaps.length ? await fillGaps({ tree, gaps, stagesList: parsed.stages, graph, files: treeFiles, part, request, run, provider, model, workflowId, signal }).catch((error: any) => { if (signal?.aborted) throw error; return { calls: 1, made: 0 }; }) : { calls: 0, made: 0 };
  // 1b. Sub-steps, without AI: what each step calls, from the call tree, so the
  // functions inside a step (a ranking helper, a judge, a retry) are on the map too.
  // The planner decides structure only; step writers (or the cache) describe every step.
  for (const stage of parsed.stages) for (const step of stage.steps || []) { step.what = null; step.details = []; }
  unwrap(parsed.stages, tree, graph);
  addSubSteps(parsed.stages, tree);
  // 2. Step writers, in parallel, for functions whose code has no saved description.
  say(`Describing the steps of ${parsed.stages.length} stages…`);
  const written = await describeSteps({ db, graph, explanations, texts, stagesList: parsed.stages, part, request, run, provider, model, workflowId, signal });
  const calls = 1 + filled.calls + written.calls, failed = written.failed, reused = written.reused, jobs = { length: written.writers };
  if (signal?.aborted) throw new Error('Cancelled.');
  db.transaction(() => {
    db.upsertWorkflow({ id: workflowId, entry_file: entryFile, entry_symbol: entrySymbol || '', base_sha: headSha || null });
    db.replaceStages(workflowId, parsed.stages);
    db.setFiles(workflowId, treeFiles.map(file => [file, graph.files[file].hash]));
    recordStepCode(db, graph, workflowId);
    for (const stage of parsed.stages) for (const step of stage.steps || []) db.setSnapshot(workflowId, step.file, step.symbol, pseudocodeFor(graph, explanations, step.file, step.symbol)?.text ?? null);
    db.setMeta(versionKey(workflowId), currentVersion(model));
    db.setMeta('coverage:' + workflowId, JSON.stringify(partCoverage(tree, [...parsed.stages, ...db.stages(workflowId).filter((stage: any) => stage.pinned).map((stage: any) => ({ steps: db.steps(workflowId, stage.id) }))])));
    db.setMeta('fallback:' + workflowId, JSON.stringify({ files: treeFiles.length, functions: tree.nodes.length, writers: jobs.length, reused, failed, deep: true, at: new Date().toISOString() }));
  });
  return { workflowId, stages: db.stages(workflowId), calls, deep: true, functions: tree.nodes.length, reused, failed };
}
// Step writers for every step without a description: cached descriptions first,
// then one cheap call per stage (10 functions at a time), in parallel.
async function describeSteps({ db, graph, explanations, texts, stagesList, part, request, run, provider, model, workflowId, signal }: any) {
  const jobs = [];
  let reused = 0;
  for (const stage of stagesList) {
    const missing = [];
    for (const step of stage.steps || []) {
      const def = defFor(graph, step.file, step.symbol);
      if (!def) continue;
      step.hash = codeHash(bodyOf(texts, step.file, def));
      const saved = db.functionNote(step.file, step.symbol, step.hash);
      if (saved) { step.what = saved.what; step.details = saved.details; reused++; continue; }
      missing.push({ step, file: step.file, symbol: step.symbol, line: def.start || def.line, code: stepCode(graph, explanations, texts, step.file, def) });
    }
    for (let i = 0; i < missing.length; i += MAX_PER_WRITER) jobs.push({ stage, items: missing.slice(i, i + MAX_PER_WRITER) });
  }
  let calls = 0;
  const failed: any = [];
  await pool(jobs, WRITERS, async (job: any) => {
    if (signal?.aborted) return;
    const prompt = stepsPrompt({ part, stage: job.stage, items: job.items });
    try {
      const estimate = run.estimate(estimatePrompt(prompt, provider, model));
      const response = await request({ prompt, schema: STEPS_SCHEMA, tier: 'cheap', signal,
        about: { kind: 'steps', workflowId, part: part?.name, stageId: job.stage.id, stage: job.stage.name, files: [...new Set(job.items.map((item: any) => item.file))], symbols: job.items.map((item: any) => item.symbol).slice(0, 6) } });
      calls++;
      run.log({ model: response.model || model, usage: response.usage, workflowId, stageId: job.stage.id, estimate, note: `steps · ${job.items.length} functions`, trigger: 'stages.steps' });
      const value = parseJson(response.raw, 'The step writer');
      const replies = (value.steps || []).filter((entry: any) => entry && typeof entry === 'object'), used = new Set();
      const loose = (text: any) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const pick = (item: any, test: any) => { const found = replies.find((entry: any) => !used.has(entry) && test(entry, loose(item.symbol))); if (found) used.add(found); return found; };
      const matches = new Map();
      // Exact names first, then loosely (script blocks have long names the writer may shorten).
      for (const item of job.items) { const found = pick(item, (entry: any) => entry.file === item.file && entry.symbol === item.symbol) || pick(item, (entry: any) => entry.symbol === item.symbol); if (found) matches.set(item, found); }
      for (const item of job.items) if (!matches.has(item)) { const found = pick(item, (entry: any, want: any) => (!entry.file || entry.file === item.file) && want.length >= 6 && (loose(entry.symbol) === want || (loose(entry.symbol).length >= 10 && (want.startsWith(loose(entry.symbol)) || loose(entry.symbol).startsWith(want))))); if (found) matches.set(item, found); }
      // Still unmatched: the writer renamed it; take its remaining answers for the same file, in order.
      for (const item of job.items) if (!matches.has(item)) { const found = pick(item, (entry: any) => entry.file === item.file); if (found) matches.set(item, found); }
      for (const item of job.items) {
        const found = matches.get(item);
        if (!found) continue;
        item.step.what = clip(found.what, LIMITS.what) || null;
        item.step.details = typedDetails(found.details);
        db.setFunctionNote(item.file, item.symbol, item.step.hash, { what: item.step.what, details: item.step.details });
      }
    } catch (error: any) { failed.push(job.stage.name + ': ' + error.message); }
  });
  // A wrapper's name stays as a note, so the tool or command name is still findable.
  for (const stage of stagesList) for (const step of stage.steps || []) if (step.via && step.what && !(step.details || []).some((item: any) => item.text.startsWith('Started as '))) step.details = [...(step.details || []).slice(0, LIMITS.details - 1), { kind: 'other', text: 'Started as ' + step.via }];
  return { calls, failed, reused, writers: jobs.length };
}
// Describe the steps a part still has no description for (a writer was refused or failed). No re-planning.
async function describeMissing({ db, graph, explanations, workflowId, request, run, provider, model, readText, signal, part }: any) {
  const stagesList = db.stages(workflowId).map((stage: any) => ({ ...stage, steps: db.steps(workflowId, stage.id) }));
  const files = [...new Set(stagesList.flatMap((stage: any) => stage.steps.filter((step: any) => !step.what).map((step: any) => step.file)))];
  if (!files.length) return { calls: 0, failed: [], described: 0 };
  const texts = new Map();
  for (const file of files) { try { texts.set(file, await readText(file)); } catch { /* Left undescribed. */ } }
  const missing = stagesList.map((stage: any) => ({ ...stage, steps: stage.steps.filter((step: any) => !step.what && texts.has(step.file)) })).filter((stage: any) => stage.steps.length);
  const result = await describeSteps({ db, graph, explanations, texts, stagesList: missing, part, request, run, provider, model, workflowId, signal });
  db.transaction(() => {
    for (const stage of stagesList) {
      const done = missing.find((item: any) => item.id === stage.id);
      if (!done) continue;
      db.setSteps(workflowId, stage.id, stage.steps.map((step: any) => done.steps.find((item: any) => item.position === step.position) || step));
    }
  });
  return { calls: result.calls, failed: result.failed, described: missing.reduce((sum: any, stage: any) => sum + stage.steps.filter((step: any) => step.what).length, 0) };
}
// What a deep map of one part sends, estimated locally: the plan plus the step writers.
function estimateDeep({ graph, explanations, entryFile, entrySymbol, texts, scope, provider, model }: any) {
  const files = [...new Set([...(scope || []), ...workflowFiles(graph, entryFile, 80), entryFile])].filter(file => texts.has(file));
  const tree = callTree(graph, texts, files, entryFile, entrySymbol);
  const plan = estimatePrompt(planPrompt({ tree: treeText(tree), entryFile, entrySymbol }), provider, model);
  const code = deepInput({ graph, explanations, tree, texts }).code;
  return plan + estimatePrompt(STEPS_RULES + code, provider, model) + 6 * 1500;
}

// --- incremental updates ---

// A saved file: compare hashes and mark only the stages that use it. Pure IO. With the
// file's code (codeOf), only a stage one of whose own steps' code changed is marked; a
// part none of whose stages changed is current for this file again (its hash moves on).
// A step with no recorded code yet counts as changed.
function fileChanged(db: any, file: any, hash: any, code?: (symbol: string) => string | undefined) {
  const workflows = db.all('SELECT workflow_id, hash FROM files WHERE path = ?', file);
  if (!workflows.some((row: any) => row.hash !== hash)) return [];
  if (!code) {
    db.markStaleForFile(file);
    return db.stagesUsingFile(file).filter((stage: any) => stage.stale && !stage.pinned);
  }
  db.transaction(() => {
    const defs = code(DEFS);
    for (const stage of db.stagesUsingFile(file)) {
      if (stage.pinned || stage.stale) continue;
      const steps = db.steps(stage.workflow_id, stage.id).filter((step: any) => step.file === file);
      const listed = db.stepCode(stage.workflow_id, file, DEFS);
      const moved = (listed !== undefined && defs !== listed) || steps.some((step: any) => {
        const was = db.stepCode(stage.workflow_id, file, step.symbol);
        return was === undefined || code(step.symbol) !== was;
      });
      if (moved) db.updateStage(stage.workflow_id, stage.id, { stale: true });
    }
    const stale = db.stagesUsingFile(file).filter((stage: any) => stage.stale);
    for (const row of workflows)
      if (row.hash !== hash && hash !== 'removed' && !stale.some((stage: any) => stage.workflow_id === row.workflow_id)) db.setFileHash(row.workflow_id, file, hash);
  });
  return db.stagesUsingFile(file).filter((stage: any) => stage.stale && !stage.pinned);
}

const stageJson = (stage: any) => ({ name: stage.name, gist: stage.gist, input: stage.input, output: stage.output });
const stepsJson = (steps: any) => steps.map((step: any) => ({ file: step.file, symbol: step.symbol, depth: step.depth || 0, what: step.what || '', details: step.details || [] }));
function refreshPrompt({ stage, steps, changed }: any) {
  return render('stages/refresh', { REFRESH_RULES, schema_json: JSON.stringify(REFRESH_SCHEMA), stage_json: JSON.stringify(stageJson(stage)), steps_json: JSON.stringify(stepsJson(steps)), changed_json: JSON.stringify(changed) });
}
// Several stale stages of one part in one call: one result per stage id.
const REFRESH_MANY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['stages'],
  properties: { stages: { type: 'array', minItems: 1, maxItems: 12, items: { ...REFRESH_SCHEMA, required: ['id', ...REFRESH_SCHEMA.required], properties: { id: { type: 'string' }, ...REFRESH_SCHEMA.properties } } } }
};
function refreshManyPrompt(items: any[]) {
  return render('stages/refresh-many', { REFRESH_RULES, schema_json: JSON.stringify(REFRESH_MANY_SCHEMA), stages_json: JSON.stringify(items.map((item: any) => ({ id: item.stage.id, stage: stageJson(item.stage), steps: stepsJson(item.steps), changed: item.data }))) });
}

// What changed behind one stale stage, for the model: per changed file, each step's
// pseudocode before and now. A step whose pseudocode is not current gets its changed lines
// (the function at the map's base commit against now), else a bounded source excerpt.
async function refreshInput({ db, graph, notes, explanations, workflowId, stageId, readExcerpt, readBefore, readText, changedFiles }: any) {
  const stage = db.stage(workflowId, stageId);
  if (!stage) throw new Error('No such stage.');
  const steps = db.steps(workflowId, stageId), known = new Map(db.files(workflowId).map((file: any) => [file.path, file.hash]));
  const changedSet = new Set(changedFiles || steps.map((step: any) => step.file).filter((file: any) => known.get(file) !== graph.files[file]?.hash));
  const changed: any = [...changedSet].sort(byPath);
  let sourceFallback = 0;
  const data = [], unchanged = new Set<string>();
  for (const file of changed) {
    const info = graph.files[file];
    if (!info) { data.push({ file, removed: true, steps: steps.filter((step: any) => step.file === file).map((step: any) => ({ symbol: step.symbol, before: db.snapshot(workflowId, file, step.symbol) || '', after: '(file removed)' })) }); continue; }
    const note = notes?.files?.[file];
    const text = readText?.(file), current = codeOf(info, text);
    const entry: any = { file, ...(note?.purpose && note.hash === info.hash ? { purpose: note.purpose } : {}), symbols: symbolsOf(info).slice(0, LIMITS.symbolsPerFile).map(def => def.name), steps: [] };
    for (const step of steps.filter((item: any) => item.file === file).sort((a: any, b: any) => a.position - b.position)) {
      const after = pseudocodeFor(graph, explanations, file, step.symbol, text);
      let afterText = after?.current ? after.text : undefined;
      if (afterText === undefined && !defFor(graph, file, step.symbol)) afterText = '(symbol removed)';
      // Only the lines that changed: far smaller than the function, and exactly the change.
      const was = afterText === undefined ? db.stepCodeText(workflowId, file, step.symbol) : undefined, now = was === undefined ? undefined : current.source(step.symbol);
      if (was !== undefined && now !== undefined) {
        const lines = lineDiff(was, now);
        afterText = lines.length ? 'CHANGED LINES (- before, + now):\n' + lines.slice(0, LIMITS.excerptLines).join('\n') : '(code unchanged)';
      }
      if (afterText === undefined && entry.purpose === undefined && readExcerpt) {
        const def = defFor(graph, file, step.symbol);
        const excerpt = await readExcerpt(file, def.start || def.line, Math.min(def.end || def.line, (def.start || def.line) + LIMITS.excerptLines));
        if (excerpt) { afterText = 'SOURCE EXCERPT:\n' + excerpt; sourceFallback++; }
      }
      // No recorded pseudocode baseline: compare like with like, the function at the map's base commit.
      let before = db.snapshot(workflowId, file, step.symbol);
      if (!before && afterText?.startsWith('SOURCE EXCERPT:') && readBefore) { const old = await readBefore(file, step.symbol).catch(() => undefined); if (old) before = 'SOURCE EXCERPT:\n' + old; }
      entry.steps.push({ symbol: step.symbol, before: before || '(not recorded)', after: afterText ?? '(pseudocode not current; judge from the note)' });
    }
    for (const symbol of sameCode(db, graph, workflowId, file, steps.filter((item: any) => item.file === file), current)) unchanged.add(file + '#' + symbol);
    data.push(entry);
  }
  return { stage, steps, changedSet, changed, data, sourceFallback, unchanged };
}
// The steps of one file whose own code did not change since the map last read it (a step
// with no recorded code counts as changed). A class or other step holding steps of its
// own counts only for its lines outside the nested steps that changed: a change inside
// one method belongs to that method, not to its class too.
function sameCode(db: any, graph: any, workflowId: any, file: any, fileSteps: any[], current: ReturnType<typeof codeOf>) {
  const moved = new Map<string, boolean>();
  for (const step of fileSteps) {
    const was = db.stepCode(workflowId, file, step.symbol), now = current(step.symbol);
    moved.set(step.symbol, !was || !now || was !== now);
  }
  const span = (symbol: string) => { const def = defFor(graph, file, symbol); return def ? [def.start || def.line, def.end || def.line] : undefined; };
  for (const step of fileSteps) {
    const outer = span(step.symbol);
    if (!moved.get(step.symbol) || !outer) continue;
    const nested = fileSteps.filter((other: any) => {
      const inner = other.symbol !== step.symbol && moved.get(other.symbol) ? span(other.symbol) : undefined;
      return !!inner && inner[0] >= outer[0] && inner[1] <= outer[1] && (inner[0] > outer[0] || inner[1] < outer[1]);
    });
    if (!nested.length) continue;
    let was = db.stepCodeText(workflowId, file, step.symbol), now = current.source(step.symbol);
    for (const other of nested) {
      const oldText = db.stepCodeText(workflowId, file, other.symbol), newText = current.source(other.symbol);
      if (was === undefined || now === undefined || oldText === undefined || newText === undefined) { was = undefined; break; }
      was = was.replace(oldText, ''); now = now.replace(newText, '');
    }
    if (was !== undefined && now !== undefined && stepHash(was.split('\n')) === stepHash(now.split('\n'))) moved.set(step.symbol, false);
  }
  return [...moved].filter(([, changed]) => !changed).map(([symbol]) => symbol);
}
// One stage's answer, written: text, steps, a pending change when behaviour changed (else
// the baseline moves), file hashes once no other stale stage needs them, step code.
function applyRefresh({ db, graph, explanations, workflowId, stageId, headSha, readText }: any, input: any, value: any) {
  const { stage, steps, changedSet, changed, data, unchanged } = input;
  // Steps outside the changed files keep their place; steps in other stages stay there.
  const workflowFileList = db.files(workflowId).map((file: any) => file.path);
  const otherSteps = new Set(db.steps(workflowId).filter((step: any) => step.stage_id !== stageId).map((step: any) => step.file + '#' + step.symbol));
  let nextSteps = resolveSteps(graph, workflowFileList, (value.steps || []).filter((step: any) => changedSet.has(step.file) || steps.some((old: any) => old.file === step.file && old.symbol === step.symbol)), otherSteps);
  if (!nextSteps.length) nextSteps = resolveSteps(graph, workflowFileList, steps);
  // Keep each step's place in the nesting; a new function goes after the step that calls it, or at the top level.
  const old: Map<any, any> = new Map(steps.map((step: any) => [step.file + '#' + step.symbol, step]));
  nextSteps = nextSteps.map(step => ({ ...step, depth: old.get(step.file + '#' + step.symbol)?.depth || 0, parent: old.get(step.file + '#' + step.symbol)?.parent || null }));
  const fromCode = (text: any) => text.startsWith('SOURCE EXCERPT:') || text.startsWith('CHANGED LINES') || text === '(code unchanged)' || text.startsWith('(pseudocode not current');
  const pseudoOnly = (text: any) => text.startsWith('SOURCE EXCERPT:') || text === '(not recorded)' ? '' : text;
  const all = data.flatMap((entry: any) => entry.steps.map((step: any) => ({ file: entry.file, symbol: step.symbol, before: pseudoOnly(step.before), after: fromCode(step.after) ? pseudocodeFor(graph, explanations, entry.file, step.symbol, readText?.(entry.file))?.text || '' : step.after })));
  // A change is recorded on the steps whose own code changed (codeChecked: older records
  // listed every step of the changed files); the others' baseline moves on now.
  const same = (step: any) => !!unchanged?.has(step.file + '#' + step.symbol);
  const detail = { files: changed, codeChecked: true, steps: all.filter((step: any) => !same(step)) };
  let changeId;
  db.transaction(() => {
    db.updateStage(workflowId, stageId, { name: clip(value.name || stage.name, LIMITS.name), gist: clip(value.gist || stage.gist, LIMITS.gist), input: clip(value.input || stage.input, LIMITS.io), output: clip(value.output || stage.output, LIMITS.io), stale: false });
    db.setSteps(workflowId, stageId, nextSteps);
    if (value.behaviorChanged && String(value.summary || '').trim()) {
      changeId = db.addChange({ workflow_id: workflowId, stage_id: stageId, summary: clip(value.summary, LIMITS.summary), base_sha: db.workflow(workflowId)?.base_sha || null, head_sha: headSha || null, detail });
      for (const step of all) if (same(step)) db.setSnapshot(workflowId, step.file, step.symbol, step.after || null);
    } else {
      // No behavior change: move the baseline forward silently.
      for (const step of all) db.setSnapshot(workflowId, step.file, step.symbol, step.after || null);
    }
    // A file's hash moves forward once no other stale stage still needs it.
    const stillStale = new Set(db.steps(workflowId).filter((step: any) => db.stage(workflowId, step.stage_id)?.stale).map((step: any) => step.file));
    for (const file of changed) if (!stillStale.has(file) && graph.files[file]) db.setFileHash(workflowId, file, graph.files[file].hash);
    recordStepCode(db, graph, workflowId, stageId);
  });
  return { changeId, behaviorChanged: !!value.behaviorChanged };
}
const refreshNote = (changed: any[], sourceFallback: number, stages = 1) => 'refresh · ' + (stages > 1 ? stages + ' stages · ' : '') + changed.length + ' changed file' + (changed.length === 1 ? '' : 's') + (sourceFallback ? ' · ' + sourceFallback + ' source excerpt' : '');

// Re-cluster one stale stage from its own steps and the changed files' notes.
async function refreshStage(options: any) {
  const { db, workflowId, stageId, request, run, provider, model, signal } = options;
  const stage = db.stage(workflowId, stageId);
  if (!stage) throw new Error('No such stage.');
  if (stage.pinned) { db.updateStage(workflowId, stageId, { stale: false }); return { calls: 0, pinned: true }; }
  const input = await refreshInput(options);
  if (!input.changed.length) { db.updateStage(workflowId, stageId, { stale: false }); return { calls: 0 }; }
  const prompt = refreshPrompt({ stage, steps: input.steps, changed: input.data });
  const estimate = run.estimate(estimatePrompt(prompt, provider, model));
  if (signal?.aborted) throw new Error('Cancelled.');
  const response = await request({ prompt, schema: REFRESH_SCHEMA, tier: 'cheap', signal });
  run.log({ model: response.model || model, usage: response.usage, workflowId, stageId, estimate, note: refreshNote(input.changed, input.sourceFallback), trigger: 'stages.refresh' });
  const value = parseJson(response.raw, 'The stage mapper');
  return { calls: 1, ...applyRefresh(options, input, value), sourceFallback: input.sourceFallback };
}

// Refresh every stale stage of a workflow: one cheap call for all of them (up to 6 per
// call); a stage the answer leaves out gets a call of its own.
async function refreshStale(options: any) {
  const { db, workflowId, graph, request, run, provider, model, signal } = options;
  const stale = db.staleStages(workflowId).map((row: any) => row.id);
  // Decide changed files for every stage before any hash moves forward.
  const known: any = new Map(db.files(workflowId).map((file: any) => [file.path, file.hash]));
  const plan = stale.map((stageId: any) => ({ stageId, changedFiles: [...new Set(db.steps(workflowId, stageId).map((step: any) => step.file).filter((file: any) => known.get(file) !== graph.files[file]?.hash))] }));
  let calls = 0; const refreshed: any[] = [], skipped: any[] = [];
  const work: any[] = [];
  for (const item of plan) {
    const stage = db.stage(workflowId, item.stageId);
    if (!stage) continue;
    if (stage.pinned) { db.updateStage(workflowId, item.stageId, { stale: false }); refreshed.push({ stageId: item.stageId, calls: 0, pinned: true }); continue; }
    const input = await refreshInput({ ...options, stageId: item.stageId, changedFiles: item.changedFiles });
    if (!input.changed.length) { db.updateStage(workflowId, item.stageId, { stale: false }); refreshed.push({ stageId: item.stageId, calls: 0 }); continue; }
    work.push({ stageId: item.stageId, input });
  }
  const single = async (item: any) => {
    try {
      const result = await refreshStage({ ...options, stageId: item.stageId, changedFiles: item.input.changed });
      calls += result.calls; refreshed.push({ stageId: item.stageId, ...result });
    } catch (error: any) { skipped.push({ stageId: item.stageId, reason: error.message }); }
  };
  for (let at = 0; at < work.length; at += 6) {
    if (signal?.aborted) break;
    const batch = work.slice(at, at + 6);
    if (batch.length === 1) { await single(batch[0]); continue; }
    let answers: any[] = [];
    try {
      const prompt = refreshManyPrompt(batch.map((item: any) => ({ stage: item.input.stage, steps: item.input.steps, data: item.input.data })));
      const estimate = run.estimate(estimatePrompt(prompt, provider, model));
      if (signal?.aborted) break;
      const response = await request({ prompt, schema: REFRESH_MANY_SCHEMA, tier: 'cheap', signal });
      calls++;
      const files = [...new Set(batch.flatMap((item: any) => item.input.changed))];
      run.log({ model: response.model || model, usage: response.usage, workflowId, estimate, note: refreshNote(files, batch.reduce((n: number, item: any) => n + item.input.sourceFallback, 0), batch.length), trigger: 'stages.refresh' });
      answers = parseJson(response.raw, 'The stage mapper')?.stages || [];
    } catch (error: any) {
      if (signal?.aborted) break;
      answers = [];
    }
    for (const item of batch) {
      const value = answers.find((answer: any) => answer?.id === item.stageId);
      if (!value) { await single(item); continue; }
      try { refreshed.push({ stageId: item.stageId, calls: 0, ...applyRefresh({ ...options, stageId: item.stageId }, item.input, value) }); }
      catch (error: any) { skipped.push({ stageId: item.stageId, reason: error.message }); }
    }
  }
  // Files no stage uses any more simply move forward.
  const used = new Set(db.steps(workflowId).map((step: any) => step.file));
  if (!db.staleStages(workflowId).length) for (const [file] of known) if (!used.has(file) && graph.files[file]) db.setFileHash(workflowId, file, graph.files[file].hash);
  return { calls, refreshed, skipped };
}

// --- founder overrides (persist and survive regeneration) ---
// A step's description, written by hand: it stays when Yamori updates or remaps the part.
// Empty text hands the step back to Yamori (its next update writes it again).
function describeStep(db: any, workflowId: any, ref: { file: string; symbol: string }, what: any, by = 'founder') {
  const steps = db.steps(workflowId).filter((step: any) => step.file === ref.file && step.symbol === ref.symbol);
  if (!steps.length) throw new Error('No such step in this part.');
  const clean = clip(what, LIMITS.gist);
  db.setStepText(workflowId, ref.file, ref.symbol, clean, by);
  return { steps, what: clean };
}
function renameStage(db: any, workflowId: any, stageId: any, name: any) {
  const clean = clip(name, LIMITS.name);
  if (!clean) throw new Error('Give the stage a name.');
  db.updateStage(workflowId, stageId, { name: clean, pinned: true, stale: false });
}
function pinStage(db: any, workflowId: any, stageId: any, pinned = true) { db.updateStage(workflowId, stageId, { pinned, ...(pinned ? { stale: false } : {}) }); }
function moveStep(db: any, workflowId: any, { from, position, to, newName }: any) {
  return db.transaction(() => {
    const source = db.steps(workflowId, from), step = source.find((item: any) => item.position === position);
    if (!step) throw new Error('No such step.');
    let target = to;
    if (!target) {
      const stages = db.stages(workflowId), base = slug(newName || step.symbol);
      target = base; let n = 2;
      while (stages.some((stage: any) => stage.id === target)) target = base.slice(0, 36) + '-' + n++;
      const after = stages.find((stage: any) => stage.id === from).position;
      db.insertStage(workflowId, { id: target, name: clip(newName || step.symbol, LIMITS.name), gist: '', input: '', output: '', position: after + 0.5, pinned: true, steps: [] });
      db.reorder(workflowId, db.stages(workflowId).map((stage: any) => stage.id));
    }
    db.setSteps(workflowId, from, source.filter((item: any) => item !== step));
    db.setSteps(workflowId, target, [...db.steps(workflowId, target), step]);
    db.updateStage(workflowId, from, { pinned: true, stale: false });
    db.updateStage(workflowId, target, { pinned: true, stale: false });
    if (!db.steps(workflowId, from).length) db.deleteStage(workflowId, from);
    return target;
  });
}
function mergeStages(db: any, workflowId: any, keep: any, absorb: any) {
  db.transaction(() => {
    const a = db.stage(workflowId, keep), b = db.stage(workflowId, absorb);
    if (!a || !b || keep === absorb) throw new Error('Pick two different stages to merge.');
    const [first, second] = a.position <= b.position ? [keep, absorb] : [absorb, keep];
    db.setSteps(workflowId, keep, [...db.steps(workflowId, first), ...db.steps(workflowId, second)]);
    db.updateStage(workflowId, keep, { pinned: true, stale: false, gist: [a.gist, b.gist].filter(Boolean).join(' ').slice(0, LIMITS.gist), input: db.stage(workflowId, first).input, output: db.stage(workflowId, second).output });
    db.deleteStage(workflowId, absorb);
  });
}

// --- zero-call reads ---
function stageView(db: any, graph: any, explanations: any, workflowId: any, stageId: any) {
  const stage = db.stage(workflowId, stageId);
  if (!stage) return undefined;
  const steps = db.steps(workflowId, stageId).map((step: any) => {
    const def = defFor(graph, step.file, step.symbol), pseudo = pseudocodeFor(graph, explanations, step.file, step.symbol);
    return { ...step, line_start: def ? def.start || def.line : step.line_start, line_end: def ? def.end || def.line : step.line_end, missing: !def, pseudocode: pseudo?.text, pseudocodeCurrent: !!pseudo?.current };
  });
  const pending = db.changes(workflowId, { status: 'pending', stageId });
  return { ...stage, steps, files: [...new Set(steps.map((step: any) => step.file))], pending: pending.length, landed: db.landedCount(workflowId, stageId) };
}
function workflowView(db: any, graph: any, workflowId: any) {
  const workflow = db.workflow(workflowId);
  if (!workflow) return undefined;
  const since = workflow.reviewed_at;
  const stages = db.stages(workflowId).map((stage: any) => {
    const steps = db.steps(workflowId, stage.id), changes = db.changes(workflowId, { stageId: stage.id, ...(since ? { since } : {}) });
    return { ...stage, steps: steps.length, files: [...new Set(steps.map((step: any) => step.file))], plus: changes.filter((change: any) => change.status !== 'rejected').length, pending: changes.filter((change: any) => change.status === 'pending').length, landed: db.landedCount(workflowId, stage.id) };
  });
  return { ...workflow, stages, pending: db.pendingCount(workflowId), landed: db.landedCount(workflowId) };
}

export {
  readJson,
  planSchema,
  unwrap,
  describeMissing,
  describeSteps,
  addSubSteps,
  typedDetails,
  BEHAVIOR_KINDS,
  suggestEntries,
  generateDeep,
  estimateDeep,
  deepInput,
  deepPrompt,
  DEEP_SCHEMA,
  PLAN_SCHEMA,
  STEPS_SCHEMA,
  planPrompt,
  stepsPrompt,
  codeHash,
  STAGE_PROMPT_VERSION,
  LIMITS,
  STAGES_SCHEMA,
  REFRESH_SCHEMA,
  slug,
  symbolsOf,
  DEFS,
  pseudocodeFor,
  measureCoverage,
  workflowFiles,
  coarse,
  stageInput,
  stagesPrompt,
  refreshPrompt,
  parseStages,
  estimateWorkflow,
  workflowStatus,
  generateWorkflow,
  fileChanged,
  codeOf,
  contentHash,
  settleFiles,
  recordStepCode,
  backfillStepCode,
  refreshStage,
  refreshStale,
  renameStage,
  describeStep,
  pinStage,
  moveStep,
  mergeStages,
  stageView,
  workflowView,
  versionKey,
  currentVersion,
  defFor,
};
