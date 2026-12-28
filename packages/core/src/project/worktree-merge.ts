// Whether worktrees' work fits together, asked of git itself: `git merge-tree` merges two commits
// in memory and says which files it could not combine. Asked for each pair of worktrees that
// change a file in common, for the other pairs the caller names (the map names those that change
// the same part), and for each worktree against the tip of the branch it left, when that has moved on.
//
// Work that is not committed counts: it is put in a commit made for the question only. Nothing is
// written to the repository: git's new objects go to a temp folder (GIT_OBJECT_DIRECTORY, with
// the repository's own objects as alternates), the index used is a copy, and no ref, hook, working
// file or real index is touched. The temp folder is removed afterwards.
//
// Needs git 2.38 or newer; with an older git, or when git fails, there is no answer (undefined),
// which is never read as "it merges".
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitFolders, type Overlap, type Worktree, type WorktreeChanges } from './worktrees.ts';

// Why git could not combine a file: both changed the same lines of it, one changed what the other
// removed, or something else (a picture, a file both renamed).
export type ClashHow = 'lines' | 'gone' | 'other';
export interface MergeAnswer {
  clean: boolean;
  // The combined files, as git keeps them; those it could not combine have both sides in them.
  tree: string;
  // The files git could not combine, each with why.
  clashes: { file: string; how: ClashHow }[];
}
export interface MergeFact {
  // Two worktrees, by name, in the order they were given.
  worktrees: [string, string];
  clean: boolean;
  // The files git could not combine.
  files: string[];
  // Of them all: what most needs saying.
  how?: ClashHow;
}
export interface LandFact {
  worktree: string;
  // The branch it left, how many commits that has moved on, and whether its work still merges there.
  base: string;
  behind: number;
  clean: boolean;
  files: string[];
  // When it does not: what most needs saying.
  how?: ClashHow;
}
export interface MergeFacts {
  pairs: MergeFact[];
  lands: LandFact[];
}
export type Tree = Pick<Worktree, 'name' | 'path' | 'head'> & Pick<WorktreeChanges, 'base' | 'mergeBase' | 'files'> & { main?: boolean };

const PAIRS = 45;
const FILES = 20;
const TIMEOUT = 20_000;
// The commit made for the question is the same for the same work, so its id says nothing of when.
const WHO = {
  GIT_AUTHOR_NAME: 'Yamori',
  GIT_AUTHOR_EMAIL: 'yamori@localhost',
  GIT_COMMITTER_NAME: 'Yamori',
  GIT_COMMITTER_EMAIL: 'yamori@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
};

export function run(cwd: string, args: string[], env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((resolve) =>
    execFile(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      { cwd, env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => resolve({ code: error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : -1) : 0, out: String(stdout) }),
    ),
  );
}

// A commit that holds the worktree's files as they are now: its HEAD when all is committed.
export async function snapshot(tree: Tree, temp: string, env: Record<string, string>, index: number): Promise<string | undefined> {
  const open = tree.files.filter((file) => file.uncommitted);
  if (!open.length) return tree.head;
  const real = (await run(tree.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], env)).out.trim();
  const copy = path.join(temp, `index-${index}`);
  const own = { ...env, GIT_INDEX_FILE: copy };
  try {
    fs.copyFileSync(real, copy);
    // The copy keeps the index's time. Git reads a file again when it was saved in the second the index
    // was written; with a newer index it would miss such a save when the size is the same.
    const { atime, mtime } = fs.statSync(real);
    fs.utimesSync(copy, atime, new Date(Math.floor(mtime.getTime() / 1000) * 1000));
  } catch {
    // No index yet (nothing was ever added there): start from its HEAD.
    if ((await run(tree.path, ['read-tree', 'HEAD'], own)).code) return undefined;
  }
  const paths = open.flatMap((file) => (file.from ? [file.from, file.path] : [file.path]));
  if ((await run(tree.path, ['add', '-A', '--', ...paths.map((file) => `:(top,literal)${file}`)], own)).code) return undefined;
  const written = await run(tree.path, ['write-tree'], own);
  if (written.code) return undefined;
  const commit = await run(tree.path, ['commit-tree', written.out.trim(), '-p', tree.head, '-m', 'As it is now'], { ...own, ...WHO });
  return commit.code ? undefined : commit.out.trim();
}

/** What git makes of two commits; undefined when it gave no answer. */
export async function mergeTree(cwd: string, one: string, other: string, env: Record<string, string>): Promise<MergeAnswer | undefined> {
  const { code, out } = await run(cwd, ['merge-tree', '--write-tree', '--name-only', '-z', '--messages', one, other], env);
  if (code !== 0 && code !== 1) return undefined;
  // The tree, the files, an empty field; then for each message how many paths, those, its kind and its text.
  const [tree = '', ...rest] = out.split('\0');
  if (!tree) return undefined;
  const end = rest.indexOf(''), files = [...new Set(end < 0 ? rest : rest.slice(0, end))].filter(Boolean);
  const kinds = new Map<string, Set<string>>();
  for (let at = end + 1; end >= 0 && at < rest.length; ) {
    const count = Number(rest[at]);
    if (!rest[at] || !Number.isInteger(count)) break;
    const kind = rest[at + 1 + count] ?? '';
    if (kind.startsWith('CONFLICT')) for (const file of rest.slice(at + 1, at + 1 + count)) kinds.set(file, (kinds.get(file) ?? new Set()).add(kind));
    at += count + 3;
  }
  const how = (file: string): ClashHow => {
    const of = [...(kinds.get(file) ?? [])];
    return of.some((kind) => kind.includes('modify/delete')) ? 'gone' : of.length && of.every((kind) => kind === 'CONFLICT (contents)') ? 'lines' : 'other';
  };
  return { clean: code === 0, tree, clashes: code === 0 ? [] : files.map((file) => ({ file, how: how(file) })) };
}
export const mainHow = (list: { how: ClashHow }[]): ClashHow => (['lines', 'gone'] as const).find((how) => list.some((one) => one.how === how)) ?? 'other';

const filesOf = (found: MergeAnswer) => found.clashes.map((one) => one.file).slice(0, FILES);

const KNOWN = new Map<string, MergeFacts | undefined>();
export const stampOf = (tree: Tree) =>
  [
    tree.name,
    tree.head,
    tree.mergeBase,
    ...tree.files
      .filter((file) => file.uncommitted)
      .map((file) => {
        try {
          const stat = fs.statSync(path.join(tree.path, file.path));
          return `${file.path}:${stat.mtimeMs}:${stat.size}`;
        } catch {
          return `${file.path}:gone`;
        }
      }),
  ].join('|');

/** Which of these worktrees merge with each other and with the branch they left. `also`: pairs (by
 * name) to ask about though they change no file in common. */
export async function mergeFacts(
  root: string,
  worktrees: Tree[],
  overlaps: Overlap[],
  also: [string, string][] = [],
): Promise<MergeFacts | undefined> {
  const common = gitFolders(root)?.common;
  if (!common || worktrees.length < 1) return undefined;
  const byName = new Map(worktrees.map((tree) => [tree.name, tree]));
  const wanted = new Map<string, [Tree, Tree]>();
  const want = (first: string, second: string) => {
    const one = byName.get(first);
    const other = byName.get(second);
    if (one && other && !wanted.has(`${other.name}\0${one.name}`))
      wanted.set(`${one.name}\0${other.name}`, [one, other]);
  };
  for (const { worktrees: names } of overlaps)
    for (const [index, name] of names.entries()) for (const other of names.slice(index + 1)) want(name, other);
  for (const [one, other] of also) want(one, other);
  // More pairs than git is asked about: those of the worktrees given first.
  if (wanted.size > PAIRS) {
    const order = new Map(worktrees.map((tree, index) => [tree.name, index]));
    const last = ([one, other]: [Tree, Tree]) => Math.max(order.get(one.name) ?? 0, order.get(other.name) ?? 0);
    const kept = [...wanted].sort((a, b) => last(a[1]) - last(b[1])).slice(0, PAIRS);
    wanted.clear();
    for (const [name, pair] of kept) wanted.set(name, pair);
  }
  const plain = { GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(common, 'objects') };
  // Where each one's base is now: unchanged since it left, there is nothing to ask.
  const tips = new Map<string, string>();
  for (const tree of worktrees) {
    if (tree.main || !tree.base || !tree.mergeBase || tips.has(tree.base)) continue;
    const tip = (await run(root, ['rev-parse', '--verify', '-q', `${tree.base}^{commit}`], {})).out.trim();
    if (tip) tips.set(tree.base, tip);
  }
  const key = JSON.stringify([worktrees.map(stampOf), [...tips], [...wanted.keys()]]);
  if (KNOWN.has(key)) return KNOWN.get(key);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-merge-'));
  let facts: MergeFacts | undefined;
  try {
    fs.mkdirSync(path.join(temp, 'objects'));
    const env = { ...plain, GIT_OBJECT_DIRECTORY: path.join(temp, 'objects') };
    const commits = new Map<string, string | undefined>();
    const commitOf = async (tree: Tree) => {
      if (!commits.has(tree.name)) commits.set(tree.name, await snapshot(tree, temp, env, commits.size));
      return commits.get(tree.name);
    };
    const pairs: MergeFact[] = [];
    const lands: LandFact[] = [];
    let answered = true;
    for (const [one, other] of wanted.values()) {
      const [a, b] = [await commitOf(one), await commitOf(other)];
      const found = a && b ? await mergeTree(root, a, b, env) : undefined;
      if (!found) answered = false;
      else pairs.push({ worktrees: [one.name, other.name], clean: found.clean, files: filesOf(found), ...(found.clean ? {} : { how: mainHow(found.clashes) }) });
    }
    for (const tree of worktrees) {
      const tip = tree.base ? tips.get(tree.base) : undefined;
      if (tree.main || !tree.base || !tip || !tree.mergeBase) continue;
      if (tip === tree.mergeBase) {
        lands.push({ worktree: tree.name, base: tree.base, behind: 0, clean: true, files: [] });
        continue;
      }
      const behind = Number((await run(root, ['rev-list', '--count', `${tree.mergeBase}..${tip}`], {})).out.trim()) || 0;
      const commit = await commitOf(tree);
      const found = commit ? await mergeTree(root, commit, tip, env) : undefined;
      if (!found) answered = false;
      else lands.push({ worktree: tree.name, base: tree.base, behind, clean: found.clean, files: filesOf(found), ...(found.clean ? {} : { how: mainHow(found.clashes) }) });
    }
    // No answer at all (an old git): nothing is said. Some answers: those stand.
    facts = answered || pairs.length || lands.length ? { pairs, lands } : undefined;
  } catch {
    facts = undefined;
  } finally {
    try {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Left for the system to clear (Windows can hold a file a moment longer). */
    }
  }
  if (KNOWN.size > 50) KNOWN.clear();
  KNOWN.set(key, facts);
  return facts;
}
