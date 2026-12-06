'use strict';
// Agent logs in the editor: reads this repo's Claude Code and Codex session logs, on this
// machine only, once the user agrees per workspace. Nothing is read before "Turn on", and
// nothing runs in Restricted Mode. One AgentWatch per folder. The agreement lives in
// workspaceState, never in the repo's settings file. What it read shows on the bins map
// (views/agent-view.js), through the stages controller's agents channel.

const KEY = 'agentWatch.consent';
// "Not now" asks again after a week.
const ASK_AGAIN_MS = 7 * 24 * 3600_000;
const PROMPT =
  'Yamori can read your Claude Code and Codex session logs for this repo, on this machine, to show on the map what your agents changed. While the agents panel on the map is open, your own AI CLI puts the work in plain words, as it does for the rest of the map.';
const TURN_ON = 'Turn on', NOT_NOW = 'Not now', NEVER = 'Never for this repo';
const AGENTS = ['claude', 'codex'];
// What the person accepted on the map, per folder: routine changes up to a time, and items.
const ACCEPTED = 'agentView.accepted';
const POST_MS = 250;
// Snapshot files, read-only, for the full diff of two versions in VS Code.
const SCHEME = 'yamori-history';
const COMMIT = /^[0-9a-f]{40}$/;

/** @param {any} api */
function readSettings(api) {
  const config = api.workspace.getConfiguration('yamori.agentWatch');
  const agents = Array.isArray(config.get('agents')) ? config.get('agents').filter(agent => AGENTS.includes(agent)) : AGENTS;
  const days = Number(config.get('backfillDays'));
  return {
    enabled: config.get('enabled') === true,
    historyMode: config.get('historyMode') === 'fast' ? 'fast' : 'shadow',
    agents: agents.length ? agents : AGENTS,
    backfillDays: Number.isFinite(days) ? Math.min(30, Math.max(1, Math.round(days))) : 7
  };
}

/**
 * @param {any} context @param {any} api
 * @param {{ AgentWatch?: any, history?: (root: string, mode?: string) => any, mayHaveLogs?: (roots: string[]) => boolean, available?: () => boolean, log?: (message: string) => void, now?: () => number, stageScreen?: any, stageSupport?: any, screen?: Function, problems?: Function, problemRequest?: Function, rulesFor?: Function, findAgentCLI?: (agent: string) => Promise<any>, liveAgent?: { id(entry: any): string | undefined, type(entry: any, text: string): Promise<boolean> }, localAgent?: { settle(entry: any, concerns: any[], done: () => void): boolean, running?(entry: any): boolean, enrich?(entry: any, done: () => void): void }, settle?: any }} [options]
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
  openHistory = root => new (require('yamori/internal/history/capture').History)(root),
  historyRequest = (value, host) => require('yamori/internal/history/requests').historyRequest(value, host),
  // Your project's history (core timeline/): one per folder, read-only git.
  timelineRequest = (value, host) => require('yamori/internal/timeline/requests').timelineRequest(value, host),
  makeTimeline = (root, options) => new (require('yamori/internal/timeline/index').Timeline)(root, options),
  // Retention's version boundaries (core history/evidence.ts).
  boundaries = (store, map, events) => require('yamori/internal/history/evidence').versionBoundaries(store, map, events),
  mayHaveLogs = roots => require('yamori/internal/agentwatch/paths').mayHaveLogs(roots),
  available = () => require('yamori/internal/stages/db').available(),
  log = () => {},
  now = () => Date.now(),
  stageScreen,
  stageSupport,
  screen = (watch, accepted) => require('yamori/internal/agentwatch/screen').agentScreen(watch, accepted),
  // The panel's problems (core problems/screen.ts) and Send / Dismiss on them.
  problems = ctx => require('yamori/internal/problems/screen').screenProblems(ctx),
  problemRequest = (value, host) => require('yamori/internal/problems/screen').problemRequest(value, host),
  // The rules view's requests (core rules/requests.ts): read, preview, and the writes you click.
  rulesRequest = (value, host) => require('yamori/internal/rules/requests').rulesRequest(value, host),
  // The repo's rules for agents (the managed block of AGENTS.md), read only here.
  rulesFor = (root, trusted) => new (require('yamori/internal/rules/files').AgentRules)(root, { trusted }),
  // The agent's CLI (yamori.claudePath and the rest), or nothing when it is not installed.
  findAgentCLI = async () => undefined,
  // Yamori's own agent terminal: the Claude Code session it runs, and typing into it.
  liveAgent,
  // The local agent (the background watcher): checks the latest commits against open concerns.
  localAgent,
  settle = require('yamori/internal/problems/settle')
} = {}) {
  const watches = new Map();
  const listeners = new Set();
  let settings = readSettings(api), asking, disposed = false, postTimer;
  const report = error => log(`Yamori agent logs: ${error.message}`);
  const consent = () => context.workspaceState?.get(KEY) || {};
  const trusted = () => api.workspace.isTrusted !== false;
  const folders = () => (api.workspace.workspaceFolders || []).filter(folder => folder.uri?.scheme === undefined || folder.uri.scheme === 'file');
  const active = () => trusted() && consent().value !== 'never' && (settings.enabled || consent().value === 'on') && available();

  // The agent view on each folder's map, at most 4 times a second; an empty one clears it.
  const accepted = folder => (context.workspaceState?.get(ACCEPTED) || {})[folder.uri.toString()] || {};
  // Retention runs once per window (and at most once a day per project, core keeps the date).
  const swept = new WeakSet();
  async function show(folder, watch, store) {
    const entry = stageScreen?.agents && stageSupport?.entryFor ? await stageSupport.entryFor(folder.uri).catch(() => undefined) : undefined;
    if (!entry) return;
    if (store?.maybeGc && watch && !swept.has(store)) {
      swept.add(store);
      void store.maybeGc({ boundaries: boundaries(store, stageScreen?.stepMap?.(entry), id => watch.events(id, { limit: 1_000_000 })) }).catch(report);
    }
    const data = watch ? screen(watch, accepted(folder)) : { sessions: [] };
    // What needs you: the recent sessions' problems, each with its message and where it goes.
    const item = watches.get(folder.uri.toString());
    if (watch && item && data.sessions?.length) data.problems = await (async () => problems(problemHost(item, entry)))().catch(error => { report(error); return []; });
    // How many snapshots Yamori history holds per session (a session with some opens as versions).
    if (store && data.sessions?.length) {
      await store.open().catch(() => {});
      data.history = {};
      for (const snapshot of store.journal()) data.history[snapshot.session] = (data.history[snapshot.session] || 0) + 1;
    }
    stageScreen.agents(entry, data);
  }
  function post() {
    clearTimeout(postTimer);
    postTimer = setTimeout(() => { for (const item of watches.values()) void show(item.folder, item.watch, item.history).catch(report); }, POST_MS);
  }
  async function acceptSessions(item, sessions, at, sentence) {
    const all = context.workspaceState?.get(ACCEPTED) || {}, key = item.folder.uri.toString(), mine = { sessions: {}, sentences: [], ...all[key] };
    for (const id of sessions) if (typeof id === 'string') mine.sessions[id] = at;
    if (typeof sentence === 'string' && !mine.sentences.includes(sentence)) mine.sentences.push(sentence);
    await context.workspaceState?.update(ACCEPTED, { ...all, [key]: mine });
  }
  const itemFor = entry => [...watches.values()].find(candidate => candidate.folder.uri.fsPath === entry?.root?.fsPath);
  // Yamori history's requests (versions, Accept, Reject and its undo, Redo): core answers
  // with the versions view; a Redo's agent starts in a VS Code terminal in its copy.
  const historyHost = (item, entry) => ({
    history: item.history,
    sessions: () => item.watch.sessions(),
    events: id => item.watch.events(id, { limit: 1_000_000 }),
    map: () => stageScreen?.stepMap?.(entry),
    // What needs you: the panel's own list, so the versions view never says otherwise.
    ...(stageScreen?.needs ? { needs: id => stageScreen.needs(entry, id) } : {}),
    // The version cards' words, from the map's own AI CLI; the cards are posted again then.
    ...(stageScreen?.askModel ? { model: (prompt, schema) => stageScreen.askModel(entry, prompt, schema) } : {}),
    post: answer => stageScreen?.agentVersions?.(entry, answer),
    terminal: (cwd, command, name) => {
      const terminal = api.window.createTerminal({ name, cwd });
      terminal.show();
      terminal.sendText(command, true);
    },
  });
  // Send and Dismiss (core problems/screen.ts): the live session through Yamori's terminal,
  // else the session resumed by id in a terminal, else Redo's separate copy; never unasked.
  const flat = text => String(text).replace(/\s*\n+\s*/g, ' ').trim();
  const problemHost = (item, entry) => {
    item.problemCache ??= new Map();
    return {
      root: item.folder.uri.fsPath,
      watch: item.watch,
      ...(item.history ? { history: item.history } : {}),
      ...(stageScreen?.stepMap?.(entry) ? { map: stageScreen.stepMap(entry) } : {}),
      rules: rulesFor(item.folder.uri.fsPath, trusted()),
      cache: item.problemCache,
      now,
      reach: {
        live: id => !!id && liveAgent?.id(entry) === id,
        // One line: a newline would send the first part on its own.
        typeInto: async (_id, text) => !!liveAgent && await liveAgent.type(entry, flat(text)),
        cli: async agent => { const found = await findAgentCLI(agent); return typeof found === 'string' ? found : found?.path; },
        terminal: !!api.window.createTerminal,
      },
      terminal: historyHost(item, entry).terminal,
      ...(item.history ? { redo: async (sessionId, commit, reply) => (await historyRequest({ type: 'agentView/redo', sessionId, commit, reply }, historyHost(item, entry)))?.notice || '' } : {}),
      // The suggested rule's words: the map's own AI CLI (cheap model), then the panel again.
      ...(stageScreen?.askModel ? { model: (prompt, schema) => stageScreen.askModel(entry, prompt, schema) } : {}),
      changed: () => post(),
      // Concerns the latest commits may have settled: the local agent checks them; with none
      // running, the map's AI CLI does. Either way Yamori checks the cited commit and line.
      // Behaviours you kept: the local agent's backlog (it adds them to the map's descriptions).
      localAgent: !!localAgent?.running?.(entry),
      enrich: () => localAgent?.enrich?.(entry, () => post()),
      settle: concerns => {
        if (localAgent?.settle?.(entry, concerns, () => post())) return;
        if (!stageScreen?.askModel || !trusted()) return;
        const ask = (concern, commits) => settle.settleWithModel((prompt, schema) => stageScreen.askModel(entry, prompt, schema), concern, commits);
        void settle.settleWith({ root: item.folder.uri.fsPath, now }, concerns, ask, () => post()).catch(report);
      },
    };
  };
  // The rules: the folder's AGENTS.md, written only on a click and never in Restricted Mode.
  const rulesHost = entry => ({ root: entry.root.fsPath, trusted, now, ...(stageScreen?.stepMap?.(entry) ? { map: stageScreen.stepMap(entry) } : {}) });
  // Two versions in VS Code's diff (one tab with every changed file), from the snapshots.
  async function openDiff(item, a, b) {
    const root = item.folder.uri.fsPath, path = require('node:path');
    const changes = await item.history.changes(a, b);
    if (!changes.length) { void api.window.showInformationMessage('No files differ between these two versions.'); return; }
    const at = (commit, file) => api.Uri.from({ scheme: SCHEME, path: '/' + file, query: new URLSearchParams({ root, commit }).toString() });
    const title = `Yamori history: ${a.slice(0, 7)} ↔ ${b.slice(0, 7)}`;
    try {
      await api.commands.executeCommand('vscode.changes', title, changes.map(change => [api.Uri.file(path.join(root, change.file)), at(a, change.file), at(b, change.file)]));
    } catch {
      await api.commands.executeCommand('vscode.diff', at(a, changes[0].file), at(b, changes[0].file), title);
    }
  }
  // The timeline of a folder: its agent logs and Yamori history when watched, git alone otherwise.
  const timelines = new Map();
  function timelineFor(entry, item) {
    const root = entry?.root?.fsPath;
    if (!root) return undefined;
    const key = root + (item ? '#watched' : '');
    if (!timelines.has(key)) {
      const history = item?.history || openHistory(root);
      timelines.set(key, { history, timeline: makeTimeline(root, {
        ...(item ? { sessions: { sessions: () => item.watch.sessions(), events: id => item.watch.events(id, { limit: 1_000_000 }) } } : {}),
        history, map: () => stageScreen?.stepMap?.(entry), wording: history.wording(), now,
      }) });
    }
    return timelines.get(key);
  }
  // The map's requests: copy a reply for the agent; accept the routine changes or one item.
  async function fromMap(entry, value) {
    const item = [...watches.values()].find(candidate => candidate.folder.uri.fsPath === entry?.root?.fsPath);
    if (value?.type === 'agentView/timeline' || value?.type === 'agentView/timelineDigest') {
      const made = timelineFor(entry, item);
      if (made) await timelineRequest(value, {
        timeline: made.timeline, words: made.history, now,
        post: (type, payload) => stageScreen?.timelinePost?.(entry, type, payload),
        ...(stageScreen?.askModel ? { model: (prompt, schema) => stageScreen.askModel(entry, prompt, schema) } : {}),
      }).catch(report);
      return;
    }
    if (value?.type === 'agentView/copy' && typeof value.text === 'string') {
      await api.env?.clipboard?.writeText(value.text.slice(0, value.kind === 'pr' ? 200_000 : 20_000));
      // The timeline's PR description is only copied: Yamori never posts it anywhere.
      void api.window.showInformationMessage(value.kind === 'pr' ? 'Copied the PR description.' : 'Copied. Paste it into your agent.');
    }
    if (typeof value?.type === 'string' && (value.type === 'agentView/rules' || value.type.startsWith('agentView/rule') || value.type === 'agentView/suggestionDismiss')) {
      const answer = await (async () => rulesRequest(value, rulesHost(entry)))().catch(error => ({ ok: false, type: value.type, notice: 'That didn’t work: ' + error.message.split('\n')[0] }));
      if (answer) stageScreen?.rulesPost?.(entry, { view: answer.view, answer: { ...answer, view: undefined } });
      // A rule added, changed or dismissed: the suggestion line follows.
      if (answer && value.type !== 'agentView/rules' && value.type !== 'agentView/rulePreview') post();
      return;
    }
    if (item && ['agentView/problemSend', 'agentView/problemDismiss', 'agentView/problemKeep', 'agentView/problemUnkeep'].includes(value?.type)) {
      // Nothing is sent in Restricted Mode; Dismiss is only remembered.
      if (value.type === 'agentView/problemSend' && !trusted()) { stageScreen?.problemAnswer?.(entry, { id: value.id, ok: false, notice: 'Trust this workspace to send to an agent. Copy the message instead.' }); return; }
      const answer = await (async () => problemRequest(value, problemHost(item, entry)))().catch(error => ({ ok: false, notice: 'That didn’t work: ' + error.message.split('\n')[0] }));
      if (answer) stageScreen?.problemAnswer?.(entry, { id: value.id, ...answer });
      post();
      return;
    }
    if (item?.history && typeof value?.type === 'string' && value.type !== 'agentView/diff') {
      const answer = await historyRequest(value, historyHost(item, entry)).catch(error => ({ sessionId: value.sessionId, error: error.message }));
      if (answer) {
        stageScreen?.agentVersions?.(entry, answer);
        // Accept also clears the session's routine changes from the panel; Reject changes the files.
        if (value.type === 'agentView/historyAccept') await acceptSessions(item, [value.sessionId], now());
        if (['agentView/historyAccept', 'agentView/reject', 'agentView/undoReject'].includes(value.type)) post();
      }
    }
    if (value?.type === 'agentView/diff' && item?.history && COMMIT.test(value.a) && COMMIT.test(value.b)) await openDiff(item, value.a, value.b).catch(report);
    // The agent view opened: the code may have changed since it was last read.
    if (value?.type === 'agentView/mode' && value.open === true && item) item.watch.recheck?.(item.watch.sessions().slice(0, 6).map(session => session.id));
    if (value?.type === 'agentView/accept' && item) {
      await acceptSessions(item, Array.isArray(value.sessions) ? value.sessions : [], Number(value.at) || now(), value.sentence);
      post();
    }
  }

  function stopAll() {
    for (const item of watches.values()) { item.subscription.dispose(); item.watch.stop(); void show(item.folder).catch(report); }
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
    for (const [key, item] of watches) if (!keys.has(key) || item.mode !== settings.historyMode) { item.subscription.dispose(); item.watch.stop(); watches.delete(key); }
    for (const folder of folders()) {
      const key = folder.uri.toString();
      if (watches.has(key)) continue;
      try {
        let made;
        try { made = history?.(folder.uri.fsPath, settings.historyMode); } catch (error) { report(error); }
        const watch = new AgentWatch({ root: folder.uri.fsPath, agents: settings.agents, backfillDays: settings.backfillDays, log, ...(made?.observer ? { history: made.observer } : {}) });
        const subscription = watch.onEvent(event => {
          if (event.type !== 'events' || !event.backfill) post();
          for (const listener of listeners) listener(event, folder);
        });
        watches.set(key, { watch, subscription, folder, history: made?.history, mode: settings.historyMode });
        void watch.start().then(post, report);
      } catch (error) { report(error); }
    }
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
  context.subscriptions.push({ dispose() { disposed = true; clearTimeout(postTimer); stopAll(); listeners.clear(); } });
  if (api.workspace.registerTextDocumentContentProvider) context.subscriptions.push(api.workspace.registerTextDocumentContentProvider(SCHEME, {
    async provideTextDocumentContent(uri) {
      const query = new URLSearchParams(uri.query), root = query.get('root'), commit = query.get('commit');
      const store = [...watches.values()].find(candidate => candidate.folder.uri.fsPath === root)?.history;
      return store && COMMIT.test(commit || '') ? (await store.read(commit, uri.path.replace(/^\//, ''))) ?? '' : '';
    }
  }));
  // The Agent settings panel's history line: disk use, and Delete (the folder's own history,
  // even when agent logs are off now).
  const historyOf = entry => itemFor(entry)?.history || (entry?.root?.fsPath ? openHistory(entry.root.fsPath) : undefined);
  void sync().catch(report);

  return {
    sync,
    offer,
    active,
    watches,
    settings: () => settings,
    sessions: () => [...watches.values()].flatMap(item => item.watch.sessions()),
    fromMap,
    historyUsage: async entry => historyOf(entry)?.usage(),
    historyDelete: async entry => { await historyOf(entry)?.remove(); post(); },
    onEvent: listener => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; }
  };
}

module.exports = { createAgentWatch, readSettings, PROMPT, KEY };
