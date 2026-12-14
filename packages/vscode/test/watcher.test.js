'use strict';
// The local agent in the editor: settings default on; it comes with Yamori (its first start in
// a real editor sets it up by itself where the model can run), and the setup command asks.
const test = require('node:test'), assert = require('node:assert/strict');
// Yamori's home (~/.yamori/config.json keeps what the first start settled): a temp one here.
process.env.YAMORI_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'yamori-watcher-home-'));
const { readSettings, setup, fitsHere } = require('../src/watcher');

function fakeApi(values = {}, answers = []) {
  const shown = [];
  return {
    shown,
    workspace: { getConfiguration: () => ({ get: key => values[key] }) },
    window: {
      showInformationMessage: async (message, ...items) => { shown.push({ message, items }); return answers.shift(); },
      showWarningMessage: async message => { shown.push({ message, warning: true }); },
      withProgress: async (_options, run) => run({ report() {} }, { onCancellationRequested() {} })
    },
    ProgressLocation: { Notification: 15 }
  };
}
const { MODELS } = require('yamori/internal/watch/models');
const { runtimeArchive } = require('yamori/internal/watch/runtime-install');
const plan = {
  runtime: { kind: 'lite', reason: 'Qwen3.5-4B is not downloaded.' },
  modelDownload: MODELS['qwen3.5-4b'],
  runtimeDownload: runtimeArchive('darwin', 'arm64')
};

test('watcher settings are on by default and read from yamori.watcher.*', () => {
  assert.deepEqual(readSettings(fakeApi()), { enabled: true, showActivity: true, model: 'qwen3.5-4b', endpoint: 'auto', mutationN: 5, mutantCap: 40, maxSteps: 8 });
  assert.equal(readSettings(fakeApi({ model: 'qwen3-4b' })).model, 'qwen3-4b');
  assert.equal(readSettings(fakeApi({ enabled: false, maxSteps: 4 })).enabled, false);
  assert.equal(readSettings(fakeApi({ maxSteps: 4 })).maxSteps, 4);
});

test('setup shows both downloads and starts only after you agree', async () => {
  const installs = [];
  const install = async (value, options) => { installs.push(value); options.onProgress(1, 2); };
  const planSetup = async () => plan;
  const declined = fakeApi({}, ['Not now']);
  await setup(declined, { planSetup, install });
  assert.match(declined.shown[0].message, /llama.cpp runtime \(17 MB\).*Qwen3\.5-4B.*3\.0 GB/);
  assert.deepEqual(declined.shown[0].items, ['Download', 'Not now']);
  assert.deepEqual(installs, []);

  const agreed = fakeApi({}, ['Download']);
  await setup(agreed, { planSetup, install });
  assert.deepEqual(installs, [plan]);

  const running = fakeApi();
  await setup(running, { planSetup: async () => ({ runtime: { kind: 'ollama', model: 'qwen3:4b' } }), install });
  assert.match(running.shown[0].message, /Ollama with qwen3:4b\.$/);
  assert.equal(installs.length, 1);
});

function hostApi(values) {
  const items = [], registered = {};
  const api = fakeApi(values);
  Object.assign(api, {
    commands: { registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; } },
    StatusBarAlignment: { Left: 1 },
    workspace: { ...api.workspace, workspaceFolders: [{ uri: { toString: () => 'file:///p', fsPath: '/p' } }], getConfiguration: section => ({ get: key => section === 'workbench' ? values.reduceMotion : values[key] }), onDidChangeConfiguration: () => ({ dispose() {} }) },
    window: { ...api.window, createStatusBarItem: () => { const item = { shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} }; items.push(item); return item; } }
  });
  return { api, items, registered };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The project's map, as the panels report it (its folder's key).
const MAP = { root: { toString: () => 'file:///p' } };

test('the local agent follows the map panels: it starts when one is on screen and stops after the grace when none is', async () => {
  const { createWatcher } = require('../src/watcher');
  const grace = process.env.YAMORI_VIEW_GRACE_MS;
  process.env.YAMORI_VIEW_GRACE_MS = '60';
  let built = 0, stopped = 0;
  class Watcher { constructor() { built++; } start() {} stop() { stopped++; } updateSettings() {} }
  const { api } = hostApi({});
  const context = { subscriptions: [] };
  try {
    const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, graph: {}, store: { dir: '/s' } }) }, Watcher });
    await host.sync();
    assert.equal(built, 0);
    host.viewing(MAP, 'system', true);
    host.viewing(MAP, 'map', true);
    assert.equal(built, 1, 'one local agent, however many panels');
    host.viewing(MAP, 'system', false);
    await sleep(250);
    assert.equal(stopped, 0, 'another panel is still on screen');
    host.viewing(MAP, 'map', false);
    await sleep(40);
    assert.equal(stopped, 0, 'within the grace it keeps working');
    await sleep(250);
    assert.equal(stopped, 1, 'after the grace it stops');
    host.viewing(MAP, 'system', true);
    assert.equal(built, 2, 'back on screen: it starts again (and catches up)');
  } finally {
    if (grace === undefined) delete process.env.YAMORI_VIEW_GRACE_MS; else process.env.YAMORI_VIEW_GRACE_MS = grace;
    for (const item of context.subscriptions) item.dispose?.();
  }
});

test('W2: with the watcher off there is no watcher, no status and no server', async () => {
  const { createWatcher } = require('../src/watcher');
  let built = 0;
  class Watcher { constructor() { built++; } stop() {} }
  const { api, items } = hostApi({ enabled: false });
  const context = { subscriptions: [] };
  const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, graph: {}, store: { dir: '/s' } }) }, Watcher });
  await host.sync();
  assert.equal(built, 0);
  assert.equal(items.length, 0, 'no status bar item');
  for (const item of context.subscriptions) item.dispose?.();
});

test('W2: with the watcher on, activity shows a status word and reaches the map; showActivity off keeps it quiet', async () => {
  const { createWatcher } = require('../src/watcher');
  for (const showActivity of [true, false]) {
    let options;
    class Watcher { constructor(value) { options = value; } start() {} updateSettings() {} stop() {} }
    const posted = [];
    const { api, items } = hostApi({ showActivity, reduceMotion: 'on' });
    const context = { subscriptions: [] };
    const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, graph: {}, store: { dir: '/s' } }) }, stageScreen: { activity: (entry, activity) => posted.push(activity) }, Watcher });
    await host.sync();
    assert.equal(options, undefined, 'no map on screen: no local agent');
    host.viewing(MAP, 'system', true);
    assert.equal(options.root, '/p'); assert.equal(options.store, '/s');
    options.onActivity({ state: 'working', word: 'Reading', steps: ['Reading a.py L1–5'] });
    if (!showActivity) { assert.equal(items.length, 0); assert.equal(posted.length, 0); continue; }
    assert.equal(items[0].text, '$(yamori-gecko) Reading', 'the gecko and a word'); assert.equal(items[0].shown, true);
    assert.equal(posted[0].reduceMotion, true);
    options.onActivity({ state: 'done', word: 'Drafting', steps: [] });
    await sleep(900);
    assert.equal(items[0].shown, false, 'hidden when quiet');
    for (const item of context.subscriptions) item.dispose?.();
  }
});

test('default startup waits for a trusted mapped workspace', async () => {
  const { createWatcher } = require('../src/watcher');
  let built = 0, stopped = 0;
  class Watcher {
    constructor() { built++; }
    start() {}
    stop() { stopped++; }
    updateSettings() {}
  }
  const { api } = hostApi({});
  api.workspace.isTrusted = false;
  const context = { subscriptions: [] };
  const entry = { root: { fsPath: '/p' }, store: { dir: '/s' } };
  const host = createWatcher(context, api, { stageSupport: { entryFor: async () => entry }, Watcher });
  await host.sync();
  assert.equal(built, 0);
  api.workspace.isTrusted = true;
  await host.sync();
  assert.equal(built, 0);
  entry.graph = {};
  await Promise.all([host.sync(), host.sync()]);
  assert.equal(built, 0, 'mapped, but nobody looks at the map yet');
  host.viewing(MAP, 'system', true);
  assert.equal(built, 1, 'the map on screen starts it');
  api.workspace.workspaceFolders = [];
  await host.sync();
  assert.equal(stopped, 1);
  for (const item of context.subscriptions) item.dispose?.();
});

test('on its own first start: no question where the model can run; Cancel and failures are told apart', async () => {
  const planSetup = async () => plan, fits = () => true;
  const installs = [];
  const done = fakeApi();
  const result = await setup(done, { planSetup, fits, auto: true, install: async (value, options) => { installs.push(value); options.onProgress(1, 2); } });
  assert.equal(result.outcome, 'done');
  assert.deepEqual(installs, [plan], 'downloaded');
  assert.equal(done.shown.filter(item => item.items?.length).length, 0, 'nothing asked');
  assert.match(done.shown.at(-1).message, /^Yamori is ready\./);
  // Where the model could not run: the question, as from the command.
  const small = fakeApi({}, ['Not now']);
  assert.equal((await setup(small, { planSetup, fits: () => false, auto: true, install: async () => assert.fail('no download') })).outcome, 'declined');
  assert.deepEqual(small.shown[0].items, ['Download', 'Not now']);
  // Cancel in the progress notification.
  const cancelled = fakeApi();
  cancelled.window.withProgress = async (_options, run) => run({ report() {} }, { isCancellationRequested: true, onCancellationRequested() { return { dispose() {} }; } });
  const stopped = await setup(cancelled, { planSetup, fits, auto: true, install: async (_value, options) => { options.signal.throwIfAborted(); } });
  assert.equal(stopped.outcome, 'cancelled');
  assert.equal(cancelled.shown.length, 0, 'no warning for your own Cancel');
  // A failed download: said, and tried again on the next start.
  const offline = fakeApi();
  const failed = await setup(offline, { planSetup, fits, auto: true, install: async () => { throw new Error('getaddrinfo ENOTFOUND huggingface.co'); } });
  assert.equal(failed.outcome, 'failed');
  assert.match(offline.shown.at(-1).message, /ENOTFOUND huggingface\.co Yamori tries again the next time it starts\.$/);
});

test('the model can run here: memory for it twice over and room for the downloads', () => {
  const GB = 1e9, bytes = plan.modelDownload.bytes + plan.runtimeDownload.bytes;
  assert.equal(fitsHere(plan, { totalMemory: 16 * GB, freeDisk: 100 * GB }), true);
  assert.equal(fitsHere(plan, { totalMemory: 8 * GB, freeDisk: 100 * GB }), false, '8 GB: it would rarely have 5 GB free');
  assert.equal(fitsHere(plan, { totalMemory: 16 * GB, freeDisk: bytes }), false, 'no room to spare');
  assert.equal(fitsHere(plan, { totalMemory: 16 * GB, freeDisk: undefined }), true, 'disk unknown: memory decides');
});

test('a real editor sets the local agent up when Yamori starts, once per model; a test host and a watcher turned off never do', async () => {
  const { createWatcher } = require('../src/watcher');
  class Watcher { start() {} stop() {} updateSettings() {} }
  const MODE = { Production: 1, Development: 2, Test: 3 };
  const state = new Map();
  const start = async ({ mode, values = {}, install }) => {
    const { api } = hostApi(values);
    api.ExtensionMode = MODE;
    const context = { subscriptions: [], extensionMode: mode, globalState: { get: key => state.get(key), update: async (key, value) => state.set(key, value) } };
    const host = createWatcher(context, api, { stageSupport: { entryFor: async () => undefined }, Watcher, setupOptions: { planSetup: async () => plan, fits: () => true, install } });
    await sleep(20);
    for (const item of context.subscriptions) item.dispose?.();
    return { api, host };
  };
  const installs = [];
  const install = async value => { installs.push(value); };
  await start({ mode: MODE.Test, install });
  await start({ mode: undefined, install });
  await start({ mode: MODE.Production, values: { enabled: false }, install });
  assert.deepEqual(installs, [], 'tests and a watcher turned off: nothing downloaded');
  // A failed download is tried again on the next start.
  await start({ mode: MODE.Production, install: async () => { throw new Error('offline'); } });
  assert.equal(state.get('localAgentSetup:qwen3.5-4b'), undefined);
  const { api } = await start({ mode: MODE.Production, install });
  assert.deepEqual(installs, [plan], 'downloaded at start');
  assert.deepEqual(api.shown.filter(item => item.items?.length), [], 'nothing asked');
  assert.match(api.shown.at(-1).message, /^Yamori is ready\./);
  assert.equal(state.get('localAgentSetup:qwen3.5-4b'), 'done');
  await start({ mode: MODE.Development, install });
  assert.equal(installs.length, 1, 'once per model');
  // Shared with the CLI through ~/.yamori/config.json: settled here, settled there; settled by
  // `yamori mcp install` or `yamori serve`, this editor does not ask or download again.
  const { setupSettled, settleSetup } = require('yamori/internal/watch/setup');
  assert.equal(setupSettled('qwen3.5-4b'), 'done');
  state.clear();
  settleSetup('qwen3.5-4b', 'cancelled');
  await start({ mode: MODE.Production, install });
  assert.equal(installs.length, 1, 'cancelled at the terminal: nothing downloaded here');
});
