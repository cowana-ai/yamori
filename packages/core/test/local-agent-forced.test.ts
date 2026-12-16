// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies.
// The local agent makes a small model answer when it would otherwise fail: a repeated
// read, a context about to fill, the step cap, the time limit, or an answer that is not
// the JSON asked for. The forced answer is one plain message with the task and what the
// tools read, the schema enforced and no tools.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type AgentTool, ALREADY_READ, type Chat, runLocalAgent } from '../src/ai/local-agent.ts';
import { chatOpenAI, ModelError, serverReason } from '../src/ai/ollama.ts';

const ANSWER = JSON.stringify({ verdict: 'fine', why: 'The callers still get a list.' });
const task = {
  system: 'Check the change.',
  user: 'Does humanize_sections still return a list?',
  schema: {
    type: 'object',
    required: ['verdict', 'why'],
    additionalProperties: false,
    properties: { verdict: { type: 'string', enum: ['fine', 'broken'] }, why: { type: 'string', maxLength: 80 } },
  },
  temperature: 0,
};
function readTool(text = (args: any) => `lines ${args.start_line}-${args.end_line} of ${args.path}`) {
  const runs: any[] = [];
  const tool: AgentTool = {
    spec: {
      name: 'read_source',
      description: 'Read lines of a file.',
      parameters: {
        type: 'object',
        required: ['path', 'start_line', 'end_line'],
        properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } },
      },
    },
    run: async (args) => {
      runs.push(args);
      return { text: text(args) };
    },
  };
  return { tool, runs };
}
const call = (id: string, start: number, end = start + 8) => ({
  id,
  name: 'read_source',
  arguments: { path: 'humanize.py', start_line: start, end_line: end },
});
// Each reply in turn: a string is text, an array is tool calls, an Error is thrown, and an
// object is a whole reply. Records every request in full.
function script(replies: any[]) {
  const requests: any[] = [];
  const chat: Chat = async (request) => {
    requests.push(request);
    const next = replies.shift();
    if (next === undefined) throw new Error('no more scripted replies');
    if (next instanceof Error) throw next;
    if (typeof next === 'string') return { content: next, toolCalls: [] };
    if (Array.isArray(next)) return { content: '', toolCalls: next };
    return next;
  };
  return { chat, requests };
}
const forcedRequest = (request: any) => {
  assert.equal(request.tools, undefined, 'no tools offered');
  assert.ok(request.schema, 'the schema is enforced');
  assert.equal(request.messages.length, 1);
  assert.equal(request.messages[0].role, 'user');
  return request.messages[0].content as string;
};

test('a repeated read is answered from what was read; only repeats force the answer', async () => {
  const { tool, runs } = readTool();
  const { chat, requests } = script([
    [call('a', 92, 100)],
    [call('b', 92, 100), call('c', 1, 9)],
    [call('d', 92, 100)],
    ANSWER,
  ]);
  const result = await runLocalAgent({ task, tools: [tool], chat });
  assert.equal(result.forced, 'repeat');
  assert.deepEqual(result.value, JSON.parse(ANSWER));
  assert.equal(runs.length, 2, 'lines 92-100 ran once, lines 1-9 once');
  const second = requests[2].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assert.deepEqual(second, ['lines 92-100 of humanize.py', ALREADY_READ, 'lines 1-9 of humanize.py']);
  const content = forcedRequest(requests[3]);
  assert.match(content, /Does humanize_sections still return a list\?/);
  assert.match(content, /What you read with the tools:/);
  assert.match(content, /lines 92-100 of humanize\.py/);
  assert.match(content, /lines 1-9 of humanize\.py/);
  assert.doesNotMatch(content, /already read/);
  assert.match(content, /Answer now with the JSON object only\.$/);
});

test('the loop answers before the context fills, and the forced message fits', async () => {
  const big = 'x'.repeat(7000);
  const { tool } = readTool(() => big);
  // 500 prompt tokens plus a read of ~2300 fits 75% of 4096; the second read does not.
  const { chat, requests } = script([
    { content: '', toolCalls: [call('a', 1)], usage: { input: 500, output: 20 } },
    { content: '', toolCalls: [call('b', 20)], usage: { input: 2900, output: 20 } },
    ANSWER,
  ]);
  const result = await runLocalAgent({ task, tools: [tool], chat, contextTokens: 4096 });
  assert.equal(result.forced, 'context');
  assert.equal(requests.length, 3);
  const content = forcedRequest(requests[2]);
  assert.ok(content.length / 3 <= 4096 * 0.75, 'the forced message stays within the context share');
  assert.equal(content.split(big).length - 1, 1, 'only the read that fits is included');
});

test('without a known context the loop only stops on what the server says', async () => {
  const { tool } = readTool();
  const full = new ModelError('context', 'The local model server could not complete the request (HTTP 400: …).');
  const { chat, requests } = script([[call('a', 1)], full, ANSWER]);
  const result = await runLocalAgent({ task, tools: [tool], chat });
  assert.equal(result.forced, 'context');
  assert.match(forcedRequest(requests[2]), /lines 1-9 of humanize\.py/);
});

test('an answer that is not the JSON asked for gets one forced try', async () => {
  const { tool } = readTool();
  const notJson = script([[call('a', 1)], 'It looks fine to me.', ANSWER]);
  const result = await runLocalAgent({ task, tools: [tool], chat: notJson.chat });
  assert.equal(result.forced, 'invalid');
  assert.deepEqual(result.value, JSON.parse(ANSWER));

  const tooLong = JSON.stringify({ verdict: 'fine', why: 'y'.repeat(200) });
  const stillBad = script([tooLong, tooLong]);
  await assert.rejects(
    runLocalAgent({ task, tools: [tool], chat: stillBad.chat }),
    (error: any) => error.kind === 'schema',
    'a forced answer that is still wrong fails the attempt',
  );
  assert.equal(stillBad.requests.length, 2);
});

test('when the time runs out the model answers from what it read', async () => {
  const { tool } = readTool();
  const requests: any[] = [];
  const chat: Chat = async (request) => {
    requests.push(request);
    if (requests.length === 1) return { content: '', toolCalls: [call('a', 1)] };
    // A model that never answers. The deadline's timer does not keep Node 22 running, so the
    // fake holds its own until the deadline aborts it, as a real request's socket would.
    if (request.tools?.length)
      return new Promise((_, reject) => {
        const hold = setTimeout(() => reject(new Error('the deadline never fired')), 5000);
        request.signal.addEventListener('abort', () => {
          clearTimeout(hold);
          reject(new ModelError('timeout', 'timed out'));
        });
      });
    return { content: ANSWER, toolCalls: [] };
  };
  const result = await runLocalAgent({ task, tools: [tool], chat, timeoutMs: 100 });
  assert.equal(result.forced, 'time');
  assert.match(forcedRequest(requests[2]), /lines 1-9 of humanize\.py/);
});

test('a stop from the user is not turned into an answer', async () => {
  const { tool } = readTool();
  const stop = new AbortController();
  const chat: Chat = async (request) => {
    stop.abort();
    throw Object.assign(new Error('aborted'), { name: 'AbortError', signal: request.signal });
  };
  await assert.rejects(runLocalAgent({ task, tools: [tool], chat, signal: stop.signal }), (error: any) =>
    ['server', 'timeout'].includes(error.kind),
  );
});

test("the server's own reason is kept, and a full context is told apart", async () => {
  assert.equal(
    serverReason(
      JSON.stringify({
        error: {
          code: 400,
          message: 'request (8505 tokens) exceeds the available context size (8192 tokens), try increasing it',
          type: 'exceed_context_size_error',
        },
      }),
    ),
    'request (8505 tokens) exceeds the available context size (8192 tokens), try increasing it',
  );
  assert.equal(serverReason(JSON.stringify({ error: 'model not found' })), 'model not found');
  assert.equal(serverReason('  plain\n text '), 'plain text');
  assert.equal(serverReason('z'.repeat(500)).length, 200);

  const reply = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const ask = (fetcher: typeof fetch) =>
    chatOpenAI({ base: 'http://127.0.0.1:1', messages: [{ role: 'user', content: 'hi' }] }, fetcher);
  await assert.rejects(
    ask(
      reply(400, {
        error: {
          message: 'request (8505 tokens) exceeds the available context size (8192 tokens)',
          type: 'exceed_context_size_error',
        },
      }),
    ),
    (error: any) =>
      error.kind === 'context' &&
      /HTTP 400: request \(8505 tokens\) exceeds the available context size \(8192 tokens\)/.test(error.message),
  );
  await assert.rejects(
    ask(reply(400, { error: { message: 'tools are not supported by this model' } })),
    (error: any) => error.kind === 'no-tools',
  );
  await assert.rejects(
    ask(reply(500, { error: { message: 'Failed to parse input at pos 12' } })),
    (error: any) => error.kind === 'server' && /HTTP 500: Failed to parse input at pos 12/.test(error.message),
  );
});
