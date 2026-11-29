// One-time mapping of the benchmark projects (core spec §12, "Pre-mapping"): stages from
// each entry in projects.json, then pseudocode for every source file, through the
// `yamori` CLI and your own provider sign-in. Costs tokens; asks once before starting
// unless --yes. Writes what it cost to <out>/premap.json (from each project's
// model_calls table), which report.js turns into the payback line.
// node scripts/bench-mcp/premap.mjs [--project id,id] [--provider claude|codex|cursor] [--model m] [--par n] [--out dir] [--yes]
// --no-stages makes only the pseudocode (for a project whose stages are already mapped).
// Files that already have current pseudocode are skipped, so a stopped run can resume.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const day = new Date().toISOString().slice(0, 10);
const OUT = path.resolve(arg('out', path.join(HERE, 'results', day)));
const PROJECTS_DIR = path.resolve(arg('projects-dir', path.join(HERE, 'projects')));
const HOME = path.resolve(process.env.BENCH_HOME || path.join(HERE, 'home'));
const BIN = path.resolve(process.env.YAMORI_BIN || path.join(ROOT, 'packages', 'core', 'dist', 'bin.js'));
const only = arg('project')?.split(',');
const par = Number(arg('par', 3));
const provider = arg('provider');
const model = arg('model');
const projects = JSON.parse(fs.readFileSync(path.join(HERE, 'projects.json'), 'utf8'));
const SOURCE = /\.(py|ts|tsx|js|go|rs|java)$/;
const TESTS = /(^|\/)(test|tests|testdata|__tests__|vendor|node_modules|examples?|docs?)\/|_test\.go$|\.test\.ts$|\.d\.ts$/;

const yamori = (cwd, args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, '--root', cwd, ...args], {
      env: { ...process.env, YAMORI_HOME: HOME },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('close', (code) => resolve({ code, out, err }));
  });
const choice = [...(provider ? ['--provider', provider] : []), ...(model ? ['--model', model] : [])];

if (!fs.existsSync(BIN)) {
  console.error(`No CLI at ${BIN}. Run: npm run build --workspace yamori`);
  process.exit(2);
}
const plan = [];
for (const [id, project] of Object.entries(projects)) {
  if (only && !only.includes(id)) continue;
  const dir = path.join(PROJECTS_DIR, id);
  if (!fs.existsSync(dir)) {
    console.error(`Project ${id} is not cloned. Run: node scripts/bench-mcp/setup.mjs`);
    process.exit(2);
  }
  const skip = project.skip ? new RegExp(project.skip) : undefined;
  const files = execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' })
    .split('\n')
    .filter((file) => SOURCE.test(file) && !TESTS.test(file) && !skip?.test(file));
  plan.push({ id, dir, entries: project.entries, files });
}
console.log(
  plan.map((item) => `${item.id}: ${item.entries.length} part(s), ${item.files.length} files`).join('\n'),
  `\nYamori home: ${HOME}`,
);
if (!process.argv.includes('--yes')) {
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question('This calls your AI provider for every part and file above. Continue? [y/N] ');
  ask.close();
  if (!/^y(es)?$/i.test(answer.trim())) process.exit(5);
}

const report = {};
for (const item of plan) {
  const started = Date.now();
  for (const entry of process.argv.includes('--no-stages') ? [] : item.entries) {
    const result = await yamori(item.dir, ['stages', 'generate', '--entry', entry, '--yes', '--quiet', ...choice]);
    console.log(`${item.id} stages ${entry}: ${result.code === 0 ? 'ok' : `exit ${result.code} ${result.err.trim()}`}`);
  }
  let next = 0;
  const failed = [];
  await Promise.all(
    Array.from({ length: par }, async () => {
      while (next < item.files.length) {
        const file = item.files[next++];
        const result = await yamori(item.dir, ['explain', file, '--yes', '--quiet', '--outline', ...choice]);
        if (result.code !== 0) failed.push(`${file}: ${result.err.trim().split('\n')[0]}`);
        process.stdout.write(result.code === 0 ? '.' : 'x');
      }
    }),
  );
  process.stdout.write('\n');
  // What it cost, from the stage store's model_calls log.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path.join(item.dir, '.yamori', 'yamori.db'), { readOnly: true });
  const calls = db
    .prepare(
      'SELECT COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(cached_tokens) AS cached, SUM(output_tokens) AS output, SUM(cost_usd) AS cost, SUM(estimated) AS estimated FROM model_calls',
    )
    .get();
  db.close();
  report[item.id] = {
    parts: item.entries.length,
    files: item.files.length,
    failed,
    seconds: Math.round((Date.now() - started) / 1000),
    calls: calls.calls,
    tokens: (calls.input || 0) + (calls.output || 0),
    input: calls.input || 0,
    cached: calls.cached || 0,
    output: calls.output || 0,
    cost: calls.cost || 0,
    estimatedCalls: calls.estimated || 0,
  };
  console.log(`${item.id}: ${JSON.stringify(report[item.id])}`);
}
fs.mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, 'premap.json');
const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
fs.writeFileSync(file, `${JSON.stringify({ ...before, ...report }, null, 2)}\n`);
console.log(`premap: ${file}`);
