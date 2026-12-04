'use strict';
// The local agent in the editor: settings default on, and setup asks before downloads.
const test = require('node:test'), assert = require('node:assert/strict');
const { readSettings, setup } = require('../src/watcher');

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
    class Watcher { constructor(value) { options = value; } updateSettings() {} stop() {} }
    const posted = [];
    const { api, items } = hostApi({ showActivity, reduceMotion: 'on' });
    const context = { subscriptions: [] };
    const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, graph: {}, store: { dir: '/s' } }) }, stageScreen: { activity: (entry, activity) => posted.push(activity) }, Watcher });
    await host.sync();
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
  assert.equal(built, 1);
  api.workspace.workspaceFolders = [];
  await host.sync();
  assert.equal(stopped, 1);
  for (const item of context.subscriptions) item.dispose?.();
});
