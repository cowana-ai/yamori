// biome-ignore-all lint/suspicious/noExplicitAny: map rows are untyped until C12.
// Steps that joined the map with no model call (reconcile.ts growth) carry a draft: their
// saved pseudocode's title, else their docstring, else their name in words. Each draft is
// recorded here (meta, no schema change) with the text it was given, so the local agent
// rewrites only drafts: a step whose text is no longer that draft (a cloud refresh or the
// founder wrote it since) or that has founder text (db.stepTexts) is never touched.
export type DraftSource = 'pseudocode' | 'docstring' | 'name';
export interface DraftEntry {
  what: string;
  from: DraftSource;
  // file#symbol of the step it joined under (its caller) or beside (its neighbour).
  caller?: string;
}
export interface DraftedStep extends DraftEntry {
  part: string;
  stage: string;
  stageName: string;
  file: string;
  symbol: string;
  line_start?: number;
  line_end?: number;
  // The caller step's text as the map shows it now.
  callerWhat?: string;
}

const KEY = (workflowId: string) => `map:drafted:${workflowId}`;
// Drafts worth a model's words: a name in words is weak and a docstring is the author's
// shorthand; a pseudocode title was already written by a model.
const REWRITE: DraftSource[] = ['name', 'docstring'];

function read(db: any, workflowId: string): Record<string, DraftEntry> {
  try {
    const value = JSON.parse(db.meta(KEY(workflowId)) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}
const write = (db: any, workflowId: string, all: Record<string, DraftEntry>) =>
  db.setMeta(KEY(workflowId), Object.keys(all).length ? JSON.stringify(all) : null);

// Called by reconcile in its insert transaction. A step with founder text is no draft.
export function recordDrafts(db: any, workflowId: string, entries: ({ file: string; symbol: string } & DraftEntry)[]): void {
  if (!entries.length) return;
  const all = read(db, workflowId);
  const founder = db.stepTexts(workflowId);
  for (const { file, symbol, ...entry } of entries) {
    const key = `${file}#${symbol}`;
    if (founder[key]) delete all[key];
    else all[key] = entry;
  }
  write(db, workflowId, all);
}

// Whether a step still shows its draft: on the map, no founder text, the same words.
function stillDraft(db: any, workflowId: string, key: string, entry: DraftEntry, steps: any[]) {
  const step = steps.find((row) => `${row.file}#${row.symbol}` === key);
  return step && !db.stepTexts(workflowId)[key] && step.what === entry.what ? step : undefined;
}

// Drafted steps the local agent may reword, the weakest first (a name, then a docstring).
// Entries that are no longer drafts are dropped as they are found.
export function draftedSteps(db: any): DraftedStep[] {
  const out: DraftedStep[] = [];
  if (!db) return out;
  for (const workflow of db.workflows()) {
    const all = read(db, workflow.id);
    const keys = Object.keys(all);
    if (!keys.length) continue;
    const steps = db.steps(workflow.id);
    let pruned = false;
    for (const key of keys) {
      const entry = all[key] as DraftEntry;
      const step = stillDraft(db, workflow.id, key, entry, steps);
      if (!step) {
        delete all[key];
        pruned = true;
        continue;
      }
      if (!REWRITE.includes(entry.from)) continue;
      const caller = entry.caller ? steps.find((row: any) => `${row.file}#${row.symbol}` === entry.caller) : undefined;
      out.push({
        ...entry,
        part: workflow.id,
        stage: step.stage_id,
        stageName: db.stage(workflow.id, step.stage_id)?.name ?? step.stage_id,
        file: step.file,
        symbol: step.symbol,
        ...(step.line_start ? { line_start: step.line_start } : {}),
        ...(step.line_end ? { line_end: step.line_end } : {}),
        ...(caller?.what ? { callerWhat: caller.what } : {}),
      });
    }
    if (pruned && !db.readOnly)
      try {
        write(db, workflow.id, all);
      } catch {
        /* Pruned on the next look. */
      }
  }
  return out.sort((a, b) => REWRITE.indexOf(a.from) - REWRITE.indexOf(b.from));
}

// The local agent's words replace a draft, only if the step still shows that draft (checked
// again here: a refresh may have landed while the model was writing). The step is then no
// longer a draft.
export function settleDraft(db: any, workflowId: string, file: string, symbol: string, what: string): boolean {
  if (!db || db.readOnly) return false;
  let done = false;
  db.transaction(() => {
    const all = read(db, workflowId);
    const key = `${file}#${symbol}`;
    const entry = all[key];
    if (!entry) return;
    delete all[key];
    write(db, workflowId, all);
    const step = stillDraft(db, workflowId, key, entry, db.steps(workflowId));
    if (!step) return;
    // A write to steps moves the map's revision and says which stage changed.
    db.touch(workflowId, step.stage_id);
    db.run('UPDATE steps SET what = ? WHERE workflow_id = ? AND file = ? AND symbol = ?', what, workflowId, file, symbol);
    done = true;
  });
  return done;
}
