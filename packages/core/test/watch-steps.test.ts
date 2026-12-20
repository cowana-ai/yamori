// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped map rows.
// Steps that joined the map with no model call (reconcile growth) get a draft text; with
// the local agent on, its on-device model words them. Only drafts: never founder text or a
// step a refresh has rewritten. Off, lite or gated: the draft stays.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { answerMove, draftedSteps, markAsked, placeStep, settleDraft, unplacedSteps } from '../src/stages/drafted.ts';
import { reconcileMap } from '../src/stages/reconcile.ts';
import { acceptPlacement, placeSchema } from '../src/watch/place-step.ts';
import { watchSettings } from '../src/watch/service.ts';
import { acceptStepText, copiesInstructions, STEP_TEXT_SCHEMA, stepTextTask } from '../src/watch/step-text.ts';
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

// record_attempt calls a new write_line: both join, write_line nested under it.
const NESTED = ACTOR.replace(
  '    line = f"{step}"\n    return line\n',
  '    line = f"{step}"\n    write_line(line)\n    return line\n\n\ndef write_line(line):\n    text = line.strip()\n    print(text)\n    return text\n',
);

// The map grows by record_attempt (no docstring: its draft is its name in words).
async function grown(ctx: any, source = ACTOR, added = ['record_attempt']) {
  const scan = () => project.scanFolder(ctx.root, undefined, new project.Indexer());
  const options = (graph: any, existed: boolean) => ({
    db: ctx.db,
    graph,
    readText: (file: string) => fs.readFileSync(path.join(ctx.root, file), 'utf8'),
    exists: (file: string) => fs.existsSync(path.join(ctx.root, file)),
    existedAtBase: async () => existed,
  });
  await reconcileMap(options(await scan(), true));
  fs.writeFileSync(path.join(ctx.root, 'agent/actor.py'), source);
  const graph = await scan();
  const result = await reconcileMap(options(graph, false));
  assert.deepEqual(
    result.added.map((item) => item.symbol),
    added,
  );
  return graph;
}
const stepText = (ctx: any, symbol: string) =>
  ctx.db.steps('run-agent').find((step: any) => step.symbol === symbol)?.what;

async function setup(
  runtime: any,
  reply: (request: any) => string,
  { source = ACTOR, added = ['record_attempt'] } = {},
) {
  const ctx = await mapped();
  const graph = await grown(ctx, source, added);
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
// Words for a step; for its place, the given answer (else: where it is).
const isPlace = (request: any) => !!request.schema?.properties?.stage;
const words =
  (text: string, place: any = { stage: 'act', after: null, reason: 'It fits here.' }) =>
  (request: any) =>
    JSON.stringify(isPlace(request) ? place : { what: text });
const stageOf = (ctx: any, symbol: string) =>
  ctx.db.steps('run-agent').find((step: any) => step.symbol === symbol)?.stage_id;
// Idle work until it turns to card drafts: the kinds it took.
async function drain(watcher: any) {
  const kinds: string[] = [];
  for (let round = 0; round < 10; round++) {
    const pick = await watcher.idleWork();
    await watcher.queue.idle();
    if (pick?.kind !== 'step' && pick?.kind !== 'place') break;
    kinds.push(`${pick.kind}:${pick.symbol}`);
  }
  return kinds;
}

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
    // Worded: next, where it belongs. Its own stage: it stays, and is not asked again.
    const place = await watcher.idleWork();
    assert.deepEqual([place?.kind, place?.symbol], ['place', 'record_attempt']);
    await watcher.queue.idle();
    assert.equal(stageOf(ctx, 'record_attempt'), 'act');
    assert.deepEqual(unplacedSteps(ctx.db), []);
    // Nothing left for the map: the next idle look drafts a card instead.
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
  // Each loop attempt also gets one forced answer: five answers in three attempts.
  const bad = [
    '{"what": "record_attempt(step)"}',
    '{"what": "Logs"}',
    '{"what": "Calls recordAttempt on the step"}',
    '{"what": "write_line(attempt)"}',
    '{"what": "Saves"}',
  ];
  const { ctx, watcher, requests } = await setup(model(), () => bad.shift() ?? '{"what":"x"}');
  try {
    assert.equal((await watcher.idleWork())?.kind, 'step');
    await watcher.queue.idle();
    assert.equal(requests.length, 5);
    assert.equal(bad.length, 0, 'every answer was asked for, never a sixth');
    assert.equal(stepText(ctx, 'record_attempt'), 'Record attempt');
    assert.equal(draftedSteps(ctx.db).length, 1, 'still a draft');
    assert.ok(watcher.db.skips().some((entry: any) => entry.kind === 'step'));
    assert.notEqual((await watcher.idleWork())?.kind, 'step', 'not tried again today');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('another stage is only suggested: the step moves, with the step under it, when the founder says yes', {
  skip,
}, async () => {
  const pick = { stage: 'evaluate', after: 1, reason: 'It keeps a record of results. Also more.' };
  const { ctx, watcher, requests } = await setup(model(), words('Write each attempt to the log', pick), {
    source: NESTED,
    added: ['record_attempt', 'write_line'],
  });
  try {
    const act = ctx.db.steps('run-agent', 'act').map((step: any) => [step.symbol, step.depth]);
    assert.deepEqual(act.slice(-2), [
      ['record_attempt', 1],
      ['write_line', 2],
    ]);
    assert.deepEqual(await drain(watcher), ['step:record_attempt', 'step:write_line', 'place:record_attempt']);
    // Nothing moved: a question waits on the map.
    assert.equal(stageOf(ctx, 'record_attempt'), 'act');
    const [question, ...more] = watcher.questions.open();
    assert.ok(question);
    assert.equal(more.length, 0);
    assert.equal(question?.kind, 'stage-move');
    assert.equal(question?.text, 'Move “Write each attempt to the log” from Act to Evaluate result?');
    assert.equal(question?.facts, 'It keeps a record of results.', 'its reason, one sentence');
    assert.deepEqual(
      [question?.place.part, question?.place.stage, question?.place.symbol, question?.place.to, question?.place.after],
      ['run-agent', 'act', 'record_attempt', 'evaluate', 1],
    );
    assert.deepEqual(unplacedSteps(ctx.db), [], 'asked once');
    assert.equal(await watcher.idleWork().then((next: any) => next?.kind), 'draft', 'not asked again');
    await watcher.queue.idle();
    // Yes (as the map's controller does it): it moves, the step under it too.
    watcher.questions.settle(question.id, 'yes');
    assert.equal(answerMove(ctx.db, question.place, 'yes'), 'evaluate');
    assert.deepEqual(
      ctx.db.steps('run-agent', 'evaluate').map((step: any) => [step.symbol, step.depth, step.parent ?? null]),
      [
        ['evaluate', 0, null],
        ['record_attempt', 0, null],
        ['write_line', 1, 'agent/actor.py#record_attempt'],
      ],
    );
    assert.ok(!ctx.db.steps('run-agent', 'act').some((step: any) => step.symbol === 'record_attempt'));
    assert.equal(stepText(ctx, 'record_attempt'), 'Write each attempt to the log', 'its words came along');
    assert.deepEqual([draftedSteps(ctx.db), unplacedSteps(ctx.db)], [[], []], 'done with both');
    assert.equal(answerMove(ctx.db, question.place, 'yes'), undefined, 'a second yes does nothing');
    const asked = requests.find(isPlace);
    assert.equal(asked.schema.properties.sure, undefined, 'no sure flag');
    const prompt = asked.messages.map((message: any) => message.content).join('\n');
    assert.ok(!/"sure"|\bsure:/.test(prompt), 'not asked for in the prompt either');
    assert.match(prompt, /id "act": Act \(where it is now\)/);
    assert.match(prompt, /id "evaluate": Evaluate result — Score\./);
    assert.match(prompt, /The step: Write each attempt to the log/);
    assert.ok(!/\d\. Write each attempt/.test(prompt), 'the step itself is not listed as a choice');
    assert.deepEqual(
      asked.schema.properties.stage.enum,
      ['act', 'plan', 'evaluate'],
      'only real stages, its own first',
    );
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('the founder keeps it, or the step changed before the answer: it stays', { skip }, async () => {
  for (const change of ['dismiss', 'refresh'] as const) {
    const { ctx, watcher } = await setup(
      model(),
      words('Write each attempt to the log', { stage: 'plan', after: null, reason: 'It plans.' }),
    );
    try {
      await drain(watcher);
      const [question] = watcher.questions.open();
      assert.ok(question);
      assert.equal(question?.place.to, 'plan');
      if (change === 'refresh') ctx.db.run("UPDATE steps SET what = 'Log the attempt' WHERE symbol = 'record_attempt'");
      watcher.questions.settle(question.id, change === 'dismiss' ? 'dismiss' : 'yes');
      assert.equal(answerMove(ctx.db, question.place, change === 'dismiss' ? 'dismiss' : 'yes'), undefined);
      assert.equal(stageOf(ctx, 'record_attempt'), 'act', change);
      assert.deepEqual(unplacedSteps(ctx.db), [], 'settled');
    } finally {
      watcher.stop();
      ctx.cleanup();
    }
  }
});

test('a pinned stage or a refresh in between: the step stays', { skip }, async () => {
  const ctx = await mapped();
  try {
    await grown(ctx);
    assert.ok(settleDraft(ctx.db, 'run-agent', 'agent/actor.py', 'record_attempt', 'Write each attempt to the log'));
    ctx.db.updateStage('run-agent', 'evaluate', { pinned: true });
    const [unplaced] = unplacedSteps(ctx.db);
    assert.deepEqual(
      unplaced?.stages.map((stage) => stage.id),
      ['act', 'plan'],
      'a pinned stage is no choice',
    );
    assert.equal(placeStep(ctx.db, 'run-agent', 'agent/actor.py', 'record_attempt', { stage: 'evaluate' }), undefined);
    assert.equal(stageOf(ctx, 'record_attempt'), 'act');
    assert.deepEqual(unplacedSteps(ctx.db), [], 'asked once');
  } finally {
    ctx.cleanup();
  }
  const raced = await mapped();
  try {
    await grown(raced);
    settleDraft(raced.db, 'run-agent', 'agent/actor.py', 'record_attempt', 'Write each attempt to the log');
    assert.equal(unplacedSteps(raced.db).length, 1);
    raced.db.run("UPDATE steps SET what = 'Log the attempt' WHERE symbol = 'record_attempt'");
    assert.equal(placeStep(raced.db, 'run-agent', 'agent/actor.py', 'record_attempt', { stage: 'plan' }), undefined);
    assert.equal(stageOf(raced, 'record_attempt'), 'act', 'a refresh wrote it since: left alone');
  } finally {
    raced.cleanup();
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

test('words copied from the instructions are refused, and never offered back as a draft', () => {
  for (const what of [
    'Check the payment went through',
    '"Check the payment went through."',
    'Say what it most likely does',
    'Check build save or send',
  ]) {
    assert.ok(copiesInstructions(what), what);
    assert.throws(() => acceptStepText({ what }), /repeats the instructions/, what);
  }
  for (const what of ['Check the report file was written', 'Save the payment record', 'Build the list'])
    assert.equal(copiesInstructions(what), false, what);
  const task = stepTextTask({
    file: 'a.py',
    symbol: 'make_list',
    source: ['def make_list():', '    return []'],
    start: 1,
    draft: 'Check the payment went through',
    stageName: 'Load',
  });
  assert.doesNotMatch(task.system, /for example "/, 'no sentence to copy');
  assert.doesNotMatch(task.user, /payment|draft text/, 'a copied draft is left out');
});

test('a step worded with copied words is worded again; the move question quoting them goes, and its place is checked again', {
  skip,
}, async () => {
  const { ctx, watcher } = await setup(model(), words('Write each attempt to the audit log.'));
  try {
    // As an older Yamori left it: words copied from its instructions, and a move question
    // quoting them.
    assert.ok(settleDraft(ctx.db, 'run-agent', 'agent/actor.py', 'record_attempt', 'Check the payment went through'));
    markAsked(ctx.db, 'run-agent', 'agent/actor.py', 'record_attempt');
    const key = 'move:run-agent|agent/actor.py#record_attempt';
    watcher.questions.add({
      kind: 'stage-move',
      key,
      names: ['record_attempt'],
      facts: 'It fits there.',
      template: 'Move “Check the payment went through” from Act to Plan?',
      place: {
        part: 'run-agent',
        stage: 'act',
        file: 'agent/actor.py',
        symbol: 'record_attempt',
        to: 'plan',
        after: null,
      },
    });
    assert.deepEqual(
      draftedSteps(ctx.db).map((step) => step.symbol),
      ['record_attempt'],
      'to be worded again',
    );
    assert.deepEqual(unplacedSteps(ctx.db), [], 'its place waits for its words');
    await watcher.catchUp();
    assert.equal(
      watcher.questions.open().filter((row) => row.key === key).length,
      0,
      'the question quoting copied words is withdrawn',
    );
    assert.deepEqual(await drain(watcher), ['step:record_attempt', 'place:record_attempt']);
    assert.equal(stepText(ctx, 'record_attempt'), 'Write each attempt to the audit log');
    assert.deepEqual(draftedSteps(ctx.db), []);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('the place check: only stages of the part; a step number that is not one means last', () => {
  const ids = ['act', 'plan'];
  assert.ok(checkJson(placeSchema(ids), { stage: 'billing', after: null }), 'not a stage of the part');
  assert.equal(checkJson(placeSchema(ids), { stage: 'plan', after: 2, reason: 'x', extra: 1 }), undefined);
  assert.equal(placeSchema(ids).properties?.sure, undefined);
  assert.throws(() => acceptPlacement({ stage: 'billing' }, ids), /one of/);
  assert.deepEqual(acceptPlacement({ stage: 'plan', after: 0 }, ids), { stage: 'plan', after: null, reason: '' });
});
