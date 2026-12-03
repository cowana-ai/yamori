// The source files a code index covers: every file Git would show (tracked, and
// untracked but not ignored), else a walk of the folder. No count cap: a large
// project is indexed whole, where the map's own scan stops at 500 files.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EXCLUDED_DIRS, PROJECT_DIR } from '../shared/constants.ts';

// Source languages (no docs or data files: they hold no functions to answer with).
export const SOURCE_EXTENSIONS = new Set(
  'ipynb py pyi js jsx ts tsx mjs cjs mts cts go rs java kt kts scala cs c cpp cc cxx h hpp hh rb php swift dart r sh bash lua pl sql vue svelte ex exs erl clj zig'.split(
    ' ',
  ),
);
const SKIP = new Set([...EXCLUDED_DIRS, PROJECT_DIR, 'third_party', 'site-packages']);
// A hard stop for pathological folders (a checked-in node_modules of 200k files).
export const MAX_INDEX_FILES = 60_000;

const wanted = (rel: string) => {
  const dot = rel.lastIndexOf('.');
  if (dot < 0 || !SOURCE_EXTENSIONS.has(rel.slice(dot + 1).toLowerCase())) return false;
  if (/\.min\.[cm]?js$/i.test(rel) || /\.d\.ts$/i.test(rel)) return false;
  for (const part of rel.split('/').slice(0, -1)) if (SKIP.has(part) || part.startsWith('.')) return false;
  return true;
};

// Git's view of the folder. Repo config can't run anything here: fsmonitor and the
// untracked cache are off, and nothing waits on a lock.
function gitFiles(root: string): string[] | undefined {
  const run = spawnSync(
    'git',
    [
      '--no-pager',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.untrackedCache=false',
      '-c',
      'core.quotepath=off',
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      '.',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 20_000,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    },
  );
  if (run.status !== 0 || typeof run.stdout !== 'string') return undefined;
  return [...new Set(run.stdout.split('\0'))].filter(Boolean);
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    if (out.length >= MAX_INDEX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) walk(child);
      } else if (entry.isFile()) out.push(child);
    }
  };
  walk('');
  return out;
}

export function listFiles(root: string): { files: string[]; git: boolean; capped: boolean } {
  const fromGit = gitFiles(root);
  const all = (fromGit ?? walkFiles(root)).filter(wanted).sort();
  return { files: all.slice(0, MAX_INDEX_FILES), git: !!fromGit, capped: all.length > MAX_INDEX_FILES };
}

export { wanted as indexable };
