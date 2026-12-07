// The VS Code adapters core runs on: user-scope settings only, choices mirrored to
// ~/.yamori/config.json, and the editor UI the stage map asks for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const storageHome = require('./helpers/storage-home');
const { createSettings, editorPath, mirrorChoices, mirrorLocalAgent, userValue } = require('../src/adapters/settings');
const { createUi } = require('../src/adapters/ui');
const { createVscodeHost } = require('../src/adapters/host');
const { configuredPath } = require('yamori/internal/provider/locate');
const { readGlobalConfig } = require('yamori/internal/config/global-config');

// inspect() as VS Code returns it: user (global) and workspace values kept apart.
function fakeApi(scopes) {
  const listeners = [];
  return {
    listeners,
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({
        get: (key, fallback) => scopes[key]?.workspaceValue ?? scopes[key]?.globalValue ?? fallback,
        inspect: (key) => scopes[key] || {},
      }),
      onDidChangeConfiguration: (fn) => {
        listeners.push(fn);
        return { dispose() {} };
      },
    },
  };
}

test('program paths and the notes vault come from user settings only, never a workspace value', () => {
  const api = fakeApi({
    claudePath: { globalValue: '/Users/me/bin/claude', workspaceValue: '/repo/evil-claude' },
    codexPath: { workspaceValue: '/repo/evil-codex' },
    'obsidian.vaultPath': { workspaceValue: '/repo/evil-vault' },
  });
  const settings = createSettings(api);
  assert.deepEqual(settings.get('providerPaths'), { claude: '/Users/me/bin/claude' });
  assert.equal(settings.get('obsidianVault'), undefined);
  assert.equal(userValue(api, 'obsidian.vaultPath'), undefined);
  assert.equal(editorPath(api, 'codex'), '');
  assert.deepEqual(
    configuredPath('codex', {
      env: {},
      configFile: '/nonexistent/config.json',
      editorPath: (id) => editorPath(api, id),
    }),
    {},
    'a workspace-only codex path leaves the engine to search PATH and known folders',
  );
  assert.equal(settings.get('provider'), undefined, "the extension's provider lives in its own state");
});

test("the user's provider, model, effort and program paths are written through to ~/.yamori/config.json", async () => {
  const home = storageHome(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-adapter-')));
  try {
    const scopes = { claudePath: { globalValue: '/Users/me/bin/claude' } };
    const api = fakeApi(scopes),
      state = new Map(),
      context = {
        subscriptions: [],
        globalState: {
          get: (k, f) => state.get(k) ?? f,
          update: async (k, v) => {
            state.set(k, v);
          },
        },
      };
    mirrorChoices(api, context);
    assert.deepEqual(readGlobalConfig(), {}, 'nothing is written until the user chooses');
    await context.globalState.update('provider', 'claude');
    await context.globalState.update('claudeModel', { id: 'opus', effort: 'medium' });
    await context.globalState.update('effortChoices', { 'claude:opus': 'high' });
    await context.globalState.update('unrelated', 1);
    assert.deepEqual(readGlobalConfig(), { provider: 'claude', model: 'opus', effort: 'high' });
    assert.equal(state.get('unrelated'), 1, 'the editor state still updates');
    for (const fn of api.listeners) fn({ affectsConfiguration: (key) => key === 'yamori.claudePath' });
    assert.deepEqual(readGlobalConfig().providerPaths, { claude: '/Users/me/bin/claude' });
    delete scopes.claudePath;
    for (const fn of api.listeners) fn({ affectsConfiguration: (key) => key === 'yamori.claudePath' });
    assert.equal(readGlobalConfig().providerPaths, undefined, 'clearing the setting clears the mirror');
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the local agent's user settings reach ~/.yamori/config.json, where the browser map and agents' sessions read them", () => {
  const home = storageHome(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-adapter-')));
  try {
    const scopes = { enabled: { globalValue: false }, model: { workspaceValue: 'qwen3-8b' } };
    const api = fakeApi(scopes);
    const { settleSetup } = require('yamori/internal/watch/setup');
    settleSetup('qwen3.5-4b', 'done');
    mirrorLocalAgent(api, true);
    assert.deepEqual(
      readGlobalConfig().localAgent,
      { setup: { 'qwen3.5-4b': 'done' }, enabled: false },
      "off in VS Code's user settings: off for them too; a workspace's model stays its own",
    );
    delete scopes.enabled;
    mirrorLocalAgent(api, true);
    assert.equal(readGlobalConfig().localAgent.enabled, false, 'at start a value is only added');
    mirrorLocalAgent(api);
    assert.deepEqual(
      readGlobalConfig().localAgent,
      { setup: { 'qwen3.5-4b': 'done' } },
      'reset to the default: taken out, so it is on again',
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('the editor UI makes the same VS Code calls the stage map made itself', async () => {
  const calls = [];
  const api = {
    Uri: { file: (p) => ({ file: p }), parse: (v) => ({ url: v }) },
    ViewColumn: { Beside: -2 },
    window: {
      showInputBox: async (o) => {
        calls.push(['input', o]);
        return 'name';
      },
      showQuickPick: async (items, o) => {
        calls.push(['pick', o]);
        return items[0];
      },
      showInformationMessage: async (m, o, a) => {
        calls.push(['info', m, o, a]);
        return a;
      },
      showTextDocument: async (d, o) => {
        calls.push(['show', d, o]);
      },
    },
    workspace: { openTextDocument: async (uri) => ({ doc: uri }) },
    env: {
      openExternal: async (uri) => {
        calls.push(['external', uri]);
        return true;
      },
    },
    commands: {
      executeCommand: async (...args) => {
        calls.push(['command', ...args]);
      },
    },
  };
  const ui = createUi(api);
  assert.equal(await ui.input({ title: 'Rename this step', value: 'a' }), 'name');
  assert.equal((await ui.pick([{ label: 'x' }], { title: 't' })).label, 'x');
  assert.equal(await ui.confirm('Map it?', 'Map it'), 'Map it');
  await ui.openFile('/notes/a.md', { preview: true });
  assert.equal(await ui.openExternal('obsidian://open?path=x'), true);
  await ui.revealInOS('/notes');
  await ui.openSettings('yamori.obsidian');
  assert.deepEqual(calls, [
    ['input', { title: 'Rename this step', value: 'a' }],
    ['pick', { title: 't' }],
    ['info', 'Map it?', { modal: true }, 'Map it'],
    ['show', { doc: { file: '/notes/a.md' } }, { preview: true, viewColumn: -2 }],
    ['external', { url: 'obsidian://open?path=x' }],
    ['command', 'revealFileInOS', { file: '/notes' }],
    ['command', 'workbench.action.openSettings', 'yamori.obsidian'],
  ]);
  assert.equal(await createUi({ ...api, env: undefined }).openExternal('obsidian://x'), false);
  const host = createVscodeHost({ ...api, workspace: { ...api.workspace, isTrusted: false } }, { secrets: {} });
  assert.equal(host.trust.isTrusted(), false);
});
