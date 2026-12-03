// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped map rows.
// Steps that joined the map with no model call (reconcile growth) get a draft text; with
// the local agent on, its on-device model words them. Only drafts: never founder text or a
// step a refresh has rewritten. Off, lite or gated: the draft stays.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { draftedSteps } from '../src/stages/drafted.ts';
import { reconcileMap } from '../src/stages/reconcile.ts';
import { watchSettings } from '../src/watch/service.ts';
import { acceptStepText, STEP_TEXT_SCHEMA, stepTextTask } from '../src/watch/step-text.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const { checkJson } = require('../src/ai/json-check.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const probe = (over: any = {}) => ({
  platform: 'linux' as const,
  onAC: async () => true,
  cpu: async () => 0.1,
  loadavg: () => [0],
  cores: () => 8,
  freemem: () => 16e9,
  ...over,
});
const model = (over: any = {}) => ({
  detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'scripted' }),
  probe: probe(over),
});
const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model set up' }), probe: probe() };

const ACTOR =
  'from agent.tools import call_tool\n\n\ndef act(steps):\n    return [run_step(step) for step in steps]\n\n\ndef run_step(step):\n    record_attempt(step)\n    return call_tool("search", step)\n\n\ndef record_attempt(step):\n    line = f"{step}"\n    return line\n';

// The map grows by record_attempt (no docstring: its draft is its name in words).
async function grown(ctx: any) {
  const scan = () => project.scanFolder(ctx.root, undefined, new project.Indexer());
  const options = (graph: any, existed: boolean) => ({
    db: ctx.db,
    graph,
    readText: (file: string) => fs.readFileSync(path.join(ctx.root, file), 'utf8'),
    exists: (file: string) => fs.existsSync(path.join(ctx.root, file)),
    existedAtBase: async () => existed,
  });
  await reconcileMap(options(await scan(), true));
  fs.writeFileSync(path.join(ctx.root, 'agent/actor.py'), ACTOR);
  const graph = await scan();
  const result = await reconcileMap(options(graph, false));
  assert.deepEqual(
    result.added.map((item) => item.symbol),
    ['record_attempt'],
  );
  return graph;
}
const stepText = (ctx: any, symbol: string) =>
  ctx.db.steps('run-agent').find((step: any) => step.symbol === symbol)?.what;

async function setup(runtime: any, reply: (request: any) => string, { grow = true } = {}) {
  const ctx = await mapped();
  const graph = grow ? await grown(ctx) : ctx.graph;
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => graph);
  const requests: any[] = [];
  const chat = async (request: any) => {
    requests.push(request);
    return { content: reply(request), toolCalls: [] };
  };
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    queue: { chat: () => chat, retryMs: 60_000 },
  });
  await watcher.start({ watch: false, drafts: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { ctx, watcher, requests };
}
const words = (text: string) => () => JSON.stringify({ what: text });

test('reconcile records each added step as a draft, with where its text came from', { skip }, async () => {
  const ctx = await mapped();
  try {
    await grown(ctx);
    assert.equal(stepText(ctx, 'record_attempt'), 'Record attempt');
    const [draft, ...rest] = draftedSteps(ctx.db);
    assert.equal(rest.length, 0);
    assert.deepEqual(
      [draft?.symbol, draft?.from, draft?.what, draft?.stage, draft?.caller],
      ['record_attempt', 'name', 'Record attempt', 'act', 'agent/actor.py#run_step'],
    );
  } finally {
    ctx.cleanup();
  }
});

test('with a model, the local agent words a drafted step from its code and its caller step', { skip }, async () => {
  const { ctx, watcher, requests } = await setup(model(), words('Write each attempt to the audit log.'));
  try {
    ctx.db.run(
      'UPDATE steps SET what = ? WHERE workflow_id = ? AND symbol = ?',
      'Run one step through the search tool',
      'run-agent',
      'run_step',
    );
    const pick = await watcher.idleWork();
    assert.deepEqual([pick?.kind, pick?.symbol], ['step', 'record_attempt'], 'a drafted step comes before card drafts');
    await watcher.queue.idle();
    assert.equal(stepText(ctx, 'record_attempt'), 'Write each attempt to the audit log');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].tools?.length ?? 0, 0, 'no tools: the context is given');
    const prompt = requests[0].messages.map((message: any) => message.content).join('\n');
    assert.match(prompt, /def record_attempt\(step\):/, 'its code');
    assert.match(prompt, /Record attempt/, 'its draft');
    assert.match(prompt, /"Act"/, 'its stage');
    assert.match(prompt, /The step it belongs to: Run one step through the search tool/, 'its caller step');
    assert.deepEqual(draftedSteps(ctx.db), [], 'no longer a draft');
    // Nothing left to word: the next idle look drafts a card instead.
    const next = await watcher.idleWork();
    assert.equal(next?.kind, 'draft');
    await watcher.queue.idle();
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('founder text and a step a refresh rewrote are never touched', { skip }, async () => {
  const { ctx, watcher, requests } = await setup(model(), words('Write each attempt to the log'));
  try {
    ctx.db.setStepText('run-agent', 'agent/actor.py', 'record_attempt', 'Keep a record of every try');
    assert.deepEqual(draftedSteps(ctx.db), [], 'founder text: not a draft');
    assert.notEqual((await watcher.idleWork())?.kind, 'step');
    await watcher.queue.idle();
    assert.equal(stepText(ctx, 'record_attempt'), 'Keep a record of every try');
    assert.ok(!requests.some((request) => request.schema === STEP_TEXT_SCHEMA));
  } finally {
    watcher.stop();
    ctx.cleanup();
  }

  // A refresh lands while the model is writing: its words stay.
  let refresh: () => void = () => {};
  const raced = await setup(model(), (request) => {
    if (request.schema?.properties?.what) refresh();
    return JSON.stringify({ what: 'Write each attempt to the log' });
  });
  try {
    refresh = () =>
      raced.ctx.db.run(
        'UPDATE steps SET what = ? WHERE workflow_id = ? AND symbol = ?',
        'Log the attempt with its time',
        'run-agent',
        'record_attempt',
      );
    assert.equal((await raced.watcher.idleWork())?.kind, 'step');
    await raced.watcher.queue.idle();
    assert.equal(stepText(raced.ctx, 'record_attempt'), 'Log the attempt with its time');
    assert.deepEqual(draftedSteps(raced.ctx.db), []);
  } finally {
    raced.watcher.stop();
    raced.ctx.cleanup();
  }
});

test('lite: no model is asked and the draft stays', { skip }, async () => {
  const { ctx, watcher, requests } = await setup(lite, words('Write each attempt to the log'));
  try {
    assert.equal(await watcher.idleWork(), undefined);
    const [draft] = draftedSteps(ctx.db);
    assert.equal(watcher.rewriteStep(draft as any), false);
    await watcher.queue.idle();
    assert.equal(requests.length, 0);
    assert.equal(stepText(ctx, 'record_attempt'), 'Record attempt');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('on battery the item waits for the gate; nothing is written', { skip }, async () => {
  const { ctx, watcher, requests } = await setup(
    model({ onAC: async () => false }),
    words('Write each attempt to the log'),
  );
  try {
    assert.equal((await watcher.idleWork())?.kind, 'step');
    await watcher.queue.idle();
    assert.equal(watcher.queue.size, 1, 'deferred, not dropped');
    assert.equal(requests.length, 0);
    assert.equal(stepText(ctx, 'record_attempt'), 'Record attempt');
    assert.equal(await watcher.idleWork(), undefined, 'queued work first: idle work waits');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('answers that are not everyday words fail; after three the draft stays and waits a day', { skip }, async () => {
  const bad = ['{"what": "record_attempt(step)"}', '{"what": "Logs"}', '{"what": "Calls recordAttempt on the step"}'];
  const { ctx, watcher, requests } = await setup(model(), () => bad.shift() ?? '{"what":"x"}');
  try {
    assert.equal((await watcher.idleWork())?.kind, 'step');
    await watcher.queue.idle();
    assert.equal(requests.length, 3);
    assert.equal(stepText(ctx, 'record_attempt'), 'Record attempt');
    assert.equal(draftedSteps(ctx.db).length, 1, 'still a draft');
    assert.ok(watcher.db.skips().some((entry: any) => entry.kind === 'step'));
    assert.notEqual((await watcher.idleWork())?.kind, 'step', 'not tried again today');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('the step text check: 3 to 10 words, no code names, tidy', () => {
  assert.equal(acceptStepText({ what: '  "write each attempt to the log."  ' }), 'Write each attempt to the log');
  assert.equal(acceptStepText({ what: 'Push the branch to GitHub' }), 'Push the branch to GitHub');
  // Long but good: its first clause.
  assert.equal(
    acceptStepText({ what: 'Checks each log line for validity, skips broken ones, keeps only good ones in order' }),
    'Checks each log line for validity',
  );
  for (const what of [
    'Logs',
    'Calls record_attempt',
    'Calls getUser for the id',
    'Run `x` now',
    'one two three four five six seven eight nine ten eleven',
  ])
    assert.throws(() => acceptStepText({ what }), /words|code/, what);
  assert.equal(checkJson(STEP_TEXT_SCHEMA, { what: 'Write it down' }), undefined);
  assert.ok(checkJson(STEP_TEXT_SCHEMA, { what: 'x'.repeat(200) }));
  const long = Array.from({ length: 200 }, (_, index) => `    value_${index} = ${index}`);
  const task = stepTextTask({
    file: 'a.py',
    symbol: 'big',
    source: ['def big():', ...long],
    start: 10,
    draft: 'Big',
    stageName: 'Load',
  });
  assert.ok(task.user.length < 4400, 'the code is bounded');
  assert.match(task.user, /… \(cut\)/);
});
