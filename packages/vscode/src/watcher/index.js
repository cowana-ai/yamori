'use strict';
// The local agent in the editor (docs/specs/local-agent): its settings, and the setup
// command that shows which runtime it would use and downloads a model only after you
// agree to its size. Everything stays off until yamori.watcher.enabled is on.
const { watchSettings } = require('yamori/internal/watch/service');
const { catalogModel, downloadModel, formatBytes, installedModel } = require('yamori/internal/watch/models');
const { detectRuntime } = require('yamori/internal/watch/runtime');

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

function createWatcher(context, api) {
  context.subscriptions.push(api.commands.registerCommand('yamori.watcher.setup', () => setup(api)));
  return { settings: () => readSettings(api) };
}

module.exports = { createWatcher, readSettings, setup };
