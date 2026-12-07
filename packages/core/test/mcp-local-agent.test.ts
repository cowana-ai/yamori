// biome-ignore-all lint/suspicious/noExplicitAny: the untyped stage store.
// `yamori mcp` runs Yamori's local agent for its project, as the editor does (watch/runner.ts):
// it takes the project's lease once the client is ready, gives it back when the client
// closes, and leaves it alone when ~/.yamori/config.json turns the local agent off.
// Temp folders and a temp Yamori home only; no model (lite).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const { available, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { sqliteDriver } = await import('../src/stages/sqlite.ts');
const { leaseHolder } = await import('../src/watch/lease.ts');

const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

// Who holds the project's lease, read as another process would.
function holder(root: string) {
  const sqlite = sqliteDriver()!;
  const db = new sqlite.DatabaseSync(dbPath(root), { readOnly: true });
  try {
    return leaseHolder(db as never);
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}
const until = async (check: () => boolean, what: string, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(check(), what);
};
async function connect(root: string, home: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--root', root],
    env: { ...process.env, YAMORI_HOME: home, PATH: path.join(home, 'no-bin'), HOME: home } as Record<string, string>,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

test("yamori mcp runs the project's local agent once the agent is connected, and gives it back when it closes", {
  skip,
  timeout: 60_000,
}, async () => {
  const ctx = await mapped();
  closeStageDb(dbPath(ctx.root));
  fs.mkdirSync(ctx.home, { recursive: true });
  try {
    const client = await connect(ctx.root, ctx.home);
    await until(() => holder(ctx.root) === 'mcp', "the MCP server holds the project's local agent");
    await client.close();
    await until(() => holder(ctx.root) === undefined, 'closing the agent gives the project back');
  } finally {
    ctx.cleanup();
  }
});

test('yamori mcp leaves the local agent off when ~/.yamori/config.json turns it off', {
  skip,
  timeout: 60_000,
}, async () => {
  const ctx = await mapped();
  closeStageDb(dbPath(ctx.root));
  fs.mkdirSync(ctx.home, { recursive: true });
  fs.writeFileSync(path.join(ctx.home, 'config.json'), JSON.stringify({ localAgent: { enabled: false } }));
  try {
    const client = await connect(ctx.root, ctx.home);
    // Longer than the server waits before it starts the agent.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal(holder(ctx.root), undefined);
    await client.close();
  } finally {
    ctx.cleanup();
  }
});
