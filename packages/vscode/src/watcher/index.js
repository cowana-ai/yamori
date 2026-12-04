'use strict';
// The local agent in the editor (docs/specs/local-agent): its settings, and the setup
// command that shows which downloads are needed and their size.
const { watchSettings } = require('yamori/internal/watch/service');
const { formatBytes } = require('yamori/internal/watch/models');
const { installLocalSetup, localDownloads, planLocalSetup } = require('yamori/internal/watch/setup');
const { existsSync, watchFile, unwatchFile } = require('node:fs');
const { readGlobalConfig } = require('yamori/internal/config/global-config');
const { configFile } = require('yamori/internal/paths');
const { available, dbPath } = require('yamori/internal/stages/db');
const { userValue } = require('../adapters/settings');
const { definitionsOf, startOf, endOf } = require('yamori/internal/watch/prefill');

// How long a finished item stays in view before the activity goes quiet (spec §6).
const HOLD = { done: 800, skipped: 1500 };

const KEYS = ['enabled', 'showActivity', 'model', 'endpoint', 'mutationN', 'mutantCap', 'maxSteps'];

function readSettings(api) {
  const config = api.workspace.getConfiguration('yamori.watcher');
  const values = Object.fromEntries(KEYS.map(key => [key, config.get(key)]));
  const defaults = readGlobalConfig().localAgent;
  for (const key of ['enabled', 'model']) {
    if (defaults?.[key] === undefined || !config.inspect) continue;
    const inspected = config.inspect(key);
    values[key] = inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue ?? defaults[key];
  }
  return watchSettings(values);
}

const RUNTIME_WORDS = { ollama: 'Ollama', 'llama-server': 'the llama-server already running', bundled: 'llama-server, started when needed' };

// Use the same verified downloads in the editor and CLI.
async function setup(api, { planSetup = planLocalSetup, install = installLocalSetup, beforePrompt, quiet = false } = {}) {
  const settings = readSettings(api);
  const plan = await planSetup(settings);
  const runtime = plan.runtime;
  const off = settings.enabled ? '' : ' The watcher is off (yamori.watcher.enabled).';
  const downloads = localDownloads(plan);
  if (!downloads.length) {
    if (quiet) return runtime;
    const message = runtime.kind === 'lite'
      ? `Yamori runs in lite mode: ${runtime.reason}${off}`
      : `Yamori: ${RUNTIME_WORDS[runtime.kind]} with ${runtime.model}.${off}`;
    await api.window.showInformationMessage(message);
    return runtime;
  }
  await beforePrompt?.();
  const action = 'Download';
  const answer = await api.window.showInformationMessage(
    `Set up Yamori for on-device drafts? Download ${downloads.join(' and ')}.`,
    action, 'Not now'
  );
  if (answer !== action) return runtime;
  await api.window.withProgress({ location: api.ProgressLocation.Notification, title: 'Yamori: setting up the on-device model', cancellable: true }, async (progress, token) => {
    const abort = new AbortController();
    const subscription = token?.onCancellationRequested(() => abort.abort());
    if (token?.isCancellationRequested) abort.abort();
    let shown = 0;
    try {
      await install(plan, { signal: abort.signal, onProgress: (received, total) => {
        const percent = Math.floor(100 * received / total);
        if (percent > shown) { progress.report({ increment: percent - shown, message: `${formatBytes(received)} of ${formatBytes(total)}` }); shown = percent; }
      } });
      void api.window.showInformationMessage(`Yamori is ready.${off}`);
    } catch (error) {
      if (!abort.signal.aborted) void api.window.showWarningMessage(`Yamori: ${error.message}`);
    } finally {
      subscription?.dispose();
    }
  });
  return runtime;
}

// One core Watcher per open project while yamori.watcher.enabled is on; none otherwise
// (no status, no server). Activity goes to the status bar (a word, hidden when quiet)
// and to the bins map (strip, corner word, pulse) when showActivity is on.
/** @param {any} context @param {any} api @param {{ stageSupport?: any, stageScreen?: any, Watcher?: any, log?: (message: string) => void }} [options] */
function createWatcher(context, api, { stageSupport, stageScreen, Watcher = require('yamori/internal/watch/watcher').Watcher, log = () => {} } = {}) {
  const watchers = new Map();
  let settings = readSettings(api), status, statusTimer, pendingSetup, disposed = false;
  const enabled = () => settings.enabled && api.workspace.isTrusted !== false && available();
  function configure(options) {
    pendingSetup ||= setup(api, options).then(() => sync(true)).finally(() => { pendingSetup = undefined; });
    return pendingSetup;
  }
  const report = error => log(`Yamori: ${error.message}`);
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.setup', () => configure().catch(error => {
    void api.window.showWarningMessage(`Yamori: ${error.message}`);
  })));
  function offerSetup() {
    const setupKey = 'localAgentSetupOffered:' + settings.model;
    const offeredOldDefault = settings.model === 'qwen3-4b' && context.globalState?.get('localAgentSetupOffered');
    if (!enabled() || offeredOldDefault || context.globalState?.get(setupKey)) return;
    void configure({ quiet: true, beforePrompt: () => context.globalState?.update(setupKey, true) }).catch(report);
  }
  const reduceMotion = () => api.workspace.getConfiguration('workbench').get('reduceMotion') === 'on';
  function showStatus(activity) {
    clearTimeout(statusTimer);
    if (!settings.showActivity || !activity || activity.state === 'quiet') { status?.hide(); return; }
    if (!status) { status = api.window.createStatusBarItem(api.StatusBarAlignment?.Left, 20); status.name = 'Yamori'; context.subscriptions.push(status); }
    status.text = '$(yamori-gecko) ' + (activity.word || 'Thinking');
    status.tooltip = [activity.where, activity.target].filter(Boolean).join(' · ') + (activity.steps?.length ? '\n' + activity.steps.at(-1) : '');
    status.show();
    if (activity.state === 'done' || activity.state === 'skipped') statusTimer = setTimeout(() => status?.hide(), HOLD[activity.state]);
  }
  function onActivity(entry, activity) {
    if (!settings.enabled || !settings.showActivity) return;
    showStatus(activity);
    stageScreen?.activity?.(entry, { ...activity, reduceMotion: reduceMotion() });
  }
  async function sync(refresh = false) {
    settings = readSettings(api);
    const folders = api.workspace.workspaceFolders || [];
    const keys = new Set(folders.map(folder => folder.uri.toString()));
    for (const [key, item] of watchers) if (!enabled() || !keys.has(key)) {
      item.watcher.stop(); watchers.delete(key);
    }
    if (disposed || !enabled()) { showStatus(undefined); return; }
    for (const folder of folders) {
      const key = folder.uri.toString();
      const existing = watchers.get(key);
      if (existing) { if (refresh) existing.watcher.updateSettings(settings); continue; }
      const entry = await stageSupport?.entryFor(folder.uri).catch(() => undefined);
      if (disposed || !entry?.store?.dir || !enabled() || watchers.has(key) ||
          !api.workspace.workspaceFolders?.some(item => item.uri.toString() === key)) continue;
      if (!entry.graph && !existsSync(dbPath(entry.root.fsPath))) continue;
      try {
        const vaultPath = userValue(api, 'obsidian.vaultPath') || undefined;
        const watcher = new Watcher({ root: entry.root.fsPath, store: entry.store.dir, settings, onActivity: activity => onActivity(entry, activity), onChange: () => stageScreen?.external?.(entry, { type: 'watcher' }), log, ...(vaultPath ? { vaultPath } : {}) });
        void watcher.start()?.catch(report);
        watchers.set(key, { watcher, entry });
      } catch (error) { log('Yamori could not start: ' + error.message); }
    }
  }
  // Yamori: Draft This Function Locally: a labelled local card for the function at the cursor.
  async function draftHere() {
    if (!available()) { void api.window.showInformationMessage('Yamori needs an editor with SQLite support.'); return; }
    if (!enabled()) {
      void api.window.showInformationMessage(api.workspace.isTrusted === false
        ? 'Trust this workspace to use Yamori.'
        : 'Turn on yamori.watcher.enabled to use Yamori.');
      return;
    }
    offerSetup();
    await sync();
    const editor = api.window.activeTextEditor, uri = editor?.document?.uri;
    const item = uri && [...watchers.values()].find(candidate => uri.fsPath.startsWith(candidate.watcher.root));
    if (!item) return;
    const rel = uri.fsPath.slice(item.watcher.root.length + 1).split(/[\\/]/).join('/');
    const line = (editor.selection?.active?.line ?? 0) + 1;
    const def = definitionsOf(item.watcher.graph(), rel).filter(candidate => startOf(candidate) <= line && endOf(candidate) >= line).sort((a, b) => startOf(b) - startOf(a))[0];
    if (!def || !item.watcher.draftFunction(rel, def.name)) api.window.showInformationMessage('No function here for Yamori to draft, or it already has a card from Claude or Codex.');
  }
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.draftHere', draftHere));
  // Where you are working ranks first for background drafts.
  const focus = editor => {
    const uri = editor?.document?.uri;
    for (const item of watchers.values()) item.watcher.focus?.(uri?.fsPath?.startsWith(item.watcher.root + require('node:path').sep) ? uri.fsPath.slice(item.watcher.root.length + 1).split(/[\\/]/).join('/') : undefined);
  };
  if (api.window.onDidChangeActiveTextEditor) context.subscriptions.push(api.window.onDidChangeActiveTextEditor(focus));
  if (api.workspace.onDidChangeConfiguration) context.subscriptions.push(api.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration?.('yamori.watcher')) void sync(true).catch(report);
  }));
  const preferences = configFile();
  const defaultsChanged = () => {
    const next = readSettings(api);
    if (settings.enabled !== next.enabled || settings.model !== next.model) void sync(true).catch(report);
  };
  watchFile(preferences, { persistent: false, interval: 1500 }, defaultsChanged);
  const syncWorkspace = () => { void sync().catch(report); };
  const folders = api.workspace.onDidChangeWorkspaceFolders?.(syncWorkspace);
  const trust = api.workspace.onDidGrantWorkspaceTrust?.(syncWorkspace);
  if (folders) context.subscriptions.push(folders);
  if (trust) context.subscriptions.push(trust);
  context.subscriptions.push({ dispose() { disposed = true; unwatchFile(preferences, defaultsChanged); for (const item of watchers.values()) item.watcher.stop(); watchers.clear(); clearTimeout(statusTimer); } });
  syncWorkspace();
  const focusCanvasConnection = (entry, connection) => watchers.get(entry.root.toString())?.watcher.focusConnection?.(connection);
  return { settings: () => readSettings(api), sync, watchers, draftHere, offerSetup, enabled, focusCanvasConnection };
}

module.exports = { createWatcher, readSettings, setup };
