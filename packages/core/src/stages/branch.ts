// biome-ignore-all lint/suspicious/noExplicitAny: git output and the indexer's records are untyped.
// A branch (or pull request) against its base, for the map: which commits it has, which
// files it adds or changes, and which functions in them are new or changed, with the
// commits that touched each. Local git only (no network); the open pull requests come
// from the GitHub CLI when it is installed and signed in, and are skipped otherwise.
//
// The branch you have checked out is read from the working tree, so changes not committed
// yet count too (their commit is "Not committed yet").
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const LIMITS = { refs: 60, commits: 300, files: 200, blames: 150, prs: 30, body: 400 };
const CODE = /\.(ipynb|py|js|jsx|ts|tsx|mjs|cjs|go|rs|java|kt|scala|cs|c|cpp|cc|h|hpp|rb|php|swift|dart|r|sh|lua|sql|vue|svelte)$/i;
const NOT_COMMITTED = 'working';
// Yamori's own folder and other tool folders are not the project's code.
const SKIPPED = /^(\.yamori|\.git|node_modules)\//;

function run(cwd: string, command: string, args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    );
  });
}
const git = (root: string, args: string[]) => run(root, 'git', ['--no-pager', '-c', 'core.quotepath=off', ...args]);
// A ref from the map's menu: branch-like names only (no options, no ranges).
const validRef = (ref: any) => typeof ref === 'string' && /^[A-Za-z0-9_./@{}~^+-]{1,200}$/.test(ref) && !ref.startsWith('-') && !ref.includes('..');

export interface RefChoice {
  name: string;
  kind: 'local' | 'remote' | 'pr';
  date?: string;
  subject?: string;
  // Its tip, so a local branch and its origin/ copy at the same commit read as one.
  sha?: string;
  // Commits it has that the base lacks (0: already in the base), and the base's own since.
  ahead?: number;
  behind?: number;
  // base: the branch the pull request merges into, as it can be compared here (the remote's
  // copy first, as GitHub compares with it); missing when it is not fetched. baseName: as on GitHub.
  pr?: { number: number; title: string; author?: string; branch: string; fetched: boolean; base?: string; baseName?: string };
}

// Open pull requests (from the GitHub CLI's JSON) as menu choices. A pull request stacked on
// another one merges into that branch, not the default one: its base comes along.
export function prChoices(list: any[], names: Set<string>): RefChoice[] {
  return (Array.isArray(list) ? list : []).map((pr: any) => {
    const branch = String(pr.headRefName || ''), baseName = String(pr.baseRefName || '');
    const base = baseName ? [`origin/${baseName}`, baseName].find((name) => names.has(name)) : undefined;
    return { name: names.has(branch) ? branch : `origin/${branch}`, kind: 'pr' as const, date: pr.updatedAt, subject: pr.title,
      pr: { number: pr.number, title: String(pr.title || ''), author: pr.author?.login, branch, fetched: names.has(branch) || names.has(`origin/${branch}`), ...(base ? { base } : {}), ...(baseName ? { baseName } : {}) } };
  });
}

// Commits each ref has that `versus` lacks, and the other way round: [ahead, behind] by
// ref name. One for-each-ref (git 2.41+); older git counts the first refs one by one.
async function aheadBehind(root: string, versus: string, names: string[]): Promise<Map<string, [number, number]>> {
  const counts = new Map<string, [number, number]>();
  const out = await git(root, ['for-each-ref', `--format=%(refname)%09%(ahead-behind:${versus})`, 'refs/heads', 'refs/remotes']).catch(() => '');
  for (const line of out.split('\n')) {
    const [full = '', pair = ''] = line.split('\t');
    const match = /^(\d+) (\d+)$/.exec(pair.trim());
    if (match) counts.set(full.replace(/^refs\/(heads|remotes)\//, ''), [Number(match[1]), Number(match[2])]);
  }
  if (counts.size) return counts;
  await Promise.all(names.slice(0, 30).map(async (name) => {
    const pair = await git(root, ['rev-list', '--left-right', '--count', `${versus}...${name}`]).catch(() => '');
    const match = /^(\d+)\s+(\d+)$/.exec(pair.trim());
    if (match) counts.set(name, [Number(match[2]), Number(match[1])]);
  }));
  return counts;
}

// The branches to compare (newest first), the one checked out, the base they are
// compared with (origin's default branch, else main or master), and open pull requests.
// Each says how many commits it has that the base (or `against`, a base you chose) lacks.
export async function listRefs(root: string, { against }: { against?: string } = {}): Promise<{ current: string | null; base: string | null; against?: string; refs: RefChoice[] }> {
  const current = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim() || null;
  const lines = (await git(root, ['for-each-ref', '--sort=-committerdate', `--count=${LIMITS.refs}`, '--format=%(refname)%09%(committerdate:iso8601-strict)%09%(objectname)%09%(subject)', 'refs/heads', 'refs/remotes']).catch(() => ''))
    .split('\n').filter(Boolean);
  const refs: RefChoice[] = [];
  for (const line of lines) {
    const [full = '', date, sha, ...subject] = line.split('\t');
    if (full.endsWith('/HEAD')) continue;
    const local = full.startsWith('refs/heads/');
    refs.push({ name: full.replace(/^refs\/(heads|remotes)\//, ''), kind: local ? 'local' : 'remote', ...(date ? { date } : {}), ...(sha ? { sha } : {}), ...(subject.join('\t') ? { subject: subject.join('\t') } : {}) });
  }
  const names = new Set(refs.map((ref) => ref.name));
  let base: string | null = (await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim() || null;
  if (!base) base = ['main', 'master', 'origin/main', 'origin/master'].find((name) => names.has(name)) || null;
  const chosen = validRef(against) ? against : undefined;
  const versus = chosen || base;
  const counts = versus ? await aheadBehind(root, versus, [...names]) : new Map<string, [number, number]>();
  const count = (ref: RefChoice, pair = counts.get(ref.name)) => pair && Object.assign(ref, { ahead: pair[0], behind: pair[1] });
  for (const ref of refs) count(ref);
  // Open pull requests, when the GitHub CLI can tell (best effort, a few seconds at most).
  try {
    const out = await run(root, 'gh', ['pr', 'list', '--state', 'open', '--limit', String(LIMITS.prs), '--json', 'number,title,headRefName,baseRefName,author,updatedAt'], 8000);
    const prs = prChoices(JSON.parse(out || '[]'), names);
    // A pull request is counted against the branch it merges into, unless you chose a base.
    await Promise.all(prs.map(async (pr) => {
      const tip = refs.find((ref) => ref.name === pr.name)?.sha;
      if (tip) pr.sha = tip;
      const own = !chosen && pr.pr?.base && pr.pr.base !== versus ? pr.pr.base : undefined;
      if (!own) { count(pr); return; }
      const pair = await git(root, ['rev-list', '--left-right', '--count', `${own}...${pr.name}`]).catch(() => '');
      const match = /^(\d+)\s+(\d+)$/.exec(pair.trim());
      if (match) count(pr, [Number(match[2]), Number(match[1])]);
    }));
    refs.unshift(...prs);
  } catch {
    /* No GitHub CLI, not signed in, or not a GitHub repository: branches only. */
  }
  return { current, base, ...(chosen ? { against: chosen } : {}), refs };
}

// The branch checked out (a working tree's changes count for it), or null when detached.
export async function currentBranch(root: string): Promise<string | null> {
  const name = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  return name && name !== 'HEAD' ? name : null;
}

export interface Commit { sha: string; short: string; subject: string; body?: string; author: string; date: string }
export interface DefMark { name: string; start: number; end: number; state: 'new' | 'changed'; commits: string[] }
export interface FileChange { path: string; status: string; from?: string; commits: string[]; added: number[][]; defs: DefMark[] }
// behind: commits the base got after the branch left it.
export interface BranchChanges { ref: string; base: string; mergeBase: string; working: boolean; behind?: number; commits: Commit[]; files: FileChange[] }

// New-side line ranges a diff adds or changes (from its -U0 hunks).
function addedRanges(diff: string) {
  const ranges: number[][] = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]), count = match[2] === undefined ? 1 : Number(match[2]);
    if (count > 0) ranges.push([start, start + count - 1]);
  }
  return ranges;
}
const overlaps = (ranges: number[][], start: number, end: number) => ranges.some(([from = 0, to = 0]) => from <= end && to >= start);

// What `ref` changes since it left `base`. indexer: core's tree-sitter Indexer (extract).
// blame: false skips asking which commit touched each function (a function then has its file's).
export async function branchChanges(root: string, { ref, base, indexer, current, blame: blamed = true }: { ref: string; base: string; indexer: any; current?: string | null; blame?: boolean }): Promise<BranchChanges> {
  if (!validRef(ref) || !validRef(base)) throw new Error('Pick a branch from the list.');
  const working = ref === current || ref === 'HEAD';
  const mergeBase = (await git(root, ['merge-base', base, ref]).catch(() => '')).trim();
  if (!mergeBase) throw new Error(`${ref} and ${base} have no commit in common.`);
  const log = await git(root, ['log', `--max-count=${LIMITS.commits}`, '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x1e', `${mergeBase}..${ref}`]);
  const commits: Commit[] = log.split('\x1e').map((row) => row.trim()).filter(Boolean).map((row) => {
    const [sha = '', short = '', author = '', date = '', subject = '', body = ''] = row.split('\x1f');
    return { sha, short, author, date, subject, ...(body.trim() ? { body: body.trim().slice(0, LIMITS.body) } : {}) };
  });
  const inRange = new Map(commits.map((commit) => [commit.sha, commit.short]));
  const behind = Number((await git(root, ['rev-list', '--count', `${mergeBase}..${base}`]).catch(() => '')).trim());
  // Changed files: committed on the branch, plus (checked out) what is not committed yet.
  const names = await git(root, ['diff', '--name-status', '-z', '-M', mergeBase, ...(working ? [] : [ref]), '--']);
  const fields = names.split('\0');
  const files: FileChange[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = (fields[index++] || '')[0] || 'M';
    const first = fields[index++] || '';
    const renamed = status === 'R' || status === 'C';
    const file = renamed ? fields[index++] || first : first;
    if (!SKIPPED.test(file)) files.push({ path: file, status, ...(renamed ? { from: first } : {}), commits: [], added: [], defs: [] });
  }
  if (working) {
    const untracked = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard']).catch(() => '')).split('\0').filter(Boolean);
    for (const file of untracked) if (!SKIPPED.test(file) && !files.some((item) => item.path === file)) files.push({ path: file, status: 'A', commits: [NOT_COMMITTED], added: [], defs: [] });
  }
  let blames = 0;
  for (const change of files.slice(0, LIMITS.files)) {
    if (change.status === 'D' || !CODE.test(change.path)) continue;
    const before = change.from || change.path;
    const [text, baseText, diff, touched] = await Promise.all([
      working ? fs.readFile(path.join(root, change.path), 'utf8').catch(() => '') : git(root, ['show', `${ref}:${change.path}`]).catch(() => ''),
      change.status === 'A' ? Promise.resolve('') : git(root, ['show', `${mergeBase}:${before}`]).catch(() => ''),
      change.status === 'A' ? Promise.resolve('') : git(root, ['diff', '-U0', '--no-ext-diff', mergeBase, ...(working ? [] : [ref]), '--', change.path]).catch(() => ''),
      git(root, ['log', '--format=%h', `${mergeBase}..${ref}`, '--', change.path]).catch(() => ''),
    ]);
    change.commits = touched.split('\n').filter(Boolean);
    if (working && !change.commits.length) change.commits = [NOT_COMMITTED];
    const lines = text.split('\n').length;
    change.added = change.status === 'A' ? [[1, lines]] : addedRanges(diff);
    const [now, then] = await Promise.all([indexer.extract(change.path, text).catch(() => undefined), baseText ? indexer.extract(before, baseText).catch(() => undefined) : undefined]);
    const known = new Set([...(then?.defs || []), ...(then?.blocks || [])].map((def: any) => def.name));
    const all = [...(now?.defs || []), ...(now?.blocks || [])].filter((def: any) => ['function', 'method', 'class', 'block'].includes(def.kind));
    const span = (def: any) => [def.start || def.line, def.end || def.start || def.line] as [number, number];
    for (const def of all) {
      const [start, end] = span(def);
      const isNew = change.status === 'A' || !known.has(def.name);
      if (!isNew && !overlaps(change.added, start, end)) continue;
      // A class whose changed lines all sit in its methods: the methods say it, not the class.
      if (!isNew && def.kind === 'class') {
        const inner = all.filter((other: any) => other !== def && span(other)[0] > start && span(other)[1] <= end).map(span);
        const outside = change.added.some(([from = 0, to = 0]) => { for (let line = Math.max(from, start); line <= Math.min(to, end); line++) if (!inner.some(([a, b]) => line >= a && line <= b)) return true; return false; });
        if (!outside) continue;
      }
      // The commits behind these lines (blame), only those on the branch.
      let marks: string[] = [];
      if (blamed && blames++ < LIMITS.blames) {
        const blame = await git(root, ['blame', '--porcelain', '-L', `${start},${end}`, ...(working ? [] : [ref]), '--', change.path]).catch(() => '');
        const shas = new Set([...blame.matchAll(/^([0-9a-f]{40}) \d+ \d+/gm)].map((match) => match[1] as string));
        marks = [...shas].map((sha) => (/^0+$/.test(sha) ? NOT_COMMITTED : inRange.get(sha))).filter((item): item is string => !!item);
      }
      change.defs.push({ name: def.name, start, end, state: isNew ? 'new' : 'changed', commits: [...new Set(marks.length ? marks : change.commits)] });
    }
  }
  return { ref, base, mergeBase, working, ...(Number.isFinite(behind) ? { behind } : {}), commits, files };
}

/** `git worktree list --porcelain`, as git prints it: '' when git cannot tell. */
export const worktreePorcelain = (root: string): Promise<string> => git(root, ['worktree', 'list', '--porcelain']).catch(() => '');

/** The repo's checkout and every worktree of it (absolute paths); just `root` when git cannot tell. */
export async function worktreeRoots(root: string): Promise<string[]> {
  const listed = (await worktreePorcelain(root))
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim())
    .filter(Boolean);
  return [...new Set([path.resolve(root), ...listed.map((item) => path.resolve(item))])];
}

export { NOT_COMMITTED, SKIPPED, validRef };
