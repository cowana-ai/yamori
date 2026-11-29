'use strict';
require('./helpers/user-dir');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const project = require('../src/project/graph');
const { available, openStageDb, closeStageDb, dbPath, StageDb } = require('../src/stages/db');
const { createRun } = require('../src/stages/budget');
const stages = require('../src/stages/generate');
const mapApi = require('../src/stages/map-api');
const { createMapClient } = require('../src/views/stages');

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
  return { root, db, graph, cleanup() { closeStageDb(dbPath(root)); fs.rmSync(temp, { recursive: true, force: true }); } };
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

test('the map client drops a reply older than the latest request of its kind, and serves a layer from cache until rev moves', () => {
  const sent = [], client = createMapClient(message => sent.push(message));
  const first = client.ask('stage', { part: 'p', stage: 'a' });
  const second = client.ask('stage', { part: 'p', stage: 'b' });
  assert.equal(client.receive({ type: 'map/stage', req: second, part: 'p', stage: 'b', rev: 4, steps: [] }), true);
  assert.equal(client.receive({ type: 'map/stage', req: first, part: 'p', stage: 'a', rev: 4, steps: [] }), false, 'the late reply to the first click is dropped');
  assert.equal(client.data.stage.stage, 'b');
  assert.equal(client.receive({ type: 'map/system', req: 0, part: 'p', rev: 4, parts: [], stages: [] }), true, 'the controller\'s own push (req 0) is shown when nothing newer was asked');
  // Same layer, same revision: no new request.
  const count = sent.length;
  assert.equal(client.ask('stage', { part: 'p', stage: 'b' }, 4), 0); assert.equal(sent.length, count);
  assert.equal(client.data.stage.stage, 'b');
  assert.ok(client.ask('stage', { part: 'p', stage: 'b' }, 5) > 0, 'after a write it asks again'); assert.equal(sent.length, count + 1);
  assert.equal(client.receive({ type: 'map/shell', state: {} }), false); assert.equal(client.receive({ type: 'stages' }), false);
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
  const { partLayers } = require('../src/stages/layers');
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
