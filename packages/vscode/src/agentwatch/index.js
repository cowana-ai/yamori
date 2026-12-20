'use strict';
// Agent logs in the editor: reads this repo's Claude Code and Codex session logs, on this
// machine only. On by default for trusted folders (yamori.agentWatch.enabled): the first time
// it reads a repo it says so once, with "Never for this repo". With the setting off it asks
// per repo instead, and nothing is read before "Turn on". Nothing runs in Restricted Mode. One AgentWatch per folder. The agreement lives in
// workspaceState, never in the repo's settings file. What it read shows on the bins map
// (views/agent-view.js), through the stages controller's agents channel.

const KEY = 'agentWatch.consent';
// "Not now" asks again after a week.
const ASK_AGAIN_MS = 7 * 24 * 3600_000;
const PROMPT =
  'Yamori can read your Claude Code and Codex session logs for this repo, on this machine, to show on the map what your agents changed. While the agents panel on the map is open, your own AI CLI puts the work in plain words, as it does for the rest of the map.';
const TURN_ON = 'Turn on', NOT_NOW = 'Not now', NEVER = 'Never for this repo', OK = 'OK';
// On by default: said once per repo, when it starts reading.
const NOTICE =
  'Yamori reads your Claude Code and Codex session logs for this repo, on this machine, to show on the map what your agents changed. While the agents panel on the map is open, your own AI CLI puts the work in plain words, as it does for the rest of the map.';
const AGENTS = ['claude', 'codex'];
// What the person accepted on the map, per folder: routine changes up to a time, and items.
const ACCEPTED = 'agentView.accepted';
// Snapshot files, read-only, for the full diff of two versions in VS Code.
const SCHEME = 'yamori-history';
const COMMIT = /^[0-9a-f]{40}$/;

/** @param {any} api */
function readSettings(api) {
  const config = api.workspace.getConfiguration('yamori.agentWatch');
  const agents = Array.isArray(config.get('agents')) ? config.get('agents').filter(agent => AGENTS.includes(agent)) : AGENTS;
  const days = Number(config.get('backfillDays'));
  return {
    // On unless turned off (the setting's default is on).
    enabled: config.get('enabled') !== false,
    historyMode: config.get('historyMode') === 'fast' ? 'fast' : 'shadow',
    agents: agents.length ? agents : AGENTS,
    backfillDays: Number.isFinite(days) ? Math.min(30, Math.max(1, Math.round(days))) : 7,
    // Past sessions read in the background so they can be searched (on unless turned off).
    indexHistory: config.get('indexHistory') !== false
  };
}

/**
 * @param {any} context @param {any} api
 * @param {{ AgentWatch?: any, history?: (root: string, mode?: string) => any, agentLink?: (host: any) => any, mayHaveLogs?: (roots: string[]) => boolean, available?: () => boolean, log?: (message: string) => void, now?: () => number, stageScreen?: any, stageSupport?: any, findAgentCLI?: (agent: string) => Promise<any>, liveAgent?: { id(entry: any): string | undefined, type(entry: any, text: string): Promise<boolean> }, localAgent?: { settle(entry: any, concerns: any[], done: () => void): boolean, running?(entry: any): boolean, enrich?(entry: any, done: () => void): void }, screen?: Function, problems?: Function, problemRequest?: Function, rulesRequest?: Function, rulesFor?: Function, historyRequest?: Function, timelineRequest?: Function, makeTimeline?: Function, boundaries?: Function, openHistory?: Function, settle?: any }} [options]
 */
function createAgentWatch(context, api, {
  AgentWatch = require('yamori/internal/agentwatch/service').AgentWatch,
  // Yamori history: a snapshot of the folder per agent turn, in ~/.yamori/history (never the
  // repo), or with yamori.agentWatch.historyMode "fast" under refs/yamori/ in its own .git.
  history = (root, mode) => {
    const { History } = require('yamori/internal/history/capture');
    const { HistoryObserver } = require('yamori/internal/history/observer');
    const store = new History(root, mode ? { mode } : {});
    return { history: store, observer: new HistoryObserver(store, { log }) };
  },
  // A folder's agents on its map, as the browser map host shows them (core agentwatch/link.ts):
  // the agent view, the map's requests and the timeline. Only what VS Code does its own way is here.
  agentLink = host => require('yamori/internal/agentwatch/link').agentLink(host),
  mayHaveLogs = roots => require('yamori/internal/agentwatch/paths').mayHaveLogs(roots),
  available = () => require('yamori/internal/stages/db').available(),
  log = () => {},
  now = () => Date.now(),
  stageScreen,
  stageSupport,
  // The agent's CLI (yamori.claudePath and the rest), or nothing when it is not installed.
  findAgentCLI = async () => undefined,
  // Yamori's own agent terminal: the Claude Code session it runs, and typing into it.
  liveAgent,
  // The local agent (the background watcher): checks the latest commits against open concerns.
  localAgent,
  // Core's own unless a test swaps them (agentwatch/link.ts LinkDeps).
  screen, problems, problemRequest, rulesRequest, rulesFor, historyRequest, timelineRequest, makeTimeline, boundaries, openHistory, settle
} = {}) {
  const deps = Object.fromEntries(Object.entries({ screen, problems, problemRequest, rulesRequest, rulesFor, historyRequest, timelineRequest, makeTimeline, boundaries, openHistory, settle }).filter(([, value]) => value));
  const watches = new Map();
  const listeners = new Set();
  let settings = readSettings(api), asking, disposed = false;
  const report = error => log(`Yamori agent logs: ${error.message}`);
  const consent = () => context.workspaceState?.get(KEY) || {};
  const trusted = () => api.workspace.isTrusted !== false;
  const folders = () => (api.workspace.workspaceFolders || []).filter(folder => folder.uri?.scheme === undefined || folder.uri.scheme === 'file');
  const active = () => trusted() && consent().value !== 'never' && (settings.enabled || consent().value === 'on') && available();

  // What you accepted on the map, per folder, in workspaceState (never the repo).
  const acceptedIn = folder => ({
    get: () => (context.workspaceState?.get(ACCEPTED) || {})[folder.uri.toString()] || {},
    set: value => context.workspaceState?.update(ACCEPTED, { ...(context.workspaceState?.get(ACCEPTED) || {}), [folder.uri.toString()]: value })
  });
  // Two versions in VS Code's diff (one tab with every changed file), from the snapshots.
  async function openDiff(root, store, a, b) {
    const path = require('node:path');
    const changes = await store.changes(a, b);
    if (!changes.length) { void api.window.showInformationMessage('No files differ between these two versions.'); return; }
    const at = (commit, file) => api.Uri.from({ scheme: SCHEME, path: '/' + file, query: new URLSearchParams({ root, commit }).toString() });
    const title = `Yamori history: ${a.slice(0, 7)} ↔ ${b.slice(0, 7)}`;
    try {
      await api.commands.executeCommand('vscode.changes', title, changes.map(change => [api.Uri.file(path.join(root, change.file)), at(a, change.file), at(b, change.file)]));
    } catch {
      await api.commands.executeCommand('vscode.diff', at(a, changes[0].file), at(b, changes[0].file), title);
    }
  }
  // A folder's link: its logs and history when they are read, git alone otherwise.
  function linkFor(folder, watch, store) {
    return agentLink({
      root: folder.uri.fsPath,
      entry: async () => (stageScreen?.agents && stageSupport?.entryFor ? await stageSupport.entryFor(folder.uri).catch(() => undefined) : undefined),
      map: stageScreen,
      ...(watch ? { watch } : {}),
      ...(store ? { history: store } : {}),
      indexHistory: settings.indexHistory,
      trusted,
      accepted: acceptedIn(folder),
      // Copied, and said so.
      copy: async (text, kind) => {
        await api.env?.clipboard?.writeText(text);
        void api.window.showInformationMessage(kind === 'pr' ? 'Copied the PR description.' : 'Copied. Paste it into your agent.');
      },
      openDiff: (history, a, b) => openDiff(folder.uri.fsPath, history, a, b),
      // Send and Redo start the agent in a VS Code terminal, the command typed in.
      ...(api.window.createTerminal ? { terminal: (cwd, command, name) => {
        const terminal = api.window.createTerminal({ name, cwd });
        terminal.show();
        terminal.sendText(command, true);
      } } : {}),
      ...(liveAgent ? { live: liveAgent } : {}),
      cli: agent => findAgentCLI(agent),
      ...(localAgent ? { localAgent } : {}),
      log,
      now,
      deps
    });
  }
  // Folders whose logs are not read: the timeline from git alone, the rules, history's disk use.
  const unwatched = new Map();
  function linkOf(entry) {
    const root = entry?.root?.fsPath;
    if (!root) return undefined;
    const item = [...watches.values()].find(candidate => candidate.folder.uri.fsPath === root);
    if (item) return item.link;
    if (!unwatched.has(root)) unwatched.set(root, linkFor({ uri: entry.root }));
    return unwatched.get(root);
  }
  // The map's requests, answered by the folder's link.
  async function fromMap(entry, value) {
    await linkOf(entry)?.request(value, entry);
  }

  function stopAll() {
    for (const item of watches.values()) { item.subscription.dispose(); item.watch.stop(); item.link.stop(); }
    watches.clear();
  }

  async function sync() {
    settings = readSettings(api);
    if (disposed) return;
    if (!active()) {
      stopAll();
      if (trusted()) await offer().catch(report);
      return;
    }
    const keys = new Set(folders().map(folder => folder.uri.toString()));
    // A folder gone, or Yamori history's mode changed (the folder's watch starts again with it).
    for (const [key, item] of watches) if (!keys.has(key) || item.mode !== settings.historyMode || item.indexHistory !== settings.indexHistory) { item.subscription.dispose(); item.watch.stop(); item.link.stop(!keys.has(key)); watches.delete(key); }
    for (const folder of folders()) {
      const key = folder.uri.toString();
      if (watches.has(key)) continue;
      try {
        let made;
        try { made = history?.(folder.uri.fsPath, settings.historyMode); } catch (error) { report(error); }
        const watch = new AgentWatch({ root: folder.uri.fsPath, agents: settings.agents, backfillDays: settings.backfillDays, indexHistory: settings.indexHistory, log, ...(made?.observer ? { history: made.observer } : {}) });
        const link = linkFor(folder, watch, made?.history);
        const subscription = watch.onEvent(event => {
          // Reading past sessions: the link sends its progress itself; the agent view is unchanged.
          if (event.type !== 'index' && (event.type !== 'events' || !event.backfill)) link.post();
          for (const listener of listeners) listener(event, folder);
        });
        watches.set(key, { watch, subscription, folder, history: made?.history, mode: settings.historyMode, indexHistory: settings.indexHistory, link });
        void watch.start().then(() => link.post(), report);
      } catch (error) { report(error); }
    }
    void notice().catch(report);
  }

  // On by default (no "Turn on"): said once per repo, with "Never for this repo". Only folder
  // names are checked for logs before it.
  async function notice() {
    if (asking || !settings.enabled || consent().value || !watches.size) return;
    if (!mayHaveLogs(folders().map(folder => folder.uri.fsPath))) return;
    // Recorded first: a notice closed without an answer is not shown again. "noticed", not
    // "on": turning the setting off still stops it (and asks per repo, as before).
    await context.workspaceState?.update(KEY, { value: 'noticed', at: now() });
    asking = (async () => {
      const choice = await api.window?.showInformationMessage?.(NOTICE, OK, NEVER);
      if (choice === NEVER) await context.workspaceState?.update(KEY, { value: 'never', at: now() });
    })();
    try { await asking; } finally { asking = undefined; }
    if (consent().value === 'never') await sync();
  }

  // The one-time question. Only folder names are checked before it: no log is opened.
  async function offer(force = false) {
    if (asking || active()) return asking;
    const answer = consent();
    if (!force) {
      if (answer.value === 'never' || settings.enabled) return;
      if (answer.value === 'later' && now() - (answer.at || 0) < ASK_AGAIN_MS) return;
      if (!mayHaveLogs(folders().map(folder => folder.uri.fsPath))) return;
    }
    asking = (async () => {
      const choice = await api.window?.showInformationMessage?.(PROMPT, TURN_ON, NOT_NOW, NEVER);
      const value = choice === TURN_ON ? 'on' : choice === NEVER ? 'never' : 'later';
      await context.workspaceState?.update(KEY, { value, at: now() });
    })();
    try { await asking; } finally { asking = undefined; }
    if (consent().value === 'on') await sync();
  }

  if (api.workspace.onDidChangeConfiguration) context.subscriptions.push(api.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration?.('yamori.agentWatch')) void sync().catch(report);
  }));
  for (const subscribe of [api.workspace.onDidGrantWorkspaceTrust, api.workspace.onDidChangeWorkspaceFolders]) {
    const subscription = subscribe?.(() => void sync().catch(report));
    if (subscription) context.subscriptions.push(subscription);
  }
  context.subscriptions.push({ dispose() { disposed = true; stopAll(); listeners.clear(); } });
  if (api.workspace.registerTextDocumentContentProvider) context.subscriptions.push(api.workspace.registerTextDocumentContentProvider(SCHEME, {
    async provideTextDocumentContent(uri) {
      const query = new URLSearchParams(uri.query), root = query.get('root'), commit = query.get('commit');
      const store = [...watches.values()].find(candidate => candidate.folder.uri.fsPath === root)?.history;
      return store && COMMIT.test(commit || '') ? (await store.read(commit, uri.path.replace(/^\//, ''))) ?? '' : '';
    }
  }));
  void sync().catch(report);

  return {
    sync,
    offer,
    active,
    watches,
    settings: () => settings,
    sessions: () => [...watches.values()].flatMap(item => item.watch.sessions()),
    fromMap,
    // The Agent settings panel's history line: disk use, and Delete (the folder's own history,
    // even when agent logs are off now).
    historyUsage: async entry => linkOf(entry)?.historyUsage(),
    historyDelete: async entry => { await linkOf(entry)?.historyDelete(); },
    onEvent: listener => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; }
  };
}

module.exports = { createAgentWatch, readSettings, PROMPT, NOTICE, KEY };
