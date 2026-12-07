// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and the untyped stage store.
// Behaviours you kept go to the local agent's backlog (problems/backlog.ts): it finds the line
// in the code now and the map's stage that holds it, and adds the behaviour to that stage's
// description in one sentence (watch/enrich.ts), checked like a note patch. Lite leaves the
// backlog waiting; a pinned stage and a line that is gone are left alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KeptBacklog, type KeptItem, keptItemOf, keptLine } from '../src/problems/backlog.ts';
import { enrichTask } from '../src/watch/enrich.ts';
import { watchSettings } from '../src/watch/service.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
// The backlog lives under Yamori's home: a temp one here, never the real ~/.yamori.
process.env.YAMORI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-home-'));
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, dbPath } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
const model = {
  detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'scripted' }),
  probe: {
    platform: 'linux' as const,
    onAC: async () => true,
    cpu: async () => 0.1,
    loadavg: () => [0],
    cores: () => 8,
    freemem: () => 16e9,
  },
  spawn: () => ({}) as any,
};
async function watcherFor(ctx: any, runtime: any, chat?: any) {
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    ...(chat ? { queue: { chat: () => chat } } : {}),
  });
  await watcher.start({ watch: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return watcher;
}
const LINE = 'return [run_step(step) for step in steps]';
const kept = (over: Partial<KeptItem> = {}): KeptItem => ({
  id: 'k1',
  behaviour: 'Empty steps are skipped.',
  file: 'agent/actor.py',
  line: LINE,
  sessionId: 'c1',
  agent: 'claude',
  keptAt: 1,
  state: 'waiting',
  ...over,
});

test('a kept decision becomes a backlog item: its behaviour (without what you asked) and the line that shows it; the panel says where it stands', () => {
  const item = keptItemOf(
    {
      id: 'p1',
      kind: 'assumed',
      group: 'weird',
      sentence: 'Starter customers can now pay yearly. You asked for Pro and Team.',
      facts: { behaviour: 'Starter customers can now pay yearly.' },
      evidence: [
        { type: 'log', text: 'You asked: “Add a yearly plan.”', file: '/logs/c1.jsonl', line: 1 },
        {
          type: 'diff',
          text: 'The change, in src/billing/plans.ts',
          file: 'src/billing/plans.ts',
          lines: ["+export const YEARLY = ['pro', 'team', 'starter'];"],
        },
      ],
      sessionId: 'c1',
      agent: 'claude',
      ts: 1,
    },
    5,
  );
  assert.deepEqual(item, {
    id: 'p1',
    behaviour: 'Starter customers can now pay yearly.',
    file: 'src/billing/plans.ts',
    line: "export const YEARLY = ['pro', 'team', 'starter'];",
    sessionId: 'c1',
    agent: 'claude',
    keptAt: 5,
    state: 'waiting',
  });
  assert.equal(keptLine(item, true), 'Yamori’s local agent will add it to the map’s description.');
  assert.match(keptLine(item, false), /^Waiting for Yamori’s local agent \(VS Code, with the background watcher on\)/);
  assert.equal(
    keptLine({ ...item, state: 'added', where: { part: 'billing', stage: 'plans', name: 'Billing › Plans' } }, true),
    'Yamori’s local agent added it to the description of Billing › Plans.',
  );
});

test('the task adds one sentence and keeps every other word; a rewrite or a pinned sentence lost is not taken', () => {
  const task = enrichTask({
    stage: { name: 'Act' },
    note: 'Run each step. Never call paid tools without a budget check.',
    behaviour: 'Empty steps are skipped.',
    code: LINE,
    file: 'agent/actor.py',
    line: 3,
    pinned: ['Never call paid tools without a budget check.'],
  });
  assert.match(task.system, /agreed that this is how their product should behave: "Empty steps are skipped\."/);
  const accept = task.accept as (value: unknown) => { op: string; body: string };
  assert.deepEqual(
    accept({ op: 'update', note: 'Run each step, skipping empty ones. Never call paid tools without a budget check.' }),
    {
      op: 'update',
      body: 'Run each step, skipping empty ones. Never call paid tools without a budget check.',
    },
  );
  assert.equal(
    accept({ op: 'update', note: 'Run each step, skipping empty ones.' }).op,
    'stale',
    'the pinned sentence must stay',
  );
  assert.equal(
    accept({
      op: 'update',
      note: 'A completely different description of what this stage might be doing for the people who use it every single day of the week.',
    }).op,
    'stale',
  );
  assert.equal(accept({ op: 'unchanged', note: null }).op, 'unchanged');
});

test('the local agent places a kept behaviour in the map and adds it to that stage’s description; lite waits; a line that is gone is not placed; a pinned stage is left alone', {
  skip,
}, async () => {
  const ctx = await mapped();
  const backlog = new KeptBacklog(ctx.root);
  // Lite: no model, the backlog waits.
  const waiting = await watcherFor(ctx, lite);
  try {
    backlog.add(kept());
    assert.equal(await waiting.drainKept(), 0);
    assert.equal(backlog.get('k1')?.state, 'waiting');
  } finally {
    waiting.stop();
  }
  const replies = [JSON.stringify({ op: 'update', note: 'Run each step, skipping empty ones.' })];
  const asked: any[] = [];
  const chat = async (request: any) => {
    asked.push(request);
    return { content: replies.shift() ?? '{"op":"unchanged","note":null}', toolCalls: [] };
  };
  const watcher = await watcherFor(ctx, model, chat);
  try {
    assert.equal(watcher.local, true);
    const db = openStageDb(dbPath(ctx.root));
    db.updateStage('run-agent', 'act', { gist: 'Run each step.' });
    // The line moved down the file: still found there.
    const file = path.join(ctx.root, 'agent/actor.py');
    fs.writeFileSync(file, `# notes\n# more notes\n${fs.readFileSync(file, 'utf8')}`);
    let changed = 0;
    assert.equal(await watcher.drainKept(() => changed++), 1);
    await watcher.queue.idle();
    assert.equal(db.stage('run-agent', 'act').gist, 'Run each step, skipping empty ones.');
    const done = backlog.get('k1');
    assert.equal(done?.state, 'added');
    assert.deepEqual([done?.where?.part, done?.where?.stage], ['run-agent', 'act']);
    assert.match(done?.where?.name ?? '', /› Act$/);
    assert.equal(changed, 1);
    assert.match(JSON.stringify(asked[0]?.messages ?? asked[0]), /Empty steps are skipped/);
    // A line that is nowhere now: not placed, no model call.
    backlog.add(kept({ id: 'k2', line: 'return nothing_like_this_anywhere()' }));
    const before = asked.length;
    await watcher.drainKept();
    assert.deepEqual([backlog.get('k2')?.state, asked.length], ['unplaced', before]);
    // A pinned stage (yours): left as it is.
    db.updateStage('run-agent', 'act', { pinned: true });
    backlog.add(kept({ id: 'k3', behaviour: 'Steps run in order.' }));
    await watcher.drainKept();
    assert.deepEqual([backlog.get('k3')?.state, backlog.get('k3')?.why], ['skipped', 'pinned']);
    assert.equal(db.stage('run-agent', 'act').gist, 'Run each step, skipping empty ones.');
    // Undo Keep after it was added: the description keeps the sentence; the item says undone.
    backlog.takeBack('k1');
    assert.equal(backlog.get('k1')?.state, 'undone');
    backlog.add(kept({ id: 'k4' }));
    backlog.takeBack('k4');
    assert.equal(backlog.get('k4'), undefined, 'a waiting one just leaves the backlog');
  } finally {
    watcher.stop();
  }
});
