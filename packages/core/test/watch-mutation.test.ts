// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and fake tools.
// W7 of the local agent (docs/specs/local-agent §3.3): mutation testing every N commits,
// the project's own tool or none, gated by power and load, one sentence per survivor.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changedRanges, type MutationTool, mutmut } from '../src/watch/mutation.ts';
import { openNudges } from '../src/watch/nudges.ts';
import { watchSettings } from '../src/watch/service.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';
const free = {
  platform: 'linux' as const,
  onAC: async () => true,
  cpu: async () => 0.1,
  loadavg: () => [0],
  cores: () => 8,
  freemem: () => 16e9,
};

async function repo(probe: any = free) {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const chat = async (request: any) => {
    if (request.schema?.properties?.sentences) {
      const ids = [...String(request.messages.at(-1).content).matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));
      return {
        content: JSON.stringify({
          sentences: ids.map((id) => ({ id, sentence: 'nothing tests what happens when a step result is empty' })),
        }),
        toolCalls: [],
      };
    }
    if (request.schema?.properties?.lines) return { content: '{"lines":[]}', toolCalls: [] };
    return { content: '{"op":"unchanged","replace":null,"with":null}', toolCalls: [] };
  };
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true, mutationN: 5 }),
    runtime: { probe, detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'm' }) },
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
  const runs: any[] = [];
  const tool: MutationTool = {
    name: 'fake',
    matches: (rel) => rel.endsWith('.py'),
    available: async () => true,
    run: async (request) => {
      runs.push(request);
      const file = request.files.find((item) => item.path === 'agent/actor.py');
      const line = file?.ranges[0]?.from ?? 0;
      return {
        ran: 3,
        survivors: file
          ? [
              {
                file: 'agent/actor.py',
                line,
                original: 'return [run_step(step) for step in steps if step]',
                mutated: 'return [run_step(step) for step in steps if not step]',
              },
            ]
          : [],
      };
    },
  };
  watcher.mutationTools = [tool];
  let n = 0;
  const commit = async () => {
    n++;
    const file = path.join(ctx.root, 'agent/actor.py');
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, 'utf8')
        .replace(/for step in steps(?: if step)?\]/, n % 2 ? 'for step in steps if step]' : 'for step in steps]'),
    );
    git('commit', '-qam', `change ${n}`);
    await watcher.commitSeen();
    await watcher.queue.idle();
  };
  return { ctx, watcher, runs, commit };
}

test('every 5 commits a survivor yields one sentence and one nudge, and a ⚠ for its card', { skip }, async () => {
  const { ctx, watcher, runs, commit } = await repo();
  try {
    for (let i = 0; i < 4; i++) await commit();
    assert.equal(runs.length, 0, 'N=5: not before the fifth commit');
    await commit();
    assert.equal(runs.length, 1, 'the fifth commit runs it');
    assert.deepEqual(
      runs[0].files.map((file: any) => file.path),
      ['agent/actor.py'],
      'only the changed lines',
    );
    assert.equal(runs[0].cap, 40, 'the mutant cap');
    const survivors = openNudges(watcher.db).filter((row) => row.kind === 'survivor');
    assert.equal(survivors.length, 1, 'one nudge');
    assert.equal(survivors[0]?.title, 'Tighten a test: nothing tests what happens when a step result is empty');
    assert.equal(survivors[0]?.bin_id, 'run-agent|act');
    assert.deepEqual(
      watcher.db.survivorsIn('agent/actor.py', 1, 20).map((row) => row.sentence),
      ['nothing tests what happens when a step result is empty'],
      'one sentence, the ⚠ on the card',
    );
    for (let i = 0; i < 4; i++) await commit();
    assert.equal(runs.length, 1);
    await commit();
    assert.equal(runs.length, 2, 'and again five commits later');
    assert.equal(watcher.db.survivorsIn('agent/actor.py', 1, 20).length, 1, 'the same gap found again is one ⚠');
    assert.equal(openNudges(watcher.db).filter((row) => row.kind === 'survivor').length, 1, 'and one nudge');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('on battery or busy no mutants start; a language with no tool is skipped', { skip }, async () => {
  const battery = await repo({ ...free, onAC: async () => false });
  try {
    for (let i = 0; i < 5; i++) await battery.commit();
    assert.equal(battery.runs.length, 0, 'battery: no mutants');
  } finally {
    battery.watcher.stop();
    battery.ctx.cleanup();
  }
  const busy = await repo({ ...free, cpu: async () => 0.95 });
  try {
    for (let i = 0; i < 5; i++) await busy.commit();
    assert.equal(busy.runs.length, 0, 'busy: no mutants');
  } finally {
    busy.watcher.stop();
    busy.ctx.cleanup();
  }
  const none = await repo();
  try {
    none.watcher.mutationTools = [{ ...none.watcher.mutationTools[0]!, matches: (rel) => rel.endsWith('.java') }];
    for (let i = 0; i < 5; i++) await none.commit();
    assert.equal(none.runs.length, 0, 'Python with only a Java tool: skipped');
    assert.deepEqual(
      openNudges(none.watcher.db).filter((row) => row.kind === 'survivor'),
      [],
    );
  } finally {
    none.watcher.stop();
    none.ctx.cleanup();
  }
});

test('the mutmut adapter reads survivors on changed lines only; changed ranges come from the diff', {
  skip: process.platform === 'win32' && 'a POSIX stand-in',
}, async () => {
  assert.deepEqual(
    changedRanges(
      [
        'diff --git a/x.py b/x.py',
        '--- a/x.py',
        '+++ b/x.py',
        '@@ -4,0 +5,2 @@',
        '+a',
        '+b',
        '@@ -9 +11 @@',
        '-c',
        '+d',
        '+++ /dev/null',
      ].join('\n'),
    ),
    [
      {
        path: 'x.py',
        ranges: [
          { from: 5, to: 6 },
          { from: 11, to: 11 },
        ],
      },
    ],
  );
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-mutmut-')));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, 'agent'));
  fs.writeFileSync(
    path.join(dir, 'agent', 'actor.py'),
    'def act(steps):\n    return [run_step(s) for s in steps]\n\n\ndef other():\n    return 1\n',
  );
  // A stand-in for mutmut 2.x: its `results` and `show` output, two survivors (one outside the change).
  fs.writeFileSync(
    path.join(bin, 'mutmut'),
    [
      '#!/bin/sh',
      'case "$1" in',
      '  --version) echo "mutmut, version 2.4.4";;',
      '  run) echo "$@" > "$(dirname "$0")/run.args";;',
      '  results) printf "To apply a mutant on disk:\\n    mutmut apply <id>\\n\\nSurvived 🙁 (2)\\n\\n---- agent/actor.py (2) ----\\n\\n1, 2\\n";;',
      '  show) if [ "$2" = 1 ]; then printf -- "--- agent/actor.py\\n+++ agent/actor.py\\n@@ -1,3 +1,3 @@\\n def act(steps):\\n-    return [run_step(s) for s in steps]\\n+    return None\\n"; else printf -- "--- agent/actor.py\\n+++ agent/actor.py\\n@@ -5,2 +5,2 @@\\n def other():\\n-    return 1\\n+    return 2\\n"; fi;;',
      'esac',
    ].join('\n'),
  );
  fs.chmodSync(path.join(bin, 'mutmut'), 0o755);
  const old = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${old}`;
  try {
    assert.equal(await mutmut.available(dir), true);
    const result = await mutmut.run({
      root: dir,
      files: [{ path: 'agent/actor.py', ranges: [{ from: 1, to: 2 }] }],
      tests: ['tests/test_actor.py'],
      cap: 40,
      timeoutMs: 10_000,
    });
    assert.deepEqual(result.survivors, [
      { file: 'agent/actor.py', line: 2, original: 'return [run_step(s) for s in steps]', mutated: 'return None' },
    ]);
    assert.match(
      fs.readFileSync(path.join(bin, 'run.args'), 'utf8'),
      /--paths-to-mutate agent\/actor\.py --runner .*-m pytest -x -q tests\/test_actor\.py/,
    );
    const capped = await mutmut.run({
      root: dir,
      files: [{ path: 'agent/actor.py', ranges: [{ from: 1, to: 9 }] }],
      tests: [],
      cap: 1,
      timeoutMs: 10_000,
    });
    assert.equal(capped.ran, 1, 'the cap holds');
  } finally {
    process.env.PATH = old;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
