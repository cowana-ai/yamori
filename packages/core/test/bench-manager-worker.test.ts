// biome-ignore-all lint/suspicious/noExplicitAny: result rows and calls read back from JSON.
// scripts/bench-mcp/manager-worker.mjs without any agent: the offline check of every fixture, the
// lock, and a whole run with two stand-in scripts for Grok and Claude Code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const BENCH = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'bench-mcp');
const run = (args: string[], env: Record<string, string> = {}, script = path.join(BENCH, 'manager-worker.mjs')) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const done = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...own, ...env },
    timeout: 120_000,
  });
  return { code: done.status, out: done.stdout, err: done.stderr };
};
const temp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-test-')));

// Answers as the manager or does the work as the worker, in the CLIs' own output format, and
// keeps what it was started with.
const STAND_IN = `
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const text = args[args.indexOf('-p') + 1];
const grok = args.includes('--allow');
const manager = text.startsWith('You manage');
const say = (one) => console.log(JSON.stringify(one));
const config = grok
  ? fs.readFileSync(path.join(process.env.GROK_HOME, 'config.toml'), 'utf8')
  : args[args.indexOf('--mcp-config') + 1];
const file = grok && path.join(process.env.GROK_HOME, 'hooks', 'yamori.json');
const hooks = grok ? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') : (args[args.indexOf('--settings') + 1] ?? '');
const hooked = args.includes('--settings') || (grok && !!hooks);
if (hooked) fs.appendFileSync(process.env.YAMORI_HOOK_LOG, JSON.stringify({ added: 40 }) + '\\n');
const settings = path.join(process.env.HOME, '.claude', 'settings.json');
const mode = grok ? JSON.parse(fs.readFileSync(settings, 'utf8')).permissions.defaultMode : undefined;
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ manager, text, args, config, hooked, mode, home: process.env.HOME, cwd: process.cwd() }) + '\\n');
say({ type: 'system', subtype: 'init', model: 'stand-in', mcp_servers: config.includes('yamori') ? [{ name: 'yamori' }] : [] });
// As Grok does: a server's tool goes through its own use_tool.
if (grok && config.includes('mcp_servers')) say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'y', name: 'use_tool', input: { tool_name: 'yamori__task_brief', tool_input: {} } }] } });
const review = text.includes('says it is done');
let result = 'Change src/price.js and src/checkout.js. two-years changes src/price.js too. Discounts never stack.';
if (review) result = 'Here it is:\\n{"accept": true, "outside": [], "overlaps": ["src/price.js"], "followUp": ""}';
if (!manager) {
  fs.cpSync(process.env.STAND_IN_SOLUTION, process.cwd(), { recursive: true });
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm test' } }] } });
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } });
  result = 'Done.';
}
say({ type: 'result', subtype: 'success', is_error: false, result, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 } });
`;

test('the offline check: every fixture is sound, the tools say what the task list says, and the lock holds', () => {
  const { code, out, err } = run(['--dry-run', '--timeout', '60']);
  assert.equal(code, 0, out + err);
  assert.equal(out.match(/^ok /gm)?.length, 5);
  assert.match(out, /No agent was started\./);
});

test('a changed task stops the run, and starting agents takes --yes', () => {
  const at = temp();
  try {
    fs.cpSync(path.join(BENCH, 'manager-worker'), path.join(at, 'manager-worker'), { recursive: true });
    const script = path.join(at, 'manager-worker.mjs');
    fs.copyFileSync(path.join(BENCH, 'manager-worker.mjs'), script);
    const asked = run([], {}, script);
    assert.deepEqual([asked.code, /30 runs/.test(asked.err)], [2, true], asked.err);
    fs.appendFileSync(path.join(at, 'manager-worker', 'control.md'), '\nUse Yamori.\n');
    const changed = run(['--dry-run'], {}, script);
    assert.deepEqual([changed.code, /control\.md/.test(changed.err)], [2, true], changed.err);
    assert.match(run(['--lock'], {}, script).err, /Raise "version"/);
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
});

test('a whole run with stand-ins: both arms are told the same, only one has Yamori, and the work is scored', () => {
  const at = temp();
  try {
    const agent = path.join(at, 'agent.mjs');
    fs.writeFileSync(agent, STAND_IN);
    const log = path.join(at, 'calls.jsonl');
    const out = path.join(at, 'out');
    const env = {
      GROK_BIN: agent,
      CLAUDE_BIN: agent,
      YAMORI_MCP: agent,
      BENCH_HOME: path.join(at, 'home'),
      STAND_IN_LOG: log,
      STAND_IN_SOLUTION: path.join(BENCH, 'manager-worker', 'fixtures', 'student-price', 'solution'),
    };
    const done = run(['--yes', '--limit', '1', '--reps', '1', '--out', out], env);
    assert.equal(done.code, 0, done.out + done.err);
    const rows = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
    assert.deepEqual(
      rows.map((row: any) => [row.arm, row.right, row.review, row.first.right, row.manager.input, row.error]),
      ['control', 'yamori'].map((arm) => [
        arm,
        true,
        { accept: true, rightCall: true, outside: true, overlaps: true },
        true,
        200,
        undefined,
      ]),
    );
    const calls = fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map((one) => one.manager),
      [true, false, true, true, false, true],
    );
    // The temp folders differ, nothing else does.
    const told = (one: any) => one.text.replace(/\(.+?, branch/, '(…, branch');
    assert.deepEqual(calls.slice(0, 3).map(told), calls.slice(3).map(told));
    assert.deepEqual(
      calls.map((one) => /yamori/.test(one.config)),
      [false, false, false, true, true, true],
    );
    assert.deepEqual(
      rows.map((row: any) => row.yamoriCalls),
      [{}, { task_brief: 2 }],
    );
    // As installed: the server and the hooks, for the manager and the worker.
    assert.deepEqual(
      calls.map((one) => one.hooked),
      [false, false, false, true, true, true],
    );
    assert.deepEqual(rows[1].hooks, { calls: 3, answers: 3, characters: 120 });
    // Grok imports servers and hooks from the HOME it sees, and works only in its own folder.
    for (const one of calls.filter((call) => call.manager)) {
      assert.equal(one.home, path.join(at, 'home', 'empty'));
      assert.equal(one.mode, 'dontAsk');
      assert.match(one.config, /\[compat\.claude\]\nmcps = false/);
      assert.ok(!one.args.includes('--add-dir'));
    }
    const [manager, worker] = calls;
    assert.ok(worker.cwd.startsWith(path.join(manager.cwd, '.worktrees')), `${worker.cwd} in ${manager.cwd}`);
    for (const one of calls)
      assert.ok(!one.args.some((arg: string) => /bypass|always-approve|yolo|dangerously/.test(arg)));
    assert.match(
      fs.readFileSync(path.join(out, 'RESULTS.md'), 'utf8'),
      /nothing outside the scope\) \| 1\/1 \| 1\/1 \|/,
    );
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
});

test('Claude Code as the manager: no Grok is started, it cannot edit, and both arms are told the same', () => {
  const at = temp();
  try {
    const agent = path.join(at, 'agent.mjs');
    fs.writeFileSync(agent, STAND_IN);
    const log = path.join(at, 'calls.jsonl');
    const out = path.join(at, 'out');
    const done = run(['--yes', '--manager', 'claude', '--limit', '1', '--reps', '1', '--out', out], {
      GROK_BIN: path.join(at, 'no-grok'),
      CLAUDE_BIN: agent,
      YAMORI_MCP: agent,
      BENCH_HOME: path.join(at, 'home'),
      STAND_IN_LOG: log,
      STAND_IN_SOLUTION: path.join(BENCH, 'manager-worker', 'fixtures', 'student-price', 'solution'),
    });
    assert.equal(done.code, 0, done.out + done.err);
    const rows = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
    assert.deepEqual(
      rows.map((row: any) => [row.arm, row.manages, row.right, row.turns.map((one: any) => one.who).join(), row.error]),
      ['control', 'yamori'].map((arm) => [arm, 'claude', true, 'manager,worker,manager', undefined]),
    );
    const calls = fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const listed = (one: any, flag: string) => (one.args[one.args.indexOf(flag) + 1] as string).split(',');
    for (const one of calls.filter((call) => call.manager)) {
      assert.ok(listed(one, '--disallowedTools').includes('Edit'));
      assert.ok(!listed(one, '--allowedTools').some((tool) => /^(Edit|Write)$|npm test/.test(tool)));
    }
    assert.deepEqual(
      calls.map((one) => [/yamori/.test(one.config), one.hooked]),
      [false, false, false, true, true, true].map((on) => [on, on]),
    );
    const told = (one: any) => one.text.replace(/\(.+?, branch/, '(…, branch');
    assert.deepEqual(calls.slice(0, 3).map(told), calls.slice(3).map(told));
    assert.ok(!fs.existsSync(path.join(at, 'home', 'grok')), 'no Grok home is written');
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
});
