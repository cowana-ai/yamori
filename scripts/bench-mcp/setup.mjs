// Clones the benchmark projects at their pinned commits (projects.json) into
// scripts/bench-mcp/projects/<id>, or --dir. Git hooks never run: clone and checkout
// only. Re-running checks each one out at its commit again.
// node scripts/bench-mcp/setup.mjs [--dir <folder>] [--only id,id]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const DIR = path.resolve(arg('dir', path.join(HERE, 'projects')));
const only = arg('only')?.split(',');
const projects = JSON.parse(fs.readFileSync(path.join(HERE, 'projects.json'), 'utf8'));
const git = (args, cwd) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
    .toString()
    .trim();

fs.mkdirSync(DIR, { recursive: true });
for (const [id, project] of Object.entries(projects)) {
  if (only && !only.includes(id)) continue;
  const dir = path.join(DIR, id);
  if (!fs.existsSync(path.join(dir, '.git'))) git(['clone', '--quiet', '--filter=blob:none', '--no-checkout', project.repo, dir]);
  git(['fetch', '--quiet', 'origin', project.commit], dir);
  git(['checkout', '--quiet', '--force', '--detach', project.commit], dir);
  const head = git(['rev-parse', 'HEAD'], dir);
  if (head !== project.commit) throw new Error(`${id}: at ${head}, not ${project.commit}`);
  console.log(`${id}\t${project.commit.slice(0, 12)}\t${dir}`);
}
