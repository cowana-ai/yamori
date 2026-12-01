'use strict';
// The local agent in the editor (docs/specs/local-agent): its settings, and the setup
// command that shows which runtime it would use and downloads a model only after you
// agree to its size. Everything stays off until yamori.watcher.enabled is on.
const { watchSettings } = require('yamori/internal/watch/service');
const { catalogModel, downloadModel, formatBytes, installedModel } = require('yamori/internal/watch/models');
const { detectRuntime } = require('yamori/internal/watch/runtime');
const { definitionsOf, startOf, endOf } = require('yamori/internal/watch/prefill');

// How long a finished item stays in view before the activity goes quiet (spec §6).
const HOLD = { done: 800, skipped: 1500 };

const KEYS = ['enabled', 'showActivity', 'model', 'endpoint', 'mutationN', 'mutantCap', 'maxSteps'];

function readSettings(api) {
  const config = api.workspace.getConfiguration('yamori.watcher');
  return watchSettings(Object.fromEntries(KEYS.map(key => [key, config.get(key)])));
}

const RUNTIME_WORDS = { ollama: 'Ollama', 'llama-server': 'the llama-server already running', bundled: 'llama-server, started when needed' };

// Yamori: Set Up the Local Agent. Shows what it found; offers the download with its size.
async function setup(api, { detect = detectRuntime, download = downloadModel } = {}) {
  const settings = readSettings(api);
  const runtime = await detect({ model: settings.model, endpoint: settings.endpoint });
  const off = settings.enabled ? '' : ' The watcher is off (yamori.watcher.enabled).';
  if (runtime.kind !== 'lite') {
    await api.window.showInformationMessage(`Yamori local agent: ${RUNTIME_WORDS[runtime.kind]} with ${runtime.model}. Code stays on this machine.${off}`);
    return runtime;
  }
  const model = catalogModel(settings.model);
  if (!model || installedModel(settings.model)) {
    await api.window.showInformationMessage(`Yamori local agent runs in lite mode: ${runtime.reason}${off}`);
    return runtime;
  }
  const action = `Download ${formatBytes(model.bytes)}`;
  const answer = await api.window.showInformationMessage(
    `Yamori local agent runs in lite mode (stale marks, no drafts). Download ${model.label} (${formatBytes(model.bytes)} from huggingface.co, checked against its sha256)? Code never leaves this machine.`,
    action, 'Not now');
  if (answer !== action) return runtime;
  await api.window.withProgress({ location: api.ProgressLocation.Notification, title: `Yamori: downloading ${model.label}`, cancellable: true }, async (progress, token) => {
    const abort = new AbortController();
    token?.onCancellationRequested?.(() => abort.abort());
    let shown = 0;
    try {
      await download(settings.model, { consent: true, signal: abort.signal, onProgress: (received, total) => {
        const percent = Math.floor(received / total * 100);
        if (percent > shown) { progress.report({ increment: percent - shown, message: `${formatBytes(received)} of ${formatBytes(total)}` }); shown = percent; }
      } });
      api.window.showInformationMessage(`${model.label} is downloaded and checked. The local agent will use it when the machine is free and on power.`);
    } catch (error) {
      if (!abort.signal.aborted) api.window.showWarningMessage(`Yamori: ${error.message}`);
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
  let settings = readSettings(api), status, statusTimer;
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.setup', async () => { await setup(api); for (const item of watchers.values()) item.watcher.updateSettings(readSettings(api)); }));
  const reduceMotion = () => api.workspace.getConfiguration('workbench').get('reduceMotion') === 'on';
  function showStatus(activity) {
    clearTimeout(statusTimer);
    if (!settings.showActivity || !activity || activity.state === 'quiet') { status?.hide(); return; }
    if (!status) { status = api.window.createStatusBarItem(api.StatusBarAlignment?.Left, 20); status.name = 'Yamori local agent'; context.subscriptions.push(status); }
    status.text = 'Yamori: ' + (activity.word || 'Thinking');
    status.tooltip = [activity.where, activity.target].filter(Boolean).join(' · ') + (activity.steps?.length ? '\n' + activity.steps.at(-1) : '');
    status.show();
    if (activity.state === 'done' || activity.state === 'skipped') statusTimer = setTimeout(() => status?.hide(), HOLD[activity.state]);
  }
  function onActivity(entry, activity) {
    if (!settings.enabled || !settings.showActivity) return;
    showStatus(activity);
    stageScreen?.activity?.(entry, { ...activity, reduceMotion: reduceMotion() });
  }
  async function sync() {
    settings = readSettings(api);
    if (!settings.enabled) { for (const item of watchers.values()) item.watcher.stop(); watchers.clear(); showStatus(undefined); return; }
    for (const folder of api.workspace.workspaceFolders || []) {
      const key = folder.uri.toString();
      if (watchers.has(key)) { watchers.get(key).watcher.updateSettings(settings); continue; }
      const entry = await stageSupport?.entryFor(folder.uri).catch(() => undefined);
      if (!entry?.store?.dir || !readSettings(api).enabled || watchers.has(key)) continue;
      try {
        const vaultPath = api.workspace.getConfiguration('yamori').get('obsidian.vaultPath') || undefined;
        const watcher = new Watcher({ root: entry.root.fsPath, store: entry.store.dir, settings, onActivity: activity => onActivity(entry, activity), onChange: () => stageScreen?.external?.(entry, { type: 'watcher' }), log, ...(vaultPath ? { vaultPath } : {}) });
        // Tests behind confirmed lines run project code: only in a trusted workspace.
        watcher.trusted = () => api.workspace.isTrusted !== false;
        watcher.start();
        watchers.set(key, { watcher, entry });
      } catch (error) { log('Yamori local agent could not start: ' + error.message); }
    }
  }
  // Yamori: Draft This Function Locally: a labelled local card for the function at the cursor.
  async function draftHere() {
    if (!settings.enabled) { api.window.showInformationMessage('Turn on yamori.watcher.enabled to use the local agent.'); return; }
    const editor = api.window.activeTextEditor, uri = editor?.document?.uri;
    const item = uri && [...watchers.values()].find(candidate => uri.fsPath.startsWith(candidate.watcher.root));
    if (!item) return;
    const rel = uri.fsPath.slice(item.watcher.root.length + 1).split(/[\\/]/).join('/');
    const line = (editor.selection?.active?.line ?? 0) + 1;
    const def = definitionsOf(item.watcher.graph(), rel).filter(candidate => startOf(candidate) <= line && endOf(candidate) >= line).sort((a, b) => startOf(b) - startOf(a))[0];
    if (!def || !item.watcher.draftFunction(rel, def.name)) api.window.showInformationMessage('No function here for the local agent to draft, or it already has a card from Claude or Codex.');
  }
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.draftHere', draftHere));
  // Where you are working ranks first for background drafts.
  const focus = editor => {
    const uri = editor?.document?.uri;
    for (const item of watchers.values()) item.watcher.focus?.(uri?.fsPath?.startsWith(item.watcher.root + require('node:path').sep) ? uri.fsPath.slice(item.watcher.root.length + 1).split(/[\\/]/).join('/') : undefined);
  };
  if (api.window.onDidChangeActiveTextEditor) context.subscriptions.push(api.window.onDidChangeActiveTextEditor(focus));
  if (api.workspace.onDidChangeConfiguration) context.subscriptions.push(api.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration?.('yamori.watcher')) void sync(); }));
  context.subscriptions.push({ dispose() { for (const item of watchers.values()) item.watcher.stop(); watchers.clear(); clearTimeout(statusTimer); } });
  void sync();
  return { settings: () => readSettings(api), sync, watchers, draftHere };
}

module.exports = { createWatcher, readSettings, setup };
