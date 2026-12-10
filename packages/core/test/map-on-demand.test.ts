// biome-ignore-all lint/suspicious/noExplicitAny: tool results are parsed JSON.
// The map on demand: an agent's Yamori session keeps the project's map available in the
// browser (mcp/map-host.ts, the browser map in its lazy mode), list_stages gives its
// address, and Yamori's local agent works there only while a page looks at it, plus a grace
// after the last one leaves (watch/viewers.ts; a short grace here). Temp folders and a temp
// Yamori home only; no model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
const { recordedHost } = await import('../src/host/single.ts');
const { Viewers } = await import('../src/watch/viewers.ts');
const { mapHostScript } = await import('../src/paths.ts');

const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = (!available() && 'node:sqlite is not available in this runtime') || (!mapHostScript() && 'no checkout');

function holder(root: string) {
  const sqlite = sqliteDriver();
  if (!sqlite) return undefined;
  const db = new sqlite.DatabaseSync(dbPath(root), { readOnly: true });
  try {
    return leaseHolder(db as never);
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}
const until = async (check: () => unknown, what: string, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(await check(), what);
};
const get = (url: string) =>
  new Promise<string>((resolve, reject) =>
    http
      .get(url, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(body));
      })
      .on('error', reject),
  );

test('viewers: looked at while a page is open and for the grace after the last one leaves', () => {
  let woke = 0;
  const viewers = new Viewers({ grace: 1000, onViewed: () => woke++ });
  assert.equal(viewers.viewed(), false);
  viewers.add('tab');
  viewers.add('panel');
  assert.equal(woke, 1, 'woken once, by the first');
  viewers.remove('tab');
  assert.equal(viewers.viewed(), true);
  viewers.remove('panel');
  assert.equal(viewers.viewed(), true, 'within the grace');
  assert.equal(viewers.viewed(Date.now() + 1500), false, 'after it');
  viewers.touch();
  assert.equal(viewers.viewed(), true, 'a command counts as a look');
});

test("an agent's session serves the map on demand; the local agent works only while it is looked at", {
  skip,
  timeout: 90_000,
}, async () => {
  const ctx = await mapped();
  closeStageDb(dbPath(ctx.root));
  fs.mkdirSync(ctx.home, { recursive: true });
  const env = {
    ...process.env,
    YAMORI_HOME: ctx.home,
    HOME: ctx.home,
    USERPROFILE: ctx.home,
    APPDATA: ctx.home,
    PATH: path.join(ctx.home, 'no-bin'),
    YAMORI_VIEW_GRACE_MS: '1500',
  } as Record<string, string>;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--root', ctx.root],
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  let events: http.ClientRequest | undefined;
  try {
    await client.connect(transport);
    // The host takes the address soon after the agent connects; it reads nothing yet.
    const home = { home: ctx.home };
    await until(() => recordedHost(ctx.root, home), 'the session started a map host');
    const record = recordedHost(ctx.root, home);
    assert.ok(record);
    assert.deepEqual(JSON.parse(await get(new URL('whoami', record.url).href)), { root: ctx.root, pid: record.pid });
    const listed = JSON.parse(((await client.callTool({ name: 'list_stages', arguments: {} })) as any).content[0].text);
    assert.equal(listed.map, record.url, "list_stages gives the person's address");
    assert.equal(holder(ctx.root), undefined, 'nobody looks: no local agent');

    // A visit starts the map; its live connection is a viewer.
    const page = await get(record.url);
    const token = /const __t = "([^"]+)"/.exec(page)?.[1];
    assert.ok(token, 'the page carries its token');
    events = http.get(new URL(`events?t=${token}`, record.url).href);
    await until(() => holder(ctx.root) === 'serve', 'someone looks: the local agent works there');
    // The page closes: after the grace, the agent stops.
    events.destroy();
    events = undefined;
    await until(() => holder(ctx.root) === undefined, 'nobody looks after the grace: it stops', 20_000);

    // The session ends: so does its map host.
    await client.close();
    await until(() => {
      try {
        process.kill(record.pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'the map host ended with the session');
  } finally {
    events?.destroy();
    await client.close().catch(() => {});
    ctx.cleanup();
  }
});
