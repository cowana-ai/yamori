// SQLite for the stage store, shared by several processes at once: the editor, one
// MCP server per agent session and the CLI (core spec §9). node:sqlite only, behind
// this small driver: WAL, a 5 s busy timeout, every write in BEGIN IMMEDIATE, two
// retries with jitter on SQLITE_BUSY, and a cheap watch for other processes' commits.
import fs from 'node:fs';
import path from 'node:path';

export interface Statement {
  run(...args: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}
export interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}
export interface SqliteDriver {
  DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => Database;
}

let driver: SqliteDriver | null | undefined;
// node:sqlite is optional (editors before VS Code 1.101 run Node 20), so it loads
// synchronously when present instead of through a static import.
export function sqliteDriver(): SqliteDriver | null {
  if (driver !== undefined) return driver;
  try {
    driver = (process.getBuiltinModule('node:sqlite') as SqliteDriver | undefined) ?? null;
  } catch {
    driver = null;
  }
  return driver;
}

export const BUSY_TIMEOUT_MS = 5000;
export const BUSY_RETRIES = 2;
export const WATCH_INTERVAL_MS = 1000;

// Pragmas for every connection. WAL is skipped on read-only media.
export function configure(db: Database, file: string): void {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
  if (file === ':memory:') return;
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  } catch {
    /* Read-only media keeps the default journal. */
  }
}

// Whether this SQLite can keep a store in WAL, checked on a throwaway file in dir (the
// doctor's check; the single-file binary runs on the system's SQLite on some systems).
export function walCheck(dir: string): { ok: boolean; version?: string; detail?: string } {
  const sqlite = sqliteDriver();
  if (!sqlite) return { ok: false, detail: 'node:sqlite is missing' };
  const file = path.join(dir, `yamori-wal-${process.pid}-${Date.now()}.db`);
  let db: Database | undefined;
  try {
    db = new sqlite.DatabaseSync(file);
    configure(db, file);
    const mode = (db.prepare('PRAGMA journal_mode;').get() as { journal_mode?: string })?.journal_mode;
    const version = (db.prepare('SELECT sqlite_version() AS v;').get() as { v?: string })?.v;
    db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1);');
    return mode === 'wal' ? { ok: true, version } : { ok: false, version, detail: `journal mode is ${mode}, not wal` };
  } catch (error) {
    return { ok: false, detail: String((error as Error)?.message ?? error) };
  } finally {
    db?.close();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true });
  }
}

export class BusyError extends Error {
  readonly code = 'busy';
  readonly hint = 'Another Yamori process is writing the map. Try again.';
}

export const isBusy = (error: unknown): boolean =>
  /SQLITE_BUSY|database is locked/i.test(String((error as { message?: string })?.message ?? error)) ||
  (error as { errcode?: number })?.errcode === 5;

// A short synchronous pause: node:sqlite is synchronous, so the retry is too.
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Runs `work` in one BEGIN IMMEDIATE … COMMIT (or BEGIN EXCLUSIVE), so a writer
// takes the lock up front instead of failing halfway. Never hold it across an
// await: `work` is synchronous. A BEGIN still busy after the timeout is retried twice.
export function writeTransaction<T>(db: Database, work: () => T, { exclusive = false, retries = BUSY_RETRIES } = {}): T {
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE');
    } catch (error) {
      if (isBusy(error) && attempt < retries) {
        pause(50 + Math.floor(Math.random() * 150));
        continue;
      }
      throw isBusy(error) ? new BusyError('The Yamori map is busy.') : error;
    }
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* Nothing to roll back. */
      }
      // Only a BEGIN that could not take the lock is retried: once `work` ran, running
      // it again could repeat what it did outside the database.
      throw isBusy(error) ? new BusyError('The Yamori map is busy.') : error;
    }
  }
}

// PRAGMA data_version changes only when another connection commits: one cheap call.
export function dataVersion(db: Database): number {
  return Number((db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version);
}

// Calls `onChange` (at most every intervalMs) after another connection commits.
export function watchCommits(db: Database, onChange: () => void, intervalMs: number = WATCH_INTERVAL_MS): { dispose(): void } {
  let last = dataVersion(db);
  const timer = setInterval(() => {
    let now: number;
    try {
      now = dataVersion(db);
    } catch {
      return;
    }
    if (now !== last) {
      last = now;
      onChange();
    }
  }, intervalMs);
  timer.unref?.();
  return { dispose: () => clearInterval(timer) };
}
