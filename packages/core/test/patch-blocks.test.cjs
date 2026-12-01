'use strict';
// Only the changed blocks (and new ones for functions added between them) are written: small
// ones on the quick model, checked by Yamori, and written again by the main model when the
// check fails; nothing when no block changed or a block was only deleted; a whole-file
// rewrite is never done here.
const test = require('node:test'), assert = require('node:assert/strict');
const graphModule = require('../src/project/graph.cjs');
const engine = require('../src/engine/engine.cjs');
const { patchBlocks, blocksPass } = require('../src/project/patch-blocks.ts');

const BEFORE = 'def act(steps):\n    return [run_step(s) for s in steps]\n\n\ndef run_step(step):\n    return call_tool("search", step)\n';
const saved = () => ({ title: 'Actor', summary: 'Acts.', hash: engine.hash(BEFORE), sections: graphModule.stampSections(BEFORE, [
  { title: 'act', startLine: 1, endLine: 2, pseudocode: 'For each step: run it' },
  { title: 'run_step', startLine: 5, endLine: 6, pseudocode: 'Call the search tool with the step' }]) });
const defs = [{ name: 'act', line: 1, start: 1, end: 2 }, { name: 'run_step', line: 5, start: 5, end: 6 }];
const main = { provider: 'claude', model: 'opus' }, quick = { provider: 'claude', model: 'haiku', effort: 'low' };

function fakeEngine(answer) {
  const calls = [], real = engine.generate;
  engine.generate = async opts => {
    calls.push(opts);
    const { previous, staleBlocks } = opts.sourceRefresh;
    return { ...previous, sections: previous.sections.map((section, index) => staleBlocks.includes(index) ? { ...section, pseudocode: answer(opts.model, section) } : section) };
  };
  return { calls, restore: () => { engine.generate = real; } };
}

test('a small changed block goes to the quick model; nothing else is written', async () => {
  const fake = fakeEngine(() => 'Call the search tool with the step, retrying twice');
  try {
    const text = BEFORE.replace('call_tool("search", step)', 'call_tool("search", step, retries=2)');
    const result = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text, saved: saved(), defs, main, quick });
    assert.equal(result.kind, 'patch');
    assert.deepEqual([result.calls, result.quick, result.retried], [1, 1, 0]);
    assert.equal(fake.calls[0].model, 'haiku');
    assert.deepEqual(fake.calls[0].sourceRefresh.staleBlocks, [1]);
    assert.equal(result.value.sections[0].pseudocode, 'For each step: run it', 'act is kept');
    assert.match(result.value.sections[1].pseudocode, /retrying twice/);
  } finally { fake.restore(); }
});

test('an answer that names something not in the code is written again by the main model', async () => {
  const fake = fakeEngine(model => model === 'haiku' ? 'Call `fetch_everything` with the step' : 'Call the search tool with the step, retrying twice');
  try {
    const text = BEFORE.replace('call_tool("search", step)', 'call_tool("search", step, retries=2)');
    const result = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text, saved: saved(), defs, main, quick });
    assert.deepEqual([result.calls, result.quick, result.retried], [2, 1, 1]);
    assert.deepEqual(fake.calls.map(call => call.model), ['haiku', 'opus']);
    assert.match(result.value.sections[1].pseudocode, /retrying twice/);
  } finally { fake.restore(); }
});

test('no changed block: no call; pseudocode from before block hashes: left for an explicit Describe', async () => {
  const fake = fakeEngine(() => 'x');
  try {
    const same = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text: '# header\n' + BEFORE, saved: saved(), defs, main, quick });
    assert.equal(same.kind, 'same');
    assert.deepEqual(same.value.sections.map(section => section.startLine), [2, 6], 'moved with the code');
    const legacy = { ...saved(), sections: saved().sections.map(({ code, ...section }) => section) };
    const full = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text: BEFORE.replace('steps]', 'steps if s]'), saved: legacy, defs, main, quick });
    assert.equal(full.kind, 'full');
    assert.equal(fake.calls.length, 0);
  } finally { fake.restore(); }
});

test('a function added between two unchanged blocks gets a block of its own; the others are kept', async () => {
  const fake = fakeEngine(() => 'Log the step');
  try {
    const text = BEFORE.replace('\n\ndef run_step', '\n\ndef log_step(step):\n    print(step)\n\n\ndef run_step');
    const now = [{ name: 'act', line: 1, start: 1, end: 2 }, { name: 'log_step', kind: 'function', line: 5, start: 5, end: 6 }, { name: 'run_step', line: 9, start: 9, end: 10 }];
    const result = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text, saved: saved(), defs: now, main, quick });
    assert.equal(result.kind, 'patch');
    assert.deepEqual(result.value.sections.map(section => [section.title, section.startLine, section.endLine]), [['act', 1, 2], ['log_step', 5, 6], ['run_step', 9, 10]]);
    assert.deepEqual(fake.calls.map(call => [call.model, call.sourceRefresh.staleBlocks]), [['haiku', [1]]], 'one quick call, for the new block only');
    assert.equal(result.value.sections[1].pseudocode, 'Log the step');
    assert.equal(result.value.sections[2].pseudocode, 'Call the search tool with the step');
    // The same at the end of the file.
    const appended = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text: BEFORE + '\n\ndef log_step(step):\n    print(step)\n', saved: saved(), defs: [...defs, { name: 'log_step', kind: 'function', line: 9, start: 9, end: 10 }], main, quick });
    assert.deepEqual(appended.value.sections.map(section => [section.title, section.startLine, section.endLine]), [['act', 1, 2], ['run_step', 5, 6], ['log_step', 9, 10]]);
  } finally { fake.restore(); }
});

test('a new function next to a class header that sits between blocks: the new block is the function alone', async () => {
  const fake = fakeEngine(() => 'Count the parameters');
  try {
    const source = 'def act():\n    return 1\n\nclass Agent:\n    def run(self):\n        return 2\n';
    const view = { title: 'Agent', summary: '', hash: engine.hash(source), sections: graphModule.stampSections(source, [
      { title: 'act', startLine: 1, endLine: 2, pseudocode: 'Return 1' },
      { title: 'Agent.run', startLine: 5, endLine: 6, pseudocode: 'Return 2' }]) };
    const text = source.replace('class Agent:', 'def count(model):\n    return len(model)\n\nclass Agent:');
    const now = [{ name: 'act', kind: 'function', line: 1, end: 2 }, { name: 'count', kind: 'function', line: 4, end: 5 },
      { name: 'Agent', kind: 'class', line: 7, end: 9 }, { name: 'run', kind: 'method', line: 8, end: 9 }];
    const result = await patchBlocks({ rel: 'agent.py', root: '/repo', text, saved: view, defs: now, main, quick });
    assert.deepEqual(result.value.sections.map(section => [section.title, section.startLine, section.endLine]), [['act', 1, 2], ['count', 4, 5], ['Agent.run', 8, 9]]);
    assert.equal(fake.calls.length, 1);
  } finally { fake.restore(); }
});

test('a deleted function\'s block is dropped and a changed import between blocks is left alone: no call', async () => {
  const fake = fakeEngine(() => 'x');
  try {
    const deleted = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text: 'def act(steps):\n    return [run_step(s) for s in steps]\n', saved: saved(), defs: defs.slice(0, 1), main, quick });
    assert.equal(deleted.kind, 'same');
    assert.deepEqual(deleted.value.sections.map(section => section.title), ['act']);
    const withImport = 'import os\n\n' + BEFORE, stamped = { ...saved(), sections: graphModule.stampSections(withImport, [
      { title: 'act', startLine: 3, endLine: 4, pseudocode: 'For each step: run it' },
      { title: 'run_step', startLine: 7, endLine: 8, pseudocode: 'Call the search tool with the step' }]) };
    const shifted = defs.map(def => ({ ...def, line: def.line + 2, start: def.start + 2, end: def.end + 2 }));
    const imports = await patchBlocks({ rel: 'agent/actor.py', root: '/repo', text: withImport.replace('import os', 'import sys'), saved: stamped, defs: shifted, main, quick });
    assert.equal(imports.kind, 'same');
    assert.equal(fake.calls.length, 0);
  } finally { fake.restore(); }
});

test('a batch the main model fails stops the batches not yet started; the error says how many calls were made', async () => {
  const names = Array.from({ length: 10 }, (_, index) => 'step_' + index);
  const source = names.map(name => `def ${name}():\n    return ${JSON.stringify(name)}\n`).join('\n');
  const sections = names.map((name, index) => ({ title: name, startLine: index * 3 + 1, endLine: index * 3 + 2, pseudocode: 'Return ' + name }));
  const view = { title: 'Steps', summary: '', hash: engine.hash(source), sections: graphModule.stampSections(source, sections) };
  // Every other function changed: 5 blocks, 2 batches.
  const text = names.reduce((all, name, index) => index % 2 ? all : all.replace(`return ${JSON.stringify(name)}`, `return ${JSON.stringify(name + '!')}`), source);
  const calls = [], real = engine.generate;
  engine.generate = async opts => { calls.push(opts.sourceRefresh.staleBlocks); throw new Error('The CLI timed out.'); };
  try {
    const error = await patchBlocks({ rel: 'steps.py', root: '/repo', text, saved: view, defs: [], main, parallel: 1 }).then(() => undefined, error => error);
    assert.match(error?.message || '', /timed out/);
    assert.equal(error.calls, 1);
    assert.deepEqual(calls, [[0, 2, 4, 6]], 'the second batch was not started');
  } finally { engine.generate = real; }
});

test('the check: a link outside its block or an empty block fails', () => {
  const sections = saved().sections;
  assert.equal(blocksPass(sections, [1], BEFORE), true);
  assert.equal(blocksPass([sections[0], { ...sections[1], lineMap: [{ pseudocodeLine: 1, startLine: 1, endLine: 1 }] }], [1], BEFORE), false);
  assert.equal(blocksPass([sections[0], { ...sections[1], pseudocode: ' ' }], [1], BEFORE), false);
});
