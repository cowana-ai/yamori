'use strict';
// Agent logs in the editor: on by default for trusted folders, said once per repo with "Never
// for this repo"; with the setting off nothing is read before the user agrees; nothing runs in
// Restricted Mode, one watch per folder, and nothing of its own on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgentWatch, PROMPT, NOTICE, KEY } = require('../src/agentwatch');

function fakeApi({ trusted = true, values = {}, answers = [], root = '/repo' } = {}) {
  const shown = [], commands = new Map(), executed = [], views = [];
  const state = new Map();
  const api = {
    workspace: {
      isTrusted: trusted,
      workspaceFolders: [{ uri: { scheme: 'file', fsPath: root, toString: () => `file://${root}` } }],
      getConfiguration: () => ({ get: key => values[key] }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
      onDidChangeWorkspaceFolders: () => ({ dispose() {} })
    },
    window: {
      showInformationMessage: async (message, ...items) => { shown.push({ message, items }); return answers.shift(); },
      createTreeView: (id, options) => { views.push({ id, options }); return { dispose() {} }; }
    },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (...args) => { executed.push(args); }
    }
  };
  const context = {
    subscriptions: [],
    workspaceState: { get: key => state.get(key), update: async (key, value) => { state.set(key, value); } }
  };
  return { api, context, shown, commands, executed, views, state };
}

// A stand-in AgentWatch that records what was built and started.
function fakeWatch() {
  const built = [];
  class AgentWatch {
    constructor(options) { this.options = options; this.started = false; built.push(this); }
    start() { this.started = true; return Promise.resolve(); }
    stop() { this.stopped = true; }
    onEvent() { return { dispose() {} }; }
    sessions() { return []; }
  }
  return { AgentWatch, built };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
// Waits for a condition (startup is async; the full suite runs slower than one file).
async function until(check, label, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(check(), label);
}
const close = context => { for (const item of context.subscriptions) item.dispose?.(); };

test('Restricted Mode: no question, no folder check, no watch', async () => {
  const { api, context, shown } = fakeApi({ trusted: false, values: { enabled: true } });
  const { AgentWatch, built } = fakeWatch();
  let checked = 0;
  const host = createAgentWatch(context, api, { AgentWatch, mayHaveLogs: () => { checked++; return true; }, available: () => true });
  await host.sync();
  await settle();
  assert.equal(checked, 0);
  assert.deepEqual(shown, []);
  assert.equal(built.length, 0);
  assert.equal(host.active(), false);
  close(context);
});

test('the question: asked once when this repo may have logs; Not now builds nothing and waits a week', async () => {
  const { api, context, shown, state } = fakeApi({ answers: ['Not now'], values: { enabled: false } });
  const { AgentWatch, built } = fakeWatch();
  let now = 1_000_000;
  const host = createAgentWatch(context, api, { AgentWatch, mayHaveLogs: () => true, available: () => true, now: () => now });
  await settle();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].message, PROMPT);
  assert.deepEqual(shown[0].items, ['Turn on', 'Not now', 'Never for this repo']);
  assert.equal(built.length, 0);
  assert.equal(state.get(KEY).value, 'later');
  await host.sync();
  assert.equal(shown.length, 1, 'not asked again this week');
  now += 8 * 24 * 3600_000;
  api.window.showInformationMessage = async (message, ...items) => { shown.push({ message, items }); };
  await host.sync();
  assert.equal(shown.length, 2, 'asked again after a week');
  close(context);
});

test('no question when nothing suggests this repo has agent logs', async () => {
  const { api, context, shown } = fakeApi();
  const { AgentWatch } = fakeWatch();
  createAgentWatch(context, api, { AgentWatch, mayHaveLogs: () => false, available: () => true });
  await settle();
  assert.deepEqual(shown, []);
  close(context);
});

test('Turn on: one watch per folder, started; Never for this repo: never asked again', async () => {
  const on = fakeApi({ answers: ['Turn on'], values: { enabled: false } });
  const watch = fakeWatch();
  const host = createAgentWatch(on.context, on.api, { AgentWatch: watch.AgentWatch, mayHaveLogs: () => true, available: () => true });
  await settle();
  assert.equal(on.state.get(KEY).value, 'on');
  assert.equal(watch.built.length, 1);
  assert.equal(watch.built[0].options.root, '/repo');
  assert.deepEqual(watch.built[0].options.agents, ['claude', 'codex']);
  assert.equal(watch.built[0].options.backfillDays, 7);
  assert.equal(watch.built[0].started, true);
  assert.equal(host.active(), true);
  // It adds no view, command or context key of its own.
  assert.deepEqual([on.views, [...on.commands.keys()], on.executed], [[], [], []]);
  close(on.context);
  assert.equal(watch.built[0].stopped, true, 'closing the window stops it');

  const never = fakeApi({ answers: ['Never for this repo'], values: { enabled: true } });
  never.state.set(KEY, { value: 'noticed', at: 0 });
  const other = fakeWatch();
  const second = createAgentWatch(never.context, never.api, { AgentWatch: other.AgentWatch, mayHaveLogs: () => true, available: () => true });
  await settle();
  // The setting says on and this repo was told already: no question, no notice, it runs.
  assert.equal(never.shown.length, 0);
  assert.equal(other.built.length, 1);
  // A repo marked never stays off even with the setting on.
  never.state.set(KEY, { value: 'never', at: 0 });
  await second.sync();
  assert.equal(second.active(), false);
  assert.equal(other.built[0].stopped, true);
  close(never.context);
});

test('on by default: a trusted repo is read at once and told once, with Never for this repo; the setting off stops it', async () => {
  // Before, nothing was read until "Turn on"; now the setting is on unless you turn it off.
  const first = fakeApi({ answers: ['OK'] });
  const watch = fakeWatch();
  const host = createAgentWatch(first.context, first.api, { AgentWatch: watch.AgentWatch, mayHaveLogs: () => true, available: () => true });
  await until(() => first.shown.length === 1, 'told once');
  assert.equal(watch.built.length, 1);
  assert.equal(watch.built[0].started, true, 'read at once, not after an answer');
  assert.deepEqual(first.shown[0], { message: NOTICE, items: ['OK', 'Never for this repo'] });
  assert.equal(first.state.get(KEY).value, 'noticed');
  await host.sync();
  await settle();
  assert.equal(first.shown.length, 1, 'not told again');
  assert.equal(host.active(), true);
  // The setting turned off: it stops, even for a repo that was told (and asks per repo again).
  first.api.workspace.getConfiguration = () => ({ get: key => ({ enabled: false })[key] });
  await host.sync();
  await settle();
  assert.equal(host.active(), false);
  assert.equal(watch.built[0].stopped, true);
  close(first.context);

  // Never for this repo, from the notice: stored, and the watch stops.
  const never = fakeApi({ answers: ['Never for this repo'] });
  const other = fakeWatch();
  const second = createAgentWatch(never.context, never.api, { AgentWatch: other.AgentWatch, mayHaveLogs: () => true, available: () => true });
  await until(() => never.state.get(KEY)?.value === 'never', 'never stored');
  await until(() => other.built[0]?.stopped === true, 'stopped');
  assert.equal(second.active(), false);
  await second.sync();
  await settle();
  assert.equal(never.shown.length, 1, 'not asked or told again');
  close(never.context);

  // Nothing suggests logs for this repo: it runs, and says nothing.
  const quiet = fakeApi({});
  const third = fakeWatch();
  createAgentWatch(quiet.context, quiet.api, { AgentWatch: third.AgentWatch, mayHaveLogs: () => false, available: () => true });
  await settle();
  assert.deepEqual([quiet.shown.length, third.built.length], [0, 1]);
  close(quiet.context);
});

// Windows can hold a just-closed database a moment longer than the retries wait: then the folder
// goes in the background (as core's test helper does); a leftover temp folder fails no test.
function removeTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error?.code)) throw error;
    fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
  }
}

test('nothing is read before the user agrees: the real check and the real watch, with file reads counted', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-aw-ext-'));
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  const logs = path.join(base, 'logs');
  const project = path.join(logs, 'claude', 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(project, { recursive: true });
  const record = { type: 'user', sessionId: 'e1', cwd: root, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: 'add a refund test' } };
  fs.writeFileSync(path.join(project, 'e1.jsonl'), `${JSON.stringify(record)}\n`);
  const saved = process.env.YAMORI_AGENT_LOG_DIR;
  process.env.YAMORI_AGENT_LOG_DIR = logs;
  const opened = [];
  const fsp = require('node:fs/promises');
  const originals = { open: fsp.open, readFile: fsp.readFile, openSync: fs.openSync, readFileSync: fs.readFileSync, createReadStream: fs.createReadStream };
  const spy = (name, target) => (file, ...rest) => {
    if (String(file).startsWith(logs)) opened.push([name, String(file)]);
    return originals[name].call(target, file, ...rest);
  };
  fsp.open = spy('open', fsp); fsp.readFile = spy('readFile', fsp);
  fs.openSync = spy('openSync', fs); fs.readFileSync = spy('readFileSync', fs); fs.createReadStream = spy('createReadStream', fs);
  try {
    const dismissed = fakeApi({ root, answers: [undefined], values: { enabled: false } });
    createAgentWatch(dismissed.context, dismissed.api, {});
    await settle();
    assert.equal(dismissed.shown.length, 1, 'asked, because the folder for this repo exists');
    assert.deepEqual(opened, [], 'no log opened before an answer');
    close(dismissed.context);

    const agreed = fakeApi({ root, answers: ['Turn on'], values: { enabled: false } });
    const host = createAgentWatch(agreed.context, agreed.api, {});
    for (let i = 0; i < 200 && !host.sessions()[0]?.title; i++) await settle();
    assert.ok(opened.length > 0, 'logs are read after Turn on');
    assert.deepEqual(host.sessions().map(session => [session.id, session.title]), [['e1', 'add a refund test']]);
    close(agreed.context);
  } finally {
    Object.assign(fsp, { open: originals.open, readFile: originals.readFile });
    Object.assign(fs, { openSync: originals.openSync, readFileSync: originals.readFileSync, createReadStream: originals.createReadStream });
    if (saved === undefined) delete process.env.YAMORI_AGENT_LOG_DIR; else process.env.YAMORI_AGENT_LOG_DIR = saved;
    removeTemp(base);
  }
});

test('Never for this repo from the question: stored, nothing built, and the question not asked again', async () => {
  const { api, context, shown, state } = fakeApi({ answers: ['Never for this repo'], values: { enabled: false } });
  const { AgentWatch, built } = fakeWatch();
  const host = createAgentWatch(context, api, { AgentWatch, mayHaveLogs: () => true, available: () => true });
  await settle();
  assert.equal(state.get(KEY).value, 'never');
  await host.sync();
  assert.equal(shown.length, 1);
  assert.equal(built.length, 0);
  close(context);
});

test('the map: each folder gets the agent view; Accept is kept per folder and shown again; Copy copies; off clears it', async () => {
  const { api, context, state } = fakeApi({ answers: ['Turn on'] });
  const copied = [];
  api.env = { clipboard: { writeText: async text => { copied.push(text); } } };
  const { AgentWatch } = fakeWatch();
  const shown = [];
  const host = createAgentWatch(context, api, {
    AgentWatch, mayHaveLogs: () => true, available: () => true,
    stageScreen: { agents: (entry, screen) => shown.push({ root: entry.root.fsPath, screen }) },
    stageSupport: { entryFor: async uri => ({ root: { fsPath: uri.fsPath } }) },
    screen: (_watch, accepted) => ({ sessions: [{ id: 's' }], accepted })
  });
  await until(() => shown.length >= 1, 'shown once the logs are read');
  assert.equal(shown[0].root, '/repo');
  await host.fromMap({ root: { fsPath: '/repo' } }, { type: 'agentView/accept', sessions: ['s'], at: 7 });
  await until(() => shown.at(-1).screen.accepted?.sessions?.s === 7, 'shown again with the acceptance');
  assert.deepEqual(state.get('agentView.accepted'), { 'file:///repo': { sessions: { s: 7 }, sentences: [] } });
  await host.fromMap({ root: { fsPath: '/repo' } }, { type: 'agentView/copy', text: 'Put it back to 30.' });
  assert.deepEqual(copied, ['Put it back to 30.']);
  state.set(KEY, { value: 'never', at: 0 });
  await host.sync();
  await until(() => shown.at(-1).screen.sessions.length === 0, 'cleared when it stops');
  close(context);
});

test('Yamori history: versions for the map, the full diff in VS Code\'s multi-file diff, snapshot files read-only, disk use and Delete', async () => {
  const { api, context, executed } = fakeApi({ answers: ['Turn on'] });
  let provider;
  api.workspace.registerTextDocumentContentProvider = (scheme, value) => { provider = { scheme, value }; return { dispose() {} }; };
  api.Uri = { from: parts => ({ ...parts, toString: () => `${parts.scheme}:${parts.path}?${parts.query}` }), file: fsPath => ({ scheme: 'file', fsPath }) };
  const A = 'a'.repeat(40), B = 'b'.repeat(40);
  const store = {
    removed: false,
    open: async () => {},
    journal: () => [{ session: 's', agent: 'claude', turn: 0, commit: A }, { session: 's', agent: 'claude', turn: 1, commit: B }],
    changes: async () => [{ file: 'src/billing/plans.ts' }, { file: 'src/checkout/checkout.ts' }],
    read: async (commit, file) => `${commit.slice(0, 1)}:${file}`,
    usage: async () => ({ bytes: 10, snapshots: 2 }),
    remove: async () => { store.removed = true; },
  };
  const { AgentWatch } = fakeWatch();
  const views = [], asked = [], terminals = [];
  api.window.createTerminal = options => { const terminal = { options, sent: [], shown: false, show() { this.shown = true; }, sendText(text) { this.sent.push(text); } }; terminals.push(terminal); return terminal; };
  const host = createAgentWatch(context, api, {
    AgentWatch, mayHaveLogs: () => true, available: () => true,
    history: () => ({ history: store, observer: { observe() {} } }),
    historyRequest: async (value, from) => {
      asked.push({ value, from });
      if (value.type === 'agentView/redo') from.terminal('/home/worktrees/ledgerly/claude-bbbbbbb', "claude 'Redo this from here.'", 'Redo · Claude Code from bbbbbbb');
      return { sessionId: value.sessionId, versions: [{ id: 'aaaaaaa' }, { id: 'bbbbbbb' }] };
    },
    stageScreen: { agents: () => {}, stepMap: () => ({ steps: () => [] }), agentVersions: (entry, view) => views.push(view) },
    stageSupport: { entryFor: async uri => ({ root: { fsPath: uri.fsPath } }) },
    screen: () => ({ sessions: [{ id: 's' }] })
  });
  await until(() => host.watches.size === 1, 'watching');
  const entry = { root: { fsPath: '/repo' } };
  await host.fromMap(entry, { type: 'agentView/versions', sessionId: 's' });
  assert.deepEqual(views, [{ sessionId: 's', versions: [{ id: 'aaaaaaa' }, { id: 'bbbbbbb' }] }]);
  assert.equal(asked[0].from.history, store, 'core answers from this folder\'s history');
  assert.equal(typeof asked[0].from.map().steps, 'function', 'and the map\'s steps');
  // Redo: the agent starts in a VS Code terminal in its copy, the reply typed in.
  await host.fromMap(entry, { type: 'agentView/redo', sessionId: 's', commit: B, reply: 'Redo this from here.' });
  assert.deepEqual(terminals.map(terminal => [terminal.options, terminal.sent, terminal.shown]), [[{ name: 'Redo · Claude Code from bbbbbbb', cwd: '/home/worktrees/ledgerly/claude-bbbbbbb' }, ["claude 'Redo this from here.'"], true]]);
  // Accept also clears the session's routine changes from the panel.
  await host.fromMap(entry, { type: 'agentView/historyAccept', sessionId: 's' });
  assert.ok(typeof context.workspaceState.get('agentView.accepted')['file:///repo'].sessions.s === 'number');
  await host.fromMap(entry, { type: 'agentView/diff', a: A, b: B });
  const [command, title, resources] = executed.at(-1);
  assert.equal(command, 'vscode.changes');
  assert.equal(title, 'Yamori history: aaaaaaa ↔ bbbbbbb');
  assert.deepEqual(resources.map(([file, left, right]) => [file.fsPath, left.path, right.path]), [
    [path.join('/repo', 'src/billing/plans.ts'), '/src/billing/plans.ts', '/src/billing/plans.ts'],
    [path.join('/repo', 'src/checkout/checkout.ts'), '/src/checkout/checkout.ts', '/src/checkout/checkout.ts'],
  ]);
  // The diff's two sides come from the snapshots, read-only.
  assert.equal(provider.scheme, 'yamori-history');
  assert.equal(await provider.value.provideTextDocumentContent(resources[0][1]), 'a:src/billing/plans.ts');
  assert.equal(await provider.value.provideTextDocumentContent({ path: '/x', query: 'root=%2Frepo&commit=nothex' }), '');
  // Anything that is not a full commit id is ignored.
  const count = executed.length;
  await host.fromMap(entry, { type: 'agentView/diff', a: 'HEAD', b: B });
  assert.equal(executed.length, count);
  assert.deepEqual(await host.historyUsage(entry), { bytes: 10, snapshots: 2 });
  await host.historyDelete(entry);
  assert.equal(store.removed, true);
  close(context);
});

test('Yamori history: the mode setting reaches each folder\'s history, a change restarts it, and retention runs once per window', async () => {
  const values = { historyMode: 'fast' };
  const { api, context } = fakeApi({ answers: ['Turn on'], values });
  const made = [], swept = [];
  const store = mode => ({
    mode,
    open: async () => {},
    journal: () => [],
    maybeGc: async options => { swept.push({ mode, options }); },
  });
  const { AgentWatch, built } = fakeWatch();
  const host = createAgentWatch(context, api, {
    AgentWatch, mayHaveLogs: () => true, available: () => true,
    history: (root, mode) => { made.push([root, mode]); return { history: store(mode), observer: { observe() {} } }; },
    boundaries: (from, map, events) => ({ from, map, events }),
    stageScreen: { agents: () => {}, stepMap: () => 'steps' },
    stageSupport: { entryFor: async uri => ({ root: { fsPath: uri.fsPath } }) },
    screen: () => ({ sessions: [{ id: 's' }] })
  });
  await until(() => host.watches.size === 1, 'watching');
  assert.deepEqual(made, [['/repo', 'fast']]);
  await until(() => swept.length === 1, 'retention ran');
  assert.equal(swept[0].mode, 'fast');
  assert.equal(swept[0].options.boundaries.map, 'steps', 'retention follows the map\'s versions');
  assert.equal(typeof swept[0].options.boundaries.events, 'function');
  // Shown again: no second run in this window.
  host.fromMap({ root: { fsPath: '/repo' } }, { type: 'agentView/mode', open: true });
  await settle();
  assert.equal(swept.length, 1);
  // Back to the shadow repo: the folder's watch starts again with it.
  values.historyMode = 'shadow';
  await host.sync();
  assert.deepEqual(made, [['/repo', 'fast'], ['/repo', 'shadow']]);
  assert.equal(built[0].stopped, true);
  assert.equal(host.watches.size, 1);
  close(context);
});

test('U3: the map gets the problems with the data; Send reaches the live session only through Yamori\'s own terminal (one line), else a VS Code terminal; nothing is sent in Restricted Mode; Dismiss is passed on', async () => {
  const { api, context } = fakeApi({ answers: ['Turn on'] });
  const terminals = [];
  api.window.createTerminal = options => { const terminal = { options, sent: [], show() {}, sendText(text) { terminal.sent.push(text); } }; terminals.push(terminal); return terminal; };
  const { AgentWatch } = fakeWatch();
  const shown = [], answers = [], requests = [], typed = [];
  let ctxSeen;
  const host = createAgentWatch(context, api, {
    AgentWatch, mayHaveLogs: () => true, available: () => true,
    stageScreen: { agents: (_entry, screen) => shown.push(screen), problemAnswer: (_entry, answer) => answers.push(answer), stepMap: () => undefined },
    stageSupport: { entryFor: async uri => ({ root: { fsPath: uri.fsPath } }) },
    screen: () => ({ sessions: [{ id: 'c1' }] }),
    problems: async ctx => { ctxSeen = ctx; return [{ id: 'p1', sentence: 'Claude Code said it would add a refund test, and didn’t.' }]; },
    problemRequest: async (value, ctx) => { requests.push(value); ctxSeen = ctx; return value.type === 'agentView/problemSend' ? { ok: true, how: 'live', notice: 'Sent to Claude Code, into the live session.' } : { ok: true }; },
    rulesFor: (root, trusted) => ({ root, trusted, read: () => ({ ok: true, rules: [] }) }),
    findAgentCLI: async agent => (agent === 'claude' ? { path: '/usr/local/bin/claude' } : undefined),
    liveAgent: { id: () => 'c1', type: async (_entry, text) => { typed.push(text); return true; } },
  });
  await until(() => shown.some(screen => screen.problems?.length === 1), 'the problems ride along with the agent data');
  assert.equal(ctxSeen.root, '/repo');
  assert.equal(ctxSeen.rules.trusted(), true, 'the rules get the folder\'s trust as a check, as AgentRules reads it');
  assert.equal(ctxSeen.reach.live('c1'), true, 'the session Yamori\'s terminal runs');
  assert.equal(ctxSeen.reach.live('other'), false);
  assert.equal(await ctxSeen.reach.cli('claude'), '/usr/local/bin/claude');
  assert.equal(await ctxSeen.reach.cli('codex'), undefined);
  assert.equal(ctxSeen.reach.terminal, true);
  assert.equal(await ctxSeen.reach.typeInto('c1', 'Add the test.\n\nOur rules here: Use pytest, not unittest.'), true);
  assert.deepEqual(typed, ['Add the test. Our rules here: Use pytest, not unittest.'], 'one line: a newline would send the first part alone');
  ctxSeen.terminal('/repo', "'/usr/local/bin/claude' --resume c1 'Add it.'", 'Claude Code · c1');
  assert.deepEqual([terminals[0].options, terminals[0].sent], [{ name: 'Claude Code · c1', cwd: '/repo' }, ["'/usr/local/bin/claude' --resume c1 'Add it.'"]]);
  const entry = { root: { fsPath: '/repo' } };
  await host.fromMap(entry, { type: 'agentView/problemSend', id: 'p1', text: 'Add the test.' });
  assert.deepEqual(answers.at(-1), { id: 'p1', ok: true, how: 'live', notice: 'Sent to Claude Code, into the live session.' });
  await host.fromMap(entry, { type: 'agentView/problemDismiss', id: 'p1' });
  assert.deepEqual(requests.map(request => request.type), ['agentView/problemSend', 'agentView/problemDismiss']);
  // Restricted Mode: Send is not passed on; it says why.
  api.workspace.isTrusted = false;
  await host.fromMap(entry, { type: 'agentView/problemSend', id: 'p1', text: 'Add the test.' });
  assert.equal(requests.length, 2, 'nothing sent');
  assert.match(answers.at(-1).notice, /^Trust this workspace to send to an agent/);
  close(context);
});

test('U4: the rules requests go to core with this folder and its trust; the view and the answer come back to the map; a write posts the panel again (the suggestion follows); nothing needs agent logs on', async () => {
  const { api, context } = fakeApi({ answers: ['Not now'] });
  const posted = [], seen = [];
  let shown = 0;
  const host = createAgentWatch(context, api, {
    mayHaveLogs: () => false, available: () => true,
    stageScreen: { agents: () => { shown++; }, rulesPost: (_entry, payload) => posted.push(payload), stepMap: () => ({ files: () => [], partsOf: () => [], partName: id => id }) },
    rulesRequest: async (value, rulesHost) => { seen.push({ type: value.type, root: rulesHost.root, trusted: rulesHost.trusted(), map: !!rulesHost.map }); return { ok: true, type: value.type, notice: 'Added to AGENTS.md.', undo: 'u1', view: { ok: true, trusted: rulesHost.trusted(), rules: [] } }; },
  });
  const entry = { root: { fsPath: '/repo' } };
  await host.fromMap(entry, { type: 'agentView/rules' });
  await host.fromMap(entry, { type: 'agentView/ruleAdd', text: 'Use date-fns, not moment.js.', scope: 'repo' });
  assert.deepEqual(seen, [{ type: 'agentView/rules', root: '/repo', trusted: true, map: true }, { type: 'agentView/ruleAdd', root: '/repo', trusted: true, map: true }]);
  assert.deepEqual(posted[1], { view: { ok: true, trusted: true, rules: [] }, answer: { ok: true, type: 'agentView/ruleAdd', notice: 'Added to AGENTS.md.', undo: 'u1', view: undefined } });
  api.workspace.isTrusted = false;
  await host.fromMap(entry, { type: 'agentView/ruleEdit', id: 'a1b2', text: 'x' });
  assert.equal(seen.at(-1).trusted, false, 'Restricted Mode reaches the writer, which refuses');
  assert.equal(shown, 0, 'no agent logs were read');
  close(context);
});

test('kept behaviours go to the local agent\'s backlog; concerns the latest commits may have settled go to the local agent; with none running, to the map\'s AI CLI (not in Restricted Mode)', async () => {
  const { api, context } = fakeApi({ answers: ['Turn on'] });
  const { AgentWatch } = fakeWatch();
  let ctxSeen, local = true;
  const handed = [], fallback = [], drained = [];
  createAgentWatch(context, api, {
    AgentWatch, mayHaveLogs: () => true, available: () => true,
    stageScreen: { agents: () => {}, askModel: async () => '{}', stepMap: () => undefined },
    stageSupport: { entryFor: async uri => ({ root: { fsPath: uri.fsPath } }) },
    screen: () => ({ sessions: [{ id: 'c1' }] }),
    problems: async ctx => { ctxSeen = ctx; return []; },
    rulesFor: () => ({ read: () => ({ ok: true, rules: [] }) }),
    localAgent: { settle: (entry, concerns) => { handed.push({ root: entry.root.fsPath, concerns }); return local; }, running: () => local, enrich: (entry, done) => { drained.push(entry.root.fsPath); done(); } },
    settle: { settleWith: async (input, concerns) => { fallback.push({ root: input.root, concerns }); }, settleWithModel: async () => ({ verdict: 'unsure', why: '' }) },
  });
  await until(() => !!ctxSeen, 'the panel asked for problems');
  // Behaviours you kept: the local agent's backlog (it says whether one runs here).
  assert.equal(ctxSeen.localAgent, true);
  ctxSeen.enrich();
  assert.deepEqual(drained, ['/repo']);
  ctxSeen.settle([{ id: 'p1' }]);
  assert.deepEqual([handed.length, fallback.length], [1, 0], 'the local agent took it');
  local = false;
  ctxSeen.settle([{ id: 'p1' }]);
  assert.deepEqual(fallback, [{ root: '/repo', concerns: [{ id: 'p1' }] }], 'no local agent: the AI CLI');
  api.workspace.isTrusted = false;
  ctxSeen.settle([{ id: 'p1' }]);
  assert.equal(fallback.length, 1, 'Restricted Mode: no model');
  close(context);
});
