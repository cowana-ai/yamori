// One notes writer per notes folder. The editor's extension, `yamori open`/`serve` and extra
// maps may all run for one project, and each works out the notes from its own copy of the
// code graph; two copies can differ by a line (one is older, or from another Yamori version).
// If each wrote its version, each write would wake the other's notes watcher and the two
// would rewrite the same notes forever. So only the holder of the folder's lease writes the
// parts Yamori manages; the others read the notes (names you typed, your text) and refresh.
//
// The lease is a row in the map's database (meta 'notes_writer:<folder>'): its holder renews
// it every NOTES_BEAT_MS and gives it back when it closes. Another process takes it once the
// row is older than NOTES_LEASE_MS (a holder that hung or slept) or its process is gone; an
// explicit "Update notes" takes it at once.
import { randomUUID } from 'node:crypto';

export const NOTES_BEAT_MS = 30_000;
// Four missed beats.
export const NOTES_LEASE_MS = 2 * 60_000;

export interface NotesLease { id: string; pid: number }
interface Row { id?: string; pid?: number; at?: number }
// The few calls of the map's database (db.ts StageDb) the lease needs.
interface MetaStore {
  meta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  run(sql: string, ...args: unknown[]): unknown;
  transaction<T>(work: () => T): T;
}

export const newNotesLease = (): NotesLease => ({ id: randomUUID(), pid: process.pid });
const keyOf = (dir: string) => 'notes_writer:' + dir;

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; }
  // EPERM: the process is there, it is someone else's.
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

function read(db: MetaStore, dir: string): Row | undefined {
  try { const row = JSON.parse(db.meta(keyOf(dir)) || 'null'); return row && typeof row === 'object' ? row : undefined; } catch { return undefined; }
}

// Whether `lease` may write the notes in its folder now, given the folder's row.
export function mayWrite(row: Row | undefined, lease: NotesLease, now = Date.now()): boolean {
  if (!row?.id || row.id === lease.id) return true;
  if (!Number.isFinite(Number(row.at)) || now - Number(row.at) > NOTES_LEASE_MS) return true;
  return typeof row.pid === 'number' && row.pid !== process.pid && !alive(row.pid);
}

// Takes or renews the lease: 'held' when this process writes the notes now, 'taken' when
// another one does, 'busy' when the database could not say (locked, or a newer Yamori's file
// this one only reads). `force` takes it from a live holder (an explicit "Update notes").
export function claimNotes(db: MetaStore, dir: string, lease: NotesLease, { force = false, now = Date.now() }: { force?: boolean; now?: number } = {}): 'held' | 'taken' | 'busy' {
  try {
    return db.transaction(() => {
      if (!force && !mayWrite(read(db, dir), lease, now)) return 'taken';
      db.setMeta(keyOf(dir), JSON.stringify({ id: lease.id, pid: lease.pid, at: now }));
      return 'held';
    });
  } catch { return 'busy'; }
}

// Whether another live process writes the notes in `dir` now (read only: nothing is taken).
export function writtenElsewhere(db: MetaStore, dir: string, lease: NotesLease, now = Date.now()): boolean {
  return !mayWrite(read(db, dir), lease, now);
}

// Gives the lease back, only if this lease holds it.
export function releaseNotes(db: MetaStore, dir: string, lease: NotesLease): void {
  try { db.transaction(() => { if (read(db, dir)?.id === lease.id) db.run('DELETE FROM meta WHERE key = ?', keyOf(dir)); }); } catch { /* Closing anyway: the row runs out. */ }
}
