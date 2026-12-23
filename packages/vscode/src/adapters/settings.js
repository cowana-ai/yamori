// @ts-check

// Core's Settings for VS Code: user scope only (core spec §3.2). Program paths and
// the notes vault come from inspect(key).globalValue, never a workspace or folder
// value, so a project cannot name a program to run or a folder to write to.
// Provider, model and effort are the extension's own choices (globalState); they are
// written through to ~/.yamori/config.json so the CLI and MCP server see the same, as
// are the program paths and the notes vault.
const path = require('node:path');
const { readGlobalConfig, writeGlobalConfig } = require('yamori/internal/config/global-config');

const PATH_SETTINGS = {
  claude: 'claudePath',
  codex: 'codexPath',
  cursor: 'cursorPath',
  grok: 'grokPath',
  antigravity: 'antigravityPath',
};
const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/** @param {any} api @param {string} key */
function userValue(api, key) {
  const value = api.workspace.getConfiguration('yamori').inspect?.(key)?.globalValue;
  return typeof value === 'string' ? value.trim() : value;
}

/** @param {any} api */
function providerPaths(api) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [id, key] of Object.entries(PATH_SETTINGS)) {
    const value = userValue(api, key);
    if (typeof value === 'string' && value) out[id] = value;
  }
  return out;
}

/** @param {any} api */
function createSettings(api) {
  return {
    /** @param {string} key */
    get(key) {
      if (key === 'providerPaths') {
        const paths = providerPaths(api);
        return Object.keys(paths).length ? paths : undefined;
      }
      if (key === 'obsidianVault') return userValue(api, 'obsidian.vaultPath') || undefined;
      return undefined;
    },
  };
}

// The program path for one provider from the user's VS Code settings, or ''.
/** @param {any} api @param {string} provider */
const editorPath = (api, provider) => {
  const key = PATH_SETTINGS[/** @type {keyof typeof PATH_SETTINGS} */ (provider)];
  const value = key ? userValue(api, key) : '';
  return typeof value === 'string' ? value : '';
};

// The extension's provider, model and effort, as stored in globalState.
/** @param {any} globalState */
function choices(globalState) {
  const provider = globalState.get('provider');
  if (!PATH_SETTINGS[/** @type {keyof typeof PATH_SETTINGS} */ (provider)]) return {};
  const model = globalState.get(provider + 'Model')?.id;
  const chosen = globalState.get('effortChoices', {})?.[provider + ':' + (model || '')];
  const effort = typeof chosen === 'string' ? chosen : globalState.get(provider + 'Model')?.effort;
  return {
    provider,
    model: typeof model === 'string' && model ? model : undefined,
    effort: EFFORTS.has(effort) ? effort : undefined,
  };
}

// Writes the user's choices through to ~/.yamori/config.json whenever they change
// in VS Code. Never throws: the editor works the same if the file can't be written.
/** @param {any} api @param {any} context */
function mirrorChoices(api, context) {
  const write = (/** @type {any} */ patch) => {
    try {
      writeGlobalConfig(patch);
    } catch {
      /* Best effort. */
    }
  };
  const state = context.globalState;
  const update = state.update.bind(state);
  state.update = async (/** @type {string} */ key, /** @type {any} */ value) => {
    const result = await update(key, value);
    if (key === 'provider' || key === 'effortChoices' || /Model$/.test(key)) write(choices(state));
    return result;
  };
  // The Obsidian vault the notes go to, so the browser map (yamori open/serve) and agents'
  // MCP write the same notes folder as VS Code. Only the user's own (global) value, and
  // only an absolute path, as ~/.yamori/config.json keeps. Shared at start when set, and
  // on every change, clearing included; one set with `yamori config set` stays otherwise.
  const vault = () => {
    const value = userValue(api, 'obsidian.vaultPath');
    return typeof value === 'string' && path.isAbsolute(value) ? value : undefined;
  };
  const shareVault = () => {
    const value = vault();
    let current;
    try {
      current = readGlobalConfig().obsidianVault;
    } catch {
      /* Written below. */
    }
    if (current !== value) write({ obsidianVault: value });
  };
  if (vault()) shareVault();
  if (api.workspace.onDidChangeConfiguration) {
    context.subscriptions.push(
      api.workspace.onDidChangeConfiguration((/** @type {any} */ event) => {
        if (Object.values(PATH_SETTINGS).some((key) => event.affectsConfiguration?.('yamori.' + key))) {
          const paths = providerPaths(api);
          write({ providerPaths: Object.keys(paths).length ? paths : undefined });
        }
        if (event.affectsConfiguration?.('yamori.obsidian.vaultPath')) shareVault();
      }),
    );
  }
}

module.exports = { createSettings, editorPath, userValue, choices, mirrorChoices, PATH_SETTINGS };
