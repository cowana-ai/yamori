// The repo's worktrees on the map, the same in every host (link.ts): the list the page draws
// (pill, box marks, lanes) and one worktree's facts for its right-hand card: what it was asked,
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
  handoffFor,
  readHandoffs,
  type SessionRow,
  type StagePlace,
  type Worktree,
  type WorktreeReport,
  type WorktreeState,
  worktreeReport,
} from '../project/worktrees.ts';
import type { Database } from '../stages/sqlite.ts';
import { AGENT_NAMES } from './detect/view.ts';
import type { SessionPost } from './link.ts';
import type { Orca, OrcaWorktree } from './orca.ts';
import { eventsOf } from './past.ts';
import { sessionPlan } from './session-plan.ts';
import { type ThreadMessage, worktreeThread } from './worktree-thread.ts';

// A worktree nobody works in is looked at again after this long.
const QUIET_MS = 5 * 60_000;
// Handoffs, files and sessions sent to the page.
const HANDOFFS = 200;
const FILES = 200;
const SESSIONS = 200;
// Steps of an agent's own task list sent to the page.
const PLAN_STEPS = 30;
// Messages of a thread sent to the page: the newest.
const THREAD = 80;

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

const agentName = (agent: string) => AGENT_NAMES[agent as keyof typeof AGENT_NAMES] ?? agent;

/** The steps of the map, by file: what stagesByFile reads from the table, from the host's map. */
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

export function worktreeView(host: WorktreeViewHost) {
  const { root } = host;
  let last: { at: number; report: WorktreeReport } | undefined;
  // Requests while one report is being made share it.
  let making: Promise<WorktreeReport> | undefined;
  const seen = new Map<string, { at: number; state: WorktreeState }>();
  // Whether the worktrees of a report merge with each other and with the branch they left
  // (worktree-merge.ts): git's answer, asked with the report.
  const merged = new WeakMap<WorktreeReport, MergeFacts | undefined>();

  async function read(map: StepMap | undefined): Promise<WorktreeReport> {
    const now = host.now();
    const briefed = readHandoffs(root).at(-1)?.at ?? 0;
    const report = await worktreeReport(root, {
      sessions: host.sessions().map(({ id, agent, cwd, title, startedAt, lastEventAt, state }) => ({
        id,
        agent,
        cwd,
        title,
        startedAt,
        lastEventAt,
        ...(state ? { state } : {}),
      })),
      stages: stepsOf(map).stages,
      now,
      known: (worktree, sessions) => {
        const before = seen.get(worktree.path);
        if (!before || before.state.active || now - before.at > QUIET_MS || briefed > before.at) return undefined;
        const same =
          before.state.head === worktree.head &&
          before.state.branch === worktree.branch &&
          (sessions[0]?.lastEventAt ?? 0) === (before.state.sessions[0]?.lastEventAt ?? 0);
        return same ? before.state : undefined;
      },
    });
    for (const state of report.worktrees)
      if (seen.get(state.path)?.state !== state) seen.set(state.path, { at: now, state });
    const active = report.worktrees.filter((item) => item.active);
    merged.set(
      report,
      active.length > 1 ? await mergeFacts(root, active, report.overlaps).catch(() => undefined) : undefined,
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
    for (const session of target.sessions.slice(0, 3)) {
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
    const named = (event: { path?: string; worktree?: string }) =>
      active.find((item) => handoffFor(event as never, item as Worktree))?.name;
    return {
      base: report.base ? baseName(report.base) : undefined,
      total: report.worktrees.length,
      worktrees: active.map((item) => ({
        name: item.name,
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
        sessions: item.sessions.slice(0, SESSIONS).map(({ id, agent, state }) => ({ id, agent, state })),
        lastAt: item.lastAt,
        ...(item.brief
          ? { brief: { id: item.brief.id, at: item.brief.at, task: item.brief.task, by: item.brief.by } }
          : {}),
        drift: item.drift.slice(0, FILES),
        ...(planOf(item) ? { plan: planOf(item) } : {}),
        // What Orca says of the agents open there now, when it manages this worktree.
        ...(inOrca?.get(realOf(item.path))
          ? { orca: { name: inOrca.get(realOf(item.path))?.name, agents: inOrca.get(realOf(item.path))?.agents } }
          : {}),
        // Whether its work still merges into the branch it left, when git could say.
        ...(lands.get(item.name) ? { lands: lands.get(item.name) } : {}),
        // Stages it changes that its brief did not name: "outside brief" on the map.
        outside: [
          ...new Set(
            item.stages.filter((one) =>
              item.drift.some((file) => stages.get(file)?.some((at) => at.part === one.part && at.stage === one.stage)),
            ),
          ),
        ],
      })),
      overlaps: report.overlaps,
      // Pairs that change a file in common: whether git can merge them, and the files it cannot.
      ...(facts ? { merges: facts.pairs } : {}),
      handoffs: report.handoffs
        .flatMap((event) => {
          const worktree = named(event);
          return worktree
            ? [
                {
                  kind: event.kind,
                  id: event.id,
                  at: event.at,
                  by: event.by,
                  from: event.from,
                  worktree,
                  task: event.task,
                  found: event.found,
                },
              ]
            : [];
        })
        .slice(-HANDOFFS),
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
    // One worktree's thread of messages, or all of them in one (name "*"): who asked what, what each
    // agent said and did, and the mail between them (worktree-thread.ts). The newest ones.
    if (value.type === 'map/worktreeThread') {
      const name = String(value.name ?? '');
      const report = last && host.now() - last.at < 3000 ? last.report : await reportNow(call.map);
      const targets = report.worktrees.filter((item) => item.active && (name === '*' || item.name === name));
      if (!targets.length) {
        call.post('worktreeThread', { req, name, error: 'This worktree is gone.' });
        return;
      }
      const db = host.database();
      const several = report.worktrees.filter((item) => item.active).length > 1;
      const [mail, inOrca] = several
        ? await Promise.all([host.orca?.mail().catch(() => undefined), host.orca?.worktrees().catch(() => undefined)])
        : [undefined, undefined];
      const placeOf = (file: string) => {
        const at = stages.get(file)?.[0];
        return at ? place(call.map, at).label : undefined;
      };
      const messages: ThreadMessage[] = targets
        .flatMap((target) =>
          worktreeThread({
            worktree: target,
            sessions: db
              ? target.sessions
                  .slice(0, 3)
                  .map((row) => ({ id: row.id, agent: row.agent, events: eventsOf(db, row.id, 4000) }))
              : [],
            handoffs: report.handoffs.filter((event) => handoffFor(event, target)),
            steps: planOf(target)?.steps ?? [],
            ...(mail ? { mail } : {}),
            placeOf,
          }),
        )
        .sort((a, b) => a.at - b.at);
      // Who is at it right now: Orca's word when it has one, else the agent's own log.
      const live = targets.flatMap((target) => {
        const open = inOrca
          ?.get(realOf(target.path))
          ?.agents.find((one) => one.state === 'working' || one.state === 'waiting');
        const session = target.sessions[0];
        if (open) return [{ worktree: target.name, agent: open.agent, state: open.state }];
        return session?.state === 'working' ? [{ worktree: target.name, agent: session.agent, state: 'working' }] : [];
      });
      call.post('worktreeThread', {
        req,
        name,
        messages: messages.slice(-THREAD),
        earlier: Math.max(0, messages.length - THREAD),
        live,
      });
      return;
    }
    // Open in Orca (your click): Orca brings that worktree to the front. Nothing else is asked of it.
    if (value.type === 'map/worktreeOrca') {
      const name = String(value.name ?? '');
      const say = (ok: boolean, notice: string) => call.post('worktreeOrca', { req, name, ok, notice });
      const target = (last?.report ?? (await reportNow(call.map))).worktrees.find((item) => item.name === name);
      if (!target) return say(false, 'This worktree is gone.');
      if (!host.orca) return say(false, 'Orca is not read here.');
      if (!host.trusted()) return say(false, 'Trust this workspace to open a worktree in Orca.');
      const done = await host.orca.open(target.path).catch(() => ({ ok: false, notice: 'Orca could not open it.' }));
      return say(done.ok, done.notice);
    }
    if (value.type === 'map/worktreeReview') {
      const name = String(value.name ?? '');
      const find = (report: WorktreeReport) => report.worktrees.find((item) => item.name === name);
      const report = last && host.now() - last.at < 3000 ? last.report : await reportNow(call.map);
      const target = find(report);
      if (!target) {
        call.post('worktreeReview', { req, name, error: 'This worktree is gone.' });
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
        ...(review.brief
          ? { brief: { id: review.brief.id, at: review.brief.at, by: review.brief.by, task: review.brief.task } }
          : {}),
        changed: review.changed.map((one) => ({
          file: one.file,
          name: one.name,
          line: one.start,
          state: one.state,
          ...(one.what ? { what: one.what } : {}),
          ...(one.place ? { place: place(call.map, one.place) } : {}),
        })),
        files: review.files,
        drift: review.drift.map((file) => ({
          file,
          places: (stages.get(file) ?? []).map((one) => place(call.map, one)),
        })),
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
