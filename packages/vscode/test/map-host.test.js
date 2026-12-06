// The browser map host (scripts/map-host.mjs) answers the map's agent requests through core's
// agentwatch/link.ts, as VS Code does. Without --agents it once dropped them all, so its
// timeline (the river under the map) never loaded; VS Code shows it from git alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'map-host.mjs');
const FIXTURE = path.join(__dirname, '..', '..', 'core', 'test', 'fixtures', 'agent-repo');
const run = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, stdio: 'ignore' });

test('the browser map answers the timeline from git alone, without --agents', { timeout: 60_000 }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-map-host-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'ledgerly');
  await fs.cp(FIXTURE, repo, { recursive: true });
  run(repo, 'init', '-q');
  run(repo, 'add', '-A');
  run(repo, '-c', 'user.name=Ledgerly Dev', '-c', 'user.email=dev@ledgerly.example', 'commit', '-q', '-m', 'Add the refund planner');
  const home = path.join(temp, 'home');
  await fs.mkdir(home);
  const port = String(47_000 + Math.floor(Math.random() * 2000));
  const child = childProcess.spawn(process.execPath, [SCRIPT, repo, '--port', port, '--cache', path.join(temp, 'cache'), '--new'], {
    env: { PATH: process.env.PATH, HOME: home, YAMORI_HOME: path.join(home, '.yamori') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = new AbortController();
  t.after(() => {
    stop.abort();
    child.kill();
  });
  let output = '';
  const url = await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const found = /(http:\/\/localhost:\d+)\//.exec(output);
      if (found) resolve(found[1]);
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('exit', (code) => reject(new Error(`the map host stopped (${code}): ${output}`)));
  });

  const page = await (await fetch(`${url}/`)).text();
  const token = /const __t = ("[^"]+")/.exec(page)?.[1];
  assert.ok(token, 'the page carries its token');
  const t0 = JSON.parse(token);
  const events = await fetch(`${url}/events?t=${encodeURIComponent(t0)}`, { signal: stop.signal });
  const reader = events.body.getReader();
  const seen = [];
  const answered = (async () => {
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return false;
      buffer += Buffer.from(value).toString('utf8');
      for (const line of buffer.split('\n')) if (line.startsWith('data: ')) seen.push(JSON.parse(line.slice(6)).type);
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
      if (seen.includes('map/timeline')) return true;
    }
  })();
  const sent = await fetch(`${url}/msg`, {
    method: 'POST',
    headers: { 'x-yamori': t0 },
    body: JSON.stringify({ type: 'stages', message: { type: 'agentView/timeline' } }),
  });
  assert.equal(sent.status, 204);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), 20_000).unref());
  assert.equal(await Promise.race([answered, timeout]), true, `the timeline answered (seen: ${[...new Set(seen)].join(', ')})`);
});
