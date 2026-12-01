// The watcher's records in .yamori/yamori.db (local agent spec §8), in watch_* tables
// of their own: created when missing, never part of the stage schema's version, so
// older Yamoris open the file as before. Nothing here is committed by default.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR, PROJECT_FILES } from '../shared/constants.ts';
import { dbPath } from '../stages/db.ts';
import { configure, type Database, sqliteDriver } from '../stages/sqlite.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS watch_drafts (
  file TEXT NOT NULL,
  symbol TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  hash TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'local-draft',
  card TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL,
  PRIMARY KEY (file, symbol)
);
CREATE TABLE IF NOT EXISTS watch_touched (
  file TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  at INTEGER NOT NULL,
  commit_sha TEXT
);
CREATE TABLE IF NOT EXISTS watch_sources (
  file TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file TEXT NOT NULL,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL,
  step INTEGER,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_feedback (
  kind TEXT PRIMARY KEY,
  dismissed INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS watch_mst (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  part TEXT NOT NULL,
  stage TEXT NOT NULL,
  text TEXT NOT NULL,
  path TEXT NOT NULL,
  line INTEGER NOT NULL,
  status TEXT NOT NULL,
  commit_sha TEXT,
  test_path TEXT,
  by TEXT,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_nudges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  bin_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  hash TEXT NOT NULL,
  status TEXT NOT NULL,
  ack TEXT,
  mst_id INTEGER,
  created_at INTEGER NOT NULL,
  acked_at INTEGER
);
CREATE TABLE IF NOT EXISTS watch_survivors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file TEXT NOT NULL,
  line INTEGER NOT NULL,
  original TEXT NOT NULL,
  mutated TEXT NOT NULL,
  sentence TEXT NOT NULL,
  commit_sha TEXT,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_commits (
  sha TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  files TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_skips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  error TEXT NOT NULL,
  at INTEGER NOT NULL
);
`;

export interface SkipEntry {
  kind: string;
  target: string;
  attempts: number;
  error: string;
  at: number;
}

export interface DraftRow {
  file: string;
  symbol: string;
  start_line: number;
  end_line: number;
  hash: string;
  origin: string;
  // biome-ignore lint/suspicious/noExplicitAny: the card's JSON (watch/draft.ts DraftCard).
  card: any;
  stale: boolean;
  at: number;
}

export interface SuggestionRow {
  id: number;
  file: string;
  symbol: string;
  kind: string;
  step: number | null;
  text: string;
  status: 'open' | 'flagged' | 'accepted' | 'dismissed';
  at: number;
}

export interface MstRow {
  id: number;
  part: string;
  stage: string;
  text: string;
  path: string;
  line: number;
  status: 'proposed' | 'confirmed' | 'pinned' | 'dismissed';
  commit_sha: string | null;
  test_path: string | null;
  by: string | null;
  at: number;
}

export interface NudgeRow {
  id: number;
  kind: 'test' | 'check' | 'failing-test' | 'survivor';
  title: string;
  bin_id: string;
  reason: string;
  excerpt: string;
  hash: string;
  status: 'open' | 'queued' | 'acked';
  ack: 'useful' | 'dismissed' | 'acknowledged' | null;
  mst_id: number | null;
  created_at: number;
  acked_at: number | null;
}

export class WatchStore {
  readonly db: Database;
  readonly file: string;
  readonly root: string;
  constructor(root: string, extraSchema = '') {
    this.root = root;
    const sqlite = sqliteDriver();
    if (!sqlite) throw new Error('node:sqlite is not available.');
    this.file = dbPath(root);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // The database is local: keep it out of commits (as the stage map does).
    const ignore = path.join(root, PROJECT_DIR, '.gitignore');
    try {
      if (!fs.existsSync(ignore))
        fs.writeFileSync(ignore, [PROJECT_FILES.db, `${PROJECT_FILES.db}-*`, PROJECT_FILES.agentDone, ''].join('\n'));
    } catch {
      /* Best effort. */
    }
    this.db = new sqlite.DatabaseSync(this.file);
    configure(this.db, this.file);
    this.db.exec(SCHEMA + extraSchema);
  }
  // Last-changed stamps: the file's digest now and when it changed (W3).
  touch(file: string, hash: string, at: number, commit?: string): void {
    this.db
      .prepare(
        `INSERT INTO watch_touched (file, hash, at, commit_sha) VALUES (?, ?, ?, ?)
         ON CONFLICT(file) DO UPDATE SET hash = excluded.hash, at = excluded.at, commit_sha = COALESCE(excluded.commit_sha, commit_sha)`,
      )
      .run(file, hash, at, commit ?? null);
  }
  touched(file: string): { hash: string; at: number; commit_sha: string | null } | undefined {
    return this.db.prepare('SELECT hash, at, commit_sha FROM watch_touched WHERE file = ?').get(file) as
      | { hash: string; at: number; commit_sha: string | null }
      | undefined;
  }
  // The watcher's source baseline for a mapped file: what it last saw, to tell which
  // functions a save changed (no git needed).
  source(file: string): { hash: string; text: string } | undefined {
    return this.db.prepare('SELECT hash, text FROM watch_sources WHERE file = ?').get(file) as
      | { hash: string; text: string }
      | undefined;
  }
  setSource(file: string, hash: string, text: string): void {
    this.db
      .prepare(
        'INSERT INTO watch_sources (file, hash, text) VALUES (?, ?, ?) ON CONFLICT(file) DO UPDATE SET hash = excluded.hash, text = excluded.text',
      )
      .run(file, hash, text);
  }
  // "Must stay true" lines (W5): proposed by the local agent, confirmed by you or
  // Claude, then pinned; each cites the source or test line it came from.
  addMst(
    item: { part: string; stage: string; text: string; path: string; line: number; commit?: string },
    at = Date.now(),
  ): number {
    const result = this.db
      .prepare(
        "INSERT INTO watch_mst (part, stage, text, path, line, status, commit_sha, at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)",
      )
      .run(item.part, item.stage, item.text, item.path, item.line, item.commit ?? null, at);
    return Number(result.lastInsertRowid);
  }
  mst(id: number): MstRow | undefined {
    return this.db.prepare('SELECT * FROM watch_mst WHERE id = ?').get(id) as MstRow | undefined;
  }
  mstFor(part?: string, stage?: string, statuses: MstRow['status'][] = ['proposed', 'confirmed', 'pinned']): MstRow[] {
    const marks = statuses.map(() => '?').join(', ');
    const where = [`status IN (${marks})`, ...(part ? ['part = ?'] : []), ...(stage ? ['stage = ?'] : [])].join(
      ' AND ',
    );
    return this.db
      .prepare(`SELECT * FROM watch_mst WHERE ${where} ORDER BY id`)
      .all(...statuses, ...(part ? [part] : []), ...(stage ? [stage] : [])) as MstRow[];
  }
  // proposed → confirmed → pinned; proposed may be dismissed. Never backwards.
  setMstStatus(id: number, status: 'confirmed' | 'pinned' | 'dismissed', by: string): boolean {
    const row = this.mst(id);
    const allowed = { confirmed: ['proposed'], pinned: ['proposed', 'confirmed'], dismissed: ['proposed'] }[status];
    if (!row || !allowed.includes(row.status)) return false;
    this.db.prepare('UPDATE watch_mst SET status = ?, by = ? WHERE id = ?').run(status, by, id);
    return true;
  }
  setMstTest(id: number, testPath: string): void {
    this.db.prepare('UPDATE watch_mst SET test_path = ? WHERE id = ?').run(testPath, id);
  }
  // Nudges for the main agent (W6): open (get_nudges shows them), queued (over a cap,
  // released as others settle) or acked (useful / dismissed / acknowledged).
  insertNudge(n: Omit<NudgeRow, 'id' | 'ack' | 'acked_at'>): number {
    const result = this.db
      .prepare(
        'INSERT INTO watch_nudges (kind, title, bin_id, reason, excerpt, hash, status, mst_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(n.kind, n.title, n.bin_id, n.reason, n.excerpt, n.hash, n.status, n.mst_id ?? null, n.created_at);
    return Number(result.lastInsertRowid);
  }
  nudge(id: number): NudgeRow | undefined {
    return this.db.prepare('SELECT * FROM watch_nudges WHERE id = ?').get(id) as NudgeRow | undefined;
  }
  nudges(status?: NudgeRow['status']): NudgeRow[] {
    return (
      status
        ? this.db.prepare('SELECT * FROM watch_nudges WHERE status = ? ORDER BY id').all(status)
        : this.db.prepare('SELECT * FROM watch_nudges ORDER BY id').all()
    ) as NudgeRow[];
  }
  setNudge(id: number, fields: Partial<Pick<NudgeRow, 'status' | 'ack' | 'acked_at'>>): void {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE watch_nudges SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((key) => fields[key] ?? null), id);
  }
  // Surviving mutants (W7), each with its one sentence: the ⚠ on a card.
  addSurvivor(
    item: { file: string; line: number; original: string; mutated: string; sentence: string; commit?: string },
    at = Date.now(),
  ): number {
    // The same gap, found again, is the same ⚠ (not a second one).
    const known = this.db
      .prepare('SELECT id FROM watch_survivors WHERE file = ? AND line = ? AND mutated = ? AND sentence = ?')
      .get(item.file, item.line, item.mutated, item.sentence) as { id: number } | undefined;
    if (known) return known.id;
    const result = this.db
      .prepare(
        'INSERT INTO watch_survivors (file, line, original, mutated, sentence, commit_sha, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(item.file, item.line, item.original, item.mutated, item.sentence, item.commit ?? null, at);
    return Number(result.lastInsertRowid);
  }
  survivorsIn(file: string, from: number, to: number): { id: number; line: number; sentence: string }[] {
    return this.db
      .prepare(
        'SELECT id, line, sentence FROM watch_survivors WHERE file = ? AND line BETWEEN ? AND ? ORDER BY id DESC LIMIT 3',
      )
      .all(file, from, to) as { id: number; line: number; sentence: string }[];
  }
  state(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM watch_state WHERE key = ?').get(key) as { value: string } | undefined)
      ?.value;
  }
  setState(key: string, value: string | undefined): void {
    if (value === undefined) this.db.prepare('DELETE FROM watch_state WHERE key = ?').run(key);
    else
      this.db
        .prepare(
          'INSERT INTO watch_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(key, value);
  }
  // Each commit seen once: returns false when it was already recorded.
  recordCommit(sha: string, files: string[], at = Date.now()): boolean {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO watch_commits (sha, at, files) VALUES (?, ?, ?)')
      .run(sha, at, JSON.stringify(files));
    return Number(result.changes) > 0;
  }
  commitCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM watch_commits').get() as { n: number }).n) || 0;
  }
  // A Claude or Codex card now covers this function: the draft is upgraded for good
  // (origin flips, the "drafted locally" label goes, and no local agent writes it again).
  upgradeDraft(file: string, symbol: string, origin: 'claude' | 'codex' | 'agent' = 'claude'): boolean {
    const result = this.db
      .prepare("UPDATE watch_drafts SET origin = ? WHERE file = ? AND symbol = ? AND origin = 'local-draft'")
      .run(origin, file, symbol);
    if (Number(result.changes) > 0)
      this.db
        .prepare(
          "UPDATE watch_suggestions SET status = 'dismissed' WHERE file = ? AND symbol = ? AND status IN ('open', 'flagged')",
        )
        .run(file, symbol);
    return Number(result.changes) > 0;
  }
  // Suggested edits to a local draft (W4): open until you accept or dismiss them; a
  // meaning-changing one is flagged and never applied by itself.
  addSuggestion(
    item: { file: string; symbol: string; kind: string; step: number | null; text: string; flagged: boolean },
    at = Date.now(),
  ): number {
    const result = this.db
      .prepare(
        'INSERT INTO watch_suggestions (file, symbol, kind, step, text, status, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(item.file, item.symbol, item.kind, item.step, item.text, item.flagged ? 'flagged' : 'open', at);
    return Number(result.lastInsertRowid);
  }
  suggestions(file: string, symbol?: string, all = false): SuggestionRow[] {
    const where = `file = ?${symbol ? ' AND symbol = ?' : ''}${all ? '' : " AND status IN ('open', 'flagged')"}`;
    return this.db
      .prepare(`SELECT * FROM watch_suggestions WHERE ${where} ORDER BY id`)
      .all(...(symbol ? [file, symbol] : [file])) as SuggestionRow[];
  }
  suggestion(id: number): SuggestionRow | undefined {
    return this.db.prepare('SELECT * FROM watch_suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
  }
  settleSuggestion(id: number, status: 'accepted' | 'dismissed'): void {
    const row = this.suggestion(id);
    if (!row) return;
    this.db.prepare('UPDATE watch_suggestions SET status = ? WHERE id = ?').run(status, id);
    this.db
      .prepare(
        `INSERT INTO watch_feedback (kind, dismissed, accepted) VALUES (?, ?, ?)
         ON CONFLICT(kind) DO UPDATE SET dismissed = dismissed + excluded.dismissed, accepted = accepted + excluded.accepted`,
      )
      .run(row.kind, status === 'dismissed' ? 1 : 0, status === 'accepted' ? 1 : 0);
  }
  // Kinds you dismissed more than you accepted (twice or more): not proposed again.
  quietKinds(): string[] {
    return (
      this.db.prepare('SELECT kind FROM watch_feedback WHERE dismissed >= 2 AND dismissed > accepted').all() as {
        kind: string;
      }[]
    ).map((row) => row.kind);
  }
  updateDraftCard(file: string, symbol: string, card: unknown): void {
    this.db
      .prepare("UPDATE watch_drafts SET card = ? WHERE file = ? AND symbol = ? AND origin = 'local-draft'")
      .run(JSON.stringify(card), file, symbol);
  }
  skippedSince(target: string, since: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM watch_skips WHERE target = ? AND at >= ? LIMIT 1').get(target, since);
  }
  markDraftStale(file: string, symbol: string): void {
    this.db.prepare('UPDATE watch_drafts SET stale = 1 WHERE file = ? AND symbol = ?').run(file, symbol);
  }
  // The durable record of a give-up: for debugging, not for the map.
  skip(entry: Omit<SkipEntry, 'at'>, at = Date.now()): void {
    this.db
      .prepare('INSERT INTO watch_skips (kind, target, attempts, error, at) VALUES (?, ?, ?, ?, ?)')
      .run(entry.kind, entry.target, entry.attempts, entry.error, at);
  }
  // A card the local agent drafted (origin local-draft, labelled "drafted locally").
  // Never replaces a card of another origin: a Claude or Codex upgrade wins for good.
  saveDraft(draft: Omit<DraftRow, 'origin' | 'stale' | 'at'>, at = Date.now()): boolean {
    const existing = this.draft(draft.file, draft.symbol);
    if (existing && existing.origin !== 'local-draft') return false;
    this.db
      .prepare(
        `INSERT INTO watch_drafts (file, symbol, start_line, end_line, hash, origin, card, stale, at)
         VALUES (?, ?, ?, ?, ?, 'local-draft', ?, 0, ?)
         ON CONFLICT(file, symbol) DO UPDATE SET start_line = excluded.start_line, end_line = excluded.end_line,
           hash = excluded.hash, card = excluded.card, stale = 0, at = excluded.at WHERE origin = 'local-draft'`,
      )
      .run(draft.file, draft.symbol, draft.start_line, draft.end_line, draft.hash, JSON.stringify(draft.card), at);
    return true;
  }
  draft(file: string, symbol: string): DraftRow | undefined {
    const row = this.db.prepare('SELECT * FROM watch_drafts WHERE file = ? AND symbol = ?').get(file, symbol) as
      | (Omit<DraftRow, 'card' | 'stale'> & { card: string; stale: number })
      | undefined;
    return row ? { ...row, card: JSON.parse(row.card), stale: !!row.stale } : undefined;
  }
  drafts(file?: string): DraftRow[] {
    const rows = (
      file
        ? this.db.prepare('SELECT * FROM watch_drafts WHERE file = ? ORDER BY start_line').all(file)
        : this.db.prepare('SELECT * FROM watch_drafts ORDER BY file, start_line').all()
    ) as (Omit<DraftRow, 'card' | 'stale'> & { card: string; stale: number })[];
    return rows.map((row) => ({ ...row, card: JSON.parse(row.card), stale: !!row.stale }));
  }
  skips(limit = 50): SkipEntry[] {
    return this.db
      .prepare('SELECT kind, target, attempts, error, at FROM watch_skips ORDER BY id DESC LIMIT ?')
      .all(limit) as SkipEntry[];
  }
  close(): void {
    this.db.close();
  }
}
