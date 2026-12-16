// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and fake hosts.
// W2 of the local agent (docs/specs/local-agent): the loop with in-process read-only
// tools, three attempts then a skip, the single-prompt fallback, and the activity words.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { type Chat, READ_ONLY_TOOLS, runLocalAgent } from '../src/ai/local-agent.ts';
import { draftTask } from '../src/watch/draft.ts';
import { definitionsOf, functionContext } from '../src/watch/prefill.ts';
import { type Activity, AgentQueue, stepWords, type WorkItem } from '../src/watch/queue.ts';
import { WatchStore } from '../src/watch/store.ts';
import { inProcessTools } from '../src/watch/tools.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

async function setup() {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const def = definitionsOf(ctx.graph, 'agent/actor.py').find((item) => item.name === 'act') as any;
  const context = functionContext({
    root: ctx.root,
    graph: ctx.graph,
    rel: 'agent/actor.py',
    def,
    binNote: 'Act: Run each step.',
  });
  return { ...ctx, store, def, context, tools: inProcessTools({ store, root: ctx.root }) };
}
// A scripted model: each reply in turn; records every request.
function script(replies: any[]) {
  const requests: any[] = [];
  const chat: Chat = async (request) => {
    requests.push({
      tools: request.tools?.map((tool) => tool.name) ?? [],
      messages: request.messages.length,
      schema: !!request.schema,
    });
    const next = replies.shift();
    if (next === undefined) throw new Error('no more scripted replies');
    if (next instanceof Error) throw next;
    return typeof next === 'string' ? { content: next, toolCalls: [] } : { content: '', toolCalls: next };
  };
  return { chat, requests };
}
const CARD = (start: number, end: number) =>
  JSON.stringify({
    purpose: 'Runs every step of a plan and keeps the results.',
    steps: [
      { text: 'Run each step in turn', lines: [start, end] },
      { text: 'likely returns the results in order', lines: [90, 95] },
    ],
    inputs: null,
    returns: null,
  });
const item = (ctx: any, persisted: any[]): WorkItem => ({
  key: 'draft:agent/actor.py#act',
  kind: 'draft',
  where: 'Act',
  target: 'act()',
  file: 'agent/actor.py',
  line: ctx.context.start,
  end: ctx.context.end,
  doing: 'Drafting card for act()',
  skipped: 'Skipped drafting act()',
  tools: ['read_source', 'find_symbol', 'file_info', 'get_pseudocode', 'tests_for'],
  task: () => draftTask(ctx.context),
  persist: (value) => {
    persisted.push(value);
    return undefined;
  },
});
const model = { kind: 'model' as const, runtime: { kind: 'bundled' as const }, url: 'http://127.0.0.1:1' };

test('a fixture function yields a valid card with real line links, reading through in-process tools', {
  skip,
}, async () => {
  const ctx = await setup();
  const watch = new WatchStore(ctx.root);
  try {
    assert.match(ctx.context.window, /def act\(steps\):/);
    assert.ok(ctx.context.callees.some((line: string) => line.startsWith('run_step')));
    const { chat, requests } = script([
      [{ id: '1', name: 'read_source', arguments: { path: 'agent/actor.py', start_line: 4, end_line: 5 } }],
      CARD(ctx.context.start, ctx.context.end),
    ]);
    const persisted: any[] = [];
    const seen: Activity[] = [];
    const queue = new AgentQueue({
      acquire: async () => model,
      store: watch,
      tools: ctx.tools,
      chat: () => chat,
      onActivity: (a) => seen.push(a),
    });
    queue.enqueue(item(ctx, persisted));
    await queue.pump();
    assert.equal(persisted.length, 1);
    assert.deepEqual(persisted[0].steps[0].lines, [ctx.context.start, ctx.context.end]);
    assert.equal(persisted[0].steps[1].lines, null, 'a link outside the function is dropped, never invented');
    assert.deepEqual(requests[0].tools, [...READ_ONLY_TOOLS]);
    assert.ok(
      seen.some((a) => a.word === 'Reading' && a.steps.includes('Reading actor.py L4–5')),
      'shows Reading…',
    );
    const last = seen.at(-1) as Activity;
    assert.equal(last.state, 'done');
    assert.deepEqual(last.steps, ['Reading actor.py L4–5', 'Drafting card for act()']);
    assert.equal(last.attempt, 1);
    assert.deepEqual(watch.skips(), []);
  } finally {
    watch.close();
    ctx.cleanup();
  }
});

test('three failures skip the item: never a fourth attempt, a skip log line, no error', { skip }, async () => {
  const ctx = await setup();
  const watch = new WatchStore(ctx.root);
  try {
    // Each loop attempt gets one forced answer without tools before it fails.
    const { chat, requests } = script([
      'not json',
      'not json',
      '{"purpose": 3}',
      '{"purpose": 3}',
      'still not json',
      CARD(4, 5),
    ]);
    const persisted: any[] = [];
    const seen: Activity[] = [];
    const queue = new AgentQueue({
      acquire: async () => model,
      store: watch,
      tools: ctx.tools,
      chat: () => chat,
      onActivity: (a) => seen.push(a),
    });
    queue.enqueue(item(ctx, persisted));
    await queue.pump();
    assert.equal(requests.length, 5, 'three attempts, never a fourth');
    assert.deepEqual(
      requests.map((r) => r.tools.length),
      [5, 0, 5, 0, 0],
      'two loop attempts, each with a forced answer, then the single-prompt fallback',
    );
    assert.equal(persisted.length, 0);
    const [entry] = watch.skips();
    assert.deepEqual(
      { ...entry, at: 0 },
      { kind: 'draft', target: 'draft:agent/actor.py#act', attempts: 3, error: 'json', at: 0 },
    );
    const last = seen.at(-1) as Activity;
    assert.equal(last.state, 'skipped');
    assert.equal(last.word, 'Giving up');
    assert.deepEqual(last.steps, [
      'Drafting card for act()',
      'Try 2 of 3',
      'Drafting card for act()',
      'Try 3 of 3',
      'Drafting card for act()',
      'Skipped drafting act()',
    ]);
    assert.deepEqual([...new Set(seen.map((a) => a.attempt))], [1, 2, 3]);
  } finally {
    watch.close();
    ctx.cleanup();
  }
});

test('a model without tools takes the single-prompt path for every attempt', { skip }, async () => {
  const ctx = await setup();
  const watch = new WatchStore(ctx.root);
  try {
    const noTools = {
      kind: 'model' as const,
      runtime: { kind: 'ollama' as const, tools: false },
      url: 'http://127.0.0.1:1',
    };
    const { chat, requests } = script(['nope', CARD(4, 5)]);
    const persisted: any[] = [];
    const queue = new AgentQueue({ acquire: async () => noTools, store: watch, tools: ctx.tools, chat: () => chat });
    queue.enqueue(item(ctx, persisted));
    await queue.pump();
    assert.deepEqual(
      requests.map((r) => r.tools.length),
      [0, 0],
    );
    assert.ok(
      requests.every((r) => r.schema && r.messages === 1),
      'one prefilled message with the schema',
    );
    assert.equal(persisted.length, 1);

    // A server that refuses tools turns the rest of the item into the fallback.
    const refusing = script([Object.assign(new Error('tools'), {}), CARD(4, 5)]);
    const { ModelError } = await import('../src/ai/ollama.ts');
    refusing.chat = (async (request: any) => {
      refusing.requests.push({ tools: request.tools?.map((t: any) => t.name) ?? [] });
      if (request.tools?.length) throw new ModelError('no-tools', 'HTTP 400: tools not supported');
      return { content: CARD(4, 5), toolCalls: [] };
    }) as Chat;
    const queue2 = new AgentQueue({
      acquire: async () => model,
      store: watch,
      tools: ctx.tools,
      chat: () => refusing.chat,
    });
    queue2.enqueue(item(ctx, persisted));
    await queue2.pump();
    assert.deepEqual(
      refusing.requests.map((r) => r.tools.length),
      [5, 0],
    );
    assert.equal(persisted.length, 2);
  } finally {
    watch.close();
    ctx.cleanup();
  }
});

test('save_pseudocode cannot be invoked: never offered, refused if named, the handler never runs', {
  skip,
}, async () => {
  const ctx = await setup();
  try {
    assert.throws(() => ctx.tools.tools(['save_pseudocode' as any]), /No read-only tool named save_pseudocode/);
    const before = fs.readdirSync(ctx.store).sort();
    const call = {
      id: 'x',
      name: 'save_pseudocode',
      arguments: { path: 'agent/actor.py', title: 't', summary: 's', sections: [] },
    };
    const { chat, requests } = script([[call], [call], CARD(4, 5)]);
    await assert.rejects(
      runLocalAgent({ task: draftTask(ctx.context), tools: ctx.tools.tools(['read_source']), chat }),
      (error: any) => error.kind === 'tool' && /second bad call to save_pseudocode/.test(error.message),
    );
    assert.equal(requests.length, 2, 'one error back, one retry, then the attempt fails');
    assert.deepEqual(fs.readdirSync(ctx.store).sort(), before, 'nothing was written');
  } finally {
    ctx.cleanup();
  }
});

test('a bad call gets one retry inside the attempt; the step cap forces an answer', { skip }, async () => {
  const ctx = await setup();
  try {
    const bad = { id: 'b', name: 'read_source', arguments: { path: 'agent/actor.py', start_line: 'four' } };
    const good = { id: 'g', name: 'read_source', arguments: { path: 'agent/actor.py', start_line: 4, end_line: 5 } };
    const retried = script([[bad], [good], CARD(4, 5)]);
    const result = await runLocalAgent({
      task: draftTask(ctx.context),
      tools: ctx.tools.tools(['read_source']),
      chat: retried.chat,
    });
    assert.equal(result.value.steps.length, 2);
    assert.equal(retried.requests.length, 3);

    // Eight new reads and still no answer: the loop makes the model answer without tools.
    const reads = Array.from({ length: 8 }, (_, i) => [
      { id: `r${i}`, name: 'read_source', arguments: { path: 'agent/actor.py', start_line: 1 + i, end_line: 2 + i } },
    ]);
    const looping = script([...reads, CARD(4, 5)]);
    const capped = await runLocalAgent({
      task: draftTask(ctx.context),
      tools: ctx.tools.tools(['read_source']),
      chat: looping.chat,
      maxSteps: 8,
    });
    assert.equal(capped.forced, 'steps');
    assert.equal(looping.requests.length, 9);
    assert.deepEqual(looping.requests.at(-1), { tools: [], messages: 1, schema: true });
  } finally {
    ctx.cleanup();
  }
});

test("Yamori's own server answers before its context fills; another server is not guessed", { skip }, async () => {
  const ctx = await setup();
  const watch = new WatchStore(ctx.root);
  try {
    const read = { id: 'g', name: 'read_source', arguments: { path: 'agent/actor.py', start_line: 4, end_line: 5 } };
    const run = async (runtime: any) => {
      const requests: any[] = [];
      const chat: Chat = async (request) => {
        requests.push({ tools: request.tools?.length ?? 0, messages: request.messages.length });
        // A prompt of 7000 tokens: past 75% of the 8192 Yamori starts its server with.
        if (requests.length === 1) return { content: '', toolCalls: [read], usage: { input: 7000, output: 10 } };
        return { content: CARD(4, 5), toolCalls: [] };
      };
      const persisted: any[] = [];
      const queue = new AgentQueue({
        acquire: async () => ({ ...model, runtime }),
        store: watch,
        tools: ctx.tools,
        chat: () => chat,
      });
      queue.enqueue(item(ctx, persisted));
      await queue.pump();
      assert.equal(persisted.length, 1);
      return requests;
    };
    assert.deepEqual(await run({ kind: 'bundled' }), [
      { tools: 5, messages: 2 },
      { tools: 0, messages: 1 },
    ]);
    assert.deepEqual(await run({ kind: 'llama-server', tools: true }), [
      { tools: 5, messages: 2 },
      { tools: 5, messages: 4 },
    ]);
  } finally {
    watch.close();
    ctx.cleanup();
  }
});

test('a closed gate keeps one retry: jobs queued while it waits join the wait', async (t) => {
  // Before, each job queued during a wait looked at the gate again and started a retry that
  // never stopped: a busy session left 18 retries, each logging "local agent waits" every minute.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let checks = 0;
  const logged: string[] = [];
  const queue = new AgentQueue({
    acquire: async () => {
      checks++;
      return { kind: 'deferred', gate: { ok: false, reason: 'memory', detail: '2.9 GB free, needs 5.0 GB' } };
    },
    store: { skip() {} },
    tools: { tools: () => [] },
    chat: () => async () => ({ content: '{}', toolCalls: [] }),
    retryMs: 60_000,
    log: (message) => logged.push(message),
  });
  const job = (n: number): WorkItem => ({
    ...item({ context: { start: 1, end: 2 } }, []),
    key: `draft:agent/actor.py#act${n}`,
    task: () => ({ system: '', user: '', schema: {}, temperature: 0 }),
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  queue.enqueue(job(0));
  await settle();
  assert.equal(checks, 1);
  for (let n = 1; n <= 5; n++) queue.enqueue(job(n));
  await settle();
  assert.equal(checks, 1, 'jobs queued during the wait do not look at the gate again');
  assert.equal(queue.size, 6, 'they wait with it');
  // A pump while a retry waits replaces that retry.
  await queue.pump();
  assert.equal(checks, 2);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(checks, 3, 'one retry a minute');
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(checks, 4);
  assert.deepEqual(logged, Array(4).fill('local agent waits: 2.9 GB free, needs 5.0 GB'));
  queue.stop();
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(checks, 4, 'stopped: no retry');
});

test('lite and a closed gate run nothing; steps are in plain words', async () => {
  let called = 0;
  const chat: Chat = async () => {
    called++;
    return { content: '{}', toolCalls: [] };
  };
  const host = { tools: () => [] };
  const store = { skip() {} };
  const lite = new AgentQueue({
    acquire: async () => ({ kind: 'lite', reason: 'no model' }),
    store,
    tools: host,
    chat: () => chat,
  });
  lite.enqueue({
    ...item({ context: { start: 1, end: 2 } }, []),
    task: () => ({ system: '', user: '', schema: {}, temperature: 0 }),
  });
  await lite.pump();
  assert.equal(lite.size, 0);
  const waiting = new AgentQueue({
    acquire: async () => ({ kind: 'deferred', gate: { ok: false, reason: 'battery', detail: 'on battery' } }),
    store,
    tools: host,
    chat: () => chat,
    retryMs: 60_000,
  });
  waiting.enqueue({
    ...item({ context: { start: 1, end: 2 } }, []),
    task: () => ({ system: '', user: '', schema: {}, temperature: 0 }),
  });
  await waiting.pump();
  assert.equal(waiting.size, 1, 'deferred, not dropped');
  waiting.stop();
  assert.equal(called, 0);
  assert.equal(
    stepWords('read_source', { path: 'src/billing.ts', start_line: 40, end_line: 80 }),
    'Reading billing.ts L40–80',
  );
  assert.equal(stepWords('find_symbol', { name: 'retry' }), 'Checking who calls retry()');
  assert.equal(stepWords('read_source', { path: 'src/billing.ts', symbol: 'retry' }), 'Reading retry() in billing.ts');
});
