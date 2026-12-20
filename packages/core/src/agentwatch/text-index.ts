// Past agent sessions, searchable by their words: what was asked (prompts), what the agent said
// (claims), the commands it ran with the end of their output, and the files it edited with the
// lines it added or removed. Only what agent_events already holds, redacted and capped by
// normalize.ts (CAPS) and redact.ts; no AI, nothing sent anywhere.
//
// agent_text holds one row per event with words; agent_text_fts (SQLite FTS5, external content)
// indexes it. Where FTS5 is missing, agent_meta text_fts is '0' and a search reads agent_text
// with LIKE instead: slower, the same sessions.
import type { Database } from '../stages/sqlite.ts';
import type { AgentEvent } from './types.ts';

type Row = Record<string, any>;

// What a function here needs of the store: its database (AgentStore has one).
export interface TextStore {
  db: Database;
}

// A hit's words: the match between these marks (private-use characters, never in a log).
export const MARK_START = '\uE000';
export const MARK_END = '\uE001';
// One search reads at most this many matching events (newest first) before grouping them.
const SCAN = 2000;
// Characters of a LIKE hit's snippet on each side of the match.
const AROUND = 60;

const meta = (db: Database, key: string): string | undefined =>
  (db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as Row | undefined)?.value;
const setMeta = (db: Database, key: string, value: string) =>
  db
    .prepare('INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
const hasTable = (db: Database, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')").get(name);

/** The words of one event, or undefined when it has none worth finding. */
export function textOf(event: AgentEvent): string | undefined {
  let text = '';
  if (event.kind === 'prompt' || event.kind === 'claim') text = event.text ?? '';
  else if (event.kind === 'run') text = [event.cmd, event.outputTail].filter(Boolean).join('\n');
  else if (event.kind === 'edit' && event.file)
    text = [event.file, ...(event.hunks ?? []).flatMap((hunk) => [...hunk.removed, ...hunk.added])].join('\n');
  text = text.trim();
  return text ? text : undefined;
}

/**
 * The FTS table and its triggers, made once; '0' in agent_meta text_fts where this SQLite has
 * no FTS5 (searches then read agent_text with LIKE). Text indexed before FTS existed is added.
 */
export function ensureTextSearch(db: Database): boolean {
  if (meta(db, 'text_fts') === '1' && hasTable(db, 'agent_text_fts')) return true;
  const existed = hasTable(db, 'agent_text_fts');
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS agent_text_fts USING fts5(text, content='agent_text', content_rowid='id',
        tokenize="unicode61 tokenchars '_$'");
      CREATE TRIGGER IF NOT EXISTS agent_text_fts_insert AFTER INSERT ON agent_text BEGIN
        INSERT INTO agent_text_fts (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS agent_text_fts_delete AFTER DELETE ON agent_text BEGIN
        INSERT INTO agent_text_fts (agent_text_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
    `);
    if (!existed) db.exec("INSERT INTO agent_text_fts (agent_text_fts) VALUES ('rebuild')");
    setMeta(db, 'text_fts', '1');
    return true;
  } catch {
    // No FTS5 here (a SQLite built without it): LIKE instead.
    setMeta(db, 'text_fts', '0');
    return false;
  }
}

/** Adds (or updates) the words of these events; an event whose words did not change is left. */
export function indexEvents(store: TextStore, events: AgentEvent[]): void {
  const { db } = store;
  const known = db.prepare('SELECT id, text FROM agent_text WHERE event_id = ?');
  const drop = db.prepare('DELETE FROM agent_text WHERE id = ?');
  const put = db.prepare(
    'INSERT INTO agent_text (event_id, session_id, kind, ts, file, text) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const event of events) {
    const text = textOf(event);
    const was = known.get(event.id) as Row | undefined;
    if (was && was.text === text) continue;
    // Changed (a run whose output arrived): out, then in again, so the FTS triggers follow.
    if (was) drop.run(was.id);
    if (text) put.run(event.id, event.sessionId, event.kind, event.ts, event.file ?? null, text);
  }
}

/** Forgets the words of one log's events (before the events themselves go). */
export function removeLog(store: TextStore, logId: string): void {
  store.db
    .prepare('DELETE FROM agent_text WHERE event_id IN (SELECT id FROM agent_events WHERE log_id = ?)')
    .run(logId);
}

/** Indexes events stored before agent_text existed (once; a later run carries on where it stopped). */
export function backfillText(store: TextStore, { page = 500 }: { page?: number } = {}): number {
  const { db } = store;
  if (meta(db, 'text_backfill') === 'done') return 0;
  let after = Number(meta(db, 'text_backfill')) || 0;
  let indexed = 0;
  const next = db.prepare(
    "SELECT rowid AS n, payload FROM agent_events WHERE rowid > ? AND kind IN ('prompt', 'claim', 'run', 'edit') ORDER BY rowid LIMIT ?",
  );
  for (;;) {
    const rows = next.all(after, page) as Row[];
    if (!rows.length) break;
    const events = rows.flatMap((row) => {
      try {
        return [JSON.parse(row.payload) as AgentEvent];
      } catch {
        return [];
      }
    });
    db.exec('BEGIN');
    try {
      indexEvents(store, events);
      after = Number(rows.at(-1)?.n) || after;
      setMeta(db, 'text_backfill', String(after));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    indexed += events.length;
  }
  setMeta(db, 'text_backfill', 'done');
  return indexed;
}

export interface SessionHit {
  sessionId: string;
  agent: string;
  title: string;
  // The matching event's time (ms).
  ts: number;
  kind: string;
  // The match with a little around it; the matched words between MARK_START and MARK_END.
  snippet: string;
  // The session's most edited files (up to 3).
  files: string[];
  // The map steps it edited most (up to 3), once agent_step_touches has them.
  steps: { stepId: string; part: string; stage: string }[];
}

// Words of a query: letters, digits, _ and $ (as the FTS tokenizer reads them).
const wordsOf = (q: string) => (String(q).match(/[\p{L}\p{N}_$]+/gu) ?? []).slice(0, 8);

/** Whether this database can search with FTS (agent_meta text_fts). */
export function hasTextSearch(db: Database): boolean {
  try {
    return meta(db, 'text_fts') === '1' && hasTable(db, 'agent_text_fts');
  } catch {
    return false;
  }
}

/**
 * Sessions whose words match every word of the query (a word matches words it starts in FTS,
 * anywhere with LIKE), newest match first, one hit per session.
 */
export function searchSessions(
  store: TextStore,
  q: string,
  { limit = 20, like }: { limit?: number; like?: boolean } = {},
): SessionHit[] {
  const { db } = store;
  const words = wordsOf(q);
  if (!words.length || !hasTable(db, 'agent_text')) return [];
  let rows: Row[];
  if (!like && hasTextSearch(db)) {
    const match = words.map((word) => `"${word.replace(/"/g, '""')}"*`).join(' ');
    rows = db
      .prepare(
        `SELECT t.session_id, t.kind, t.ts, t.file,
           snippet(agent_text_fts, 0, char(57344), char(57345), '…', 16) AS snippet
         FROM agent_text_fts JOIN agent_text t ON t.id = agent_text_fts.rowid
         WHERE agent_text_fts MATCH ? ORDER BY t.ts DESC, t.id DESC LIMIT ?`,
      )
      .all(match, SCAN) as Row[];
  } else {
    const likeOf = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    rows = (
      db
        .prepare(
          `SELECT session_id, kind, ts, file, text FROM agent_text
           WHERE ${words.map(() => "text LIKE ? ESCAPE '\\'").join(' AND ')} ORDER BY ts DESC, id DESC LIMIT ?`,
        )
        .all(...words.map(likeOf), SCAN) as Row[]
    ).map((row) => ({ ...row, snippet: likeSnippet(String(row.text), words) }));
  }
  const best = new Map<string, Row>();
  for (const row of rows) if (!best.has(row.session_id)) best.set(row.session_id, row);
  const session = db.prepare('SELECT agent, title FROM agent_sessions WHERE id = ?');
  const files = db.prepare(
    'SELECT file FROM agent_touches WHERE session_id = ? ORDER BY edits DESC, last_ts DESC LIMIT 3',
  );
  const steps = hasTable(db, 'agent_step_touches')
    ? db.prepare(
        'SELECT step_id, part, stage FROM agent_step_touches WHERE session_id = ? AND edits > 0 ORDER BY edits DESC, last_ts DESC LIMIT 3',
      )
    : undefined;
  return [...best.values()].slice(0, limit).map((row) => {
    const info = (session.get(row.session_id) as Row | undefined) ?? {};
    return {
      sessionId: String(row.session_id),
      agent: String(info.agent ?? ''),
      title: String(info.title ?? ''),
      ts: Number(row.ts) || 0,
      kind: String(row.kind),
      snippet: String(row.snippet ?? ''),
      files: (files.all(row.session_id) as Row[]).map((one) => String(one.file)),
      steps: ((steps?.all(row.session_id) ?? []) as Row[]).map((one) => ({
        stepId: String(one.step_id),
        part: String(one.part),
        stage: String(one.stage),
      })),
    };
  });
}

// A LIKE hit's snippet: the first match with AROUND characters on each side, marked.
function likeSnippet(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, ' ');
  const lower = flat.toLowerCase();
  const at = Math.max(0, lower.indexOf(words[0]?.toLowerCase() ?? ''));
  const from = Math.max(0, at - AROUND);
  const to = Math.min(flat.length, at + (words[0]?.length ?? 0) + AROUND);
  let out = flat.slice(from, to);
  for (const word of words) {
    const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(pattern, (found) => `${MARK_START}${found}${MARK_END}`);
  }
  return `${from > 0 ? '…' : ''}${out}${to < flat.length ? '…' : ''}`;
}
