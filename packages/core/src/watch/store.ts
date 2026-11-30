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
