// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and the untyped stage store.
// W3 of the local agent (docs/specs/local-agent §3.1): stale marks on save and commit,
// trust on the map, the 1–2 line local patch, pins and founder notes untouched, lite.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { watchSettings } from '../src/watch/service.ts';
import {
  applyUpdate,
  changeText,
  digestOf,
  pinnedSentences,
  sentencesChanged,
  trustSummary,
} from '../src/watch/trust.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped, mappedMulti } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, dbPath } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
const model = (spawned: string[]) => ({
  detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'scripted' }),
  probe: {
    platform: 'linux' as const,
    onAC: async () => true,
    cpu: async () => 0.1,
    loadavg: () => [0],
    cores: () => 8,
    freemem: () => 16e9,
  },
  spawn: (command: string) => {
    spawned.push(command);
    return {} as any;
  },
});
async function watcherFor(ctx: any, runtime: any, chat?: any, onActivity?: (activity: any) => void) {
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const changes: number[] = [];
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    onChange: () => changes.push(Date.now()),
    ...(onActivity ? { onActivity } : {}),
    ...(chat ? { queue: { chat: () => chat } } : {}),
  });
  await watcher.start({ watch: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { watcher, changes };
}
const edit = (root: string, rel: string, text: string) => fs.appendFileSync(path.join(root, rel), text);
// A real code change: one line added at the top of every function in the file.
const touch = (root: string, rel: string) => {
  const file = path.join(root, rel);
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, 'utf8')
      .replace(/^(\s*)(def \w+\([^)]*\):\n)/gm, (_all, indent, head) => `${indent}${head}${indent}    _touched = 0\n`),
  );
};

test('changing one file marks its bin and ancestors stale, not a sibling job; stamps update', { skip }, async () => {
  const ctx = await mappedMulti();
  const { watcher, changes } = await watcherFor(ctx, lite);
  try {
    const db = openStageDb(dbPath(ctx.root));
    const rev = db.rev();
    edit(ctx.root, 'agents/sales/crm.py', '\n# a comment outside every function\n');
    const quiet = await watcher.changed(['agents/sales/crm.py'], { at: 500 });
    assert.deepEqual(quiet.stale, [], 'an edit outside every step marks no stage');
    const heard = changes.length;
    touch(ctx.root, 'agents/sales/crm.py');
    const first = await watcher.changed(['agents/sales/crm.py'], { at: 1000 });
    assert.deepEqual(first.touched, ['agents/sales/crm.py']);
    assert.ok(first.stale.length > 0 && first.stale.every((item) => item.part === 'score-leads'));
    assert.ok(db.rev() > rev, 'open maps hear about it');
    assert.equal(changes.length, heard + 1);
    const trust = trustSummary(db);
    assert.deepEqual(Object.keys(trust.files), ['agents/sales/crm.py']);
    assert.equal(trust.files['agents/sales/crm.py'], 1000);
    assert.equal(trust.stages['score-leads|load']?.trust, 'stale');
    assert.equal(trust.stages['score-leads|score']?.trust, 'stale');
    assert.equal(trust.parts['score-leads']?.trust, 'stale');
    assert.equal(trust.parts['score-leads']?.changedAt, 1000);
    assert.equal(trust.parts['triage-loop']?.trust, 'fresh', 'the sibling job stays fresh');
    assert.ok(db.stages('triage-loop').every((stage: any) => !stage.stale));
    assert.equal(trust.system, 'mixed');
    touch(ctx.root, 'agents/sales/crm.py');
    await watcher.changed(['agents/sales/crm.py'], { at: 2000 });
    assert.equal(trustSummary(db).files['agents/sales/crm.py'], 2000, 'the last-changed stamp moves');
    assert.deepEqual(
      (await watcher.changed(['agents/sales/crm.py'], { at: 3000 })).touched,
      [],
      'no change, no new stamp',
    );
    assert.deepEqual((await watcher.changed(['README.md'])).touched, [], 'unmapped files are ignored');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a change record stops saying the map is behind once the map reads that version, even one no watcher saw', {
  skip,
}, async () => {
  const ctx = await mappedMulti();
  const { watcher, changes } = await watcherFor(ctx, lite);
  const rel = 'agents/sales/crm.py';
  // The map reads the file as it is now (as a refresh does).
  const mapReads = (db: any) => {
    for (const row of db.all('SELECT workflow_id FROM files WHERE path = ?', rel) as { workflow_id: string }[])
      db.setFileHash(row.workflow_id, rel, digestOf(ctx.root, rel));
  };
  try {
    const db = openStageDb(dbPath(ctx.root));
    touch(ctx.root, rel);
    await watcher.changed([rel], { at: 1000 });
    assert.equal(trustSummary(db).files[rel], 1000, 'the map is behind');
    // Changed again while no local agent watched; then the map caught up.
    touch(ctx.root, rel);
    mapReads(db);
    assert.equal(trustSummary(db).files[rel], 1000, 'the old record still says behind (the bug)');
    const rev = db.rev();
    const heard = changes.length;
    await watcher.catchUp();
    assert.equal(trustSummary(db).files[rel], undefined, 'caught up: not behind any more');
    assert.equal(watcher.db.touched(rel)?.at, 1000, 'when it changed is kept (drafts use it)');
    assert.ok(db.rev() > rev && changes.length > heard, 'open maps hear about it');
    // The same through a save the watcher hears after the map has read it.
    touch(ctx.root, rel);
    await watcher.changed([rel], { at: 2000 });
    assert.equal(trustSummary(db).files[rel], 2000);
    touch(ctx.root, rel);
    mapReads(db);
    const heard2 = await watcher.changed([rel], { at: 3000 });
    assert.deepEqual(heard2.touched, [], 'nothing new to stamp: the map has it');
    assert.equal(trustSummary(db).files[rel], undefined);
    // A file the map has not read yet stays behind.
    touch(ctx.root, rel);
    await watcher.catchUp();
    assert.ok(trustSummary(db).files[rel], 'not read by the map: still behind (stamped by the catch-up)');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('lite marks stale and starts no model; a pinned stage is never stale but its stamp moves', { skip }, async () => {
  const ctx = await mapped();
  const spawned: string[] = [];
  const { watcher } = await watcherFor(ctx, { ...lite, spawn: (c: string) => (spawned.push(c), {} as any) });
  try {
    const db = openStageDb(dbPath(ctx.root));
    db.updateStage('run-agent', 'plan', { pinned: true });
    touch(ctx.root, 'agent/actor.py');
    touch(ctx.root, 'agent/planner.py');
    const result = await watcher.changed(['agent/actor.py', 'agent/planner.py'], { at: 5000 });
    assert.deepEqual(
      result.stale.map((item) => item.stage),
      ['act'],
    );
    assert.equal(watcher.queue.size, 0, 'lite queues no model work');
    assert.deepEqual(spawned, []);
    const trust = trustSummary(db);
    assert.equal(trust.stages['run-agent|plan']?.trust, 'fresh', 'pins are never stale');
    assert.equal(trust.stages['run-agent|act']?.trust, 'stale');
    assert.equal(trust.parts['run-agent']?.trust, 'mixed');
    assert.equal(trust.parts['run-agent']?.changedAt, 5000);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('the local note update keeps pinned sentences and founder notes; a valid "stale" is not a failure', {
  skip,
}, async () => {
  const pinned = ['Never call paid tools without a budget check.'];
  const body = 'Runs each step of the plan. Never call paid tools without a budget check. Returns the results.';
  assert.deepEqual(
    applyUpdate(
      body,
      {
        op: 'update',
        note: 'Runs each step of the plan. Never call paid tools without a budget check. Returns the results in order.',
      },
      pinned,
    ),
    {
      op: 'update',
      body: 'Runs each step of the plan. Never call paid tools without a budget check. Returns the results in order.',
    },
    'one sentence changed: the whole note comes back, no exact quoting needed',
  );
  assert.equal(
    applyUpdate(body, { op: 'update', note: 'Runs each step. Returns the results.' }, pinned).op,
    'stale',
    'a pinned sentence dropped',
  );
  assert.equal(
    applyUpdate(body, { op: 'update', note: 'One. Two. Three. Four.' }, []).op,
    'stale',
    'more than 2 sentences changed',
  );
  assert.equal(applyUpdate(body, { op: 'update', note: `  ${body}  ` }, pinned).op, 'unchanged', 'the same note');
  assert.equal(applyUpdate(body, { op: 'unchanged', note: null }, pinned).op, 'unchanged');
  assert.equal(sentencesChanged('A. B. C.', 'A. B2. C.'), 1);
  // A real reply from a 3B model: the note rewritten into a change log. Not an update.
  const note =
    'The runner repeats many times: it picks a random batch of text, measures the error, nudges the weights, and adjusts the learning rate on a schedule that warms up then slowly decays.';
  assert.equal(
    applyUpdate(
      note,
      {
        op: 'update',
        note: 'The get_lr function in train.py has been updated. The only change is that the warmup logic has been removed, and the cosine decay is applied directly from the warmup to the decay iteration.',
      },
      [],
    ).op,
    'stale',
  );
  assert.equal(
    applyUpdate(
      note,
      { op: 'update', note: note.replace('that warms up then slowly decays', 'that slowly decays from the start') },
      [],
    ).op,
    'update',
    'a fixed clause is',
  );
  assert.deepEqual(
    pinnedSentences('- 2026-11-30 · You: Never call paid tools without a budget check.'),
    pinned,
    'the stamp is not pinned text',
  );
  assert.throws(
    () => applyUpdate(body, { op: 'update', note: '' }, pinned),
    (error: any) => error.kind === 'patch',
  );

  const ctx = await mapped();
  const replies = [
    JSON.stringify({ op: 'update', note: 'Runs each step of the plan. Calls tools freely. Returns the results.' }),
  ];
  const chat = async (request: any) => ({
    content: request.schema?.properties?.verdict
      ? '{"verdict":"fine","question":null,"reason":null,"evidence":null}'
      : (replies.shift() ?? '{"op":"unchanged","note":null}'),
    toolCalls: [],
  });
  const spawned: string[] = [];
  const seen: any[] = [];
  const { watcher } = await watcherFor(ctx, model(spawned), chat, (activity) => seen.push(activity));
  try {
    const db = openStageDb(dbPath(ctx.root));
    db.updateStage('run-agent', 'act', { gist: body });
    edit(ctx.root, 'agent/actor.py', '\n# a comment outside every function\n');
    await watcher.changed(['agent/actor.py']);
    assert.equal(db.stage('run-agent', 'act').stale, false, 'no step code changed: the stage stays current');
    assert.equal(watcher.queue.size, 0, 'and no model call');
    db.updateStage('run-agent', 'act', { stale: false });
    const file = path.join(ctx.root, 'agent/actor.py');
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, 'utf8')
        .replace('return [run_step(step) for step in steps]', 'return [run_step(step) for step in steps if step]'),
    );
    let prefill = '';
    const task = watcher.queue as any;
    const enqueue = task.enqueue.bind(task);
    task.enqueue = (item: any) => {
      if (item.kind === 'patch')
        void Promise.resolve(item.task()).then((built: any) => {
          prefill = built.user;
        });
      return enqueue(item);
    };
    await watcher.changed(['agent/actor.py']);
    assert.ok(watcher.queue.size >= 1, 'a changed step: its stale note is queued for a local patch');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(
      prefill,
      /act\(\) in agent\/actor\.py \(changed\), the lines that changed \(- removed, \+ added\):\n- .*for step in steps\]\n\+ .*if step\]/,
      'the prefill shows only the lines that changed, before and now',
    );
    await watcher.queue.idle();
    const stage = db.stage('run-agent', 'act');
    assert.ok(
      stage.gist.includes('Never call paid tools without a budget check.'),
      'the pinned sentence is still there',
    );
    assert.equal(stage.stale, true, 'a patch that would touch pinned text leaves it stale');
    assert.deepEqual(watcher.db.skips(), [], 'and that is a valid result, not a failure');
    assert.deepEqual(seen[0].place, { part: 'run-agent', stage: 'act' }, 'the strip and marks name the stage itself');
    assert.equal(seen[0].where, 'Act');
    // A pinned stage is never patched.
    db.updateStage('run-agent', 'act', { pinned: true });
    assert.equal(await watcher.patchStage('run-agent', 'act', ['agent/actor.py']), false);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a commit is seen once: its files are marked and later workflows hear it', { skip }, async () => {
  const ctx = await mapped();
  fs.rmSync(path.join(ctx.root, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const run = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: ctx.root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    });
  const { watcher } = await watcherFor(ctx, lite);
  assert.ok(fs.existsSync(path.join(ctx.root, '.yamori', '.gitignore')), 'the store keeps itself out of commits');
  run('init', '-q');
  run('add', '-A');
  run('commit', '-qm', 'base');
  try {
    const heard: string[][] = [];
    watcher.onCommit = (_sha, files) => heard.push(files);
    await watcher.commitSeen();
    touch(ctx.root, 'agent/evaluator.py');
    run('commit', '-qam', 'tweak');
    const sha = await watcher.commitSeen();
    assert.match(sha ?? '', /^[0-9a-f]{40}$/);
    assert.equal(await watcher.commitSeen(), undefined, 'the same commit only once');
    assert.deepEqual(heard.at(-1), ['agent/evaluator.py']);
    assert.equal(trustSummary(openStageDb(dbPath(ctx.root))).stages['run-agent|evaluate']?.trust, 'stale');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a start catches up on files changed while no local agent ran, once', { skip }, async () => {
  const ctx = await mapped();
  const first = await watcherFor(ctx, lite);
  assert.deepEqual(await first.watcher.catchUp(), { commits: [], files: [] }, 'a fresh map: nothing to catch up on');
  first.watcher.stop();
  // An agent changes the code while the editor and the browser map are closed.
  touch(ctx.root, 'agent/evaluator.py');
  const { watcher } = await watcherFor(ctx, lite);
  try {
    const db = openStageDb(dbPath(ctx.root));
    assert.equal(trustSummary(db).stages['run-agent|evaluate']?.trust, 'stale');
    assert.notEqual(trustSummary(db).stages['run-agent|plan']?.trust, 'stale', 'an unchanged stage stays current');
    assert.ok(watcher.db.touched('agent/evaluator.py'), 'the change shows as recent');
    assert.deepEqual(await watcher.catchUp(), { commits: [], files: [] }, 'caught up once');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a start records and hears the commits made while no local agent ran', { skip }, async () => {
  const ctx = await mapped();
  fs.rmSync(path.join(ctx.root, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const run = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: ctx.root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    }).trim();
  const first = await watcherFor(ctx, lite);
  run('init', '-q');
  run('add', '-A');
  run('commit', '-qm', 'base');
  await first.watcher.commitSeen();
  first.watcher.stop();
  touch(ctx.root, 'agent/evaluator.py');
  run('commit', '-qam', 'tweak');
  const tweak = run('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(ctx.root, 'notes.txt'), 'later\n');
  run('add', '-A');
  run('commit', '-qm', 'notes');
  const head = run('rev-parse', 'HEAD');
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  const watcher = new Watcher({ root: ctx.root, store, settings: watchSettings({ enabled: true }), runtime: lite });
  const heard: [string, string[]][] = [];
  watcher.onCommit = (sha, files) => heard.push([sha, files]);
  try {
    await watcher.start({ watch: false });
    assert.deepEqual(heard, [
      [tweak, ['agent/evaluator.py']],
      [head, ['notes.txt']],
    ]);
    assert.equal(watcher.db.lastCommit(), head);
    assert.equal(watcher.db.touched('agent/evaluator.py')?.commit_sha, tweak, 'under the commit that changed it');
    assert.equal(trustSummary(openStageDb(dbPath(ctx.root))).stages['run-agent|evaluate']?.trust, 'stale');
    assert.equal(await watcher.commitSeen(), undefined, 'the commits are not news twice');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a save and its commit at once still know which function changed (no fallback to every note)', {
  skip,
}, async () => {
  const ctx = await mapped();
  const chat = async (request: any) => ({
    content: request.schema?.properties?.verdict
      ? '{"verdict":"fine","question":null,"reason":null,"evidence":null}'
      : '{"op":"unchanged","note":null}',
    toolCalls: [],
  });
  const { watcher } = await watcherFor(ctx, model([]), chat);
  try {
    const db = openStageDb(dbPath(ctx.root));
    db.updateStage('run-agent', 'act', { gist: 'Runs each step.' });
    const prompts: string[] = [];
    const queue = watcher.queue as any;
    const enqueue = queue.enqueue.bind(queue);
    queue.enqueue = (item: any) => {
      if (item.kind === 'patch') void Promise.resolve(item.task()).then((built: any) => prompts.push(built.user));
      return enqueue(item);
    };
    const file = path.join(ctx.root, 'agent/actor.py');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('for step in steps]', 'for step in steps if step]'));
    await Promise.all([watcher.changed(['agent/actor.py']), watcher.changed(['agent/actor.py'], { commit: 'abc' })]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(prompts.length >= 1);
    for (const prompt of prompts)
      assert.match(prompt, /act\(\) in agent\/actor\.py \(changed\)/, 'the function, not "Changed files"');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('what changed shows only the changed lines; a class around a changed method adds only its other lines', () => {
  const method = '    def act(self, steps):\n        return [run(step) for step in steps]';
  const cls = `class Agent:\n    def __init__(self):\n        self.n = 1\n\n${method}`;
  const edit = (text: string) => text.replace('for step in steps]', 'for step in steps if step]');
  const text = changeText([
    { file: 'agent.py', symbol: 'Agent', before: cls, after: edit(cls) },
    { file: 'agent.py', symbol: 'act', before: method, after: edit(method) },
  ]);
  assert.equal(
    text,
    'act() in agent.py (changed), the lines that changed (- removed, + added):\n-         return [run(step) for step in steps]\n+         return [run(step) for step in steps if step]',
  );
  assert.doesNotMatch(text, /__init__/, 'not the unchanged start of the class');
  const both = (text: string) => edit(text).replace('self.n = 1', 'self.n = 2');
  assert.equal(
    changeText([
      { file: 'agent.py', symbol: 'Agent', before: cls, after: both(cls) },
      { file: 'agent.py', symbol: 'act', before: method, after: edit(method) },
    ]),
    'act() in agent.py (changed), the lines that changed (- removed, + added):\n-         return [run(step) for step in steps]\n+         return [run(step) for step in steps if step]\n\nAgent() in agent.py (changed), other lines that changed (- removed, + added):\n-         self.n = 1\n+         self.n = 2',
    'a change in the class outside the method is still shown',
  );
  assert.match(
    changeText([{ file: 'agent.py', symbol: 'Agent', before: cls, after: edit(cls) }]),
    /^Agent\(\) in agent\.py \(changed\)[^\n]*\n- .*\n\+ .*if step\]$/,
    'a class alone shows its changed lines',
  );
});

test('a note whose steps only changed comments or names still holds: cleared with no model', { skip }, async () => {
  const ctx = await mapped();
  const calls: string[] = [];
  const chat = async (request: any) => {
    calls.push(request.messages.at(-1).content);
    return { content: '{"op":"stale","note":null}', toolCalls: [] };
  };
  const { watcher } = await watcherFor(ctx, model([]), chat);
  try {
    const db = openStageDb(dbPath(ctx.root));
    const file = path.join(ctx.root, 'agent/actor.py');
    for (const [from, to] of [
      ['def act(steps):\n', 'def act(steps):\n    # run each step\n'],
      [
        'def act(steps):\n    # run each step\n    return [run_step(step) for step in steps]',
        'def act(items):\n    # run each step\n    return [run_step(step) for step in items]',
      ],
    ] as const) {
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
      await watcher.changed(['agent/actor.py']);
      await watcher.queue.idle();
      assert.equal(db.stage('run-agent', 'act').stale, false, to);
    }
    assert.equal(calls.filter((call) => /Note:/.test(call)).length, 0, 'no note task was sent');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a save marks only the stages whose own code changed; a new function marks the file; old maps are backfilled', {
  skip,
}, async () => {
  const ctx = await mappedMulti();
  const db = openStageDb(dbPath(ctx.root));
  // A map made before step code: no baselines yet.
  db.run('DELETE FROM step_code');
  const { watcher } = await watcherFor(ctx, lite);
  try {
    assert.ok(db.stepCode('triage-loop', 'agents/email/inbox.py', 'reply'), 'backfilled when the watcher starts');
    const file = path.join(ctx.root, 'agents/email/inbox.py');
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('print(message, answer)', 'print(message, answer, flush=True)'),
    );
    const first = await watcher.changed(['agents/email/inbox.py']);
    assert.deepEqual(
      first.stale.map((item) => item.stage),
      ['answer'],
      'reply() is in Answer; Fetch mail (fetch_unread) is untouched',
    );
    assert.equal(db.stage('triage-loop', 'fetch').stale, false);
    fs.appendFileSync(file, '\n\ndef archive(message):\n    return message\n');
    await watcher.changed(['agents/email/inbox.py']);
    assert.equal(db.stage('triage-loop', 'fetch').stale, true, 'a new function may belong to any stage using the file');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});
