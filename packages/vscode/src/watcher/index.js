'use strict';
// The local agent in the editor (docs/specs/local-agent): its settings, and its setup. The
// local agent comes with Yamori: on its first start in a trusted workspace, the runtime and
// model download by themselves, with progress you can cancel. Only where the model could
// not run (too little memory or disk) does Yamori ask first; the setup command always asks.
const { watchSettings } = require('yamori/internal/watch/service');
const { formatBytes } = require('yamori/internal/watch/models');
// fitsHere and the per-model first-start memory are core's, as `yamori serve` uses them.
const { fitsHere, installLocalSetup, localDownloads, planLocalSetup, settleSetup, setupSettled } = require('yamori/internal/watch/setup');
const { existsSync, watchFile, unwatchFile } = require('node:fs');
const { readGlobalConfig } = require('yamori/internal/config/global-config');
const { configFile } = require('yamori/internal/paths');
const { available, dbPath } = require('yamori/internal/stages/db');
const { userValue } = require('../adapters/settings');
const { definitionsOf, startOf, endOf } = require('yamori/internal/watch/prefill');
const { LocalAgentRunner } = require('yamori/internal/watch/runner');
const { Viewers, viewGrace } = require('yamori/internal/watch/viewers');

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

// Use the same verified downloads in the editor and CLI. auto: Yamori's own first start,
// which downloads without asking where the model can run. The outcome: 'ready' (nothing to
// download), 'done', 'declined', 'cancelled' or 'failed'.
async function setup(api, { planSetup = planLocalSetup, install = installLocalSetup, beforePrompt, quiet = false, auto = false, fits = fitsHere } = {}) {
  const settings = readSettings(api);
  const plan = await planSetup(settings);
  const runtime = plan.runtime;
  const off = settings.enabled ? '' : ' The watcher is off (yamori.watcher.enabled).';
  const downloads = localDownloads(plan);
  if (!downloads.length) {
    if (quiet) return { runtime, outcome: 'ready' };
    const message = runtime.kind === 'lite'
      ? `Yamori runs in lite mode: ${runtime.reason}${off}`
      : `Yamori: ${RUNTIME_WORDS[runtime.kind]} with ${runtime.model}.${off}`;
    await api.window.showInformationMessage(message);
    return { runtime, outcome: 'ready' };
  }
  const unasked = auto && fits(plan);
  if (!unasked) {
    await beforePrompt?.();
    const action = 'Download';
    const answer = await api.window.showInformationMessage(
      `Set up Yamori for on-device drafts? Download ${downloads.join(' and ')}.`,
      action, 'Not now'
    );
    if (answer !== action) return { runtime, outcome: 'declined' };
  }
  let outcome = 'done';
  const title = unasked ? `Yamori: setting up its local agent (${downloads.join(' and ')})` : 'Yamori: setting up the on-device model';
  await api.window.withProgress({ location: api.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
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
      outcome = abort.signal.aborted ? 'cancelled' : 'failed';
      if (outcome === 'failed') void api.window.showWarningMessage(`Yamori: ${error.message}${unasked ? ' Yamori tries again the next time it starts.' : ''}`);
    } finally {
      subscription?.dispose();
    }
  });
  return { runtime, outcome };
}

// One local agent per open project while yamori.watcher.enabled is on and the project's map
// is on screen (the Project map or Your System panel visible, or a Yamori command just run on
// it, and for 5 minutes after: core's watch/viewers.ts); none otherwise (no status, no
// server). It runs through core's runner (watch/runner.ts), as in the browser map: one per
// project across them, the editor's first. Opening the map again catches up on what changed. Activity goes to the status bar (a word, hidden when quiet)
// and to the bins map (strip, corner word, pulse) when showActivity is on.
/** @param {any} context @param {any} api @param {{ stageSupport?: any, stageScreen?: any, Watcher?: any, log?: (message: string) => void }} [options] */
function createWatcher(context, api, { stageSupport, stageScreen, Watcher = require('yamori/internal/watch/watcher').Watcher, log = () => {}, setupOptions = {} } = {}) {
  const watchers = new Map();
  // Who looks at each project's map in this window (the map panels), by folder key.
  const viewers = new Map(), leftTimers = new Map();
  // The runner looks again now (a panel came on screen, or the grace ran out); never throws
  // into a panel's event.
  const look = key => { try { watchers.get(key)?.runner.look(); } catch (error) { log('Yamori could not start: ' + error.message); } };
  const viewersFor = key => {
    if (!viewers.has(key)) viewers.set(key, new Viewers({ onViewed: () => look(key) }));
    return viewers.get(key);
  };
  let settings = readSettings(api), status, statusTimer, pendingSetup, disposed = false;
  const enabled = () => settings.enabled && api.workspace.isTrusted !== false && available();
  function configure(options) {
    pendingSetup ||= setup(api, { ...setupOptions, ...options }).then(async result => { await sync(true); return result; }).finally(() => { pendingSetup = undefined; });
    return pendingSetup;
  }
  const report = error => log(`Yamori: ${error.message}`);
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.setup', () => configure().catch(error => {
    void api.window.showWarningMessage(`Yamori: ${error.message}`);
  })));
  // Yamori's first start with this model: set up by itself (see setup). Settled once it is done,
  // cancelled, or asked; a failed download is tried again on the next start.
  // Only a real editor (in use, or an Extension Development Host) sets it up by itself: tests and
  // test hosts never download.
  const realEditor = () => context.extensionMode !== undefined && context.extensionMode !== api.ExtensionMode?.Test;
  // What the first start settled is kept per model in ~/.yamori/config.json too (core's
  // setupSettled), so the CLI and this editor download or ask once on this machine.
  function offerSetup() {
    const model = settings.model, setupKey = 'localAgentSetup:' + model;
    if (!enabled() || context.globalState?.get(setupKey) || setupSettled(model)) return;
    const settle = state => { try { settleSetup(model, state); } catch { /* This editor still remembers it. */ } return context.globalState?.update(setupKey, state); };
    void configure({ quiet: true, auto: realEditor(), beforePrompt: () => settle('asked') }).then(result => {
      if (['done', 'cancelled', 'ready'].includes(result?.outcome)) return settle(result.outcome);
    }).catch(report);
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
      item.runner.stop(); watchers.delete(key);
    }
    if (disposed || !enabled()) { showStatus(undefined); return; }
    for (const folder of folders) {
      const key = folder.uri.toString();
      const existing = watchers.get(key);
      if (existing) { if (refresh) existing.runner.updateSettings(settings); continue; }
      const entry = await stageSupport?.entryFor(folder.uri).catch(() => undefined);
      if (disposed || !entry?.store?.dir || !enabled() || watchers.has(key) ||
          !api.workspace.workspaceFolders?.some(item => item.uri.toString() === key)) continue;
      if (!entry.graph && !existsSync(dbPath(entry.root.fsPath))) continue;
      try {
        const vaultPath = userValue(api, 'obsidian.vaultPath') || undefined;
        const root = entry.root.fsPath;
        const runner = new LocalAgentRunner({ root, store: entry.store.dir, holder: 'editor', Watcher, settings: () => settings,
          trusted: () => api.workspace.isTrusted !== false, mapped: () => !!entry.graph || existsSync(dbPath(root)),
          viewed: () => viewersFor(key).viewed(),
          onActivity: activity => onActivity(entry, activity), onChange: () => stageScreen?.external?.(entry, { type: 'watcher' }), log, ...(vaultPath ? { vaultPath } : {}) });
        // `watcher`: the working one, while this window holds the project (none while another does).
        watchers.set(key, { runner, entry, get watcher() { return runner.current(); } });
        runner.start();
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
    const item = uri && [...watchers.values()].find(candidate => uri.fsPath.startsWith(candidate.runner.root));
    if (!item) return;
    // Asking for a draft is looking at the project: the local agent starts here if it can.
    viewersFor(item.entry.root.toString()).touch();
    item.runner.look();
    if (!item.watcher) { void api.window.showInformationMessage('Yamori’s local agent for this project is running in another window or in the browser map.'); return; }
    const rel = uri.fsPath.slice(item.watcher.root.length + 1).split(/[\\/]/).join('/');
    const line = (editor.selection?.active?.line ?? 0) + 1;
    const def = definitionsOf(item.watcher.graph(), rel).filter(candidate => startOf(candidate) <= line && endOf(candidate) >= line).sort((a, b) => startOf(b) - startOf(a))[0];
    if (!def || !item.watcher.draftFunction(rel, def.name)) api.window.showInformationMessage('No function here for Yamori to draft, or it already has a card from Claude or Codex.');
  }
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.draftHere', draftHere));
  // Where you are working ranks first for background drafts.
  const focus = editor => {
    const uri = editor?.document?.uri;
    for (const item of watchers.values()) item.watcher?.focus?.(uri?.fsPath?.startsWith(item.runner.root + require('node:path').sep) ? uri.fsPath.slice(item.runner.root.length + 1).split(/[\\/]/).join('/') : undefined);
  };
  if (api.window.onDidChangeActiveTextEditor) context.subscriptions.push(api.window.onDidChangeActiveTextEditor(focus));
  if (api.workspace.onDidChangeConfiguration) context.subscriptions.push(api.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration?.('yamori.watcher')) { void sync(true).catch(report); startSetup(); }
  }));
  const preferences = configFile();
  const defaultsChanged = () => {
    const next = readSettings(api);
    if (settings.enabled !== next.enabled || settings.model !== next.model) void sync(true).catch(report);
  };
  watchFile(preferences, { persistent: false, interval: 1500 }, defaultsChanged);
  // In a real editor the setup starts with Yamori itself (and when trust or the setting allows it).
  const startSetup = () => { if (realEditor()) offerSetup(); };
  const syncWorkspace = () => { void sync().catch(report); startSetup(); };
  const folders = api.workspace.onDidChangeWorkspaceFolders?.(syncWorkspace);
  const trust = api.workspace.onDidGrantWorkspaceTrust?.(syncWorkspace);
  if (folders) context.subscriptions.push(folders);
  if (trust) context.subscriptions.push(trust);
  context.subscriptions.push({ dispose() { disposed = true; unwatchFile(preferences, defaultsChanged); for (const item of watchers.values()) item.runner.stop(); watchers.clear(); clearTimeout(statusTimer); for (const timer of leftTimers.values()) clearTimeout(timer); } });
  syncWorkspace();
  const focusCanvasConnection = (entry, connection) => watchers.get(entry.root.toString())?.watcher?.focusConnection?.(connection);
  // This window's lease for the project while its local agent works (the map says "here" for it).
  const leaseOf = entry => { const item = watchers.get(entry?.root?.toString()); return item?.watcher ? item.runner.lease.id : undefined; };
  // A map panel (`id`) of this project is on screen, or no longer: the local agent follows.
  // After the last one goes, it stops once the grace is over.
  function viewing(entry, id, visible) {
    const key = entry?.root?.toString();
    if (!key) return;
    const looked = viewersFor(key);
    if (visible) { clearTimeout(leftTimers.get(key)); looked.add(id); return; }
    looked.remove(id);
    if (looked.count) return;
    clearTimeout(leftTimers.get(key));
    const timer = setTimeout(() => look(key), viewGrace() + 100);
    timer.unref?.();
    leftTimers.set(key, timer);
  }
  return { settings: () => readSettings(api), sync, watchers, draftHere, offerSetup, enabled, focusCanvasConnection, leaseOf, viewing };
}

module.exports = { createWatcher, readSettings, setup, fitsHere };
