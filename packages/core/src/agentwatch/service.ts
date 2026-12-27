// AgentWatch: one per repo. Finds this repo's Claude Code, Codex, Grok and Antigravity session logs, reads
// the recent ones in the background (backfill), then follows them live: folder watches
// for quick news, a 2 s poll for platforms that miss events. Every event is redacted
// before it is stored. Reads logs, and the repo through git (read-only, detect/results.ts);
// writes only .yamori/yamori.db.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WatcherFactory } from '../host/types.ts';
import { fsWatcher } from '../host/watcher.ts';
import { isTransportPrompt } from '../project/transport.ts';
import { gitFolders } from '../project/worktrees.ts';
import { worktreeRoots } from '../stages/branch.ts';
import type { Database } from '../stages/sqlite.ts';
import { type Git, resultsOf } from './detect/results.ts';
import { sentencesOf } from './detect/sentences.ts';
import { sessionView } from './detect/view.ts';
import { isPartial, Normalizer, PARSER_VERSIONS, PARSERS } from './normalize.ts';
import { BACKFILL, type LogDirs, type LogFile, LogLocator, WATCHED, type WatchedAgent } from './paths.ts';
import { type RedactOptions, redact, redactEvent } from './redact.ts';
import { AgentStore, type LogRow } from './store.ts';
import { readAppended, type TailState } from './tail.ts';
import { type SessionHit, searchSessions } from './text-index.ts';
import { type AgentEvent, type ParseContext, parseContext, type Sentence, type Session } from './types.ts';

// Session states (spec 4.3): live while the log changed in the last minute, done after
// half an hour without change (or a Codex turn that ended with nothing after it).
export const LIVE_MS = 60_000;
export const DONE_MS = 30 * 60_000;
export const POLL_MS = 2000;
// Sentences are worked out this long after a session's last new events.
export const DETECT_MS = 300;
// What the code shows about a session (detect/results.ts) waits for a quiet minute (a
// rename is often followed by the fixes it needs), and is worked out only for sessions
// from the last few days.
export const RESULTS_QUIET_MS = 60_000;
// Bumped when what the sentences say changes: stored ones are worked out again at start.
export const DETECTORS = '2';
const RESULTS_DAYS = 3;
// Lines parsed between yields to the event loop.
const SLICE = 200;
const TITLE_CHARS = 80;
// Folder watches report .jsonl files only.
const ONLY_LOGS = /^(?!.*\.jsonl$)/;

export interface SessionView extends Session {
  edits: number;
  eventCount: number;
}

export type AgentWatchEvent =
  // New or changed events of one session. `backfill`: read from a log's existing
  // lines when watching began, not seen happening (no notifications for these).
  | { type: 'events'; sessionId: string; added: AgentEvent[]; updated: AgentEvent[]; backfill: boolean }
  // The session list changed (a new session, a state, a count).
  | { type: 'sessions'; sessions: SessionView[] }
  // What Yamori says about a session changed: new sentences, and ids of ones the log no
  // longer shows (a later test run, a later change). `backfill`: from lines read when
  // watching began.
  | { type: 'sentences'; sessionId: string; added: Sentence[]; removed: string[]; backfill: boolean }
  // Past sessions read in the background so they can be searched (indexHistory): how many of
  // the logs left are read so far.
  | { type: 'index'; done: number; total: number; sessionId?: string };

export interface AgentWatchOptions {
  root: string;
  agents?: WatchedAgent[];
  backfillDays?: number;
  maxSessions?: number;
  maxBytes?: number;
  dirs?: LogDirs;
  store?: AgentStore;
  watcher?: WatcherFactory;
  pollMs?: number;
  now?: () => number;
  worktrees?: (root: string) => Promise<string[]>;
  home?: string;
  log?: (message: string) => void;
  // Runs git in the repo (tests pass their own).
  git?: Git;
  // After the live view's backfill, read every older log of this repo too (no window, no
  // caps), quietly and a slice at a time, so past sessions can be searched and found by place.
  indexHistory?: boolean;
  // Yamori history: told of each new batch of a session's events (history/observer.ts).
  history?: {
    observe(batch: {
      sessionId: string;
      agent: string;
      logPath: string;
      events: AgentEvent[];
      backfill: boolean;
    }): void;
    stop?(): void;
  };
}

const gitIn =
  (cwd: string): Git =>
  (args) =>
    new Promise((resolve, reject) =>
      execFile(
        'git',
        ['--no-pager', '-c', 'core.quotepath=off', ...args],
        {
          cwd,
          timeout: 15_000,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
        },
        (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
      ),
    );

interface Tracked {
  file: LogFile;
  row: LogRow;
  normalizer: Normalizer;
  ctx: ParseContext;
  mtimeMs: number;
  // Reads of one log run one after another.
  reading: Promise<void>;
  // The first read of a log that existed when watching began.
  backfill: boolean;
  // Read for the search index only (an old log): stored, never announced as new events.
  quiet?: boolean;
}

const homeless = (folder: string) => redact(folder, { paths: [[os.homedir(), '~']] }).text;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The id of the log's own session (Claude: the file name; Codex: the uuid ending it; Grok and
 * Antigravity: the session folder or conversation its place names). */
export function logId(file: LogFile): string {
  const stem = file.sessionId ?? path.basename(file.path, '.jsonl');
  if (file.parent) return `${file.parent}~${file.child ?? stem}`;
  if (file.agent === 'codex')
    return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(stem)?.[1] ?? stem;
  return stem;
}

export class AgentWatch {
  readonly root: string;
  store?: AgentStore;
  private readonly options: AgentWatchOptions;
  private locator?: LogLocator;
  private readonly tracked = new Map<string, Tracked>();
  private readonly listeners = new Set<(event: AgentWatchEvent) => void>();
  private readonly handles: { dispose(): void }[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private sessionsTimer?: ReturnType<typeof setTimeout>;
  private redaction: RedactOptions = {};
  private stopped = false;
  private started?: Promise<void>;
  private polling = false;
  // Until the backfill has been read, logs it may read are left to it: the poll and the
  // folder watches would otherwise claim them first, as live, and start() would resolve
  // before their lines were read.
  private backfilled = false;
  private endBackfill = () => {};
  private readonly backfillRead = new Promise<void>((resolve) => {
    this.endBackfill = resolve;
  });
  private readonly detecting = new Map<string, { timer: ReturnType<typeof setTimeout>; live: boolean }>();
  // The latest code results per session, kept while a session is still busy.
  private readonly results = new Map<string, Sentence[]>();
  private readonly quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly git: Git;

  constructor(options: AgentWatchOptions) {
    this.options = options;
    this.root = path.resolve(options.root);
    this.git = options.git ?? gitIn(this.root);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private log(message: string): void {
    this.options.log?.(`agent watch: ${message}`);
  }

  onEvent(listener: (event: AgentWatchEvent) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private emit(event: AgentWatchEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log((error as Error).message);
      }
    }
  }

  /** Starts watching; resolves once the backfill has been read. */
  start(): Promise<void> {
    this.started ??= this.run();
    return this.started;
  }

  private async run(): Promise<void> {
    try {
      await this.backfill();
    } finally {
      this.backfilled = true;
      this.endBackfill();
    }
    if (!this.stopped) this.announce(true);
    if (!this.stopped) await this.placeLogs().catch((error) => this.log(error.message));
    if (this.options.indexHistory && !this.stopped) await this.indexHistory().catch((error) => this.log(error.message));
  }

  // Past sessions: every older log of this repo, read quietly after the live view's backfill.
  // Logs read before and not grown since are skipped; one log at a time, a slice at a time
  // (SLICE lines, then a yield), so a live session still shows within a moment. An old log is
  // not followed afterwards (a later change to it is picked up like any log's).
  private async indexHistory(): Promise<void> {
    const store = this.store;
    if (!store || !this.locator) return;
    const all = await this.locator.discoverAll();
    const left = all.filter((file) => {
      if (this.tracked.has(file.path)) return false;
      const row = store.logByPath(file.path);
      return !row || row.size !== file.size || row.parserVersion !== PARSER_VERSIONS[file.agent];
    });
    const total = left.length;
    let done = 0;
    const progress = (sessionId?: string) => {
      store.setMeta('index_done', String(done));
      store.setMeta('index_total', String(total));
      this.emit({ type: 'index', done, total, ...(sessionId ? { sessionId } : {}) });
    };
    progress();
    for (const file of left) {
      if (this.stopped) return;
      await this.track(file, true, true);
      // Finished long ago: not followed (the poll would stat it for nothing).
      if (this.now() - file.mtimeMs >= DONE_MS) this.tracked.delete(file.path);
      done++;
      progress(file.parent ?? logId(file));
      await tick();
    }
    if (total) this.announce();
  }

  // Logs an older Yamori read: which checkout each edit was in, from the log again, once. Nothing
  // else of what is on record is touched.
  private async placeLogs(): Promise<void> {
    const store = this.store;
    let placed = false;
    for (const log of store?.unplacedLogs() ?? []) {
      if (!store || this.stopped) return;
      const agent = log.agent as WatchedAgent;
      if (log.parserVersion !== PARSER_VERSIONS[agent] || !fs.existsSync(log.logPath)) continue;
      const normalizer = new Normalizer({
        agent,
        logFile: log.logPath,
        roots: this.rootsOf(),
        sessionId: log.parentId ?? log.id,
        ...(log.cwd ? { cwd: log.cwd.replace(/^~(?=[\\/]|$)/, os.homedir()) } : {}),
        ...(log.parentId ? { idPrefix: log.id } : {}),
        keep: false,
      });
      const ctx = parseContext();
      const edits: AgentEvent[] = [];
      let at: TailState | undefined;
      for (let more = true; more; ) {
        const got = await readAppended(log.logPath, at);
        if (!got || this.stopped) break;
        for (const line of got.lines)
          for (const event of normalizer.push(PARSERS[agent].parseLine(line, ctx)).added)
            if (event.checkout) edits.push(this.kept(event));
        at = got.state;
        more = got.more && at.offset < log.offset;
        await tick();
      }
      if (!at || at.offset < log.offset) continue;
      const end = at.offset;
      store.transaction(() => {
        store.putPlaces(edits);
        store.setPlaced(log.id, 0, end);
      });
      placed ||= edits.length > 0;
    }
    if (placed) this.announce();
  }

  // An event as it is stored: redacted, and its checkout without this computer's home folder.
  private kept(event: AgentEvent): AgentEvent {
    const clean = redactEvent(event, this.redaction).event;
    return clean.checkout ? { ...clean, checkout: homeless(clean.checkout) } : clean;
  }

  private async backfill(): Promise<void> {
    this.store = this.options.store ?? new AgentStore(this.root);
    const roots = await (this.options.worktrees ?? worktreeRoots)(this.root);
    if (this.stopped) return;
    this.worktreesAt = this.worktreeStamp();
    this.useRoots(roots);
    this.locator = new LogLocator({
      roots,
      ...(this.options.agents ? { agents: this.options.agents } : {}),
      ...(this.options.dirs ? { dirs: this.options.dirs } : {}),
      backfillDays: this.options.backfillDays ?? BACKFILL.days,
      ...(this.options.maxSessions ? { maxSessions: this.options.maxSessions } : {}),
      ...(this.options.maxBytes ? { maxBytes: this.options.maxBytes } : {}),
      ...(this.options.now ? { now: this.options.now } : {}),
    });
    await this.ensureWatches();
    this.timer = setInterval(() => void this.poll(), this.options.pollMs ?? POLL_MS);
    this.timer.unref?.();
    // Backfill: newest first, one log at a time, yielding as it goes.
    for (const file of await this.locator.discover()) {
      if (this.stopped) return;
      await this.track(file, true);
    }
    // Sentences stored by older detectors are worked out again.
    if (this.store.meta('detectors') !== DETECTORS) {
      for (const session of this.store.sessions()) this.scheduleDetect(session.id, true);
      this.store.setMeta('detectors', DETECTORS);
    }
  }

  private useRoots(roots: string[]): void {
    const home = this.options.home ?? os.homedir();
    this.redaction = { paths: [...roots.map((root): [string, string] => [root, '.']), [home, '~']] };
    delete this.rootsCache;
  }

  // git keeps one entry per linked worktree in this folder: its time moves when one is added
  // or removed, so git itself is asked only then.
  private worktreeStamp(): number {
    const common = gitFolders(this.root)?.common;
    return (common && fs.statSync(path.join(common, 'worktrees'), { throwIfNoEntry: false })?.mtimeMs) || 0;
  }

  // A worktree made while watching (an agent given its own): its sessions count from now
  // on. A removed one stays known, so its sessions' files still read as this repo's.
  private async followWorktrees(): Promise<void> {
    const stamp = this.worktreeStamp();
    if (stamp === this.worktreesAt) return;
    this.worktreesAt = stamp;
    const known = this.rootsOf();
    const roots = [...new Set([...known, ...(await (this.options.worktrees ?? worktreeRoots)(this.root))])];
    if (roots.length === known.length) return;
    this.useRoots(roots);
    this.locator?.setRoots(roots);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.sessionsTimer);
    for (const item of this.detecting.values()) clearTimeout(item.timer);
    this.detecting.clear();
    for (const timer of this.quietTimers.values()) clearTimeout(timer);
    this.options.history?.stop?.();
    for (const handle of this.handles.splice(0)) handle.dispose();
    this.listeners.clear();
    if (!this.options.store) this.store?.close();
  }

  /** The repo's sessions, newest activity first, with their edit counts. */
  sessions(): SessionView[] {
    if (!this.store) return [];
    return this.store.sessions().map((session) => ({
      ...session,
      edits: this.store?.editCount(session.id) ?? 0,
      eventCount: this.store?.eventCount(session.id) ?? 0,
    }));
  }

  /** What Yamori says, in time order. Nothing can hide a sentence: only the log changes it. */
  sentences({ sessionId }: { sessionId?: string } = {}): Sentence[] {
    return this.store?.sentences(sessionId) ?? [];
  }

  eventsByIds(ids: string[]): AgentEvent[] {
    return this.store?.eventsByIds(ids) ?? [];
  }

  // Sentences are worked out DETECT_MS after a session's last new events; live wins over backfill.
  private scheduleDetect(sessionId: string, backfill: boolean): void {
    const pending = this.detecting.get(sessionId);
    if (pending) clearTimeout(pending.timer);
    const live = !backfill || !!pending?.live;
    const timer = setTimeout(() => {
      this.detecting.delete(sessionId);
      void this.detectNow(sessionId, live);
    }, DETECT_MS);
    timer.unref?.();
    this.detecting.set(sessionId, { timer, live });
  }

  private async detectNow(sessionId: string, live: boolean): Promise<void> {
    const store = this.store;
    if (!store || this.stopped) return;
    try {
      const logs = store.logs().filter((log) => log.id === sessionId || log.parentId === sessionId);
      const events = store.events(sessionId, { limit: 1_000_000 });
      const view = sessionView(sessionId, events, { partial: logs.some((log) => log.partial) });
      const fromLog = sentencesOf(view);
      const last = Math.max(0, ...events.map((event) => event.ts));
      const quiet = this.now() - last >= RESULTS_QUIET_MS;
      let fromCode =
        this.results.get(sessionId) ??
        store.sentences(sessionId).filter((item) => item.kind === 'leftover' || item.kind === 'dropped');
      if (quiet && last >= this.now() - RESULTS_DAYS * 86_400_000) {
        fromCode = await resultsOf(view, this.git);
        this.results.set(sessionId, fromCode);
      } else if (!quiet) {
        // Look again once the session has been quiet for a minute.
        clearTimeout(this.quietTimers.get(sessionId));
        const timer = setTimeout(
          () => {
            this.quietTimers.delete(sessionId);
            this.scheduleDetect(sessionId, !live);
          },
          last + RESULTS_QUIET_MS - this.now(),
        );
        timer.unref?.();
        this.quietTimers.set(sessionId, timer);
      }
      if (this.stopped || !this.store) return;
      const { added, removed, updated } = store.transaction(() =>
        store.putSentences(sessionId, [...fromLog, ...fromCode]),
      );
      if (added.length || removed.length || updated.length) {
        this.emit({ type: 'sentences', sessionId, added, removed, backfill: !live });
        this.announce();
      }
    } catch (error) {
      this.log(`sentences: ${(error as Error).message}`);
    }
  }

  /** Reads the code again for these sessions (the code may have changed since). */
  recheck(sessionIds: string[]): void {
    for (const id of sessionIds) {
      this.results.delete(id);
      this.scheduleDetect(id, true);
    }
  }

  events(sessionId: string, page: { from?: number; limit?: number } = {}): AgentEvent[] {
    return this.store?.events(sessionId, page) ?? [];
  }

  /** Past sessions whose words match a search (text-index.ts), newest match first. */
  searchSessions(q: string, options: { limit?: number } = {}): SessionHit[] {
    return this.store ? searchSessions(this.store, q, options) : [];
  }

  /** How far reading past sessions has got (indexHistory); total 0 until it starts. */
  indexProgress(): { done: number; total: number } {
    return {
      done: Number(this.store?.meta('index_done')) || 0,
      total: Number(this.store?.meta('index_total')) || 0,
    };
  }

  /** The agent tables' database, for reading past sessions by place; undefined before start. */
  database(): Database | undefined {
    return this.store?.db;
  }

  // Watches each log folder once; a folder that appears later (a repo's first Claude
  // session, a new day's Codex folder) is picked up by the next poll.
  private readonly watched = new Set<string>();
  private async ensureWatches(): Promise<void> {
    if (!this.locator || this.stopped) return;
    const watcher = this.options.watcher ?? fsWatcher;
    for (const { agent, dir, recursive } of await this.locator.watchDirs()) {
      if (this.watched.has(dir)) continue;
      this.watched.add(dir);
      try {
        this.handles.push(
          watcher.watch(dir, { ignore: ONLY_LOGS, debounceMs: 50, recursive }, (paths) => {
            for (const file of paths) void this.changed(agent, file);
          }),
        );
      } catch (error) {
        this.log(`cannot watch a log folder (${(error as Error).message})`);
      }
    }
  }

  // A watched folder saw a change.
  private async changed(agent: WatchedAgent, file: string): Promise<void> {
    if (this.stopped || !file.endsWith('.jsonl')) return;
    if (!this.backfilled && !this.tracked.has(file)) await this.backfillRead;
    if (this.stopped) return;
    const known = this.tracked.get(file);
    if (known) return this.read(known);
    // Grok and Antigravity: the log's place says its session and folder.
    if (agent === 'grok' || agent === 'antigravity') {
      const log = await this.locator?.logFor(agent, file);
      if (log) await this.track(log, false);
      return;
    }
    if (!(await this.locator?.matches(agent, file))) return;
    const stat = await fsp.stat(file).catch(() => undefined);
    if (!stat?.isFile()) return;
    const sub = /[\\/]([^\\/]+)[\\/]subagents[\\/]([^\\/]+)\.jsonl$/.exec(file);
    await this.track(
      {
        agent,
        path: file,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        ...(sub ? { parent: sub[1] as string, child: sub[2] as string } : {}),
      },
      false,
    );
  }

  /**
   * The fallback, run every pollMs: stat every followed log, and look for logs that
   * appeared. Resolves once what it found has been read (tests call it directly).
   */
  async poll(): Promise<void> {
    if (this.stopped || this.polling || !this.locator) return;
    this.polling = true;
    try {
      const reads: Promise<void>[] = [];
      for (const entry of this.tracked.values()) {
        const stat = await fsp.stat(entry.file.path).catch(() => undefined);
        if (stat && (stat.size !== entry.row.size || stat.mtimeMs !== entry.mtimeMs)) {
          entry.mtimeMs = stat.mtimeMs;
          reads.push(this.read(entry));
        }
      }
      if (this.backfilled) {
        await this.followWorktrees();
        const since = this.now() - DONE_MS;
        const fresh = [
          ...(this.wants('claude') ? await this.locator.claudeLogs() : []),
          ...(this.wants('codex') ? await this.locator.codexLogs(1) : []),
          ...(this.wants('grok') ? await this.locator.grokLogs() : []),
          ...(this.wants('antigravity') ? await this.locator.antigravityLogs() : []),
        ];
        for (const file of fresh)
          if (!this.tracked.has(file.path) && file.mtimeMs >= since && !this.stopped) await this.track(file, false);
      }
      await this.ensureWatches();
      await Promise.all(reads);
      this.refreshStates();
    } catch (error) {
      this.log((error as Error).message);
    } finally {
      this.polling = false;
    }
  }

  private wants(agent: WatchedAgent): boolean {
    return (this.options.agents ?? WATCHED).includes(agent);
  }

  private async track(file: LogFile, backfill: boolean, quiet = false): Promise<void> {
    if (!this.store || this.tracked.has(file.path)) return;
    const id = logId(file);
    const store = this.store;
    const version = PARSER_VERSIONS[file.agent];
    let row = store.logByPath(file.path);
    const sessionId = file.parent ?? id;
    const fresh = (): LogRow => ({
      id,
      agent: file.agent,
      logPath: file.path,
      cwd: '',
      title: '',
      startedAt: 0,
      lastEventAt: 0,
      state: 'idle',
      partial: false,
      unreadLines: 0,
      parserVersion: version,
      offset: 0,
      size: 0,
      inode: 0,
      ...(file.parent ? { parentId: file.parent } : {}),
    });
    // A newer parser reads the log again from the start.
    if (row && row.parserVersion !== version) {
      store.transaction(() => store.clearLog(row?.id as string, sessionId));
      // Its title too when it was Yamori's chat-panel instructions (transport.ts).
      row = { ...row, ...fresh(), title: isTransportPrompt(row.title) ? '' : row.title };
    }
    row ??= fresh();
    const normalizer = new Normalizer({
      agent: file.agent,
      logFile: file.path,
      roots: this.locator ? this.rootsOf() : [this.root],
      sessionId,
      ...(file.cwd ? { cwd: file.cwd } : {}),
      ...(file.parent ? { idPrefix: id } : {}),
      keep: false,
    });
    let ctx = parseContext();
    if (row.cursor && row.offset > 0) {
      normalizer.restore(row.cursor.normalizer, (ids) => store.eventsByIds(ids));
      ctx = { ...row.cursor.ctx };
    }
    const entry: Tracked = {
      file,
      row,
      normalizer,
      ctx,
      mtimeMs: file.mtimeMs,
      reading: Promise.resolve(),
      backfill,
      ...(quiet ? { quiet } : {}),
    };
    // Claimed with no await since the check above, so a log is never tracked twice.
    this.tracked.set(file.path, entry);
    // The session is saved by its first read, with its title: never listed empty.
    await this.read(entry);
    entry.backfill = false;
    delete entry.quiet;
  }

  private rootsCache?: string[];
  private worktreesAt = 0;
  private rootsOf(): string[] {
    this.rootsCache ??= (this.redaction.paths ?? []).filter(([, to]) => to === '.').map(([from]) => from);
    return this.rootsCache;
  }

  private read(entry: Tracked): Promise<void> {
    entry.reading = entry.reading.then(() => this.readNow(entry)).catch((error) => this.log((error as Error).message));
    return entry.reading;
  }

  private async readNow(entry: Tracked): Promise<void> {
    const store = this.store;
    if (!store || this.stopped) return;
    const sessionId = entry.file.parent ?? entry.row.id;
    for (;;) {
      const got = await readAppended(entry.file.path, {
        offset: entry.row.offset,
        size: entry.row.size,
        inode: entry.row.inode,
      });
      if (!got || this.stopped) return;
      if (got.reset) {
        // Truncated or replaced: forget this log's events and read it from the start.
        store.transaction(() => store.clearLog(entry.row.id, sessionId));
        entry.normalizer = new Normalizer({
          agent: entry.file.agent,
          logFile: entry.file.path,
          roots: this.rootsOf(),
          sessionId,
          ...(entry.file.cwd ? { cwd: entry.file.cwd } : {}),
          ...(entry.file.parent ? { idPrefix: entry.row.id } : {}),
          keep: false,
        });
        entry.ctx = parseContext();
        entry.row = { ...entry.row, offset: 0, partial: false, unreadLines: 0, startedAt: 0, lastEventAt: 0 };
      }
      const parser = PARSERS[entry.file.agent];
      for (let start = 0; start < got.lines.length; start += SLICE) {
        const added: AgentEvent[] = [];
        const updated: AgentEvent[] = [];
        for (const line of got.lines.slice(start, start + SLICE)) {
          const result = entry.normalizer.push(parser.parseLine(line, entry.ctx));
          added.push(...result.added);
          updated.push(...result.updated);
        }
        const last = start + SLICE >= got.lines.length;
        this.save(entry, added, updated, last ? got.state : undefined);
        if ((added.length || updated.length) && !entry.quiet) {
          this.emit({ type: 'events', sessionId, added, updated, backfill: entry.backfill });
          try {
            this.options.history?.observe({
              sessionId,
              agent: entry.file.agent,
              logPath: entry.file.path,
              events: added,
              backfill: entry.backfill,
            });
          } catch (error) {
            this.log(`history: ${(error as Error).message}`);
          }
          this.scheduleDetect(sessionId, entry.backfill);
        }
        if (!last) await tick();
        if (this.stopped) return;
      }
      if (!got.lines.length) this.save(entry, [], [], got.state);
      if (!got.more) break;
      await tick();
    }
    this.refreshStates();
  }

  private save(
    entry: Tracked,
    added: AgentEvent[],
    updated: AgentEvent[],
    state?: { offset: number; size: number; inode: number },
  ): void {
    const store = this.store;
    if (!store) return;
    const events = [...updated, ...added].map((event) => this.kept(event));
    const info = entry.normalizer.session;
    const row = entry.row;
    const firstPrompt = added.find((event) => event.kind === 'prompt' && event.text);
    const title =
      (info.title && info.title !== row.title ? redact(info.title, this.redaction).text : undefined) ??
      (row.title ||
        (firstPrompt?.text
          ? redact(firstPrompt.text.split('\n')[0]?.slice(0, TITLE_CHARS) ?? '', this.redaction).text
          : ''));
    entry.row = {
      ...row,
      cwd: info.cwd ? homeless(info.cwd) : row.cwd,
      ...(info.branch ? { branch: info.branch } : {}),
      title,
      startedAt: info.startedAt ?? row.startedAt,
      lastEventAt: info.lastEventAt ?? row.lastEventAt,
      partial: isPartial(entry.ctx),
      unreadLines: entry.ctx.unknown + entry.ctx.invalid,
      ...(state ? { offset: state.offset, size: state.size, inode: state.inode } : {}),
      cursor: { normalizer: entry.normalizer.snapshot(), ctx: { ...entry.ctx } },
    };
    store.transaction(() => {
      if (events.length) store.putEvents(entry.row.id, events);
      store.saveLog(entry.row);
      if (state) store.setPlaced(entry.row.id, row.offset, state.offset);
      // A subagent's activity is its parent's activity.
      const parentId = entry.row.parentId;
      if (parentId && info.lastEventAt) {
        const parent = store.log(parentId);
        if (parent && info.lastEventAt > parent.lastEventAt)
          store.saveLog({ ...parent, lastEventAt: info.lastEventAt });
      }
    });
    if (!entry.quiet && added.some((event) => event.kind === 'edit' || event.kind === 'prompt')) this.announce();
  }

  /** Live, idle or done, from when each session's logs last changed. */
  private refreshStates(): void {
    const store = this.store;
    if (!store) return;
    const now = this.now();
    const changedAt = new Map<string, number>();
    const ended = new Map<string, boolean>();
    for (const entry of this.tracked.values()) {
      const id = entry.file.parent ?? entry.row.id;
      changedAt.set(id, Math.max(changedAt.get(id) ?? 0, entry.mtimeMs));
      const info = entry.normalizer.session;
      if (!entry.file.parent && info.lastEndAt !== undefined) ended.set(id, info.lastEndAt >= (info.lastEventAt ?? 0));
    }
    let changed = false;
    for (const [id, at] of changedAt) {
      const log = store.log(id);
      if (!log) continue;
      const quiet = now - at;
      const state: Session['state'] = quiet < LIVE_MS ? 'live' : quiet >= DONE_MS || ended.get(id) ? 'done' : 'idle';
      if (state !== log.state) {
        store.setState(id, state);
        changed = true;
      }
    }
    if (changed) this.announce();
  }

  // The list changed: tell listeners, at most every 250 ms.
  private announce(now = false): void {
    if (this.stopped) return;
    clearTimeout(this.sessionsTimer);
    const send = () => this.emit({ type: 'sessions', sessions: this.sessions() });
    if (now) send();
    else this.sessionsTimer = setTimeout(send, 250);
  }
}
