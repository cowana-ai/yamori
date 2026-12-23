// Which map steps past sessions edited or read (agent_step_touches), from their stored events
// and the map's steps (history/stepmap.ts dbStepMap). An edit counts for the steps its hunks'
// lines fall in; an edit whose lines are not known (rebuilt without numbers) and a read count
// for every step of the file. Worked out per version of the map (the stage db's rev): a new
// version starts again from the first event; otherwise only events stored since are read.
import type { StepInfo, StepMap } from '../history/evidence.ts';
import type { Database } from '../stages/sqlite.ts';
import type { AgentEvent } from './types.ts';

type Row = Record<string, any>;
const PAGE = 2000;

const meta = (db: Database, key: string): string | undefined =>
  (db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as Row | undefined)?.value;
const setMeta = (db: Database, key: string, value: string) =>
  db
    .prepare('INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);

/** The steps one event touched (an edit by its lines when known; a read, every step of the file). */
export function stepsOfEvent(event: AgentEvent, steps: StepInfo[]): StepInfo[] {
  if (!steps.length) return [];
  if (event.kind === 'read') return steps;
  if (event.kind !== 'edit') return [];
  const hunks = event.hunks ?? [];
  // Where the change went is not known: every step of the file.
  if (event.approx || !hunks.length || hunks.some((hunk) => !(hunk.newStart > 0))) return steps;
  return steps.filter((step) => {
    const first = step.line,
      last = step.end && step.end >= step.line ? step.end : step.line;
    if (!(first > 0)) return false;
    return hunks.some((hunk) => {
      const from = hunk.newStart,
        to = hunk.newStart + Math.max(hunk.newLines, 1) - 1;
      return from <= last && to >= first;
    });
  });
}

/** Brings agent_step_touches up to this version of the map; returns how many events it read. */
export function syncStepTouches(db: Database, map: StepMap, rev: number): number {
  const key = String(rev);
  if (meta(db, 'step_touches_rev') !== key) {
    db.exec('DELETE FROM agent_step_touches');
    setMeta(db, 'step_touches_rev', key);
    setMeta(db, 'step_touches_after', '0');
  }
  let after = Number(meta(db, 'step_touches_after')) || 0;
  let read = 0;
  const next = db.prepare(
    "SELECT rowid AS n, payload FROM agent_events WHERE rowid > ? AND kind IN ('edit', 'read') AND file IS NOT NULL ORDER BY rowid LIMIT ?",
  );
  const put = db.prepare(
    `INSERT INTO agent_step_touches (session_id, step_id, part, stage, file, edits, reads, last_ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, step_id) DO UPDATE SET edits = edits + excluded.edits, reads = reads + excluded.reads,
       last_ts = MAX(last_ts, excluded.last_ts)`,
  );
  const byFile = new Map<string, StepInfo[]>();
  const stepsIn = (file: string) => {
    if (!byFile.has(file)) byFile.set(file, map.steps(file));
    return byFile.get(file) as StepInfo[];
  };
  for (;;) {
    const rows = next.all(after, PAGE) as Row[];
    if (!rows.length) break;
    db.exec('BEGIN');
    try {
      for (const row of rows) {
        let event: AgentEvent;
        try {
          event = JSON.parse(row.payload);
        } catch {
          continue;
        }
        if (!event.file) continue;
        const edit = event.kind === 'edit' ? 1 : 0;
        for (const step of stepsOfEvent(event, stepsIn(event.file)))
          put.run(event.sessionId, step.id, step.part, step.stage, step.file, edit, 1 - edit, event.ts);
      }
      after = Number(rows.at(-1)?.n) || after;
      setMeta(db, 'step_touches_after', String(after));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    read += rows.length;
  }
  return read;
}

export interface PlaceTouch {
  sessionId: string;
  edits: number;
  reads: number;
  lastTs: number;
}

/** Sessions that edited or read a part, a stage of it, or one step, newest first. */
export function sessionsAt(
  db: Database,
  place: { part: string; stage?: string; step?: string | number },
  { limit = 20 }: { limit?: number } = {},
): PlaceTouch[] {
  const where: string[] = ['part = ?'];
  const args: unknown[] = [place.part];
  if (place.stage) {
    where.push('stage = ?');
    args.push(place.stage);
  }
  if (place.stage && place.step !== undefined && place.step !== '') {
    where.push('step_id = ?');
    args.push(`${place.part}/${place.stage}/${place.step}`);
  }
  return (
    db
      .prepare(
        `SELECT session_id, SUM(edits) AS edits, SUM(reads) AS reads, MAX(last_ts) AS last_ts FROM agent_step_touches
         WHERE ${where.join(' AND ')} GROUP BY session_id ORDER BY last_ts DESC LIMIT ?`,
      )
      .all(...args, limit) as Row[]
  ).map((row) => ({
    sessionId: String(row.session_id),
    edits: Number(row.edits) || 0,
    reads: Number(row.reads) || 0,
    lastTs: Number(row.last_ts) || 0,
  }));
}
