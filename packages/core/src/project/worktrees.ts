// The repo's worktrees, where agents work in parallel checkouts: which there are, what each
// changes (its branch since it left the base, and what is not committed yet), the map stages those
// files hold, whose agent sessions ran in it, and where two of them change the same file. Built on
// stages/branch.ts worktreeRoots. Git is only read here.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SKIPPED, worktreePorcelain, worktreeRoots } from '../stages/branch.ts';
import { dbPath } from '../stages/db.ts';


// A worktree counts as active when it changes something and saw work in the last days.
export const ACTIVE_DAYS = 7;
// Git runs for this many worktrees at a time.
const AT_ONCE = 8;
// Uncommitted files looked at for a worktree's last activity.
const STATS = 100;
const FILES = 500;

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['--no-pager', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd,
        timeout: 15_000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}
const line = (cwd: string, args: string[]) => git(cwd, args).then(
  (out) => out.trim(),
  () => '',
);
async function each<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, run));
  return out;
}

// --- paths ---------------------------------------------------------------------------------
// Compared as posix paths without a trailing slash; a Windows path (a drive letter) in lower
// case, as Windows does. The stored cwd of a session has the home folder as `~`.
const posix = (file: string) => file.replace(/\\/g, '/');
function plain(file: string, home = os.homedir()): string {
  const full = posix(file.trim()).replace(/^~(?=\/|$)/, posix(home));
  const drive = /^[A-Za-z]:/.exec(full)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of full.slice(drive.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${drive}/${parts.join('/')}`.replace(/(?<=.)\/$/, '');
}
const key = (file: string) => (/^[A-Za-z]:/.test(file) ? file.toLowerCase() : file);
const absolute = (file: string) => /^([/\\~]|[A-Za-z]:)/.test(file.trim());
/** `file` below `folder` ('' for the folder itself), or undefined when it is elsewhere. */
function below(folder: string, file: string, home?: string): string | undefined {
  const top = plain(folder, home);
  const full = plain(file, home);
  if (key(full) === key(top)) return '';
  return key(full).startsWith(`${key(top)}/`) ? full.slice(top.length + 1) : undefined;
}

// --- the git folders, read as files ------------------------------------------------------------
export interface GitFolders {
  // The checkout `root` is in, its git folder, and the one every worktree shares.
  top: string;
  gitDir: string;
  common: string;
  linked: boolean;
}

/** Where the checkout around `root` keeps its git data; undefined outside a git checkout. */
export function gitFolders(root: string): GitFolders | undefined {
  let top = path.resolve(root);
  for (;;) {
    const dotGit = path.join(top, '.git');
    try {
      if (fs.statSync(dotGit).isDirectory()) return { top, gitDir: dotGit, common: dotGit, linked: false };
      const named = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim();
      if (!named) return undefined;
      const gitDir = path.resolve(top, named);
      let common = gitDir;
      try {
        common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
      } catch {
        /* A submodule: a git folder of its own, not a linked worktree. */
      }
      return { top, gitDir, common, linked: common !== gitDir };
    } catch {
      const up = path.dirname(top);
      if (up === top) return undefined;
      top = up;
    }
  }
}

/** The main checkout's folder that matches `root` (a subfolder stays that subfolder); `root`
 * itself when it is not in a linked worktree, or the repository is bare. */
export function mainCheckout(root: string): string {
  const folders = gitFolders(root);
  if (!folders?.linked || path.basename(folders.common) !== '.git') return path.resolve(root);
  let inside = '';
  try {
    inside = path.relative(fs.realpathSync(folders.top), fs.realpathSync(root));
  } catch {
    inside = path.relative(folders.top, path.resolve(root));
  }
  return path.join(path.dirname(folders.common), inside);
}

/** The folder whose .yamori/yamori.db (the map, and the agent sessions beside it) answers for
 * `root`: a linked worktree reads the main checkout's, when that has one. */
export function mapRoot(root: string): string {
  const main = mainCheckout(root);
  return main !== path.resolve(root) && fs.existsSync(dbPath(main)) ? main : root;
}

// --- the worktrees ---------------------------------------------------------------------------
export interface Worktree {
  path: string;
  // Its folder's name, made unique with the folder above when two share it.
  name: string;
  head: string;
  // Absent: detached (or a bare repository's own record).
  branch?: string;
  detached: boolean;
  // The checkout the repository was cloned into.
  main: boolean;
  locked?: boolean;
  // Its folder is gone: git would prune it.
  prunable?: boolean;
}

/** The records of `git worktree list --porcelain`: the first is the main checkout. */
export function parseWorktrees(text: string): Worktree[] {
  const out: Worktree[] = [];
  for (const block of text.replace(/\r\n/g, '\n').split(/\n\n+/)) {
    const fields = new Map<string, string>();
    for (const row of block.split('\n')) {
      const at = row.indexOf(' ');
      if (row) fields.set(at < 0 ? row : row.slice(0, at), at < 0 ? '' : row.slice(at + 1));
    }
    const folder = fields.get('worktree');
    if (!folder) continue;
    const first = !out.length;
    // A bare repository has no checkout of its own.
    if (fields.has('bare')) {
      out.push({ path: folder, name: '', head: '', detached: false, main: false, prunable: true });
      continue;
    }
    const branch = fields.get('branch')?.replace(/^refs\/heads\//, '');
    out.push({
      path: folder,
      name: posix(folder).split('/').filter(Boolean).at(-1) ?? folder,
      head: fields.get('HEAD') ?? '',
      ...(branch ? { branch } : {}),
      detached: fields.has('detached'),
      main: first,
      ...(fields.has('locked') ? { locked: true } : {}),
      ...(fields.has('prunable') ? { prunable: true } : {}),
    });
  }
  const kept = out.filter((item) => item.name);
  const shared = kept.filter((item) => kept.some((other) => other !== item && other.name === item.name));
  for (const item of shared) item.name = posix(item.path).split('/').filter(Boolean).slice(-2).join('/');
  return kept;
}

/** The repo's worktrees with their folders still there, the main checkout first. */
export async function listWorktrees(root: string): Promise<Worktree[]> {
  const [text, roots] = await Promise.all([worktreePorcelain(root), worktreeRoots(root)]);
  const known = new Set(roots.map((item) => key(plain(item))));
  // By path after the main checkout: git's own order differs between systems.
  const by = (item: Worktree) => key(plain(item.path));
  return parseWorktrees(text)
    .filter((item) => !item.prunable && known.has(by(item)))
    .sort((a, b) => Number(b.main) - Number(a.main) || (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0))
    .map((item) => ({ ...item, path: path.resolve(item.path) }));
}

/** The worktree a name, branch or path means; undefined when none does (or two do). */
export function findWorktree<T extends Pick<Worktree, 'path' | 'name' | 'branch'>>(
  list: T[],
  wanted: string,
): T | undefined {
  const text = wanted.trim();
  if (!text) return undefined;
  if (absolute(text)) {
    const at = key(plain(text));
    return list.find((item) => key(plain(item.path)) === at);
  }
  const by = (test: (item: T) => boolean) => {
    const found = list.filter(test);
    return found.length === 1 ? found[0] : undefined;
  };
  return (
    by((item) => item.branch === text) ??
    by((item) => item.name === text) ??
    by((item) => posix(item.path).endsWith(`/${posix(text).replace(/^\.?\/+|\/+$/g, '')}`)) ??
    by((item) => item.branch?.endsWith(`/${text}`) === true)
  );
}

/** The worktree a session ran in: the one with the longest path its folder starts with. */
export function worktreeOf<T extends Pick<Worktree, 'path'>>(
  list: T[],
  cwd: string | undefined,
  home?: string,
): T | undefined {
  if (!cwd || !absolute(cwd)) return undefined;
  let best: T | undefined;
  for (const item of list) {
    if (below(item.path, cwd, home) === undefined) continue;
    if (!best || plain(item.path, home).length > plain(best.path, home).length) best = item;
  }
  return best;
}

/** The worktree whose files were changed in a checkout's folder: none when that checkout is gone,
 * though Claude Code kept it inside the main one. */
export function worktreeAt<T extends Pick<Worktree, 'path'>>(
  list: T[],
  checkout: string,
  home?: string,
): T | undefined {
  const holder = worktreeOf(list, checkout, home);
  return holder && !/^\.claude\/worktrees\//.test(below(holder.path, checkout, home) ?? '') ? holder : undefined;
}

/** The sessions of each worktree, newest first: where their edits were, else where they started. */
export function sessionsBy<T extends Pick<Worktree, 'path'>>(
  list: T[],
  sessions: SessionRow[],
  home?: string,
): Map<T, OwnSession[]> {
  const out = new Map<T, OwnSession[]>();
  const add = (holder: T | undefined, session: OwnSession) => {
    if (holder) out.set(holder, [...(out.get(holder) ?? []), session]);
  };
  for (const { work, ...session } of sessions) {
    if (!work?.length) {
      add(worktreeOf(list, session.cwd, home), session);
      continue;
    }
    for (const { checkout, spans } of work) {
      const [from, to] = [spans[0]?.[0] ?? 0, spans.at(-1)?.[1] ?? 0];
      const left = to <= session.lastEventAt;
      const whole = !left && from <= session.startedAt && spans.length === 1;
      add(worktreeAt(list, checkout, home), {
        ...session,
        ...(whole ? {} : { spans, startedAt: Math.max(from, session.startedAt) }),
        ...(left ? { left, lastEventAt: to, state: 'done' } : {}),
      });
    }
  }
  for (const own of out.values()) own.sort((a, b) => b.lastEventAt - a.lastEventAt);
  return out;
}

// --- what each changes --------------------------------------------------------------------------
export interface WorktreeFile {
  path: string;
  // A, M, D, R … against the merge base; a new file git does not track yet is A.
  status: string;
  from?: string;
  // Not committed (or changed again since its last commit).
  uncommitted?: boolean;
}
export interface WorktreeChanges {
  // The ref it is compared with, and the commit they have in common.
  base?: string;
  mergeBase?: string;
  // When the commit they have in common was made (ms).
  forkedAt?: number;
  // Commits since then.
  ahead: number;
  files: WorktreeFile[];
}

const names = (text: string): WorktreeFile[] => {
  const fields = text.split('\0');
  const out: WorktreeFile[] = [];
  for (let index = 0; index < fields.length - 1; ) {
    const status = (fields[index++] || 'M')[0] as string;
    const first = fields[index++] || '';
    const moved = status === 'R' || status === 'C';
    const file = moved ? fields[index++] || first : first;
    if (file && !SKIPPED.test(file)) out.push({ path: file, status, ...(moved ? { from: first } : {}) });
  }
  return out;
};

/** The default branch: origin's, else main or master. */
export async function defaultBase(root: string): Promise<string | undefined> {
  const origin = await line(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (origin) return origin;
  const refs = (
    await line(root, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/main',
      'refs/heads/master',
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
    ])
  ).split('\n');
  return ['main', 'master', 'origin/main', 'origin/master'].find((name) => refs.includes(name));
}

/** The branch or commit this branch was cut from, as git noted in the branch's own log
 * (`branch: Created from feat/x`); undefined when it did not, or it tracks its own remote copy. */
export function cutFrom(root: string, branch: string | undefined): string | undefined {
  const common = branch && gitFolders(root)?.common;
  if (!common) return undefined;
  try {
    const first = fs.readFileSync(path.join(common, 'logs', 'refs', 'heads', branch), 'utf8').split('\n')[0] ?? '';
    const from = /\tbranch: Created from (\S+)$/.exec(first)?.[1]?.replace(/^refs\/(heads|remotes)\//, '');
    if (!from || from === branch || from.endsWith(`/${branch}`)) return undefined;
    return from === 'HEAD' ? /^\S+ ([0-9a-f]{40,64}) /.exec(first)?.[1] : from;
  } catch {
    return undefined;
  }
}

const isCommit = (ref: string) => /^[0-9a-f]{40,64}$/.test(ref);
/** A base as people say it: a branch's name, or a commit's first characters. */
export const baseName = (base: string): string => (isCommit(base) ? base.slice(0, 8) : base);

// What two commits have in common never changes, so it is asked once.
interface Common {
  mergeBase: string;
  ahead: number;
  // When that commit was made (ms): where the worktree's line leaves the timeline.
  at: number;
}
const COMMON = new Map<string, Promise<Common | undefined>>();
function commonOf(cwd: string, head: string, base: string): Promise<Common | undefined> {
  const pair = `${head} ${base}`;
  const known = COMMON.get(pair);
  if (known) return known;
  if (COMMON.size > 2000) COMMON.clear();
  const found = (async () => {
    const mergeBase = await line(cwd, ['merge-base', base, head]);
    if (!mergeBase) return undefined;
    const [ahead, at] = await Promise.all([
      line(cwd, ['rev-list', '--count', `${mergeBase}..${head}`]),
      line(cwd, ['log', '-1', '--format=%ct', mergeBase]),
    ]);
    return { mergeBase, ahead: Number(ahead) || 0, at: (Number(at) || 0) * 1000 };
  })();
  COMMON.set(pair, found);
  return found;
}

/** What a worktree changes: its branch since it left the base, plus everything not committed.
 * Of several bases (what it was cut from, the main checkout's branch, the default one) the one
 * it left last counts, so a branch cut from a feature branch shows its own work only. */
export async function worktreeChanges(
  worktree: Pick<Worktree, 'path' | 'head'>,
  bases: string[],
): Promise<WorktreeChanges> {
  const at = worktree.path;
  let found: ({ base: string } & Common) | undefined;
  for (const base of new Set(bases)) {
    const tip = isCommit(base) ? base : await line(at, ['rev-parse', '--verify', '-q', `${base}^{commit}`]);
    const common = tip && (await commonOf(at, worktree.head, tip));
    if (common && (!found || common.ahead < found.ahead)) found = { base, ...common };
  }
  const [all, dirty, untracked] = await Promise.all([
    git(at, ['diff', '--name-status', '-z', '-M', found?.mergeBase ?? 'HEAD', '--']).catch(() => ''),
    git(at, ['diff', '--name-only', '-z', 'HEAD', '--']).catch(() => ''),
    git(at, ['ls-files', '-z', '--others', '--exclude-standard']).catch(() => ''),
  ]);
  const open = new Set(dirty.split('\0').filter(Boolean));
  const files = names(all).map((file) => (open.has(file.path) ? { ...file, uncommitted: true } : file));
  // A folder here is another checkout inside this one, not this one's file.
  for (const file of untracked.split('\0'))
    if (file && !file.endsWith('/') && !SKIPPED.test(file) && !files.some((item) => item.path === file))
      files.push({ path: file, status: 'A', uncommitted: true });
  return {
    ...(found ? { base: found.base, mergeBase: found.mergeBase, ...(found.at ? { forkedAt: found.at } : {}) } : {}),
    ahead: found?.ahead ?? 0,
    files: files.slice(0, FILES),
  };
}

// --- the map's stages ----------------------------------------------------------------------------
export interface StagePlace {
  part: string;
  stage: string;
}
/** The stages these files hold, each once. */
export function stagesOf(files: string[], stages: Map<string, StagePlace[]>): StagePlace[] {
  const out = new Map<string, StagePlace>();
  for (const file of files) for (const place of stages.get(file) ?? []) out.set(`${place.part}/${place.stage}`, place);
  return [...out.values()];
}

// --- all of it together ---------------------------------------------------------------------------
export interface SessionRow {
  id: string;
  agent: string;
  cwd: string;
  title: string;
  startedAt: number;
  lastEventAt: number;
  state?: string;
  // Where it worked, when its edits say (agentwatch/session-work.ts): each checkout it changed and
  // the stretches of the session that belong there. Without it, the folder it started in counts.
  work?: SessionWork[];
}
export interface SessionWork {
  checkout: string;
  // From (included) and to (not included), in ms, in order.
  spans: [number, number][];
}
// A session as one worktree has it: with its times there, and `spans` when that is not all of it.
export interface OwnSession extends Omit<SessionRow, 'work'> {
  spans?: [number, number][];
  // It went on in another checkout.
  left?: boolean;
}
export interface Overlap {
  file: string;
  // The worktrees that change it, by name, and the stages it holds.
  worktrees: string[];
  stages: StagePlace[];
}
export interface WorktreeState extends Worktree, WorktreeChanges {
  stages: StagePlace[];
  // Its sessions, newest first.
  sessions: OwnSession[];
  // The newest of its last commit, uncommitted edit and session (ms).
  lastAt: number;
  active: boolean;
}
export interface WorktreeReport {
  // The main checkout's path, and the base most worktrees are compared with.
  main?: string;
  base?: string;
  worktrees: WorktreeState[];
  overlaps: Overlap[];
}

/** Where two of these worktrees change the same file. Commits one already has from the other
 * (its branch was cut from it) are not an overlap; what is not committed still is. */
export async function overlapsOf(
  list: (Worktree & WorktreeChanges)[],
  stages: Map<string, StagePlace[]> = new Map(),
): Promise<Overlap[]> {
  const holders = new Map<string, (Worktree & WorktreeChanges)[]>();
  for (const item of list)
    for (const file of item.files) holders.set(file.path, [...(holders.get(file.path) ?? []), item]);
  // Whether one worktree's branch already has the other's commits.
  const has = async (inner: Worktree, outer: Worktree) =>
    (await commonOf(outer.path, inner.head, outer.head))?.mergeBase === inner.head;
  const out: Overlap[] = [];
  for (const [file, group] of holders) {
    if (group.length < 2) continue;
    const both = new Set<Worktree>();
    for (const [index, one] of group.entries())
      for (const two of group.slice(index + 1)) {
        const open = (item: WorktreeChanges) => item.files.find((entry) => entry.path === file)?.uncommitted === true;
        const oneCounts = open(one) || !(await has(one, two));
        const twoCounts = open(two) || !(await has(two, one));
        if (oneCounts && twoCounts) both.add(one).add(two);
      }
    if (both.size)
      out.push({
        file,
        worktrees: group.filter((item) => both.has(item)).map((item) => item.name),
        stages: stages.get(file) ?? [],
      });
  }
  return out.sort((a, b) => b.worktrees.length - a.worktrees.length || a.file.localeCompare(b.file));
}

async function lastTouched(worktree: Worktree, files: WorktreeFile[]): Promise<number> {
  const committed = Number(await line(worktree.path, ['log', '-1', '--format=%ct', 'HEAD'])) * 1000 || 0;
  const times = await Promise.all(
    files
      .filter((file) => file.uncommitted && file.status !== 'D')
      .slice(0, STATS)
      .map((file) =>
        fsp.stat(path.join(worktree.path, file.path)).then(
          (stat) => stat.mtimeMs,
          () => 0,
        ),
      ),
  );
  return Math.max(committed, ...times);
}

/** Every worktree with its changes, stages and sessions, and where they overlap (among
 * the active ones). `sessions`: the agent sessions on record; `stages`: each file's stages on the map. */
// The main checkout is compared with the default branch, the others with its branch too. A
// branch's name reads better than the commit it was cut at, so that commit comes last.
function basesOf(root: string, item: Worktree, main: Worktree | undefined, fallback: string | undefined): string[] {
  const cut = cutFrom(root, item.branch);
  const named = cut && !isCommit(cut) ? [cut] : [];
  return [...named, ...(item.main ? [] : [main?.branch ?? main?.head]), fallback, cut].filter(
    (base): base is string => !!base && base !== item.branch,
  );
}
/** One worktree by its name, branch or path, with what it changes; undefined when there is none. */
export async function worktreeNamed(root: string, name: string): Promise<(Worktree & WorktreeChanges) | undefined> {
  const list = await listWorktrees(root);
  const item = findWorktree(list, name);
  if (!item) return undefined;
  const changes = await worktreeChanges(item, basesOf(root, item, list.find((one) => one.main), await defaultBase(root)));
  return { ...item, ...changes };
}

export async function worktreeReport(
  root: string,
  {
    sessions = [],
    stages = new Map(),
    now = Date.now(),
    home,
    known,
  }: {
    sessions?: SessionRow[];
    stages?: Map<string, StagePlace[]>;
    now?: number;
    home?: string;
    // What an earlier report said of a worktree nobody works in: taken as it is.
    known?: (worktree: Worktree, sessions: OwnSession[]) => WorktreeState | undefined;
  } = {},
): Promise<WorktreeReport> {
  const list = await listWorktrees(root);
  if (!list.length) return { worktrees: [], overlaps: [] };
  const main = list.find((item) => item.main);
  const fallback = await defaultBase(root);
  const owned = sessionsBy(list, sessions, home);
  const since = now - ACTIVE_DAYS * 86_400_000;
  const worktrees = await each(list, async (item): Promise<WorktreeState> => {
    const before = known?.(item, owned.get(item) ?? []);
    if (before) return before;
    const changes = await worktreeChanges(item, basesOf(root, item, main, fallback));
    const mine = owned.get(item) ?? [];
    const files = changes.files.map((file) => file.path);
    const lastAt = Math.max(await lastTouched(item, changes.files), mine[0]?.lastEventAt ?? 0);
    return {
      ...item,
      ...changes,
      // A file it moved is on the map where it was.
      stages: stagesOf([...files, ...changes.files.flatMap((file) => file.from ?? [])], stages),
      sessions: mine,
      lastAt,
      active: files.length > 0 && lastAt >= since,
    };
  });
  const overlaps = await overlapsOf(
    worktrees.filter((item) => item.active),
    stages,
  );
  return {
    ...(main ? { main: main.path } : {}),
    ...(fallback ? { base: fallback } : {}),
    worktrees,
    overlaps,
  };
}
