'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, closeStageDb, dbPath, StageDb } = require('../src/stages/db.ts');
const { createRun } = require('../src/stages/budget.ts');
const stages = require('../src/stages/generate.ts');
const mapApi = require('../src/stages/map-api.ts');

const skip = !available() && 'node:sqlite is not available in this runtime';
const FIXTURE = path.join(__dirname, 'fixtures', 'agent-repo');
const STAGES = { stages: [
  { id: 'plan', name: 'Plan', gist: 'Turn the goal into steps.', input: 'user goal', output: 'steps', steps: [{ file: 'agent/planner.py', symbol: 'plan' }] },
  { id: 'act', name: 'Act', gist: 'Run each step.', input: 'steps', output: 'results', steps: [{ file: 'agent/actor.py', symbol: 'act' }, { file: 'agent/actor.py', symbol: 'run_step' }] },
  { id: 'evaluate', name: 'Evaluate result', gist: 'Score.', input: 'results', output: 'verdict', steps: [{ file: 'agent/evaluator.py', symbol: 'evaluate' }] }] };

async function mapped() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-map-')), root = path.join(temp, 'repo');
  fs.cpSync(FIXTURE, root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const db = openStageDb(dbPath(root));
  await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: 'main.py', entrySymbol: 'run_agent', request: async () => ({ raw: JSON.stringify(STAGES), usage: { input: 1, output: 1 } }), run: createRun(db), provider: 'claude', model: 'm' });
  return { root, db, graph, cleanup() { closeStageDb(dbPath(root)); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } };
}

test('map/system: the parts and one part\'s stage cards, small', { skip }, async () => {
  const ctx = await mapped();
  try {
    const payload = mapApi.systemPayload(ctx.db, 'run-agent');
    assert.equal(payload.part, 'run-agent');
    assert.deepEqual(payload.stages.map(card => [card.position, card.name, card.steps, card.fileCount]), [[0, 'Plan', 1, 1], [1, 'Act', 2, 1], [2, 'Evaluate result', 1, 1]]);
    assert.deepEqual(payload.stages[1].files, ['agent/actor.py']);
    assert.ok(Number.isInteger(payload.rev));
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 20 * 1024, 'map/system stays under 20 KB');
    assert.equal(mapApi.systemPayload(ctx.db, 'nope').part, 'run-agent', 'an unknown part falls back to the first');
  } finally { ctx.cleanup(); }
});

test('map/stage: one stage\'s steps with code places and behaviour kinds; map/step: one step up close', { skip }, async () => {
  const ctx = await mapped();
  try {
    const stage = mapApi.stagePayload(ctx.db, ctx.graph, {}, 'run-agent', 'act', 'Keep retries low.');
    assert.deepEqual(stage.steps.map(step => [step.position, step.symbol, step.file, step.missing]), [[0, 'act', 'agent/actor.py', false], [1, 'run_step', 'agent/actor.py', false]]);
    assert.ok(stage.steps.every(step => step.line_start > 0 && step.line_end >= step.line_start && Array.isArray(step.kinds)));
    assert.equal(stage.notes, 'Keep retries low.');
    assert.equal(mapApi.stagePayload(ctx.db, ctx.graph, {}, 'run-agent', 'nope'), undefined);
    // Pseudocode sections that overlap the step's lines, from the cache only.
    const line = stage.steps[1].line_start;
    const explanations = { 'agent/actor.py': { logic: { hash: ctx.graph.files['agent/actor.py'].hash, sections: [
      { title: 'Run one step', startLine: line, endLine: line + 1, pseudocode: 'call the tool' }, { title: 'Elsewhere', startLine: 900, endLine: 901, pseudocode: 'x' }] } } };
    const links = { links: { 'agent/actor.py#act': ['agent/actor.py#run_step'] }, data: [{ id: 'd0', pattern: 'out.json', reads: [], writes: ['agent/actor.py#run_step'] }] };
    const step = mapApi.stepPayload(ctx.db, ctx.graph, explanations, 'run-agent', 'act', 1, links);
    assert.equal(step.ref, 'agent/actor.py#run_step');
    assert.deepEqual(step.sections.map(section => section.title), ['Run one step']);
    assert.equal(step.current, true);
    assert.deepEqual(step.callers, [{ ref: 'agent/actor.py#act', stage: 'act', position: 0, symbol: 'act', what: '' }], 'callers come as places in the map');
    assert.deepEqual(step.calls, []);
    assert.equal(step.stageName, 'Act'); assert.equal(step.steps, 2); assert.equal(step.file, 'agent/actor.py');
    assert.deepEqual(step.data.map(item => item.id), ['d0']);
    assert.ok(Buffer.byteLength(JSON.stringify(step)) < 60 * 1024);
    // map/expand: today's full part payload, only on request.
    const expand = mapApi.expandPayload(ctx.db, ctx.graph, { files: {} }, 'run-agent', links);
    assert.equal(expand.partFlow.length, 3); assert.deepEqual(expand.partCalls, links.links);
  } finally { ctx.cleanup(); }
});

test('the database revision moves on map writes (once per transaction), not on settings or the AI-use log', { skip }, () => {
  const db = new StageDb(':memory:');
  const start = db.rev();
  db.setMeta('last_workflow', 'x'); db.logCall({ trigger: 't', input: 1, output: 1 });
  assert.equal(db.rev(), start, 'settings and AI use are not map data');
  db.transaction(() => { db.run('INSERT INTO workflows (id, entry_file, entry_symbol, generated_at) VALUES (?, ?, ?, ?)', 'w2', 'a.py', 'a', 'now'); db.run('UPDATE workflows SET name = ? WHERE id = ?', 'Two', 'w2'); });
  const afterTransaction = db.rev();
  assert.ok(afterTransaction > start);
  db.run('UPDATE workflows SET name = ? WHERE id = ?', 'Again', 'w2');
  assert.equal(db.rev(), afterTransaction + 1);
  db.close();
});

test('map/here: the innermost step holding the editor line, how many other stages hold it, and files outside the map', { skip }, async () => {
  const ctx = await mapped();
  try {
    const act = ctx.db.steps('run-agent', 'act');
    const runStep = act.find(step => step.symbol === 'run_step');
    const here = mapApi.herePayload(ctx.db, 'agent/actor.py', runStep.line_start);
    assert.deepEqual([here.part, here.stage, here.step, here.others], ['run-agent', 'act', runStep.position, 0]);
    const outside = mapApi.herePayload(ctx.db, 'agent/actor.py', 9999);
    assert.equal(outside.stage, 'act'); assert.equal(outside.fileOnly, true); assert.equal(outside.step, undefined);
    assert.deepEqual(mapApi.herePayload(ctx.db, 'README.md', 1), { file: 'README.md', line: 1 });
    // Missing code is flagged on the stage payload (struck through in the panel).
    const stage = mapApi.stagePayload(ctx.db, { files: {} }, {}, 'run-agent', 'act');
    assert.ok(stage.steps.every(step => step.missing), 'functions not in the graph are missing');
  } finally { ctx.cleanup(); }
});

test('map/step for a PyTorch model: its layers as a list in plain words, built-from links into the sub-model\'s step, and its methods', { skip }, () => {
  const { partLayers } = require('../src/stages/layers.ts');
  const text = [
    'class Unit(nn.Module):', '    """Two convolutions with a skip connection."""', '    def __init__(self, c):', '        super().__init__()',
    '        self.first = nn.Conv2d(c, c, 3)', '        self.norm = nn.BatchNorm2d(c)', '    def forward(self, x):', '        return self.norm(self.first(x)) + x',
    'class Net(nn.Module):', '    def __init__(self, classes):', '        super().__init__()', '        self.unit = Unit(8)', '        self.head = nn.Linear(8, classes)',
    '    def forward(self, x):', '        return self.head(self.unit(x))'].join('\n');
  const defs = [{ name: 'Unit', kind: 'class', line: 1, start: 1, end: 8 }, { name: '__init__', kind: 'method', line: 3, start: 3, end: 6 }, { name: 'forward', kind: 'method', line: 7, start: 7, end: 8 },
    { name: 'Net', kind: 'class', line: 9, start: 9, end: 15 }, { name: '__init__', kind: 'method', line: 10, start: 10, end: 13 }, { name: 'forward', kind: 'method', line: 14, start: 14, end: 15 }];
  const graph = { files: { 'model.py': { hash: 'h', defs } } };
  const db = new StageDb(':memory:');
  db.run('INSERT INTO workflows (id, entry_file, entry_symbol, generated_at) VALUES (?, ?, ?, ?)', 'train', 'model.py', 'Net', 'now');
  db.run('INSERT INTO stages (workflow_id, id, position, name, gist, input, output, pinned, stale) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)', 'train', 'model', 0, 'Model', 'g', 'images', 'scores');
  [['Net', 9, 15], ['Unit', 1, 8], ['forward', 14, 15]].forEach(([symbol, from, to], position) => db.run('INSERT INTO steps (workflow_id, stage_id, position, file, symbol, line_start, line_end, what, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'train', 'model', position, 'model.py', symbol, from, to, symbol === 'Net' ? 'The whole model' : '', '[]'));
  const layers = partLayers([{ file: 'model.py', def: defs[0] }, { file: 'model.py', def: defs[3] }], new Map([['model.py', text]]));
  const links = { layers: Object.fromEntries(Object.entries(layers).map(([key, value]) => [key.includes('#') ? key : 'model.py#' + key, value])), builtFrom: { 'model.py#Net': ['Unit'] }, links: {} };
  const step = mapApi.stepPayload(db, graph, {}, 'train', 'model', 0, links);
  assert.equal(step.kind, 'class');
  const parts = (step.layers?.layers || []).filter(layer => !layer.unused);
  assert.ok(parts.some(layer => /Linear/.test(layer.type) && layer.plain), 'layers come with plain words: ' + JSON.stringify(parts.map(layer => [layer.name, layer.type, layer.plain])));
  assert.deepEqual(step.builtFrom.map(item => [item.name, item.stage, item.position]), [['Unit', 'model', 1]], 'built-from opens the sub-model\'s own step');
  assert.deepEqual(step.methods.map(item => item.symbol), ['forward']);
  assert.deepEqual(step.sections, [], 'no cached pseudocode: the panel offers to write it, no AI call here');
  db.close();
});

test('stage edges (calls, nesting, data) and a trace\'s hop list, from the call tree and data files only', () => {
  const db = new StageDb(':memory:');
  db.run('INSERT INTO workflows (id, entry_file, entry_symbol, generated_at) VALUES (?, ?, ?, ?)', 'w', 'a.py', 'main', 'now');
  [['plan', 'Plan', 'goal'], ['act', 'Act', 'steps, budget'], ['check', 'Check', 'results'], ['report', 'Report', 'scores']].forEach(([id, name, input], position) =>
    db.run('INSERT INTO stages (workflow_id, id, position, name, gist, input, output, pinned, stale) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)', 'w', id, position, name, 'g', input, 'o'));
  const step = (stage, position, symbol, parent) => db.run('INSERT INTO steps (workflow_id, stage_id, position, file, symbol, line_start, line_end, what, details, depth, parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', 'w', stage, position, 'a.py', symbol, position * 10 + 1, position * 10 + 5, 'Does ' + symbol, '[]', parent ? 1 : 0, parent || null);
  step('plan', 0, 'plan'); step('act', 0, 'act'); step('act', 1, 'run_step', 'a.py#act'); step('check', 0, 'grade'); step('report', 0, 'write_report');
  const links = { links: { 'a.py#plan': ['a.py#act'], 'a.py#act': ['a.py#grade'] }, data: [{ pattern: 'out/scores.json', writes: ['a.py#grade'], reads: ['a.py#write_report'] }] };
  const edges = mapApi.stageEdges(db, 'w', links).map(edge => [edge.from, edge.to, edge.kind, edge.label || '']).sort();
  assert.deepEqual(edges, [['act', 'check', 'calls', 'results'], ['check', 'report', 'data', 'scores.json'], ['plan', 'act', 'calls', 'steps']]);
  const io = mapApi.edgesPayload(db, 'w', 'act', links);
  assert.deepEqual([io.in.map(edge => edge.from), io.out.map(edge => edge.to)], [['plan'], ['check']]);
  const trace = mapApi.tracePayload(db, 'w', 'a.py#act', links);
  assert.deepEqual(trace.hops.map(hop => [hop.stage, hop.what, hop.via]), [['plan', 'Does plan', 'calls'], ['act', 'Does act', 'start'], ['check', 'Does grade', 'calls'], ['report', 'Does write_report', 'data']]);
  assert.deepEqual(trace.alsoVia.map(hop => hop.what), ['Does run_step'], 'a second route into the same stage is listed, not drawn');
  assert.deepEqual(mapApi.tracePayload(db, 'w', 'a.py#nothing', {}).hops, [], 'nothing reached');
  db.close();
});

test('the parts payload carries calls between parts found in code, only between parts that exist', () => {
  const system = require('../src/stages/system.ts');
  const db = new StageDb(':memory:');
  for (const [id, folder] of [['runner', 'runner'], ['tools', 'tools']]) db.run('INSERT INTO workflows (id, entry_file, entry_symbol, generated_at, folder) VALUES (?, ?, ?, ?, ?)', id, folder + '/main.py', 'main', 'now', folder);
  const wiring = { partLinks: [
    { from: 'runner', to: 'tools', kinds: ['tool', 'command'], names: ['summarize', 'approve'], count: 3, confidence: 'exact', label: 'calls tool summarize' },
    { from: 'runner', to: 'gone', kinds: ['route'], names: ['/x'], count: 1, confidence: 'ambiguous', label: 'requests /x' },
  ] };
  const view = system.systemView(db, { files: {} }, undefined, wiring);
  assert.deepEqual(view.wired.map(link => [link.from, link.to]), [['runner', 'tools']], 'a part that no longer exists drops out');
  const payload = mapApi.partsPayload(view, 1);
  assert.deepEqual(payload.wired, [{ from: 'runner', to: 'tools', kinds: ['tool', 'command'], names: ['summarize', 'approve'], count: 3, exact: true, label: 'calls tool summarize' }]);
  assert.deepEqual(mapApi.partsPayload(system.systemView(db, { files: {} }), 1).wired, [], 'no wiring yet: no lines');
  db.close();
});

test('files wiring found reach the map\'s file boxes: on the step that names them, else on the steps importing the module', () => {
  const steps = [
    { file: 'gen/handler.mjs', symbol: 'rulebook', line_start: 10, line_end: 30 },
    { file: 'gen/handler.mjs', symbol: 'draw', line_start: 40, line_end: 60 },
    { file: 'gen/tools.ts', symbol: 'register', line_start: 1, line_end: 9 },
  ];
  const site = (file, line, symbol, part = 'gen') => ({ file, line, ...(symbol ? { symbol } : {}), part });
  const wiring = { assets: [
    // Named inside a step: that step reads it.
    { id: 'a1', path: 'assets/style/visuals.md', kind: 'text', readers: [], writers: [], users: [site('gen/handler.mjs', 12, 'rulebook'), site('review/judge.py', 4, 'judge', 'review')] },
    // Named in a constants module no step lives in: the steps of files importing it.
    { id: 'a2', path: 'assets/style/visual.md', kind: 'text', readers: [], writers: [], users: [site('gen/constants.ts', 3)] },
    // Written while it runs.
    { id: 'a3', pattern: 'structure.md', kind: 'runtime', readers: [], writers: [site('gen/handler.mjs', 45, 'draw')], users: [] },
    // Already shown by the part's own data scan.
    { id: 'a4', path: 'out/scores.json', kind: 'config', readers: [site('gen/handler.mjs', 50, 'draw')], writers: [], users: [] },
    // Another part's only.
    { id: 'a5', path: 'review/rubric.yaml', kind: 'config', readers: [site('review/judge.py', 9, 'judge', 'review')], writers: [], users: [] },
  ] };
  const graph = { files: {}, edges: [{ from: 'gen/handler.mjs', to: 'gen/constants.ts' }, { from: 'other/x.ts', to: 'gen/constants.ts' }] };
  const existing = [{ id: 'd0', pattern: 'out/scores.json', reads: ['gen/handler.mjs#draw'], writes: [] }];
  const out = mapApi.wiringAssets(wiring, steps, 'gen', existing, graph);
  const by = Object.fromEntries(out.map(item => [item.pattern, item]));
  assert.deepEqual(Object.keys(by).sort(), ['assets/style/visual.md', 'assets/style/visuals.md', 'structure.md']);
  assert.deepEqual(by['assets/style/visuals.md'].reads, ['gen/handler.mjs#rulebook']);
  assert.deepEqual(by['assets/style/visuals.md'].others, ['review'], 'the other parts that name it');
  assert.equal(by['assets/style/visuals.md'].path, 'assets/style/visuals.md');
  assert.deepEqual(by['assets/style/visual.md'].reads, ['gen/handler.mjs#rulebook', 'gen/handler.mjs#draw'], 'the steps of the file importing it');
  assert.deepEqual([by['structure.md'].writes, by['structure.md'].where, by['structure.md'].path], [['gen/handler.mjs#draw'], 'made while it runs', undefined]);
  assert.deepEqual(mapApi.wiringAssets(undefined, steps, 'gen'), [], 'no wiring yet');
});
