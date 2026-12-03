// biome-ignore-all lint/suspicious/noExplicitAny: hook replies are parsed JSON.
// `yamori hook` (src/cli/hook.ts): Yamori in Claude Code's and Codex's own loop. After
// a grep, the functions it hit; after a read, who calls it and what it calls.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const { available } = require('../src/stages/db.ts');
const { matchesIn } = await import('../src/codeindex/annotate.ts');
const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

test('grep output becomes file and line matches, relative to the project', () => {
  const root = '/repo';
  assert.deepEqual(
    matchesIn('agent/actor.py:4:def act(steps):\nagent/actor.py:5-    return x\nnot a match\nagent/actor.py:4:dup', {
      root,
      cwd: root,
    }),
    [
      { file: 'agent/actor.py', line: 4 },
      { file: 'agent/actor.py', line: 5 },
    ],
  );
  assert.deepEqual(matchesIn('8:def run_step(step):', { root, cwd: '/repo/agent', defaultFile: 'actor.py' }), [
    { file: 'agent/actor.py', line: 8 },
  ]);
  assert.deepEqual(matchesIn('/elsewhere/x.py:3:y', { root, cwd: root }), [], 'nothing outside the project');
});

test('yamori hook says, after a grep, the functions it hit, and after a read, their callers and callees', {
  skip,
}, async () => {
  const ctx = await mapped();
  const hook = (input: Record<string, unknown>) => {
    const run = spawnSync(process.execPath, [BIN, 'hook'], {
      input: JSON.stringify({ cwd: ctx.root, session_id: 's1', ...input }),
      encoding: 'utf8',
      env: { ...process.env, YAMORI_HOME: ctx.home, HOME: ctx.home },
      cwd: ctx.root,
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim() ? (JSON.parse(run.stdout).hookSpecificOutput as any) : undefined;
  };
  try {
    // A prompt is not a tool call: nothing.
    assert.equal(
      hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Where does run_step call the tool?' }),
      undefined,
    );

    // A shell rg on one file prints no file name; the command names it.
    const grep = hook({
      hook_event_name: 'PostToolUse',
      session_id: 's2',
      tool_name: 'Bash',
      tool_input: { command: "rg -n 'def act' agent/actor.py" },
      tool_response: '4:def act(steps):',
    });
    assert.match(grep.additionalContext, /agent\/actor\.py:\d+-\d+ act \(function\) · matches at 4 · whole:/);
    assert.match(grep.additionalContext, /return \[run_step\(step\) for step in steps\]/);
    const again = hook({
      hook_event_name: 'PostToolUse',
      session_id: 's2',
      tool_name: 'Grep',
      tool_input: { pattern: 'def act', output_mode: 'files_with_matches' },
      tool_response: { mode: 'files_with_matches', filenames: [path.join(ctx.root, 'agent', 'actor.py')] },
    });
    assert.match(again.additionalContext, /already sent whole in this session/);

    // After a read: who calls what was read, what it calls, short callees whole.
    const read = hook({
      hook_event_name: 'PostToolUse',
      session_id: 's3',
      tool_name: 'Read',
      tool_input: { file_path: path.join(ctx.root, 'agent', 'actor.py'), offset: 4, limit: 2 },
      tool_response: { type: 'text' },
    });
    assert.match(
      read.additionalContext,
      /agent\/actor\.py:4-5 act · called from main\.py:\d+ \(run_agent\) · calls run_step \(agent\/actor\.py:8-9\)/,
    );
    assert.match(read.additionalContext, /agent\/actor\.py:8-9 run_step · whole:/);
    // A shell read in the same session: what it covers was already sent.
    const sed = hook({
      hook_event_name: 'PostToolUse',
      session_id: 's3',
      tool_name: 'Bash',
      tool_input: { command: "sed -n '1,9p' agent/actor.py" },
      tool_response: '...',
    });
    assert.doesNotMatch(sed?.additionalContext ?? '', /def run_step/, 'not sent twice');

    assert.equal(
      hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'x' }),
      undefined,
    );
    const broken = spawnSync(process.execPath, [BIN, 'hook'], { input: 'not json', encoding: 'utf8' });
    assert.equal(broken.status, 0);
    assert.equal(broken.stdout, '');
  } finally {
    ctx.cleanup();
  }
});

test('yamori hook install adds its entries next to the user’s own, once, and removes only its own', async () => {
  const { withHooks } = await import('../src/cli/hook-install.ts');
  const mine = {
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'prettier --write' }] }] },
  };
  const command = '/usr/bin/node /opt/yamori/dist/bin.js hook';
  // A prompt hook an earlier version installed goes; the user's own hooks stay.
  const earlier = {
    ...mine,
    hooks: { ...mine.hooks, UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] },
  };
  const once = withHooks(earlier, 'claude', ['grep', 'read'], command);
  const twice = withHooks(once, 'claude', ['grep', 'read'], command);
  assert.deepEqual(twice, once);
  assert.equal(once.hooks.PostToolUse.length, 2);
  assert.equal(once.hooks.PostToolUse[1].matcher, 'Grep|Read|Bash');
  assert.equal(once.hooks.UserPromptSubmit, undefined);
  assert.equal(withHooks({}, 'claude', ['grep', 'read'], command).hooks.PostToolUse[0].matcher, 'Grep|Read|Bash');
  assert.equal(withHooks({}, 'claude', ['grep', 'read'], command).hooks.UserPromptSubmit, undefined, 'no prompt hook');
  assert.equal(once.hooks.PostToolUse[1].hooks[0].command, command);
  assert.equal(withHooks({}, 'codex', ['grep'], command).hooks.PostToolUse[0].matcher, '^Bash$');
  assert.deepEqual(withHooks(once, 'claude', [], command, true), mine);
});

test('a session gets the first two searches in full, the third as names, then nothing; reads a short answer; one budget', {
  skip,
}, async () => {
  const ctx = await mapped();
  const run = (session: string, input: Record<string, unknown>) =>
    new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [BIN, 'hook'], {
        env: { ...process.env, YAMORI_HOME: ctx.home, HOME: ctx.home },
        cwd: ctx.root,
      });
      let out = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.on('close', () => resolve(out.trim() ? String(JSON.parse(out).hookSpecificOutput.additionalContext) : ''));
      child.stdin.end(JSON.stringify({ cwd: ctx.root, session_id: session, hook_event_name: 'PostToolUse', ...input }));
    });
  const search = (command: string, response: string) => ({
    tool_name: 'Bash',
    tool_input: { command },
    tool_response: response,
  });
  const first = search("rg -n 'def act' agent/actor.py", '4:def act(steps):');
  const second = search("rg -n 'def run_step' agent/actor.py", '8:def run_step(step):');
  const third = search("rg -n 'def evaluate' agent/evaluator.py", '4:def evaluate(results):');
  const fourth = search("rg -n 'def plan' agent/planner.py", '4:def plan(goal):');
  try {
    assert.match(await run('rules', first), /act \(function\) · matches at 4 · whole:/, 'first: in full');
    assert.match(await run('rules', second), /run_step \(function\) · matches at 8 · whole:/, 'second: in full');
    const names = await run('rules', third);
    assert.match(
      names,
      /^Yamori: the functions these matches are in:\nagent\/evaluator\.py:\d+-\d+ evaluate/,
      'third: names',
    );
    assert.doesNotMatch(names, /whole:/);
    assert.ok(names.length <= 500);
    assert.equal(await run('rules', fourth), '', 'later: quiet');
    // A search with nothing to say doesn't use up an answer.
    assert.equal(await run('empty', search("rg -n 'nothing here' agent/actor.py", '')), '');
    assert.match(await run('empty', first), /whole:/);

    // A read: a short answer (callers and callees), within 1,200 characters.
    const read = await run('read', {
      tool_name: 'Read',
      tool_input: { file_path: path.join(ctx.root, 'agent', 'actor.py'), offset: 4, limit: 2 },
      tool_response: { type: 'text' },
    });
    assert.match(read, /act · called from main\.py/);
    assert.ok(read.length <= 1200);

    // Calls at the same moment (Codex runs commands side by side) share one session: of
    // three searches started together, two are answered in full and one with names.
    const together = await Promise.all([first, second, third].map((input) => run('together', input)));
    assert.equal(together.filter((text) => /whole:/.test(text)).length, 2, 'two full answers');
    assert.equal(together.filter((text) => /these matches are in:/.test(text)).length, 1, 'one names-only');

    // Over the session's budget: quiet, though what is read still counts as seen.
    const dir = path.join(ctx.home, 'cache', 'hook-sessions');
    fs.writeFileSync(path.join(dir, 'spent.json'), JSON.stringify({ '@chars': '4500' }));
    assert.equal(await run('spent', first), '');
  } finally {
    ctx.cleanup();
  }
});
