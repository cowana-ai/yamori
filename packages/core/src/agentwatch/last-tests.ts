// The last test run on record for a checkout, from its agents' own logs: whether it passed, what it counted,
// and whether something was changed after it. Only what a log shows: none on record is no answer, and a run
// says nothing of the tests it left out.
import type { Database } from '../stages/sqlite.ts';
import { runPassed } from './detect/view.ts';
import { countsOf } from './parsers/commands.ts';
import type { AgentEvent } from './types.ts';

export interface LastTests {
  state: 'passed' | 'failed';
  // When it ran (ms).
  at: number;
  passed?: number;
  failed?: number;
  // Its agents changed something after it: it says nothing of that.
  stale?: true;
}
export interface TestedSession {
  id: string;
  // The stretches of it that belong to this checkout, when not all does; and when it went on elsewhere.
  spans?: [number, number][];
  until?: number;
}
const SESSIONS = 6;

export function lastTests(db: Database | undefined, sessions: TestedSession[]): LastTests | undefined {
  if (!db) return undefined;
  try {
    const mine = sessions.slice(0, SESSIONS);
    const here = (one: TestedSession, ts: number) =>
      ts < (one.until ?? Number.MAX_SAFE_INTEGER) &&
      (!one.spans || one.spans.some(([from, to]) => ts >= from && ts < to));
    const runs = db.prepare(
      'SELECT ts, payload FROM agent_events WHERE session_id = ? AND is_test = 1 AND exit IS NOT NULL ORDER BY ts DESC, seq DESC LIMIT 20',
    );
    const found = mine
      .flatMap((one) => {
        const row = (runs.all(one.id) as { ts: number; payload: string }[]).find((run) => here(one, run.ts));
        return row ? [{ ts: Number(row.ts), run: JSON.parse(row.payload) as AgentEvent }] : [];
      })
      .sort((a, b) => b.ts - a.ts)[0];
    const passed = found && runPassed(found.run);
    if (!found || passed === undefined) return undefined;
    const counts = countsOf(found.run);
    const edits = db.prepare("SELECT ts FROM agent_events WHERE session_id = ? AND kind = 'edit' AND ts > ?");
    const stale = mine.some((one) =>
      (edits.all(one.id, found.ts) as { ts: number }[]).some((row) => here(one, row.ts)),
    );
    return {
      state: passed ? 'passed' : 'failed',
      at: found.ts,
      ...(counts.passed ? { passed: counts.passed } : {}),
      ...(counts.failed ? { failed: counts.failed } : {}),
      ...(stale ? { stale: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}
