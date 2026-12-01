// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped stores.
// W6 of the local agent (docs/specs/local-agent §3.2, §4.3): a confirmed line becomes a
// test nudge; the test runner (not the model) catches a break; yes / no / unsure only for
// untested lines; nudges deduped, capped and quieted; the nudge line and hook installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  HOOK_MARKER,
  NUDGE_RULE,
  nudgeHook,
  stripNudgeRule,
  withNudgeHook,
  withNudgeRule,
} from '../src/mcp/install.ts';
import { ackNudge, CAPS, enqueueNudge, nudgeMarks, openNudges } from '../src/watch/nudges.ts';
import { watchSettings } from '../src/watch/service.ts';
import { WatchStore } from '../src/watch/store.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = (() => {
  try {
    execFileSync(python, ['--version']);
    return true;
  } catch {
    return false;
  }
})();
const free = {
  platform: 'linux' as const,
  onAC: async () => true,
  cpu: async () => 0.1,
  loadavg: () => [0],
  cores: () => 8,
  freemem: () => 16e9,
};

async function repo(runtime: any, answer?: string) {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const calls: string[] = [];
  const chat = async (request: any) => {
    const kind = request.schema?.properties?.answer ? 'check' : request.schema?.properties?.lines ? 'mst' : 'patch';
    calls.push(kind);
    const content =
      kind === 'check'
        ? (answer ?? '{"answer":"no","reason":"still true"}')
        : kind === 'mst'
          ? '{"lines":[]}'
          : '{"op":"unchanged","replace":null,"with":null}';
    return { content, toolCalls: [] };
  };
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime: { probe: free, ...runtime },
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
  // A test the main agent wrote for the line (approved by you): it checks act() keeps one result per step.
  fs.mkdirSync(path.join(ctx.root, 'tests'));
  fs.writeFileSync(
    path.join(ctx.root, 'tests', 'test_actor.py'),
    [
      'import unittest',
      'from agent import actor',
      '',
      'class ActTest(unittest.TestCase):',
      '    def test_one_result_per_step(self):',
      '        actor.run_step = lambda step: step',
      "        self.assertEqual(actor.act(['a', 'b', 'c', 'd']), ['a', 'b', 'c', 'd'])",
      '',
    ].join('\n'),
  );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  await watcher.commitSeen();
  const line = watcher.db.addMst({
    part: 'run-agent',
    stage: 'act',
    text: 'act returns one result per step',
    path: 'agent/actor.py',
    line: 5,
  });
  const commit = async (message: string, edit: () => void) => {
    edit();
    git('commit', '-qam', message);
    const sha = await watcher.commitSeen();
    await watcher.queue.idle();
    return sha;
  };
  return { ctx, watcher, calls, line, commit };
}
const cap = (root: string) => {
  const file = path.join(root, 'agent/actor.py');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('for step in steps]', 'for step in steps[:3]]'));
};

test('a confirmed line becomes one test nudge; once its test exists, the runner catches a break with no model call', {
  skip: skip || (!hasPython && 'python is needed for the fixture test'),
}, async () => {
  const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
  const { ctx, watcher, calls, line, commit } = await repo(lite);
  try {
    assert.ok(watcher.settleMst(line, 'confirm'));
    assert.ok(watcher.settleMst(line, 'pin'));
    const [nudge] = openNudges(watcher.db);
    assert.equal(openNudges(watcher.db).length, 1, 'one nudge, not two');
    assert.equal(nudge?.kind, 'test');
    assert.deepEqual(nudgeMarks(watcher.db), { 'run-agent|act': 1 }, 'the bin is marked');
    // Claude wrote tests/test_actor.py and you approved it: acked useful, it is tied to the line.
    ackNudge(watcher.db, nudge!.id, 'useful');
    watcher.db.setMstTest(line, 'tests/test_actor.py');
    assert.deepEqual(nudgeMarks(watcher.db), {}, 'ack clears the mark');

    await commit('Only run the first three steps', () => cap(ctx.root));
    const failing = openNudges(watcher.db);
    assert.equal(failing.length, 1);
    assert.equal(failing[0]?.kind, 'failing-test');
    assert.match(failing[0]?.reason ?? '', /^tests\/test_actor\.py fails after [0-9a-f]{7}$/);
    assert.match(failing[0]?.excerpt ?? '', /FAIL|Error|assert/i);
    assert.deepEqual(calls, [], 'no model call at all (lite)');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('an untested confirmed line: the model answers yes / no / unsure; only yes or unsure is a nudge', {
  skip,
}, async () => {
  for (const [answer, expected] of [
    ['{"answer":"no","reason":"Still one result per step."}', []],
    [
      '{"answer":"yes","reason":"Only the first three steps run now."}',
      ['May no longer hold: act returns one result per step'],
    ],
    ['{"answer":"unsure","reason":"Cannot tell from the diff."}', ['Check: act returns one result per step']],
  ] as const) {
    const { ctx, watcher, calls, line, commit } = await repo(
      { detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'm' }) },
      answer,
    );
    try {
      watcher.settleMst(line, 'confirm');
      ackNudge(watcher.db, openNudges(watcher.db)[0]!.id, 'acknowledged');
      await commit('cap', () => cap(ctx.root));
      assert.ok(calls.includes('check'), 'the model is asked');
      assert.deepEqual(
        openNudges(watcher.db).map((row) => row.title),
        expected,
      );
    } finally {
      watcher.stop();
      ctx.cleanup();
    }
  }
});

test('nudges are deduped, capped (queued, never lost) and "unsure" goes quiet after 3 dismissals', { skip }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-nudges-')));
  const store = new WatchStore(root);
  try {
    const base = Date.now();
    const n = (i: number, extra: any = {}) => ({
      kind: 'check' as const,
      title: `t${i}`,
      bin_id: `p|s${i}`,
      reason: `r${i}`,
      excerpt: `e${i}`,
      ...extra,
    });
    assert.equal(enqueueNudge(store, n(1), base).status, 'open');
    assert.equal(enqueueNudge(store, n(1), base).status, 'duplicate', 'same bin and reason');
    enqueueNudge(store, n(2), base);
    enqueueNudge(store, n(3), base);
    assert.equal(enqueueNudge(store, n(4), base).status, 'queued', `at most ${CAPS.open} open`);
    assert.equal(openNudges(store).length, 3);
    ackNudge(store, 1, 'dismissed', base + 1);
    assert.deepEqual(
      openNudges(store).map((row) => row.title),
      ['t2', 't3', 't4'],
      'a queued one opens as another settles',
    );
    assert.equal(enqueueNudge(store, n(5), base + 2).status, 'queued', `at most ${CAPS.perHour} an hour`);
    assert.equal(
      enqueueNudge(store, n(1), base + 3).status,
      'duplicate',
      'dismissed in the last 7 days with the same hash',
    );
    ackNudge(store, 2, 'dismissed', base + 4);
    ackNudge(store, 3, 'dismissed', base + 5);
    assert.equal(
      enqueueNudge(store, n(9, { unsure: true }), base + 6).status,
      'quiet',
      '3 dismissals in a row: no more unsure',
    );
    assert.notEqual(enqueueNudge(store, n(10), base + 7).status, 'quiet', 'yes-checks still queue');
    ackNudge(store, 4, 'useful', base + 8);
    assert.notEqual(
      enqueueNudge(store, n(11, { unsure: true }), base + 9).status,
      'quiet',
      'a useful one ends the streak',
    );
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('yamori mcp install adds the nudge line and Claude Code hook once, and remove takes them out', () => {
  const rules = withNudgeRule('# My rules\n\nBe kind.\n');
  assert.equal(withNudgeRule(rules), rules, 'once');
  assert.ok(rules.includes(NUDGE_RULE));
  assert.equal(stripNudgeRule(rules), '# My rules\n\nBe kind.\n');
  const hook = nudgeHook({ command: 'npx', args: ['-y', 'yamori', 'mcp'] });
  if (process.platform !== 'win32') {
    assert.equal(hook, `[ -f .yamori/yamori.db ] && npx -y yamori ${HOOK_MARKER} || true`);
    const settings = withNudgeHook(
      withNudgeHook({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }, hook!),
      hook!,
    );
    assert.equal(settings.hooks.UserPromptSubmit.length, 1, 'once');
    assert.equal(settings.hooks.Stop[0].hooks[0].command, 'mine', 'other hooks are kept');
  }
  assert.equal(
    nudgeHook({ command: 'cmd', args: ['/c', 'npx', '-y', 'yamori', 'mcp'] }),
    undefined,
    'Windows keeps the line only',
  );
});
