// One command for a whole benchmark (or one project): clone at the pinned commit, map it
// once if it has no map yet, run every arm and agent, then write RESULTS.md. Spends real
// tokens on your own Claude Code and Codex sign-ins; asks before mapping unless --yes.
// node scripts/bench-mcp/bench.mjs [--project h3] [--yes] [any run.js flag]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const args = process.argv.slice(2);
const arg = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const step = (command, list, options = {}) => {
  const result = spawnSync(command, list, { stdio: 'inherit', cwd: ROOT, ...options });
  if (result.status !== 0) process.exit(result.status ?? 1);
};
const pass = (names) => names.flatMap((name) => (arg(name) ? [`--${name}`, arg(name)] : []));

step(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build', '--workspace', 'yamori'], {
  shell: process.platform === 'win32',
});
step(process.execPath, [path.join(HERE, 'setup.mjs'), ...pass(['project', 'projects-dir']).map((a) => (a === '--project' ? '--only' : a))]);
const projects = JSON.parse(fs.readFileSync(path.join(HERE, 'projects.json'), 'utf8'));
const dir = path.resolve(arg('projects-dir') || path.join(HERE, 'projects'));
const unmapped = Object.keys(projects).filter(
  (id) => (!arg('project') || arg('project').split(',').includes(id)) && !fs.existsSync(path.join(dir, id, '.yamori', 'yamori.db')),
);
if (unmapped.length)
  step(process.execPath, [
    path.join(HERE, 'premap.mjs'),
    '--project',
    unmapped.join(','),
    ...pass(['out', 'projects-dir', 'provider', 'model']),
    ...(args.includes('--yes') ? ['--yes'] : []),
  ]);
step(process.execPath, [path.join(HERE, 'run.js'), ...args.filter((a) => a !== '--yes')]);
const day = new Date().toISOString().slice(0, 10);
step(process.execPath, [path.join(HERE, 'report.js'), path.resolve(arg('out') || path.join(HERE, 'results', day))]);
