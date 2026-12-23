'use strict';
// openYamori(): the public API over a mapped fixture. No model is called.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { available } = require('../src/stages/db.ts');
const { openYamori, YamoriError, VERSION } = require('../src/index.ts');
const { createStubProvider } = require('../src/provider/stub.ts');
const graphModule = require('../src/project/graph.cjs');
const engine = require('../src/engine/engine.cjs');
const { mapped } = require('./helpers/mapped.cjs');

const skip = !available() && 'node:sqlite is not available in this runtime';
const code = expected => error => error instanceof YamoriError && error.code === expected;
const stubs = (reply = () => ({})) => ({ claude: createStubProvider(reply, { id: 'claude' }), codex: createStubProvider(reply, { id: 'codex', loggedIn: false }), cursor: createStubProvider(reply, { id: 'cursor', loggedIn: false }) });

test('the project: a local scan, structured find with code, and reads that never leave the root', async () => {
  const ctx = await mapped({ map: false });
  const yamori = await openYamori({ root: ctx.root, home: ctx.home });
  try {
    assert.equal(typeof VERSION, 'string');
    const scan = await yamori.project.scan();
    assert.ok(scan.files >= 4 && scan.changed === scan.files, 'the first scan sees every file');
    assert.equal((await yamori.project.scan()).changed, 0, 'an unchanged project changes nothing');
    const found = await yamori.project.find('act', { limit: 2 });
    assert.equal(found.hits.length, 2);
    assert.deepEqual((await yamori.project.find('run each step', { limit: 5 })).hits.find(hit => hit.symbol === 'split_steps').calls, [], 'callers and calls are always lists');
    const act = found.hits.find(hit => hit.symbol === 'act');
    assert.ok(act, 'act is found');
    assert.equal(act.file, 'agent/actor.py');
    assert.deepEqual(act.lines, [4, 5]);
    assert.match(act.code, /def act/);
    assert.deepEqual(act.callers, ['main.py:run_agent']);
    assert.deepEqual(act.calls, ['run_step']);
    assert.equal((await yamori.project.find('run each step', { code: false })).hits[0].code, undefined);
    assert.match(await yamori.project.readSource('agent/actor.py', { start: 4, end: 4 }), /def act/);
    await assert.rejects(yamori.project.readSource('../../etc/passwd'), code('outside_root'));
    await assert.rejects(yamori.project.readSource('/etc/passwd'), code('outside_root'));
    const outside = path.join(ctx.temp, 'outside');
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'hosts'), 'secret\n');
    // A junction on Windows (no admin rights needed); a plain directory link elsewhere.
    fs.symlinkSync(outside, path.join(ctx.root, 'escape'), 'junction');
    await assert.rejects(yamori.project.readSource('escape/hosts'), code('outside_root'), 'a symlink out of the root');
    fs.writeFileSync(path.join(ctx.root, '.git', 'config'), '[core]\n');
    await assert.rejects(yamori.project.readSource('.git/config'), code('not_found'), 'excluded folders are never read');
    await assert.rejects(yamori.project.readSource('missing.py'), code('not_found'));
    fs.writeFileSync(path.join(ctx.root, 'big.py'), 'x = 1\n'.repeat(400000));
    await assert.rejects(yamori.project.readSource('big.py'), code('too_large'));
  } finally { await yamori.close(); ctx.cleanup(); }
});

test('explain.get serves cached pseudocode only: missing, current, outdated, a block by line or symbol', async () => {
  const ctx = await mapped({ map: false });
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, providers: stubs() });
  try {
    assert.deepEqual(await yamori.explain.get('agent/actor.py'), { file: 'agent/actor.py', status: 'missing', explained: 0, language: 'python', blocks: [], more: 0 });
    const text = fs.readFileSync(path.join(ctx.root, 'agent/actor.py'), 'utf8');
    const store = await graphModule.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
    await graphModule.updateStoreFile(store, 'explanations', all => ({ ...all, 'agent/actor.py': { logic: { title: 'Actor', summary: 'Acts.', hash: engine.hash(text), sections: [
      { title: 'Act on a plan', startLine: 1, endLine: 5, pseudocode: 'For each step in the plan:\n    run it', lineMap: [{ pseudocodeLine: 1, startLine: 4, endLine: 5 }] },
      { title: 'Run one step', startLine: 7, endLine: 9, pseudocode: 'Return the result', lineMap: [] }] } } }));
    const outline = await yamori.explain.get('agent/actor.py');
    assert.equal(outline.status, 'current');
    assert.deepEqual(outline.blocks, [{ n: 1, title: 'Act on a plan', lines: [1, 5] }, { n: 2, title: 'Run one step', lines: [7, 9] }]);
    assert.ok(outline.tokens.pseudocode > 0 && outline.tokens.source > outline.tokens.pseudocode);
    const block = await yamori.explain.get('agent/actor.py', { line: 8 });
    assert.deepEqual(block.blocks, [{ n: 2, title: 'Run one step', lines: [7, 9], steps: ['Return the result'] }]);
    const bySymbol = await yamori.explain.get('agent/actor.py', { symbol: 'act' });
    assert.deepEqual(bySymbol.blocks[0].steps, ['For each step in the plan: (L4-5)', '    run it']);
    assert.equal((await yamori.explain.get('agent/actor.py', { detail: 'full' })).blocks.length, 2);
    await assert.rejects(yamori.explain.get('agent/actor.py', { symbol: 'nope' }), code('not_found'));
    fs.appendFileSync(path.join(ctx.root, 'agent/actor.py'), '\n# changed\n');
    assert.equal((await yamori.explain.get('agent/actor.py')).status, 'outdated');
    // Generating costs tokens: it asks first, and stops on no.
    let asked;
    await assert.rejects(yamori.explain.generate('agent/actor.py', { confirm: async estimate => { asked = estimate; return false; } }), code('declined'));
    assert.ok(asked > 0, 'the estimate is shown before any call');
    await assert.rejects(yamori.explain.generate('agent/actor.py', { provider: { provider: 'codex' } }), code('provider_logged_out'));
  } finally { await yamori.close(); ctx.cleanup(); }
});

test('stages, changes and notes: the map read with no model call, decisions and notes recorded with their source', { skip }, async () => {
  const empty = await mapped({ map: false });
  const none = await openYamori({ root: empty.root, home: empty.home });
  try {
    assert.deepEqual(none.stages.workflows(), []);
    assert.throws(() => none.stages.list(), code('no_map'));
    assert.throws(() => none.stages.get('act'), code('no_map'));
  } finally { await none.close(); empty.cleanup(); }
  const ctx = await mapped();
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, source: 'mcp' });
  try {
    assert.deepEqual(yamori.stages.workflows().map(item => item.id), ['run-agent']);
    const part = yamori.stages.list('run-agent');
    assert.deepEqual(part.stages.map(stage => stage.name), ['Plan', 'Act', 'Evaluate result']);
    assert.equal(part.stages[2].pending, 1);
    const system = yamori.stages.list();
    assert.deepEqual(system.parts.map(item => [item.workflow.id, item.stageNames]), [['run-agent', ['Plan', 'Act', 'Evaluate result']]]);
    const act = yamori.stages.get('act');
    assert.equal(act.workflowId, 'run-agent');
    assert.deepEqual(act.steps.map(step => [step.symbol, step.lines]), [['act', [4, 5]], ['run_step', [8, 9]]]);
    assert.match(act.notes, /Never call paid tools/);
    assert.equal(yamori.stages.get('evaluate result').pendingSummaries[0], 'Evaluate now retries twice before failing.', 'a stage by name');
    assert.throws(() => yamori.stages.get('nope'), code('no_stage'));
    assert.throws(() => yamori.stages.list('nope'), code('no_workflow'));
    const listed = yamori.changes.list();
    assert.deepEqual(listed.changes.map(change => [change.stageId, change.status, change.by]), [['evaluate', 'pending', 'agent']]);
    yamori.changes.decide(listed.changes[0].id, 'approved', 'Looks right.');
    assert.deepEqual(yamori.changes.list({ since: 'all' }).changes.map(change => [change.status, change.why]), [['approved', 'Looks right.']]);
    assert.deepEqual(yamori.notes.add('act', 'Keep the retry budget at 3.', { author: 'Claude Code' }), { stageId: 'act', stageName: 'Act' });
    assert.match(yamori.notes.forStage('act'), /Keep the retry budget at 3/);
    assert.throws(() => yamori.notes.add('act', 'x'.repeat(2001)), code('too_large'));
    const events = ctx.db.eventsSince(0).filter(event => event.source === 'mcp').map(event => event.kind);
    // Deciding the last pending change also marks the part reviewed: the map changed too.
    assert.deepEqual(events, ['change-decided', 'stages-changed', 'note-added'], 'writes record their source and an event');
  } finally { await yamori.close(); ctx.cleanup(); }
});

test('propose_change: one structured call from the trusted provider, rate limited in one transaction', { skip }, async () => {
  const ctx = await mapped();
  let now = Date.parse('2026-11-29T10:00:00Z');
  const reply = () => ({ summary: 'Add a budget check', steps: [{ file: 'agent/actor.py', symbol: 'act', change: 'Check the budget first' }, { file: 'agent/new.py', symbol: 'budget', change: 'A helper' }], constraints: ['Keep the retry budget'] });
  const providers = stubs(reply);
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, source: 'mcp', providers, clock: () => new Date(now) });
  try {
    const proposal = await yamori.stages.propose('act', 'Check the budget before acting');
    assert.equal(proposal.stage, 'Act');
    assert.deepEqual(proposal.steps, [{ file: 'agent/actor.py', symbol: 'act', change: 'Check the budget first', lines: [4, 5] }, { file: 'agent/new.py', symbol: 'budget', change: 'A helper', outsideStage: true }]);
    assert.match(proposal.notes, /Never call paid tools/);
    assert.equal(providers.claude.requests.length, 1);
    assert.match(providers.claude.requests[0].prompt, /Never call paid tools/, 'founder notes go in as constraints');
    await assert.rejects(yamori.stages.propose('act', 'again'), code('rate_limited'));
    assert.equal(providers.claude.requests.length, 1, 'a limited call never reaches the provider');
    const calls = ctx.db.calls({}).filter(call => call.trigger === 'mcp.propose_change');
    assert.equal(calls.length, 1);
    for (let i = 1; i < 20; i++) { now += 31000; await yamori.stages.propose('act', 'more ' + i); }
    now += 31000;
    await assert.rejects(yamori.stages.propose('act', 'one too many'), error => code('rate_limited')(error) && /20 calls a day/.test(error.message));
  } finally { await yamori.close(); ctx.cleanup(); }
});

test('propose_change: a call just before midnight still counts for the 30 seconds after it', { skip }, async () => {
  const ctx = await mapped();
  let now = Date.parse('2026-11-29T23:59:50Z');
  const providers = stubs(() => ({ summary: 'Add a budget check', steps: [{ file: 'agent/actor.py', symbol: 'act', change: 'Check the budget first' }], constraints: [] }));
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, source: 'mcp', providers, clock: () => new Date(now) });
  try {
    await yamori.stages.propose('act', 'Check the budget before acting');
    now = Date.parse('2026-11-30T00:00:05Z');
    await assert.rejects(yamori.stages.propose('act', 'again, a new day'), error => code('rate_limited')(error) && /30 seconds/.test(error.message));
    assert.equal(providers.claude.requests.length, 1);
    now += 31000;
    await yamori.stages.propose('act', 'later');
    assert.equal(providers.claude.requests.length, 2);
  } finally { await yamori.close(); ctx.cleanup(); }
});

test('Describe again rewrites only the blocks whose code changed, makes no call when none did, and runs once per file', async () => {
  const ctx = await mapped({ map: false });
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, providers: stubs() });
  const real = { generate: engine.generate, fastModel: engine.fastModel };
  const calls = [];
  engine.fastModel = async () => undefined;
  engine.generate = async opts => {
    calls.push(opts);
    await new Promise(resolve => setTimeout(resolve, 20));
    if (opts.sourceRefresh) {
      const { previous, staleBlocks } = opts.sourceRefresh;
      return { ...previous, sections: previous.sections.map((section, index) => staleBlocks.includes(index) ? { ...section, pseudocode: 'Run it again: ' + index } : section) };
    }
    return { title: 'Actor', summary: 'Acts.', sections: [{ title: 'act', startLine: 4, endLine: 5, pseudocode: 'Whole file' }] };
  };
  try {
    const file = path.join(ctx.root, 'agent/actor.py');
    const text = fs.readFileSync(file, 'utf8');
    const store = await graphModule.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
    const saved = sections => graphModule.updateStoreFile(store, 'explanations', all => ({ ...all, 'agent/actor.py': { logic: { title: 'Actor', summary: 'Acts.', hash: engine.hash(text), sections } } }));
    const blocks = () => JSON.parse(fs.readFileSync(path.join(store, 'explanations.json'), 'utf8'))['agent/actor.py'].logic.sections;
    await saved(graphModule.stampSections(text, [
      { title: 'act', startLine: 4, endLine: 5, pseudocode: 'For each step: run it', lineMap: [{ pseudocodeLine: 1, startLine: 5, endLine: 5 }] },
      { title: 'run_step', startLine: 8, endLine: 9, pseudocode: 'Call the search tool' }]));
    // A comment after every block: nothing to write.
    fs.appendFileSync(file, '\n# a note\n');
    assert.equal((await yamori.explain.generate('agent/actor.py')).status, 'current');
    assert.equal(calls.length, 0, 'no model call');
    // A line above both blocks and a change inside run_step: only run_step is written.
    fs.writeFileSync(file, '# header\n' + fs.readFileSync(file, 'utf8').replace('call_tool("search", step)', 'call_tool("search", step, retries=2)'));
    const [first, second] = await Promise.all([yamori.explain.generate('agent/actor.py'), yamori.explain.generate('agent/actor.py')]);
    assert.equal(calls.length, 1, 'two clicks, one run');
    assert.equal(first, second);
    assert.deepEqual(calls[0].sourceRefresh.staleBlocks, [1]);
    assert.deepEqual(calls[0].sourceRefresh.previous.sections.map(section => [section.startLine, section.endLine]), [[5, 6], [9, 10]], 'act moved down a line; run_step at its new lines');
    assert.equal(first.status, 'current');
    const now = blocks();
    assert.equal(now[0].pseudocode, 'For each step: run it', 'act is kept');
    assert.deepEqual(now[0].lineMap, [{ pseudocodeLine: 1, startLine: 6, endLine: 6 }], 'its links moved with it');
    assert.equal(now[1].pseudocode, 'Run it again: 1');
    assert.ok(now.every(section => section.code), 'saved with block hashes');
    // Saved before block hashes: the whole file, once.
    await saved([{ title: 'act', startLine: 4, endLine: 5, pseudocode: 'Old' }]);
    await yamori.explain.generate('agent/actor.py');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].sourceRefresh, undefined, 'a whole-file write');
  } finally { Object.assign(engine, real); await yamori.close(); ctx.cleanup(); }
});
