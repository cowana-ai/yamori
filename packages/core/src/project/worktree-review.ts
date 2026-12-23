// What one worktree changed, as facts: for the review_worktree MCP tool and the map's review
// panel (agentwatch/worktree-view.ts), so both say the same. Functions new or changed against its
// base (stages/branch.ts branchChanges) with the step they are on the map, the files outside its
// brief, the files another worktree changes too, and what its agent sessions show. Read only.
import { eventsOf, pastSession } from '../agentwatch/past.ts';
import { branchChanges } from '../stages/branch.ts';
import type { Database } from '../stages/sqlite.ts';
import graphModule from './graph.cjs';
import {
  driftOf,
  type Handoff,
  handoffFor,
  type Overlap,
  overlapsOf,
  type StagePlace,
  stagesOf,
  type WorktreeReport,
  type WorktreeState,
} from './worktrees.ts';

export interface StepRow {
  part: string;
  stage: string;
  file: string;
  symbol: string;
  what: string;
}
export interface ChangedFunction {
  file: string;
  name: string;
  start: number;
  end: number;
  state: 'new' | 'changed';
  // Its step on the map, when it has one, and what that does.
  place?: StagePlace;
  what?: string;
}
export interface SessionSignals {
  id: string;
  agent: string;
  last: number;
  asked: string;
  // Its last test run: passed, failed with this exit, and whether it edited after it.
  tests?: { cmd: string; exit: number; editedAfter: boolean };
  // It edited files and ran no test at all.
  untested: boolean;
  failed: { cmd: string; exit: number }[];
  problems: string[];
}
export interface WorktreeReview {
  worktree: WorktreeState;
  base?: string;
  commits: number;
  uncommitted: number;
  brief?: Handoff;
  changed: ChangedFunction[];
  // Files with no function in them changed (or that Yamori does not read): their status.
  files: { path: string; status: string }[];
  // Every file it changes.
  paths: string[];
  stages: StagePlace[];
  drift: string[];
  overlaps: Overlap[];
  sessions: SessionSignals[];
}

let indexer: unknown;

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What a session's log shows about its work; undefined when it is not on record. */
export function sessionSignals(db: Database, id: string): SessionSignals | undefined {
  const events = eventsOf(db, id);
  const one = pastSession(db, id, { events });
  if (!one) return undefined;
  const last = events.filter((event) => event.kind === 'run' && event.isTest && event.exit !== undefined).at(-1);
  return {
    id,
    agent: one.agent,
    last: one.ts,
    asked: flat(one.request || one.title),
    ...(last
      ? {
          tests: {
            cmd: flat(last.cmd ?? ''),
            exit: Number(last.exit),
            editedAfter: events.some((event) => event.kind === 'edit' && event.ts > last.ts),
          },
        }
      : {}),
    untested: !last && one.files.length > 0,
    failed: one.failed.map((run) => ({ cmd: flat(run.cmd), exit: run.exit })),
    problems: one.problems,
  };
}

export async function reviewOf(
  target: WorktreeState,
  {
    report,
    stages,
    steps,
    db,
    base = target.base,
    sessions = 3,
  }: {
    report: WorktreeReport;
    stages: Map<string, StagePlace[]>;
    steps: StepRow[];
    db?: Database | undefined;
    base?: string | undefined;
    sessions?: number;
  },
): Promise<WorktreeReview> {
  indexer ||= new graphModule.Indexer();
  const branch = base ? await branchChanges(target.path, { ref: 'HEAD', base, indexer, blame: false }) : undefined;
  const list = branch?.files ?? target.files.map((file) => ({ ...file, defs: [] }));
  const paths = list.map((file) => file.path);
  const byFile = new Map<string, StepRow[]>();
  for (const step of steps) byFile.set(step.file, [...(byFile.get(step.file) ?? []), step]);
  const mapped: ChangedFunction[] = [];
  const other: ChangedFunction[] = [];
  for (const file of list)
    for (const def of file.defs) {
      const step = byFile.get(file.path)?.find((one) => one.symbol === def.name || one.symbol.endsWith(`.${def.name}`));
      (step ? mapped : other).push({
        file: file.path,
        name: def.name,
        start: def.start,
        end: def.end,
        state: def.state,
        ...(step ? { place: { part: step.part, stage: step.stage }, ...(step.what ? { what: step.what } : {}) } : {}),
      });
    }
  const brief = report.handoffs.filter((event) => event.kind === 'task_brief' && handoffFor(event, target)).at(-1);
  // Only what the chosen base leaves counts (a base given by hand may leave less).
  const own = { ...target, files: branch ? target.files.filter((file) => paths.includes(file.path)) : target.files };
  const others = report.worktrees.filter((item) => item.active && item.path !== target.path);
  const found = await overlapsOf([...others, own], stages);
  return {
    worktree: target,
    ...(base ? { base } : {}),
    commits: branch?.commits.length ?? target.ahead,
    uncommitted: target.files.filter((file) => file.uncommitted).length,
    ...(brief ? { brief } : {}),
    changed: [...mapped, ...other],
    files: list.filter((file) => !file.defs.length).map(({ path, status }) => ({ path, status })),
    paths,
    stages: stagesOf(paths, stages),
    drift: driftOf(paths, brief, stages),
    overlaps: found.filter((one) => one.worktrees.includes(target.name)),
    sessions: db ? target.sessions.slice(0, sessions).flatMap((row) => sessionSignals(db, row.id) ?? []) : [],
  };
}
