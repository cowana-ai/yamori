// One local agent per project. The editor's extension and the browser map (`yamori serve`)
// may both run for one folder at once; only the holder of the project's lease works on it.
// The lease is the local agent's heartbeat row in watch_state ('watcher'): its holder renews
// it while it works, gives it back when it stops, and loses it LEASE_MS after a host that
// went away without stopping last renewed it. The editor goes first (its activity shows in
// the status bar and on the map), then the browser map; among equals, whoever holds it
// keeps it. Agents' MCP servers (`yamori mcp`) no longer run it: a row one of those left
// ranks below both, so the editor or the browser map takes the project at its next look.
import { randomUUID } from 'node:crypto';
import type { Database } from '../stages/sqlite.ts';

export type Holder = 'editor' | 'serve';
export const HOLDERS: readonly Holder[] = ['editor', 'serve'];
const RANK: Record<Holder, number> = { editor: 3, serve: 2 };
// A row's rank: one from a Yamori that predates leases (no holder) counts as an editor's;
// a holder no host is any more (an agent's MCP server) counts for nothing.
const rankOf = (holder: unknown): number =>
  holder === undefined ? RANK.editor : HOLDERS.includes(holder as Holder) ? RANK[holder as Holder] : 0;
// Two missed heartbeats (watcher.ts renews every HEARTBEAT_MS).
export const LEASE_MS = 2 * 60_000;

export interface Lease {
  id: string;
  holder: Holder;
  pid: number;
}
interface Row {
  on?: boolean;
  at?: number;
  id?: string;
  holder?: string;
  pid?: number;
}

export function newLease(holder: Holder = 'editor'): Lease {
  return { id: randomUUID(), holder, pid: process.pid };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process is there, it is someone else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

function read(db: Database): Row | undefined {
  const row = db.prepare("SELECT value FROM watch_state WHERE key = 'watcher'").get() as { value: string } | undefined;
  if (!row) return undefined;
  try {
    return JSON.parse(row.value) as Row;
  } catch {
    return undefined;
  }
}

// Whether `lease` may hold the project now, given its current row. A row from a Yamori
// that predates leases (no id) counts as an editor's.
export function mayHold(row: Row | undefined, lease: Lease, now = Date.now()): boolean {
  if (!row?.on || row.id === lease.id) return true;
  if (!Number.isFinite(Number(row.at)) || now - Number(row.at) > LEASE_MS) return true;
  if (typeof row.pid === 'number' && row.pid !== process.pid && !alive(row.pid)) return true;
  return RANK[lease.holder] > rankOf(row.holder);
}

// Takes or renews the lease: 'held' when this lease holds the project now, 'taken' when
// another host does, 'busy' when the database could not say (try again on the next beat).
export function claimLease(db: Database, lease: Lease, now = Date.now()): 'held' | 'taken' | 'busy' {
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch {
    return 'busy';
  }
  try {
    if (!mayHold(read(db), lease, now)) {
      db.exec('COMMIT');
      return 'taken';
    }
    const value: Row = { on: true, at: now, id: lease.id, holder: lease.holder, pid: lease.pid };
    db.prepare(
      "INSERT INTO watch_state (key, value) VALUES ('watcher', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(JSON.stringify(value));
    db.exec('COMMIT');
    return 'held';
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* Nothing to roll back. */
    }
    return 'busy';
  }
}

// Gives the lease back, only if this lease holds it.
export function releaseLease(db: Database, lease: Lease): void {
  try {
    const row = read(db);
    if (row?.id === lease.id) db.prepare("DELETE FROM watch_state WHERE key = 'watcher'").run();
  } catch {
    /* Closing anyway. */
  }
}

// Who holds the project's lease now (undefined when nobody does), read without taking it.
export function leaseHolder(db: Database, now = Date.now()): Holder | undefined {
  const row = read(db);
  if (!row?.on || now - Number(row.at) > LEASE_MS) return undefined;
  return row.holder && (HOLDERS as readonly string[]).includes(row.holder) ? (row.holder as Holder) : 'editor';
}
