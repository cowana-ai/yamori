'use strict';
// The local agent in the editor (docs/specs/local-agent): settings default off, and the
// setup command downloads only after the button that names the size.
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
const lite = async () => ({ kind: 'lite', reason: 'Qwen3-4B Instruct (Q4_K_M) is not downloaded.' });

test('watcher settings are off by default and read from yamori.watcher.*', () => {
  assert.deepEqual(readSettings(fakeApi()), { enabled: false, showActivity: true, model: 'qwen3-4b', endpoint: 'auto', mutationN: 5, mutantCap: 40, maxSteps: 8 });
  assert.equal(readSettings(fakeApi({ enabled: true, maxSteps: 4 })).maxSteps, 4);
});

test('setup offers the model with its size and downloads only when you agree', async () => {
  const downloads = [];
  const download = async (name, options) => { downloads.push({ name, consent: options.consent }); options.onProgress(1, 2); };
  const declined = fakeApi({}, ['Not now']);
  await setup(declined, { detect: lite, download, installed: () => undefined });
  assert.match(declined.shown[0].message, /2\.5 GB from huggingface\.co, checked against its sha256/);
  assert.deepEqual(declined.shown[0].items, ['Download 2.5 GB', 'Not now']);
  assert.deepEqual(downloads, [], 'no OK, no download');

  const agreed = fakeApi({}, ['Download 2.5 GB']);
  await setup(agreed, { detect: lite, download, installed: () => undefined });
  assert.deepEqual(downloads, [{ name: 'qwen3-4b', consent: true }]);

  const running = fakeApi({ enabled: true });
  await setup(running, { detect: async () => ({ kind: 'ollama', model: 'qwen3:4b' }), download });
  assert.match(running.shown[0].message, /Ollama with qwen3:4b\. Code stays on this machine\.$/);
  assert.equal(downloads.length, 1);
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
  const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, store: { dir: '/s' } }) }, Watcher });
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
    const { api, items } = hostApi({ enabled: true, showActivity, reduceMotion: 'on' });
    const context = { subscriptions: [] };
    const host = createWatcher(context, api, { stageSupport: { entryFor: async () => ({ root: { fsPath: '/p' }, store: { dir: '/s' } }) }, stageScreen: { activity: (entry, activity) => posted.push(activity) }, Watcher });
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
