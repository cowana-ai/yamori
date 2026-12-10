// biome-ignore-all lint/suspicious/noExplicitAny: the untyped stage store.
// One local agent per project (watch/lease.ts, watch/runner.ts): the editor, the browser map
// and agents' MCP servers can all run Yamori for one folder; only the lease's holder works.
// The editor goes first, then the browser map, then an MCP server; a host that stops hands
// the project to the next one that looks. Temp folders and a temp Yamori home only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimLease, LEASE_MS, leaseHolder, newLease, releaseLease } from '../src/watch/lease.ts';
import { LocalAgentRunner } from '../src/watch/runner.ts';
import { watchSettings } from '../src/watch/service.ts';
import { WatchStore } from '../src/watch/store.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
process.env.YAMORI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-home-'));
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
const until = async (check: () => boolean, what: string, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), what);
};

test('the lease: the editor goes first, equals keep it, a stale or dead holder loses it, and only the holder gives it back', {
  skip,
}, async () => {
  const ctx = await mapped({ map: false });
  const store = new WatchStore(ctx.root);
  try {
    const db = store.db;
    const editor = newLease('editor'),
      serve = newLease('serve'),
      otherServe = newLease('serve');
    assert.equal(claimLease(db, serve), 'held', 'nobody holds it: the browser map takes it');
    assert.equal(claimLease(db, otherServe), 'taken', 'a second browser map waits');
    assert.equal(claimLease(db, serve), 'held', 'the holder renews it');
    assert.equal(claimLease(db, editor), 'held', 'the editor goes first');
    assert.equal(claimLease(db, serve), 'taken');
    assert.equal(leaseHolder(db), 'editor');
    // An editor that went away without stopping loses it after LEASE_MS.
    assert.equal(claimLease(db, serve, Date.now() + LEASE_MS + 1000), 'held');
    // A holder whose process is gone loses it at once.
    db.prepare("UPDATE watch_state SET value = ? WHERE key = 'watcher'").run(
      JSON.stringify({ on: true, at: Date.now(), id: 'gone', holder: 'editor', pid: 2_147_483_646 }),
    );
    assert.equal(claimLease(db, otherServe), 'held');
    // A Yamori from before leases (no id) counts as an editor.
    db.prepare("UPDATE watch_state SET value = ? WHERE key = 'watcher'").run(
      JSON.stringify({ on: true, at: Date.now() }),
    );
    assert.equal(claimLease(db, serve), 'taken');
    assert.equal(claimLease(db, newLease('editor')), 'taken', 'equals: the one at work keeps it');
    // An agent's MCP server that still runs a local agent (an older Yamori) counts for nothing.
    db.prepare("UPDATE watch_state SET value = ? WHERE key = 'watcher'").run(
      JSON.stringify({ on: true, at: Date.now(), id: 'older', holder: 'mcp', pid: process.pid }),
    );
    assert.equal(claimLease(db, serve), 'held', "the browser map takes it from an agent's session");
    // Giving it back: only the holder's own.
    assert.equal(claimLease(db, editor, Date.now() + LEASE_MS + 1000), 'held');
    releaseLease(db, serve);
    assert.equal(leaseHolder(db), 'editor', "another host's stop leaves the lease alone");
    releaseLease(db, editor);
    assert.equal(leaseHolder(db), undefined);
  } finally {
    store.db.close();
    ctx.cleanup();
  }
});

test('two hosts on one project: one watcher works; a higher one takes over and the other stops', { skip }, async () => {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const lost: string[] = [];
  const make = (holder: 'editor' | 'serve') =>
    new Watcher({
      root: ctx.root,
      store,
      settings: watchSettings({ enabled: true }),
      runtime: lite,
      lease: newLease(holder),
      heartbeatMs: 30,
      onLeaseLost: () => lost.push(holder),
    });
  const serve = make('serve'),
    secondServe = make('serve'),
    editor = make('editor');
  try {
    await serve.start({ watch: false });
    assert.equal(serve.holdsLease, true);
    await secondServe.start({ watch: false });
    assert.equal(secondServe.holdsLease, false, 'a second browser map does not start');
    await editor.start({ watch: false });
    assert.equal(editor.holdsLease, true, 'the editor takes the project');
    await until(() => lost.includes('serve'), 'the browser map notices on its next heartbeat and stops');
    assert.equal(serve.holdsLease, false);
    assert.equal(leaseHolder(editor.db.db), 'editor', "the stopped map leaves the editor's lease alone");
  } finally {
    for (const watcher of [serve, secondServe, editor]) watcher.stop();
    ctx.cleanup();
  }
});

test('the runner: works while enabled and mapped, waits while another host works, and takes over when it stops', {
  skip,
}, async () => {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  let enabled = true;
  const runner = (holder: 'editor' | 'serve') =>
    new LocalAgentRunner({
      root: ctx.root,
      store,
      holder,
      settings: () => watchSettings({ enabled }),
      runtime: lite,
      watch: false,
      lookMs: 20,
      heartbeatMs: 30,
    } as any);
  const editor = runner('editor'),
    serve = runner('serve');
  try {
    serve.start();
    assert.ok(serve.current(), 'the browser map works on a mapped project');
    editor.start();
    assert.ok(editor.current(), 'the editor takes over');
    await until(() => !serve.current(), 'the browser map waits');
    editor.stop();
    await until(() => !!serve.current(), 'and takes the project back when the editor stops');
    enabled = false;
    await until(() => !serve.current(), 'turned off: it stops');
    enabled = true;
    await until(() => !!serve.current(), 'turned on again: it starts');
  } finally {
    editor.stop();
    serve.stop();
    ctx.cleanup();
  }
});

test('the runner does nothing in a folder with no map, or one it may not trust', { skip }, async () => {
  const ctx = await mapped({ map: false });
  try {
    const unmapped = new LocalAgentRunner({
      root: ctx.root,
      store: path.join(ctx.home, 'cache'),
      holder: 'serve',
      settings: () => watchSettings({ enabled: true }),
      runtime: lite,
    }).start();
    assert.equal(unmapped.current(), undefined);
    unmapped.stop();
    const untrusted = new LocalAgentRunner({
      root: ctx.root,
      store: path.join(ctx.home, 'cache'),
      holder: 'editor',
      settings: () => watchSettings({ enabled: true }),
      trusted: () => false,
      mapped: () => true,
      runtime: lite,
    }).start();
    assert.equal(untrusted.current(), undefined);
    untrusted.stop();
  } finally {
    ctx.cleanup();
  }
});

test("the map says where the project's local agent runs: this host's own, or the browser map", {
  skip,
}, async () => {
  const { createStages } = await import('../src/stages/controller.ts');
  const ctx = await mapped();
  const store = new WatchStore(ctx.root);
  const lease = newLease('serve');
  assert.equal(claimLease(store.db, lease), 'held');
  let mine: string | undefined;
  const map = {
    localAgentLease: () => mine,
    localAgentHome: path.join(ctx.home, '.yamori'),
    localAgentConfigFile: path.join(ctx.home, 'config.json'),
  };
  const entry = {
    root: { fsPath: ctx.root, toString: () => `file://${ctx.root}` },
    graph: ctx.graph,
    notes: { files: {} },
    explanations: {},
  };
  const posted: any[] = [];
  const screen = createStages({
    ui: {},
    trust: { isTrusted: () => true },
    map,
    setting: (_name: string, fallback: unknown) => fallback,
    gitOperationInProgress: async () => false,
  });
  const ask = async (req: number) => {
    await screen.message(entry, { type: 'map/agents', req });
    return posted.find((message) => message.type === 'map/agents' && message.req === req);
  };
  try {
    screen.attach(entry, {
      postMessage: (message: any) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    });
    const elsewhere = await ask(1);
    assert.equal(elsewhere.local.mode, 'on');
    assert.equal(elsewhere.local.where, 'serve', 'the browser map runs it');
    assert.equal(elsewhere.connections?.where, 'serve');
    mine = lease.id;
    assert.equal((await ask(2)).local.where, 'here', "this host's own");
    // Turned off here while the browser map still runs it: the map says it runs, and where.
    fs.mkdirSync(ctx.home, { recursive: true });
    fs.writeFileSync(map.localAgentConfigFile, JSON.stringify({ localAgent: { enabled: false } }));
    mine = undefined;
    const off = await ask(3);
    assert.deepEqual([off.local.mode, off.local.where], ['on', 'serve']);
  } finally {
    screen.dispose();
    releaseLease(store.db, lease);
    store.db.close();
    ctx.cleanup();
  }
});
