// past_sessions' answer (zod-free, so the extension's editor MCP server can use it too):
// what earlier agent sessions did to a step, a file or a topic, read back from
// the agent tables in .yamori/yamori.db (agentwatch/past.ts). Read-only: the file is opened
// read-only, no log is read and no table is made; without them the answer says so. Only what
// the store already holds, redacted: the date, the agent, what it was asked (its first prompt),
// the files and steps it edited, the commands that failed, and the problems found in it.
import fs from 'node:fs';
import { eventsOf, hasSessions, pastSession } from '../agentwatch/past.ts';
import { stepsOfEvent } from '../agentwatch/step-touches.ts';
import { searchSessions } from '../agentwatch/text-index.ts';
import type { AgentEvent } from '../agentwatch/types.ts';
import type { StepInfo } from '../history/evidence.ts';
import { mapRoot } from '../project/worktrees.ts';
import { dbPath } from '../stages/db.ts';
import { type Database, sqliteDriver } from '../stages/sqlite.ts';
import { BUDGETS, compact, fit, less } from './budgets.ts';

type Row = Record<string, any>;
// Both empty answers say all there is, so an agent does not ask again in other words.
export const NO_SESSIONS = 'No past sessions on record for this project; no other question will find one.';
const NO_MATCH = 'No past session matches.';
const MAX = 5;
const NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
};
// Words of a session's request shown (its first prompt is stored up to 500 characters).
const ASKED = 240;

export interface PastArgs {
  step?: string | undefined;
  file?: string | undefined;
  query?: string | undefined;
  limit?: number | undefined;
}

/** The project's store, read-only (a linked worktree's: the main checkout's); undefined without one. */
export function openStore(root: string): Database | undefined {
  // In a linked worktree: the main checkout's sessions, which cover every worktree.
  const file = dbPath(mapRoot(root));
  const sqlite = sqliteDriver();
  if (!sqlite || !fs.existsSync(file)) return undefined;
  try {
    return new sqlite.DatabaseSync(file, { readOnly: true });
  } catch {
    return undefined;
  }
}

// The map's steps a name points at: a symbol, or file:symbol (get_stage lists them so).
function stepsNamed(db: Database, name: string): StepInfo[] {
  const wanted = name.trim().replace('#', ':');
  try {
    return (
      db
        .prepare(
          "SELECT workflow_id AS part, stage_id AS stage, position, file, symbol, line_start AS line, line_end AS end FROM steps WHERE symbol = ? OR file || ':' || symbol = ?",
        )
        .all(wanted, wanted) as Row[]
    ).map((row) => ({
      id: `${row.part}/${row.stage}/${row.position}`,
      part: String(row.part),
      stage: String(row.stage),
      position: Number(row.position),
      file: String(row.file),
      symbol: String(row.symbol),
      line: Number(row.line) || 0,
      ...(Number(row.end) ? { end: Number(row.end) } : {}),
      what: '',
    }));
  } catch {
    return [];
  }
}

// Sessions that edited or read these files (for a step: only edits in its lines, reads of its
// file), newest first.
function sessionsTouching(db: Database, files: string[], steps?: StepInfo[]): string[] {
  const order = new Map<string, number>();
  const read = db.prepare(
    "SELECT payload FROM agent_events WHERE file = ? AND kind IN ('edit', 'read') ORDER BY ts DESC LIMIT 5000",
  );
  for (const file of files)
    for (const row of read.all(file) as Row[]) {
      let event: AgentEvent;
      try {
        event = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (
        steps &&
        !stepsOfEvent(
          event,
          steps.filter((step) => step.file === file),
        ).length
      )
        continue;
      order.set(event.sessionId, Math.max(order.get(event.sessionId) ?? 0, event.ts));
    }
  return [...order].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

const day = (ts: number) => (ts ? new Date(ts).toISOString().slice(0, 10) : '');
const clip = (text: string, max: number) => {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The answer: up to 5 sessions as compact JSON, or a sentence when there is none. */
export function pastSessionsAnswer(root: string, args: PastArgs): string {
  const db = openStore(root);
  if (!db) return NO_SESSIONS;
  try {
    if (!hasSessions(db)) return NO_SESSIONS;
    const latest = db
      .prepare('SELECT title, last_event_at FROM agent_sessions WHERE parent_id IS NULL ORDER BY last_event_at DESC')
      .all() as Row[];
    if (!latest.length) return NO_SESSIONS;
    const limit = Math.min(MAX, Math.max(1, args.limit ?? MAX));
    let ids: string[] = [];
    let steps: StepInfo[] = [];
    if (args.step) {
      steps = stepsNamed(db, args.step);
      if (!steps.length) return `No step "${args.step}" on the map. get_stage lists steps as symbol or file:symbol.`;
      ids = sessionsTouching(db, [...new Set(steps.map((step) => step.file))], steps);
    }
    if (args.file) {
      const byFile = sessionsTouching(db, [args.file.replace(/^\.\//, '')]);
      ids = args.step ? ids.filter((id) => byFile.includes(id)) : byFile;
    }
    if (args.query) {
      const found = searchSessions({ db }, args.query, { limit: 20 }).map((hit) => hit.sessionId);
      ids = args.step || args.file ? ids.filter((id) => found.includes(id)) : found;
    }
    if (!ids.length)
      return `${NO_MATCH} On record: ${latest.length}, the latest ${latest
        .slice(0, 3)
        .map((row) => `"${clip(String(row.title ?? ''), 60)}" (${day(Number(row.last_event_at))})`)
        .join(', ')}.`;
    const symbolOf = new Map<string, string>();
    try {
      for (const row of db.prepare('SELECT workflow_id, stage_id, position, file, symbol FROM steps').all() as Row[])
        symbolOf.set(`${row.workflow_id}/${row.stage_id}/${row.position}`, `${row.file}:${row.symbol}`);
    } catch {
      /* No map: steps by id. */
    }
    const sessions = ids.slice(0, limit).flatMap((id) => {
      const one = pastSession(db, id, { events: () => eventsOf(db, id) });
      if (!one) return [];
      return [
        {
          date: day(one.ts),
          agent: NAMES[one.agent] ?? one.agent,
          asked: clip(one.request || one.title, ASKED),
          edited: one.files.slice(0, 8),
          steps: one.steps.slice(0, 6).map((step) => symbolOf.get(step) ?? step),
          failed: one.failed.slice(-4).map((run) => `${clip(run.cmd, 120)} (exit ${run.exit})`),
          problems: one.problems.slice(0, 3).map((sentence) => clip(sentence, 200)),
        },
      ];
    });
    const answer = { sessions, more: Math.max(0, ids.length - sessions.length) };
    return compact(
      fit(answer, BUDGETS.pastSessions.brief, (value) => {
        // Shorter lists first (each ends in "+N more"), then whole sessions from the oldest.
        for (const one of [...value.sessions].reverse())
          if (less(one.edited, 2) || less(one.steps, 1) || less(one.failed, 1) || less(one.problems, 1)) return true;
        for (const one of [...value.sessions].reverse())
          if (one.asked.length > 80) {
            one.asked = clip(one.asked, 80);
            return true;
          }
        if (value.sessions.length <= 1) return false;
        value.sessions.pop();
        value.more++;
        return true;
      }),
    );
  } finally {
    db.close();
  }
}

export const PAST_MAX = MAX;
