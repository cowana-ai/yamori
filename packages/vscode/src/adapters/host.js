// @ts-check

// Core's Host for VS Code (core spec §3.2): user-scope settings, the extension's
// secret storage, workspace trust, file watching, a "Yamori" log channel (created
// only when something is logged) and the editor UI.
const { fsWatcher } = require('yamori/internal/host/watcher');
const { createSettings } = require('./settings');
const { createUi } = require('./ui');

/** @param {any} api @param {any} context */
function createVscodeHost(api, context) {
  /** @type {any} */
  let channel;
  const out = () => (channel ||= api.window.createOutputChannel('Yamori', { log: true }));
  /** @param {'debug' | 'info' | 'warn' | 'error'} level */
  const log = (level) => (/** @type {string} */ msg, /** @type {unknown} */ data) => {
    try {
      out()[level === 'debug' ? 'debug' : level](data === undefined ? msg : msg + ' ' + JSON.stringify(data));
    } catch {
      /* Logging never breaks the caller. */
    }
  };
  return {
    settings: createSettings(api),
    secrets: {
      get: (/** @type {string} */ key) => context.secrets.get(key),
      set: (/** @type {string} */ key, /** @type {string} */ value) => context.secrets.store(key, value),
      delete: (/** @type {string} */ key) => context.secrets.delete(key),
    },
    trust: {
      isTrusted: () => api.workspace?.isTrusted !== false,
      onDidChange: (/** @type {(trusted: boolean) => void} */ listener) =>
        api.workspace?.onDidGrantWorkspaceTrust
          ? api.workspace.onDidGrantWorkspaceTrust(() => listener(true))
          : { dispose() {} },
    },
    // node:fs.watch, as the stage map used in 0.28: the notes vault often sits outside
    // the workspace, where VS Code's own watcher behaves differently.
    watcher: fsWatcher,
    logger: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
    ui: createUi(api),
  };
}

module.exports = { createVscodeHost };
