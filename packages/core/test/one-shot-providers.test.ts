// Grok and Antigravity as Yamori's own AI: one prompt at a time, tools off,
// the prompt on stdin and the JSON schema enforced by the CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import engine from '../src/engine/engine.cjs';
import { createRegistry } from '../src/provider/registry.ts';
import type { Provider } from '../src/provider/types.ts';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['steps'],
  properties: { steps: { type: 'array', items: { type: 'string' } } },
};
const ANSWER = { steps: ['Keep the paid orders.', 'Add up their prices.'] };

test('grok and antigravity run with their tools off and never take the prompt on the command line', () => {
  const grok = engine.oneShotArgs('grok', SCHEMA, { model: 'grok-x', effort: 'low' });
  assert.equal(grok[0], '-p');
  assert.deepEqual(grok.slice(grok.indexOf('--tools'), grok.indexOf('--tools') + 2), ['--tools', '']);
  assert.deepEqual(grok.slice(grok.indexOf('--deny'), grok.indexOf('--deny') + 2), ['--deny', 'MCPTool(*)']);
  assert.equal(grok[grok.indexOf('--json-schema') + 1], JSON.stringify(SCHEMA));
  assert.deepEqual(grok.slice(-4), ['--model', 'grok-x', '--reasoning-effort', 'low']);
  const agy = engine.oneShotArgs('antigravity', SCHEMA, { model: 'model-low', effort: 'high' });
  assert.equal(agy[agy.indexOf('--mode') + 1], 'plan', 'Antigravity stays in its read-only Plan mode');
  assert.equal(agy[agy.indexOf('--input-format') + 1], 'stream-json');
  assert.equal(agy.at(-1), '-p=', 'print mode, its prompt read from stdin');
  assert.ok(!agy.includes('--reasoning-effort') && !agy.includes('--dangerously-skip-permissions'));
});

test('runOneShot sends the prompt on stdin with the answer-directly line, and reads each reply', async () => {
  const seen: { args: string[]; input: string; cwd?: string }[] = [];
  const grokOut = JSON.stringify(
    {
      type: 'result',
      is_error: false,
      structured_output: ANSWER,
      modelUsage: { 'grok-x': {} },
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 40 },
    },
    null,
    2,
  );
  const run = async (
    _binary: string,
    args: string[],
    input: string,
    options: { cwd?: string; onStdout?: (chunk: string) => void },
  ) => {
    seen.push({ args, input, cwd: options.cwd });
    const out = args.includes('stream-json')
      ? [
          JSON.stringify({ event: 'init', init: { cwd: '/tmp/x', tools: [] } }),
          JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE' } }),
          JSON.stringify({
            event: 'result',
            result: {
              status: 'SUCCESS',
              response: '```json\n' + JSON.stringify(ANSWER, null, 2) + '\n```\n' + JSON.stringify(ANSWER),
              usage: { input_tokens: 90, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 10 },
            },
          }),
        ].join('\n') + '\n'
      : grokOut;
    options.onStdout?.(out);
    return out;
  };
  const grok = await engine.runOneShot('/bin/grok', 'grok', 'Explain the order total.', SCHEMA, {
    cwd: '/tmp/empty',
    run,
  });
  assert.deepEqual(JSON.parse(grok.text), ANSWER);
  assert.equal(grok.model, 'grok-x');
  assert.deepEqual(grok.usage, { input: 120, output: 30, cacheRead: 40 });
  assert.match(
    seen[0]?.input ?? '',
    /^Explain the order total\.\n\nEverything you need is in this message\. Do not call any tools/,
  );
  assert.equal(seen[0]?.cwd, '/tmp/empty');
  const phases: string[] = [];
  const agy = await engine.runOneShot('/bin/agy', 'antigravity', 'Explain the order total.', SCHEMA, {
    cwd: '/tmp/empty',
    run,
    onActivity: (phase) => phases.push(phase),
  });
  assert.deepEqual(JSON.parse(agy.text), ANSWER, 'a fenced answer repeated on its own line still reads');
  assert.deepEqual(agy.usage, { input: 90, output: 25, cacheRead: 10 });
  assert.deepEqual(phases, ['Thinking']);
  const message = JSON.parse(seen[1]?.input ?? '{}');
  assert.equal(message.event, 'user');
  assert.match(message.message.content, /^Explain the order total\.\n\nEverything you need/);
  assert.ok(
    !seen.some((call) => call.args.some((arg) => arg.includes('order total'))),
    'the prompt is never a command-line argument',
  );
});

test('grok and antigravity failures read as their own messages', () => {
  assert.throws(
    () => engine.grokReply(JSON.stringify({ is_error: true, result: 'Rate limit reached.' })),
    /Rate limit reached/,
  );
  assert.throws(() => engine.grokReply('not json'), /Grok returned an unexpected response/);
  assert.throws(
    () =>
      engine.antigravityReply(
        JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'quota exhausted' } }),
      ),
    /quota exhausted/,
  );
  assert.throws(
    () => engine.antigravityReply(JSON.stringify({ event: 'init', init: {} })),
    /Antigravity ended without an answer/,
  );
  assert.throws(
    () =>
      engine.antigravityReply(
        JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'I could not do that.' } }),
      ),
    /did not return the JSON answer/,
  );
});

test('their model lists and sign-in checks are read from each CLI', async () => {
  const outputs: Record<string, string> = {
    grok: 'You are logged in with grok.com.\n\nDefault model: grok-x\n\nAvailable models:\n  * grok-x (default)\n  grok-y-mini\n',
    antigravity: 'Fetching available models...\nmodel-a-high\tModel A (High)\nmodel-a-low\tModel A (Low)\n',
  };
  const run = (provider: string) => async () => outputs[provider] ?? '';
  const grok = await engine.oneShotModels('grok', '/bin/grok', undefined, run('grok'));
  assert.deepEqual(
    grok.map((model) => [model.id, model.isDefault, model.effort]),
    [
      ['grok-x', true, 'low'],
      ['grok-y-mini', false, 'low'],
    ],
  );
  const agy = await engine.oneShotModels('antigravity', '/bin/agy', undefined, run('antigravity'));
  assert.deepEqual(
    agy.map((model) => [model.id, model.label, model.effort]),
    [
      ['model-a-high', 'Model A (High)', null],
      ['model-a-low', 'Model A (Low)', null],
    ],
  );
  const { readStatus } = engine as unknown as {
    readStatus: (
      provider: string,
      result: { code: number | null; out: string },
    ) => { signedIn: boolean | null; account?: string };
  };
  assert.deepEqual(readStatus('grok', { code: 0, out: outputs.grok as string }), {
    signedIn: true,
    account: 'grok.com',
  });
  assert.deepEqual(readStatus('antigravity', { code: 0, out: 'Signed in as reader@example.com (Google OAuth).\n' }), {
    signedIn: true,
    account: 'reader@example.com (Google OAuth)',
  });
  assert.equal(readStatus('antigravity', { code: 1, out: 'Not signed in.\n' }).signedIn, false);
});

test('grok and antigravity are providers to choose', async () => {
  const stub = (id: 'grok' | 'antigravity'): Provider => ({
    id,
    displayName: id,
    status: async () => ({ found: true, loggedIn: true }),
    models: async () => [],
    requestStructured: async () => ({ raw: '{}' }),
  });
  const registry = createRegistry({
    configFile: '/nonexistent/config.json',
    providers: { grok: stub('grok'), antigravity: stub('antigravity') },
  });
  assert.equal((await registry.resolve({ provider: 'grok' })).provider.id, 'grok');
  assert.equal((await registry.resolve({ provider: 'antigravity', model: 'model-a-low' })).config.model, 'model-a-low');
  assert.equal(engine.PROVIDERS.grok, 'Grok');
  assert.equal(engine.PROVIDERS.antigravity, 'Antigravity');
});

test('chat reads the project only and work may edit it, never run commands; each turn continues the last', () => {
  const chat = engine.agentTurnArgs('grok', SCHEMA, { mode: 'chat', resumeId: 'g-1' });
  assert.equal(
    chat[chat.indexOf('--permission-mode') + 1],
    'default',
    'only reads run unasked; a headless run refuses the rest',
  );
  for (const rule of ['Edit', 'Write', 'WebFetch', 'WebSearch', 'Task'])
    assert.ok(chat.join(' ').includes('--deny ' + rule), rule);
  assert.ok(
    chat.includes('MCPTool(yamori__find)') && !chat.includes('MCPTool(yamori__add_note)'),
    "only Yamori's read-only lookups",
  );
  assert.deepEqual(chat.slice(chat.indexOf('--resume'), chat.indexOf('--resume') + 2), ['--resume', 'g-1']);
  const work = engine.agentTurnArgs('grok', SCHEMA, { mode: 'work' });
  assert.equal(work[work.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.ok(!work.includes('bypassPermissions') && !work.includes('--always-approve'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-agy-home-'));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    JSON.stringify({ permissions: { deny: ['read_file(.env)'], ask: ['command(git push)'], allow: ['command(git)'] } }),
  );
  const agyChat = engine.agentTurnArgs('antigravity', SCHEMA, { mode: 'chat', resumeId: 'c-1', home });
  assert.equal(agyChat[agyChat.indexOf('--mode') + 1], 'plan');
  const rules = JSON.parse(agyChat[agyChat.indexOf('--settings') + 1] ?? '{}').permissions;
  assert.deepEqual(
    rules.deny,
    ['read_file(.env)', 'write_file(*)', 'command(*)', 'execute_url(*)'],
    "the user's own deny rules stay, next to Yamori's",
  );
  assert.deepEqual(rules.ask, ['command(git push)']);
  assert.ok(!rules.allow.includes('command(git)'), "the user's allow rules don't widen a read-only chat");
  assert.deepEqual(agyChat.slice(agyChat.indexOf('--conversation'), agyChat.indexOf('--conversation') + 2), [
    '--conversation',
    'c-1',
  ]);
  const agyWork = engine.agentTurnArgs('antigravity', SCHEMA, { mode: 'work' });
  assert.equal(agyWork[agyWork.indexOf('--mode') + 1], 'accept-edits');
  assert.ok(
    !agyWork.includes('auto') && !agyWork.includes('--dangerously-skip-permissions'),
    'never the default (auto) mode',
  );
});

test("Yamori's panel chats and carries out plans with grok, keeping its session", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-fake-grok-'));
  const fake = path.join(dir, 'grok.cjs'),
    calls = path.join(dir, 'calls.jsonl');
  // A stand-in for the grok CLI: it records how it was called and answers like grok -p --output-format json.
  fs.writeFileSync(
    fake,
    `let input = ''; process.stdin.on('data', (d) => (input += d)); process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  require('node:fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input, cwd: process.cwd() }) + '\\n');
  const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);
  const answer = schema.required.includes('status') ? { status: 'completed', summary: 'Added the comment.' } : { message: 'It returns a record.' };
  process.stdout.write(JSON.stringify({ type: 'result', structured_output: answer, session_id: 'g-7', usage: { input_tokens: 5, output_tokens: 2 } }, null, 2));
});`,
  );
  const phases: unknown[] = [];
  const chat = await engine.implementPlan({
    provider: 'grok',
    cliPath: fake,
    cwd: dir,
    prompt: 'What does it return?',
    mode: 'chat',
    onProgress: (update: unknown) => phases.push(update),
  } as never);
  assert.equal((chat as { summary: string }).summary, 'It returns a record.');
  assert.deepEqual((chat as { session: unknown }).session, { provider: 'grok', cwd: dir, id: 'g-7' });
  const work = await engine.implementPlan({
    provider: 'grok',
    cliPath: fake,
    cwd: dir,
    prompt: 'Add a comment.',
    mode: 'work',
    session: { provider: 'grok', cwd: dir, id: 'g-7' },
  } as never);
  assert.equal((work as { summary: string }).summary, 'Added the comment.');
  const [first, second] = fs
    .readFileSync(calls, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[]; input: string; cwd: string });
  assert.ok(first && second);
  assert.equal(fs.realpathSync(first.cwd), fs.realpathSync(dir), 'chat runs in the project folder');
  assert.equal(first.args[first.args.indexOf('--permission-mode') + 1], 'default');
  assert.match(
    first.input,
    /^What does it return\?\n\nIn this session you can read and search the project's files\. Changing files and running commands are turned off/,
  );
  assert.equal(second.args[second.args.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.deepEqual(
    second.args.slice(second.args.indexOf('--resume'), second.args.indexOf('--resume') + 2),
    ['--resume', 'g-7'],
    'work continues the chat',
  );
  assert.match(second.input, /Running commands is turned off: don't run tests, git or any other command/);
});

test('an Antigravity run that stops at a step it may not take says so', () => {
  assert.throws(
    () => engine.antigravityReply(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } })),
    /stopped without an answer: one of its steps needed a permission .*Any file edits it made are kept/,
  );
  assert.deepEqual(
    engine.grokReply(JSON.stringify({ type: 'result', structured_output: ANSWER, session_id: 'g-2' })).sessionId,
    'g-2',
  );
  assert.throws(
    () => engine.grokReply(JSON.stringify({ type: 'error', message: 'You have reached your usage limit for now.' })),
    /reached your usage limit/,
  );
});
