// @ts-check

// Core's Settings for VS Code: user scope only (core spec §3.2). Program paths and
// the notes vault come from inspect(key).globalValue, never a workspace or folder
// value, so a project cannot name a program to run or a folder to write to.
// Provider, model and effort are the extension's own choices (globalState); they are
// written through to ~/.yamori/config.json so the CLI and MCP server see the same.
const { readGlobalConfig, writeGlobalConfig } = require('yamori/internal/config/global-config');

const PATH_SETTINGS = { claude: 'claudePath', codex: 'codexPath', cursor: 'cursorPath' };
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

// The local agent's user settings (yamori.watcher.enabled, .model) go to ~/.yamori/config.json
// too, where the browser map and agents' Yamori sessions read them: turned off in VS Code, it
// is off there. Only user-level values (a workspace's are its own); a value reset to the
// default is taken out (atStart: a value is only ever added).
function mirrorLocalAgent(/** @type {any} */ api, atStart = false) {
  const config = api.workspace.getConfiguration('yamori.watcher');
  if (!config?.inspect) return;
  const old = readGlobalConfig().localAgent || {};
  const next = /** @type {any} */ ({ ...old });
  for (const key of ['enabled', 'model']) {
    const value = config.inspect(key)?.globalValue;
    if (value !== undefined) next[key] = value;
    else if (!atStart) delete next[key];
  }
  if (JSON.stringify(next) === JSON.stringify(old)) return;
  try {
    writeGlobalConfig({ localAgent: next });
  } catch {
    /* Best effort. */
  }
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
  mirrorLocalAgent(api, true);
  if (api.workspace.onDidChangeConfiguration) {
    context.subscriptions.push(
      api.workspace.onDidChangeConfiguration((/** @type {any} */ event) => {
        if (event.affectsConfiguration?.('yamori.watcher')) mirrorLocalAgent(api);
        if (Object.values(PATH_SETTINGS).some((key) => event.affectsConfiguration?.('yamori.' + key))) {
          const paths = providerPaths(api);
          write({ providerPaths: Object.keys(paths).length ? paths : undefined });
        }
      }),
    );
  }
}

module.exports = { createSettings, editorPath, userValue, choices, mirrorChoices, mirrorLocalAgent, PATH_SETTINGS };
