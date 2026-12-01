'use strict';
// Only the changed blocks are written: small ones on the quick model, checked by Yamori, and
// written again by the main model when the check fails; nothing when no block changed; a
// whole-file rewrite is never done here.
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

test('the check: a link outside its block or an empty block fails', () => {
  const sections = saved().sections;
  assert.equal(blocksPass(sections, [1], BEFORE), true);
  assert.equal(blocksPass([sections[0], { ...sections[1], lineMap: [{ pseudocodeLine: 1, startLine: 1, endLine: 1 }] }], [1], BEFORE), false);
  assert.equal(blocksPass([sections[0], { ...sections[1], pseudocode: ' ' }], [1], BEFORE), false);
});
