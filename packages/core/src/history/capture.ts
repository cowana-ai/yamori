// Yamori history (docs: ~/.yamori-review/design/DESIGN.md, "v4 — Yamori history"): hidden
// snapshots of a project's whole working tree, one per agent turn, so every claim about a
// session can be re-derived from (snapshot A → snapshot B) plus the log lines behind it.
//
// Shadow mode (the default): a bare repo at ~/.yamori/history/<repo-id>.git. Git runs with
// GIT_DIR=<shadow>, GIT_WORK_TREE=<project> and GIT_INDEX_FILE=<shadow>/index-<session>, so
// `add -A`, `write-tree`, `commit-tree` and `update-ref` touch only the shadow repo. Nothing
// is written into the project or its .git: never stash, reset, checkout, commit, add or
// restore against the user's repo, index or branch. Reads of the user's repo (HEAD, the
// tracked list, info/exclude) use GIT_OPTIONAL_LOCKS=0 so even an index refresh is skipped.
//
// Fast mode (opt-in, `mode: 'fast'`): the same refs under refs/yamori/ in the project's own
// .git (never refs/heads), so objects are shared and big repos snapshot fast. The session
// index lives in ~/.yamori/history/<repo-id>.fast, seeded from a copy of the project's index
// (its stat cache); git runs with an empty hooks folder (no reference-transaction hook fires),
// gc.auto=0 and no reflogs. `git push`, `--all` and `--tags` leave refs/yamori/ out, but
// `git push --mirror` and some backup tools copy it. Fast mode needs the top folder of a main
// checkout; anything else uses the shadow repo. The mode is remembered per project
// (<repo-id>.mode), so the hooks' process (hook.ts) writes where the editor reads.
//
// Crash safety: objects → commit → create-only update-ref → move head → journal (fsync).
// The journal is a cache, rebuilt from the refs' trailers on open and re-read when another
// process appended to it. One lock file per repo serialises captures across processes;
// stale locks and git's own lock files are removed.
//
// Retention (gc): every snapshot for 14 days; then only those that start or end a version;
// at 30 days none unless pinned (Accept, Reject's undo, a Redo's source). Kept snapshots are
// re-chained so dropped ones are unreachable; `git gc --prune=now` runs in the shadow repo
// only (in fast mode, git's own gc of the project collects them later).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ZERO = '0000000000000000000000000000000000000000';
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
// Secrets left out unless the project tracks them: .env*, *.pem, *.key, id_*.
const SECRET = /^(?:\.env.*|.*\.pem|.*\.key|id_.*)$/i;
// How long a lock may sit before it counts as stale (its process gone, or too old).
const LOCK_STALE_MS = 10 * 60_000;
const LOCK_WAIT_MS = 20_000;
const NAME = 'Yamori';
const EMAIL = 'yamori@localhost';
const DAY_MS = 86_400_000;
export const RETENTION = { keepAllDays: 14, deleteDays: 30 } as const;
export type HistoryMode = 'shadow' | 'fast';
// The refs a snapshot is pinned by (kept whatever its age).
const PINNING = ['refs/yamori/pins/', 'refs/yamori/accepted/', 'refs/yamori/rejected/'];
// What fast mode writes into a project's .git (a Redo's refs/yamori/tmp/ stays with its copy).
const FAST_REFS = ['refs/yamori/s/', ...PINNING];

export interface HistoryOptions {
  // ~/.yamori by default (paths.ts homeDir); the shadow repos live in <home>/history.
  home?: string;
  maxFileBytes?: number;
  now?: () => number;
  // Shadow repo (default) or fast mode; omitted: the mode last chosen for this project.
  mode?: HistoryMode;
  // Tests only: stop the process at a step (to prove a crash leaves no corruption).
  crashAt?: 'after-commit-tree';
}

export interface SnapshotInput {
  agent: string;
  session: string;
  // 0 is the "before" snapshot; omitted: the next turn number.
  turn?: number;
  // The prompt this turn answers (its id, or a hash of its words).
  prompt?: string;
  // The log lines this turn covers.
  log?: { path: string; from: number; to: number };
  // Who asked: an agent hook (hook.ts). A session hooks have captured is theirs: the log
  // tailer's snapshots of it are skipped.
  source?: 'hook';
  // No new snapshot when the tree is the session's last one (hooks fire on every edit).
  skipSame?: boolean;
  // Paths to record differently from the working tree (text, or null: absent), for a
  // "before" taken after the first edit from the file's original text. Only paths the
  // snapshot would hold anyway (not ignored, not skipped).
  override?: { file: string; text: string | null }[];
}

export interface Snapshot {
  ref: string;
  commit: string;
  tree: string;
  parent?: string;
  agent: string;
  session: string;
  turn: number;
  ts: number;
  // The user's HEAD when it was taken (none outside git, or on an unborn branch).
  base?: string;
  prompt?: string;
  log?: string;
  // Paths left out (too large, or secrets the project does not track), never silently.
  skipped: string[];
  source?: 'hook';
}

export interface GcOptions {
  // The snapshots that start or end a version of a session (evidence.ts versionBoundaries);
  // absent or undefined: every snapshot whose tree differs from the one before it.
  boundaries?: (chain: Snapshot[]) => Promise<Iterable<string> | undefined>;
}
export interface GcResult {
  kept: number;
  dropped: number;
  // Kept snapshots given a new parent (their ids changed).
  rewritten: number;
  // Whether `git gc --prune=now` ran (shadow mode, something dropped).
  pruned: boolean;
}

type Env = Record<string, string | undefined>;

// A git child with no inherited GIT_* variables, no prompts and no optional locks.
function cleanEnv(extra: Env = {}): NodeJS.ProcessEnv {
  const env: Env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value;
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...extra } as NodeJS.ProcessEnv;
}

function run(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd: options.cwd, env: options.env ?? cleanEnv(), maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr: String(stderr) }));
        else resolve(String(stdout));
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}
const quiet = (promise: Promise<string>) => promise.then((out) => out.trim()).catch(() => '');
// A blob's bytes (file contents are not always text).
function runBytes(args: string[], env: NodeJS.ProcessEnv): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    execFile(
      'git',
      args,
      { env, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout as Buffer)),
    ),
  );
}

// A ref name part from a session or agent id ('~', ':', spaces and the like are not allowed).
export const refPart = (text: string) =>
  text
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 120) || 'x';

/** The shadow repo's name for a project: a hash of its real path, and its folder name. */
export function repoId(project: string): string {
  const real = fs.realpathSync(project);
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
  return `${refPart(path.basename(real)).slice(0, 40)}-${hash}`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function fsyncAppend(file: string, line: string): void {
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, line);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

const trailer = (body: string, key: string) => new RegExp(`^${key}: ?(.*)$`, 'm').exec(body)?.[1]?.trim() || undefined;

export class History {
  readonly project: string;
  readonly id: string;
  readonly dir: string;
  readonly shadow: string;
  // Where the snapshots are: the shadow repo, or (fast mode) the project's .git.
  readonly store: string;
  readonly mode: HistoryMode;
  // Why fast mode was asked for but not used.
  readonly modeNote?: string;
  readonly journalFile: string;
  readonly lockFile: string;
  // The session indexes: in the shadow repo, or (fast mode) beside it, never in .git.
  private readonly indexes: string;
  private readonly hooks: string;
  private readonly options: HistoryOptions;
  private opened?: Promise<void>;
  private entries: Snapshot[] = [];
  // The journal as last read or written (size and time), to see another process's appends.
  private journalStamp = '';

  constructor(project: string, options: HistoryOptions = {}) {
    this.options = options;
    this.project = fs.realpathSync(project);
    this.id = repoId(this.project);
    const home = options.home || process.env.YAMORI_HOME || path.join(os.homedir(), '.yamori');
    this.dir = path.join(home, 'history');
    this.shadow = path.join(this.dir, `${this.id}.git`);
    this.lockFile = path.join(this.dir, `${this.id}.lock`);
    // An empty hooks folder: no hook of any repo runs during a capture.
    this.hooks = path.join(this.dir, 'no-hooks');
    let wanted = options.mode;
    if (!wanted)
      try {
        wanted = fs.readFileSync(this.modeFile, 'utf8').trim() === 'fast' ? 'fast' : 'shadow';
      } catch {
        wanted = 'shadow';
      }
    const dotGit = path.join(this.project, '.git');
    const mainCheckout = (() => {
      try {
        return fs.statSync(dotGit).isDirectory() && fs.existsSync(path.join(dotGit, 'HEAD'));
      } catch {
        return false;
      }
    })();
    this.mode = wanted === 'fast' && mainCheckout ? 'fast' : 'shadow';
    if (wanted === 'fast' && !mainCheckout)
      this.modeNote =
        "Fast mode needs the top folder of a git repository's main checkout; this project uses Yamori's own repo.";
    this.store = this.mode === 'fast' ? dotGit : this.shadow;
    this.indexes = this.mode === 'fast' ? path.join(this.dir, `${this.id}.fast`) : this.shadow;
    this.journalFile = path.join(this.dir, `${this.id}${this.mode === 'fast' ? '.fast' : ''}.journal.jsonl`);
  }

  private get modeFile(): string {
    return path.join(this.dir, `${this.id}.mode`);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // Git against the store (the shadow repo, or in fast mode the project's .git), with the
  // project as its work tree and a per-session index outside the project.
  private shadowGit(args: string[], session = 'meta', extra: Env = {}, input?: string): Promise<string> {
    const env = cleanEnv({
      GIT_DIR: this.store,
      GIT_WORK_TREE: this.project,
      GIT_INDEX_FILE: path.join(this.indexes, `index-${refPart(session)}`),
      ...extra,
    });
    return run(
      [
        '-c',
        `core.hooksPath=${this.hooks}`,
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        '-c',
        'core.logAllRefUpdates=false',
        ...(this.mode === 'fast' ? ['-c', `core.excludesFile=${path.join(this.indexes, 'exclude')}`] : []),
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'core.safecrlf=false',
        '-c',
        'advice.addEmbeddedRepo=false',
        '-c',
        `user.name=${NAME}`,
        '-c',
        `user.email=${EMAIL}`,
        ...args,
      ],
      { cwd: this.project, env, ...(input !== undefined ? { input } : {}) },
    );
  }

  // Read-only git against the user's own repo (never anything that writes).
  private userGit(args: string[]): Promise<string> {
    return quiet(run(['-c', 'core.fsmonitor=false', ...args], { cwd: this.project }));
  }

  /** Creates the shadow repo if needed, clears stale locks and temp files, rebuilds the journal. */
  open(): Promise<void> {
    this.opened ??= (async () => {
      fs.mkdirSync(this.hooks, { recursive: true });
      await this.locked(async () => {
        // The mode chosen in the editor, for the hooks' process.
        if (this.options.mode && !this.modeNote) {
          let was = '';
          try {
            was = fs.readFileSync(this.modeFile, 'utf8').trim();
          } catch {
            /* Not chosen before. */
          }
          if (was !== this.options.mode) writeAtomic(this.modeFile, `${this.options.mode}\n`);
        }
        if (this.mode === 'fast') fs.mkdirSync(this.indexes, { recursive: true });
        else if (!fs.existsSync(path.join(this.shadow, 'HEAD'))) {
          await run(['init', '-q', '--bare', this.shadow], { env: cleanEnv() });
          await run(['--git-dir', this.shadow, 'config', 'gc.auto', '0'], { env: cleanEnv() });
          await run(['--git-dir', this.shadow, 'config', 'core.logAllRefUpdates', 'false'], { env: cleanEnv() });
        }
        this.cleanStale();
        await this.rebuildJournal();
      });
    })();
    return this.opened;
  }

  // Runs `work` holding the repo's lock file (create-exclusive; a dead or old holder is stale).
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    fs.mkdirSync(this.dir, { recursive: true });
    const started = Date.now();
    for (;;) {
      try {
        const fd = fs.openSync(this.lockFile, 'wx');
        fs.writeSync(fd, `${process.pid} ${Date.now()}\n`);
        fs.closeSync(fd);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (this.staleLock()) {
          fs.rmSync(this.lockFile, { force: true });
          continue;
        }
        if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`Yamori history is busy (${this.lockFile}).`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    try {
      return await work();
    } finally {
      fs.rmSync(this.lockFile, { force: true });
    }
  }

  private staleLock(): boolean {
    try {
      const [pid, at] = fs.readFileSync(this.lockFile, 'utf8').trim().split(' ').map(Number);
      if (!pid || !alive(pid)) return true;
      return Date.now() - (at || 0) > LOCK_STALE_MS;
    } catch {
      return false;
    }
  }

  // With the repo lock held, any git lock or temp file left in the shadow is from a crash.
  // In fast mode only Yamori's own folders: the index folder, and in .git the lock files
  // under refs/yamori/ older than the stale age (git's own locks elsewhere are the user's).
  private cleanStale(): void {
    const walk = (dir: string, old = 0) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, old);
        else if (
          (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) &&
          (!old || Date.now() - fs.statSync(full).mtimeMs > old)
        )
          fs.rmSync(full, { force: true });
      }
    };
    if (this.mode === 'fast') {
      if (fs.existsSync(this.indexes)) walk(this.indexes);
      const ours = path.join(this.store, 'refs', 'yamori');
      if (fs.existsSync(ours)) walk(ours, LOCK_STALE_MS);
    } else if (fs.existsSync(this.shadow)) walk(this.shadow);
    for (const name of fs.readdirSync(this.dir))
      if (name.startsWith(`${this.id}.journal.jsonl.`) && name.endsWith('.tmp'))
        fs.rmSync(path.join(this.dir, name), { force: true });
  }

  /** The journal rebuilt from the refs: refs it lacks are added, entries without refs dropped. */
  private async rebuildJournal(): Promise<void> {
    const out = await this.shadowGit([
      'for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(tree)%00%(parent)%00%(committerdate:unix)%00%(contents)%00%00',
      'refs/yamori/s/',
    ]).catch(() => '');
    const fromRefs: Snapshot[] = [];
    for (const record of out.split('\0\0\n')) {
      const [ref, commit, tree, parent, at, body = ''] = record.split('\0');
      if (!ref || !commit || ref.endsWith('/head')) continue;
      const skipped = trailer(body, 'Skipped');
      fromRefs.push({
        ref,
        commit,
        tree: tree as string,
        ...(parent ? { parent: parent.split(' ')[0] } : {}),
        agent: trailer(body, 'Agent') ?? '',
        session: trailer(body, 'Yamori-Session') ?? '',
        turn: Number(trailer(body, 'Yamori-Turn') ?? -1),
        ts: Number(at) * 1000,
        ...(trailer(body, 'Base') ? { base: trailer(body, 'Base') } : {}),
        ...(trailer(body, 'Yamori-Prompt') ? { prompt: trailer(body, 'Yamori-Prompt') } : {}),
        ...(trailer(body, 'Yamori-Log') ? { log: trailer(body, 'Yamori-Log') } : {}),
        skipped: skipped && skipped !== '-' ? JSON.parse(skipped) : [],
        ...(trailer(body, 'Yamori-Source') === 'hook' ? { source: 'hook' as const } : {}),
      });
    }
    let journal: Snapshot[] = [];
    try {
      journal = fs
        .readFileSync(this.journalFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Snapshot];
          } catch {
            return [];
          }
        });
    } catch {
      /* No journal yet. */
    }
    const live = new Map(fromRefs.map((entry) => [entry.ref, entry]));
    const kept = journal.filter((entry) => live.get(entry.ref)?.commit === entry.commit);
    const known = new Set(kept.map((entry) => entry.ref));
    const all = [...kept, ...fromRefs.filter((entry) => !known.has(entry.ref))].sort(
      (a, b) => a.ts - b.ts || a.ref.localeCompare(b.ref),
    );
    if (all.length !== journal.length || kept.length !== journal.length)
      writeAtomic(this.journalFile, all.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    this.entries = all;
    this.journalStamp = this.stamp();
  }

  private stamp(): string {
    try {
      const stat = fs.statSync(this.journalFile);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return '';
    }
  }

  // Another process (a hook, another window) appended to the journal or rewrote it: read it again.
  private refresh(): void {
    if (!this.opened) return;
    const now = this.stamp();
    if (now === this.journalStamp) return;
    let text = '';
    try {
      text = fs.readFileSync(this.journalFile, 'utf8');
    } catch {
      /* Deleted: no snapshots. */
    }
    const byRef = new Map<string, Snapshot>();
    for (const line of text.split('\n'))
      try {
        if (line) byRef.set((JSON.parse(line) as Snapshot).ref, JSON.parse(line) as Snapshot);
      } catch {
        /* A torn line. */
      }
    this.entries = [...byRef.values()].sort((a, b) => a.ts - b.ts || a.ref.localeCompare(b.ref));
    this.journalStamp = now;
  }

  /** Every snapshot, oldest first (the journal). */
  journal(): Snapshot[] {
    this.refresh();
    return [...this.entries];
  }

  // What `add -A` must leave out: files over the size limit, and secrets the project does
  // not track. Everything else follows .gitignore files, info/exclude and the global excludes.
  private async skipList(session: string): Promise<string[]> {
    const listed = await this.shadowGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], session);
    const files = [...new Set(listed.split('\0').filter(Boolean))];
    const limit = this.options.maxFileBytes ?? MAX_FILE_BYTES;
    let tracked: Set<string> | undefined;
    const skipped: string[] = [];
    for (const file of files) {
      const base = path.posix.basename(file);
      if (SECRET.test(base)) {
        tracked ??= new Set((await this.userGit(['ls-files', '-z'])).split('\0').filter(Boolean));
        if (!tracked.has(file)) {
          skipped.push(file);
          continue;
        }
      }
      try {
        const stat = fs.lstatSync(path.join(this.project, file));
        if (stat.isFile() && stat.size > limit) skipped.push(file);
      } catch {
        /* Gone since it was listed: add -A records that. */
      }
    }
    return skipped.sort();
  }

  // The project's info/exclude (and Yamori's own folder) as the shadow's info/exclude. Fast
  // mode reads the project's info/exclude itself; Yamori's folder is added to a copy of the
  // global excludes file, passed as core.excludesFile.
  private async syncExcludes(): Promise<void> {
    if (this.mode === 'fast') {
      const configured = await this.userGit(['config', '--path', '--get', 'core.excludesFile']);
      const global =
        configured || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'git', 'ignore');
      let text = '';
      try {
        text = fs.readFileSync(global, 'utf8');
      } catch {
        /* No global excludes. */
      }
      const next = `${text}${text && !text.endsWith('\n') ? '\n' : ''}# Yamori history\n/.yamori/\n`;
      const file = path.join(this.indexes, 'exclude');
      if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== next) writeAtomic(file, next);
      return;
    }
    const gitPath = await this.userGit(['rev-parse', '--git-path', 'info/exclude']);
    let text = '';
    if (gitPath) {
      try {
        text = fs.readFileSync(path.resolve(this.project, gitPath), 'utf8');
      } catch {
        /* No exclude file. */
      }
    }
    fs.mkdirSync(path.join(this.shadow, 'info'), { recursive: true });
    const next = `${text}${text && !text.endsWith('\n') ? '\n' : ''}# Yamori history\n/.yamori/\n`;
    const file = path.join(this.shadow, 'info', 'exclude');
    if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== next) writeAtomic(file, next);
  }

  /** Takes one snapshot of the project for an agent session's turn. */
  async snapshot(input: SnapshotInput): Promise<Snapshot> {
    await this.open();
    return this.locked(async () => {
      this.refresh();
      const agent = refPart(input.agent);
      const session = refPart(input.session);
      const space = `refs/yamori/s/${agent}-${session}`;
      const mine = this.entries.filter((entry) => entry.ref.startsWith(`${space}/`));
      // Hooks capture this session: the log tailer's snapshots of it would only repeat them.
      const last = mine.at(-1);
      if (input.source !== 'hook' && last && mine.some((entry) => entry.source === 'hook')) return last;
      await this.syncExcludes();
      const skipped = await this.skipList(session);
      // Fast mode: a new session index starts as a copy of the project's index (its stat
      // cache), so unchanged files are not hashed again. The project's index is only read.
      const index = path.join(this.indexes, `index-${session}`);
      if (this.mode === 'fast' && !fs.existsSync(index)) {
        const own = await this.userGit(['rev-parse', '--git-path', 'index']);
        if (own && fs.existsSync(path.resolve(this.project, own)))
          fs.copyFileSync(path.resolve(this.project, own), index);
      }
      // Stage the tree into the session's own index: everything but the skipped paths.
      const specs = path.join(this.indexes, `pathspec-${session}.tmp`);
      fs.writeFileSync(specs, ['.', ...skipped.map((file) => `:(exclude,literal)${file}`)].join('\0'));
      const add = ['add', '-A', `--pathspec-from-file=${specs}`, '--pathspec-file-nul'];
      await this.shadowGit(add, session).catch(async (error) => {
        // A seeded index git cannot use (a split or sparse index): start it empty.
        if (this.mode !== 'fast') throw error;
        fs.rmSync(index, { force: true });
        await this.shadowGit(add, session);
      });
      fs.rmSync(specs, { force: true });
      // A skipped path captured before (it grew, or became a secret) leaves the shadow index.
      if (skipped.length)
        await this.shadowGit(
          ['update-index', '--force-remove', '-z', '--stdin'],
          session,
          {},
          `${skipped.join('\0')}\0`,
        );
      for (const { file, text } of input.override ?? []) {
        const staged = (await this.shadowGit(['ls-files', '-s', '--', file], session)).trim();
        if (text === null) {
          if (staged) await this.shadowGit(['update-index', '--force-remove', '--', file], session);
          continue;
        }
        // Only a path the snapshot holds anyway (an ignored or skipped one stays out).
        if (!staged) continue;
        const oid = (await this.shadowGit(['hash-object', '-w', '--no-filters', '--stdin'], session, {}, text)).trim();
        const mode = staged.split(' ')[0] || '100644';
        await this.shadowGit(['update-index', '--cacheinfo', `${mode},${oid},${file}`], session);
      }
      const tree = (await this.shadowGit(['write-tree'], session)).trim();
      const head = (await quiet(this.shadowGit(['rev-parse', '-q', '--verify', `${space}/head`], session))) || '';
      if (input.skipSame && head && last?.commit === head && last.tree === tree) return last;
      const base = await this.userGit(['rev-parse', '-q', '--verify', 'HEAD']);
      const turns = this.entries.filter((entry) => entry.ref.startsWith(`${space}/`)).map((entry) => entry.turn);
      const next = turns.length ? Math.max(...turns) + 1 : 1;
      // A "before" (turn 0) for a session that has snapshots already, such as from a map that
      // started again while the session went on: the next turn instead. Probing from 0 gave up
      // after 50 turns that exist ("cannot lock ref … reference already exists").
      let turn = input.turn === 0 && turns.length ? next : (input.turn ?? next);
      const ts = this.now();
      const date = `${Math.floor(ts / 1000)} +0000`;
      const log = input.log ? `${input.log.path}:${input.log.from}-${input.log.to}` : '';
      const message = (n: number) =>
        [
          `${n === 0 ? 'before' : `turn ${n}`} of ${input.agent} ${input.session}`,
          '',
          `Yamori-Session: ${input.session}`,
          `Yamori-Turn: ${n}`,
          ...(input.prompt ? [`Yamori-Prompt: ${input.prompt}`] : []),
          ...(log ? [`Yamori-Log: ${log}`] : []),
          `Agent: ${input.agent}`,
          ...(base ? [`Base: ${base}`] : []),
          `Skipped: ${skipped.length ? JSON.stringify(skipped) : '-'}`,
          ...(input.source ? [`Yamori-Source: ${input.source}`] : []),
          '',
        ].join('\n');
      const dates = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      let commit = '';
      let ref = '';
      // Create-only: a ref that exists already (another process, a replayed turn) is never
      // moved; the next number is taken instead.
      for (let tries = 0; tries < 50; tries++, turn++) {
        commit = (
          await this.shadowGit(['commit-tree', tree, ...(head ? ['-p', head] : [])], session, dates, message(turn))
        ).trim();
        if (this.options.crashAt === 'after-commit-tree') process.kill(process.pid, 'SIGKILL');
        ref = `${space}/${turn}`;
        try {
          await this.shadowGit(['update-ref', '--no-deref', ref, commit, ZERO], session);
          break;
        } catch (error) {
          if (tries === 49) throw error;
        }
      }
      await this.shadowGit(['update-ref', '--no-deref', `${space}/head`, commit, head || ZERO], session);
      const entry: Snapshot = {
        ref,
        commit,
        tree,
        ...(head ? { parent: head } : {}),
        agent: input.agent,
        session: input.session,
        turn,
        ts,
        ...(base ? { base } : {}),
        ...(input.prompt ? { prompt: input.prompt } : {}),
        ...(log ? { log } : {}),
        skipped,
        ...(input.source ? { source: input.source } : {}),
      };
      fsyncAppend(this.journalFile, `${JSON.stringify(entry)}\n`);
      this.entries.push(entry);
      this.journalStamp = this.stamp();
      return entry;
    });
  }

  /** The diff between two snapshots, from the shadow repo (read-only). */
  diff(a: string, b: string, args: string[] = []): Promise<string> {
    return this.shadowGit(['diff', '--no-color', ...args, a, b]);
  }

  /**
   * Disk used by this project's history (the shadow repo and its journal), and its snapshots.
   * In fast mode the snapshots' objects are in the project's .git: `shared`, not counted.
   */
  async usage(): Promise<{ bytes: number; snapshots: number; mode: HistoryMode; shared?: true; note?: string }> {
    const size = (target: string): number => {
      try {
        const stat = fs.lstatSync(target);
        if (!stat.isDirectory()) return stat.size;
        return fs.readdirSync(target).reduce((sum, name) => sum + size(path.join(target, name)), 0);
      } catch {
        return 0;
      }
    };
    if (this.mode === 'fast' || fs.existsSync(this.shadow)) await this.open();
    this.refresh();
    return {
      bytes: size(this.shadow) + size(this.journalFile) + (this.mode === 'fast' ? size(this.indexes) : 0),
      snapshots: this.entries.length,
      mode: this.mode,
      ...(this.mode === 'fast' ? { shared: true as const } : {}),
      ...(this.modeNote ? { note: this.modeNote } : {}),
    };
  }

  /**
   * Deletes this project's history in both modes: the shadow repo, the journals, and the
   * snapshot refs under refs/yamori/ in the project's .git (fast mode; its objects go with
   * git's own gc). The project's files, branches and index are untouched.
   */
  async remove(): Promise<void> {
    await this.locked(async () => {
      fs.rmSync(this.shadow, { recursive: true, force: true });
      fs.rmSync(path.join(this.dir, `${this.id}.fast`), { recursive: true, force: true });
      for (const name of ['journal.jsonl', 'fast.journal.jsonl', 'gc', 'words.json'])
        fs.rmSync(path.join(this.dir, `${this.id}.${name}`), { force: true });
      const dotGit = path.join(this.project, '.git');
      if (fs.existsSync(path.join(dotGit, 'HEAD'))) {
        const refs = await quiet(
          run(['for-each-ref', '--format=delete %(refname) %(objectname)', ...FAST_REFS], {
            env: cleanEnv({ GIT_DIR: dotGit }),
          }),
        );
        if (refs)
          await run(
            ['-c', `core.hooksPath=${this.hooks}`, '-c', 'core.logAllRefUpdates=false', 'update-ref', '--stdin'],
            { env: cleanEnv({ GIT_DIR: dotGit }), input: `${refs}\n` },
          );
      }
      this.entries = [];
      this.journalStamp = '';
      this.words = undefined;
      this.opened = undefined;
    });
  }

  // --- the versions view's model words (history/words.ts), cached beside the snapshots ---
  private words?: Map<string, string>;
  private get wordsFile(): string {
    return path.join(this.dir, `${this.id}.words.json`);
  }
  /** The cached model words, by key (a snapshot pair and its steps). */
  wording(): { get(key: string): string | undefined; has(key: string): boolean } {
    if (!this.words) {
      this.words = new Map();
      try {
        for (const [key, text] of Object.entries(JSON.parse(fs.readFileSync(this.wordsFile, 'utf8'))))
          if (typeof text === 'string') this.words.set(key, text);
      } catch {
        /* None yet. */
      }
    }
    const words = this.words;
    return { get: (key) => words.get(key), has: (key) => words.has(key) };
  }
  /** Keeps model words for next time (the same snapshots and steps never ask again). */
  saveWords(add: Record<string, string>): void {
    this.wording();
    for (const [key, text] of Object.entries(add)) this.words?.set(key, text);
    fs.mkdirSync(this.dir, { recursive: true });
    writeAtomic(this.wordsFile, `${JSON.stringify(Object.fromEntries(this.words ?? []))}\n`);
  }

  /** The project's branch whose tip is this commit (read-only), if one is. */
  async branchAt(commit: string | undefined): Promise<string | undefined> {
    if (!commit || !/^[0-9a-f]{40}$/.test(commit)) return undefined;
    const current = await this.userGit(['symbolic-ref', '-q', '--short', 'HEAD']);
    const names = (
      await this.userGit(['for-each-ref', '--points-at', commit, '--format=%(refname:short)', 'refs/heads/'])
    )
      .split('\n')
      .filter(Boolean);
    return names.includes(current) ? current : names[0];
  }

  /** Retention, at most once a day: gc() unless it ran in the last 24 hours. */
  async maybeGc(options: GcOptions = {}): Promise<GcResult | undefined> {
    const file = path.join(this.dir, `${this.id}.gc`);
    try {
      if (this.now() - Number(fs.readFileSync(file, 'utf8')) < DAY_MS) return undefined;
    } catch {
      /* Never ran. */
    }
    const result = await this.gc(options);
    writeAtomic(file, `${this.now()}\n`);
    return result;
  }

  /**
   * Retention: every snapshot younger than 14 days stays; from 14 to 30 days only a
   * session's first and last snapshots and those that start or end one of its versions;
   * older ones go. Pinned snapshots (Accept, Reject's undo, a Redo's source) always stay.
   * The kept ones after a dropped one are re-chained (same tree, message and dates, a new
   * parent) and every ref to them moves in one transaction; then, in shadow mode only,
   * `git gc --prune=now` frees the dropped ones. Fast mode never runs gc in the project.
   */
  async gc(options: GcOptions = {}): Promise<GcResult> {
    await this.open();
    return this.locked(async () => {
      this.refresh();
      const now = this.now();
      const pins = (await quiet(this.shadowGit(['for-each-ref', '--format=%(refname) %(objectname)', ...PINNING])))
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split(' ') as [string, string]);
      const pinned = new Set(pins.map(([, oid]) => oid));
      const spaces = new Map<string, Snapshot[]>();
      for (const entry of this.entries) {
        const space = entry.ref.slice(0, entry.ref.lastIndexOf('/'));
        spaces.set(space, [...(spaces.get(space) ?? []), entry]);
      }
      const updates: string[] = [];
      const moved = new Map<string, string>();
      const result: GcResult = { kept: 0, dropped: 0, rewritten: 0, pruned: false };
      for (const [space, list] of spaces) {
        const chain = list.sort((a, b) => a.turn - b.turn);
        const age = (snapshot: Snapshot) => now - snapshot.ts;
        const middle = (snapshot: Snapshot) =>
          !pinned.has(snapshot.commit) &&
          age(snapshot) > RETENTION.keepAllDays * DAY_MS &&
          age(snapshot) <= RETENTION.deleteDays * DAY_MS;
        let bounds: Set<string> | undefined;
        if (chain.some(middle) && options.boundaries) {
          const got = await options.boundaries(chain).catch(() => undefined);
          bounds = got ? new Set(got) : undefined;
        }
        const keep = (snapshot: Snapshot, index: number) => {
          if (pinned.has(snapshot.commit) || age(snapshot) <= RETENTION.keepAllDays * DAY_MS) return true;
          if (age(snapshot) > RETENTION.deleteDays * DAY_MS) return false;
          if (index === 0 || index === chain.length - 1) return true;
          return bounds ? bounds.has(snapshot.commit) : snapshot.tree !== chain[index - 1]?.tree;
        };
        let parent: string | undefined;
        let dropped = false;
        for (const [index, snapshot] of chain.entries()) {
          if (!keep(snapshot, index)) {
            updates.push(`delete ${snapshot.ref} ${snapshot.commit}`);
            result.dropped++;
            dropped = true;
            continue;
          }
          result.kept++;
          let commit = snapshot.commit;
          if (dropped) {
            commit = await this.rechain(snapshot.commit, parent);
            moved.set(snapshot.commit, commit);
            updates.push(`update ${snapshot.ref} ${commit} ${snapshot.commit}`);
            result.rewritten++;
          }
          parent = commit;
        }
        if (!dropped) continue;
        const head = await quiet(this.shadowGit(['rev-parse', '-q', '--verify', `${space}/head`]));
        if (head) updates.push(parent ? `update ${space}/head ${parent} ${head}` : `delete ${space}/head ${head}`);
      }
      if (!updates.length) return result;
      // A pin, Accept or Reject of a re-chained snapshot follows it.
      for (const [ref, oid] of pins) {
        const next = moved.get(oid);
        if (!next) continue;
        if (ref.startsWith('refs/yamori/pins/'))
          updates.push(`delete ${ref} ${oid}`, `create refs/yamori/pins/${next} ${next}`);
        else updates.push(`update ${ref} ${next} ${oid}`);
      }
      // One transaction: every ref moves, or none does.
      await this.shadowGit(['update-ref', '--stdin'], 'meta', {}, `${updates.join('\n')}\n`);
      writeAtomic(this.journalFile, '');
      this.entries = [];
      await this.rebuildJournal();
      if (this.mode === 'shadow' && result.dropped) {
        // The session indexes may name blobs only dropped snapshots had: they are only a
        // stat cache, so the next snapshot of a session hashes its tree again.
        for (const name of fs.readdirSync(this.shadow))
          if (name.startsWith('index-')) fs.rmSync(path.join(this.shadow, name), { force: true });
        await run(['-c', `core.hooksPath=${this.hooks}`, '-c', 'gc.auto=0', 'gc', '--quiet', '--prune=now'], {
          env: cleanEnv({ GIT_DIR: this.shadow }),
        });
        result.pruned = true;
      }
      return result;
    });
  }

  // A kept snapshot's commit again with a new parent: the same tree, message and dates.
  private async rechain(commit: string, parent: string | undefined): Promise<string> {
    const raw = await this.shadowGit(['cat-file', 'commit', commit]);
    const split = raw.indexOf('\n\n');
    const header = raw.slice(0, split);
    const date = (who: string) => new RegExp(`^${who} .* (\\d+ [+-]\\d{4})$`, 'm').exec(header)?.[1] ?? '';
    const tree = /^tree ([0-9a-f]+)$/m.exec(header)?.[1] ?? '';
    return (
      await this.shadowGit(
        ['commit-tree', tree, ...(parent ? ['-p', parent] : [])],
        'meta',
        { GIT_AUTHOR_DATE: date('author'), GIT_COMMITTER_DATE: date('committer') },
        raw.slice(split + 2),
      )
    ).trim();
  }

  // --- Accept, Reject (and its undo), Redo from here (M4) ------------------------------------
  // None of these runs stash, reset, checkout, commit, add or restore on the user's repo,
  // index or branch. Reject writes the session's files into the working tree only.

  private space(agent: string, session: string) {
    return `refs/yamori/s/${refPart(agent)}-${refPart(session)}`;
  }
  private accepted(agent: string, session: string) {
    return `refs/yamori/accepted/${refPart(agent)}-${refPart(session)}`;
  }

  /** A session's snapshots from its review baseline on: the last Accept, else its first. */
  async chain(agent: string, session: string): Promise<Snapshot[]> {
    await this.open();
    this.refresh();
    const space = `${this.space(agent, session)}/`;
    const all = this.entries.filter((entry) => entry.ref.startsWith(space)).sort((a, b) => a.turn - b.turn);
    const base = await quiet(this.shadowGit(['rev-parse', '-q', '--verify', this.accepted(agent, session)]));
    const at = base ? all.findIndex((entry) => entry.commit === base) : -1;
    return at > 0 ? all.slice(at) : all;
  }

  /** Accept: the snapshot becomes the session's review baseline, and is pinned. */
  async accept(input: { agent: string; session: string; commit: string }): Promise<void> {
    await this.open();
    await this.locked(async () => {
      await this.shadowGit(['cat-file', '-e', `${input.commit}^{commit}`]);
      await this.shadowGit(['update-ref', this.accepted(input.agent, input.session), input.commit]);
      await this.pin(input.commit);
    });
  }

  // A pinned snapshot is kept whatever its age (retention, M5).
  private async pin(commit: string): Promise<void> {
    await this.shadowGit(['update-ref', `refs/yamori/pins/${commit}`, commit, ZERO]).catch(() => {});
  }

  /** Each path's blob id in a snapshot (a path it lacks is left out). Read-only. */
  async blobsAt(commit: string, paths: string[]): Promise<Map<string, string>> {
    await this.open();
    return new Map([...(await this.tree(commit, paths))].map(([file, entry]) => [file, entry.oid]));
  }

  // Each path's mode and blob in a snapshot.
  private async tree(commit: string, paths: string[]): Promise<Map<string, { mode: string; oid: string }>> {
    const out = new Map<string, { mode: string; oid: string }>();
    if (!paths.length) return out;
    const listed = await this.shadowGit(['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths]);
    for (const row of listed.split('\0')) {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(row);
      if (match && match[2] === 'blob')
        out.set(match[4] as string, { mode: match[1] as string, oid: match[3] as string });
    }
    return out;
  }

  // What each path holds in the working tree now, as a blob id (undefined: no file).
  private async current(paths: string[]): Promise<Map<string, string | undefined>> {
    const out = new Map<string, string | undefined>();
    const present = paths.filter((file) => {
      try {
        return (
          fs.lstatSync(path.join(this.project, file)).isFile() ||
          fs.lstatSync(path.join(this.project, file)).isSymbolicLink()
        );
      } catch {
        return false;
      }
    });
    for (const file of paths) out.set(file, undefined);
    if (present.length) {
      const oids = (await this.shadowGit(['hash-object', '--stdin-paths'], 'meta', {}, `${present.join('\n')}\n`))
        .trim()
        .split('\n');
      for (const [index, file] of present.entries()) out.set(file, oids[index]);
    }
    return out;
  }

  // Writes paths into the working tree as a snapshot has them (a path it lacks is deleted).
  private async put(commit: string, paths: string[]): Promise<void> {
    const entries = await this.tree(commit, paths);
    const env = cleanEnv({ GIT_DIR: this.store });
    for (const file of paths) {
      const full = path.join(this.project, file);
      const entry = entries.get(file);
      fs.rmSync(full, { force: true });
      if (!entry) continue;
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const bytes = await runBytes(['cat-file', 'blob', entry.oid], env);
      if (entry.mode === '120000') fs.symlinkSync(bytes.toString(), full);
      else fs.writeFileSync(full, bytes, { mode: entry.mode === '100755' ? 0o755 : 0o644 });
    }
  }

  /**
   * Reject: a snapshot of the whole tree first (so it can be undone), then each path the
   * session changed is put back as it was at the session's baseline, in the working tree
   * only. A path that changed after the session's last snapshot is skipped and listed.
   */
  async reject(input: { agent: string; session: string }): Promise<RejectResult> {
    const chain = await this.chain(input.agent, input.session);
    const before = chain[0];
    const after = chain.at(-1);
    if (!before || !after || before === after)
      return { restored: [], skipped: [], before: before?.commit ?? '', after: after?.commit ?? '', undo: '' };
    const changed = (await this.changes(before.commit, after.commit))
      .map((change) => change.file)
      .filter((file) => !after.skipped.includes(file));
    const undo = await this.snapshot({
      agent: 'yamori',
      session: `reject-${refPart(input.agent)}-${refPart(input.session)}`,
    });
    return this.locked(async () => {
      const [now, last] = await Promise.all([this.current(changed), this.tree(after.commit, changed)]);
      const skipped = changed.filter((file) => now.get(file) !== last.get(file)?.oid);
      const restored = changed.filter((file) => !skipped.includes(file));
      await this.put(before.commit, restored);
      await this.shadowGit([
        'update-ref',
        `refs/yamori/rejected/${refPart(input.agent)}-${refPart(input.session)}`,
        undo.commit,
      ]);
      await this.pin(undo.commit);
      return { restored, skipped, before: before.commit, after: after.commit, undo: undo.commit };
    });
  }

  /** Undoes a reject: the paths it put back return to how the pre-reject snapshot had them. */
  async undoReject(
    result: Pick<RejectResult, 'restored' | 'before' | 'undo'>,
  ): Promise<{ restored: string[]; skipped: string[] }> {
    await this.open();
    return this.locked(async () => {
      const [now, wrote] = await Promise.all([
        this.current(result.restored),
        this.tree(result.before, result.restored),
      ]);
      // Changed again since the reject: left as it is.
      const skipped = result.restored.filter((file) => now.get(file) !== wrote.get(file)?.oid);
      const restored = result.restored.filter((file) => !skipped.includes(file));
      await this.put(result.undo, restored);
      return { restored, skipped };
    });
  }

  /**
   * Redo from here: a separate copy of the project at a snapshot, detached, in
   * <home>/worktrees/<repo-id>/<slug>, with the files .worktreeinclude names copied in. In
   * a git project the snapshot is fetched into refs/yamori/tmp/<slug> and added as one of
   * its worktrees (user hooks off); elsewhere the shadow repo holds the worktree. The
   * project's own folder, HEAD, index and branch are untouched.
   */
  async redo(input: { commit: string; slug: string }): Promise<{ path: string; copied: string[] }> {
    await this.open();
    const slug = refPart(input.slug);
    const target = path.join(path.dirname(this.dir), 'worktrees', this.id, slug);
    if (fs.existsSync(target)) throw new Error(`A copy is already at ${target}.`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const ref = this.entries.find((entry) => entry.commit === input.commit)?.ref;
    if (!ref) throw new Error('Yamori history has no such snapshot.');
    const git = await this.userGit(['rev-parse', '--is-inside-work-tree']);
    const safe = ['-c', `core.hooksPath=${this.hooks}`, '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false'];
    if (this.mode === 'fast') {
      // The snapshot is already in the project's own repo.
      await run([...safe, 'worktree', 'add', '--quiet', '--detach', target, input.commit], { cwd: this.project });
    } else if (git === 'true') {
      const tmp = `refs/yamori/tmp/${slug}`;
      await run([...safe, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', this.shadow, `+${ref}:${tmp}`], {
        cwd: this.project,
      });
      await run([...safe, 'worktree', 'add', '--quiet', '--detach', target, tmp], { cwd: this.project });
    } else {
      await run([...safe, 'worktree', 'add', '--quiet', '--detach', target, input.commit], {
        env: cleanEnv({ GIT_DIR: this.shadow }),
      });
    }
    await this.pin(input.commit);
    // .worktreeinclude: untracked files to bring along (an .env, say), as Codex and Conductor do.
    const include = path.join(this.project, '.worktreeinclude');
    const copied: string[] = [];
    if (fs.existsSync(include)) {
      const listed = await run(['ls-files', '-z', '--others', '--ignored', `--exclude-from=${include}`], {
        cwd: this.project,
        env: cleanEnv({
          GIT_DIR: this.store,
          GIT_WORK_TREE: this.project,
          GIT_INDEX_FILE: path.join(this.indexes, `index-include-${process.pid}.tmp`),
        }),
      }).catch(() => '');
      for (const file of listed.split('\0').filter(Boolean)) {
        const from = path.join(this.project, file);
        const to = path.join(target, file);
        if (!fs.lstatSync(from).isFile() || fs.existsSync(to)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        copied.push(file);
      }
    }
    return { path: target, copied: copied.sort() };
  }

  /** A file's text in a snapshot; undefined when the snapshot does not have it. */
  read(commit: string, file: string): Promise<string | undefined> {
    return this.shadowGit(['show', `${commit}:${file}`]).catch(() => undefined);
  }

  /** What changed between two snapshots, file by file, with each hunk's line ranges. */
  async changes(a: string, b: string): Promise<FileChange[]> {
    return parseDiff(await this.diff(a, b, ['--no-ext-diff', '--no-renames', '-U0']));
  }
}

export interface RejectResult {
  // Put back as they were at the session's baseline.
  restored: string[];
  // Changed after the session's last snapshot: left as they are.
  skipped: string[];
  before: string;
  after: string;
  // The snapshot taken first: undoReject puts it back.
  undo: string;
}

export interface Hunk {
  // 1-based starts; a count of 0 means an insertion (old side) or a deletion (new side).
  aStart: number;
  aLines: number;
  bStart: number;
  bLines: number;
  removed: string[];
  added: string[];
}
export interface FileChange {
  file: string;
  status: 'added' | 'deleted' | 'modified';
  binary: boolean;
  hunks: Hunk[];
}

const unquote = (name: string) =>
  name.startsWith('"')
    ? name
        .slice(1, -1)
        .replace(/\\(["\\])/g, '$1')
        .replace(/\\t/g, '\t')
        .replace(/\\n/g, '\n')
    : name;

/** `git diff -U0` output as files and hunks. */
export function parseDiff(text: string): FileChange[] {
  const out: FileChange[] = [];
  let current: FileChange | undefined;
  let hunk: Hunk | undefined;
  let from = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = undefined;
      hunk = undefined;
      from = '';
      continue;
    }
    if (line.startsWith('--- ')) {
      from = line === '--- /dev/null' ? '' : unquote(line.slice(4)).replace(/^a\//, '');
      continue;
    }
    if (line.startsWith('+++ ')) {
      const to = line === '+++ /dev/null' ? '' : unquote(line.slice(4)).replace(/^b\//, '');
      current = { file: to || from, status: !from ? 'added' : !to ? 'deleted' : 'modified', binary: false, hunks: [] };
      out.push(current);
      continue;
    }
    if (line.startsWith('Binary files ')) {
      const match = /^Binary files (?:a\/)?(.+?) and (?:b\/)?(.+?) differ$/.exec(line);
      const a = match?.[1] === '/dev/null' ? '' : (match?.[1] ?? '');
      const b = match?.[2] === '/dev/null' ? '' : (match?.[2] ?? '');
      out.push({ file: b || a, status: !a ? 'added' : !b ? 'deleted' : 'modified', binary: true, hunks: [] });
      continue;
    }
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (head && current) {
      hunk = {
        aStart: Number(head[1]),
        aLines: head[2] === undefined ? 1 : Number(head[2]),
        bStart: Number(head[3]),
        bLines: head[4] === undefined ? 1 : Number(head[4]),
        removed: [],
        added: [],
      };
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('-')) hunk.removed.push(line.slice(1));
    else if (line.startsWith('+')) hunk.added.push(line.slice(1));
  }
  return out;
}
