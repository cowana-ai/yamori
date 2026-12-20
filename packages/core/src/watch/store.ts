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

export class WatchStore {
  readonly db: Database;
  readonly file: string;
  constructor(root: string, extraSchema = '') {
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
  // The file's digest now, keeping when it changed: the map has read this version, so the
  // record no longer says the map is behind (trust.ts compares it with the mapped digest).
  settleTouched(file: string, hash: string): void {
    this.db.prepare('UPDATE watch_touched SET hash = ? WHERE file = ?').run(hash, file);
  }
  touchedFiles(): { file: string; hash: string }[] {
    return this.db.prepare('SELECT file, hash FROM watch_touched').all() as { file: string; hash: string }[];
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
  // The newest commit seen: where the next start catches up from.
  lastCommit(): string | undefined {
    const row = this.db.prepare('SELECT sha FROM watch_commits ORDER BY at DESC, rowid DESC LIMIT 1').get() as
      | { sha: string }
      | undefined;
    return row?.sha;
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
    return Number(result.changes) > 0;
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
