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
const { claudeShaped } = await import('../src/cli/hook.ts');
const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

test("Grok's and Antigravity's hook input reads as Claude Code's: tool names and input fields", () => {
  assert.deepEqual(
    claudeShaped({
      hook_event_name: 'PostToolUse',
      tool_name: 'grep',
      tool_input: { pattern: 'x', path: 'src', '-i': true },
    }),
    {
      from: 'grok',
      input: {
        hook_event_name: 'PostToolUse',
        tool_name: 'Grep',
        tool_input: { pattern: 'x', path: 'src', '-i': true },
      },
    },
  );
  assert.deepEqual(
    claudeShaped({ tool_name: 'search_replace', tool_input: { file_path: 'a.py' } }).input.tool_name,
    'Edit',
  );
  const ag = claudeShaped({
    hookEventName: 'PostToolUse',
    conversationId: 'c',
    cwd: '/r',
    toolCall: { id: 'i', name: 'view_file', args: { AbsolutePath: '/r/a.py', StartLine: 3, EndLine: 7 } },
  });
  assert.deepEqual(ag, {
    from: 'antigravity',
    input: {
      hook_event_name: 'PostToolUse',
      session_id: 'c',
      tool_use_id: 'i',
      cwd: '/r',
      tool_name: 'Read',
      tool_input: { file_path: '/r/a.py', offset: 3, limit: 5 },
    },
  });
  // A literal query is searched as written.
  assert.equal(
    claudeShaped({
      hookEventName: 'PostToolUse',
      conversationId: 'c',
      toolCall: { id: 'i', name: 'grep_search', args: { Query: 'a.b(', IsRegex: false } },
    }).input.tool_input.pattern,
    'a\\.b\\(',
  );
  assert.equal(
    claudeShaped({
      hookEventName: 'PostToolUse',
      conversationId: 'c',
      toolCall: { id: 'i', name: 'run_command', args: { CommandLine: 'rg x' } },
    }).input.tool_input.command,
    'rg x',
  );
  // Claude Code's own input stays as it is.
  assert.deepEqual(claudeShaped({ tool_name: 'Read', tool_input: { file_path: 'a' } }), {
    from: 'claude',
    input: { tool_name: 'Read', tool_input: { file_path: 'a' } },
  });
});

test("rg's grouped output (a file's name, then its N:text lines) and Windows line ends read as matches", () => {
  const root = path.join(path.sep, 'repo');
  assert.deepEqual(
    matchesIn('src/a.py\r\n4:def a():\r\n9-    pass\r\n\r\nsrc/b.ts\r\n2:export const b = 1;\r\n', { root, cwd: root }),
    [
      { file: 'src/a.py', line: 4 },
      { file: 'src/a.py', line: 9 },
      { file: 'src/b.ts', line: 2 },
    ],
  );
});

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

    // After a read: who calls what was read and what it calls, by name.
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
    assert.doesNotMatch(read.additionalContext, /whole:/, 'callers and callees by name, no code');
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

test("Grok and Antigravity: their tool calls answered as Claude Code's; Grok's once per call, Antigravity's before its next model call", {
  skip,
}, async () => {
  const ctx = await mapped();
  const run = (input: Record<string, unknown>) => {
    const out = spawnSync(process.execPath, [BIN, 'hook'], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, YAMORI_HOME: ctx.home, HOME: ctx.home },
      cwd: ctx.root,
    });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim() ? JSON.parse(out.stdout) : undefined;
  };
  try {
    // Grok: Claude's fields with its own tool names (read_file, target_file).
    const read = run({
      hook_event_name: 'PostToolUse',
      session_id: 'g1',
      tool_use_id: 'call-1',
      cwd: ctx.root,
      tool_name: 'read_file',
      tool_input: { target_file: path.join(ctx.root, 'agent', 'actor.py'), offset: 4, limit: 2 },
      tool_response: { type: 'FileContent' },
    });
    assert.match(
      read.hookSpecificOutput.additionalContext,
      /agent\/actor\.py:4-5 act · called from main\.py:\d+ \(run_agent\)/,
    );
    // The same call again (Grok also reads Claude Code's hooks): answered once.
    const twice = run({
      hook_event_name: 'PostToolUse',
      session_id: 'g1',
      tool_use_id: 'call-1',
      cwd: ctx.root,
      tool_name: 'read_file',
      tool_input: { target_file: path.join(ctx.root, 'agent', 'actor.py'), offset: 4, limit: 2 },
    });
    assert.equal(twice, undefined);
    // Its shell, with the command's output.
    const grep = run({
      hook_event_name: 'PostToolUse',
      session_id: 'g2',
      tool_use_id: 'call-2',
      cwd: ctx.root,
      tool_name: 'run_terminal_command',
      tool_input: { command: "rg -n 'def act' agent/actor.py" },
      tool_response: { type: 'Bash', output: [52, 58], output_for_prompt: '4:def act(steps):', exit_code: 0 },
    });
    assert.match(grep.hookSpecificOutput.additionalContext, /agent\/actor\.py:\d+-\d+ act \(function\) · matches at 4/);
    // Its grep tool: the matches by file, as Grok reports them (stdout is bytes).
    const found = run({
      hook_event_name: 'PostToolUse',
      session_id: 'g3',
      tool_use_id: 'call-3',
      cwd: ctx.root,
      tool_name: 'grep',
      tool_input: { pattern: 'def run_step', glob: '**/*.py' },
      tool_response: {
        type: 'GrepSearch',
        stdout: [100, 101],
        match_count: 1,
        file_matches: [
          {
            path: path.join(ctx.root, 'agent', 'actor.py'),
            matches: [{ line_number: 8, content: 'def run_step(step):' }],
          },
        ],
      },
    });
    assert.match(
      found.hookSpecificOutput.additionalContext,
      /agent\/actor\.py:8-9 run_step \(function\) · matches at 8/,
    );

    // Antigravity: its own payload, no tool output. After the tool: {} and the answer is kept…
    const after = run({
      hookEventName: 'PostToolUse',
      conversationId: 'ag1',
      cwd: ctx.root,
      workspacePaths: [ctx.root],
      toolCall: { id: 't1', name: 'grep_search', args: { Query: 'def act', SearchPath: ctx.root, IsRegex: false } },
      stepIdx: 3,
    });
    assert.deepEqual(after, {});
    // …and handed over before the next model call, once.
    const before = run({ hookEventName: 'PreInvocation', conversationId: 'ag1', cwd: ctx.root, invocationNum: 1 });
    const message = before.injectSteps[0].systemMessage.systemMessage;
    assert.match(message, /^Yamori \(the project map\), on the code your last tool calls searched or read:/);
    assert.match(message, /agent\/actor\.py:\d+-\d+ act \(function\)/);
    assert.deepEqual(
      run({ hookEventName: 'PreInvocation', conversationId: 'ag1', cwd: ctx.root, invocationNum: 2 }),
      {},
    );
    // With the command's result (rg's grouped output, Windows line ends): its own matches.
    assert.deepEqual(
      run({
        hookEventName: 'PostToolUse',
        conversationId: 'ag3',
        cwd: ctx.root,
        toolCall: { id: 't3', name: 'run_command', args: { CommandLine: "rg -n 'def run_step' agent" } },
        result: 'Command exited with code 0.\n\nCommand output:\nagent/actor.py\r\n8:def run_step(step):\r\n',
      }),
      {},
    );
    const handed = run({ hookEventName: 'PreInvocation', conversationId: 'ag3', cwd: ctx.root, invocationNum: 1 });
    assert.match(
      handed.injectSteps[0].systemMessage.systemMessage,
      /agent\/actor\.py:8-9 run_step \(function\) · matches at 8/,
    );
    // A tool Yamori does not answer, and another event: {} too.
    assert.deepEqual(
      run({
        hookEventName: 'PostToolUse',
        conversationId: 'ag2',
        cwd: ctx.root,
        toolCall: { id: 't2', name: 'search_web', args: { query: 'x' } },
      }),
      {},
    );
    assert.deepEqual(run({ hookEventName: 'Stop', conversationId: 'ag2', cwd: ctx.root }), {});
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

test('searches are answered in full until the agent reads code an answer sent; then names only; reads get names, no code', {
  skip,
}, async () => {
  const ctx = await mapped();
  const run = (session: string, input: Record<string, unknown>, env: Record<string, string> = {}) =>
    new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [BIN, 'hook'], {
        env: { ...process.env, YAMORI_HOME: ctx.home, HOME: ctx.home, ...env },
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
  const read = (file: string, from: number, to: number) => ({
    tool_name: 'Bash',
    tool_input: { command: `sed -n '${from},${to}p' ${file}` },
    tool_response: '...',
  });
  const act = search("rg -n 'def act' agent/actor.py", '4:def act(steps):');
  const evaluate = search("rg -n 'def evaluate' agent/evaluator.py", '4:def evaluate(results):');
  const plan = search("rg -n 'def plan' agent/planner.py", '4:def plan(goal):');
  try {
    // An agent that uses the answers: every search in full.
    assert.match(await run('uses', act), /act \(function\) · matches at 4 · whole:/);
    assert.match(await run('uses', read('agent/evaluator.py', 1, 3)), /^$|called from|calls/, 'a read elsewhere');
    assert.match(await run('uses', evaluate), /evaluate \(function\) · matches at 4 · whole:/, 'still in full');

    // An agent that reads past them: after it reads code an answer sent, names only.
    assert.match(await run('past', act), /whole:/);
    await run('past', read('agent/actor.py', 4, 5));
    const later = await run('past', evaluate);
    assert.match(later, /^Yamori: the functions these matches are in:\nagent\/evaluator\.py:\d+-\d+ evaluate/);
    assert.doesNotMatch(later, /whole:/);
    assert.ok(later.length <= 500);
    assert.doesNotMatch(await run('past', plan), /whole:/, 'for the rest of the session');

    // A read: who calls it and what it calls, by name, no code.
    const around = await run('read', read('agent/actor.py', 4, 5));
    assert.match(around, /act · called from main\.py:\d+ \(run_agent\) · calls run_step/);
    assert.doesNotMatch(around, /whole:/);
    assert.ok(around.length <= 800);

    // The earlier rules (benchmarks): reads get callee code, re-reads change nothing.
    const old = { YAMORI_HOOK_RULES: 'old' };
    assert.match(await run('old-read', read('agent/actor.py', 4, 5), old), /run_step · whole:/);
    await run('old', act, old);
    await run('old', read('agent/actor.py', 4, 5), old);
    assert.match(await run('old', evaluate, old), /whole:/);

    // Calls at the same moment (Codex runs commands side by side) don't lose each other's
    // count: the session's total is every answer's length.
    const together = await Promise.all([act, evaluate, plan].map((input) => run('together', input)));
    const saved = JSON.parse(fs.readFileSync(path.join(ctx.home, 'cache', 'hook-sessions', 'together.json'), 'utf8'));
    assert.equal(
      Number(saved['@chars']),
      together.reduce((sum, text) => sum + text.length, 0),
    );

    // Over the session's budget: quiet.
    fs.writeFileSync(path.join(ctx.home, 'cache', 'hook-sessions', 'spent.json'), JSON.stringify({ '@chars': '6000' }));
    assert.equal(await run('spent', act), '');
  } finally {
    ctx.cleanup();
  }
});
