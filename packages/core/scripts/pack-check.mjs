// The npm package as users get it (core spec §11 and C7): builds core, packs it, checks
// what the tarball holds and its size, then runs `npx <tarball> explain <file>` in a
// copy of the agent-repo fixture with a cached explanation, and `yamori serve` from the
// installed package until it answers with the map page (dist/map-host.mjs). Needs the npm registry for
// the four runtime dependencies. Run from packages/core: `npm run pack:check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const CORE = path.join(import.meta.dirname, '..');
// The tree-sitter grammars (4.3 MB) and the browser map (dist/map-host.mjs, ~3.6 MB: the
// extension's map page and core, unminified because the page's scripts are function source).
const MAX_BYTES = 11 * 1024 * 1024;
const windows = process.platform === 'win32';
const npm = (args, options = {}) =>
  execFileSync(windows ? 'npm.cmd' : 'npm', args, { cwd: CORE, encoding: 'utf8', shell: windows, ...options });
const fail = (message) => {
  console.error(`pack-check: ${message}`);
  process.exit(1);
};

npm(['run', 'build'], { stdio: ['ignore', 'ignore', 'inherit'] });
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-pack-')));
try {
  const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', temp]));
  const allowed = (file) =>
    file.startsWith('dist/') ||
    file.startsWith('assets/tree-sitter/') ||
    ['package.json', 'README.md', 'LICENSE'].includes(file);
  const stray = packed.files.map((file) => file.path).filter((file) => !allowed(file));
  if (stray.length) fail(`unexpected files in the package: ${stray.join(', ')}`);
  for (const needed of [
    'dist/bin.js',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/map-host.mjs',
    'dist/vendor/katex.min.js',
    'assets/tree-sitter/tree-sitter.wasm',
    'LICENSE',
  ])
    if (!packed.files.some((file) => file.path === needed)) fail(`${needed} is missing from the package`);
  if (packed.unpackedSize > MAX_BYTES) fail(`unpacked size ${packed.unpackedSize} is over ${MAX_BYTES}`);
  console.log(
    `${packed.filename}: ${packed.files.length} files, ${(packed.unpackedSize / 1e6).toFixed(2)} MB unpacked`,
  );

  // A project with one cached explanation, in its own Yamori home.
  const root = path.join(temp, 'repo');
  const home = path.join(temp, 'home');
  fs.cpSync(path.join(CORE, 'test', 'fixtures', 'agent-repo'), root, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  process.env.YAMORI_HOME = home;
  const graph = require('../src/project/graph.cjs');
  const engine = require('../src/engine/engine.cjs');
  const rel = 'agent/actor.py';
  const text = fs.readFileSync(path.join(root, rel), 'utf8');
  const store = await graph.storeDirFor(path.join(home, 'cache'), root);
  await graph.updateStoreFile(store, 'explanations', (all) => ({
    ...all,
    [rel]: {
      logic: {
        title: 'Actor',
        summary: 'Acts on a plan.',
        hash: engine.hash(text),
        sections: [
          { title: 'Act on a plan', startLine: 1, endLine: 5, pseudocode: 'For each step in the plan:\n    run it' },
        ],
      },
    },
  }));

  // As in the docs: `npx ./yamori-0.1.0.tgz …` from the tarball's folder (an absolute
  // path would be run as a program).
  const npx = (args) =>
    spawnSync(windows ? 'npx.cmd' : 'npx', ['--yes', `./${packed.filename}`, '--root', root, ...args], {
      cwd: temp,
      encoding: 'utf8',
      shell: windows,
      env: { ...process.env, YAMORI_HOME: home, npm_config_cache: path.join(temp, 'npm-cache'), NO_COLOR: '1' },
    });
  const explain = npx(['explain', rel]);
  if (explain.status !== 0) fail(`npx explain exited ${explain.status}\n${explain.stdout}\n${explain.stderr}`);
  if (!explain.stdout.includes('1. Act on a plan  L1–5')) fail(`npx explain printed:\n${explain.stdout}`);
  const stages = npx(['stages', '--json']);
  if (stages.status !== 3) fail(`npx stages (no map) exited ${stages.status}, not 3\n${stages.stdout}${stages.stderr}`);
  for (const run of [explain, stages])
    if (/ExperimentalWarning/.test(run.stderr)) fail(`a command printed ExperimentalWarning:\n${run.stderr}`);
  console.log(explain.stdout.trim());

  // The browser map from the installed package, without the source checkout: `yamori serve`
  // starts the bundled dist/map-host.mjs, which answers with the page.
  const install = path.join(temp, 'install');
  npm(['install', '--prefix', install, '--no-audit', '--no-fund', path.join(temp, packed.filename)], {
    cwd: temp,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, npm_config_cache: path.join(temp, 'npm-cache') },
  });
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const serve = spawn(
    process.execPath,
    [path.join(install, 'node_modules', 'yamori', 'dist', 'bin.js'), 'serve', root, '--port', String(port)],
    // Not started inside temp: Windows can't remove a folder a process runs in.
    { cwd: CORE, env: { ...process.env, YAMORI_HOME: home, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let said = '';
  serve.stdout.on('data', (chunk) => (said += chunk));
  serve.stderr.on('data', (chunk) => (said += chunk));
  const page = () =>
    new Promise((resolve) =>
      http
        .get(`http://127.0.0.1:${port}/`, (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve(res.statusCode === 200 ? body : ''));
        })
        .on('error', () => resolve('')),
    );
  let body = '';
  try {
    for (const end = Date.now() + 60_000; !body && Date.now() < end && serve.exitCode === null; )
      body = (await page()) || (await new Promise((resolve) => setTimeout(() => resolve(''), 250)));
  } finally {
    // Wait for it to end; its map host ends on its own once the channel to it closes.
    const ended = new Promise((resolve) => (serve.exitCode !== null ? resolve() : serve.once('exit', resolve)));
    serve.kill();
    await ended;
  }
  if (!body.includes('<title>Yamori stages')) fail(`yamori serve did not answer with the map page\n${said}`);
  if (!body.includes('katex')) fail('the map page has no KaTeX (dist/vendor/katex.min.js)');
  console.log(`yamori serve: the map page (${(body.length / 1e6).toFixed(2)} MB) from the installed package`);
  console.log('pack-check: ok');
} finally {
  // On Windows a file stays locked for a moment after the process that held it (the map
  // host and its database) ends: retry instead of failing a check that passed.
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
