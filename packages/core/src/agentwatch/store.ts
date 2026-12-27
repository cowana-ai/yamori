// Agent Watch's records in .yamori/yamori.db, in agent_* tables of its own. Opened the way
// watch/store.ts opens it (same file, same pragmas, tables created when missing); the
// stage schema and the watch_* tables are never touched. agent_meta keeps a
// schema_version and the migrations below run in order, so a later change is a step,
// not a rewrite. Everything here can be rebuilt from the logs: deleting the file is safe.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR, PROJECT_FILES } from '../shared/constants.ts';
import { dbPath } from '../stages/db.ts';
import { configure, type Database, sqliteDriver, writeTransaction } from '../stages/sqlite.ts';
import type { NormalizerCursor } from './normalize.ts';
import { backfillText, ensureTextSearch, indexEvents, removeLog } from './text-index.ts';
import type { Agent, AgentEvent, ParseContext, Sentence, Session } from './types.ts';

// Each entry moves the schema one version up. Never edit a shipped entry: add one.
export const MIGRATIONS: string[] = [
  // 1: the tables of the spec (4.2).
  `
  CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    agent TEXT NOT NULL,
    log_path TEXT NOT NULL UNIQUE,
    cwd TEXT NOT NULL DEFAULT '',
    branch TEXT,
    title TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL DEFAULT 0,
    last_event_at INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'idle',
    partial INTEGER NOT NULL DEFAULT 0,
    unread_lines INTEGER NOT NULL DEFAULT 0,
    parser_version INTEGER NOT NULL DEFAULT 0,
    "offset" INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS agent_events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    file TEXT,
    op TEXT,
    cmd TEXT,
    is_test INTEGER,
    exit INTEGER,
    flags TEXT,
    payload TEXT NOT NULL,
    log_file TEXT NOT NULL,
    log_line INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_events_session ON agent_events (session_id, seq);
  CREATE INDEX IF NOT EXISTS agent_events_file ON agent_events (file);
  CREATE TABLE IF NOT EXISTS agent_touches (
    session_id TEXT NOT NULL,
    file TEXT NOT NULL,
    edits INTEGER NOT NULL,
    added INTEGER NOT NULL,
    removed INTEGER NOT NULL,
    first_ts INTEGER NOT NULL,
    last_ts INTEGER NOT NULL,
    PRIMARY KEY (session_id, file)
  );
  `,
  // 2: what tailing needs beyond the spec: the log's inode (a replaced log is read again),
  // the parent of a subagent log, the parser's saved cursor, and each event's log so one
  // log can be read again without touching the others of its session.
  `
  ALTER TABLE agent_sessions ADD COLUMN inode INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_sessions ADD COLUMN parent_id TEXT;
  ALTER TABLE agent_sessions ADD COLUMN cursor TEXT;
  ALTER TABLE agent_events ADD COLUMN log_id TEXT;
  CREATE INDEX IF NOT EXISTS agent_events_log ON agent_events (log_id);
  `,
  // 3: what Yamori says about a session (sentences) replaces the findings, dismissals,
  // suggestions and cards of earlier builds; all of them are rebuilt from the logs.
  `
  DROP TABLE IF EXISTS agent_findings;
  DROP TABLE IF EXISTS agent_dismissals;
  DROP TABLE IF EXISTS agent_suggestions;
  DROP TABLE IF EXISTS agent_explanations;
  CREATE TABLE IF NOT EXISTS agent_sentences (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ts INTEGER NOT NULL,
    file TEXT,
    body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_sentences_session ON agent_sentences (session_id);
  `,
  // 4: Windows file ids past 2^53 were stored whole and could not be read back; they take
  // the same remainder tail.ts fileId now keeps, so those logs are not read again.
  `
  UPDATE agent_sessions SET inode = inode % 9007199254740991
    WHERE inode > 9007199254740991 OR inode < -9007199254740991;
  `,
  // 5: past sessions to search and to find by place. agent_text: one event's words (its FTS
  // index is made beside it, text-index.ts ensureTextSearch, so a SQLite without FTS5 still
  // migrates). agent_step_touches: the map steps a session edited or read.
  `
  CREATE TABLE IF NOT EXISTS agent_text (
    id INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ts INTEGER NOT NULL,
    file TEXT,
    text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_text_session ON agent_text (session_id);
  CREATE TABLE IF NOT EXISTS agent_step_touches (
    session_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    part TEXT NOT NULL,
    stage TEXT NOT NULL,
    file TEXT NOT NULL,
    edits INTEGER NOT NULL DEFAULT 0,
    reads INTEGER NOT NULL DEFAULT 0,
    last_ts INTEGER NOT NULL,
    PRIMARY KEY (session_id, step_id)
  );
  CREATE INDEX IF NOT EXISTS agent_step_touches_step ON agent_step_touches (step_id);
  CREATE INDEX IF NOT EXISTS agent_step_touches_place ON agent_step_touches (part, stage);
  `,
  // 6: which checkout each edit was in (files are stored by their path in the repo, the same in every
  // checkout), so a session is found where it worked (session-work.ts). `placed`: how far a log was
  // read for them. Behind its offset, the log was read by a Yamori without this: service.ts placeLogs.
  `
  CREATE TABLE IF NOT EXISTS agent_places (
    event_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    checkout TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_places_session ON agent_places (session_id);
  ALTER TABLE agent_sessions ADD COLUMN placed INTEGER NOT NULL DEFAULT 0;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Brings the agent tables to `target` (default: the latest); returns the version now. */
export function migrate(db: Database, target = SCHEMA_VERSION): number {
  db.exec('CREATE TABLE IF NOT EXISTS agent_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const row = db.prepare("SELECT value FROM agent_meta WHERE key = 'schema_version'").get() as
    | { value: string }
    | undefined;
  let version = row ? Number(row.value) || 0 : 0;
  while (version < target) {
    const step = MIGRATIONS[version] as string;
    writeTransaction(db, () => {
      db.exec(step);
      db.prepare(
        "INSERT INTO agent_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(version + 1));
    });
    version++;
  }
  return version;
}

// A tailed log: a session of its own, or a subagent log riding on its parent's session.
export interface LogRow extends Session {
  // The log's size and inode at the last read (with `offset`, where reading resumes).
  size: number;
  inode: number;
  parentId?: string;
  cursor?: { normalizer: NormalizerCursor; ctx: ParseContext };
}

export interface Touch {
  sessionId: string;
  file: string;
  edits: number;
  added: number;
  removed: number;
  firstTs: number;
  lastTs: number;
}

// Lines an edit added and removed (what the event holds, within its caps).
function lineCounts(event: AgentEvent): { added: number; removed: number } {
  const hunks = event.hunks ?? [];
  return {
    added: hunks.reduce((sum, hunk) => sum + hunk.added.length, 0),
    removed: hunks.reduce((sum, hunk) => sum + hunk.removed.length, 0),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: rows from node:sqlite.
type Row = any;

function rowToLog(row: Row): LogRow {
  return {
    id: row.id,
    agent: row.agent as Agent,
    logPath: row.log_path,
    cwd: row.cwd,
    ...(row.branch ? { branch: row.branch } : {}),
    title: row.title,
    startedAt: row.started_at,
    lastEventAt: row.last_event_at,
    state: row.state,
    partial: !!row.partial,
    unreadLines: row.unread_lines,
    parserVersion: row.parser_version,
    offset: row.offset,
    size: row.size,
    inode: row.inode,
    ...(row.parent_id ? { parentId: row.parent_id } : {}),
    ...(row.cursor ? { cursor: JSON.parse(row.cursor) } : {}),
  };
}

export class AgentStore {
  readonly db: Database;
  readonly file: string;

  constructor(root: string, file = dbPath(root)) {
    const sqlite = sqliteDriver();
    if (!sqlite) throw new Error('node:sqlite is not available.');
    this.file = file;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // The database is local: keep it out of commits (as watch/store.ts does).
    const ignore = path.join(path.dirname(this.file), '.gitignore');
    try {
      if (path.basename(path.dirname(this.file)) === PROJECT_DIR && !fs.existsSync(ignore))
        fs.writeFileSync(ignore, [PROJECT_FILES.db, `${PROJECT_FILES.db}-*`, PROJECT_FILES.agentDone, ''].join('\n'));
    } catch {
      /* Best effort. */
    }
    this.db = new sqlite.DatabaseSync(this.file);
    configure(this.db, this.file);
    migrate(this.db);
    // Past sessions' words: the FTS index (or LIKE where FTS5 is missing), and events stored
    // before agent_text existed, once.
    ensureTextSearch(this.db);
    backfillText(this);
  }

  schemaVersion(): number {
    const row = this.db.prepare("SELECT value FROM agent_meta WHERE key = 'schema_version'").get() as Row;
    return Number(row?.value) || 0;
  }

  /** A value in agent_meta (the detectors' version, for one). */
  meta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as Row;
    return row?.value as string | undefined;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  transaction<T>(work: () => T): T {
    return writeTransaction(this.db, work);
  }

  /** Every tailed log (sessions and subagent logs). */
  logs(): LogRow[] {
    return (this.db.prepare('SELECT * FROM agent_sessions').all() as Row[]).map(rowToLog);
  }

  log(id: string): LogRow | undefined {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(id) as Row;
    return row ? rowToLog(row) : undefined;
  }

  logByPath(logPath: string): LogRow | undefined {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE log_path = ?').get(logPath) as Row;
    return row ? rowToLog(row) : undefined;
  }

  /** Sessions for the list: top-level logs, newest activity first. */
  sessions(): Session[] {
    return (
      this.db.prepare('SELECT * FROM agent_sessions WHERE parent_id IS NULL ORDER BY last_event_at DESC').all() as Row[]
    ).map((row) => {
      const { size: _size, inode: _inode, parentId: _parent, cursor: _cursor, ...session } = rowToLog(row);
      return session;
    });
  }

  saveLog(log: LogRow): void {
    this.db
      .prepare(
        `INSERT INTO agent_sessions (id, agent, log_path, cwd, branch, title, started_at, last_event_at, state, partial,
           unread_lines, parser_version, "offset", size, inode, parent_id, cursor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET agent = excluded.agent, log_path = excluded.log_path, cwd = excluded.cwd,
           branch = excluded.branch, title = excluded.title, started_at = excluded.started_at,
           last_event_at = excluded.last_event_at, state = excluded.state, partial = excluded.partial,
           unread_lines = excluded.unread_lines, parser_version = excluded.parser_version, "offset" = excluded."offset",
           size = excluded.size, inode = excluded.inode, parent_id = excluded.parent_id, cursor = excluded.cursor`,
      )
      .run(
        log.id,
        log.agent,
        log.logPath,
        log.cwd,
        log.branch ?? null,
        log.title,
        log.startedAt,
        log.lastEventAt,
        log.state,
        log.partial ? 1 : 0,
        log.unreadLines,
        log.parserVersion,
        log.offset,
        log.size,
        log.inode,
        log.parentId ?? null,
        log.cursor ? JSON.stringify(log.cursor) : null,
      );
  }

  setState(id: string, state: Session['state']): void {
    this.db.prepare('UPDATE agent_sessions SET state = ? WHERE id = ?').run(state, id);
  }

  /** Inserts new events and updates changed ones (a run whose result arrived). Edits count in agent_touches once. */
  putEvents(logId: string, events: AgentEvent[]): void {
    const exists = this.db.prepare('SELECT 1 FROM agent_events WHERE id = ?');
    const put = this.db.prepare(
      `INSERT INTO agent_events (id, session_id, seq, ts, kind, file, op, cmd, is_test, exit, flags, payload, log_file, log_line, log_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET exit = excluded.exit, payload = excluded.payload`,
    );
    const touch = this.db.prepare(
      `INSERT INTO agent_touches (session_id, file, edits, added, removed, first_ts, last_ts) VALUES (?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(session_id, file) DO UPDATE SET edits = edits + 1, added = added + excluded.added,
         removed = removed + excluded.removed, first_ts = MIN(first_ts, excluded.first_ts), last_ts = MAX(last_ts, excluded.last_ts)`,
    );
    this.putPlaces(events);
    for (const { checkout: _checkout, ...event } of events) {
      const isNew = !exists.get(event.id);
      put.run(
        event.id,
        event.sessionId,
        event.seq,
        event.ts,
        event.kind,
        event.file ?? null,
        event.op ?? null,
        event.cmd ?? null,
        event.isTest === undefined ? null : event.isTest ? 1 : 0,
        event.exit ?? null,
        event.flags ? JSON.stringify(event.flags) : null,
        JSON.stringify(event),
        event.logRef.file,
        event.logRef.line,
        logId,
      );
      if (isNew && event.kind === 'edit' && event.file !== undefined) {
        const { added, removed } = lineCounts(event);
        touch.run(event.sessionId, event.file, added, removed, event.ts, event.ts);
      }
    }
    indexEvents(this, events);
  }

  /** Which checkout each edit was in. */
  putPlaces(events: AgentEvent[]): void {
    const put = this.db.prepare(
      'INSERT OR REPLACE INTO agent_places (event_id, session_id, ts, checkout) VALUES (?, ?, ?, ?)',
    );
    for (const event of events) if (event.checkout) put.run(event.id, event.sessionId, event.ts, event.checkout);
  }

  /** The log's edits are placed as far as `to`, when they were as far as `from`. */
  setPlaced(logId: string, from: number, to: number): void {
    this.db.prepare('UPDATE agent_sessions SET placed = ? WHERE id = ? AND placed >= ?').run(to, logId, from);
  }

  /** Logs whose edits are not placed as far as they were read, the latest first. */
  unplacedLogs(): LogRow[] {
    return (
      this.db.prepare('SELECT * FROM agent_sessions WHERE placed < "offset" ORDER BY last_event_at DESC').all() as Row[]
    ).map(rowToLog);
  }

  /** Forgets one log's events (it is read again from the start) and recounts its session's touches. */
  clearLog(logId: string, sessionId: string): void {
    removeLog(this, logId);
    this.db
      .prepare('DELETE FROM agent_places WHERE event_id IN (SELECT id FROM agent_events WHERE log_id = ?)')
      .run(logId);
    this.db.prepare('UPDATE agent_sessions SET placed = 0 WHERE id = ?').run(logId);
    // The steps sessions touched are worked out again (step-touches.ts) on the next look.
    this.setMeta('step_touches_rev', '');
    this.db.prepare('DELETE FROM agent_events WHERE log_id = ?').run(logId);
    this.db.prepare('DELETE FROM agent_touches WHERE session_id = ?').run(sessionId);
    const edits = this.db
      .prepare("SELECT payload FROM agent_events WHERE session_id = ? AND kind = 'edit' ORDER BY ts")
      .all(sessionId) as Row[];
    const events = edits.map((row) => JSON.parse(row.payload) as AgentEvent);
    const touch = this.db.prepare(
      `INSERT INTO agent_touches (session_id, file, edits, added, removed, first_ts, last_ts) VALUES (?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(session_id, file) DO UPDATE SET edits = edits + 1, added = added + excluded.added,
         removed = removed + excluded.removed, first_ts = MIN(first_ts, excluded.first_ts), last_ts = MAX(last_ts, excluded.last_ts)`,
    );
    for (const event of events) {
      if (event.file === undefined) continue;
      const { added, removed } = lineCounts(event);
      touch.run(sessionId, event.file, added, removed, event.ts, event.ts);
    }
  }

  /** A session's events in time order (its subagents' included), paged. */
  events(sessionId: string, { from = 0, limit = 200 }: { from?: number; limit?: number } = {}): AgentEvent[] {
    return (
      this.db
        .prepare('SELECT payload FROM agent_events WHERE session_id = ? ORDER BY ts, id LIMIT ? OFFSET ?')
        .all(sessionId, limit, from) as Row[]
    ).map((row) => JSON.parse(row.payload));
  }

  eventsByIds(ids: string[]): AgentEvent[] {
    if (!ids.length) return [];
    const get = this.db.prepare('SELECT payload FROM agent_events WHERE id = ?');
    return ids.flatMap((id) => {
      const row = get.get(id) as Row;
      return row ? [JSON.parse(row.payload) as AgentEvent] : [];
    });
  }

  eventCount(sessionId: string): number {
    return Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM agent_events WHERE session_id = ?').get(sessionId) as Row)?.n ?? 0,
    );
  }

  touches(sessionId?: string): Touch[] {
    const rows = (
      sessionId
        ? this.db.prepare('SELECT * FROM agent_touches WHERE session_id = ? ORDER BY last_ts DESC').all(sessionId)
        : this.db.prepare('SELECT * FROM agent_touches ORDER BY last_ts DESC').all()
    ) as Row[];
    return rows.map((row) => ({
      sessionId: row.session_id,
      file: row.file,
      edits: row.edits,
      added: row.added,
      removed: row.removed,
      firstTs: row.first_ts,
      lastTs: row.last_ts,
    }));
  }

  editCount(sessionId: string): number {
    return Number(
      (
        this.db
          .prepare('SELECT COALESCE(SUM(edits), 0) AS n FROM agent_touches WHERE session_id = ?')
          .get(sessionId) as Row
      )?.n ?? 0,
    );
  }

  /** Replaces a session's sentences with what the log shows now; returns the new ones and the ids gone. */
  putSentences(
    sessionId: string,
    sentences: Sentence[],
  ): { added: Sentence[]; removed: string[]; updated: Sentence[] } {
    const was = new Map(this.sentences(sessionId).map((item) => [item.id, JSON.stringify(item)]));
    const before = new Set(was.keys());
    const now = new Set(sentences.map((item) => item.id));
    this.db.prepare('DELETE FROM agent_sentences WHERE session_id = ?').run(sessionId);
    const put = this.db.prepare(
      'INSERT INTO agent_sentences (id, session_id, kind, ts, file, body) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const item of sentences)
      put.run(item.id, sessionId, item.kind, item.ts, item.file ?? null, JSON.stringify(item));
    return {
      added: sentences.filter((item) => !before.has(item.id)),
      removed: [...before].filter((id) => !now.has(id)),
      // The same sentence with new words (the code was read again).
      updated: sentences.filter((item) => before.has(item.id) && was.get(item.id) !== JSON.stringify(item)),
    };
  }

  /** Sentences in time order (one session's, or every session's). */
  sentences(sessionId?: string): Sentence[] {
    const rows = (
      sessionId
        ? this.db.prepare('SELECT body FROM agent_sentences WHERE session_id = ? ORDER BY ts, id').all(sessionId)
        : this.db.prepare('SELECT body FROM agent_sentences ORDER BY ts, id').all()
    ) as Row[];
    return rows.map((row) => JSON.parse(row.body));
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* Closed already. */
    }
  }
}
