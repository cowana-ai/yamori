'use strict';
// What the map asks git for: a file as it was at a commit, whether one commit is behind
// another, and whether a rebase, merge or bisect is under way.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_SOURCE = 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const textError = () => new Error('Only regular UTF-8 text files up to 1 MB can be compared.');

function git(root, args, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd: root, encoding, timeout: 10000, maxBuffer: 4 * MAX_SOURCE, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' }
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function decode(buffer) {
  if (buffer.length > MAX_SOURCE || buffer.includes(0)) throw textError();
  try { return decoder.decode(buffer); } catch { throw textError(); }
}

async function readBlob(root, commit, file) {
  if (!file) return undefined;
  const row = await git(root, ['ls-tree', '-z', '--full-tree', commit, '--', file]);
  const object = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(row);
  if (!row) return undefined;
  if (!object) throw textError();
  const size = Number(await git(root, ['cat-file', '-s', object[1]]));
  if (size > MAX_SOURCE) throw textError();
  return decode(await git(root, ['cat-file', 'blob', object[1]], 'buffer'));
}

const validRef = ref => typeof ref === 'string' && /^[A-Za-z0-9_./@{}~^+-]{1,120}$/.test(ref) && !ref.startsWith('-');
async function isAncestor(root, older, newer) {
  if (!validRef(older) || !validRef(newer)) return false;
  return git(root, ['merge-base', '--is-ancestor', older, newer]).then(() => true, () => false);
}

const MARKERS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
async function gitDirFor(file) {
  let dir = path.dirname(file);
  for (;;) {
    const candidate = path.join(dir, '.git');
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) return candidate;
      const pointer = /^gitdir:\s*(.+)\s*$/m.exec(await fs.readFile(candidate, 'utf8'))?.[1];
      return pointer ? path.resolve(dir, pointer) : undefined;
    } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return undefined; }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
async function gitOperationInProgress(file) {
  const gitDir = await gitDirFor(file);
  if (!gitDir) return false;
  for (const marker of MARKERS) {
    try { await fs.access(path.join(gitDir, marker)); return true; } catch {}
  }
  return false;
}

module.exports = { readBlob, isAncestor, gitOperationInProgress };
