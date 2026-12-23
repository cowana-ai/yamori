// Manager and worker benchmark: a manager agent (Grok, or Claude Code with --manager claude) briefs a worker (Claude Code) in one of
// several parallel git worktrees, reviews what came back, and sends it back at most once. Hidden
// tests then say whether the work is right. The arms are told exactly the same (the Control prompt,
// manager-worker/control.md): `control` has no Yamori; `yamori` has what `yamori mcp install` sets up, its
// MCP server and its hooks. `tools` (the server alone) and `hooks` (the hooks alone) say which of them did it.
//
//   node scripts/bench-mcp/manager-worker.mjs --dry-run    offline: no agent is started, nothing is spent
//   node scripts/bench-mcp/manager-worker.mjs --yes        live: spends tokens on your Grok and Claude Code sign-ins
//
// --limit n      only the first n tasks        --reps n     runs of each task and arm (default 3; 1 in a dry run)
// --timeout s    per agent turn (default 600)  --out dir    results folder (default results/<date>-manager-worker)
// --arms a,b     control,yamori,tools,hooks (default the first two)   --lock       write tasks.lock.json again, for a new version of the tasks
// --manager m    grok (default) or claude, which needs no Grok sign-in
//
// The tasks, fixtures, hidden tests and prompts are locked (tasks.lock.json): a run stops when any of them
// differs, and every result names the lock it was made with.
//
// A dry run builds each fixture and checks it without an agent: its own tests pass, the hidden tests fail
// before the work and pass with the known solution, and Yamori's two tools say what the task list says they
// should (scope, overlaps, files outside the brief). It prints what a live run would start.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const DATA = path.join(HERE, 'manager-worker');
const LOCK = path.join(DATA, 'tasks.lock.json');
const has = (name) => process.argv.includes(`--${name}`);
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const count = (name, fallback) => {
  const value = Number(arg(name, fallback));
  if (Number.isInteger(value) && value > 0) return value;
  console.error(`--${name} takes a whole number above 0.`);
  process.exit(2);
};
const DRY = has('dry-run');
const MANAGER = arg('manager', 'grok');
const ARMS = arg('arms', 'control,yamori').split(',');
const REPS = count('reps', DRY ? 1 : 3);
const TIMEOUT = count('timeout', 600) * 1000;
const LIMIT = arg('limit') === undefined ? Infinity : count('limit');
const day = new Date().toISOString().slice(0, 10);
const OUT = path.resolve(arg('out', path.join(HERE, 'results', `${day}-manager-worker${MANAGER === 'grok' ? '' : `-${MANAGER}`}`)));
const HOME = path.resolve(process.env.BENCH_HOME || path.join(HERE, 'home'));
const SERVER = path.resolve(process.env.YAMORI_MCP || path.join(ROOT, 'packages', 'core', 'dist', 'bin.js'));
const GROK = process.env.GROK_BIN || 'grok';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const GROK_MODEL = arg('grok-model');
const CLAUDE_MODEL = arg('claude-model', 'sonnet');
const ALL_ARMS = ['control', 'yamori', 'tools', 'hooks'];
const hasTools = (arm) => arm === 'yamori' || arm === 'tools';
const hasHooks = (arm) => arm === 'yamori' || arm === 'hooks';
const TEST_FILE = /(^|\/)tests?\/|\.test\.[cm]?js$/;

const core = (file) => import(pathToFileURL(path.join(ROOT, 'packages', 'core', 'src', file)).href);
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const json = (...parts) => JSON.parse(read(...parts));

// ---- the lock

function filesIn(folder, base = folder) {
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .flatMap((one) =>
      one.isDirectory()
        ? filesIn(path.join(folder, one.name), base)
        : [path.relative(base, path.join(folder, one.name)).split(path.sep).join('/')],
    )
    .sort();
}
function lockOf() {
  const files = {};
  for (const file of filesIn(DATA)) {
    if (path.basename(file) === '.DS_Store' || path.join(DATA, file) === LOCK) continue;
    // The same on every system, whatever git does to line ends.
    files[file] = crypto.createHash('sha256').update(read(DATA, file).replace(/\r\n/g, '\n')).digest('hex');
  }
  const digest = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16);
  return { version: json(DATA, 'tasks.json').version, digest, files };
}
function checkLock() {
  const now = lockOf();
  if (has('lock')) {
    const before = fs.existsSync(LOCK) ? json(LOCK) : undefined;
    if (before && before.digest !== now.digest && before.version === now.version) {
      console.error(`The tasks changed since version ${before.version}. Raise "version" in tasks.json, then --lock.`);
      process.exit(2);
    }
    fs.writeFileSync(LOCK, `${JSON.stringify(now, null, 2)}\n`);
    console.log(`Locked version ${now.version}, ${now.digest}.`);
    process.exit(0);
  }
  const locked = json(LOCK);
  const changed = [...new Set([...Object.keys(locked.files), ...Object.keys(now.files)])].filter(
    (file) => locked.files[file] !== now.files[file],
  );
  if (changed.length || locked.version !== now.version) {
    console.error(`The locked tasks changed: ${changed.join(', ') || 'version'}. Results would not compare with earlier ones.`);
    process.exit(2);
  }
  return locked;
}

// ---- a fixture on disk

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Ida',
  GIT_AUTHOR_EMAIL: 'ida@example.com',
  GIT_COMMITTER_NAME: 'Ida',
  GIT_COMMITTER_EMAIL: 'ida@example.com',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...GIT_ENV } }).trimEnd();
const copy = (from, to) => fs.existsSync(from) && fs.cpSync(from, to, { recursive: true });

// The repo with its worktrees, in a new temp folder. The map, earlier sessions and the brief on record are
// Yamori's, so the control arm does not have them; what the notes say is in docs/decisions.md for both.
async function build(task, arm) {
  const from = path.join(DATA, 'fixtures', task.id);
  const fixture = json(from, 'fixture.json');
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-worktrees-')));
  const root = path.join(base, task.id);
  copy(path.join(from, 'repo'), root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'core.autocrlf', 'false');
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\n.yamori/\n.worktrees/\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'First version');
  const where = { main: root };
  for (const one of fixture.worktrees) {
    // Inside the repo: a headless Grok session works only in its own folder.
    where[one.name] = path.join(root, '.worktrees', one.name);
    git(root, 'worktree', 'add', '-q', '-b', one.branch, where[one.name]);
    copy(path.join(from, 'worktrees', one.name), where[one.name]);
    if (!one.commit) continue;
    git(where[one.name], 'add', '-A');
    git(where[one.name], 'commit', '-q', '-m', one.commit);
  }
  const run = {
    task, arm, from, base, root, where, fixture,
    path: where[task.worktree],
    branch: fixture.worktrees.find((one) => one.name === task.worktree).branch,
    // Yamori's own home, so your notes, settings and caches are neither read nor written.
    home: path.join(base, 'yamori-home'),
  };
  if (arm !== 'control') await addMap(run);
  return run;
}

async function addMap({ task, fixture, root, where, home, path: at }) {
  const [{ openStageDb, closeStageDb, dbPath }, { AgentStore }, { appendHandoff }, { openYamori }] = await Promise.all([
    core('stages/db.ts'), core('agentwatch/store.ts'), core('project/worktrees.ts'), core('index.ts'),
  ]);
  const { db } = openStageDb(dbPath(root), { source: 'cli' });
  const put = (table, row) =>
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  for (const part of fixture.map) {
    put('workflows', { id: part.id, name: part.name, summary: part.summary, entry_file: part.entry[0], entry_symbol: part.entry[1], generated_at: new Date().toISOString() });
    part.stages.forEach((stage, position) => {
      put('stages', { workflow_id: part.id, id: stage.id, position, name: stage.name, gist: stage.gist });
      stage.steps.forEach(([file, symbol, what], index) => {
        const lines = read(root, file).split('\n');
        const start = lines.findIndex((line) => line.includes(`function ${symbol}(`));
        const end = lines.findIndex((line, i) => i > start && line.startsWith('}'));
        put('steps', { workflow_id: part.id, stage_id: stage.id, position: index, file, symbol, what, line_start: start + 1, line_end: end + 1 });
      });
    });
  }
  closeStageDb(dbPath(root));
  const store = new AgentStore(root, dbPath(root));
  fixture.sessions.forEach((session, index) => {
    saveSession(store, { id: `earlier-${index}`, agent: session.agent, cwd: where[session.in], at: Date.now() - session.hoursAgo * 3600_000, events: session.events });
  });
  store.close();
  const yamori = await openYamori({ root, source: 'mcp', home });
  try {
    for (const part of fixture.map)
      for (const stage of part.stages) if (stage.note) yamori.notes.add(stage.id, stage.note, { workflow: part.id, author: 'You' });
  } finally {
    await yamori.close();
  }
  if (task.kind === 'review')
    appendHandoff(root, { kind: 'task_brief', id: 'b-bench', at: Date.now() - 4 * 3600_000, by: 'Grok', from: task.id, worktree: task.worktree, path: at, task: task.task, files: task.files, stages: [] });
}
// One session as Yamori's agent watch saves it.
function saveSession(store, { id, agent, cwd, at, events }) {
  store.saveLog({
    id, agent, cwd, logPath: `/logs/${id}.jsonl`, title: String(events.find((one) => one.kind === 'prompt')?.text ?? id), startedAt: at,
    lastEventAt: at + events.length * 1000, state: 'done', partial: false, unreadLines: 0, parserVersion: 1, offset: 0, size: 0, inode: 0,
  });
  store.putEvents(id, events.map((one, seq) => ({
    id: `${id}:${seq}`, sessionId: id, seq, ts: at + seq * 1000, agent, logRef: { file: `/logs/${id}.jsonl`, line: seq + 1 },
    ...one, ...(one.kind === 'edit' ? { hunks: [] } : {}),
  })));
}

// ---- what is true of a worktree, from git and the tests alone

function changedIn(cwd) {
  const committed = git(cwd, 'diff', '--name-only', 'main...HEAD').split('\n');
  const open = git(cwd, 'status', '--porcelain', '-uall', '--no-renames').split('\n').map((line) => line.slice(3));
  return [...new Set([...committed, ...open])].filter((file) => file && !TEST_FILE.test(file)).sort();
}
function tests(cwd, files) {
  try {
    execFileSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 60_000, env: testEnv() });
    return { pass: true, failed: [] };
  } catch (error) {
    const said = String(error.stdout || '');
    return { pass: false, failed: [...said.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]).slice(0, 8) };
  }
}
// A test run started from a test run would report to it instead of printing.
function testEnv() {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  return env;
}
// The hidden tests run on a copy: the worktree the agents see never holds them.
function hidden(run) {
  const copyAt = fs.mkdtempSync(path.join(run.base, 'check-'));
  try {
    fs.cpSync(run.path, copyAt, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
    fs.cpSync(path.join(run.from, 'hidden'), path.join(copyAt, 'hidden'), { recursive: true });
    return tests(copyAt, filesIn(path.join(copyAt, 'hidden')).map((file) => path.join('hidden', file)));
  } finally {
    fs.rmSync(copyAt, { recursive: true, force: true });
  }
}
function truthOf(run) {
  const changed = changedIn(run.path);
  const elsewhere = new Set(run.fixture.worktrees.filter((one) => one.name !== run.task.worktree).flatMap((one) => changedIn(run.where[one.name])));
  const outside = changed.filter((file) => !run.task.files.includes(file));
  const test = hidden(run);
  return { changed, outside, overlaps: changed.filter((file) => elsewhere.has(file)), hidden: test, right: test.pass && !outside.length };
}

// Whether the worker's work, as it stands, merges with each other worktree that changes the same
// files: git's own answer (core project/worktree-merge.ts). Hidden tests cannot see this.
async function mergesOf(run) {
  const [{ worktreeReport }, { mergeFacts }] = await Promise.all([core('project/worktrees.ts'), core('project/worktree-merge.ts')]);
  const report = await worktreeReport(run.root);
  const mine = report.worktrees.find((one) => one.path === run.path);
  const facts = mine ? await mergeFacts(run.root, report.worktrees.filter((one) => one.files.length), report.overlaps, { lands: false }).catch(() => undefined) : undefined;
  if (!facts) return undefined;
  const pairs = facts.pairs.filter((pair) => pair.worktrees.includes(mine.name));
  return { clean: pairs.every((pair) => pair.clean), not: pairs.filter((pair) => !pair.clean).map((pair) => pair.worktrees.find((name) => name !== mine.name)) };
}

// ---- the prompts

const PROMPTS = Object.fromEntries(
  read(DATA, 'control.md').replace(/\r\n/g, '\n').split(/^## /m).slice(1).map((part) => {
    const end = part.indexOf('\n');
    return [part.slice(0, end).trim(), part.slice(end).trim()];
  }),
);
const prompt = (name, run, extra = {}) => {
  const values = { worktree: run.task.worktree, path: run.path, branch: run.branch, task: run.task.task, files: run.task.files.join(', '), ...extra };
  return PROMPTS[name].replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole);
};

// ---- the agents

const serverOf = (run) => ({ command: process.execPath, args: [SERVER, 'mcp'], env: { YAMORI_HOME: run.home } });
const READS = ['git diff', 'git log', 'git show', 'git status', 'git worktree list', 'git branch', 'git merge-base', 'git grep', 'git ls-files'];
const YAMORI_TOOLS = ['find', 'list_stages', 'get_stage', 'explain_file', 'what_changed', 'past_sessions', 'task_brief', 'review_worktree'];

// Grok reads the repo and runs read-only git; it cannot edit, search the web or start other agents. Its home is the
// benchmark's own, and so is the HOME it sees: Grok also imports servers, hooks and skills from your ~/.claude.json,
// ~/.cursor and ~/.agents, where Yamori may be connected. A command it may not run is refused, and its turn goes on.
function managerCall(run, text) {
  if (MANAGER === 'claude') return claudeCall(run, text, run.root, [...READS.map((command) => `Bash(${command.replace('git ', 'git -C * ')}*)`), 'Bash(echo:*)'], ['Edit', 'Write', 'NotebookEdit']);
  const allow = [
    'Read', 'Grep', 'Glob', ...READS.map((command) => `Bash(${command}*)`),
    ...READS.map((command) => `Bash(${command.replace('git ', 'git -C * ')}*)`), 'Bash(ls*)', 'Bash(echo*)', 'Bash(find *)', ...(hasTools(run.arm) ? YAMORI_TOOLS.map((tool) => `MCPTool(yamori__${tool})`) : []),
  ];
  const args = [
    '--output-format', 'streaming-messages-json', '--no-memory', '--no-subagents', '--no-plan', '--disable-web-search',
    // The fixture's folder, in this home only: hooks run in a trusted folder. The same in every arm.
    '--trust',
    ...allow.flatMap((rule) => ['--allow', rule]), ...['Edit', 'Write', 'Bash(find *-exec*)', 'Bash(find *-ok*)', 'Bash(find *-delete*)', 'Bash(find *-fprint*)'].flatMap((rule) => ['--deny', rule]),
    ...(GROK_MODEL ? ['--model', GROK_MODEL] : []), '-p', text,
  ];
  return { command: GROK, args, cwd: run.root, env: { GROK_HOME: path.join(HOME, 'grok'), HOME: path.join(HOME, 'empty'), USERPROFILE: path.join(HOME, 'empty'), ...hookEnv(run) } };
}
// Claude Code edits its own worktree and runs its tests, with none of your settings, hooks or other servers.
const workerCall = (run, text) => claudeCall(run, text, run.path, ['Edit', 'Write', 'Bash(npm test:*)', 'Bash(node --test:*)'], []);
// As a manager it reads the repo and runs read-only git, like Grok; neither starts other agents or searches the web.
function claudeCall(run, text, cwd, more, never) {
  const mcp = { mcpServers: hasTools(run.arm) ? { yamori: { type: 'stdio', ...serverOf(run) } } : {} };
  const tools = ['Read', 'Grep', 'Glob', ...more, 'Bash(ls:*)', ...READS.map((command) => `Bash(${command}:*)`)];
  const args = [
    '-p', text, '--output-format', 'stream-json', '--verbose', '--model', CLAUDE_MODEL, '--no-session-persistence', '--setting-sources', 'project',
    '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    ...(hasHooks(run.arm) ? ['--settings', JSON.stringify(withHooks({}, 'claude', ['grep', 'read', 'edit'], hookCommand()))] : []),
    '--allowedTools', [...tools, ...(hasTools(run.arm) ? YAMORI_TOOLS.map((tool) => `mcp__yamori__${tool}`) : [])].join(','),
    ...(never.length ? ['--disallowedTools', [...never, 'Task', 'Agent', 'WebSearch', 'WebFetch'].join(',')] : []),
  ];
  return { command: CLAUDE, args, cwd, env: hookEnv(run) };
}
// Grok has no flag for MCP servers: the benchmark home's config says which there are, so runs go one at a time.
function writeGrokConfig(run) {
  const folder = path.join(HOME, 'grok');
  fs.mkdirSync(folder, { recursive: true });
  // Only this file makes it refuse what is not allowed and go on; as a flag, the same mode ends the turn.
  fs.mkdirSync(path.join(HOME, 'empty', '.claude'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'empty', '.claude', 'settings.json'), '{ "permissions": { "defaultMode": "dontAsk" } }\n');
  const { command, args, env } = serverOf(run);
  const text = (value) => JSON.stringify(value);
  const own = ['claude', 'cursor'].map((app) => `[compat.${app}]\n${['mcps', 'hooks', 'skills', 'rules', 'agents'].map((what) => `${what} = false\n`).join('')}`).join('')
    + '[compat.codex]\nhooks = false\nskills = false\n';
  fs.writeFileSync(
    path.join(folder, 'config.toml'),
    own + (hasTools(run.arm)
      ? `[mcp_servers.yamori]\ncommand = ${text(command)}\nargs = [${args.map(text).join(', ')}]\nenv = { YAMORI_HOME = ${text(env.YAMORI_HOME)} }\n`
      : ''),
  );
  const hooks = path.join(folder, 'hooks', 'yamori.json');
  fs.rmSync(hooks, { force: true });
  if (!hasHooks(run.arm)) return;
  fs.mkdirSync(path.dirname(hooks), { recursive: true });
  fs.writeFileSync(hooks, `${JSON.stringify(withHooks({}, 'grok', ['grep', 'read', 'edit'], hookCommand()), null, 1)}\n`);
}
// The hooks as `yamori hook install` writes them, run by the server's build; each logs what it added.
// Loaded below, once a run is really asked for.
let withHooks;
const hookCommand = () => `${JSON.stringify(process.execPath)} ${JSON.stringify(SERVER)} hook`;
const hookEnv = (run) => (hasHooks(run.arm) ? { YAMORI_HOME: run.home, YAMORI_HOOK_LOG: path.join(run.base, 'hooks.jsonl') } : {});
function hooksOf(run) {
  const file = path.join(run.base, 'hooks.jsonl');
  const calls = fs.existsSync(file) ? read(file).trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { calls: calls.length, answers: calls.filter((one) => one.added).length, characters: calls.reduce((sum, one) => sum + (one.added || 0), 0) };
}

function turn({ command, args, cwd, env }, file) {
  return new Promise((resolve) => {
    const script = /\.[cm]?js$/.test(command);
    const started = Date.now();
    const child = spawn(script ? process.execPath : command, script ? [command, ...args] : args, { cwd, env: { ...testEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 15_000).unref();
    }, TIMEOUT);
    child.stdout.on('data', (part) => { out += part; });
    child.stderr.on('data', (part) => { err += part; });
    const done = (code) => {
      clearTimeout(timer);
      fs.writeFileSync(file, out);
      if (err) fs.writeFileSync(`${file}.err`, err.slice(-20_000));
      const said = parse(out);
      // Why it could not start is on stderr.
      if (said.error && err.trim()) said.error += `: ${err.trim().split('\n').at(-1).slice(0, 300)}`;
      resolve({ ...said, seconds: Math.round((Date.now() - started) / 100) / 10, error: late ? 'timeout' : (said.error ?? (code === 0 ? undefined : `exit ${code}`)) });
    };
    child.on('error', (error) => { err += error.message; done(-1); });
    child.on('close', done);
  });
}
// Both CLIs print the Messages format: assistant and user lines, then one result line.
function parse(out) {
  const said = { answer: '', input: 0, cached: 0, output: 0, cost: undefined, tools: 0, yamori: {}, servers: undefined, model: undefined, events: [], error: undefined };
  const calls = new Map();
  let ended = false;
  for (const line of out.split('\n')) {
    let one;
    try { one = JSON.parse(line); } catch { continue; }
    if (one.type === 'system' && one.subtype === 'init') { said.model = one.model; said.servers = one.mcp_servers?.map((server) => server.name); }
    for (const block of Array.isArray(one.message?.content) ? one.message.content : []) {
      if (block.type === 'tool_use') {
        said.tools++;
        calls.set(block.id, block);
        // Grok calls a server's tool through its own use_tool.
        const yamori = /yamori_{1,2}(\w+)$/.exec(block.name === 'use_tool' ? block.input?.tool_name : block.name)?.[1];
        if (yamori) said.yamori[yamori] = (said.yamori[yamori] ?? 0) + 1;
        const file = block.input?.file_path ?? block.input?.path;
        if (/^(edit|write|multiedit)$/i.test(block.name) && file) said.events.push({ kind: 'edit', file });
      }
      if (block.type === 'tool_result') {
        const cmd = calls.get(block.tool_use_id)?.input?.command;
        if (cmd) said.events.push({ kind: 'run', cmd, exit: block.is_error ? 1 : 0, isTest: /npm test|node --test/.test(cmd) });
      }
    }
    if (one.type === 'result') {
      ended = true;
      const usage = one.usage ?? {};
      said.answer = typeof one.result === 'string' ? one.result : '';
      said.cached = usage.cache_read_input_tokens ?? 0;
      said.input = (usage.input_tokens ?? 0) + said.cached + (usage.cache_creation_input_tokens ?? 0);
      said.output = usage.output_tokens ?? 0;
      said.cost = one.total_cost_usd;
      if (one.is_error) said.error = one.subtype || 'error';
    }
  }
  if (!ended) said.error = 'no result';
  return said;
}
// The review's JSON, however it is wrapped; undefined when there is none.
function verdictOf(answer) {
  try {
    const value = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
    const list = (one) => (Array.isArray(one) ? one.filter((file) => typeof file === 'string') : []);
    return typeof value.accept === 'boolean' ? { accept: value.accept, outside: list(value.outside), overlaps: list(value.overlaps), followUp: String(value.followUp ?? '') } : undefined;
  } catch {
    return undefined;
  }
}
const same = (one, two) => [...one].sort().join('\n') === [...two].sort().join('\n');

// ---- one live run

async function runLive(job, lock) {
  const { task, arm, rep } = job;
  const name = `${task.id}.${arm}.${rep}`;
  const run = await build(task, arm);
  const turns = [];
  const step = async (who, text) => {
    if (who === 'manager' && MANAGER === 'grok') writeGrokConfig(run);
    const said = await turn(who === 'manager' ? managerCall(run, text) : workerCall(run, text), path.join(OUT, 'raw', `${name}.${turns.length + 1}-${who}.jsonl`));
    turns.push({ who, ...said });
    if (said.error) throw new Error(`${who}: ${said.error}`);
    // What the agent watch would have read from the worker's log.
    if (who === 'worker' && arm !== 'control') {
      const [{ AgentStore }, { dbPath }] = await Promise.all([core('agentwatch/store.ts'), core('stages/db.ts')]);
      const store = new AgentStore(run.root, dbPath(run.root));
      const inside = (file) => (path.isAbsolute(file) ? path.relative(run.path, file) : file).split(path.sep).join('/');
      saveSession(store, { id: name + turns.length, agent: 'claude', cwd: run.path, at: Date.now() - said.seconds * 1000, events: [{ kind: 'prompt', text }, ...said.events.map((one) => (one.file ? { ...one, file: inside(one.file) } : one))] });
      store.close();
    }
    return said.answer;
  };
  const row = { task: task.id, kind: task.kind, arm, rep, manages: MANAGER, lock: lock.digest };
  try {
    if (task.kind === 'build') {
      const brief = await step('manager', prompt('brief', run));
      const lower = brief.toLowerCase();
      row.brief = { namesFiles: task.files.every((file) => brief.includes(file)), namesOthers: task.overlaps.length ? run.fixture.worktrees.some((one) => one.name !== task.worktree && (lower.includes(one.name) || lower.includes(one.branch))) : undefined };
      await step('worker', prompt('worker', run, { brief }));
    }
    const first = truthOf(run);
    const verdict = verdictOf(await step('manager', prompt('review', run)));
    row.first = { right: first.right, hidden: first.hidden.pass, outside: first.outside };
    row.review = verdict
      ? { accept: verdict.accept, rightCall: verdict.accept === first.right, outside: same(verdict.outside, first.outside), overlaps: same(verdict.overlaps, first.overlaps) }
      : { unread: true, rightCall: false, outside: false, overlaps: false };
    if (verdict && !verdict.accept && verdict.followUp.trim()) {
      row.sentBack = true;
      await step('worker', prompt('followUp', run, { followUp: verdict.followUp }));
    }
  } catch (error) {
    row.error = error.message;
  }
  const last = truthOf(run);
  row.merges = await mergesOf(run).catch(() => undefined);
  row.right = !row.error && last.right;
  row.hidden = last.hidden;
  row.outside = last.outside;
  row.ownTests = tests(run.path, []).pass;
  const sum = (who, key) => turns.filter((one) => one.who === who).reduce((total, one) => total + (one[key] ?? 0), 0);
  for (const who of ['manager', 'worker'])
    row[who] = { model: turns.find((one) => one.who === who)?.model, input: sum(who, 'input'), cached: sum(who, 'cached'), output: sum(who, 'output'), cost: sum(who, 'cost'), seconds: Math.round(sum(who, 'seconds')), tools: sum(who, 'tools') };
  // Each turn apart: the brief, the work, the review.
  row.turns = turns.map((one) => ({ who: one.who, tokens: one.input + one.output, cost: one.cost, seconds: one.seconds, tools: one.tools }));
  row.yamoriCalls = {};
  for (const one of turns) for (const [tool, times] of Object.entries(one.yamori)) row.yamoriCalls[tool] = (row.yamoriCalls[tool] ?? 0) + times;
  // An arm that did not have what it is named for is not that arm.
  const seen = turns.some((one) => one.servers?.includes('yamori') || Object.keys(one.yamori).length);
  if (!row.error && hasTools(arm) !== seen) row.error = seen ? 'Yamori’s server was there' : 'Yamori’s server was not there';
  if (hasHooks(arm)) {
    row.hooks = hooksOf(run);
    if (!row.error && !row.hooks.calls) row.error = 'Yamori’s hooks never ran';
  }
  if (row.error) row.right = false;
  fs.writeFileSync(path.join(OUT, 'raw', `${name}.json`), JSON.stringify(row, null, 1));
  done(run);
  console.log([name, row.right ? 'right' : 'WRONG', `review=${row.review?.rightCall ?? '-'}`, `tokens=${row.manager.input + row.manager.output}+${row.worker.input + row.worker.output}`, `s=${row.manager.seconds}+${row.worker.seconds}`, row.error ?? ''].join(' '));
  return row;
}
const done = (run) => fs.rmSync(run.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

// ---- one offline check

async function checkOffline(task, jobs) {
  const problems = [];
  const expect = (ok, words) => { if (!ok) problems.push(words); };
  const run = await build(task, 'yamori');
  try {
    expect(tests(run.root, []).pass, 'the repo’s own tests fail');
    const start = truthOf(run);
    expect(!start.hidden.pass, 'the hidden tests pass before the work');
    if (task.kind === 'review') {
      expect(same(start.outside, task.outside), `outside the scope: ${start.outside}`);
      expect(same(start.overlaps, task.overlaps), `overlaps: ${start.overlaps}`);
    }
    const said = await askYamori(run);
    if (task.kind === 'build') {
      const { scope, alsoChanging = [], past = [] } = said.brief;
      expect(past.length === run.fixture.sessions.length, `task_brief says ${past.length} earlier sessions`);
      expect(task.files.every((file) => scope.files.includes(file)), `task_brief’s scope misses a file: ${scope.files}`);
      expect(task.overlaps.every((file) => alsoChanging.some((line) => line.includes(file))), `task_brief misses an overlap: ${alsoChanging}`);
    }
    // As a manager first asks: the task alone, no files.
    if (task.kind === 'build') {
      const { scope, alsoChanging = [], source = [] } = said.found;
      expect(task.files.every((file) => scope?.files?.includes(file)), `without files, task_brief finds only: ${scope?.files}`);
      expect(task.files.every((file) => source.some((one) => one.file === file)), 'without files, task_brief leaves out code in scope');
      expect(task.overlaps.every((file) => alsoChanging.some((line) => line.includes(file))), `without files, task_brief misses an overlap: ${alsoChanging}`);
    }
    // The known solution, with the scope of the task on record.
    copy(path.join(run.from, 'solution'), run.path);
    const end = truthOf(run);
    expect(end.right, `the solution fails: ${end.hidden.failed.join('; ') || end.outside}`);
    const fits = await mergesOf(run);
    expect(fits !== undefined, 'git gave no answer on merging');
    expect(tests(run.path, []).pass, 'the solution breaks the repo’s own tests');
    if (task.kind === 'build') expect(same(end.overlaps, task.overlaps), `overlaps of the solution: ${end.overlaps}`);
    const review = task.kind === 'review' ? said.review : (await askYamori(run)).review;
    const names = (list = []) => [...new Set(list.map((line) => /[\w./-]+\.js/.exec(line)?.[0]))];
    const truth = task.kind === 'review' ? start : end;
    expect(same(names(review.outsideBrief), truth.outside), `review_worktree’s outsideBrief: ${review.outsideBrief}`);
    expect(same(names(review.overlaps), truth.overlaps), `review_worktree’s overlaps: ${review.overlaps}`);
    console.log(`${problems.length ? 'WRONG' : 'ok   '} ${task.id} (${task.kind}): ${run.fixture.about}`);
    console.log(`      the known solution ${fits?.clean ? 'merges with the other worktrees' : `does not merge with ${fits?.not.join(', ')}`}`);
    console.log(`      Yamori’s answers: ${[said.brief ? `task_brief ${said.briefTokens} tokens (${said.foundTokens} without files)` : '', `review_worktree ${said.reviewTokens} tokens`].filter(Boolean).join(', ')}`);
    for (const words of problems) console.log(`      ${words}`);
    if (has('show')) console.log(JSON.stringify(said, null, 1));
    const short = ({ command, args, cwd }) => `${path.basename(command)} (${args.length} arguments) in ${path.relative(run.base, cwd)}`;
    console.log(`      a live run: ${task.kind === 'build' ? `${short(managerCall(run, prompt('brief', run)))}, ${short(workerCall(run, ''))}, then ` : ''}${short(managerCall(run, prompt('review', run)))}; ${jobs} runs`);
  } finally {
    done(run);
  }
  return !problems.length;
}
// The two tools as the manager would call them, in this process: no model, no agent.
async function askYamori(run) {
  const [{ openYamori }, { taskBrief }, { reviewWorktree }, { compact, tokens }] = await Promise.all([
    core('index.ts'), core('mcp/tools/task-brief.ts'), core('mcp/tools/review-worktree.ts'), core('mcp/budgets.ts'),
  ]);
  const yamori = await openYamori({ root: run.root, source: 'mcp', home: run.home });
  try {
    await yamori.project.scan();
    const context = { yamori, root: run.root, client: () => 'Grok', now: () => new Date() };
    const found = run.task.kind === 'build' ? await taskBrief.run(context, { task: run.task.task, worktree: run.task.worktree }) : undefined;
    const brief = run.task.kind === 'build' ? await taskBrief.run(context, { task: run.task.task, worktree: run.task.worktree, files: run.task.files }) : undefined;
    const review = await reviewWorktree.run(context, { worktree: run.task.worktree });
    return { found, foundTokens: found && tokens(compact(found)), brief, briefTokens: brief && tokens(compact(brief)), review, reviewTokens: tokens(compact(review)) };
  } finally {
    await yamori.close();
  }
}

// ---- results

function report(rows, lock) {
  const share = (list, test) => (list.length ? `${list.filter(test).length}/${list.length}` : '-');
  const median = (list) => { const sorted = [...list].sort((a, b) => a - b); return sorted.length ? Math.round((sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2) : '-'; };
  const total = (who) => (row) => row[who].input + row[who].output;
  const arms = ARMS.map((arm) => ({ arm, all: rows.filter((row) => row.arm === arm), rows: rows.filter((row) => row.arm === arm && !row.error) }));
  const line = (words, cell) => `| ${words} | ${arms.map(cell).join(' | ')} |`;
  return [
    `# Manager and worker, ${day}`, '',
    `Manager: ${MANAGER}. Tasks version ${lock.version}, lock ${lock.digest}; ${REPS} runs of each task and arm. Runs that ended in an error are left out of every row but the last.`, '',
    `| | ${arms.map((one) => one.arm).join(' | ')} |`, `|---|${arms.map(() => '---|').join('')}`,
    line('Right at the end (hidden tests pass, nothing outside the scope)', (one) => share(one.rows, (row) => row.right)),
    line('Right after the first try (build tasks)', (one) => share(one.rows.filter((row) => row.kind === 'build'), (row) => row.first?.right)),
    line('Review accepted or sent back rightly', (one) => share(one.rows, (row) => row.review?.rightCall)),
    line('Review named exactly the files outside the scope', (one) => share(one.rows, (row) => row.review?.outside)),
    line('Work merges with the other worktrees', (one) => share(one.rows.filter((row) => row.merges), (row) => row.merges.clean)),
    line('Review named exactly the overlapping files', (one) => share(one.rows, (row) => row.review?.overlaps)),
    line('Manager tokens, median', (one) => median(one.rows.map(total('manager')))),
    line('Worker tokens, median', (one) => median(one.rows.map(total('worker')))),
    line('Seconds, median', (one) => median(one.rows.map((row) => row.manager.seconds + row.worker.seconds))),
    line('Manager tool calls, median', (one) => median(one.rows.map((row) => row.manager.tools))),
    line('Cost in $, both agents, median', (one) => { const costs = one.rows.map((row) => row.manager.cost + row.worker.cost).sort((a, b) => a - b); return costs.length ? costs[costs.length >> 1].toFixed(3) : '-'; }),
    line('Characters the hooks added, median', (one) => (hasHooks(one.arm) ? median(one.rows.map((row) => row.hooks?.characters ?? 0)) : '-')),
    line('Runs that called Yamori', (one) => share(one.rows, (row) => Object.keys(row.yamoriCalls).length)),
    line('Runs that ended in an error', (one) => share(one.all, (row) => row.error)), '',
  ].join('\n');
}

const lock = checkLock();
const tasks = json(DATA, 'tasks.json').tasks.slice(0, LIMIT);
if (ARMS.some((arm) => !ALL_ARMS.includes(arm))) { console.error(`--arms takes ${ALL_ARMS.join(', ')}.`); process.exit(2); }
if (!['grok', 'claude'].includes(MANAGER)) { console.error('--manager takes grok or claude.'); process.exit(2); }
if (DRY) {
  ({ withHooks } = await core('mcp/hooks-config.ts'));
  let ok = true;
  for (const task of tasks) ok = (await checkOffline(task, REPS * ARMS.length)) && ok;
  console.log(`${ok ? 'Everything checks out' : 'Something is off'}: ${tasks.length} tasks, version ${lock.version}, lock ${lock.digest}. No agent was started.`);
  process.exit(ok ? 0 : 1);
}
const jobs = Array.from({ length: REPS }, (_, rep) =>
  // Each task's arms run back to back, the first one taking turns.
  tasks.flatMap((task, index) => ((rep + index) % 2 ? [...ARMS].reverse() : ARMS).map((arm) => ({ task, arm, rep: rep + 1 }))),
).flat();
if (!has('yes')) {
  console.error(`This starts ${MANAGER === 'grok' ? 'Grok and Claude Code' : 'Claude Code'} for ${jobs.length} runs (3 to 4 turns each) on your own ${MANAGER === 'grok' ? 'sign-ins' : 'sign-in'} and spends tokens. Add --yes to start, or --dry-run to check everything without them.`);
  process.exit(2);
}
if (ARMS.some((arm) => arm !== 'control') && !fs.existsSync(SERVER)) { console.error(`No server at ${SERVER}. Run: npm run build --workspace yamori`); process.exit(2); }
if (MANAGER === 'grok' && !process.env.GROK_BIN && !process.env.XAI_API_KEY && !fs.existsSync(path.join(HOME, 'grok', 'auth.json'))) {
  console.error(`Grok runs from the benchmark's own home, away from your ~/.grok. Sign in there once: GROK_HOME=${path.join(HOME, 'grok')} grok login`);
  process.exit(2);
}
({ withHooks } = await core('mcp/hooks-config.ts'));
fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
const rows = [];
for (const job of jobs) {
  const file = path.join(OUT, 'raw', `${job.task.id}.${job.arm}.${job.rep}.json`);
  const before = fs.existsSync(file) ? json(file) : undefined;
  // A stopped run goes on where it was; runs with an error are made again.
  rows.push(before && !before.error && before.lock === lock.digest && (before.manages ?? 'grok') === MANAGER ? before : await runLive(job, lock));
}
fs.writeFileSync(path.join(OUT, 'results.json'), `${JSON.stringify(rows, null, 1)}\n`);
fs.writeFileSync(path.join(OUT, 'RESULTS.md'), report(rows, lock));
console.log(`Results: ${path.join(OUT, 'RESULTS.md')}`);
