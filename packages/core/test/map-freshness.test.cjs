'use strict';
// The map's pseudocode freshness is per block: an edit to one function leaves the
// others current, and a block that only moved is shown at its new lines.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { available, openStageDb, dbPath } = require('../src/stages/db.ts');
const graphModule = require('../src/project/graph.cjs');
const engine = require('../src/engine/engine.cjs');
const mapApi = require('../src/stages/map-api.ts');
const { mapped } = require('./helpers/mapped.cjs');

const skip = !available() && 'node:sqlite is not available in this runtime';

test('an edit to one function leaves the other blocks of its file current', { skip }, async () => {
  const ctx = await mapped();
  try {
    const db = openStageDb(dbPath(ctx.root));
    const file = path.join(ctx.root, 'agent/actor.py');
    const text = fs.readFileSync(file, 'utf8');
    const explanations = { 'agent/actor.py': { logic: { title: 'Actor', summary: 'Acts.', hash: engine.hash(text), sections: graphModule.stampSections(text, [
      { title: 'act', startLine: 4, endLine: 5, pseudocode: 'For each step: run it', lineMap: [{ pseudocodeLine: 1, startLine: 5, endLine: 5 }] },
      { title: 'run_step', startLine: 8, endLine: 9, pseudocode: 'Call the search tool' }]) } } };
    const position = symbol => db.steps('run-agent', 'act').find(step => step.symbol === symbol).position;
    const step = (graph, symbol, textOf) => mapApi.stepPayload(db, graph, explanations, 'run-agent', 'act', position(symbol), {}, textOf);
    fs.writeFileSync(file, '# header\n' + text.replace('call_tool("search", step)', 'call_tool("search", step, retries=2)'));
    const graph = await graphModule.scanFolder(ctx.root, undefined, new graphModule.Indexer());
    const read = rel => fs.readFileSync(path.join(ctx.root, rel), 'utf8');
    const act = step(graph, 'act', read);
    assert.equal(act.current, true, 'act did not change');
    assert.deepEqual([act.sections[0].startLine, act.sections[0].endLine], [5, 6], 'shown at its new lines');
    assert.deepEqual(act.sections[0].lineMap, [{ pseudocodeLine: 1, startLine: 6, endLine: 6 }]);
    const run = step(graph, 'run_step', read);
    assert.equal(run.current, false);
    assert.equal(run.outdated, true, 'run_step changed');
    assert.equal(step(graph, 'act').current, false, 'without the file text it falls back to the whole file');
  } finally { ctx.cleanup(); }
});
