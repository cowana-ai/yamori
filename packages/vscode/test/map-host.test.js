// The browser map host (scripts/map-host.mjs) answers the map's agent requests through core's
// agentwatch/link.ts, as VS Code does. Without --agents it once dropped them all, so its
// timeline (the river under the map) never loaded; VS Code shows it from git alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { startMapHost } = require('./helpers/hosts');
const FIXTURE = path.join(__dirname, '..', '..', 'core', 'test', 'fixtures', 'agent-repo');
const run = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, stdio: 'ignore' });

test('the browser map answers the timeline from git alone, without --agents', { timeout: 60_000 }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-map-host-'));
  let host;
  // The host stops before its folder goes (Windows removes no folder a running host holds).
  t.after(async () => {
    await host?.stop();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  const repo = path.join(temp, 'ledgerly');
  await fs.cp(FIXTURE, repo, { recursive: true });
  run(repo, 'init', '-q');
  run(repo, 'add', '-A');
  run(repo, '-c', 'user.name=Ledgerly Dev', '-c', 'user.email=dev@ledgerly.example', 'commit', '-q', '-m', 'Add the refund planner');
  const home = path.join(temp, 'home');
  await fs.mkdir(home);
  // --no-agents: the timeline from git alone, and no agent logs read.
  host = await startMapHost(repo, {
    args: ['--cache', path.join(temp, 'cache'), '--no-agents'],
    env: { PATH: process.env.PATH, HOME: home, YAMORI_HOME: path.join(home, '.yamori') },
  });
  const sent = await host.send({ type: 'stages', message: { type: 'agentView/timeline' } });
  assert.equal(sent.status, 204);
  const end = Date.now() + 20_000;
  while (!host.posted.some((message) => message.type === 'map/timeline') && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    host.posted.some((message) => message.type === 'map/timeline'),
    `the timeline answered (seen: ${[...new Set(host.posted.map((message) => message.type))].join(', ')})`,
  );
  assert.doesNotMatch(host.output(), /Reading Claude Code and Codex logs/);
});

test('the browser map writes notes to the Obsidian vault set in ~/.yamori/config.json (yamori config, or shared by VS Code)', { timeout: 60_000 }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-map-host-'));
  let host;
  t.after(async () => {
    await host?.stop();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  const repo = path.join(temp, 'ledgerly');
  await fs.cp(FIXTURE, repo, { recursive: true });
  run(repo, 'init', '-q');
  const home = path.join(temp, 'home'), vault = path.join(temp, 'Vault');
  await fs.mkdir(path.join(home, '.yamori'), { recursive: true });
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });
  await fs.writeFile(path.join(home, '.yamori', 'config.json'), JSON.stringify({ obsidianVault: vault }));
  host = await startMapHost(repo, {
    args: ['--cache', path.join(temp, 'cache'), '--no-agents'],
    env: { PATH: process.env.PATH, HOME: home, YAMORI_HOME: path.join(home, '.yamori') },
  });
  assert.equal((await host.send({ type: 'stages', message: { type: 'ready' } })).status, 204);
  const end = Date.now() + 20_000;
  const shell = () => host.posted.findLast((message) => message.type === 'map/shell');
  while (!shell() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(shell(), `the map answered (seen: ${[...new Set(host.posted.map((message) => message.type))].join(', ')})`);
  assert.equal(shell().state.vault.obsidian, true, 'notes in Obsidian, not .yamori/notes');
  assert.equal(shell().state.vault.dir, path.join(vault, 'Yamori', 'ledgerly'));
});

test("the browser map puts a plan from Claude Code's plan mode on the Plan canvas, as VS Code does", { timeout: 60_000 }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-map-host-')));
  const repo = path.join(temp, 'ledgerly');
  await fs.cp(FIXTURE, repo, { recursive: true });
  run(repo, 'init', '-q');
  run(repo, 'add', '-A');
  run(repo, '-c', 'user.name=Ledgerly Dev', '-c', 'user.email=dev@ledgerly.example', 'commit', '-q', '-m', 'Add the refund planner');
  const home = path.join(temp, 'home');
  // Claude Code's session log for this folder, ending plan mode with ExitPlanMode (example data).
  const logs = path.join(home, '.claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
  await fs.mkdir(logs, { recursive: true });
  const plan = '## Plan\n\n1. In `agent/planner.py`, make `plan` return no steps for an empty goal.\n2. Add a test for it.';
  const cache = path.join(temp, 'cache');
  let host;
  t.after(async () => {
    await host?.stop();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  host = await startMapHost(repo, {
    args: ['--cache', cache],
    // No AI CLI here: the review is the agent's own words only.
    // HOME, and USERPROFILE for Windows (where Claude Code keeps its logs).
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      YAMORI_HOME: path.join(home, '.yamori'),
      YAMORI_CLAUDE_PATH: path.join(temp, 'no-cli', 'claude'),
      YAMORI_CODEX_PATH: path.join(temp, 'no-cli', 'codex'),
      YAMORI_CURSOR_PATH: path.join(temp, 'no-cli', 'cursor-agent'),
    },
  });
  // The agent finishes its plan while the map is open.
  await fs.writeFile(
    path.join(logs, 'c1.jsonl'),
    [
      { type: 'user', cwd: repo, sessionId: 'c1', timestamp: new Date().toISOString(), message: { content: 'Plans with no goal should do nothing.' } },
      { type: 'assistant', cwd: repo, sessionId: 'c1', timestamp: new Date().toISOString(), message: { content: [
        { type: 'thinking', thinking: "I'll assume an empty goal means a goal of only spaces too." },
        { type: 'tool_use', name: 'ExitPlanMode', input: { plan } },
      ] } },
    ].map((record) => `${JSON.stringify(record)}\n`).join(''),
  );
  const current = async () => {
    for (const dir of await fs.readdir(path.join(cache, 'projects')).catch(() => [])) {
      const plans = JSON.parse(await fs.readFile(path.join(cache, 'projects', dir, 'plan.json'), 'utf8').catch(() => '{}'));
      if (plans.current) return plans.current;
    }
    return undefined;
  };
  const end = Date.now() + 20_000;
  let found;
  while (!(found = await current()) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(found?.origin, 'native', 'the plan is on the Plan canvas');
  assert.equal(found.native.agent, 'claude');
  assert.ok(found.steps.some((step) => step.file === 'agent/planner.py'), 'its step on agent/planner.py');
  assert.equal(found.native.steps, 'rules', 'no AI CLI: its steps read from its Markdown (core project/plan-steps.ts needs one)');
  const shown = Date.now() + 5000;
  while (!host.posted.some((message) => message.type === 'map/showPlan') && Date.now() < shown)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(host.posted.some((message) => message.type === 'map/showPlan'), 'and the map opens it');
  // By default (no flag) the map reads this folder's agent logs too, and says so once.
  assert.equal(host.output().match(/Reading Claude Code and Codex logs for ledgerly on this machine \(--no-agents to stop\)\./g)?.length, 1);
  // What you asked and what it said it assumed, read from the plan's session log.
  const reviewed = Date.now() + 20_000;
  while (!(await current())?.review && Date.now() < reviewed) await new Promise((resolve) => setTimeout(resolve, 200));
  const { review } = await current();
  assert.equal(review?.asked, 'Plans with no goal should do nothing.');
  assert.deepEqual(review.said, ["I'll assume an empty goal means a goal of only spaces too."]);
  assert.equal(review.model, false);
});
