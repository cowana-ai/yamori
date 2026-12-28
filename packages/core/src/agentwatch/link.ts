// One project folder's agents on its map, the same in every host: VS Code (the extension's
// agentwatch/index.js) and the browser map (scripts/map-host.mjs). It shows the agent view
// (what the folder's agent logs say, the problems in them, Yamori history's versions), answers
// the map's agentView/* requests, and runs the timeline (from git alone when no logs are read).
// A host says only what it does its own way (copy, open a diff, open a terminal, type into a
// live agent) and where it keeps what you accepted. Everything else is here, so
// the two hosts cannot drift apart.
import { History } from '../history/capture.ts';
import type { StepMap } from '../history/evidence.ts';
import { versionBoundaries } from '../history/evidence.ts';
import { historyRequest } from '../history/requests.ts';
import { problemRequest, screenProblems } from '../problems/screen.ts';
import type { Concern } from '../problems/settle.ts';
import { settleWith, settleWithModel } from '../problems/settle.ts';
import { AgentRules } from '../rules/files.ts';
import { rulesRequest } from '../rules/requests.ts';
import { turn } from '../stages/turns.ts';
import { Timeline, timelineRequest } from '../timeline/index.ts';
import type { TimelinePost } from '../timeline/requests.ts';
import { createOrca, type Orca } from './orca.ts';
import { commitSession, hasSessions, pastSession, problemsKnown } from './past.ts';
import { hasCursorLogs } from './paths.ts';
import { type Accepted, agentScreen } from './screen.ts';
import type { AgentWatch, AgentWatchEvent } from './service.ts';
import { sessionsAt, syncStepTouches } from './step-touches.ts';
import { MARK_END, MARK_START } from './text-index.ts';
import type { AgentEvent } from './types.ts';
import { worktreeView } from './worktree-view.ts';

// The stages controller's agent side (stages/controller.ts): where the answers go.
export interface MapChannel {
  agents(entry: any, data: any): void;
  stepMap?(entry: any): StepMap | undefined;
  needs?(entry: any, sessionId: string): any[];
  askModel?(entry: any, prompt: string, schema: object): Promise<string>;
  agentVersions?(entry: any, answer: any): void;
  agentDiff?(entry: any, value: { a: string; b: string; text: string }): void;
  timelinePost?(entry: any, type: TimelinePost, payload: Record<string, unknown>): void;
  rulesPost?(entry: any, payload: any): void;
  problemAnswer?(entry: any, payload: any): void;
  // Past sessions: a search's hits (map/sessions), reading progress (map/sessionIndex), the
  // sessions at a place (map/pastSessions) and a commit's session (map/commitSession).
  sessionsPost?(entry: any, type: SessionPost, payload: Record<string, unknown>): void;
  // The map's version (the stage db's rev): the steps sessions touched follow it.
  mapRev?(entry: any): number;
}
export type SessionPost =
  | 'sessions'
  | 'sessionIndex'
  | 'pastSessions'
  | 'commitSession'
  | 'agentSessions'
  | 'worktrees'
  | 'worktreeReview'
  | 'worktreeThread';
const SESSION_TYPES = [
  'map/sessions',
  'map/sessionIndex',
  'map/pastSessions',
  'map/commitSession',
  'map/agentSessions',
];
// The repo's worktrees on the map (worktree-view.ts): the list, one's review, words sent back.
const WORKTREE_TYPES = ['map/worktrees', 'map/worktreeReview', 'map/worktreeThread'];
const NO_RECORD = 'No record of this session on this computer.';

type Watch = Pick<AgentWatch, 'sessions' | 'events' | 'sentences'> &
  Partial<Pick<AgentWatch, 'recheck' | 'searchSessions' | 'indexProgress' | 'database'>> & {
    onEvent?(listener: (event: AgentWatchEvent) => void): { dispose(): void };
  };

// Core's own by default; a host's tests swap them.
export interface LinkDeps {
  screen: (watch: Watch, accepted: Accepted) => any;
  problems: (ctx: any) => Promise<any[]>;
  problemRequest: (value: any, host: any) => Promise<any>;
  rulesRequest: (value: any, host: any) => Promise<any>;
  rulesFor: (root: string, trusted: () => boolean) => any;
  historyRequest: (value: any, host: any) => Promise<any>;
  timelineRequest: (value: any, host: any) => Promise<unknown>;
  makeTimeline: (root: string, options: any) => any;
  boundaries: (store: any, map: StepMap | undefined, events: (id: string) => any[]) => any;
  openHistory: (root: string) => History;
  settle: { settleWith: typeof settleWith; settleWithModel: typeof settleWithModel };
}
const DEPS: LinkDeps = {
  screen: (watch, accepted) => agentScreen(watch, accepted),
  problems: (ctx) => screenProblems(ctx),
  problemRequest: (value, host) => problemRequest(value, host),
  rulesRequest: (value, host) => rulesRequest(value, host),
  rulesFor: (root, trusted) => new AgentRules(root, { trusted }),
  historyRequest: (value, host) => historyRequest(value, host),
  timelineRequest: (value, host) => timelineRequest(value, host),
  makeTimeline: (root, options) => new Timeline(root, options),
  boundaries: (store, map, events) => versionBoundaries(store, map, events),
  openHistory: (root) => new History(root),
  settle: { settleWith, settleWithModel },
};

export interface LinkHost {
  root: string;
  // The map's project entry for this folder; undefined while there is no map.
  entry(): unknown | Promise<unknown>;
  map?: MapChannel;
  // The folder's agent logs and Yamori history, while they are read (absent: git alone).
  watch?: Watch;
  history?: History;
  // Restricted Mode (VS Code): nothing is sent or written. Default: trusted.
  trusted?(): boolean;
  // What you accepted on the map (routine changes up to a time, single items). Default: kept
  // for this run only.
  accepted?: { get(): Accepted; set(value: Accepted): unknown };
  // Copy: the page copies by itself; a host may copy too and say so (VS Code).
  copy?(text: string, kind?: string): unknown;
  // Two versions' full diff: a host may open it its own way (VS Code's multi-file diff);
  // absent, the whole diff goes to the map.
  openDiff?(history: History, a: string, b: string): Promise<void>;
  // A terminal in a folder with a command typed in (VS Code); absent, the answer says the command.
  terminal?(cwd: string, command: string, name: string): void;
  // The agent session the host can type into while it runs (Yamori's own terminal).
  live?: { id(entry: any): string | undefined; type(entry: any, text: string): Promise<boolean> };
  // Orca's live agent states for the worktrees (orca.ts); by default its command on this computer.
  orca?: Orca;
  // The agent's CLI: a path, { path }, or undefined when it is not installed.
  cli?(agent: string): Promise<string | { path?: string } | undefined>;
  log?(message: string): void;
  now?(): number;
  deps?: Partial<LinkDeps>;
  // Past sessions are read in the background (yamori.agentWatch.indexHistory); default on.
  indexHistory?: boolean;
}

const COMMIT = /^[0-9a-f]{40}$/;
const PROBLEM_TYPES = [
  'agentView/problemSend',
  'agentView/problemDismiss',
  'agentView/problemKeep',
  'agentView/problemUnkeep',
];
const CHANGES_FILES = ['agentView/historyAccept', 'agentView/reject', 'agentView/undoReject'];
// The panel is posted at most 4 times a second.
const POST_MS = 250;
const ALL = 1_000_000;
// Events read in one go for a list nobody waits for.
const PAGE = 1000;
// How long a count of a session's problems stands in that list.
const COUNTED_MS = 60_000;
// One line: a newline would send the first part on its own.
const flat = (text: string) =>
  String(text)
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
const failed = (error: any) => `That didn’t work: ${String(error?.message ?? error).split('\n')[0]}`;

export function agentLink(host: LinkHost) {
  const deps: LinkDeps = { ...DEPS, ...host.deps };
  const { root, watch, history, map } = host;
  const now = () => (host.now ? host.now() : Date.now());
  const trusted = () => host.trusted?.() !== false;
  const report = (error: any) => host.log?.(`Yamori agent logs: ${error?.message ?? error}`);
  const events = (id: string) => watch?.events(id, { limit: ALL }) ?? [];
  // A long session's events a page at a time: what comes in meanwhile is answered.
  const eventsInTurns = async (id: string) => {
    const all: AgentEvent[] = [];
    for (;;) {
      const page = watch?.events(id, { from: all.length, limit: PAGE }) ?? [];
      all.push(...page);
      await turn();
      if (page.length < PAGE) return all;
    }
  };
  const model = (entry: any) =>
    map?.askModel ? { model: (prompt: string, schema: object) => map.askModel!(entry, prompt, schema) } : {};
  let kept: Accepted = { sessions: {}, sentences: [] };
  const acceptedNow = (): Accepted => (host.accepted ? host.accepted.get() : kept) || {};
  // Yamori history for the timeline's words, disk use and Delete, even with no logs read.
  let opened: History | undefined;
  const store = () => {
    if (history) return history;
    opened ??= deps.openHistory(root);
    return opened;
  };
  const problemCache = new Map();
  const worktrees = worktreeView({
    root,
    trusted,
    now,
    sessions: () => watch?.sessions() ?? [],
    database: () => watch?.database?.(),
    orca: host.orca ?? createOrca(),
  });
  let timer: ReturnType<typeof setTimeout> | undefined,
    swept = false,
    stopped = false,
    timeline: any;
  // Reading past sessions: its progress goes to the map's settings as it moves.
  const indexState = () => ({
    ...(watch?.indexProgress?.() ?? { done: 0, total: 0 }),
    enabled: !!watch && host.indexHistory !== false,
    cursor: hasCursorLogs(),
  });
  // The stage the session just read worked in most (its edited files' steps on the map), so
  // Yamori's gecko reads there.
  const placeOfSession = (entry: any, sessionId?: string) => {
    const db = sessionId ? watch?.database?.() : undefined;
    const stepMap = db ? map?.stepMap?.(entry) : undefined;
    if (!db || !stepMap || !sessionId) return undefined;
    const count = new Map<string, { part: string; stage: string; edits: number }>();
    try {
      for (const row of db
        .prepare('SELECT file, edits FROM agent_touches WHERE session_id = ? ORDER BY edits DESC LIMIT 20')
        .all(sessionId) as { file: string; edits: number }[])
        for (const step of stepMap.steps(row.file)) {
          const key = `${step.part}/${step.stage}`;
          const was = count.get(key) ?? { part: step.part, stage: step.stage, edits: 0 };
          count.set(key, { ...was, edits: was.edits + Number(row.edits) });
        }
    } catch {
      return undefined;
    }
    const best = [...count.values()].sort((a, b) => b.edits - a.edits)[0];
    return best ? { part: best.part, stage: best.stage } : undefined;
  };
  const indexing = watch?.onEvent?.((event) => {
    if (event.type !== 'index' || stopped || !map?.sessionsPost) return;
    void (async () => {
      const entry = await host.entry();
      if (!entry) return;
      const place = placeOfSession(entry, event.sessionId);
      map.sessionsPost?.(entry, 'sessionIndex', {
        req: 0,
        ...indexState(),
        done: event.done,
        total: event.total,
        ...(place ?? {}),
      });
    })().catch(report);
  });

  // The agent view now: what the logs say, the problems, how many snapshots each session has.
  async function show() {
    // No logs read: nothing to show (stop() clears what was shown).
    if (!watch || !map) return;
    const entry = await host.entry();
    if (!entry) return;
    // Retention: once per run of this watch (and at most once a day per project, core keeps the date).
    if (history?.maybeGc && !swept) {
      swept = true;
      void history.maybeGc({ boundaries: deps.boundaries(history, map.stepMap?.(entry), events) }).catch(report);
    }
    const data = deps.screen(watch, acceptedNow());
    if (data.sessions?.length)
      data.problems = await (async () => deps.problems(problemHost(entry)))().catch((error) => {
        report(error);
        return [];
      });
    if (history && data.sessions?.length) {
      await history.open().catch(() => {});
      data.history = {} as Record<string, number>;
      for (const snapshot of history.journal())
        data.history[snapshot.session] = (data.history[snapshot.session] || 0) + 1;
    }
    if (!stopped) map.agents(entry, data);
  }
  function post() {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => void show().catch(report), POST_MS);
    timer.unref?.();
  }
  async function accept(sessions: unknown[], at: number, sentence?: unknown) {
    const mine = { sessions: {}, sentences: [], ...acceptedNow() } as Required<Accepted>;
    mine.sessions = { ...mine.sessions };
    for (const id of sessions) if (typeof id === 'string') mine.sessions[id] = at;
    if (typeof sentence === 'string' && !mine.sentences.includes(sentence))
      mine.sentences = [...mine.sentences, sentence];
    if (host.accepted) await host.accepted.set(mine);
    else kept = mine;
  }

  // Yamori history's requests (versions, Accept, Reject and its undo, Redo): core answers with the
  // versions view; a Redo's agent starts in the host's terminal, else the answer says the command.
  const historyHost = (entry: any) => ({
    history: history!,
    sessions: () => watch!.sessions(),
    events,
    map: () => map?.stepMap?.(entry),
    ...(map?.needs ? { needs: (id: string) => map.needs!(entry, id) } : {}),
    ...model(entry),
    post: (answer: any) => map?.agentVersions?.(entry, answer),
    ...(host.terminal ? { terminal: host.terminal } : {}),
    now,
  });
  // Send and Dismiss (problems/screen.ts): the live session the host types into, else the
  // session resumed by id in a terminal, else Redo's separate copy; never unasked.
  const problemHost = (entry: any) => {
    const stepMap = map?.stepMap?.(entry);
    return {
      root,
      watch: watch!,
      ...(history ? { history } : {}),
      ...(stepMap ? { map: stepMap } : {}),
      rules: deps.rulesFor(root, trusted),
      cache: problemCache,
      now,
      reach: {
        live: (id: string) => !!id && host.live?.id(entry) === id,
        typeInto: async (_id: string, text: string) => !!host.live && (await host.live.type(entry, flat(text))),
        cli: async (agent: string) => {
          const found = await host.cli?.(agent);
          return typeof found === 'string' ? found : found?.path;
        },
        terminal: !!host.terminal,
      },
      ...(host.terminal ? { terminal: host.terminal } : {}),
      ...(history
        ? {
            redo: async (sessionId: string, commit: string, reply: string) =>
              (await deps.historyRequest({ type: 'agentView/redo', sessionId, commit, reply }, historyHost(entry)))
                ?.notice || '',
          }
        : {}),
      // The suggested rule's words: the map's own AI CLI (cheap model), then the panel again.
      ...model(entry),
      changed: () => post(),
      // Concerns the latest commits may have settled: the map's AI CLI checks them, and Yamori
      // checks the cited commit and line.
      settle: (concerns: Concern[]) => {
        if (!map?.askModel || !trusted()) return;
        const ask = (concern: Concern, commits: any) =>
          deps.settle.settleWithModel((prompt, schema) => map.askModel!(entry, prompt, schema), concern, commits);
        void deps.settle.settleWith({ root, now }, concerns, ask, () => post()).catch(report);
      },
    };
  };
  // The timeline: this folder's commits, with its agent sessions and Yamori history when read.
  const timelineOf = (entry: any) => {
    timeline ??= deps.makeTimeline(root, {
      ...(watch ? { sessions: { sessions: () => watch.sessions(), events } } : {}),
      history: store(),
      map: () => map?.stepMap?.(entry),
      wording: store().wording(),
      now,
    });
    return timeline;
  };

  // Past sessions (agentwatch/text-index.ts, step-touches.ts, past.ts): read from the agent
  // tables, nothing sent anywhere.
  async function sessionsRequest(type: string, value: any, entry: any) {
    const reply = (kind: SessionPost, payload: Record<string, unknown>) =>
      map?.sessionsPost?.(entry, kind, { req: Number(value.req) || 0, ...payload });
    if (type === 'map/sessionIndex') return reply('sessionIndex', indexState());
    // One agent's sessions in this folder, newest first (its card in the map).
    if (type === 'map/agentSessions') {
      const agent = String(value.agent ?? '');
      const all = (watch?.sessions() ?? [])
        .filter((session) => session.agent === agent)
        .sort((a, b) => b.lastEventAt - a.lastEventAt);
      const sessions = all.slice(0, 8).map(({ id, title, startedAt, lastEventAt, state, edits }) => ({
        id,
        title,
        startedAt,
        lastEventAt,
        state,
        edits,
      }));
      return reply('agentSessions', { agent, total: all.length, sessions, reading: !!watch });
    }
    if (type === 'map/sessions') {
      const q = String(value.q ?? '').slice(0, 200);
      const hits = q.trim().length >= 3 ? (watch?.searchSessions?.(q, { limit: 20 }) ?? []) : [];
      return reply('sessions', { q, hits, marks: [MARK_START, MARK_END] });
    }
    const db = watch?.database?.();
    if (type === 'map/pastSessions') {
      const part = String(value.part ?? '');
      const place = {
        part,
        ...(value.stage ? { stage: String(value.stage) } : {}),
        ...(value.step !== undefined && value.step !== null && value.step !== '' ? { step: String(value.step) } : {}),
      };
      if (!db || !part || !hasSessions(db)) return reply('pastSessions', { ...place, sessions: [] });
      const stepMap = map?.stepMap?.(entry);
      if (stepMap) syncStepTouches(db, stepMap, Number(map?.mapRev?.(entry)) || 0);
      const sessions = [];
      for (const touch of sessionsAt(db, place, { limit: 20 })) {
        await turn();
        const id = touch.sessionId;
        // A session still going grows all the time: this list only counts its problems, now and then.
        const read = problemsKnown(db, id, COUNTED_MS) ? [] : await eventsInTurns(id);
        const one = pastSession(db, id, { events: () => read, within: COUNTED_MS });
        if (one) sessions.push({ ...one, edits: touch.edits, reads: touch.reads, ts: touch.lastTs || one.ts });
      }
      return reply('pastSessions', { ...place, sessions });
    }
    if (type === 'map/commitSession') {
      const sha = String(value.sha ?? '');
      const found = await commitSession(root, sha, timelineOf(entry).sessions(), { snapshots: store() }).catch(
        () => undefined,
      );
      return reply('commitSession', { sha, session: found ?? null });
    }
  }

  // One session from what its log said (agentwatch/past.ts): what it was asked, the files and
  // map steps it edited, the commands that failed, the problems in it. No diffs: those need
  // Yamori history's snapshots.
  function pastView(entry: any, sessionId: string) {
    const db = watch?.database?.();
    if (!db || !hasSessions(db)) return undefined;
    const stepMap = map?.stepMap?.(entry);
    try {
      if (stepMap) syncStepTouches(db, stepMap, Number(map?.mapRev?.(entry)) || 0);
    } catch (error) {
      report(error);
    }
    const one = pastSession(db, sessionId, { events: () => events(sessionId) });
    if (!one) return undefined;
    // A step by its place on the map and what it does (its function when it says nothing).
    const steps = new Map<string, string>();
    for (const file of stepMap?.files?.() ?? [])
      for (const step of stepMap?.steps(file) ?? [])
        steps.set(
          step.id,
          `${stepMap?.partName(step.part)} › ${stepMap?.stageName(step.part, step.stage)} · ${step.what || step.symbol}`,
        );
    return {
      ...one,
      steps: one.steps.slice(0, 12).map((id) => ({ id, label: steps.get(id) ?? id })),
      failed: one.failed.slice(-8),
      edits: one.edits.slice(0, 20),
      more: { files: Math.max(0, one.edits.length - 20), failed: Math.max(0, one.failed.length - 8) },
    };
  }

  // The map's requests, each answered once.
  async function request(value: any, given?: unknown) {
    const type = typeof value?.type === 'string' ? value.type : '';
    if (SESSION_TYPES.includes(type)) {
      const entry: any = given ?? (await host.entry());
      if (entry) await sessionsRequest(type, value, entry).catch(report);
      return;
    }
    if (WORKTREE_TYPES.includes(type)) {
      const entry = given ?? (await host.entry());
      if (!entry) return;
      const stepMap = map?.stepMap?.(entry);
      await worktrees
        .request(value, {
          ...(stepMap ? { map: stepMap } : {}),
          post: (kind, payload) => map?.sessionsPost?.(entry, kind, payload),
        })
        .catch(report);
      return;
    }
    if (!type.startsWith('agentView/')) return;
    const entry: any = given ?? (await host.entry());
    if (!entry) return;
    if (type === 'agentView/timeline' || type === 'agentView/timelineDigest') {
      await deps
        .timelineRequest(value, {
          timeline: timelineOf(entry),
          words: store(),
          now,
          post: (kind: TimelinePost, payload: Record<string, unknown>) => map?.timelinePost?.(entry, kind, payload),
          ...model(entry),
        })
        .catch(report);
      return;
    }
    if (type === 'agentView/copy') {
      // The timeline's PR description is only copied: Yamori never posts it anywhere.
      if (typeof value.text === 'string')
        await host.copy?.(value.text.slice(0, value.kind === 'pr' ? 200_000 : 20_000), value.kind);
      return;
    }
    // The rules: the folder's AGENTS.md, written only on a click and never in Restricted Mode.
    if (type.startsWith('agentView/rule') || type === 'agentView/suggestionDismiss') {
      const stepMap = map?.stepMap?.(entry);
      const answer = await (async () =>
        deps.rulesRequest(value, { root, trusted, now, ...(stepMap ? { map: stepMap } : {}) }))().catch((error) => ({
        ok: false,
        type,
        notice: failed(error),
      }));
      if (answer) map?.rulesPost?.(entry, { view: answer.view, answer: { ...answer, view: undefined } });
      // A rule added, changed or dismissed: the suggestion line follows.
      if (answer && type !== 'agentView/rules' && type !== 'agentView/rulePreview') post();
      return;
    }
    if (PROBLEM_TYPES.includes(type)) {
      if (!watch) return;
      // Nothing is sent in Restricted Mode; Dismiss is only remembered.
      if (type === 'agentView/problemSend' && !trusted()) {
        map?.problemAnswer?.(entry, {
          id: value.id,
          ok: false,
          notice: 'Trust this workspace to send to an agent. Copy the message instead.',
        });
        return;
      }
      const answer = await (async () => deps.problemRequest(value, problemHost(entry)))().catch((error) => ({
        ok: false,
        notice: failed(error),
      }));
      if (answer) map?.problemAnswer?.(entry, { id: value.id, ...answer });
      post();
      return;
    }
    if (type === 'agentView/diff') {
      if (!history || !COMMIT.test(value.a) || !COMMIT.test(value.b)) return;
      if (host.openDiff) await host.openDiff(history, value.a, value.b).catch(report);
      else
        map?.agentDiff?.(entry, {
          a: value.a,
          b: value.b,
          text: await history.diff(value.a, value.b, ['--no-ext-diff']).catch(() => ''),
        });
      return;
    }
    // The agent view opened: the code may have changed since it was last read.
    if (type === 'agentView/mode') {
      if (value.open === true)
        watch?.recheck?.(
          watch
            .sessions()
            .slice(0, 6)
            .map((session) => session.id),
        );
      return;
    }
    if (type === 'agentView/accept') {
      if (!watch) return;
      await accept(Array.isArray(value.sessions) ? value.sessions : [], Number(value.at) || now(), value.sentence);
      post();
      return;
    }
    // A session's versions: Yamori history's snapshots; a session it has none of (an older one,
    // or history not kept) is shown from what its log said instead (pastView).
    if (type === 'agentView/versions' && watch && typeof value.sessionId === 'string') {
      const answer: any = history
        ? await deps
            .historyRequest(value, historyHost(entry))
            .catch((error) => ({ sessionId: value.sessionId, error: error.message }))
        : undefined;
      if (answer && !answer.error) {
        map?.agentVersions?.(entry, answer);
        return;
      }
      const past = pastView(entry, value.sessionId);
      map?.agentVersions?.(
        entry,
        past ? { sessionId: value.sessionId, past } : (answer ?? { sessionId: value.sessionId, error: NO_RECORD }),
      );
      return;
    }
    if (!watch || !history) return;
    const answer = await deps
      .historyRequest(value, historyHost(entry))
      .catch((error) => ({ sessionId: value.sessionId, error: error.message }));
    if (!answer) return;
    map?.agentVersions?.(entry, answer);
    // Accept also clears the session's routine changes from the panel; Reject changes the files.
    if (type === 'agentView/historyAccept') await accept([value.sessionId], now());
    if (CHANGES_FILES.includes(type)) post();
  }

  return {
    post,
    show,
    request,
    // The Agent settings panel's history line: disk use, and Delete.
    historyUsage: () => store().usage(),
    async historyDelete() {
      await store().remove();
      post();
    },
    // Logs no longer read: nothing more is posted, and the map's agent view is cleared (not when
    // another link for the folder takes over at once).
    stop(clear = true) {
      clearTimeout(timer);
      stopped = true;
      indexing?.dispose();
      if (clear)
        void (async () => {
          const entry = await host.entry();
          if (entry) map?.agents(entry, { sessions: [] });
        })().catch(report);
    },
  };
}
export type AgentLink = ReturnType<typeof agentLink>;
