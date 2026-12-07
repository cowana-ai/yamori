// What the bins map shows of the agents (the agent view): the recent sessions, each one's
// moves (for its gecko and the replay), the files they changed, what Yamori says, and the
// last test run. Built from the store: no fs, no model.

import { runPassed } from './detect/view.ts';
import { testTargets } from './parsers/commands.ts';
import type { AgentWatch } from './service.ts';
import type { Agent, AgentEvent, Sentence } from './types.ts';

// A move: what the gecko shows at a moment. done: it said it was finished, and a test run
// after its last change passed.
export interface Move {
  ts: number;
  kind: 'read' | 'edit' | 'test' | 'run' | 'say' | 'done';
  file?: string;
  label: string;
  failed?: boolean;
  // A helper (subagent) made it.
  sub?: boolean;
}

export interface AgentScreen {
  from: number;
  to: number;
  sessions: { id: string; agent: Agent; title: string; startedAt: number; lastEventAt: number; state: string }[];
  moves: Record<string, Move[]>;
  // Each file a session changed: when it first did, that change's log line, and a few
  // -/+ lines of what the session changed in it (the model reads them).
  changed: { sessionId: string; file: string; ts: number; eventId: string; log: LogRef; diff: string[] }[];
  // What you asked each session, in order.
  requests: Record<string, { ts: number; text: string; eventId: string; log: LogRef }[]>;
  sentences: Sentence[];
  lastTest?: { ts: number; cmd: string; passed: boolean; result: string; afterLastChange: boolean };
  // What the person accepted: routine changes up to a time, per session; single sentences.
  accepted: { sessions: Record<string, number>; sentences: string[] };
}

export interface Accepted {
  sessions?: Record<string, number>;
  sentences?: string[];
}

type LogRef = { file: string; line: number };
// Requests kept per session (the first few and the latest), and diff lines per file.
const MAX_REQUESTS = 40;
const DIFF_LINES = 16;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Sessions this long before the newest one still count as the same stretch of work.
export const WINDOW_MS = 12 * 3600_000;
const MAX_SESSIONS = 6;
const MAX_MOVES = 300;
const base = (file: string) => file.split('/').pop() ?? file;
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Shell reads (Codex reads files through the shell): `sed -n '1,40p' a.ts`, `cat a.ts`, `rg x src`.
const SHELL_READ =
  /^(?:sed\s+-n\s+(?:'[^']*'|"[^"]*"|\S+)|cat|head(?:\s+-n\s*\d+)?|tail(?:\s+-n\s*\d+)?|nl(?:\s+-\w+)*|bat)\s+([\w./-]+)\s*$/;
const SHELL_SEARCH = /^(?:rg|grep)\b/;

function testLabel(cmd: string): string {
  const target = testTargets(cmd)[0];
  const word = target
    ?.replace(/::.*$/, '')
    .split('/')
    .pop()
    ?.replace(/\.(?:test|spec)?\.?\w+$/, '')
    .replace(/^test_|_test$|\.test$/, '');
  return word && /\w/.test(word) ? `Running the ${word} tests` : 'Running the tests';
}

function moveOf(event: AgentEvent, lastChange: number, passedAfter: (ts: number) => boolean): Move | undefined {
  const sub = event.id.includes('~') ? { sub: true } : {};
  if (event.kind === 'read')
    return event.file
      ? { ts: event.ts, kind: 'read', file: event.file, label: `Reading ${base(event.file)}`, ...sub }
      : { ts: event.ts, kind: 'read', label: `Searching for “${short(event.query ?? '', 40)}”`, ...sub };
  if (event.kind === 'edit' && event.file)
    return { ts: event.ts, kind: 'edit', file: event.file, label: `Changing ${base(event.file)}`, ...sub };
  if (event.kind === 'run') {
    const cmd = (event.cmd ?? '').split('\n')[0]?.trim() ?? '';
    const failed = event.exit !== undefined && (event.exit !== 0 || runPassed(event) === false);
    if (event.isTest)
      return { ts: event.ts, kind: 'test', label: testLabel(cmd), ...(failed ? { failed } : {}), ...sub };
    const read = SHELL_READ.exec(cmd)?.[1];
    if (read)
      return { ts: event.ts, kind: 'read', file: read.replace(/^\.\//, ''), label: `Reading ${base(read)}`, ...sub };
    if (SHELL_SEARCH.test(cmd)) return { ts: event.ts, kind: 'read', label: 'Searching the code', ...sub };
    return { ts: event.ts, kind: 'run', label: `Running ${short(cmd, 40)}`, ...(failed ? { failed } : {}), ...sub };
  }
  if (event.kind === 'claim') {
    const says = event.flags?.some((flag) => flag === 'tests_pass' || flag === 'done' || flag === 'fixed');
    if (says && event.ts >= lastChange && passedAfter(lastChange))
      return { ts: event.ts, kind: 'done', label: 'Finished. Tests passed', ...sub };
    return { ts: event.ts, kind: 'say', label: '', ...sub };
  }
  return undefined;
}

/** The agent view's data for the repo: the newest stretch of work (12 hours, 6 sessions). */
export function agentScreen(
  watch: Pick<AgentWatch, 'sessions' | 'events' | 'sentences'>,
  accepted: Accepted = {},
): AgentScreen {
  const all = watch.sessions().filter((session) => session.eventCount > 0);
  const newest = Math.max(0, ...all.map((session) => session.lastEventAt));
  const sessions = all.filter((session) => session.lastEventAt >= newest - WINDOW_MS).slice(0, MAX_SESSIONS);
  const moves: Record<string, Move[]> = {};
  const changed: AgentScreen['changed'] = [];
  const requests: AgentScreen['requests'] = {};
  let lastTest: AgentScreen['lastTest'];
  let lastChange = 0;
  for (const session of sessions) {
    const events = watch.events(session.id, { limit: 1_000_000 });
    const edits = events.filter((event) => event.kind === 'edit' && event.file);
    const tests = events.filter((event) => event.kind === 'run' && event.isTest);
    const own = Math.max(0, ...edits.map((event) => event.ts));
    lastChange = Math.max(lastChange, own);
    const passedAfter = (ts: number) => {
      const run = tests.filter((event) => event.ts >= ts).at(-1);
      return !!run && runPassed(run) === true;
    };
    moves[session.id] = events
      .map((event) => moveOf(event, own, passedAfter))
      .filter((move): move is Move => !!move)
      .slice(-MAX_MOVES);
    const seen = new Set<string>();
    for (const edit of edits)
      if (!seen.has(edit.file as string)) {
        seen.add(edit.file as string);
        const diff = edits
          .filter((other) => other.file === edit.file)
          .flatMap((other) =>
            (other.hunks ?? []).flatMap((hunk) => [
              ...hunk.removed.map((line) => `-${line}`),
              ...hunk.added.map((line) => `+${line}`),
            ]),
          )
          .filter((line) => line.trim().length > 1)
          .slice(0, DIFF_LINES)
          .map((line) => clip(line, 160));
        changed.push({
          sessionId: session.id,
          file: edit.file as string,
          ts: edit.ts,
          eventId: edit.id,
          log: edit.logRef,
          diff,
        });
      }
    const asked = events.filter((event) => event.kind === 'prompt' && !event.id.includes('~') && event.text?.trim());
    requests[session.id] = (
      asked.length > MAX_REQUESTS ? [...asked.slice(0, 5), ...asked.slice(-(MAX_REQUESTS - 5))] : asked
    ).map((event) => ({
      ts: event.ts,
      text: clip((event.text ?? '').trim(), 400),
      eventId: event.id,
      log: event.logRef,
    }));
    const run = tests.at(-1);
    if (run && run.exit !== undefined && (!lastTest || run.ts > lastTest.ts)) {
      const passed = runPassed(run) === true;
      const tail = run.outputTail ?? '';
      const count = /(\d+) passed|# pass (\d+)|(\d+) passing|Tests:\s+(\d+) passed/.exec(tail);
      const n = count?.slice(1).find(Boolean);
      lastTest = {
        ts: run.ts,
        cmd: (run.cmd ?? '').split('\n')[0] ?? '',
        passed,
        result: passed ? (n ? `all ${n} tests passed` : 'the tests passed') : 'the tests failed',
        afterLastChange: false,
      };
    }
  }
  if (lastTest) lastTest.afterLastChange = lastTest.ts >= lastChange;
  const ids = new Set(sessions.map((session) => session.id));
  return {
    from: Math.min(...sessions.map((session) => session.startedAt || session.lastEventAt), newest),
    to: newest,
    sessions: sessions.map(({ id, agent, title, startedAt, lastEventAt, state }) => ({
      id,
      agent,
      title: short(title, 120),
      startedAt,
      lastEventAt,
      state,
    })),
    moves,
    changed,
    requests,
    sentences: watch.sentences().filter((sentence) => ids.has(sentence.sessionId)),
    ...(lastTest ? { lastTest } : {}),
    accepted: { sessions: { ...(accepted.sessions ?? {}) }, sentences: [...(accepted.sentences ?? [])] },
  };
}
