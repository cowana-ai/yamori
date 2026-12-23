// What task_brief and review_worktree both read: the worktrees with their changes (project/
// worktrees.ts), the map's stages by file, and the agent sessions on record. Reads only; the
// store is opened read-only, and a project without a map or sessions still gets the git facts.
import {
  type SessionRow,
  type StagePlace,
  stagesByFile,
  type WorktreeReport,
  worktreeReport,
} from '../project/worktrees.ts';
import type { Database } from '../stages/sqlite.ts';
import { openStore } from './past-sessions.ts';

export interface StepRow {
  part: string;
  stage: string;
  file: string;
  symbol: string;
  what: string;
}
export interface WorktreeFacts {
  report: WorktreeReport;
  stages: Map<string, StagePlace[]>;
  steps: StepRow[];
  // "Shop › Work out the price", for a stage by part and stage id.
  label(place: StagePlace): string;
}

function rows(db: Database | undefined, sql: string): Record<string, unknown>[] {
  if (!db) return [];
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } catch {
    return [];
  }
}

export async function worktreeFacts(root: string, now: number): Promise<WorktreeFacts> {
  const db = openStore(root);
  try {
    const all = (sql: string) => rows(db, sql);
    const stages = stagesByFile({ all });
    const sessions = all(
      'SELECT id, agent, cwd, title, started_at, last_event_at, state FROM agent_sessions WHERE parent_id IS NULL',
    ).map(
      (row): SessionRow => ({
        id: String(row.id),
        agent: String(row.agent),
        cwd: String(row.cwd ?? ''),
        title: String(row.title ?? ''),
        startedAt: Number(row.started_at) || 0,
        lastEventAt: Number(row.last_event_at) || 0,
        state: String(row.state ?? ''),
      }),
    );
    const steps = all('SELECT workflow_id AS part, stage_id AS stage, file, symbol, what FROM steps').map(
      (row): StepRow => ({
        part: String(row.part),
        stage: String(row.stage),
        file: String(row.file),
        symbol: String(row.symbol),
        what: String(row.what ?? ''),
      }),
    );
    const names = new Map<string, string>();
    for (const row of all('SELECT id, name FROM workflows')) names.set(String(row.id), String(row.name || row.id));
    for (const row of all('SELECT workflow_id, id, name FROM stages'))
      names.set(`${row.workflow_id}/${row.id}`, String(row.name || row.id));
    return {
      report: await worktreeReport(root, { sessions, stages, now }),
      stages,
      steps,
      label: ({ part, stage }) => `${names.get(part) ?? part} › ${names.get(`${part}/${stage}`) ?? stage}`,
    };
  } finally {
    db?.close();
  }
}

/** `name (branch)`, or the name alone when the branch says the same. */
export const called = (worktree: { name: string; branch?: string }): string =>
  worktree.branch && worktree.branch !== worktree.name ? `${worktree.name} (${worktree.branch})` : worktree.name;
