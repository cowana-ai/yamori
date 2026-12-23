// biome-ignore-all lint/suspicious/noExplicitAny: JSON-RPC replies are parsed JSON.
// Yamori's own stdio wire (src/mcp/stdio.ts), byte for byte, and what the lean server says
// with it: version negotiation, errors, batches, repeated code left out, file outlines,
// and `yamori find` on the command line.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const { available } = require('../src/stages/db.ts');
const { findTail } = await import('../src/mcp/tools/find.ts');
const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

// Sends raw lines to `yamori mcp` and collects the replies to the ids it waits for.
function exchange(root: string, home: string, lines: string[], ids: (string | number)[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'mcp', '--root', root], {
      env: { ...process.env, YAMORI_HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    const replies = () =>
      out
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    const seen = (reply: any) => (Array.isArray(reply) ? reply.map((item) => item.id) : [reply.id]);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (ids.every((id) => replies().some((reply) => seen(reply).includes(id)))) child.stdin.end();
    });
    child.on('error', reject);
    child.on('close', () => resolve(replies()));
    for (const line of lines) child.stdin.write(`${line}\n`);
  });
}

test('the stdio wire negotiates versions, answers errors by the book and handles batches', { skip }, async () => {
  const ctx = await mapped({ map: false });
  try {
    const replies = await exchange(
      ctx.root,
      ctx.home,
      [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
        }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'no_such_tool', arguments: {} },
        }),
        '{not json',
        JSON.stringify([
          { jsonrpc: '2.0', id: 'a', method: 'ping' },
          { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
        ]),
      ],
      [1, 2, 3, 4, 'a', 'b'],
    );
    const byId = (id: unknown) => replies.flat().find((reply) => reply.id === id);
    assert.equal(byId(1).result.protocolVersion, '2025-11-25', 'an unknown version gets the newest');
    assert.equal(byId(1).result.serverInfo.name, 'yamori');
    assert.deepEqual(byId(2).result, {});
    assert.equal(byId(3).error.code, -32601);
    assert.equal(byId(4).error.code, -32602);
    assert.equal(replies.find((reply) => reply.id === null)?.error.code, -32700);
    assert.ok(Array.isArray(replies.find((reply) => Array.isArray(reply))), 'a batch is answered as one array');
    assert.equal(byId('b').result.tools.length, 10);
  } finally {
    ctx.cleanup();
  }
});

test('the lean tool list is the generated manifest of the current tools', () => {
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, '..', 'scripts', 'gen-tools-manifest.mjs'), '--check'],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
});

test('find leaves out code it already sent in the session, and a path alone gives the outline', { skip }, async () => {
  const ctx = await mapped();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--root', ctx.root],
    env: { ...process.env, YAMORI_HOME: ctx.home, PATH: path.join(ctx.home, 'no-bin'), HOME: ctx.home } as Record<
      string,
      string
    >,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  try {
    await client.connect(transport);
    const text = async (args: Record<string, unknown>) =>
      ((await client.callTool({ name: 'find', arguments: args })) as any).content[0].text as string;
    const first = await text({ query: 'run_step' });
    assert.match(first, /def run_step/);
    assert.equal(findTail(first).hits?.[0]?.complete, true);
    const again = await text({ query: 'run_step' });
    assert.doesNotMatch(again, /def run_step/, 'sent once is enough');
    assert.match(again, /same code as sent earlier in this session/);
    assert.equal(findTail(again).hits?.[0]?.symbol, 'run_step', 'the header still says where it is');

    // Changed code is sent again.
    const actor = path.join(ctx.root, 'agent', 'actor.py');
    const stat = fs.statSync(actor);
    fs.writeFileSync(
      actor,
      fs.readFileSync(actor, 'utf8').replace('return call_tool("search", step)', 'return call_tool("lookup", step)'),
    );
    fs.utimesSync(actor, new Date(), new Date(stat.mtimeMs + 2000));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.match(await text({ query: 'run_step' }), /lookup/);

    const outline = await text({ query: 'agent/actor.py' });
    assert.match(outline, /^agent\/actor\.py · \d+ lines/);
    assert.match(outline, /\d+-\d+ act {2}def act\(steps\):/);
  } finally {
    await client.close();
    ctx.cleanup();
  }
});

test('yamori find answers on the command line, exit 3 when nothing matches', { skip }, async () => {
  const ctx = await mapped();
  try {
    const env = { ...process.env, YAMORI_HOME: ctx.home, HOME: ctx.home };
    const found = spawnSync(process.execPath, [BIN, 'find', 'run each step', '--root', ctx.root], {
      encoding: 'utf8',
      env,
    });
    assert.equal(found.status, 0, found.stderr);
    assert.match(found.stdout, /agent\/actor\.py:\d+-\d+ · (run_step|act)/);
    const json = spawnSync(process.execPath, [BIN, 'find', 'run_step', '--json', '--root', ctx.root], {
      encoding: 'utf8',
      env,
    });
    assert.equal(JSON.parse(json.stdout).hits[0].symbol, 'run_step');
    const none = spawnSync(process.execPath, [BIN, 'find', 'zzqx_nothing', '--root', ctx.root], {
      encoding: 'utf8',
      env,
    });
    assert.equal(none.status, 3, none.stdout + none.stderr);
    const bad = spawnSync(process.execPath, [BIN, 'find', '--limit', '99', 'x'], { encoding: 'utf8', env });
    assert.equal(bad.status, 2);
  } finally {
    ctx.cleanup();
  }
});
