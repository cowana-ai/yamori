'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { treeText, coverage, branchText } = require('../src/stages/callgraph.ts');
const project = require('../src/project/graph.cjs');
const stages = require('../src/stages/generate.ts');
const { available, openStageDb, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { createRun } = require('../src/stages/budget.ts');
const mapApi = require('../src/stages/map-api.ts');

const skip = !available() && 'node:sqlite is not available in this runtime';

// An MCP server: main -> register -> 16 tools, each with a long chain of helpers.
function serverTree({ tools = 16, depth = 30 } = {}) {
  const nodes = [{ id: 'main', symbol: 'main', file: 'server.py', line: 1, end: 9, kind: 'function', calls: ['reg'] }, { id: 'reg', symbol: 'register_tools', file: 'routers.py', line: 1, end: 400, kind: 'function', calls: [] }];
  for (let t = 0; t < tools; t++) {
    nodes[1].calls.push('t' + t);
    nodes.push({ id: 't' + t, symbol: 'tool_' + t, file: 'tools/t' + t + '.py', line: 1, end: 20, kind: 'function', calls: depth ? ['t' + t + 'h0'] : [] });
    for (let d = 0; d < depth; d++) nodes.push({ id: 't' + t + 'h' + d, symbol: 'helper_' + t + '_' + d, file: 'app/h' + t + '.py', line: d * 10 + 1, end: d * 10 + 8, kind: 'function', calls: d + 1 < depth ? ['t' + t + 'h' + (d + 1)] : [] });
  }
  return { nodes };
}

test('the tree text shows every branch: siblings share the lines, the first tool cannot take them all', () => {
  const tree = serverTree();
  const text = treeText(tree, { maxLines: 80 });
  assert.ok(text.split('\n').length <= 80, 'within the limit');
  for (let t = 0; t < 16; t++) assert.match(text, new RegExp('- tool_' + t + ' \\('), 'tool_' + t + ' is in the text');
  // A wide registry with little room names what it cannot show.
  const tight = treeText(serverTree({ tools: 40, depth: 2 }), { maxLines: 20 });
  assert.match(tight, /… \d+ more: tool_\d+/);
  assert.match(branchText(tree, 't3', 5), /^- tool_3 \(tools\/t3\.py:1\)\n {2}- helper_3_0/);
});

test('coverage: what the entry reaches that is on the map; the registry is glue; a tool that only shares a helper with a step is a gap', () => {
  const tree = serverTree({ depth: 2 });
  // Tool 9 calls a helper of tool 0 (a step): that does not put tool 9 on the map.
  tree.nodes.find(node => node.id === 't9').calls.push('t0h0');
  const refs = Array.from({ length: 9 }, (_, t) => 'tools/t' + t + '.py#tool_' + t);
  const value = coverage(tree, refs);
  assert.deepEqual(value.gaps.map(gap => gap.symbol).sort(), ['tool_10', 'tool_11', 'tool_12', 'tool_13', 'tool_14', 'tool_15', 'tool_9']);
  assert.equal(value.gaps.find(gap => gap.symbol === 'tool_12').size, 3, 'the tool and its two helpers');
  // 16 tools x 3 + the registry = 49 functions; 9 tools x 3 + the registry are covered.
  assert.equal(value.functions, 49); assert.equal(value.covered, 28); assert.equal(value.percent, 57);
  assert.equal(coverage(tree, Array.from({ length: 16 }, (_, t) => 'tools/t' + t + '.py#tool_' + t)).percent, 100);
  // Plumbing left out of the count.
  assert.equal(coverage(tree, refs, node => node.symbol.startsWith('helper_')).functions, 17);
});

test('mapping: branches the plan leaves out are placed by one more call, in an existing stage or a new one; coverage is stored and shown', { skip }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-cover-')), root = path.join(temp, 'repo');
  try {
    fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
    const tools = ['plan_month', 'propose_invoices', 'save_terms', 'scrape_pages', 'write_statement', 'outline_report'];
    fs.writeFileSync(path.join(root, 'server.py'), ['from tools.all import ' + tools.join(', '), '', 'def register(mcp):', ...tools.map(name => '    mcp.tool(' + name + ')'), '    return mcp', '', 'def main():', '    mcp = object()', '    register(mcp)', '    return mcp', ''].join('\n'));
    fs.writeFileSync(path.join(root, 'tools', 'all.py'), tools.map(name => ['def ' + name + '(x):', '    """Does ' + name.replace('_', ' ') + '."""', '    y = x + 1', '    return y', ''].join('\n')).join('\n'));
    const graph = await project.scanFolder(root, undefined, new project.Indexer());
    const db = openStageDb(dbPath(root));
    const asked = [];
    const request = async ({ prompt, schema }) => {
      asked.push(schema.properties.placements ? 'gaps' : schema.properties.stages ? 'plan' : 'steps');
      if (schema.properties.placements) {
        assert.match(prompt, /MISSING/); assert.match(prompt, /write_statement/); assert.match(prompt, /outline_report/);
        return { raw: JSON.stringify({ placements: [
          { stage: 'gather', name: 'Gather', gist: '', input: '', output: '', after: '', steps: [{ file: 'tools/all.py', symbol: 'scrape_pages' }] },
          { stage: 'write-up', name: 'Write it up', gist: 'Turn the statement into a file and an outline.', input: 'billing', output: 'outline', after: 'gather', steps: [{ file: 'tools/all.py', symbol: 'write_statement' }, { file: 'tools/all.py', symbol: 'outline_report' }] }] }) };
      }
      if (schema.properties.stages) return { raw: JSON.stringify({ stages: [
        { id: 'plan', name: 'Plan', gist: 'Plan the month.', input: 'ledger', output: 'invoices', steps: [{ file: 'tools/all.py', symbol: 'plan_month' }, { file: 'tools/all.py', symbol: 'propose_invoices' }] },
        { id: 'gather', name: 'Gather', gist: 'Save terms.', input: 'invoices', output: 'terms', steps: [{ file: 'tools/all.py', symbol: 'save_terms' }] }] }) };
      const names = [...prompt.matchAll(/"symbol":"(\w+)"/g)].map(match => match[1]);
      return { raw: JSON.stringify({ steps: names.map(symbol => ({ file: 'tools/all.py', symbol, what: 'Does ' + symbol, details: [] })) }) };
    };
    const result = await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: 'server.py', entrySymbol: 'main', request, run: createRun(db), provider: 'claude', model: 'm',
      readText: async rel => fs.readFileSync(path.join(root, rel), 'utf8') });
    assert.equal(asked.filter(kind => kind === 'gaps').length, 1, 'one gap call');
    const list = db.stages(result.workflowId);
    assert.deepEqual(list.map(stage => stage.id), ['plan', 'gather', 'write-up'], 'a new stage after the one it follows');
    assert.deepEqual(db.steps(result.workflowId, 'gather').map(step => step.symbol), ['save_terms', 'scrape_pages'], 'a missing tool joins an existing stage');
    assert.deepEqual(db.steps(result.workflowId, 'write-up').map(step => step.symbol), ['write_statement', 'outline_report']);
    const stored = JSON.parse(db.meta('coverage:' + result.workflowId));
    assert.equal(stored.percent, 100); assert.deepEqual(stored.gaps, []);
    // Map health reads it; a step removed by hand shows up as a gap there, measured again (no AI).
    db.setSteps(result.workflowId, 'write-up', db.steps(result.workflowId, 'write-up').filter(step => step.symbol !== 'outline_report'));
    const measured = await stages.measureCoverage({ db, graph, workflowId: result.workflowId, readText: async rel => fs.readFileSync(path.join(root, rel), 'utf8') });
    assert.deepEqual(measured.gaps.map(gap => gap.symbol), ['outline_report']);
    const health = mapApi.healthPayload(db, graph, {}, { [result.workflowId]: measured }, db.rev()).parts[0];
    assert.equal(health.coverage.percent, measured.percent); assert.ok(health.score < 100);
    assert.deepEqual(Object.keys(health.scores), ['code', 'fresh', 'pseudocode', 'found', 'described']);
    closeStageDb(dbPath(root));
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
