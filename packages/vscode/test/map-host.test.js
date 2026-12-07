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
  host = await startMapHost(repo, {
    args: ['--cache', path.join(temp, 'cache')],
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
});
