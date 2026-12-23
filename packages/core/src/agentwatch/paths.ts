// Where this repo's agent session logs are. Read-only, and never reads another
// project's transcript beyond the first record that names its cwd (the rule of
// project/sessions.ts: same root, no cross-project reads).
//   Claude Code: $CLAUDE_CONFIG_DIR or ~/.claude, projects/<dir>/<session>.jsonl, where
//     <dir> is the folder path with every non-alphanumeric character as '-'. Subagent
//     logs (<dir>/<session>/subagents/*.jsonl) belong to their parent session.
//   Codex: $CODEX_HOME or ~/.codex, sessions/YYYY/MM/DD/rollout-*.jsonl, matched by the
//     session_meta record's cwd (the file's first line).
//   Grok: $GROK_HOME or ~/.grok, sessions/<folder, URL-encoded>/<session>/updates.jsonl: the folder
//     name is the session's cwd, so nothing is read to match.
//   Antigravity: ~/.gemini/antigravity (the editor) and ~/.gemini/antigravity-cli (its CLI),
//     brain/<conversation>/.system_generated/logs/transcript_full.jsonl; conversation_summaries.db
//     names each conversation's workspace folders (workspace_uris) and its parent conversation.
// YAMORI_AGENT_LOG_DIR points them at <dir>/claude, <dir>/codex, <dir>/grok and <dir>/antigravity
// (demos and tests).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteDriver } from '../stages/sqlite.ts';
import { parseLine as claudeLine } from './parsers/claude.ts';
import { parseLine as codexLine } from './parsers/codex.ts';
import { type Agent, type ParsedRecord, parseContext } from './types.ts';

export type WatchedAgent = Exclude<Agent, 'cursor'>;
/** Every agent whose logs are read. */
export const WATCHED: WatchedAgent[] = ['claude', 'codex', 'grok', 'antigravity'];

export interface LogDirs {
  claudeHome: string;
  codexHome: string;
  grokHome?: string;
  // The editor's folder and the CLI's: each holds brain/ and conversation_summaries.db.
  antigravityHomes?: string[];
}

export function logDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): LogDirs {
  const override = env.YAMORI_AGENT_LOG_DIR;
  if (override)
    return {
      claudeHome: path.join(override, 'claude'),
      codexHome: path.join(override, 'codex'),
      grokHome: path.join(override, 'grok'),
      antigravityHomes: [path.join(override, 'antigravity')],
    };
  return {
    claudeHome: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codexHome: env.CODEX_HOME || path.join(home, '.codex'),
    grokHome: env.GROK_HOME || path.join(home, '.grok'),
    antigravityHomes: [path.join(home, '.gemini', 'antigravity'), path.join(home, '.gemini', 'antigravity-cli')],
  };
}

/**
 * Whether Cursor keeps agent logs on this machine (its own folder of projects or chats). Its
 * sessions are not read yet: the map's settings say so when this is true.
 */
export function hasCursorLogs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): boolean {
  const base = env.YAMORI_AGENT_LOG_DIR ? path.join(env.YAMORI_AGENT_LOG_DIR, 'cursor') : path.join(home, '.cursor');
  return ['projects', 'chats'].some((dir) => fs.existsSync(path.join(base, dir)));
}

/** Claude Code's folder name for a working folder. */
export const claudeDirName = (folder: string): string => path.resolve(folder).replace(/[^A-Za-z0-9]/g, '-');

export interface LogFile {
  agent: WatchedAgent;
  path: string;
  mtimeMs: number;
  size: number;
  // A Claude Code subagent log: its parent session's id and the subagent's own name.
  parent?: string;
  child?: string;
  // The session's folder, when its place says it and the log does not (Grok, Antigravity).
  cwd?: string;
  // The session's id, when its place says it (Grok's session folder, Antigravity's conversation).
  sessionId?: string;
}

// Backfill limits (spec 4.3).
export const BACKFILL = { days: 7, sessions: 50, bytes: 200 * 1024 * 1024 } as const;
// The most a head read takes from one file to find its cwd.
const HEAD_LIMIT = 1024 * 1024;
const HEAD_CHUNK = 64 * 1024;

const fold = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
const posix = (value: string) => value.replace(/\\/g, '/');

async function real(value: string): Promise<string> {
  try {
    return await fsp.realpath(value);
  } catch {
    return path.resolve(value);
  }
}

/**
 * The cwd a log names in its first records: reads chunk by chunk and stops at the first
 * record with a cwd (a Codex log's first line; a Claude log's first user record).
 */
export async function headCwd(agent: WatchedAgent, file: string): Promise<string | undefined> {
  const parse = agent === 'claude' ? claudeLine : codexLine;
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(file, 'r');
    const ctx = parseContext();
    let pending = Buffer.alloc(0);
    for (let position = 0; position < HEAD_LIMIT; position += HEAD_CHUNK) {
      const chunk = Buffer.alloc(HEAD_CHUNK);
      const { bytesRead } = await handle.read(chunk, 0, HEAD_CHUNK, position);
      if (!bytesRead) return undefined;
      pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      let newline = pending.indexOf(10);
      while (newline >= 0) {
        const records: ParsedRecord[] = parse(pending.subarray(0, newline).toString('utf8'), ctx);
        const meta = records.find((record) => record.t === 'meta' && record.cwd);
        if (meta && meta.t === 'meta') return meta.cwd;
        // Codex: the first line is session_meta; nothing later is needed to match.
        if (agent === 'codex' && ctx.total >= 1) return undefined;
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(10);
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export interface AntigravityConversation {
  // The home it is in (the editor's or the CLI's), its first workspace folder, its parent conversation.
  home: string;
  cwd: string;
  parent?: string;
}
/**
 * Antigravity's conversations, by id, from each home's conversation_summaries.db (read-only): the
 * workspace folders it lists (workspace_uris) and its parent conversation. Empty without node:sqlite.
 */
export function antigravityConversations(homes: string[]): Map<string, AntigravityConversation> {
  const list = new Map<string, AntigravityConversation>();
  const sqlite = sqliteDriver();
  for (const home of homes) {
    const file = path.join(home, 'conversation_summaries.db');
    if (!sqlite || !fs.existsSync(file)) continue;
    let db: InstanceType<typeof sqlite.DatabaseSync> | undefined;
    try {
      db = new sqlite.DatabaseSync(file, { readOnly: true });
      const rows = db
        .prepare(
          'SELECT conversation_id AS id, workspace_uris AS uris, parent_conversation_id AS parent FROM conversation_summaries',
        )
        .all() as { id: string; uris: string; parent?: string }[];
      for (const row of rows) {
        let uris: unknown = [];
        try {
          uris = JSON.parse(row.uris || '[]');
        } catch {
          uris = [];
        }
        const folders = (Array.isArray(uris) ? uris : []).flatMap((uri) => {
          try {
            return typeof uri === 'string' && uri.startsWith('file:') ? [fileURLToPath(uri)] : [];
          } catch {
            return [];
          }
        });
        const cwd = folders[0];
        if (cwd && !list.has(row.id)) list.set(row.id, { home, cwd, ...(row.parent ? { parent: row.parent } : {}) });
      }
    } catch {
      /* A database being written, or another shape: its conversations wait for the next read. */
    } finally {
      try {
        db?.close();
      } catch {
        /* Closed. */
      }
    }
  }
  return list;
}

export interface LocatorOptions {
  // The repo's checkout and its worktrees.
  roots: string[];
  agents?: WatchedAgent[];
  dirs?: LogDirs;
  backfillDays?: number;
  maxSessions?: number;
  maxBytes?: number;
  now?: () => number;
}

/** Finds this repo's session logs. Keeps a (path, mtime) → cwd cache so each head is read once. */
export class LogLocator {
  readonly dirs: LogDirs;
  private options: LocatorOptions;
  private realRoots?: string[];
  private readonly heads = new Map<string, { mtimeMs: number; cwd?: string }>();
  private fallback?: { at: number; dirs: string[] };

  constructor(options: LocatorOptions) {
    this.options = options;
    this.dirs = options.dirs ?? logDirs();
  }

  /** A worktree was added or removed: logs are looked for in these folders from now on. */
  setRoots(roots: string[]): void {
    this.options = { ...this.options, roots };
    delete this.realRoots;
    delete this.fallback;
  }

  private agents(): WatchedAgent[] {
    return this.options.agents ?? WATCHED;
  }

  private async roots(): Promise<string[]> {
    this.realRoots ??= [
      ...new Set(
        (await Promise.all(this.options.roots.map(async (root) => [path.resolve(root), await real(root)]))).flat(),
      ),
    ].map((root) => fold(posix(root)));
    return this.realRoots;
  }

  /** Whether a session's cwd is the repo, one of its worktrees, or a folder inside them. */
  async belongs(cwd: string | undefined): Promise<boolean> {
    if (!cwd) return false;
    const candidates = [...new Set([path.resolve(cwd), await real(cwd)])].map((value) => fold(posix(value)));
    const roots = await this.roots();
    return candidates.some((value) => roots.some((root) => value === root || value.startsWith(`${root}/`)));
  }

  private async cwdOf(agent: WatchedAgent, file: string, mtimeMs: number): Promise<string | undefined> {
    const cached = this.heads.get(file);
    // A log's cwd is in its first records, which never change: a newer mtime does not
    // need a new read.
    if (cached) return cached.cwd;
    const cwd = await headCwd(agent, file);
    this.heads.set(file, { mtimeMs, cwd });
    return cwd;
  }

  /** Claude Code project folders for this repo: the exact names, else a head match. */
  async claudeDirs(): Promise<string[]> {
    const projects = path.join(this.dirs.claudeHome, 'projects');
    const exact = [...new Set(this.options.roots.map(claudeDirName))]
      .map((name) => path.join(projects, name))
      .filter((dir) => fs.existsSync(dir));
    if (exact.length) return exact;
    // No folder matches by name (a renamed or symlinked checkout): read the head of each
    // project's newest log until one names a cwd here. Checked at most once a minute.
    const now = this.options.now?.() ?? Date.now();
    if (this.fallback && now - this.fallback.at < 60_000) return this.fallback.dirs;
    const found: string[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = await fsp.readdir(projects, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(projects, entry.name);
      const logs = await this.listJsonl(dir);
      const newest = logs.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
      if (newest && (await this.belongs(await this.cwdOf('claude', newest.path, newest.mtimeMs)))) found.push(dir);
    }
    this.fallback = { at: now, dirs: found };
    return found;
  }

  private async listJsonl(dir: string): Promise<{ path: string; mtimeMs: number; size: number }[]> {
    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const out: { path: string; mtimeMs: number; size: number }[] = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      try {
        const stat = await fsp.stat(file);
        if (stat.isFile()) out.push({ path: file, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch {
        /* Gone. */
      }
    }
    return out;
  }

  /** Claude Code logs in this repo's project folders, subagent logs included. */
  async claudeLogs(): Promise<LogFile[]> {
    const out: LogFile[] = [];
    for (const dir of await this.claudeDirs()) {
      for (const log of await this.listJsonl(dir)) out.push({ agent: 'claude', ...log });
      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        for (const log of await this.listJsonl(path.join(dir, entry.name, 'subagents')))
          out.push({ agent: 'claude', ...log, parent: entry.name, child: path.basename(log.path, '.jsonl') });
      }
    }
    return out;
  }

  /** The Codex date folders inside the window, newest first. */
  codexDayDirs(days = this.options.backfillDays ?? BACKFILL.days): string[] {
    const now = this.options.now?.() ?? Date.now();
    const out: string[] = [];
    // One extra day: a session that began yesterday may still be written today.
    for (let back = 0; back <= days; back++) {
      const day = new Date(now - back * 24 * 3600_000);
      const pad = (value: number) => String(value).padStart(2, '0');
      out.push(
        path.join(
          this.dirs.codexHome,
          'sessions',
          String(day.getFullYear()),
          pad(day.getMonth() + 1),
          pad(day.getDate()),
        ),
      );
    }
    return [...new Set(out)];
  }

  /** Codex logs in the window whose session_meta cwd is this repo. */
  async codexLogs(days?: number): Promise<LogFile[]> {
    const out: LogFile[] = [];
    for (const dir of this.codexDayDirs(days)) {
      for (const log of await this.listJsonl(dir)) {
        if (!path.basename(log.path).startsWith('rollout-')) continue;
        if (await this.belongs(await this.cwdOf('codex', log.path, log.mtimeMs))) out.push({ agent: 'codex', ...log });
      }
    }
    return out;
  }

  /** Grok's session folders for this repo: sessions/<folder, URL-encoded>, decoded and matched. */
  async grokDirs(): Promise<{ dir: string; cwd: string }[]> {
    const base = this.dirs.grokHome && path.join(this.dirs.grokHome, 'sessions');
    if (!base) return [];
    let entries: fs.Dirent[] = [];
    try {
      entries = await fsp.readdir(base, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: { dir: string; cwd: string }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let cwd: string;
      try {
        cwd = decodeURIComponent(entry.name);
      } catch {
        continue;
      }
      if (await this.belongs(cwd)) out.push({ dir: path.join(base, entry.name), cwd });
    }
    return out;
  }

  /** Grok logs for this repo: each session's updates.jsonl. */
  async grokLogs(): Promise<LogFile[]> {
    const out: LogFile[] = [];
    for (const { dir, cwd } of await this.grokDirs()) {
      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const file = path.join(dir, entry.name, 'updates.jsonl');
        const stat = await fsp.stat(file).catch(() => undefined);
        if (stat?.isFile())
          out.push({ agent: 'grok', path: file, mtimeMs: stat.mtimeMs, size: stat.size, cwd, sessionId: entry.name });
      }
    }
    return out;
  }

  // Antigravity's conversations, by id, at most once a few seconds (antigravityConversations).
  private conversations?: { at: number; list: Map<string, AntigravityConversation> };
  private antigravityConversations(): Map<string, AntigravityConversation> {
    const now = this.options.now?.() ?? Date.now();
    if (this.conversations && now - this.conversations.at < 5000) return this.conversations.list;
    const list = antigravityConversations(this.dirs.antigravityHomes ?? []);
    this.conversations = { at: now, list };
    return list;
  }

  /** One Antigravity transcript as a log of this repo, or undefined (another project, another file). */
  async antigravityLog(file: string): Promise<LogFile | undefined> {
    const match = /[\\/]brain[\\/]([^\\/]+)[\\/]\.system_generated[\\/]logs[\\/]transcript_full\.jsonl$/.exec(file);
    const id = match?.[1];
    const conversation = id ? this.antigravityConversations().get(id) : undefined;
    if (!id || !conversation || !(await this.belongs(conversation.cwd))) return undefined;
    const stat = await fsp.stat(file).catch(() => undefined);
    if (!stat?.isFile()) return undefined;
    const parent =
      conversation.parent && this.antigravityConversations().has(conversation.parent) ? conversation.parent : undefined;
    return {
      agent: 'antigravity',
      path: file,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      cwd: conversation.cwd,
      sessionId: id,
      ...(parent ? { parent, child: id } : {}),
    };
  }

  /** Antigravity transcripts of this repo's conversations, from the editor and the CLI. */
  async antigravityLogs(): Promise<LogFile[]> {
    const out: LogFile[] = [];
    for (const [id, conversation] of this.antigravityConversations()) {
      const log = await this.antigravityLog(
        path.join(conversation.home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'),
      );
      if (log) out.push(log);
    }
    return out;
  }

  /** A log that appeared in a watched folder, as a log of this repo (Grok, Antigravity), or undefined. */
  async logFor(agent: WatchedAgent, file: string): Promise<LogFile | undefined> {
    if (agent === 'antigravity') return this.antigravityLog(file);
    if (agent !== 'grok' || path.basename(file) !== 'updates.jsonl') return undefined;
    const session = path.dirname(file);
    const found = (await this.grokDirs()).find((one) => path.dirname(session) === one.dir);
    const stat = found && (await fsp.stat(file).catch(() => undefined));
    return found && stat?.isFile()
      ? {
          agent: 'grok',
          path: file,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          cwd: found.cwd,
          sessionId: path.basename(session),
        }
      : undefined;
  }

  /** Whether one log (seen appearing in a watched folder) belongs to this repo. */
  async matches(agent: WatchedAgent, file: string): Promise<boolean> {
    if (agent === 'grok' || agent === 'antigravity') return !!(await this.logFor(agent, file));
    if (agent === 'claude') {
      const dirs = await this.claudeDirs();
      return dirs.some((dir) => file.startsWith(dir + path.sep));
    }
    let mtimeMs = 0;
    try {
      mtimeMs = (await fsp.stat(file)).mtimeMs;
    } catch {
      return false;
    }
    return this.belongs(await this.cwdOf('codex', file, mtimeMs));
  }

  /**
   * This repo's logs changed inside the backfill window, newest first, within the
   * session and byte caps (a subagent log rides with its parent and is not counted).
   */
  async discover(): Promise<LogFile[]> {
    const now = this.options.now?.() ?? Date.now();
    const since = now - (this.options.backfillDays ?? BACKFILL.days) * 24 * 3600_000;
    const all: LogFile[] = [];
    if (this.agents().includes('claude')) all.push(...(await this.claudeLogs()));
    if (this.agents().includes('codex')) all.push(...(await this.codexLogs()));
    if (this.agents().includes('grok')) all.push(...(await this.grokLogs()));
    if (this.agents().includes('antigravity')) all.push(...(await this.antigravityLogs()));
    const recent = all.filter((log) => log.mtimeMs >= since).sort((a, b) => b.mtimeMs - a.mtimeMs);
    const maxSessions = this.options.maxSessions ?? BACKFILL.sessions;
    const maxBytes = this.options.maxBytes ?? BACKFILL.bytes;
    const kept: LogFile[] = [];
    const parents = new Set<string>();
    let bytes = 0;
    for (const log of recent.filter((item) => !item.parent)) {
      if (kept.length >= maxSessions || bytes + log.size > maxBytes) continue;
      kept.push(log);
      bytes += log.size;
      parents.add(log.sessionId ?? path.basename(log.path, '.jsonl'));
    }
    for (const log of recent.filter((item) => item.parent))
      if (parents.has(log.parent as string) && bytes + log.size <= maxBytes) {
        kept.push(log);
        bytes += log.size;
      }
    return kept;
  }

  /**
   * Every log of this repo, with no window and no caps (discover() is the live view's):
   * sessions newest first, then subagent logs newest first. Read in the background to make
   * past sessions searchable (yamori.agentWatch.indexHistory).
   */
  async discoverAll(): Promise<LogFile[]> {
    const all: LogFile[] = [];
    if (this.agents().includes('claude')) all.push(...(await this.claudeLogs()));
    if (this.agents().includes('codex')) {
      for (const dir of this.codexAllDayDirs())
        for (const log of await this.listJsonl(dir)) {
          if (!path.basename(log.path).startsWith('rollout-')) continue;
          if (await this.belongs(await this.cwdOf('codex', log.path, log.mtimeMs)))
            all.push({ agent: 'codex', ...log });
        }
    }
    if (this.agents().includes('grok')) all.push(...(await this.grokLogs()));
    if (this.agents().includes('antigravity')) all.push(...(await this.antigravityLogs()));
    const newest = (a: LogFile, b: LogFile) => b.mtimeMs - a.mtimeMs;
    return [...all.filter((log) => !log.parent).sort(newest), ...all.filter((log) => log.parent).sort(newest)];
  }

  // Every day folder Codex wrote sessions into (sessions/YYYY/MM/DD).
  private codexAllDayDirs(): string[] {
    const base = path.join(this.dirs.codexHome, 'sessions');
    const list = (dir: string) => {
      try {
        return fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
          .map((entry) => path.join(dir, entry.name));
      } catch {
        return [];
      }
    };
    return list(base).flatMap(list).flatMap(list);
  }

  /** Folders to watch for new and growing logs. */
  async watchDirs(): Promise<{ agent: WatchedAgent; dir: string; recursive: boolean }[]> {
    const out: { agent: WatchedAgent; dir: string; recursive: boolean }[] = [];
    if (this.agents().includes('claude'))
      for (const dir of await this.claudeDirs()) out.push({ agent: 'claude', dir, recursive: true });
    if (this.agents().includes('codex'))
      for (const dir of this.codexDayDirs(1))
        if (fs.existsSync(dir)) out.push({ agent: 'codex', dir, recursive: false });
    if (this.agents().includes('grok'))
      for (const { dir } of await this.grokDirs()) out.push({ agent: 'grok', dir, recursive: true });
    // Antigravity's brain holds every project's conversations: a new file is matched by its id.
    if (this.agents().includes('antigravity'))
      for (const home of this.dirs.antigravityHomes ?? []) {
        const dir = path.join(home, 'brain');
        if (fs.existsSync(dir)) out.push({ agent: 'antigravity', dir, recursive: true });
      }
    return out;
  }
}

/**
 * Whether this repo has Claude Code logs, from folder names alone (no file is opened):
 * used before the user has agreed to anything. A Codex log names its repo only inside
 * the file, so Codex cannot be checked without reading: Codex users turn Agent Watch on
 * from the command ("Yamori: Show Agent Sessions").
 */
export function mayHaveLogs(roots: string[], dirs: LogDirs = logDirs()): boolean {
  const projects = path.join(dirs.claudeHome, 'projects');
  return roots.some((root) => fs.existsSync(path.join(projects, claudeDirName(root))));
}
