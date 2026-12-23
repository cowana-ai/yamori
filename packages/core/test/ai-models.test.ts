// biome-ignore-all lint/suspicious/noExplicitAny: graph records and fixture shapes.
// Every AI call with what it is told, and every ML model with its weights, training and use,
// read from the code with no model (stages/wiring.ts, stages/ml-models.ts). The fixtures are
// small projects of different shapes and languages; nothing here names a real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { importsOf } from '../src/stages/ml-models.ts';
import { computeWiring, WIRING_VERSION, type Wiring } from '../src/stages/wiring.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'ai-models');
const indexer = new project.Indexer();

// The fixture as one part that holds every file, as a project with no map yet.
async function wire(name: string): Promise<{ wiring: Wiring; cleanup: () => void }> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ai-')));
  const root = path.join(temp, name);
  fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, indexer);
  const wiring = await computeWiring({
    root,
    graph,
    parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
    indexer,
    listFiles: () => listProjectFiles(root, { skip: ['node_modules', '.git'] }),
  });
  return { wiring, cleanup: () => fs.rmSync(temp, { recursive: true, force: true }) };
}
const call = (wiring: Wiring, symbol: string) => wiring.ai.find((item) => item.site.symbol === symbol) as any;
const model = (wiring: Wiring, name: string) => (wiring.ml || []).find((item) => item.name === name) as any;
const pieces = (item: any) =>
  (item.pieces || []).map((piece: any) => `${piece.role}:${piece.symbol ?? path.basename(piece.file)}`);

test('imports read the same way in Python and TypeScript, aliases included', () => {
  const py = importsOf(
    'import torch.nn as nn\nfrom sklearn.linear_model import (\n  LogisticRegression as LR,\n  Ridge,\n)\nimport joblib\n',
  );
  assert.equal(py.get('nn'), 'torch.nn');
  assert.equal(py.get('LR'), 'sklearn.linear_model.LogisticRegression');
  assert.equal(py.get('Ridge'), 'sklearn.linear_model.Ridge');
  assert.equal(py.get('joblib'), 'joblib');
  const ts = importsOf(
    "import * as ort from 'onnxruntime-node';\nimport { route as routeFeedback } from './router.mjs';\n",
  );
  assert.equal(ts.get('ort'), 'onnxruntime-node');
  assert.equal(ts.get('routeFeedback'), './router.mjs.route');
});

test("an AI call shows what it is told: a prompts file's system text and template with its slots, the files pasted in, a JSON answer, the prompts its run saves", async () => {
  const { wiring, cleanup } = await wire('llm-app');
  try {
    assert.equal(wiring.version, WIRING_VERSION);
    const plan = call(wiring, 'plan');
    assert.deepEqual(pieces(plan), ['system:PLAN_SYSTEM', 'template:planInput']);
    assert.deepEqual(plan.pieces[1].slots, ['brief', 'rules']);
    assert.equal(plan.pieces[0].file, 'ts/prompts/plan_prompt.ts');
    assert.ok(plan.inputs.includes('style/rules.md'), 'the rules file read and pasted in');
    assert.equal(plan.json, true);
    assert.deepEqual(plan.saved, ['01-plan.prompt.md']);
    assert.deepEqual(plan.prompts, ['ts/prompts/plan_prompt.ts']);
    assert.deepEqual(
      plan.models.map((item: any) => item.value),
      ['openai/gpt-5.2'],
    );
  } finally {
    cleanup();
  }
});

test('a prompt built by the caller and passed in is found, with the rules its template uses; a saved copy found by its prompt key', async () => {
  const { wiring, cleanup } = await wire('llm-app');
  try {
    const paint = call(wiring, 'paint');
    assert.equal(paint.output, 'image');
    assert.deepEqual(pieces(paint), ['template:paintPrompt', 'text:PAINT_RULES']);
    assert.ok(
      paint.pieces.every((piece: any) => piece.via === 'makePicture'),
      'each piece says which caller sends it',
    );
    assert.deepEqual(paint.saved, ['visual.json']);
    const kept = (wiring.saved || []).find((item) => item.pattern === 'visual.json');
    assert.equal(kept?.key, 'prompt');
    assert.equal(kept?.example, 'runs/first/visual.json');
  } finally {
    cleanup();
  }
});

test('a prompt file loaded by a name in a constant, and system text written in the call; docstrings and quoted words are not prompts', async () => {
  const { wiring, cleanup } = await wire('llm-app');
  try {
    const blurb = call(wiring, 'write_blurb');
    assert.deepEqual(pieces(blurb), ['file:blurb.md']);
    assert.deepEqual(blurb.pieces[0].slots, ['slug', 'title_max_chars']);
    assert.equal(blurb.pieces[0].end, 4, 'a prompt file is read for its length');
    assert.equal(blurb.models[0].value, 'anthropic/claude-sonnet-5.5');
    const classify = call(wiring, 'classify');
    assert.deepEqual(pieces(classify), ['system:classify']);
    assert.equal(classify.pieces[0].file, 'ts/agent.ts');
    assert.deepEqual(classify.prompts, [], 'text in the call itself names no prompt file');
    const summarize = call(wiring, 'summarize');
    assert.equal(summarize.pieces, undefined, 'a docstring and an `if mode == "blurb"` are not what it is told');
    // A name a small helper returns (load_prompt(_writer_for(kind))): each file it may load.
    assert.deepEqual(pieces(call(wiring, 'write_part')).sort(), ['file:body-writer.md', 'file:intro-writer.md']);
  } finally {
    cleanup();
  }
});

test('a PyTorch model: its parts, where it is built, its checkpoint saved and loaded, the loop that trains it on its data, where it is asked', async () => {
  const { wiring, cleanup } = await wire('torch-model');
  try {
    const net = model(wiring, 'Net');
    assert.equal(net.kind, 'class');
    assert.equal(net.framework, 'PyTorch');
    assert.deepEqual(net.parts, ['Block']);
    assert.equal(model(wiring, 'Block').inside, 'Net');
    assert.deepEqual(
      net.built.map((item: any) => `${item.site.file}:${item.args}`),
      ['sample.py:NetConfig()', 'train.py:NetConfig(n_layer=6)'],
    );
    assert.deepEqual(
      net.weights.map((item: any) => `${item.mode}:${item.site.file}:${item.file}`),
      ['read:sample.py:ckpt.pt', 'write:train.py:ckpt.pt'],
    );
    assert.deepEqual(
      net.trained.map((item: any) => [item.site.file, item.data]),
      [['train.py', ['train.bin']]],
    );
    assert.deepEqual(
      net.used.map((item: any) => `${item.site.file}:${item.site.line}`),
      ['sample.py:8'],
      'the forward pass inside the training loop is training, not asking',
    );
    assert.equal(model(wiring, 'NetConfig'), undefined, 'a config dataclass is not a model');
  } finally {
    cleanup();
  }
});

test('a scikit-learn model trained in one script and loaded in another is one model, with the threshold its answer meets', async () => {
  const { wiring, cleanup } = await wire('sklearn-model');
  try {
    assert.equal((wiring.ml || []).length, 1);
    const forest = model(wiring, 'RandomForestClassifier');
    assert.equal(forest.framework, 'scikit-learn');
    assert.equal(forest.args, 'n_estimators=200, max_depth=8');
    assert.deepEqual(
      forest.weights.map((item: any) => `${item.mode}:${item.site.file}:${item.file}`),
      ['write:train.py:forest.joblib', 'read:predict.py:forest.joblib'],
    );
    assert.deepEqual(forest.trained[0].data, ['cases.csv']);
    assert.deepEqual(forest.used, [{ site: forest.used[0].site, next: 8 }]);
    assert.equal(forest.used[0].site.symbol, 'flag');
  } finally {
    cleanup();
  }
});

test('Hugging Face and ONNX models are found with what they load; a tokenizer is not a model', async () => {
  const { wiring, cleanup } = await wire('hf-onnx');
  try {
    assert.deepEqual((wiring.ml || []).map((item) => item.name).sort(), [
      'AutoModelForSequenceClassification',
      'InferenceSession',
    ]);
    const hf = model(wiring, 'AutoModelForSequenceClassification');
    assert.equal(hf.weights[0].file, 'distilbert-base-uncased');
    assert.equal(hf.used[0].next, 9, 'the argmax that picks the label');
    const onnx = model(wiring, 'InferenceSession');
    assert.equal(onnx.framework, 'ONNX Runtime');
    assert.equal(onnx.weights[0].file, 'encoder.onnx');
    assert.equal(onnx.used[0].site.symbol, 'embed');
  } finally {
    cleanup();
  }
});

test('nothing is a model or an AI call by its name alone: a pydantic Model, a predict() on a plain class, a pickled settings file', async () => {
  const { wiring, cleanup } = await wire('not-models');
  try {
    assert.deepEqual(wiring.ml, []);
    assert.deepEqual(wiring.ai, []);
    assert.deepEqual(wiring.saved, []);
  } finally {
    cleanup();
  }
});

test('an AI address and models kept in a settings file: each call is seen, with the models it really asks', async () => {
  const { wiring, cleanup } = await wire('panel');
  try {
    const models = (symbol: string) => (call(wiring, symbol)?.models || []).map((item: any) => item.value);
    assert.deepEqual(wiring.ai.map((item) => item.site.symbol).sort(), [
      'final_answer',
      'first_answers',
      'name_the_chat',
      'rate_answers',
      'sum_up',
    ]);
    // A list in a constant is every model asked; one constant is one model; a name written at the
    // call is that call's alone, though the variable it is assigned to (`reply`) is used everywhere.
    assert.deepEqual(models('first_answers'), ['openai/gpt-5.2', 'x-ai/grok-4']);
    assert.deepEqual(models('final_answer'), ['anthropic/claude-sonnet-4.5']);
    assert.deepEqual(models('name_the_chat'), ['google/gemini-2.5-flash']);
    assert.deepEqual(call(wiring, 'final_answer').pieces[0].slots, ['question', 'answers']);
  } finally {
    cleanup();
  }
});

test("two values handed back together (ratings, seats = await rate_answers(…)): only the one made from the model's reply is its answer", async () => {
  const { wiring, cleanup } = await wire('panel');
  try {
    const lineage = Object.values(wiring.lineage || {}).find(
      (one: any) => one.file === 'app/panel.py' && one.parts[0]?.from.text?.startsWith('Say in two sentences'),
    ) as any;
    const from = lineage.parts[0].from.fill.map((one: any) => [
      one.param,
      one.callers[0].from.kind,
      one.callers[0].from.symbol,
    ]);
    assert.deepEqual(from[0], ['ratings', 'ai', 'rate_answers']);
    assert.equal(from[1][0], 'seats');
    assert.notEqual(from[1][1], 'ai', 'seats is made from what was handed in, not from the reply');
  } finally {
    cleanup();
  }
});
