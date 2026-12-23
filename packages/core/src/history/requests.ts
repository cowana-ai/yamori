// The map's Yamori history requests, the same in every host (VS Code, the browser map host):
// a session's versions (from its review baseline, the last Accept), Accept, Reject and its
// undo, and Redo from here. Each answer is the versions view again, with a plain notice of
// what just happened. The host only opens terminals and diffs its own way.
import { sentencesOf } from '../agentwatch/detect/sentences.ts';
import { sessionView } from '../agentwatch/detect/view.ts';
import { needsYou } from '../agentwatch/needs.ts';
import type { AgentEvent, Sentence } from '../agentwatch/types.ts';
import { NEED_AI_CLI } from '../agentwatch/words.ts';
import engine from '../engine/engine.cjs';
import type { History, RejectResult } from './capture.ts';
import type { StepMap } from './evidence.ts';
import { type VersionsView, versionsView } from './view.ts';
import { HISTORY_WORDS_SCHEMA, historyWordsTask, parseHistoryWords } from './words.ts';

export interface HistoryHost {
  history: History;
  sessions(): { id: string; agent: string; title: string }[];
  events(sessionId: string): AgentEvent[];
  // What needs you in a session: the agent view's panel list (stages.needs). Absent: the
  // same detector over the session's log (needs.ts over sentencesOf).
  needs?(sessionId: string): Sentence[];
  map(): StepMap | undefined;
  // Opens a terminal in a folder with a command typed in (VS Code); absent, the notice says
  // which command to run there.
  terminal?(cwd: string, command: string, name: string): void;
  // The map's own AI CLI (the cheap model), for the version cards' words; absent: code's words.
  model?(prompt: string, schema: object): Promise<string>;
  // Posts a later answer (the cards again, once the model has worded them).
  post?(answer: HistoryAnswer): void;
  now?(): number;
}
export type HistoryAnswer = Partial<VersionsView> & {
  sessionId: string;
  error?: string;
  notice?: string;
  // The last Reject of this session, while it can be undone.
  rejected?: { restored: number; skipped: string[] };
  // The snapshot the review starts from, when it was accepted (short id).
  accepted?: string;
  // The project's branch at the Before snapshot, when its tip is that commit.
  branch?: string;
  // The model is wording the cards, or could not (note: there is no AI CLI to ask).
  wording?: { busy?: true; error?: string; note?: string };
  // Whether Redo starts the agent in a terminal (VS Code) or gives the command (browser).
  redoTerminal?: boolean;
};

const NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
};
const CLI: Record<string, string> = { claude: 'claude', codex: 'codex', cursor: 'cursor-agent' };
/** A POSIX shell word. */
export const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
const COMMIT = /^[0-9a-f]{40}$/;
const names = (files: string[]) => {
  const base = files.map((file) => file.split('/').pop() ?? file);
  if (base.length > 3) return `${base.slice(0, 3).join(', ')} and ${base.length - 3} more`;
  return base.length > 1 ? `${base.slice(0, -1).join(', ')} and ${base.at(-1)}` : (base[0] ?? '');
};

// Rejects that can still be undone, per history and session.
const rejects = new WeakMap<History, Map<string, RejectResult>>();
// Version cards already sent to the model in this run (answered or not: never asked twice),
// the sessions being worded now, and the last error per session.
const asked = new WeakMap<History, Set<string>>();
const wordingNow = new WeakMap<History, Map<string, string | undefined>>();

/** Answers one agentView/* history request, or returns undefined for anything else. */
export interface HistoryRequest {
  type?: string;
  sessionId?: unknown;
  commit?: unknown;
  reply?: unknown;
}

export async function historyRequest(
  value: HistoryRequest | undefined,
  host: HistoryHost,
): Promise<HistoryAnswer | undefined> {
  const kinds = [
    'agentView/versions',
    'agentView/historyAccept',
    'agentView/reject',
    'agentView/undoReject',
    'agentView/redo',
  ];
  const type = value?.type ?? '';
  if (!value || !kinds.includes(type) || typeof value.sessionId !== 'string') return undefined;
  const sessionId: string = value.sessionId;
  const commit = typeof value.commit === 'string' && COMMIT.test(value.commit) ? value.commit : undefined;
  const { history } = host;
  await history.open();
  const first = history.journal().find((snapshot) => snapshot.session === sessionId);
  const known = host.sessions().find((session) => session.id === sessionId);
  const agent = known?.agent ?? first?.agent;
  if (!agent || !first) return { sessionId, error: 'Yamori history has no snapshots of this session.' };
  const name = NAMES[agent] ?? agent;
  const mine = rejects.get(history) ?? new Map<string, RejectResult>();
  rejects.set(history, mine);
  let notice: string | undefined;
  try {
    if (type === 'agentView/historyAccept') {
      const last = (await history.chain(agent, sessionId)).at(-1);
      if (last) {
        await history.accept({ agent, session: sessionId, commit: last.commit });
        notice = `You accepted ${name}'s work as of ${last.commit.slice(0, 7)}. Changes after it will show here.`;
      }
    }
    if (type === 'agentView/reject') {
      const result = await history.reject({ agent, session: sessionId });
      if (result.undo) mine.set(sessionId, result);
      const one = (files: string[], it: string, them: string) => (files.length === 1 ? it : them);
      notice = result.restored.length
        ? `Put back ${names(result.restored)} as ${one(result.restored, 'it was', 'they were')} before ${name} changed ${one(result.restored, 'it', 'them')}.${result.skipped.length ? ` Left ${names(result.skipped)} as ${one(result.skipped, 'it is: it', 'they are: they')} changed after ${name}'s last turn.` : ''}`
        : result.skipped.length
          ? `Nothing was put back: ${names(result.skipped)} changed after ${name}'s last turn.`
          : `${name} changed no files here.`;
    }
    if (type === 'agentView/undoReject') {
      const result = mine.get(sessionId);
      if (result) {
        const undone = await history.undoReject(result);
        mine.delete(sessionId);
        notice = `${names(undone.restored) || 'Nothing'} ${undone.restored.length === 1 ? 'is' : 'are'} back as ${name} left ${undone.restored.length === 1 ? 'it' : 'them'}.${undone.skipped.length ? ` Left ${names(undone.skipped)} as ${undone.skipped.length === 1 ? 'it is' : 'they are'}: changed since.` : ''}`;
      }
    }
    if (type === 'agentView/redo' && commit) {
      const at = new Date(host.now?.() ?? Date.now());
      const stamp = `${at.getFullYear()}${String(at.getMonth() + 1).padStart(2, '0')}${String(at.getDate()).padStart(2, '0')}-${String(at.getHours()).padStart(2, '0')}${String(at.getMinutes()).padStart(2, '0')}${String(at.getSeconds()).padStart(2, '0')}`;
      const copy = await history.redo({ commit, slug: `${agent}-${commit.slice(0, 7)}-${stamp}` });
      const reply =
        typeof value.reply === 'string' && value.reply.trim()
          ? value.reply.trim().slice(0, 4000)
          : 'Redo this from here.';
      const command = `${CLI[agent] ?? agent} ${shellQuote(reply)}`;
      const limits =
        'This copy shares git hooks, settings and the stash with your folder; dependencies are not copied, and it is not a security boundary.';
      if (host.terminal) {
        host.terminal(copy.path, command, `Redo · ${name} from ${commit.slice(0, 7)}`);
        notice = `A copy at ${commit.slice(0, 7)} is in ${copy.path}${copy.copied.length ? ` (with ${names(copy.copied)})` : ''}. ${name} is starting there in a terminal. Your folder is untouched. ${limits}`;
      } else
        notice = `A copy at ${commit.slice(0, 7)} is in ${copy.path}${copy.copied.length ? ` (with ${names(copy.copied)})` : ''}. Your folder is untouched. In a terminal there, run: ${command}  ${limits}`;
    }
  } catch (error) {
    notice = `That didn't work: ${(error as Error).message.split('\n')[0]}`;
  }
  const map = host.map();
  if (!map)
    return {
      sessionId,
      error: 'Map this project first: versions follow the map’s steps.',
      ...(notice ? { notice } : {}),
    };
  const chain = await history.chain(agent, sessionId);
  const events = host
    .sessions()
    .slice(0, 6)
    .flatMap((session) => host.events(session.id));
  const cache = history.wording();
  const needs =
    host.needs?.(sessionId) ??
    needsYou(
      sentencesOf(
        sessionView(
          sessionId,
          events.filter((event) => event.sessionId.split('~')[0] === sessionId),
        ),
      ),
    );
  const { words, ...view } = await versionsView({
    session: { id: sessionId, agent, title: known?.title ?? '' },
    chain,
    events,
    source: history,
    map,
    wording: cache,
    needs,
  });
  // The cards' words: one model call for the cards not worded yet, then the view again.
  const sent = asked.get(history) ?? new Set<string>();
  asked.set(history, sent);
  const now = wordingNow.get(history) ?? new Map<string, string | undefined>();
  wordingNow.set(history, now);
  const task = words && host.model ? historyWordsTask(words, (key) => cache.has(key) || sent.has(key)) : undefined;
  if (task && host.model && !now.has(sessionId)) {
    for (const key of task.keys) sent.add(key);
    now.set(sessionId, undefined);
    now.delete(`${sessionId}:error`);
    const model = host.model;
    // Asked once this answer is out, so the worded view always arrives after it.
    setTimeout(async () => {
      let error: string | undefined;
      try {
        const got = parseHistoryWords(await model(task.prompt, HISTORY_WORDS_SCHEMA), task);
        if (!got) error = 'the answer was not readable';
        else if (Object.keys(got).length) history.saveWords(got);
      } catch (failure) {
        const said = (failure as Error).message;
        error = engine.isSetupProblem(said)
          ? NEED_AI_CLI
          : said.split('\n')[0]?.slice(0, 160) || 'the model did not answer';
      }
      now.delete(sessionId);
      if (error) now.set(`${sessionId}:error`, error);
      const again = await historyRequest({ type: 'agentView/versions', sessionId }, host).catch(() => undefined);
      if (again) host.post?.(again);
    }, 0);
  }
  const rejected = mine.get(sessionId);
  const baseline = chain[0];
  const branch = await history.branchAt(first.base);
  const error = now.get(`${sessionId}:error`);
  return {
    sessionId,
    ...view,
    ...(baseline && baseline.commit !== first.commit ? { accepted: baseline.commit.slice(0, 7) } : {}),
    ...(branch && baseline?.commit === first.commit ? { branch } : {}),
    redoTerminal: !!host.terminal,
    ...(now.has(sessionId)
      ? { wording: { busy: true as const } }
      : error === NEED_AI_CLI
        ? { wording: { note: NEED_AI_CLI } }
        : error
          ? { wording: { error } }
          : {}),
    ...(notice ? { notice } : {}),
    ...(rejected ? { rejected: { restored: rejected.restored.length, skipped: rejected.skipped } } : {}),
  };
}
