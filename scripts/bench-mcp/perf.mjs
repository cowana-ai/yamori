// Speed and memory of `yamori mcp` as an agent meets it: spawn → initialize, tools/list
// size, the first find (opens the project and builds or loads its index), warm finds,
// a find after an edit, and the server's resident memory (peak and settled). No agent,
// no tokens spent. Each project runs in a fresh Yamori home, twice: the first run
// builds the index (cold), the second starts from what the first left on disk (warm).
//   node scripts/bench-mcp/perf.mjs [--project id,id] [--projects-dir dir]
//     [--extra name=/abs/path] [--server path/to/bin] [--label name] [--out file]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const label = arg('label', 'current');
const only = arg('project')?.split(',');
const projectsDir = path.resolve(arg('projects-dir', path.join(HERE, 'projects')));
const server = path.resolve(arg('server', path.join(ROOT, 'packages', 'core', 'src', 'bin.ts')));
const out = arg('out');
const { tasks } = JSON.parse(fs.readFileSync(path.join(HERE, 'tasks.json'), 'utf8'));

const projects = Object.keys(JSON.parse(fs.readFileSync(path.join(HERE, 'projects.json'), 'utf8')))
  .filter((id) => !only || only.includes(id))
  .map((id) => ({ id, root: path.join(projectsDir, id), queries: tasks.filter((t) => t.project === id).map((t) => t.q) }))
  .filter((p) => fs.existsSync(p.root));
for (const extra of process.argv.flatMap((a, i) => (process.argv[i - 1] === '--extra' ? [a] : []))) {
  const [id, root] = extra.split('=');
  projects.push({
    id,
    root: path.resolve(root),
    queries: [
      'where are database migrations applied',
      'how does the template engine render a variable',
      'QuerySet.filter',
      'where is the CSRF token checked',
      'how are URL patterns resolved to views',
      'get_object_or_404',
      'how does the ORM build the SQL for a join',
      'where are middleware called for each request',
    ],
  });
}

const rssKb = (pid) => {
  try {
    return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || 0;
  } catch {
    return 0;
  }
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const p90 = (values) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.9))] ?? 0;
const textOf = (reply) => (reply?.content || []).map((c) => c.text || '').join('\n');
const fileCount = (root) => {
  const run = spawnSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return run.status === 0 ? run.stdout.split('\n').filter(Boolean).length : undefined;
};
const dirSize = (dir) => {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath, entry.name)).size;
  return total;
};

async function once(project, home, edit) {
  const started = performance.now();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server, 'mcp', '--root', project.root],
    env: { ...process.env, YAMORI_HOME: home, HOME: home },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'perf', version: '1.0.0' });
  await client.connect(transport);
  const pid = transport.pid;
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, rssKb(pid));
  }, 25);
  const ready = performance.now() - started;
  const listed = await client.listTools();
  const listText = JSON.stringify(listed.tools);
  const idle = rssKb(pid);
  const times = [];
  let first = 0;
  let answerChars = 0;
  for (const [i, query] of project.queries.entries()) {
    const t = performance.now();
    const reply = await client.callTool({ name: 'find', arguments: { query } });
    const ms = performance.now() - t;
    if (i === 0) first = ms;
    else times.push(ms);
    answerChars += textOf(reply).length;
  }
  let afterEdit;
  if (edit) {
    const file = edit(project.root);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const t = performance.now();
    await client.callTool({ name: 'find', arguments: { query: project.queries[1] } });
    afterEdit = performance.now() - t;
    file.restore();
  }
  peak = Math.max(peak, rssKb(pid));
  const settled = rssKb(pid);
  clearInterval(sampler);
  await client.close();
  return {
    readyMs: Math.round(ready),
    toolsListChars: listText.length,
    toolsListTokens: Math.round(listText.length / 3.6),
    firstFindMs: Math.round(first),
    warmFindMedianMs: Math.round(median(times)),
    warmFindP90Ms: Math.round(p90(times)),
    ...(afterEdit !== undefined ? { findAfterEditMs: Math.round(afterEdit) } : {}),
    answerTokensAvg: Math.round(answerChars / 3.6 / project.queries.length),
    idleRssMb: Math.round(idle / 1024),
    peakRssMb: Math.round(peak / 1024),
    settledRssMb: Math.round(settled / 1024),
  };
}

// Appends a comment line to the largest source file the queries touch, then puts it back.
function touchOne(root) {
  const files = spawnSync('git', ['-C', root, 'ls-files', '*.py', '*.ts', '*.go'], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .stdout.split('\n')
    .filter(Boolean);
  const rel = files[Math.floor(files.length / 2)];
  const file = path.join(root, rel);
  const before = fs.readFileSync(file);
  const stat = fs.statSync(file);
  fs.appendFileSync(file, rel.endsWith('.py') ? '\n# perf edit\n' : '\n// perf edit\n');
  return {
    restore() {
      fs.writeFileSync(file, before);
      fs.utimesSync(file, stat.atime, stat.mtime);
    },
  };
}

const rows = [];
for (const project of projects) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-perf-'));
  try {
    const cold = await once(project, home);
    const warm = await once(project, home, touchOne);
    const row = {
      project: project.id,
      files: fileCount(project.root),
      cold,
      warm,
      storeMb: +(dirSize(path.join(home, 'cache')) / 1048576).toFixed(1),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
console.log(`\n${label} (${path.relative(ROOT, server)})`);
console.log('| Project | Files | Ready ms | First find ms (cold / warm start) | Warm find p50 / p90 ms | After edit ms | Peak RSS MB | Settled RSS MB | Store MB |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows)
  console.log(
    `| ${r.project} | ${r.files ?? ''} | ${r.cold.readyMs} | ${r.cold.firstFindMs} / ${r.warm.firstFindMs} | ${r.warm.warmFindMedianMs} / ${r.warm.warmFindP90Ms} | ${r.warm.findAfterEditMs ?? ''} | ${Math.max(r.cold.peakRssMb, r.warm.peakRssMb)} | ${r.warm.settledRssMb} | ${r.storeMb} |`,
  );
if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(path.resolve(out), `${JSON.stringify({ label, date: new Date().toISOString().slice(0, 10), rows }, null, 1)}\n`);
}
