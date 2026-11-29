// The npm package as users get it (core spec §11 and C7): builds core, packs it, checks
// what the tarball holds and its size, then runs `npx <tarball> explain <file>` in a
// copy of the agent-repo fixture with a cached explanation. Needs the npm registry for
// the four runtime dependencies. Run from packages/core: `npm run pack:check`.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const CORE = path.join(import.meta.dirname, '..');
const MAX_BYTES = 6 * 1024 * 1024;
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
  console.log('pack-check: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
