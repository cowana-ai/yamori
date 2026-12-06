#!/usr/bin/env node
// Yamori's Your System map in a browser, for any project folder, run from this checkout's code.
//
//   node map-host.mjs [folder] [--port 4820] [--theme dark|light|hc] [--editor code|cursor] [--cache <dir>] [--agents] [--new]
// One host per project folder: a second start for a folder already open prints that host's
// address and exits (--new starts another anyway).
//
// --agents reads this machine's Claude Code and Codex session logs for the folder (as Turn
// on does in VS Code; YAMORI_AGENT_LOG_DIR points it at other logs) and shows their work on
// the map. While its agents panel is open, your Claude Code CLI puts each session in plain words.
//
// It uses the same data as Yamori in VS Code for that folder: the map in
// <folder>/.yamori/yamori.db, and pseudocode, notes and plans in VS Code's Yamori cache
// (or ~/.yamori/cache when VS Code has nothing for the folder). It never edits your source
// files. Model calls go through your Claude Code CLI, as in VS Code: only when you click
// Describe, Update or ask for a plan step's pseudocode, and the background map updates
// after a change. The page is served on this machine only (127.0.0.1).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const coreReq = createRequire(path.join(checkout, 'packages/core/package.json'));
const vsReq = createRequire(path.join(checkout, 'packages/vscode/package.json'));

// --- arguments ---
const args = { port: 4820, theme: 'dark' };
const rest = process.argv.slice(2);
for (let index = 0; index < rest.length; index++) {
  const arg = rest[index];
  if (arg === '-h' || arg === '--help') {
    console.log(
      'node map-host.mjs [folder] [--port 4820] [--theme dark|light|hc] [--editor code|cursor] [--cache <dir>] [--agents] [--new]',
    );
    process.exit(0);
  } else if (arg === '--agents') args.agents = true;
  else if (arg === '--new') args.new = true;
  else if (arg.startsWith('--')) args[arg.slice(2)] = rest[++index];
  else args.folder = arg;
}
let root;
try {
  root = fs.realpathSync(path.resolve(args.folder || process.cwd()));
  if (!fs.statSync(root).isDirectory()) throw new Error();
} catch {
  console.error(`yamori map: ${args.folder || process.cwd()} is not a folder.`);
  process.exit(1);
}
// One Yamori per project: this folder may be open already.
const single = coreReq('./src/host/single.ts');
if (!args.new) {
  const other = await single.runningHost(root);
  if (other) {
    console.log(
      `Yamori is already open for ${path.basename(root)}: ${other.url} (pid ${other.pid}). Use that one, or pass --new for another.`,
    );
    process.exit(0);
  }
}

// Started by `yamori serve`: stop when it stops (its channel closes, even when killed).
if (process.send) process.on('disconnect', () => process.exit(0));

const project = coreReq('./src/project/graph.cjs');
const engine = coreReq('./src/engine/engine.cjs');
const { createStages } = coreReq('./src/stages/controller.ts');
const { saveWalkthrough } = coreReq('./src/stages/walkthrough.ts');
const { createRegistry } = coreReq('./src/provider/registry.ts');
const { configuredPath } = coreReq('./src/provider/locate.ts');

// --- where the folder's pseudocode, notes and plans are ---
const vscodeCache = (() => {
  const user =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Application Support/Code/User')
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Code/User')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Code/User');
  return path.join(user, 'globalStorage/cowana-ai.yamori/cache');
})();
const cliCache = path.join(process.env.YAMORI_HOME || path.join(os.homedir(), '.yamori'), 'cache');
// A folder Yamori already knows (or the project it sits in), else a new store in
// ~/.yamori/cache, where your agents' Yamori MCP server looks. A whole disk or home folder
// opened once by mistake is never taken as the project.
const tooWide = (dir) =>
  dir === path.parse(dir).root || dir === os.homedir() || os.homedir().startsWith(dir + path.sep);
async function pickStore() {
  const caches = args.cache ? [path.resolve(args.cache)] : [vscodeCache, cliCache];
  for (const cacheRoot of caches) {
    const found = await project.locateProject(root, cacheRoot).catch(() => undefined);
    if (found?.known && !tooWide(found.root)) return { cacheRoot, root: found.root, dir: found.dir, known: true };
  }
  const cacheRoot = caches.at(-1);
  return { cacheRoot, root, dir: await project.storeDirFor(cacheRoot, root), known: false };
}
const store = await pickStore();
root = store.root;
const readStore = (name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(store.dir, `${name}.json`), 'utf8'));
  } catch {
    return undefined;
  }
};

console.log(`Scanning ${root} …`);
const graph = await project.scanFolder(root, readStore('graph'), new project.Indexer());
const entry = {
  root: { fsPath: root, toString: () => `file://${root}` },
  graph,
  notes: readStore('notes') || { files: {} },
  explanations: readStore('explanations') || {},
  plans: readStore('plan'),
};
const remember = async () => {
  if (store.known) return;
  store.known = true;
  await project.recordStore(store.cacheRoot, root, store.dir, `file://${root}`).catch(() => {});
};

// --- the page talks to the map through these, as the VS Code panel does ---
const clients = new Set();
const broadcast = (message) => {
  for (const res of clients) res.write(`data: ${JSON.stringify(message)}\n\n`);
};
const notice = (text) => broadcast({ type: '__host', text });
const git = (...argv) =>
  new Promise((resolve) => execFile('git', ['-C', root, ...argv], (error, out) => resolve(error ? '' : out.trim())));
const claude = async () => {
  const found = await engine.findCLI('claude');
  return typeof found === 'string' ? found : found?.path || 'claude';
};
// Plan edits go to the store file under its lock, on its latest copy.
async function changePlan(change) {
  await remember();
  const next = await project.updateStoreFile(store.dir, 'plan', (current) => change(structuredClone(current || {})));
  if (next !== undefined) entry.plans = next;
  screen.planChanged(entry);
}
const walkthroughProviders = createRegistry({ root });
// A browser does not have an editor API. Use a VS Code-compatible launcher
// from PATH or its standard installation, unless the host named a command.
function editorCommand() {
  const choices = args.editor ? [args.editor] : ['code', 'cursor', 'codium'];
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const apps = { code: 'Visual Studio Code', cursor: 'Cursor', codium: 'VSCodium' };
  for (const command of choices) {
    const withPath = path.isAbsolute(command) || command.includes('/') || command.includes(path.sep);
    const executable = process.platform === 'win32' && !/\.exe$/i.test(command) ? command + '.exe' : command;
    const standalone = withPath ? [path.resolve(command)] : pathDirs.map((dir) => path.join(dir, executable));
    const name = apps[command];
    if (name && process.platform === 'darwin') {
      for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) {
        standalone.push(path.join(dir, name + '.app', 'Contents', 'Resources', 'app', 'bin', command));
      }
    }
    if (name && process.platform === 'win32') {
      for (const dir of [
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
        process.env.ProgramFiles,
      ].filter(Boolean)) {
        const exe = command === 'code' ? 'Code.exe' : name + '.exe';
        standalone.push(path.join(dir, name === 'Visual Studio Code' ? 'Microsoft VS Code' : name, exe));
      }
    }
    for (const binary of standalone) {
      try {
        fs.accessSync(binary, fs.constants.X_OK);
        if (fs.statSync(binary).isFile()) return binary;
      } catch {
        /* Try the next standard installation. */
      }
    }
  }
  throw new Error(
    args.editor
      ? `Couldn’t find the editor command “${args.editor}”.`
      : 'No code editor was found. Start the map with --editor and the path to your editor command.',
  );
}
async function revealSource(file, line, isReferenceAsset = false) {
  const absolute = await fs.promises.realpath(path.resolve(root, file));
  const rel = path.relative(root, absolute);
  if (
    !rel ||
    rel === '..' ||
    rel.startsWith('..' + path.sep) ||
    path.isAbsolute(rel) ||
    (!isReferenceAsset && !entry.graph.files[file])
  )
    throw new Error('That source file is outside the current map.');
  const binary = editorCommand();
  await new Promise((resolve, reject) =>
    execFile(binary, ['--goto', `${absolute}:${Number(line) || 1}`], { timeout: 12000, windowsHide: true }, (error) => {
      if (error) reject(new Error('The editor couldn’t open this file. Check that the editor command can launch.'));
      else resolve();
    }),
  );
}
const map = {
  entryFor: async () => entry,
  entryForFile: async () => entry,
  rootFor: () => root,
  relative: (_e, uri) => path.relative(root, uri.fsPath).split(path.sep).join('/'),
  ensureGraph: async (value) => value,
  rescanFiles: async (value) => {
    value.graph = await project.scanFolder(root, value.graph, new project.Indexer());
    return value;
  },
  readSource: async (_e, rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
  readConnectionsSource: async (_e, rel) => project.readInside(root, rel),
  fileUri: (_e, rel) => ({ scheme: 'file', fsPath: path.join(root, rel) }),
  isDirty: () => false,
  gitHead: async () => (await git('rev-parse', 'HEAD')) || undefined,
  // A file at a commit (undefined when it is not there), and whether one commit came before another.
  readAtCommit: (_e, sha, rel) =>
    new Promise((resolve) =>
      execFile('git', ['-C', root, 'show', `${sha}:${rel}`], { maxBuffer: 8 * 1024 * 1024 }, (error, out) =>
        resolve(error ? undefined : out),
      ),
    ),
  isAncestor: (_e, older, newer) =>
    new Promise((resolve) =>
      execFile('git', ['-C', root, 'merge-base', '--is-ancestor', older, newer], (error) => resolve(!error)),
    ),
  reveal: (_e, file, line) => revealSource(file, line),
  openReferenceAsset: (_e, file) => revealSource(file, 1, true),
  openDiff: async () => notice('Diffs open in VS Code.'),
  openProposed: async () => notice('Proposed code opens in VS Code.'),
  canApplySteer: false,
  writeSource: async () => {
    throw new Error('This browser map does not edit files. Apply the change in VS Code or with your agent.');
  },
  showStages: async () => {},
  openPlan: async () => notice('The Plan tab is in VS Code.'),
  openFlow: async (_e, rel) => {
    void describe(rel);
  },
  agentProviderPath: (provider) => configuredPath(provider).path,
  editorWatcherOnly: true,
  // The browser may use an isolated map store. Report the editor's default model store.
  localAgentHome: path.join(os.homedir(), '.yamori'),
  localAgentConfigFile: path.join(os.homedir(), '.yamori', 'config.json'),
  walkthroughConnection: async (tier, { inspect = false } = {}) => {
    const { config, provider } = await walkthroughProviders.resolve();
    const status = await provider.status();
    if (!status.loggedIn && !inspect) throw new Error(`Sign in to ${provider.displayName}, then try again.`);
    const main = { ...config, cliPath: status.path || '' };
    const fast = tier === 'cheap' ? await engine.fastModel(config.provider, main.cliPath, 'auto') : undefined;
    return { ...main, ...fast };
  },
  saveWalkthrough: async (_entry, rel, walkthrough, ms) => {
    await remember();
    entry.explanations = await saveWalkthrough(store.dir, rel, walkthrough);
    note('described step', rel, walkthrough.title, `${ms} ms`);
  },
  connection: async (tier) => {
    const main = { provider: 'claude', cliPath: await claude(), model: '' };
    if (tier === 'main') return main;
    return { ...main, ...((await engine.fastModel('claude', main.cliPath, 'auto').catch(() => undefined)) || {}) };
  },
  requestStructured: async (options) => engine.requestStructured(options),
  // Background pseudocode updates, saved with block hashes as the extension saves them.
  saveExplanation: async (_e, rel, view) => {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    const sections = view.sections.map(({ title, startLine, endLine, pseudocode, lineMap }) => ({
      title,
      startLine,
      endLine,
      pseudocode,
      ...(lineMap ? { lineMap } : {}),
    }));
    const logic = {
      title: view.title,
      summary: view.summary,
      sections: project.stampSections(text, sections),
      hash: engine.hash(text),
      savedAt: Date.now(),
      author: { kind: 'yamori' },
    };
    await saveLogic(rel, logic);
  },
  planNote: async (_e, id, note) =>
    changePlan((plans) => {
      const step = plans.current?.steps?.find((item) => item.id === id);
      if (!step) return undefined;
      step.note = note;
      plans.current.updatedAt = Date.now();
      return plans;
    }),
  planDetail: async (_e, id) => {
    void planDetail(id);
  },
  // As the panel's Delete plan: gone for good, and an agent's plan is not picked up again.
  planDelete: async (_e, id) =>
    changePlan((plans) => {
      const plan = plans.current;
      if (!plan || (id && plan.id !== id)) return undefined;
      const known = plan.native?.hash
        ? [...new Set([...(plans.agentPlans || []), plan.native.hash])].slice(-20)
        : plans.agentPlans;
      return {
        ...plans,
        current: undefined,
        history: (plans.history || []).filter((item) => item?.id !== plan.id),
        ...(known ? { agentPlans: known } : {}),
      };
    }),
  noteView() {},
  openAgentSession() {},
  agentSessionAlive: () => false,
  chatInTerminal: () => false,
};
async function saveLogic(rel, logic) {
  await remember();
  const all = await project.updateStoreFile(store.dir, 'explanations', (current) => ({
    ...current,
    [rel]: { ...(current[rel] || {}), logic },
  }));
  entry.explanations = { ...entry.explanations, [rel]: all[rel] };
  screen.explained(entry, rel);
}

// What happened to each request, so a slow or failed one can be looked at later:
// ~/.yamori/logs/map-host.log (and this terminal).
const logFile = path.join(process.env.YAMORI_HOME || path.join(os.homedir(), '.yamori'), 'logs', 'map-host.log');
function note(...parts) {
  const line = `${new Date().toISOString()} ${path.basename(root)} ${parts.filter((part) => part !== undefined && part !== '').join(' · ')}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {
    /* The terminal still has it. */
  }
}
const seconds = (since) => `${Math.round((Date.now() - since) / 1000)} s`;

// Describe: the engine writes the file's pseudocode, from the same store the map reads,
// so pseudocode you already have counts (only the blocks whose code changed are written).
let api;
async function describe(rel) {
  const started = Date.now();
  try {
    screen.describing(entry, rel, { phase: 'reading' });
    api ||= await (await import(pathToFileURL(path.join(checkout, 'packages/core/src/index.ts')).href)).openYamori({
      root,
      source: 'extension',
      home: path.dirname(store.cacheRoot),
    });
    await remember();
    let words = 0;
    let last = 0;
    await api.explain.generate(rel, {
      // Streamed text when there is one; parts written in parallel report their phase and size.
      onProgress: (reply, update) => {
        words = reply ? String(reply).split(/\s+/).filter(Boolean).length : Math.round((update?.characters || 0) / 6);
        if (Date.now() - last > 400) {
          last = Date.now();
          screen.describing(entry, rel, { phase: 'writing', words, detail: update?.phase });
        }
      },
    });
    screen.describing(entry, rel, { phase: 'checking', words });
    const written = readStore('explanations')?.[rel];
    if (!written?.logic) throw new Error('The pseudocode was written but not saved where the map reads it.');
    entry.explanations = { ...entry.explanations, [rel]: written };
    screen.explained(entry, rel);
    note('described', rel, seconds(started));
  } catch (error) {
    note('describe failed', rel, seconds(started), error?.message || String(error));
    screen.describing(entry, rel, { error: error?.message || String(error) });
  }
}

// A plan step's pseudocode: its progress shows on the map; a new request stops the last one.
let planRun;
async function planDetail(id) {
  // The plan as saved now: an agent may have changed it since the map opened.
  entry.plans = readStore('plan') ?? entry.plans;
  const plan = entry.plans?.current;
  const step = plan?.steps?.find((item) => item.id === id);
  if (!step) {
    entry.planError = 'That plan step is no longer in the plan. Reload the page to see the plan as it is now.';
    note('plan pseudocode skipped', id, 'step not in the plan');
    screen.planChanged(entry);
    return;
  }
  planRun?.abort();
  const controller = new AbortController();
  planRun = controller;
  const started = Date.now();
  entry.planBusy = { stage: 'detail', text: `Writing pseudocode for “${step.title}”…` };
  entry.planError = '';
  screen.planChanged(entry);
  let shown = 0;
  const show = (text) => {
    if (controller.signal.aborted) return;
    entry.planBusy = { ...entry.planBusy, text };
    if (Date.now() - shown > 700) {
      shown = Date.now();
      screen.planChanged(entry);
    }
  };
  try {
    const text = step.newFile ? '' : fs.readFileSync(path.join(root, step.file), 'utf8');
    // Today's pseudocode for those lines, when it matches the code.
    const view = entry.explanations?.[step.file]?.logic;
    const current = view && !step.newFile && view.hash === engine.hash(text);
    const found = current ? project.blocksAt(view, step.startLine, step.endLine) : [];
    const before = found.length
      ? found
          .slice(0, 3)
          .map(({ section }) => section.pseudocode)
          .join('\n\n')
          .slice(0, 2500)
      : undefined;
    const source = step.newFile
      ? `NEW FILE PROPOSAL: ${step.file}. There is no existing source or line range. Describe only the proposed behavior.`
      : before
        ? undefined
        : text
            .split('\n')
            .slice(step.startLine - 1, Math.min(step.endLine, step.startLine + 119))
            .map((line, index) => `${step.startLine + index}: ${line}`)
            .join('\n');
    const response = await engine.requestStructured({
      provider: 'claude',
      cliPath: await claude(),
      model: '',
      effort: 'low',
      prompt: engine.stepDetailPrompt({ step, before, source, goal: plan.goal }),
      schema: engine.STEP_DETAIL_SCHEMA,
      showPreview: false,
      signal: controller.signal,
      onProgress: (update) => {
        if (update?.stage === 'usage') return;
        const words = update?.characters ? Math.max(1, Math.round(update.characters / 6)) : 0;
        show(
          `“${step.title}”: ${words ? `writing, ${words} words` : (update?.phase || 'working').toLowerCase()} · ${seconds(started)}`,
        );
      },
    });
    const value = engine.parseStepDetail(response.raw);
    await changePlan((plans) => {
      const saved = plans.current?.steps?.find((item) => item.id === id);
      if (!saved) return undefined;
      saved.before = before || value.before;
      saved.after = value.after;
      plans.current.updatedAt = Date.now();
      return plans;
    });
    note('plan pseudocode', step.title, seconds(started), response.actualModel);
  } catch (error) {
    if (!controller.signal.aborted) {
      entry.planError = `Pseudocode not written: ${error?.message || error}`;
      note('plan pseudocode failed', step.title, seconds(started), error?.message || String(error));
    }
  } finally {
    if (planRun === controller) {
      planRun = undefined;
      entry.planBusy = undefined;
    }
    screen.planChanged(entry);
  }
}

const gitBusy = async () => {
  const dir = path.join(root, (await git('rev-parse', '--git-dir')) || '.git');
  return ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'index.lock'].some((name) =>
    fs.existsSync(path.join(dir, name)),
  );
};
const settings = { 'map.bins': true };
const ui = {
  input: async () => undefined,
  pick: async () => undefined,
  confirm: async () => undefined,
  openFile: async () => {},
  openExternal: async () => false,
};
let agents;
const screen = createStages({
  ui,
  trust: { isTrusted: () => true },
  map,
  setting: (name, fallback) => settings[name] ?? fallback,
  gitOperationInProgress: gitBusy,
  // The agent view's Accept (Copy happens in the browser), versions and full diffs.
  onAgents: (_entry, value) => agents?.accept(value),
  // Yamori history's disk use and Delete, in the Agent settings panel (with --agents).
  history: { usage: () => agents?.historyUsage(), remove: () => agents?.historyDelete() },
});
screen.attach(entry, {
  postMessage: async (message) => {
    broadcast(message);
    return true;
  },
});
await screen.show(entry).catch((error) => console.error('The map did not open:', error?.message || error));

// --- the agent view (--agents): this repo's agent sessions on the map ---
if (args.agents) {
  const { AgentWatch } = coreReq('./src/agentwatch/service.ts');
  const { agentScreen } = coreReq('./src/agentwatch/screen.ts');
  const { History } = coreReq('./src/history/capture.ts');
  const { HistoryObserver } = coreReq('./src/history/observer.ts');
  // Yamori history: a snapshot of the folder per agent turn, in ~/.yamori/history (never the repo).
  const { historyRequest } = coreReq('./src/history/requests.ts');
  const { versionBoundaries } = coreReq('./src/history/evidence.ts');
  const { Timeline, timelineRequest } = coreReq('./src/timeline/index.ts');
  // What needs you (problems/screen.ts) and the rules they are checked against (rules/files.ts).
  const { screenProblems, problemRequest } = coreReq('./src/problems/screen.ts');
  const { AgentRules } = coreReq('./src/rules/files.ts');
  const { rulesRequest } = coreReq('./src/rules/requests.ts');
  // Concerns the latest commits may have settled: no local agent here, so the map's AI CLI checks.
  const { settleWith, settleWithModel } = coreReq('./src/problems/settle.ts');
  // The mode last chosen for this project (VS Code's yamori.agentWatch.historyMode).
  const store = new History(root);
  let swept = false;
  const history = new HistoryObserver(store, { log: (message) => console.error(message) });
  // YAMORI_AGENT_BACKFILL_DAYS: how far back the logs are read (VS Code's yamori.agentWatch.backfillDays).
  const backfillDays = Number(process.env.YAMORI_AGENT_BACKFILL_DAYS) || undefined;
  const watch = new AgentWatch({
    root,
    history,
    ...(backfillDays ? { backfillDays } : {}),
    log: (message) => console.error(message),
  });
  const timeline = new Timeline(root, {
    sessions: { sessions: () => watch.sessions(), events: (id) => watch.events(id, { limit: 1_000_000 }) },
    history: store,
    map: () => screen.stepMap(entry),
    wording: store.wording(),
  });
  const accepted = { sessions: {}, sentences: [] };
  // The browser opens no terminal and cannot type into a running agent: Send gives the
  // command to run (resume) or makes Redo's copy and gives its command.
  const problemCache = new Map();
  const problemHost = () => ({
    root,
    watch,
    history: store,
    ...(screen.stepMap(entry) ? { map: screen.stepMap(entry) } : {}),
    rules: new AgentRules(root),
    cache: problemCache,
    reach: {
      live: () => false,
      terminal: false,
      cli: async (agent) => {
        const found = await engine.findCLI(agent, configuredPath(agent).path).catch(() => undefined);
        return typeof found === 'string' ? found : found?.path;
      },
    },
    redo: async (sessionId, commit, reply) =>
      (
        await historyRequest(
          { type: 'agentView/redo', sessionId, commit, reply },
          {
            history: store,
            sessions: () => watch.sessions(),
            events: (id) => watch.events(id, { limit: 1_000_000 }),
            map: () => screen.stepMap(entry),
            post: () => {},
          },
        )
      )?.notice || '',
    // The suggested rule's words: the map's own AI CLI, then the panel again.
    model: (prompt, schema) => screen.askModel(entry, prompt, schema),
    changed: () => post(),
    settle: (concerns) =>
      void settleWith(
        { root },
        concerns,
        (concern, commits) =>
          settleWithModel((prompt, schema) => screen.askModel(entry, prompt, schema), concern, commits),
        () => post(),
      ).catch((error) => console.error('settle:', error.message)),
  });
  let timer;
  const post = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const data = agentScreen(watch, accepted);
      // How many snapshots Yamori history holds per session.
      await store.open().catch(() => {});
      // Retention: once per run, at most once a day per project.
      if (!swept) {
        swept = true;
        void store
          .maybeGc({
            boundaries: versionBoundaries(store, screen.stepMap(entry), (id) => watch.events(id, { limit: 1_000_000 })),
          })
          .catch((error) => console.error('history gc:', error.message));
      }
      data.history = {};
      for (const snapshot of store.journal())
        data.history[snapshot.session] = (data.history[snapshot.session] || 0) + 1;
      if (data.sessions?.length)
        data.problems = await screenProblems(problemHost()).catch((error) => {
          console.error('problems:', error.message);
          return [];
        });
      screen.agents(entry, data);
    }, 250);
  };
  const COMMIT = /^[0-9a-f]{40}$/;
  agents = {
    historyUsage: () => store.usage(),
    historyDelete: async () => {
      await store.remove();
      post();
    },
    async accept(value) {
      // The rules: AGENTS.md, written only on a click.
      if (
        typeof value?.type === 'string' &&
        (value.type.startsWith('agentView/rule') || value.type === 'agentView/suggestionDismiss')
      ) {
        const answer = await rulesRequest(value, {
          root,
          trusted: () => true,
          ...(screen.stepMap(entry) ? { map: screen.stepMap(entry) } : {}),
        }).catch((error) => ({
          ok: false,
          type: value.type,
          notice: `That didn’t work: ${error.message.split('\n')[0]}`,
        }));
        if (answer) screen.rulesPost(entry, { view: answer.view, answer: { ...answer, view: undefined } });
        if (answer && value.type !== 'agentView/rules' && value.type !== 'agentView/rulePreview') post();
        return;
      }
      // Send and Dismiss on a problem: never without that click.
      if (
        [
          'agentView/problemSend',
          'agentView/problemDismiss',
          'agentView/problemKeep',
          'agentView/problemUnkeep',
        ].includes(value?.type)
      ) {
        const answer = await problemRequest(value, problemHost()).catch((error) => ({
          ok: false,
          notice: `That didn’t work: ${error.message.split('\n')[0]}`,
        }));
        if (answer) screen.problemAnswer(entry, { id: value.id, ...answer });
        post();
        return;
      }
      // Yamori history (versions, Accept, Reject and its undo, Redo): the browser shows a
      // Redo's command instead of opening a terminal.
      if (typeof value?.type === 'string' && value.type !== 'agentView/diff') {
        const answer = await historyRequest(value, {
          history: store,
          sessions: () => watch.sessions(),
          events: (id) => watch.events(id, { limit: 1_000_000 }),
          map: () => screen.stepMap(entry),
          needs: (id) => screen.needs(entry, id),
          model: (prompt, schema) => screen.askModel(entry, prompt, schema),
          post: (answer) => screen.agentVersions(entry, answer),
        }).catch((error) => ({ sessionId: value.sessionId, error: error.message }));
        if (answer) {
          screen.agentVersions(entry, answer);
          if (value.type === 'agentView/historyAccept') accepted.sessions[value.sessionId] = Date.now();
          if (['agentView/historyAccept', 'agentView/reject', 'agentView/undoReject'].includes(value.type)) post();
        }
      }
      // Your project's history: the same timeline requests as VS Code.
      if (value?.type === 'agentView/timeline' || value?.type === 'agentView/timelineDigest') {
        await timelineRequest(value, {
          timeline,
          words: store,
          post: (type, payload) => screen.timelinePost(entry, type, payload),
          model: (prompt, schema) => screen.askModel(entry, prompt, schema),
        }).catch((error) => console.error('timeline:', error.message));
        return;
      }
      // The full diff of two versions: in the browser, the whole text in place.
      if (value?.type === 'agentView/diff' && COMMIT.test(value.a) && COMMIT.test(value.b))
        screen.agentDiff(entry, {
          a: value.a,
          b: value.b,
          text: await store.diff(value.a, value.b, ['--no-ext-diff']).catch(() => ''),
        });
      // The agent view opened: the code may have changed since it was last read.
      if (value?.type === 'agentView/mode' && value.open === true)
        watch.recheck(
          watch
            .sessions()
            .slice(0, 6)
            .map((session) => session.id),
        );
      if (value?.type !== 'agentView/accept') return;
      for (const id of Array.isArray(value.sessions) ? value.sessions : [])
        accepted.sessions[id] = Number(value.at) || Date.now();
      if (typeof value.sentence === 'string') accepted.sentences.push(value.sentence);
      post();
    },
  };
  watch.onEvent((event) => {
    if (event.type !== 'events' || !event.backfill) post();
  });
  await watch.start().then(post, (error) => console.error('Agent logs could not be read:', error?.message || error));
}

// Saves and outside edits reach the map, as VS Code's file watcher does.
const SKIP = new Set(['node_modules', 'venv', 'env', 'dist', 'build', 'out', 'vendor', 'coverage', '__pycache__']);
const SOURCE =
  /\.(ipynb|py|js|jsx|ts|tsx|mjs|cjs|go|rs|java|kt|scala|cs|c|cpp|cc|h|hpp|rb|php|swift|dart|r|sh|bash|lua|pl|sql|vue|svelte)$/i;
try {
  fs.watch(root, { recursive: true }, (_event, name) => {
    if (!name || !SOURCE.test(name) || name.split(path.sep).some((part) => part.startsWith('.') || SKIP.has(part)))
      return;
    void screen.saved({ scheme: 'file', fsPath: path.join(root, name) }).catch(() => {});
  });
} catch (error) {
  console.error('Not watching files:', error?.message || error);
}
// Pseudocode, notes or plans changed from VS Code or an agent: show them.
let reload;
try {
  fs.watch(store.dir, () => {
    clearTimeout(reload);
    reload = setTimeout(() => {
      entry.explanations = readStore('explanations') || entry.explanations;
      entry.notes = readStore('notes') || entry.notes;
      entry.plans = readStore('plan') ?? entry.plans;
      screen.repost();
    }, 300);
  });
} catch {
  /* The store folder appears with the first save. */
}

// --- the page ---
const token = crypto.randomUUID();
const THEMES = { dark: 'vscode-dark', light: 'vscode-light', hc: 'vscode-high-contrast' };
const VARS = {
  dark: '--vscode-editor-background:#1f1f1f;--vscode-editor-foreground:#cccccc;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editorWidget-background:#202020;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-textLink-foreground:#4daafc;--vscode-button-background:#0078d4;--vscode-button-foreground:#ffffff;--vscode-editorWarning-foreground:#cca700;--vscode-errorForeground:#f85149;--vscode-gitDecoration-modifiedResourceForeground:#e2c08d;',
  light:
    '--vscode-editor-background:#ffffff;--vscode-editor-foreground:#3b3b3b;--vscode-foreground:#3b3b3b;--vscode-descriptionForeground:#616161;--vscode-editorWidget-background:#f8f8f8;--vscode-sideBar-background:#f8f8f8;--vscode-panel-border:#e5e5e5;--vscode-focusBorder:#005fb8;--vscode-textLink-foreground:#005fb8;--vscode-button-background:#005fb8;--vscode-button-foreground:#ffffff;--vscode-editorWarning-foreground:#bf8803;--vscode-errorForeground:#f85149;--vscode-gitDecoration-modifiedResourceForeground:#895503;',
  hc: '--vscode-editor-background:#000000;--vscode-editor-foreground:#ffffff;--vscode-foreground:#ffffff;--vscode-descriptionForeground:#ffffff;--vscode-editorWidget-background:#0c141f;--vscode-sideBar-background:#000000;--vscode-panel-border:#6fc3df;--vscode-contrastBorder:#6fc3df;--vscode-focusBorder:#f38518;--vscode-textLink-foreground:#21a6ff;--vscode-button-background:#000000;--vscode-button-foreground:#ffffff;--vscode-editorWarning-foreground:#ff0000;--vscode-errorForeground:#f48771;',
};
function page(url) {
  // The page's code is read again on each load, so a change in this checkout shows on reload.
  for (const key of Object.keys(vsReq.cache))
    if (key.includes(`${path.sep}packages${path.sep}vscode${path.sep}src${path.sep}`)) delete vsReq.cache[key];
  const html = vsReq('./src/views/stages.js').stagesHTML();
  const nonce = /nonce-([^']+)'/.exec(html)[1];
  const theme = THEMES[url.searchParams.get('theme')]
    ? url.searchParams.get('theme')
    : THEMES[args.theme]
      ? args.theme
      : 'dark';
  const bridge = `const __t = ${JSON.stringify(token)}, __queue = []; let __open = false;
const __post = (m) => fetch('/msg', { method: 'POST', headers: { 'x-yamori': __t }, body: JSON.stringify(m) });
window.__fakeApi = () => ({ postMessage(m) { if (__open) __post(m); else __queue.push(m); }, getState() { try { return JSON.parse(localStorage.getItem('yamori-map-state') || 'null'); } catch { return null; } }, setState(v) { try { localStorage.setItem('yamori-map-state', JSON.stringify(v)); } catch {} } });
const events = new EventSource('/events?t=' + __t); events.onopen = () => { __open = true; __queue.splice(0).forEach(__post); };
events.onmessage = (event) => { const data = JSON.parse(event.data); if (data.type === '__host') { console.log(data.text); return; } window.postMessage(data, '*'); };`;
  return html
    .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
    .replace('acquireVsCodeApi()', 'window.__fakeApi()')
    .replace(
      '<body data-palette="auto">',
      `<body data-palette="${url.searchParams.get('palette') || 'auto'}" class="${THEMES[theme]}"><style nonce="${nonce}">body{${VARS[theme]}--vscode-font-family:-apple-system,BlinkMacSystemFont,"Segoe WPC","Segoe UI",sans-serif;--vscode-editor-font-family:Menlo,Monaco,"Courier New",monospace;--vscode-font-size:13px;margin:0;color-scheme:${theme === 'light' ? 'light' : 'dark'}}</style>`,
    )
    .replace(
      '<section id="stages-view">',
      () => `<script nonce="${nonce}">${bridge}</script><section id="stages-view">`,
    );
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/msg' && req.method === 'POST') {
    if (req.headers['x-yamori'] !== token) return res.writeHead(403).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const value = JSON.parse(body);
      await screen.message(entry, value.message ?? value);
    } catch (error) {
      console.error(error?.message || error);
    }
    return res.writeHead(204).end();
  }
  if (url.pathname === '/events') {
    if (url.searchParams.get('t') !== token) return res.writeHead(403).end();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': hi\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  // Who this host is (a second start for the same folder checks it before opening this one).
  if (url.pathname === '/whoami')
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ root, pid: process.pid }));
  if (url.pathname !== '/') return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page(url));
});
let port = Number(args.port) || 4820;
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE' && port < (Number(args.port) || 4820) + 20) server.listen(++port, '127.0.0.1');
  else {
    console.error(`yamori map: ${error.message}`);
    process.exit(1);
  }
});
server.on('listening', () => {
  // This folder's host now (unless --new: then the first one stays the one recorded).
  if (!args.new) {
    single.claimHost({ pid: process.pid, port, url: `http://localhost:${port}/`, root, startedAt: Date.now() });
    process.on('exit', () => single.releaseHost(root));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
  }
  console.log(`Yamori map for ${path.basename(root)}: http://localhost:${port}/`);
  console.log(`Data: ${path.join(root, '.yamori')} and ${store.dir}`);
});
server.listen(port, '127.0.0.1');
