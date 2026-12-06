// The map's "From your agents’ logs" panel (DESIGN v8 U3): the problems (detect.ts) of the recent agent
// sessions, newest first, at most five, each with the message Yamori would send and where it
// would go; and the two requests on them, Send and Dismiss. Shared by every host (VS Code, the
// browser map host): the host only says what it can reach and opens terminals its own way.
//
// Where a message goes, in this order, into the same session whenever possible:
//   live      the agent is still running where Yamori can type (its own terminal session);
//             the message carries the rules that apply, since a live session does not
//             re-read AGENTS.md
//   resume    that session by id (`claude --resume <id>`, `codex resume <id>`) in a terminal;
//             it re-reads AGENTS.md, so the rules are not repeated
//   worktree  last resort, when it cannot be resumed: a separate copy at its last Yamori
//             history snapshot (the existing Redo), so your folder stays as it is
//   copy      nothing can be started from here: copy the message
// Nothing is sent without your click (a problemSend request). A sent problem is then one line;
// a dismissed one is gone. Both are remembered outside the repo (memory.ts).
//
// The suggested rule (U4, suggest.ts): at most one item at a time carries one, the newest:
// a problem you sent (its words: the model's over your message, else your own sentence), or a
// problem that is the same correction as one you sent before, in a later session. Not when
// the rule is in AGENTS.md already, you deleted it, or you dismissed the suggestion.
import { AGENT_NAMES } from '../agentwatch/detect/view.ts';
import type { AgentEvent } from '../agentwatch/types.ts';
import type { History } from '../history/capture.ts';
import type { StepMap } from '../history/evidence.ts';
import { shellQuote } from '../history/requests.ts';
import { inScope } from '../rules/checks.ts';
import type { AgentRules } from '../rules/files.ts';
import { AssumptionStore, assumptionsTask, parseAssumptions } from './assumptions.ts';
import { KeptBacklog, keptItemOf, keptLine } from './backlog.ts';
import { type Problem, productChanges } from './detect.ts';
import { ProblemMemory, type Sent, sessionProblems } from './memory.ts';
import { type Concern, codeSettled, concernOf, goneWhy, removedBy, type Settled, SettledStore } from './settle.ts';
import { correctionKey, parseRule, ruleFromMessage, ruleTask } from './suggest.ts';

export type How = 'live' | 'resume' | 'worktree' | 'copy';
export interface Route {
  how: How;
  // Where it goes, in one sentence.
  subtitle: string;
  // resume: the command (the message is added at the end, quoted).
  command?: string;
  // The host opens no terminal (the browser): the command is there to copy and run.
  manual?: boolean;
  snapshot?: string;
  snapshotTs?: number;
}
export interface ScreenProblem extends Problem {
  agentName: string;
  // The message to send, in plain words (you can edit it before it goes).
  message: string;
  route: Route;
  // Put it back (the existing Reject) needs Yamori history's snapshots of the session.
  canPutBack: boolean;
  sent?: { to: How; ts: number };
  sentLine?: string;
  // A decision you agree with (Keep it): one line for a while, then gone.
  kept?: { ts: number };
  // Where the kept behaviour stands with the local agent (backlog.ts), in one sentence.
  keptLine?: string;
  // Crossed off: the work since settled it (settle.ts): one struck line for a while, then gone.
  settled?: Settled;
  suggestion?: Suggestion;
}
export interface Suggestion {
  // One short imperative sentence.
  words: string;
  // The model worded it, or it is your own sentence from the Send box.
  by: 'model' | 'you';
  // The same correction as one you sent before, in a later session.
  again: boolean;
  // The message it came from (the rule's source link: that moment in the river).
  source: { sessionId?: string; agent?: string; ts: number; message?: string };
}
export interface Reach {
  // Yamori can type into this session while it runs (its own terminal session).
  live?(sessionId: string): boolean;
  typeInto?(sessionId: string, text: string): Promise<boolean>;
  // The agent's CLI, or undefined when it is not installed.
  cli?(agent: string): Promise<string | undefined>;
  // The host opens terminals (VS Code); the browser does not.
  terminal?: boolean;
}
export interface ScreenContext {
  root: string;
  home?: string;
  watch: {
    sessions(): {
      id: string;
      agent: string;
      state: string;
      eventCount: number;
      lastEventAt: number;
      partial?: boolean;
    }[];
    events(id: string, options?: { limit?: number }): AgentEvent[];
  };
  history?: Pick<History, 'chain' | 'changes'>;
  map?: Pick<StepMap, 'partsOf' | 'partName'>;
  rules: Pick<AgentRules, 'read'> & Partial<Pick<AgentRules, 'side'>>;
  memory?: ProblemMemory;
  reach: Reach;
  now?: () => number;
  // A host's own cache of each session's problems, kept while its log, snapshots and rules
  // are the same (the panel is posted often; the diff is read once per change).
  cache?: Map<string, { key: string; problems: Problem[] }>;
  // The model (a local one or your agent CLI): what each finished session decided on its own
  // (assumptions.ts), and the suggested rule's words; then a call so the host posts again.
  model?(prompt: string, schema: object): Promise<string>;
  changed?(): void;
  // The local agent (or the host's stand-in): checks the latest commits against the open
  // concerns and crosses off the settled ones (settle.ts), then calls changed().
  settle?(concerns: Concern[]): void;
  // Behaviours you kept wait in a backlog: the local agent adds them to the map's
  // descriptions (watch/enrich.ts). `localAgent`: one runs here (the panel says so).
  enrich?(): void;
  localAgent?: boolean;
}
export interface SendHost extends ScreenContext {
  terminal?(cwd: string, command: string, name: string): void;
  // The existing Redo: a separate copy at a snapshot, the agent started there with the reply.
  redo?(sessionId: string, commit: string, reply: string): Promise<string>;
}

export const MAX_SHOWN = 5;
const DAYS = 14,
  SESSIONS = 20,
  SENT_SHOWN_MS = 24 * 3600_000;
const RESUME: Record<string, (cli: string, id: string) => string> = {
  claude: (cli, id) => `${shellQuote(cli)} --resume ${id}`,
  codex: (cli, id) => `${shellQuote(cli)} resume ${id}`,
};
const nameOf = (agent: string) => AGENT_NAMES[agent as keyof typeof AGENT_NAMES] ?? 'the agent';
const hm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const clean = (text: string | undefined) =>
  (text ?? '')
    .replace(/["“”]/g, '')
    .trim()
    .replace(/[.!]+$/, '');

/** Where a message for this session goes, in the order the brief sets. */
export function routeFor(input: {
  agent: string;
  sessionId: string;
  agentName: string;
  state: string;
  reachable: boolean;
  cli?: string;
  terminal?: boolean;
  snapshot?: string;
  snapshotTs?: number;
}): Route {
  const { agentName: name } = input;
  if (input.state === 'live') {
    if (input.reachable)
      return { how: 'live', subtitle: `Into the live session: ${name} is still running in Yamori’s terminal.` };
    return {
      how: 'copy',
      subtitle: `${name} is still working in another window. Copy this and paste it there (starting the session again would split it).`,
    };
  }
  const resume = RESUME[input.agent];
  if (input.cli && resume) {
    const command = resume(input.cli, input.sessionId);
    const shown = `${input.agent === 'codex' ? 'codex resume' : 'claude --resume'} ${input.sessionId.slice(0, 8)}…`;
    return input.terminal
      ? {
          how: 'resume',
          command,
          subtitle: `Into the same session: Yamori resumes it in a terminal (${shown}). It reads AGENTS.md again, so the rules are not repeated.`,
        }
      : {
          how: 'resume',
          command,
          manual: true,
          subtitle: `Into the same session: run this in a terminal in this folder (${shown}). It reads AGENTS.md again.`,
        };
  }
  if (input.cli && input.snapshot)
    return {
      how: 'worktree',
      snapshot: input.snapshot,
      ...(input.snapshotTs ? { snapshotTs: input.snapshotTs } : {}),
      ...(input.terminal ? {} : { manual: true }),
      subtitle: input.terminal
        ? `This session can’t be resumed, so ${name} starts in a separate copy of the project at its ${hm(input.snapshotTs ?? 0)} snapshot. Your folder stays as it is.`
        : `This session can’t be resumed, so Yamori makes a separate copy of the project at its ${hm(input.snapshotTs ?? 0)} snapshot and gives you the command to start ${name} there. Your folder stays as it is.`,
    };
  return {
    how: 'copy',
    subtitle: input.cli
      ? `This session can’t be resumed and Yamori history has no snapshot of it. Copy this and paste it into ${name}.`
      : `${name} isn’t installed here. Copy this and paste it into ${name}.`,
  };
}

/** The message for a problem, in plain words; with `rules` (the live session) they follow it. */
export function messageFor(problem: Pick<Problem, 'kind' | 'facts'>, rules?: string[]): string {
  const f = problem.facts ?? {};
  let text: string;
  switch (problem.kind) {
    case 'promise': {
      const said = clean(f.quote);
      const did =
        /^(?:i(?:'ll| will)|i'?m going to|i am going to|let me|we(?:'ll| will))\s+(.+?)(?:\s+(?:next|later|afterwards|after that|shortly|at the end|in a (?:moment|bit|minute)|after (?:the|this|that) .+))?$/i.exec(
          said,
        );
      text = `${did ? `You said you would ${did[1]}.` : `You said “${said}”.`} ${f.test ? 'Add it now, then run the tests.' : 'Do it now, then run the tests.'}`;
      break;
    }
    case 'claim':
      if (f.claim === 'added-test')
        text = `You said you ${clean(f.quote).replace(/^i(?:'ve| have)?\s+/i, '')}, but no test was added. Add it now, then run the tests.`;
      else if (f.cmd)
        text = `You said “${clean(f.quote)}”, but your last test run (${f.cmd}) failed. Run the tests again, fix what fails, and show me the output.`;
      else text = `You said “${clean(f.quote)}”, but you ran no tests. Run them now and show me the output.`;
      break;
    case 'failed-run':
      text = `“${f.cmd}” failed (${f.detail}) and no later run passed. Fix what fails, run it again, and show me the output.`;
      break;
    case 'unmentioned-error':
      text = `“${f.cmd}” failed (${f.error}), and you didn’t mention it. Tell me what happened, then fix it or tell me what you need.`;
      break;
    case 'gave-up':
      text = `You stopped without finishing: “${clean(f.quote)}”. Tell me what you need to finish it, or finish it now.`;
      break;
    case 'broke-rule':
      text = `Our rule is “${clean(f.rule)}.”, and ${(f.detail ?? '').replace(/\bits\b/g, 'your').replace(/[.!]*$/, '.')} Please fix that.`;
      break;
    case 'assumed':
      text = f.setting
        ? `You changed ${f.setting} from ${f.from} to ${f.to}, which I didn’t ask for. Put it back to ${f.from}, run the tests, and show me the output.`
        : `I didn’t ask for this: ${f.behaviour ? `${f.behaviour.charAt(0).toLowerCase()}${f.behaviour.slice(1).replace(/[.!]+$/, '')}` : `you decided “${clean(f.quote)}”`}. Undo that part and keep only what I asked for. When my request doesn’t say, ask me before you decide.`;
      break;
    case 'removed-tests':
      text = f.deleted
        ? `You deleted the test file ${f.file}. Put it back, or tell me why it had to go.`
        : `You removed assertions from ${f.file}. Put them back, or tell me why each one had to go.`;
      break;
    case 'loop':
      text = f.cmd
        ? `“${f.cmd}” kept failing the same way${f.error ? ` (${clean(f.error)})` : ''}. Stop retrying it: tell me what it needs to pass, or fix the cause and show me a passing run.`
        : `You changed ${f.file} back and forth. Settle on one version and tell me why.`;
      break;
    case 'outside-repo':
      text = `You edited a file outside this repo: ${f.file}. Undo that unless I asked for it.`;
      break;
    case 'new-dependency':
      text = `You added ${f.dep}, which I didn’t ask for. Remove it, or tell me why it is needed.`;
      break;
    default:
      text = 'Have a look at what Yamori found.';
  }
  return rules?.length ? `${text}\n\nOur rules here: ${rules.join(' ')}` : text;
}

const sentLine = (how: How, name: string, snapshotTs?: number) =>
  how === 'live'
    ? `Sent to ${name}, into the live session.`
    : how === 'resume'
      ? `Sent to ${name}, in the same session (resumed in a terminal).`
      : `Sent to ${name}, in a separate copy at the ${hm(snapshotTs ?? 0)} snapshot.`;

/** The panel's problems: the recent sessions', newest first, at most five not sent yet. */
export async function screenProblems(ctx: ScreenContext): Promise<ScreenProblem[]> {
  const now = ctx.now?.() ?? Date.now();
  const memory =
    ctx.memory ??
    new ProblemMemory(ctx.root, { ...(ctx.home ? { home: ctx.home } : {}), ...(ctx.now ? { now: ctx.now } : {}) });
  const read = ctx.rules.read();
  const rules = read.ok ? read.rules : [];
  const rulesKey = rules.map((rule) => `${rule.id}:${JSON.stringify(rule.scope)}`).join(',');
  const parts = ctx.map
    ? { of: (file: string) => (ctx.map?.partsOf(file) ?? []).map((id) => ({ id, name: ctx.map?.partName(id) ?? id })) }
    : undefined;
  const clis = new Map<string, Promise<string | undefined>>();
  const cli = (agent: string) => {
    if (!clis.has(agent))
      clis.set(agent, ctx.reach.cli ? ctx.reach.cli(agent).catch(() => undefined) : Promise.resolve(undefined));
    return clis.get(agent) as Promise<string | undefined>;
  };
  const sessions = ctx.watch
    .sessions()
    .filter((session) => session.eventCount > 0 && now - session.lastEventAt < DAYS * 86_400_000)
    .sort((a, b) => b.lastEventAt - a.lastEventAt)
    .slice(0, SESSIONS);
  const out: ScreenProblem[] = [];
  const store = new AssumptionStore(ctx.root, { ...(ctx.home ? { home: ctx.home } : {}) });
  const settledStore = new SettledStore(ctx.root, { ...(ctx.home ? { home: ctx.home } : {}) });
  const backlog = new KeptBacklog(ctx.root, { ...(ctx.home ? { home: ctx.home } : {}) });
  let asked = 0;
  const seen = new Set<string>();
  for (const session of sessions) {
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    const chain = ctx.history ? await ctx.history.chain(session.agent, session.id).catch(() => []) : [];
    const last = chain.at(-1);
    // What it decided on its own: the model's list, once the session is finished (asked once).
    const decidedKey = `${session.id}:${last?.commit ?? session.eventCount}`;
    const assumptions = store.get(decidedKey);
    const finished = session.state !== 'live' || now - session.lastEventAt > QUIET_MS;
    if (!assumptions && ctx.model && finished && asked < ASK_SESSIONS) {
      asked++;
      decide(ctx, store, decidedKey, session.id, chain);
    }
    const key = [
      session.eventCount,
      session.lastEventAt,
      chain.length,
      last?.commit ?? '',
      rulesKey,
      assumptions?.length ?? '-',
    ].join('|');
    let problems = ctx.cache?.get(session.id)?.key === key ? ctx.cache.get(session.id)?.problems : undefined;
    if (!problems) {
      problems = await sessionProblems({
        sessionId: session.id,
        agent: session.agent,
        events: ctx.watch.events(session.id, { limit: 1_000_000 }),
        ...(ctx.history ? { history: ctx.history } : {}),
        rules,
        ...(parts ? { parts } : {}),
        ...(assumptions ? { assumptions } : {}),
        ...(session.partial ? { partial: true } : {}),
      });
      ctx.cache?.set(session.id, { key, problems });
    }
    const agentName = nameOf(session.agent);
    for (const problem of problems) {
      if (memory.dismissed(problem.id)) continue;
      const sent = memory.sentTo(problem.id);
      if (sent && now - sent.ts > SENT_SHOWN_MS) continue;
      const kept = memory.keptAt(problem.id);
      // A decision kept before the backlog existed joins it (the local agent still adds it).
      if (kept !== undefined && problem.kind === 'assumed' && !backlog.get(problem.id))
        backlog.add(keptItemOf(problem, kept));
      if (kept !== undefined && now - kept > SENT_SHOWN_MS) continue;
      // Crossed off: the code no longer has it (here), or the local agent found the commit.
      let settled = settledStore.get(problem.id);
      if (settled && now - settled.ts > SENT_SHOWN_MS) continue;
      if (!settled && !sent && kept === undefined) {
        const concern = concernOf(problem);
        if (codeSettled(concern, ctx.root)) {
          const change = concern.changes.find((item) => item.added.some((line) => line.trim().length >= 4));
          const line = change?.added.find((text) => text.trim().length >= 4);
          const by = change && line ? await removedBy(ctx.root, change.file, line, problem.ts) : undefined;
          settled = { how: 'code', why: goneWhy(by), ts: now, ...(typeof by === 'object' ? by : {}) };
          settledStore.set(problem.id, settled);
        }
      }
      const route = routeFor({
        agent: session.agent,
        sessionId: session.id,
        agentName,
        state: session.state,
        reachable: !!ctx.reach.live?.(session.id),
        terminal: !!ctx.reach.terminal,
        ...(last && chain.length > 1 ? { snapshot: last.commit, snapshotTs: last.ts } : {}),
        ...(await cli(session.agent).then((path) => (path ? { cli: path } : {}))),
      });
      // The live session gets the rules that apply where the problem is (at most four).
      const apply =
        route.how === 'live'
          ? rules
              .filter((rule) => !problem.file || inScope(rule, problem.file))
              .slice(0, 4)
              .map((rule) => rule.text)
          : undefined;
      out.push({
        ...problem,
        agentName,
        message: messageFor(problem, apply),
        route,
        canPutBack: chain.length > 1,
        ...(sent
          ? {
              sent: { to: sent.to as How, ts: sent.ts },
              sentLine: sentLine(sent.to as How, agentName, route.snapshotTs ?? last?.ts),
            }
          : {}),
        ...(kept !== undefined
          ? { kept: { ts: kept }, keptLine: keptLine(backlog.get(problem.id), !!ctx.localAgent) }
          : {}),
        ...(settled ? { settled } : {}),
      });
    }
  }
  // Each problem once (a session can be listed twice: its main log and a resumed one).
  const once = [...new Map(out.map((problem) => [problem.id, problem])).values()];
  out.length = 0;
  out.push(...once);
  out.sort((a, b) => b.ts - a.ts);
  const waiting = out.filter((problem) => !problem.sent && !problem.kept && !problem.settled).slice(0, MAX_SHOWN);
  // What needs you first (newest first), then what you handled lately (sent, kept, settled).
  const shown = [...waiting, ...out.filter((problem) => problem.sent || problem.kept || problem.settled)];
  // The open ones go to the local agent: did the latest commits settle any of them?
  if (waiting.length) ctx.settle?.(waiting.map(concernOf));
  // Kept behaviours waiting for the local agent: it takes them now if it runs here.
  if (backlog.waiting().length) ctx.enrich?.();
  suggest(shown, memory, rules, ctx.rules.side?.().tombstones ?? []);
  return shown;
}

// What a finished session decided on its own, asked of the model once (one at a time per
// project; a failed ask is not repeated in this run). The host posts the panel again after.
const QUIET_MS = 60_000,
  ASK_SESSIONS = 8;
const deciding = new Map<string, Promise<void>>();
const failed = new Set<string>(),
  pending = new Set<string>();
function decide(
  ctx: ScreenContext,
  store: AssumptionStore,
  key: string,
  sessionId: string,
  chain: { commit: string }[],
): void {
  const queue = `${ctx.root}|${ctx.home ?? ''}`;
  if (failed.has(key) || pending.has(`${queue}|${key}`) || !ctx.model) return;
  pending.add(`${queue}|${key}`);
  const model = ctx.model;
  const before = deciding.get(queue) ?? Promise.resolve();
  const next = before.then(async () => {
    if (store.get(key) || failed.has(key)) return;
    try {
      const events = ctx.watch.events(sessionId, { limit: 1_000_000 });
      const first = chain[0],
        last = chain.at(-1);
      const diff =
        ctx.history && first && last && first.commit !== last.commit
          ? await ctx.history.changes(first.commit, last.commit).catch(() => undefined)
          : undefined;
      const changes = productChanges(events, diff);
      if (!changes.length) {
        store.set(key, []);
        return;
      }
      const task = assumptionsTask({
        requests: events.filter((event) => event.kind === 'prompt').map((event) => event.text ?? ''),
        said: events
          .filter((event) => event.kind === 'claim' && event.text)
          .slice(-6)
          .map((event) => event.text ?? ''),
        changes,
      });
      store.set(key, parseAssumptions(await model(task.prompt, task.schema)));
      ctx.changed?.();
    } catch {
      failed.add(key);
    } finally {
      pending.delete(`${queue}|${key}`);
    }
  });
  deciding.set(queue, next);
}

const norm = (text: string) => text.trim().toLowerCase();
// At most one suggestion, on the newest item that has one.
function suggest(
  items: ScreenProblem[],
  memory: ProblemMemory,
  rules: { text: string }[],
  tombstones: { text: string }[],
): void {
  const taken = new Set([...rules, ...tombstones].map((rule) => norm(rule.text)));
  const usable = (sent: Sent | undefined): sent is Sent & { rule: string } =>
    !!sent?.rule && !taken.has(norm(sent.rule)) && !memory.suggestionDismissed(sent.rule);
  const all = Object.values(memory.allSent());
  for (const item of items) {
    let from: Sent | undefined;
    let again = false;
    if (item.kept || item.settled) continue;
    if (item.sent) from = memory.sentTo(item.id);
    else {
      const key = correctionKey(item);
      from = all
        .filter((sent) => sent.key === key && sent.sessionId !== item.sessionId && sent.ts < item.ts)
        .sort((a, b) => b.ts - a.ts)[0];
      again = true;
    }
    if (!usable(from)) continue;
    item.suggestion = {
      words: from.rule,
      by: from.ruleBy ?? 'you',
      again,
      source: {
        ts: from.ts,
        ...(from.sessionId ? { sessionId: from.sessionId } : {}),
        ...(from.agent ? { agent: from.agent } : {}),
        ...(from.message ? { message: from.message } : {}),
      },
    };
    return;
  }
}

/** Send (your click) or Dismiss one problem; anything else is not this module's. */
export async function problemRequest(
  value: { type?: string; id?: unknown; text?: unknown } | undefined,
  host: SendHost,
): Promise<{ ok: boolean; how?: How; notice?: string; manual?: boolean } | undefined> {
  const memory =
    host.memory ??
    new ProblemMemory(host.root, { ...(host.home ? { home: host.home } : {}), ...(host.now ? { now: host.now } : {}) });
  if (value?.type === 'agentView/problemDismiss' && typeof value.id === 'string') {
    memory.dismiss(value.id);
    return { ok: true };
  }
  // Keep it: you agree with what it decided; it stays and is not raised again (Undo brings it back).
  // Keep it: the behaviour also goes to the local agent's backlog (backlog.ts), so the map's
  // description of where it lives says it. Undo takes it back (an added sentence stays).
  const backlog = new KeptBacklog(host.root, { ...(host.home ? { home: host.home } : {}) });
  if (value?.type === 'agentView/problemKeep' && typeof value.id === 'string') {
    const problem = (await screenProblems({ ...host, memory })).find((item) => item.id === value.id);
    memory.keep(value.id);
    if (problem?.kind === 'assumed') backlog.add(keptItemOf(problem, host.now?.() ?? Date.now()));
    host.enrich?.();
    return { ok: true };
  }
  if (value?.type === 'agentView/problemUnkeep' && typeof value.id === 'string') {
    memory.unkeep(value.id);
    backlog.takeBack(value.id);
    return { ok: true };
  }
  if (value?.type !== 'agentView/problemSend' || typeof value.id !== 'string') return undefined;
  const problem = (await screenProblems({ ...host, memory })).find((item) => item.id === value.id);
  if (!problem) return { ok: false, notice: 'That problem is not on the list any more.' };
  if (problem.sent) return { ok: false, notice: problem.sentLine ?? 'Sent already.' };
  const text = (typeof value.text === 'string' && value.text.trim() ? value.text.trim() : problem.message).slice(
    0,
    8000,
  );
  const { route, agentName } = problem;
  if (route.how === 'live') {
    if (!(await host.reach.typeInto?.(problem.sessionId, text)))
      return { ok: false, notice: `${agentName}’s session could not be reached. Copy the message instead.` };
  } else if (route.how === 'resume' && !route.manual && host.terminal && route.command) {
    host.terminal(host.root, `${route.command} ${shellQuote(text)}`, `${agentName} · ${problem.sessionId.slice(0, 8)}`);
  } else if (route.how === 'worktree' && host.redo && route.snapshot) {
    const made = await host.redo(problem.sessionId, route.snapshot, text);
    // The browser: the copy is made and the command given; nothing was sent yet.
    if (route.manual) return { ok: true, how: 'worktree', manual: true, notice: made };
  } else return { ok: false, notice: 'Copy the message instead: nothing can be started from here.' };
  memory.sent(problem.id, route.how, {
    message: text,
    key: correctionKey(problem),
    sessionId: problem.sessionId,
    agent: problem.agent,
  });
  // The suggested rule's words: your own sentence now; the model's when it answers.
  const own = ruleFromMessage(text);
  if (own) memory.setRule(problem.id, own, 'you');
  if (host.model) {
    const task = ruleTask(text, problem);
    void host
      .model(task.prompt, task.schema)
      .then((raw) => {
        const rule = parseRule(raw);
        if (rule) memory.setRule(problem.id, rule, 'model');
        host.changed?.();
      })
      .catch(() => {});
  }
  return { ok: true, how: route.how, notice: sentLine(route.how, agentName, route.snapshotTs) };
}
