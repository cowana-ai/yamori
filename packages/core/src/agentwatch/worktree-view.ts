// The repo's worktrees on the map, the same in every host (link.ts): the list the page draws
// (pill, box marks, lanes), one worktree's review for its right-hand panel, and your follow-up to
// the agent that works there. Facts come from project/worktrees.ts and worktree-review.ts.
// Nothing is sent without your click; what you send is kept in the handoff log beside the briefs.
import crypto from 'node:crypto';
import type { StepMap } from '../history/evidence.ts';
import { shellQuote } from '../history/requests.ts';
import { type Route, routeFor } from '../problems/screen.ts';
import { reviewOf, type StepRow, type WorktreeReview } from '../project/worktree-review.ts';
import {
  appendHandoff,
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

// A worktree nobody works in is looked at again after this long.
const QUIET_MS = 5 * 60_000;
// Handoffs, files and sessions sent to the page.
const HANDOFFS = 200;
const FILES = 200;
const SESSIONS = 200;

export interface WorktreeViewHost {
  root: string;
  trusted(): boolean;
  now(): number;
  sessions(): (SessionRow & { logPath?: string })[];
  database(): Database | undefined;
  cli(agent: string): Promise<string | undefined>;
  terminal?(cwd: string, command: string, name: string): void;
}
export interface WorktreeCall {
  map?: StepMap;
  post(kind: SessionPost, payload: Record<string, unknown>): void;
  // The session Yamori's own terminal can type into.
  live(id: string): boolean;
  type(text: string): Promise<boolean>;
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

/** The follow-up the panel starts with: what the review found, in plain words, to edit. */
export function followUp(review: WorktreeReview): string {
  const some = (list: string[]) =>
    `${list.slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}`;
  const out: string[] = [];
  if (review.drift.length)
    out.push(
      `You changed ${some(review.drift)}, outside what you were asked${review.brief?.task ? ` (“${review.brief.task}”)` : ''}.`,
    );
  if (review.overlaps.length) {
    const others = [
      ...new Set(review.overlaps.flatMap((one) => one.worktrees.filter((name) => name !== review.worktree.name))),
    ];
    out.push(`${some(review.overlaps.map((one) => one.file))} is also being changed in ${some(others)}.`);
  }
  const tests = review.sessions[0]?.tests;
  if (tests && tests.exit !== 0) out.push(`The last test run failed: ${tests.cmd}`);
  else if (tests?.editedAfter) out.push('You edited after the last test run.');
  else if (review.sessions[0]?.untested) out.push('No tests were run.');
  return out.join('\n');
}

export function worktreeView(host: WorktreeViewHost) {
  const { root } = host;
  let last: { at: number; report: WorktreeReport } | undefined;
  // Requests while one report is being made share it.
  let making: Promise<WorktreeReport> | undefined;
  const seen = new Map<string, { at: number; state: WorktreeState }>();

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

  function listed(report: WorktreeReport, stages: Map<string, StagePlace[]>) {
    const active = report.worktrees.filter((item) => item.active);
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
  // Where words for this worktree's agent go: its latest session, live, resumed or copied.
  async function routeOf(target: WorktreeState, call: WorktreeCall): Promise<{ session?: SessionRow; route: Route }> {
    const [session] = target.sessions;
    if (!session)
      return {
        route: {
          how: 'copy',
          subtitle: 'No agent session is on record in this worktree. Copy this for the agent you start there.',
        },
      };
    const full = host.sessions().find((one) => one.id === session.id);
    const cli = await host.cli(session.agent).catch(() => undefined);
    return {
      session,
      route: routeFor({
        agent: session.agent,
        sessionId: session.id,
        agentName: agentName(session.agent),
        state: session.state ?? 'done',
        reachable: call.live(session.id),
        terminal: !!host.terminal,
        ...(cli ? { cli } : {}),
        ...(session.agent === 'antigravity' && !/antigravity-cli/.test(full?.logPath ?? '')
          ? { resumable: false }
          : {}),
      }),
    };
  }

  async function request(value: Record<string, unknown>, call: WorktreeCall): Promise<void> {
    const req = Number(value.req) || 0;
    const { steps, stages } = stepsOf(call.map);
    if (value.type === 'map/worktrees') {
      const answer = listed(await reportNow(call.map), stages);
      // The page sends back the tag it drew: unchanged, it is told only that.
      const tag = crypto
        .createHash('sha1')
        .update(JSON.stringify(answer, (key, item) => (key === 'lastAt' ? undefined : item)))
        .digest('hex')
        .slice(0, 12);
      call.post('worktrees', value.tag === tag ? { req, tag, same: true } : { req, tag, ...answer });
      return;
    }
    const name = String(value.name ?? '');
    const find = (report: WorktreeReport) => report.worktrees.find((item) => item.name === name);
    if (value.type === 'map/worktreeReview') {
      const report = last && host.now() - last.at < 3000 ? last.report : await reportNow(call.map);
      const target = find(report);
      if (!target) {
        call.post('worktreeReview', { req, name, error: 'This worktree is gone.' });
        return;
      }
      const review = await reviewOf(target, { report, stages, steps, db: host.database() });
      const { route, session } = await routeOf(target, call);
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
        message: followUp(review),
        route: { how: route.how, subtitle: route.subtitle, manual: !!route.manual },
        ...(session ? { to: agentName(session.agent) } : {}),
      });
      return;
    }
    // Send to agent (your click): the words you left in the box, to the session that works there.
    const text = String(value.text ?? '')
      .trim()
      .slice(0, 8000);
    const say = (ok: boolean, notice: string, extra: Record<string, unknown> = {}) =>
      call.post('worktreeSent', { req, name, ok, notice, ...extra });
    if (!text) return say(false, 'Write what to send first.');
    if (!host.trusted()) return say(false, 'Trust this workspace to send to an agent. Copy the message instead.');
    const target = find(last?.report ?? (await reportNow(call.map)));
    if (!target) return say(false, 'This worktree is gone.');
    const { session, route } = await routeOf(target, call);
    const to = session ? agentName(session.agent) : 'the agent';
    const logged = () =>
      appendHandoff(root, {
        kind: 'follow_up',
        id: `f-${crypto.randomBytes(4).toString('hex')}`,
        at: host.now(),
        by: 'You',
        worktree: target.name,
        path: target.path,
        task: text,
      });
    if (route.how === 'live') {
      if (!(await call.type(text)))
        return say(false, `${to}’s session could not be reached. Copy the message instead.`);
      logged();
      return say(true, `Sent to ${to}’s running session.`);
    }
    if (route.how === 'resume' && route.command) {
      const command = `${route.command} ${shellQuote(text)}`;
      if (route.manual || !host.terminal)
        return say(false, `Run this in ${target.name} to send it.`, {
          command: `cd ${shellQuote(target.path)} && ${command}`,
        });
      host.terminal(target.path, command, `${to} · ${target.name}`);
      logged();
      return say(true, `Sent: ${to}’s session was resumed in a terminal in ${target.name}.`);
    }
    return say(false, route.subtitle, { copy: true });
  }
  return { request };
}
