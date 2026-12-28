// Past agent sessions, read back from the agent tables in .yamori/yamori.db: one session in a
// few facts (when, which agent, what was asked, the files and steps it edited, the commands that
// failed, the problems in it), the sessions that changed some files, and the session a commit
// came from. Used by the map (agentwatch/link.ts), the AI call cards (stages/controller.ts) and
// the past_sessions MCP tool, all reading the same rows; nothing here writes.
import { problemsOf } from '../problems/detect.ts';
import type { Database } from '../stages/sqlite.ts';
import { git, LOG_FORMAT, parseLog } from '../timeline/git.ts';
import { matchCommits, type SnapshotBlobs } from '../timeline/match.ts';
import type { MatchRule, TimelineSession } from '../timeline/types.ts';
import type { AgentEvent } from './types.ts';

type Row = Record<string, any>;
// Prompts listed for one session.
const PROMPTS = 10;

export interface PastSession {
  sessionId: string;
  agent: string;
  title: string;
  // Its last activity (ms), and when it began.
  ts: number;
  startedAt: number;
  // The first thing it was asked (redacted, at most 500 characters as stored).
  request: string;
  // Everything it was asked, in order (the first is the request), at most PROMPTS.
  prompts: string[];
  // Files it edited, most edited first; with how many edits and lines added and removed.
  files: string[];
  edits: { file: string; edits: number; added: number; removed: number }[];
  // Map steps it edited (step ids part/stage/position), most edited first.
  steps: string[];
  // Commands that ran and failed (exit not 0), newest last.
  failed: { cmd: string; exit: number }[];
  // One sentence per problem found in it (problems/detect.ts).
  problems: string[];
}

const hasTable = (db: Database, name: string) => {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ? AND type = 'table'").get(name);
  } catch {
    return false;
  }
};

/** Whether this database holds agent sessions at all. */
export function hasSessions(db: Database): boolean {
  return hasTable(db, 'agent_sessions') && hasTable(db, 'agent_events');
}

/** One session's stored events in time order (its helpers' too). */
export function eventsOf(db: Database, sessionId: string, limit = 20_000): AgentEvent[] {
  return (
    db
      .prepare('SELECT payload FROM agent_events WHERE session_id = ? ORDER BY ts, id LIMIT ?')
      .all(sessionId, limit) as Row[]
  ).flatMap((row) => {
    try {
      return [JSON.parse(row.payload) as AgentEvent];
    } catch {
      return [];
    }
  });
}

/** What was asked and answered in one session (its helpers' apart), or in some stretches of it: the
 * newest `limit` in time order, and how many there are. */
export function wordsOf(
  db: Database,
  sessionId: string,
  limit: number,
  spans?: [number, number][],
): { events: AgentEvent[]; total: number } {
  const all = db
    .prepare(
      "SELECT ts, payload FROM agent_events WHERE session_id = ? AND kind IN ('prompt', 'claim') AND id NOT LIKE '%~%' ORDER BY ts, seq",
    )
    .all(sessionId) as Row[];
  const rows = spans ? all.filter(({ ts }) => spans.some(([from, to]) => ts >= from && ts < to)) : all;
  return {
    events: rows.slice(-limit).flatMap((row) => {
      try {
        return [JSON.parse(row.payload) as AgentEvent];
      } catch {
        return [];
      }
    }),
    total: rows.length,
  };
}

// The problems found in each session, until its log says more. Reading a long session takes a while,
// and the map asks for the same ones at every part and step.
const foundIn = new WeakMap<Database, Map<string, Found>>();
type Found = { stamp: string; at: number; found: string[] };
function keptProblems(db: Database, sessionId: string, within: number): { stamp: string; kept?: Found } {
  const row = db
    .prepare('SELECT COUNT(*) AS n, MAX(rowid) AS last FROM agent_events WHERE session_id = ?')
    .get(sessionId) as Row | undefined;
  const stamp = `${row?.n ?? 0}|${row?.last ?? 0}`;
  const kept = foundIn.get(db)?.get(sessionId);
  return { stamp, ...(kept && (kept.stamp === stamp || Date.now() - kept.at < within) ? { kept } : {}) };
}
function problemSentences(db: Database, sessionId: string, events: () => AgentEvent[], within: number): string[] {
  const { stamp, kept } = keptProblems(db, sessionId, within);
  if (kept) return kept.found;
  const found = problemsOf({ sessionId, events: events() }).map((problem) => problem.sentence);
  const known = foundIn.get(db) ?? new Map<string, Found>();
  foundIn.set(db, known.set(sessionId, { stamp, at: Date.now(), found }));
  return found;
}
/** Whether a session's problems are known, as of at most `within` ms ago: its events need no reading. */
export const problemsKnown = (db: Database, sessionId: string, within = 0) =>
  !!keptProblems(db, sessionId, within).kept;

/** One session in a few facts; undefined when the database does not have it. */
export function pastSession(
  db: Database,
  sessionId: string,
  { events, problems = true, within = 0 }: { events?: () => AgentEvent[]; problems?: boolean; within?: number } = {},
): PastSession | undefined {
  const info = db
    .prepare('SELECT agent, title, started_at, last_event_at FROM agent_sessions WHERE id = ?')
    .get(sessionId) as Row | undefined;
  if (!info) return undefined;
  const prompts = (
    db
      .prepare("SELECT payload FROM agent_events WHERE session_id = ? AND kind = 'prompt' ORDER BY ts, id LIMIT ?")
      .all(sessionId, PROMPTS) as Row[]
  ).flatMap((row) => {
    try {
      const text = String(JSON.parse(row.payload).text ?? '').trim();
      return text ? [text] : [];
    } catch {
      return [];
    }
  });
  const request = prompts[0] ?? '';
  const edits = (
    db
      .prepare(
        'SELECT file, edits, added, removed FROM agent_touches WHERE session_id = ? ORDER BY edits DESC, last_ts DESC',
      )
      .all(sessionId) as Row[]
  ).map((row) => ({
    file: String(row.file),
    edits: Number(row.edits) || 0,
    added: Number(row.added) || 0,
    removed: Number(row.removed) || 0,
  }));
  const files = edits.map((one) => one.file);
  const steps = hasTable(db, 'agent_step_touches')
    ? (
        db
          .prepare(
            'SELECT step_id FROM agent_step_touches WHERE session_id = ? AND edits > 0 ORDER BY edits DESC, last_ts DESC',
          )
          .all(sessionId) as Row[]
      ).map((row) => String(row.step_id))
    : [];
  const failed = (
    db
      .prepare(
        "SELECT cmd, exit FROM agent_events WHERE session_id = ? AND kind = 'run' AND exit IS NOT NULL AND exit != 0 ORDER BY ts, id",
      )
      .all(sessionId) as Row[]
  ).map((row) => ({ cmd: String(row.cmd ?? ''), exit: Number(row.exit) }));
  let found: string[] = [];
  if (problems) {
    try {
      found = problemSentences(db, sessionId, events ?? (() => eventsOf(db, sessionId)), within);
    } catch {
      /* A session the detectors cannot read: no problems listed. */
    }
  }
  return {
    sessionId,
    agent: String(info.agent ?? ''),
    title: String(info.title ?? ''),
    ts: Number(info.last_event_at) || 0,
    startedAt: Number(info.started_at) || 0,
    request,
    prompts,
    files,
    edits,
    steps,
    failed,
    problems: found,
  };
}

/** Sessions that edited any of these files, newest first. */
export function sessionsForFiles(
  db: Database,
  files: string[],
  { limit = 3 }: { limit?: number } = {},
): { sessionId: string; agent: string; title: string; ts: number; files: string[] }[] {
  const list = [...new Set(files.filter(Boolean))];
  if (!list.length || !hasSessions(db) || !hasTable(db, 'agent_touches')) return [];
  const marks = list.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT t.session_id, MAX(t.last_ts) AS ts, GROUP_CONCAT(t.file, char(10)) AS files, s.agent, s.title
       FROM agent_touches t JOIN agent_sessions s ON s.id = t.session_id
       WHERE t.file IN (${marks}) GROUP BY t.session_id ORDER BY ts DESC LIMIT ?`,
    )
    .all(...list, limit) as Row[];
  return rows.map((row) => ({
    sessionId: String(row.session_id),
    agent: String(row.agent ?? ''),
    title: String(row.title ?? ''),
    ts: Number(row.ts) || 0,
    files: String(row.files ?? '')
      .split('\n')
      .filter(Boolean),
  }));
}

const COMMIT = /^[0-9a-f]{7,64}$/i;

/**
 * The agent session a commit came from (timeline/match.ts: a snapshot, an agent's trailer, or
 * its time and paths), with the session's first request; undefined when none or two match.
 */
export async function commitSession(
  root: string,
  sha: string,
  sessions: TimelineSession[],
  { snapshots, request }: { snapshots?: SnapshotBlobs; request?: (sessionId: string) => string } = {},
): Promise<{ sessionId: string; agent: string; rule: MatchRule; prompt: string } | undefined> {
  if (!COMMIT.test(sha) || !sessions.length) return undefined;
  const text = await git(root, [
    'log',
    '-1',
    '-z',
    '--diff-merges=first-parent',
    '-M',
    '--name-status',
    '--no-color',
    `--format=${LOG_FORMAT}`,
    sha,
    '--',
  ]).catch(() => '');
  const [commit] = parseLog(text);
  if (!commit) return undefined;
  await matchCommits(root, [commit], sessions, snapshots);
  const match = commit.match;
  if (!match) return undefined;
  const session = sessions.find((one) => one.id === match.session);
  return {
    sessionId: match.session,
    agent: String(match.agent),
    rule: match.rule,
    prompt: request?.(match.session) ?? session?.prompts[0]?.text ?? session?.title ?? '',
  };
}
