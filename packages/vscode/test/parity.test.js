// VS Code and the browser map are two hosts of one map: the same page (views/stages.js), the
// same core controller (stages/controller.ts) and the same agent side (agentwatch/link.ts).
// Given the same project, the same agent log and the same requests, they must post the page
// the same messages. Any other difference fails here, so it gets fixed or added below with
// its reason. Example data only (Ledgerly).
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { activate, startMapHost } = require('./helpers/hosts');

const PACKAGE_DIR = path.join(__dirname, '..');
const LOG = path.join(__dirname, '..', '..', 'core', 'test', 'fixtures', 'agentwatch', 'claude-basic.jsonl');
const SESSION = '0c1a0de0-0000-4000-8000-00000000c1a0';
// One fixed author and date, so both copies' commits are the same commits.
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Ledgerly Dev',
  GIT_AUTHOR_EMAIL: 'dev@ledgerly.example',
  GIT_COMMITTER_NAME: 'Ledgerly Dev',
  GIT_COMMITTER_EMAIL: 'dev@ledgerly.example',
  GIT_AUTHOR_DATE: '2026-12-01T09:00:00Z',
  GIT_COMMITTER_DATE: '2026-12-01T09:00:00Z',
};

// Differences that are the hosts', on purpose, each with its reason. Message types only one
// host posts:
const ONLY_VSCODE = new Set([]);
const ONLY_BROWSER = new Set([]);
// Posted by background work whenever it runs (Yamori's gecko at an AI CLI wording job, such as
// naming the processes after map/parts): in either host, at no fixed point between requests.
const BACKGROUND = new Set(['map/activity']);
// Fields that differ by host (message type → dotted paths):
const HOST_FIELDS = {
  // The browser map edits no files: a change's Apply is VS Code's, or your agent's. Nor has it
  // your agent's terminal, so its plan view offers no "Approve & implement" and a note is a note.
  'map/shell': ['state.canApplySteer', 'state.canApprovePlan', 'state.terminalChat'],
};
const drop = (message, paths = []) => {
  const copy = structuredClone(message);
  for (const dotted of paths) {
    const keys = dotted.split('.'), last = keys.pop();
    const holder = keys.reduce((value, key) => value?.[key], copy);
    if (holder && typeof holder === 'object') delete holder[last];
  }
  return copy;
};

const until = async (check, what, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(check(), what);
};
// What a host posted, with what differs by nature taken out: the folder's path (also as the
// agent's log folder name) and the times (a worktree list's tag is a hash with them in it).
const VOLATILE = new Set(['tag', 'at', 'ts', 'now', 'lastSync', 'generatedAt', 'updatedAt', 'took', 'elapsed', 'lastAt']);
const logDir = (root) => path.resolve(root).replace(/[^A-Za-z0-9]/g, '-');
function normal(value, root) {
  if (typeof value === 'string') return value.split(root).join('<root>').split(logDir(root)).join('<root>');
  if (Array.isArray(value)) return value.map((item) => normal(item, root));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !VOLATILE.has(key))
        .map(([key, item]) => [key, normal(item, root)]),
    );
  return value;
}

// One copy of the project for a host: a mapped Ledgerly folder in git, and one Claude Code
// session log for it under the shared home, its times moved by the same amount for both.
async function project(proto, root, home, moved) {
  await fs.cp(proto, root, { recursive: true });
  await fs.rm(path.join(root, '.git'), { recursive: true, force: true });
  // One AI call, so where its prompt comes from is answered by both (lineage, L3).
  await fs.appendFile(
    path.join(root, 'agent', 'planner.py'),
    '\nimport openai\n\n\ndef ask(goal):\n    client = openai.OpenAI()\n    return client.chat.completions.create(model="gpt-5.2", messages=[{"role": "system", "content": PLAN_PROMPT}, {"role": "user", "content": f"Plan the steps for: {goal}"}])\n',
  );
  await fs.writeFile(path.join(root, '.gitignore'), '.yamori/\n');
  const git = (...args) => childProcess.execFileSync('git', args, { cwd: root, env: { ...process.env, ...GIT_ENV }, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'Add the refund planner');
  // Two worktrees that both change the refund planner, not committed (the fixed commit date
  // would make a commit's worktree a quiet one some day).
  for (const name of ['cheaper', 'students']) {
    const tree = path.join(root, '..', name);
    git('worktree', 'add', '-q', '-b', `feat/${name}`, tree);
    await fs.appendFile(path.join(tree, 'agent', 'planner.py'), `\n\ndef ${name}(goal):\n    return goal\n`);
  }
  const lines = (await fs.readFile(LOG, 'utf8')).trim().split('\n');
  const log = lines
    .map((line) => {
      // The log's /repo paths become this copy's, in the platform's own form (as an agent on
      // Windows writes them).
      const record = JSON.parse(line, (_key, value) =>
        typeof value === 'string' && /^\/repo(\/|$)/.test(value) ? path.join(root, ...value.slice(5).split('/')) : value,
      );
      if (record.timestamp) record.timestamp = new Date(Date.parse(record.timestamp) + moved).toISOString();
      return JSON.stringify(record);
    })
    .join('\n');
  const dir = path.join(home, '.claude', 'projects', logDir(root));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${SESSION}.jsonl`), `${log}\n`);
}

// The page's messages to a host, in order, and what the host posted back for each.
const REQUESTS = [
  { message: { type: 'ready' }, answers: ['map/shell', 'map/system', 'map/agentView'] },
  { message: { type: 'agentView/timeline' }, answers: ['map/timeline'] },
  { message: { type: 'agentView/rules' }, answers: ['map/rules'] },
  // The parts with the calls between them, and the reader's file (wiring, M2).
  { message: { type: 'map/parts', req: 91 }, answers: ['map/parts'] },
  { message: { type: 'map/asset', req: 92, file: 'main.py' }, answers: ['map/asset'] },
  { message: { type: 'map/flow', req: 93, q: 'run each step' }, answers: ['map/flow'] },
  { message: { type: 'map/models', req: 94 }, answers: ['map/models'] },
  { message: { type: 'map/aiCall', req: 95, id: 'not-a-call' }, answers: ['map/aiCall'] },
  { message: { type: 'map/mlModel', req: 96, id: 'not-a-model' }, answers: ['map/mlModel'] },
  // Logic on the map: what each part, stage and step holds, and one function's marks (E2).
  { message: { type: 'map/logic', req: 97 }, answers: ['map/logic'] },
  { message: { type: 'map/logicFor', req: 98, file: 'main.py', symbol: 'main' }, answers: ['map/logicFor'] },
  { message: { type: 'map/process', req: 99, file: 'main.py', symbol: 'main' }, answers: ['map/process'] },
  { message: { type: 'map/process', req: 100, file: 'agent/planner.py', symbol: 'ask' }, answers: ['map/process'] },
  // A step's pseudocode in short: a step the map does not have says so, with no model asked.
  { message: { type: 'map/plain', req: 101, part: 'none', stage: 'none', position: 0 }, answers: ['map/plain'] },
  { message: { type: 'map/where', req: 102, part: 'none', stage: 'none', position: 0 }, answers: ['map/where'] },
  // A commit's behaviour words: a question the map does not have says so, with no model asked.
  { message: { type: 'map/asksWords', req: 103, id: 999999 }, answers: ['map/asksWords'] },
  // Past agent sessions: a search, reading progress, sessions at a place, a commit's session.
  { message: { type: 'map/sessions', req: 104, q: 'refund' }, answers: ['map/sessions'] },
  { message: { type: 'map/sessionIndex', req: 105 }, answers: ['map/sessionIndex'] },
  { message: { type: 'map/pastSessions', req: 106, part: 'none' }, answers: ['map/pastSessions'] },
  { message: { type: 'map/commitSession', req: 107, sha: 'f'.repeat(40) }, answers: ['map/commitSession'] },
  // The two worktrees: the list, one's facts, what it changes in behaviour, its words and its account (no CLI
  // here to write them).
  // The same for one that is not there.
  { message: { type: 'map/worktrees', req: 108 }, answers: ['map/worktrees'] },
  { message: { type: 'map/worktreeReview', req: 109, name: 'students' }, answers: ['map/worktreeReview'] },
  { message: { type: 'map/worktreeChanges', req: 110, name: 'students' }, answers: ['map/worktreeChanges'] },
  { message: { type: 'map/worktreeWords', req: 111, name: 'students' }, answers: ['map/worktreeWords'] },
  { message: { type: 'map/worktreeChanges', req: 112, name: 'nobody' }, answers: ['map/worktreeChanges'] },
  { message: { type: 'map/worktreeAccount', req: 117, name: 'students' }, answers: ['map/worktreeAccount'] },
  // The story of each part it changes, and the one line of every part.
  { message: { type: 'map/worktreeStory', req: 217, name: 'students' }, answers: ['map/worktreeStory'] },
  { message: { type: 'map/worktreeStory', req: 218, name: 'nobody' }, answers: ['map/worktreeStory'] },
  { message: { type: 'map/partLines', req: 219 }, answers: ['map/partLines'] },
  // Where the two meet, and with one name only: nothing to ask.
  { message: { type: 'map/worktreeMeets', req: 118, names: ['cheaper', 'students'] }, answers: ['map/worktreeMeets'] },
  { message: { type: 'map/worktreeMeets', req: 119, names: ['students'] }, answers: ['map/worktreeMeets'] },
  // The agents it could be sent to and a message to one of them: Orca is not here, so nobody is there and
  // nothing is sent. The same for a feature that is not there.
  { message: { type: 'map/worktreeAgents', req: 120, names: ['students'] }, answers: ['map/worktreeAgents'] },
  { message: { type: 'map/worktreeSend', req: 121, names: ['students'], note: 'Run the tests.', agent: 'a1' }, answers: ['map/worktreeSend'] },
  { message: { type: 'map/worktreeSend', req: 123, names: ['students'], note: 'Yes.', agent: 'a1', reply: 'm1' }, answers: ['map/worktreeSend'] },
  { message: { type: 'map/worktreeSend', req: 122, names: ['nobody'], note: 'Run the tests.', agent: 'a1' }, answers: ['map/worktreeSend'] },
  // Its thread of messages, and all of them in one.
  { message: { type: 'map/worktreeThread', req: 115, name: 'students' }, answers: ['map/worktreeThread'] },
  { message: { type: 'map/worktreeThread', req: 116, name: '*' }, answers: ['map/worktreeThread'] },
  // The plan its agent wrote, handed over by the page: no CLI here to list its steps.
  { message: { type: 'map/worktreePlan', req: 113, name: 'students', text: '# Student price\n1. Change src/price.ts' }, answers: ['map/worktreePlan'] },
];
// Until a host has posted nothing new for a moment (what it posts by itself has arrived).
async function quiet(host, ms = 500) {
  const end = Date.now() + 15_000;
  let seen = -1, since = Date.now();
  while (Date.now() < end) {
    if (host.posted.length !== seen) [seen, since] = [host.posted.length, Date.now()];
    else if (Date.now() - since >= ms) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
async function converse(host) {
  const replies = [];
  await quiet(host);
  for (const { message, answers } of REQUESTS) {
    const from = host.posted.length;
    await host.send({ type: 'stages', message });
    const got = () => host.posted.slice(from);
    await until(() => answers.every((type) => got().some((posted) => posted.type === type)), `${host.name}: ${message.type} answered`);
    // Anything else it posts for this request comes within a moment.
    await quiet(host);
    replies.push({ request: message.type, posted: got() });
  }
  return replies;
}

test('VS Code and the browser map answer the same requests with the same messages', { timeout: 180_000 }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-parity-')));
  const home = path.join(temp, 'home');
  await fs.mkdir(home);
  const saved = { ...process.env };
  // One cleanup, in order: the hosts stop before their folders go (Windows removes no folder a
  // running host or an open database holds).
  const stops = [];
  t.after(async () => {
    for (const stop of stops.reverse()) await stop().catch(() => {});
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  });
  // Both hosts: this home, and no agent CLI to find (no model call can start).
  const nowhere = path.join(temp, 'no-cli');
  const env = {
    HOME: home,
    YAMORI_HOME: path.join(home, '.yamori'),
    YAMORI_USER_DIR: path.join(home, '.yamori-user'),
    YAMORI_CLAUDE_PATH: path.join(nowhere, 'claude'),
    YAMORI_CODEX_PATH: path.join(nowhere, 'codex'),
    YAMORI_CURSOR_PATH: path.join(nowhere, 'cursor-agent'),
    // No Orca to ask either, whatever runs on this machine.
    YAMORI_ORCA_PATH: path.join(nowhere, 'orca'),
  };
  Object.assign(process.env, env);
  // The local agent off in both (VS Code's setting below; the browser map reads Yamori's config).
  await fs.mkdir(env.YAMORI_HOME, { recursive: true });
  await fs.writeFile(path.join(env.YAMORI_HOME, 'config.json'), JSON.stringify({ localAgent: { enabled: false } }));

  // A mapped Ledgerly project (core's test helper), copied once per host.
  const { mapped } = require('../../core/test/helpers/mapped.cjs');
  const { closeStageDb, dbPath } = require('yamori/internal/stages/db');
  const proto = await mapped();
  closeStageDb(dbPath(proto.root));
  stops.push(async () => proto.cleanup());
  const roots = { vscode: path.join(temp, 'vscode', 'ledgerly'), browser: path.join(temp, 'browser', 'ledgerly') };
  // The session ended an hour ago.
  const times = (await fs.readFile(LOG, 'utf8')).match(/"timestamp":"[^"]+"/g).map((text) => Date.parse(text.slice(13, -1)));
  const moved = Date.now() - 60 * 60_000 - Math.max(...times);
  for (const root of Object.values(roots)) await project(proto.root, root, home, moved);

  // VS Code: the extension from source, agent logs on, the local agent off; Your System opened
  // from the Explorer's folder menu.
  const record = await activate(path.join(PACKAGE_DIR, 'src', 'extension.js'), roots.vscode, path.join(temp, 'storage'), {
    'agentWatch.enabled': true,
    'watcher.enabled': false,
  });
  stops.push(() => Promise.all(record.context.subscriptions.map((item) => item?.dispose?.())));
  // As in use: VS Code reads the agent logs when it starts, before you open the map (the map
  // once dropped what it read then). A slower machine only makes this check weaker.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await record.commands.get('yamori.stages.open')(record.vscode.Uri.file(roots.vscode));
  await until(() => record.panels.some((panel) => panel.type === 'yamoriSystem'), 'Your System opened');
  // Its first scan done, as the browser map's is before it serves the page.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const panel = record.panels.find((item) => item.type === 'yamoriSystem');
  // What VS Code's webview carries is JSON, as the browser's event stream is.
  const vscode = {
    name: 'VS Code',
    get posted() {
      return panel.posted.map((message) => JSON.parse(JSON.stringify(message)));
    },
    send: async (message) => {
      for (const handler of panel.handlers) await handler(message);
    },
  };

  // The browser map: the same folder layout, its agent logs read (--agents).
  const browser = await startMapHost(roots.browser, {
    args: ['--agents', '--cache', path.join(temp, 'cache')],
    env: { PATH: process.env.PATH, ...env },
  });
  stops.push(() => browser.stop());
  browser.name = 'the browser map';

  // The same page: the browser's is VS Code's, plus its bridge to the host (in place of
  // acquireVsCodeApi, with connect-src for it) and VS Code's theme colours.
  const nonceFree = (html) => html.replace(/nonce-[^']+'/g, "nonce-'").replace(/nonce="[^"]*"/g, 'nonce=""');
  const bridged = browser.page
    .replace("default-src 'none'; connect-src 'self';", "default-src 'none';")
    .replace('window.__fakeApi()', 'acquireVsCodeApi()')
    .replace(/<body data-palette="([^"]*)" class="[^"]*"><style nonce="[^"]*">body\{[^<]*\}<\/style>/, '<body data-palette="$1">')
    .replace(/<script nonce="[^"]*">const __t = [\s\S]*?<\/script><section id="stages-view">/, '<section id="stages-view">');
  assert.equal(nonceFree(bridged), nonceFree(panel.webview.html), "the browser map's page is VS Code's");

  const replies = { vscode: await converse(vscode), browser: await converse(browser) };
  const types = (name) => replies[name].map((reply) => [reply.request, [...new Set(reply.posted.map((posted) => posted.type).filter((type) => !BACKGROUND.has(type)))].sort()]);
  if (process.env.YAMORI_PARITY_DUMP)
    await fs.writeFile(
      process.env.YAMORI_PARITY_DUMP,
      JSON.stringify({ vscode: normal(replies.vscode, roots.vscode), browser: normal(replies.browser, roots.browser) }, null, 1),
    );
  // The fixture did its work: both worktrees change the planner.
  const { worktrees, overlaps } = replies.vscode.flatMap((reply) => reply.posted).findLast((posted) => posted.type === 'map/worktrees');
  assert.deepEqual(worktrees.map((item) => item.name), ['cheaper', 'students']);
  assert.deepEqual(overlaps.map((one) => one.file), ['agent/planner.py']);
  const sending = replies.vscode.flatMap((reply) => reply.posted).filter((posted) => ['map/worktreeAgents', 'map/worktreeSend'].includes(posted.type));
  assert.deepEqual(sending.map((posted) => [posted.req, posted.status]), [[120, 'none'], [121, 'gone'], [123, 'gone'], [122, 'missing']], 'nobody is written to');
  const without = (list, only) => list.map(([request, posted]) => [request, posted.filter((type) => !only.has(type))]);
  assert.deepEqual(without(types('vscode'), ONLY_VSCODE), without(types('browser'), ONLY_BROWSER), 'the same kinds of messages');
  // Each kind's last message, the same once paths and times are out.
  for (const [index, { message }] of REQUESTS.entries())
    for (const type of new Set(replies.vscode[index].posted.map((posted) => posted.type))) {
      if (ONLY_VSCODE.has(type) || BACKGROUND.has(type)) continue;
      const last = (name, root) =>
        drop(normal(replies[name][index].posted.filter((posted) => posted.type === type).at(-1), root), HOST_FIELDS[type]);
      assert.deepEqual(last('vscode', roots.vscode), last('browser', roots.browser), `${message.type}: ${type} differs`);
    }
});
