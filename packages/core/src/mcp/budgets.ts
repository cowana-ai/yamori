// Token budgets and caps for the MCP answers (core spec §5.3). Contract tests fail
// when a fixture answer goes over its budget.
import { estimateTokens } from '../shared/tokens.ts';

export const BUDGETS = {
  instructions: 100,
  // Ten lean tools: 1050 for the first eight, plus the 270 task_brief and review_worktree add.
  toolsList: 1320,
  error: 80,
  explainFile: { outline: 500, block: 1200, full: 4000, missing: 40 },
  // find v2 answers whole functions: still far below one more round trip (15–40k tokens).
  find: { code: 3500, brief: 400 },
  // Brief room for every part of a dozen-part system with its calls, and for a stage's steps
  // with who calls it, its files and its AI calls (from 400 and 600 before wiring).
  listStages: { brief: 600, full: 1500 },
  getStage: { brief: 800, full: 2500, pseudocode: 6000 },
  whatChanged: { normal: 500, most: 2000 },
  addNote: 30,
  proposeChange: 800,
  // Up to 5 earlier sessions, a few lines each.
  pastSessions: { brief: 600 },
  // A worker's brief: scope, the stages' steps and notes, earlier work, who else is there.
  taskBrief: 1500,
  reviewWorktree: 1500,
} as const;

export const CAPS = {
  // get_stage detail full: the steps with logic listed, then a count.
  logicFull: 4,
  outlineBlocks: 40,
  relations: 3,
  stages: 30,
  parts: 12,
  steps: 25,
  notesChars: 1200,
  pseudocodeChars: 1500,
  proposeSteps: 12,
  proposeConstraints: 8,
  // Lines per list of a stage's or part's wiring (callers, calls, files, AI calls).
  wiringBrief: 4,
  wiringFull: 10,
} as const;

export const tokens = (text: string): number => estimateTokens(text, 'claude');

// No nulls, no undefined, no empty strings, arrays or objects. Numbers (0 too) and
// booleans stay.
export function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prune).filter((item) => item !== undefined);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const kept = prune(item);
      if (kept === undefined || kept === null || kept === '') continue;
      if (Array.isArray(kept) && !kept.length) continue;
      if (typeof kept === 'object' && !Array.isArray(kept) && !Object.keys(kept as object).length) continue;
      out[key] = kept;
    }
    return out;
  }
  return value === null ? undefined : value;
}

// Minified JSON, as every tool answers (one text block, no structuredContent).
export const compact = (value: unknown): string => JSON.stringify(prune(value));

// Shrinks `value` one step at a time until its JSON fits the budget, or nothing more
// can go. `shrink` returns false when it has nothing left to drop.
export function fit<T>(value: T, budget: number, shrink: (value: T) => boolean): T {
  for (let i = 0; i < 500 && tokens(compact(value)) > budget; i++) if (!shrink(value)) break;
  return value;
}

// One entry fewer in a list that ends in "+N more": the dropped one is counted there. False
// when only `keep` entries are left.
export function less(list: string[] | undefined, keep = 1): boolean {
  if (!list) return false;
  const tail = /^\+(\d+) more$/.exec(list[list.length - 1] ?? '');
  const shown = tail ? list.length - 1 : list.length;
  if (shown <= keep) return false;
  const more = (tail ? Number(tail[1]) : 0) + 1;
  list.splice(shown - 1, list.length - shown + 1, `+${more} more`);
  return true;
}

export const clip = (text: string | undefined, max: number): string | undefined =>
  text === undefined || text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;

export const clipLines = (text: string | undefined, max: number): string | undefined => {
  if (text === undefined) return undefined;
  const lines = text.split('\n');
  return lines.length <= max ? text : [...lines.slice(0, max), '…'].join('\n');
};
