// biome-ignore-all lint/suspicious/noExplicitAny: the untyped stage store.
// `yamori mcp` runs no local agent: the editor and the browser map do (watch/runner.ts), and
// catch up on an agent's changes when they open. Temp folders and a temp Yamori home only.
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

test("yamori mcp takes no local agent lease, however long the agent's session is open", {
  skip,
  timeout: 60_000,
}, async () => {
  const ctx = await mapped();
  closeStageDb(dbPath(ctx.root));
  fs.mkdirSync(ctx.home, { recursive: true });
  try {
    const client = await connect(ctx.root, ctx.home);
    const reply = (await client.callTool({ name: 'list_stages', arguments: {} })) as any;
    assert.equal(JSON.parse(reply.content[0].text).workflow, 'run-agent', 'the tools work');
    // Longer than an older Yamori waited before it started the local agent here.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal(holder(ctx.root), undefined);
    await client.close();
  } finally {
    ctx.cleanup();
  }
});
