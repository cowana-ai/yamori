// The repo's worktrees on the map, the same in every host (link.ts): the list the page draws
// (the line of features, names on the boxes, lanes) and one worktree's facts: what it was asked,
// what its sessions' logs show, and where it meets the others. Facts come from
// project/worktrees.ts and worktree-review.ts; nothing here asks a model or writes anything. What
// it changes in how the program behaves is the map's own request (stages/worktree-changes.ts).
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { StepMap } from '../history/evidence.ts';
import { type MergeFacts, mergeFacts } from '../project/worktree-merge.ts';
import { reviewOf, type StepRow } from '../project/worktree-review.ts';
import {
  baseName,
  type OwnSession,
  type SessionRow,
  type StagePlace,
  type WorktreeReport,
  type WorktreeState,
  worktreeReport,
} from '../project/worktrees.ts';
import type { Database } from '../stages/sqlite.ts';
import { atWork } from './at-work.ts';
import { AGENT_NAMES } from './detect/view.ts';
import { lastTests } from './last-tests.ts';
import type { SessionPost } from './link.ts';
import type { Orca, OrcaWorktree } from './orca.ts';
import { wordsOf } from './past.ts';
import { sessionPlan } from './session-plan.ts';
import { sessionWork } from './session-work.ts';
import { type ThreadMessage, wholeAsks, worktreeThread } from './worktree-thread.ts';

// A worktree nobody works in is looked at again after this long.
const QUIET_MS = 5 * 60_000;
// Files and sessions sent to the page.
const FILES = 200;
const SESSIONS = 200;
// Steps of an agent's own task list sent to the page.
const PLAN_STEPS = 30;
// Messages of a thread sent to the page: the newest.
const THREAD = 200;

export interface WorktreeViewHost {
  root: string;
  trusted(): boolean;
  now(): number;
  sessions(): (SessionRow & { logPath?: string })[];
  database(): Database | undefined;
  // Orca, when its worktrees' live agent states are read (orca.ts).
  orca?: Orca;
}
export interface WorktreeCall {
  map?: StepMap;
  post(kind: SessionPost, payload: Record<string, unknown>): void;
}

const stamp = (sessions: OwnSession[]) => sessions.map((one) => `${one.id} ${one.lastEventAt}`).join();
const agentName = (agent: string) => AGENT_NAMES[agent as keyof typeof AGENT_NAMES] ?? agent;

/** The steps of the map, by file, from the host's map. */
function stepsOf(map: StepMap | undefined): { steps: StepRow[]; stages: Map<string, StagePlace[]> } {
  const steps: StepRow[] = [];
  const stages = new Map<string, StagePlace[]>();
  for (const file of map?.files?.() ?? []) {
    const places = new Map<string, StagePlace>();
    for (const step of map?.steps(file) ?? []) {
      steps.push({ part: step.part, stage: step.stage, file, symbol: step.symbol, what: step.what });
      places.set(`${step.part}/${step.stage}`, { part: step.part, stage: step.stage });
    }
    if (places.size) stages.set(file, [...places.values()]);
  }
  return { steps, stages };
}

// Each two that change the same part of the map, whether or not they share a file.
function samePart(list: WorktreeState[]): [string, string][] {
  const out: [string, string][] = [];
  for (const [index, one] of list.entries())
    for (const other of list.slice(index + 1))
      if (one.stages.some((mine) => other.stages.some((place) => place.part === mine.part)))
        out.push([one.name, other.name]);
  return out;
}

export function worktreeView(host: WorktreeViewHost) {
  const { root } = host;
  let last: { at: number; report: WorktreeReport } | undefined;
  // Requests while one report is being made share it.
  let making: Promise<WorktreeReport> | undefined;
  const seen = new Map<string, { at: number; state: WorktreeState }>();
  // Whether the worktrees of a report merge with each other and with the branch they left
  // (worktree-merge.ts): git's answer, asked with the report.
  const merged = new WeakMap<WorktreeReport, MergeFacts | undefined>();
  // Long asks read whole from an agent's log, by event: read once.
  const asks = new Map<string, string>();

  async function read(map: StepMap | undefined): Promise<WorktreeReport> {
    const now = host.now();
    const db = host.database();
    const report = await worktreeReport(root, {
      sessions: host.sessions().map(({ id, agent, cwd, title, startedAt, lastEventAt, state }) => {
        const work = db && sessionWork(db, id);
        return {
          id,
          agent,
          cwd,
          title,
          startedAt,
          lastEventAt,
          ...(state ? { state } : {}),
          ...(work ? { work } : {}),
        };
      }),
      stages: stepsOf(map).stages,
      now,
      known: (worktree, sessions) => {
        const before = seen.get(worktree.path);
        if (!before || before.state.active || now - before.at > QUIET_MS) return undefined;
        const same =
          before.state.head === worktree.head &&
          before.state.branch === worktree.branch &&
          stamp(sessions) === stamp(before.state.sessions);
        return same ? before.state : undefined;
      },
    });
    for (const state of report.worktrees)
      if (seen.get(state.path)?.state !== state) seen.set(state.path, { at: now, state });
    // The latest work first: with many checkouts git is asked about those.
    const active = report.worktrees.filter((item) => item.active).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
    merged.set(
      report,
      active.length > 1
        ? await mergeFacts(root, active, report.overlaps, samePart(active)).catch(() => undefined)
        : undefined,
    );
    last = { at: now, report };
    return report;
  }
  const reportNow = (map: StepMap | undefined) => {
    making ??= read(map).finally(() => {
      making = undefined;
    });
    return making;
  };

  const place = (map: StepMap | undefined, { part, stage }: StagePlace) => ({
    part,
    stage,
    label: map ? `${map.partName(part)} › ${map.stageName(part, stage)}` : `${part} › ${stage}`,
  });

  // The task list of the agent that works there, by its own account (session-plan.ts): from the
  // newest of its sessions that keeps one. `whole`: with the plan it wrote in its plan mode.
  function planOf(target: WorktreeState, whole = false) {
    const logs = new Map(host.sessions().map((one) => [one.id, one.logPath]));
    for (const session of target.sessions.filter((one) => !one.left).slice(0, 3)) {
      const plan = sessionPlan(session.agent, logs.get(session.id));
      if (!plan) continue;
      return {
        session: session.id,
        agent: session.agent,
        at: plan.at,
        steps: plan.steps.slice(0, PLAN_STEPS),
        ...(plan.steps.length > PLAN_STEPS ? { more: plan.steps.length - PLAN_STEPS } : {}),
        ...(plan.text ? (whole ? { text: plan.text } : { written: true }) : {}),
      };
    }
    return undefined;
  }
  // Who is at work there and how it stands (at-work.ts).
  function whoOf(target: WorktreeState, orca?: OrcaWorktree) {
    const logs = new Map(host.sessions().map((one) => [one.id, one.logPath]));
    return atWork(
      target.sessions.map((session) => {
        // What it asks now, in another checkout, is not asked here.
        const logPath = session.left ? undefined : logs.get(session.id);
        return {
          id: session.id,
          agent: session.agent,
          ...(session.state ? { state: session.state } : {}),
          ...(logPath ? { logPath } : {}),
          ...(session.left ? { until: session.lastEventAt } : {}),
        };
      }),
      { ...(orca ? { orca: orca.agents } : {}), db: host.database() },
    );
  }
  const realOf = (folder: string) => {
    try {
      return fs.realpathSync.native(folder);
    } catch {
      return folder;
    }
  };
  function listed(report: WorktreeReport, stages: Map<string, StagePlace[]>, inOrca?: Map<string, OrcaWorktree>) {
    const active = report.worktrees.filter((item) => item.active);
    const facts = merged.get(report);
    const lands = new Map(
      (facts?.lands ?? []).map(({ worktree, ...rest }) => [worktree, { ...rest, base: baseName(rest.base) }]),
    );
    return {
      base: report.base ? baseName(report.base) : undefined,
      total: report.worktrees.length,
      worktrees: active.map((item) => {
        const orca = inOrca?.get(realOf(item.path));
        const who = whoOf(item, orca);
        const plan = planOf(item);
        const tests = lastTests(
          host.database(),
          item.sessions.map(({ id, spans, left, lastEventAt }) => ({
            id,
            ...(spans ? { spans } : {}),
            ...(left ? { until: lastEventAt } : {}),
          })),
        );
        return {
          name: item.name,
          ...(who ? { who } : {}),
          ...(item.branch ? { branch: item.branch } : {}),
          ...(item.detached ? { detached: true } : {}),
          ...(item.main ? { main: true } : {}),
          ...(item.base ? { base: baseName(item.base) } : {}),
          ...(item.forkedAt ? { forkedAt: item.forkedAt } : {}),
          commits: item.ahead,
          files: item.files.slice(0, FILES).map((file) => file.path),
          changed: item.files.length,
          uncommitted: item.files.filter((file) => file.uncommitted).length,
          stages: item.stages,
          // Where each of its files is on the map: a file can hold steps of several parts.
          places: item.files.slice(0, FILES).flatMap((file) => {
            const at = stages.get(file.path) ?? (file.from ? stages.get(file.from) : undefined);
            return at ? [{ file: file.path, at }] : [];
          }),
          sessions: item.sessions.slice(0, SESSIONS).map(({ id, agent, state }) => ({ id, agent, state })),
          lastAt: item.lastAt,
          // What its latest session was asked: the search finds it by that.
          ...(item.sessions[0]?.title ? { asked: item.sessions[0].title } : {}),
          ...(plan ? { plan } : {}),
          // Its last test run on record, and whether something was changed after it.
          ...(tests ? { tests } : {}),
          // What Orca says of the agents open there now, when it manages this worktree.
          ...(orca ? { orca: { name: orca.name, agents: orca.agents } } : {}),
          // Whether its work still merges into the branch it left, when git could say.
          ...(lands.get(item.name) ? { lands: lands.get(item.name) } : {}),
        };
      }),
      overlaps: report.overlaps,
      // Pairs that change a file or a part in common: whether git can merge them, and the files it cannot, with
      // where on the map those are: the clash is marked there before the two are compared.
      ...(facts
        ? {
            merges: facts.pairs.map((pair) => ({
              ...pair,
              ...(pair.clean ? {} : { at: pair.files.flatMap((file) => stages.get(file) ?? []) }),
            })),
          }
        : {}),
    };
  }
  async function request(value: Record<string, unknown>, call: WorktreeCall): Promise<void> {
    const req = Number(value.req) || 0;
    const { steps, stages } = stepsOf(call.map);
    if (value.type === 'map/worktrees') {
      const report = await reportNow(call.map);
      // Orca is asked only when there is more than one worktree at work to say something of.
      const several = report.worktrees.filter((item) => item.active).length > 1;
      const inOrca = several ? await host.orca?.worktrees().catch(() => undefined) : undefined;
      const answer = listed(report, stages, inOrca);
      // The page sends back the tag it drew: unchanged, it is told only that.
      const tag = crypto
        .createHash('sha1')
        .update(JSON.stringify(answer, (key, item) => (key === 'lastAt' ? undefined : item)))
        .digest('hex')
        .slice(0, 12);
      call.post('worktrees', value.tag === tag ? { req, tag, same: true } : { req, tag, ...answer });
      return;
    }
    // One worktree's conversation, or all of them in one (name "*"): who asked what, what each agent
    // answered, and the mail between them (worktree-thread.ts). The newest ones.
    if (value.type === 'map/worktreeThread') {
      const name = String(value.name ?? '');
      const among = (report: WorktreeReport | undefined) =>
        report?.worktrees.filter((item) => item.active && (name === '*' || item.name === name)) ?? [];
      // The list the page shows is good enough to find it by: reading every checkout again would
      // keep someone waiting for words that are already on record.
      let report = last?.report;
      if (!among(report).length) report = await reportNow(call.map);
      const targets = among(report);
      if (!report || !targets.length) {
        call.post('worktreeThread', { req, name, error: 'This feature is gone.' });
        return;
      }
      const db = host.database();
      const several = report.worktrees.filter((item) => item.active).length > 1;
      const [mail, inOrca] = several
        ? await Promise.all([host.orca?.mail().catch(() => undefined), host.orca?.worktrees().catch(() => undefined)])
        : [undefined, undefined];
      let unread = 0;
      const messages: ThreadMessage[] = [];
      for (const target of targets) {
        const sessions = [];
        for (const row of db ? target.sessions.slice(0, 3) : []) {
          const words = wordsOf(db as Database, row.id, THREAD, row.spans);
          unread += words.total - words.events.length;
          sessions.push({ id: row.id, agent: row.agent, events: await wholeAsks(words.events, asks) });
        }
        messages.push(...worktreeThread({ worktree: target, sessions, ...(mail ? { mail } : {}) }));
      }
      messages.sort((a, b) => a.at - b.at);
      // Who is at it right now: Orca's word when it has one, else the agent's own log.
      const live = targets.flatMap((target) => {
        const who = whoOf(target, inOrca?.get(realOf(target.path)));
        return who?.state === 'working' || who?.state === 'waiting' ? [{ worktree: target.name, ...who }] : [];
      });
      call.post('worktreeThread', {
        req,
        name,
        messages: messages.slice(-THREAD),
        earlier: unread + Math.max(0, messages.length - THREAD),
        live,
      });
      return;
    }
    if (value.type === 'map/worktreeReview') {
      const name = String(value.name ?? '');
      const find = (report: WorktreeReport) => report.worktrees.find((item) => item.name === name);
      const report = last && host.now() - last.at < 3000 ? last.report : await reportNow(call.map);
      const target = find(report);
      if (!target) {
        call.post('worktreeReview', { req, name, error: 'This feature is gone.' });
        return;
      }
      const review = await reviewOf(target, { report, stages, steps, db: host.database() });
      const branchOf = new Map(report.worktrees.map((item) => [item.name, item.branch]));
      call.post('worktreeReview', {
        req,
        name,
        ...(target.branch ? { branch: target.branch } : {}),
        ...(review.base ? { base: baseName(review.base) } : {}),
        commits: review.commits,
        uncommitted: review.uncommitted,
        lastAt: target.lastAt,
        changed: review.changed.map((one) => ({
          file: one.file,
          name: one.name,
          line: one.start,
          state: one.state,
          ...(one.what ? { what: one.what } : {}),
          ...(one.place ? { place: place(call.map, one.place) } : {}),
        })),
        files: review.files,
        overlaps: review.overlaps.map((one) => ({
          file: one.file,
          places: one.stages.map((at) => place(call.map, at)),
          with: one.worktrees
            .filter((item) => item !== name)
            .map((item) => ({ name: item, ...(branchOf.get(item) ? { branch: branchOf.get(item) } : {}) })),
        })),
        sessions: review.sessions.map((one) => ({ ...one, agentName: agentName(one.agent) })),
        ...(planOf(target, true) ? { plan: planOf(target, true) } : {}),
      });
    }
  }
  return { request };
}
