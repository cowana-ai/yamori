// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped stores.
// W5 of the local agent (docs/specs/local-agent §3.2): "must stay true" lines on commit,
// cited or dropped, as chips on the bin, confirmed by you or Claude; lite invents none.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { mstShell, numberedDiff } from '../src/watch/mst.ts';
import { watchSettings } from '../src/watch/service.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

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
};
const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
async function repo(runtime: any, replies: string[] = []) {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const prompts: string[] = [];
  // Answers by task: must-stay-true replies are scripted; a note patch says "unchanged".
  const chat = async (request: any) => {
    if (!request.schema?.properties?.lines)
      return { content: '{"op":"unchanged","replace":null,"with":null}', toolCalls: [] };
    prompts.push(request.messages.at(-1).content);
    return { content: replies.shift() ?? '{"lines": []}', toolCalls: [] };
  };
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    queue: { chat: () => chat },
  });
  fs.rmSync(path.join(ctx.root, '.git'), { recursive: true, force: true });
  await watcher.start({ watch: false, drafts: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const git = (...args: string[]) =>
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
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  await watcher.commitSeen();
  const commit = async (message: string, edit: () => void) => {
    edit();
    git('commit', '-qam', message);
    return watcher.commitSeen();
  };
  return { ctx, watcher, prompts, commit };
}
const retries = (root: string) => {
  const file = path.join(root, 'agent/actor.py');
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, 'utf8')
      .replace(
        'return [run_step(step) for step in steps]',
        'results = [run_step(step) for step in steps[:3]]\n    return results',
      ),
  );
};

test('a commit yields only cited lines; uncited and fabricated citations are dropped', { skip }, async () => {
  const reply = JSON.stringify({
    lines: [
      { bin: 'act', text: 'act still runs at most 3 steps of a plan', path: 'agent/actor.py', line: 5 },
      { bin: 'act', text: 'act never calls a paid tool', path: null, line: null },
      { bin: 'act', text: 'act always returns a list', path: 'agent/actor.py', line: 999 },
      { bin: 'act', text: 'tools are retried twice', path: 'agent/nowhere.py', line: 3 },
      { bin: 'plan', text: 'the planner splits steps by line', path: 'agent/planner.py', line: 4 },
      { bin: 'act', text: 'billing still waits at most 3 retries before it fails', path: 'agent/actor.py', line: 5 },
      { bin: 'evaluate', text: 'act still runs at most 3 steps of a plan', path: 'agent/actor.py', line: 5 },
    ],
  });
  const { ctx, watcher, prompts, commit } = await repo(model, [reply]);
  try {
    const sha = await commit('Run at most 3 steps', () => retries(ctx.root));
    await watcher.queue.idle();
    assert.match(prompts[0] ?? '', /Commit: Run at most 3 steps/);
    assert.match(
      prompts[0] ?? '',
      /\+ {3}5 \| {5}results = \[run_step\(step\) for step in steps\[:3\]\]/,
      'the diff carries new line numbers',
    );
    const rows = watcher.db.mstFor();
    assert.deepEqual(
      rows.map((row) => [row.stage, row.text, row.path, row.line, row.status, row.commit_sha]),
      [['act', 'act still runs at most 3 steps of a plan', 'agent/actor.py', 5, 'proposed', sha]],
    );
    assert.deepEqual(watcher.db.skips(), [], 'dropping lines is not a failure');
    const chips = mstShell(watcher.db);
    assert.deepEqual(Object.keys(chips), ['run-agent|act']);
    assert.equal(chips['run-agent|act']?.[0]?.status, 'proposed');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('an empty list after dropping is a valid result; the same line is not proposed twice', { skip }, async () => {
  const same = JSON.stringify({
    lines: [{ bin: 'act', text: 'act still runs at most 3 steps of a plan', path: 'agent/actor.py', line: 5 }],
  });
  const { ctx, watcher, commit } = await repo(model, [
    JSON.stringify({ lines: [{ bin: 'act', text: 'uncited line here', path: null, line: null }] }),
    same,
    same,
  ]);
  try {
    await commit('one', () => retries(ctx.root));
    await watcher.queue.idle();
    assert.deepEqual(watcher.db.mstFor(), []);
    assert.deepEqual(watcher.db.skips(), [], 'empty after drop: valid, not skipped');
    await commit('two', () =>
      fs.appendFileSync(path.join(ctx.root, 'agent/actor.py'), '\n\ndef extra(x):\n    return x\n'),
    );
    await watcher.queue.idle();
    await commit('three', () =>
      fs.appendFileSync(path.join(ctx.root, 'agent/actor.py'), '\n\ndef extra2(x):\n    return x\n'),
    );
    await watcher.queue.idle();
    assert.equal(watcher.db.mstFor().length, 1, 'not twice');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('confirm moves a chip to confirmed, then pinned; never backwards; lite invents no lines', { skip }, async () => {
  const reply = JSON.stringify({
    lines: [
      { bin: 'act', text: 'act still runs at most 3 steps of a plan', path: 'agent/actor.py', line: 5 },
      { bin: 'act', text: 'act returns one result per step', path: 'agent/actor.py', line: 6 },
    ],
  });
  const { ctx, watcher, commit } = await repo(model, [reply]);
  try {
    await commit('cap', () => retries(ctx.root));
    await watcher.queue.idle();
    const [first, second] = watcher.db.mstFor();
    const heard: any[] = [];
    watcher.onMstSettled = (id, action, by) => heard.push([id, action, by]);
    assert.ok(watcher.settleMst(first!.id, 'confirm', 'claude'), 'a stub Claude path confirms');
    assert.equal(watcher.db.mst(first!.id)?.status, 'confirmed');
    assert.equal(watcher.db.mst(first!.id)?.by, 'claude');
    assert.equal(watcher.settleMst(first!.id, 'dismiss'), false, 'a confirmed line is not silently undone');
    assert.ok(watcher.settleMst(first!.id, 'pin'));
    assert.equal(watcher.settleMst(first!.id, 'confirm'), false, 'never backwards');
    assert.ok(watcher.settleMst(second!.id, 'dismiss'));
    assert.deepEqual(
      mstShell(watcher.db)['run-agent|act']?.map((chip) => chip.status),
      ['pinned'],
    );
    assert.deepEqual(heard, [
      [first!.id, 'confirm', 'claude'],
      [first!.id, 'pin', 'you'],
      [second!.id, 'dismiss', 'you'],
    ]);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
  const liteRepo = await repo(lite);
  try {
    await liteRepo.commit('cap', () => retries(liteRepo.ctx.root));
    await liteRepo.watcher.queue.idle();
    assert.deepEqual(liteRepo.watcher.db.mstFor(), [], 'lite invents no lines');
    assert.deepEqual(liteRepo.prompts, [], 'and asks no model');
  } finally {
    liteRepo.watcher.stop();
    liteRepo.ctx.cleanup();
  }
});

test('numbered diffs carry the new line numbers', () => {
  const raw = [
    'diff --git a/x.py b/x.py',
    'index 1..2 100644',
    '--- a/x.py',
    '+++ b/x.py',
    '@@ -3,3 +3,4 @@ def f():',
    '     a = 1',
    '-    b = 2',
    '+    b = 3',
    '+    c = 4',
    '     return a',
  ].join('\n');
  assert.equal(
    numberedDiff(raw),
    [
      'File: x.py',
      '…',
      '    3 |     a = 1',
      '-     |     b = 2',
      '+   4 |     b = 3',
      '+   5 |     c = 4',
      '    6 |     return a',
    ].join('\n'),
  );
});
