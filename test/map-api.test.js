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
    assert.deepEqual(step.callers, ['agent/actor.py#act']); assert.deepEqual(step.calls, []);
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
