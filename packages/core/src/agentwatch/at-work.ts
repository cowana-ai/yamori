// Who works in a checkout and how it stands, for the line of features above the map: one agent and
// one of four states, decided here so every host says the same. Orca's word counts first for an
// agent open there (orca.ts); else the agent's own log says. No model, and nothing is written.
import fs from 'node:fs';
import type { Database } from '../stages/sqlite.ts';
import type { OrcaAgent } from './orca.ts';

// waiting: it asked something and has no answer yet. failed: it stopped, and its last test run
// failed. While it works a failing test is part of the work, so that reads "working".
export type Standing = 'waiting' | 'working' | 'failed' | 'done';
export interface AtWork {
  agent: string;
  state: Standing;
}
export interface WorkSession {
  id: string;
  agent: string;
  // live, idle or done, as the agent watch keeps it (service.ts).
  state?: string;
  logPath?: string;
  // When it went on in another checkout: how its work here stood then.
  until?: number;
}

// The end of a log is enough to see whether its last question was answered.
const TAIL = 512 * 1024;
// The calls that stop an agent until a person answers.
const ASKS = /^(AskUserQuestion|ExitPlanMode|request_user_input)$/;
const RANK: Record<Standing, number> = { waiting: 0, working: 1, failed: 2, done: 3 };

const ASKED = new Map<string, { size: number; mtime: number; open: boolean }>();
/** Whether the log ends on a question to the person that nobody has answered (Claude Code, Codex). */
export function asksYou(logPath: string | undefined): boolean {
  if (!logPath) return false;
  try {
    const { size, mtimeMs: mtime } = fs.statSync(logPath);
    const known = ASKED.get(logPath);
    if (known?.size === size && known.mtime === mtime) return known.open;
    const buffer = Buffer.alloc(Math.min(size, TAIL));
    const handle = fs.openSync(logPath, 'r');
    try {
      fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
    } finally {
      fs.closeSync(handle);
    }
    const open = questionOpen(buffer.toString('utf8').split('\n'));
    if (ASKED.size > 200) ASKED.clear();
    ASKED.set(logPath, { size, mtime, open });
    return open;
  } catch {
    return false;
  }
}
function questionOpen(lines: string[]): boolean {
  const open = new Set<string>();
  for (const line of lines) {
    if (!/tool_use|tool_result|function_call|"user"|user_message/.test(line)) continue;
    let row: { type?: string; message?: { content?: unknown }; payload?: Record<string, unknown> };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    // Codex: a call and its output, by call id.
    const { payload } = row;
    if (payload?.type === 'function_call' && ASKS.test(String(payload.name))) open.add(String(payload.call_id));
    else if (payload?.type === 'function_call_output') open.delete(String(payload.call_id));
    else if (payload?.type === 'user_message') open.clear();
    // Claude Code: a tool use and its result; words from the person answer it too.
    const content = row.message?.content;
    if (row.type === 'user' && typeof content === 'string') open.clear();
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'tool_use' && ASKS.test(String(part.name))) open.add(String(part.id));
      else if (part?.type === 'tool_result') open.delete(String(part.tool_use_id));
      else if (part?.type === 'text' && row.type === 'user') open.clear();
    }
  }
  return open.size > 0;
}

/** Whether the last test run in a session's log failed. */
function testsFailed(db: Database | undefined, sessionId: string, until: number): boolean {
  try {
    const last = db
      ?.prepare(
        'SELECT exit FROM agent_events WHERE session_id = ? AND is_test = 1 AND exit IS NOT NULL AND ts < ? ORDER BY ts DESC, seq DESC LIMIT 1',
      )
      .get(sessionId, until) as { exit: number } | undefined;
    return !!last && Number(last.exit) !== 0;
  } catch {
    return false;
  }
}

const inLog = (session: WorkSession): Standing =>
  asksYou(session.logPath)
    ? 'waiting'
    : // Quiet for a while in the middle of its turn (a long command) is still at work.
      session.state === 'live' || session.state === 'idle'
      ? 'working'
      : 'done';

/** The agent to name for a checkout, from its sessions (newest first) and Orca's open agents. */
export function atWork(
  sessions: WorkSession[],
  { orca = [], db }: { orca?: OrcaAgent[]; db?: Database | undefined } = {},
): AtWork | undefined {
  const inOrca = orca.map((one): AtWork => {
    const session = sessions.find((item) => item.agent === one.agent);
    // Its terminal is closed: whatever it was doing, it is over. Stopped by you: it waits for you.
    const state: Standing =
      !one.live || one.state === 'done'
        ? 'done'
        : one.state === 'waiting' || one.state === 'stopped'
          ? 'waiting'
          : one.state === 'working'
            ? 'working'
            : session
              ? inLog(session)
              : 'done';
    return { agent: one.agent, state };
  });
  const [latest] = sessions;
  const all = [
    ...inOrca,
    ...(latest && !orca.some((one) => one.agent === latest.agent)
      ? [{ agent: latest.agent, state: inLog(latest) }]
      : []),
  ];
  const first = all.sort((a, b) => RANK[a.state] - RANK[b.state])[0];
  if (first?.state !== 'done') return first;
  const own = sessions.find((session) => session.agent === first.agent);
  return own && testsFailed(db, own.id, own.until ?? Number.MAX_SAFE_INTEGER) ? { ...first, state: 'failed' } : first;
}
