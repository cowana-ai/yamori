'use strict';
// Plan tests that exercise the Plan canvas view (views/plan-canvas.js), split from core's
// plan tests in C4.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const project = require('yamori/internal/project/graph.cjs');
const planner = require('yamori/internal/project/plan');
const engine = require('yamori/internal/engine/engine.cjs');

const FILES = {
  'app/render.py': 'SHORT_WARN_S = 90\n\ndef trim_candidates(section, length_s, wpm, limit_s=SHORT_WARN_S):\n    """Core lines to cut, longest first, until the short fits."""\n    core = [ln for ln in section if ln.part == "CORE"][2:]\n    picked = []\n    for line in core:\n        if length_s <= limit_s:\n            break\n        picked.append(line)\n    return picked\n\ndef render_shorts(script):\n    return [trim_candidates(s, 100, 150) for s in script]\n',
  'app/checker.py': 'from app.render import render_shorts\n\ndef check_script(script):\n    return render_shorts(script)\n',
  'workflows/script.py': 'from app.render import render_shorts\n\ndef plan_loops(blocks):\n    return [{"id": "L1"}]\n\ndef run_script(script):\n    return render_shorts(script)\n',
  'utils/llm.py': 'BACKOFF_S = (2.0, 4.0, 8.0)\n\ndef post_with_retries(payload):\n    for wait in BACKOFF_S:\n        pass\n',
  'main.py': 'from workflows.script import run_script\n\ndef main():\n    return run_script([])\n\nif __name__ == "__main__":\n    main()\n',
  'tests/test_render.py': 'from app.render import trim_candidates\n\ndef test_trim_stops_under_limit():\n    assert trim_candidates([], 50, 150) == []\n'
};
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-plan-'));
  for (const [rel, text] of Object.entries(FILES)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const hash = rel => graph.files[rel].hash;
  const notes = { overview: 'Writes video scripts and trims shorts.', files: {
    'app/render.py': { hash: hash('app/render.py'), purpose: 'Renders short videos and trims the ones that run too long', role: 'rendering', terms: [{ term: 'SHORT_WARN_S', meaning: 'Longest a short may run, in seconds', line: 1 }] },
    'workflows/script.py': { hash: hash('workflows/script.py'), purpose: 'Plans open loops and runs the script workflow', role: 'workflow', terms: [] },
    'utils/llm.py': { hash: hash('utils/llm.py'), purpose: 'Calls the language model and retries failures', role: 'client', terms: [] } } };
  const explanations = { 'app/render.py': { logic: { title: 'Render shorts', summary: 'Trims long shorts.', hash: hash('app/render.py'), sections: [
    { title: 'Trim a long short', startLine: 3, endLine: 10, pseudocode: 'Pick the core lines after the first two.\nFor each line, longest first:\n    Stop once the short is under 90 seconds.\n    Otherwise add the line to the cuts.', lineMap: [] },
    { title: 'Render every short', startLine: 12, endLine: 13, pseudocode: 'Trim each short of the script.', lineMap: [] }] } } };
  return { root, graph, notes, explanations, cleanup: () => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

test('proposal colors distinguish additions and removals, with mixed and unclear changes kept yellow', () => {
  const { proposalKind } = require('../src/views/plan-canvas');
  const add = { title: 'Add training support', change: 'Create a training helper.' };
  const remove = { title: 'Remove old helper', change: 'Delete the unused helper.' };
  assert.equal(proposalKind(add), 'add');
  assert.equal(proposalKind(remove), 'remove');
  assert.equal(proposalKind({ title: 'Refactor training', change: 'Extract shared logic.' }), 'change');
  assert.equal(proposalKind({ title: 'Update limit', change: 'Set the limit to 60.' }), 'change');
  assert.equal(proposalKind([add, remove]), 'change', 'mixed file proposals must not imply a pure addition or removal');
  assert.equal(proposalKind({ title: 'Add replacement', change: 'Add a helper and remove the old implementation.' }), 'change');
  assert.equal(proposalKind([]), 'change');
});

test('idea canvas groups shared titles, links explicit file references, and avoids invented or ambiguous relationships', () => {
  const { planIdeaGraph, planCanvasLayout } = require('../src/views/plan-canvas');
  const step = (id, file, title, change) => ({ id, file, title, change, why: '', status: 'todo' });
  const plan = { dismissed: [], steps: [step('a', 'train.py', 'Reuse the loader', 'Read batches through data.py.'), step('b', 'evaluate.py', 'Reuse the loader', 'Read the same prepared batches.'), step('c', 'models.py', 'Add a transformer', 'Define the candidate architecture.'), step('d', 'train.py', 'Choose checkpoint', 'Keep weights using validation loss.'), step('e', 'train.py', 'Keep utility', 'Use utils.py.')] };
  const graph = planIdeaGraph(plan, ['data.py', 'left/utils.py', 'right/utils.py', 'unrelated.py']);
  const reuse = graph.ideas.find(idea => idea.id === 'a');
  assert.equal(graph.ideas.length, 4); assert.deepEqual(reuse.steps.map(step => step.id), ['a', 'b']);
  assert.deepEqual(reuse.files, ['train.py', 'data.py', 'evaluate.py']);
  assert.deepEqual(graph.files.find(file => file.id === 'data.py'), { id: 'data.py', count: 0, changed: false });
  assert.ok(!graph.files.some(file => /utils|unrelated/.test(file.id)), 'ambiguous short names and unrelated files are not connected');
  const layout = planCanvasLayout(graph, { expanded: 'train.py' });
  const rects = [...Object.values(layout.files), ...Object.values(layout.ideas)];
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    assert.ok(!(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y), 'idea labels do not overlap file boxes or expanded changes');
  }
  assert.ok(layout.files['train.py'].h > 64);
});


test('unified proposed pseudocode distinguishes additions, replacements and unchanged context without showing removed text', () => {
  const { planPseudocodeDiff } = require('../src/views/plan-canvas');
  const diff = planPseudocodeDiff('L11 Read data\nSet limit to 60\nReturn results\nSave results', { before: 'L10 Read data\nSet limit to 90\nReturn results' });
  assert.deepEqual(diff.lines.map(line => line.change), ['', 'change', '', 'add']);
  assert.ok(!diff.lines.some(line => line.text.includes('90')));
  assert.equal(diff.removed, 0);
  const removed = planPseudocodeDiff('Read data\nReturn results', { before: 'Read data\nLog debug details\nReturn results' });
  assert.equal(removed.removed, 1); assert.ok(removed.lines.every(line => !line.change));
  const fresh = planPseudocodeDiff('Define classifier\nTrain classifier', { newFile: true, title: 'Define the network' });
  assert.ok(fresh.lines.every(line => line.change === 'add'));
  assert.equal(planPseudocodeDiff('Add a metric', { title: 'Add metric' }).lines[0].change, 'add');
  assert.equal(planPseudocodeDiff('Use a new threshold', { title: 'Change threshold' }).lines[0].change, 'change');
});


test('canvas paths wrap without losing directories and grow file boxes to fit', () => {
  const { planFilePathLines, planFileHeight, planCanvasLayout } = require('../src/views/plan-canvas');
  const file = 'src/experiments/transformer/features/long_feature_embedding_name.ts';
  const lines = planFilePathLines(file);
  assert.equal(lines.join(''), file);
  assert.ok(lines.every(line => line.length <= 30));
  assert.ok(planFileHeight(file) > planFileHeight('model.py'));
  const layout = planCanvasLayout({ files: [{ id: file, count: 1 }], ideas: [] });
  assert.equal(layout.files[file].h, planFileHeight(file));
});


