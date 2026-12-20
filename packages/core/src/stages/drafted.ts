// biome-ignore-all lint/suspicious/noExplicitAny: map rows are untyped until C12.
// Steps that joined the map with no model call (reconcile.ts growth) carry a draft: their
// saved pseudocode's title, else their docstring, else their name in words, in the stage of
// the step they joined under. Each is recorded here (meta, no schema change) with its text
// and stage, so the local agent works only on those: first it words a weak draft, then it
// checks which stage the step belongs in (once). A step whose text or stage is no longer
// what was recorded (a cloud refresh or the founder changed it since) or that has founder
// text (db.stepTexts) leaves the record and is never touched again. Another stage is only
// ever suggested: the step moves when the founder approves (answerMove).

// Words a small model once copied from its instructions instead of saying what the step does
// (an example sentence they used to give), or three or more words lifted from those rules:
// such a step is worded again.
const COPIED = ['check the payment went through'];
const STEP_TEXT_RULES = [
  'Write for someone who does not read code: no function, variable or file names, no jargon.',
  'One short phrase with no commas, starting with a verb such as check, build, save or send.',
  'If unsure, say what it most likely does.',
];
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export function copiesInstructions(text: string): boolean {
  const said = plain(text);
  if (!said) return false;
  if (COPIED.includes(said)) return true;
  return said.split(' ').length >= 3 && STEP_TEXT_RULES.some((rule) => ` ${plain(rule)} `.includes(` ${said} `));
}

export type DraftSource = 'pseudocode' | 'docstring' | 'name';
export interface DraftEntry {
  what: string;
  from: DraftSource;
  // file#symbol of the step it joined under (its caller) or beside (its neighbour).
  caller?: string;
  // The stage it joined.
  stage?: string;
  // The local model has worded it (what is now its words); placing is next.
  worded?: boolean;
  // Its place is settled: it is nested under a step that was placed, and moved with it.
  placed?: boolean;
  // A move to another stage waits for the founder's answer.
  asked?: boolean;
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
export interface StageChoice {
  id: string;
  name: string;
  gist?: string;
  // Its steps' words, in order (the step being placed left out).
  steps: string[];
}
export interface UnplacedStep extends DraftedStep {
  // Every unpinned stage of the part, its own first.
  stages: StageChoice[];
}

const KEY = (workflowId: string) => `map:drafted:${workflowId}`;
// Drafts worth a model's words: a name in words is weak and a docstring is the author's
// shorthand; a pseudocode title was already written by a model.
const REWRITE: DraftSource[] = ['name', 'docstring'];
// Words still to write: a weak draft, or words the model copied from its instructions
// (worded again; where it belongs is checked after).
const needsWords = (entry: DraftEntry) =>
  (!entry.worded && REWRITE.includes(entry.from)) || (!!entry.worded && copiesInstructions(entry.what));
// A stage shows at most this many steps (as in reconcile.ts and generate.ts).
const MAX_STAGE_STEPS = 40;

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
const keyOf = (step: any) => `${step.file}#${step.symbol}`;

// Called by reconcile in its insert transaction. A step with founder text is no draft.
export function recordDrafts(
  db: any,
  workflowId: string,
  entries: ({ file: string; symbol: string } & DraftEntry)[],
): void {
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

// Whether a step is still as recorded: on the map, in the same stage, no founder text, the
// same words.
function stillOurs(db: any, workflowId: string, key: string, entry: DraftEntry, steps: any[]) {
  const step = steps.find((row) => keyOf(row) === key);
  return step &&
    !db.stepTexts(workflowId)[key] &&
    step.what === entry.what &&
    (entry.stage === undefined || step.stage_id === entry.stage)
    ? step
    : undefined;
}

// Each recorded step that is still as recorded; the rest leave the record.
function recorded(db: any): { workflow: any; key: string; entry: DraftEntry; step: any; steps: any[] }[] {
  const out: { workflow: any; key: string; entry: DraftEntry; step: any; steps: any[] }[] = [];
  if (!db) return out;
  for (const workflow of db.workflows()) {
    const all = read(db, workflow.id);
    const keys = Object.keys(all);
    if (!keys.length) continue;
    const steps = db.steps(workflow.id);
    let pruned = false;
    for (const key of keys) {
      const entry = all[key] as DraftEntry;
      const step = stillOurs(db, workflow.id, key, entry, steps);
      if (step) out.push({ workflow, key, entry, step, steps });
      else {
        delete all[key];
        pruned = true;
      }
    }
    if (pruned && !db.readOnly)
      try {
        write(db, workflow.id, all);
      } catch {
        /* Pruned on the next look. */
      }
  }
  return out;
}

function described(db: any, workflowId: string, entry: DraftEntry, step: any, steps: any[]): DraftedStep {
  const caller = entry.caller ? steps.find((row: any) => keyOf(row) === entry.caller) : undefined;
  return {
    ...entry,
    part: workflowId,
    stage: step.stage_id,
    stageName: db.stage(workflowId, step.stage_id)?.name ?? step.stage_id,
    file: step.file,
    symbol: step.symbol,
    ...(step.line_start ? { line_start: step.line_start } : {}),
    ...(step.line_end ? { line_end: step.line_end } : {}),
    ...(caller?.what ? { callerWhat: caller.what } : {}),
  };
}

// Drafted steps the local agent may reword, the weakest first (a name, then a docstring).
export function draftedSteps(db: any): DraftedStep[] {
  return recorded(db)
    .filter(({ entry }) => needsWords(entry))
    .map(({ workflow, entry, step, steps }) => described(db, workflow.id, entry, step, steps))
    .sort((a, b) => REWRITE.indexOf(a.from) - REWRITE.indexOf(b.from));
}

// The step and the steps nested under it (those right after it, deeper): they move together.
function blockOf(stageSteps: any[], key: string): any[] {
  const at = stageSteps.findIndex((row) => keyOf(row) === key);
  if (at < 0) return [];
  const root = stageSteps[at];
  let end = at + 1;
  while (end < stageSteps.length && (stageSteps[end].depth || 0) > (root.depth || 0)) end++;
  return stageSteps.slice(at, end);
}

// Steps whose words are settled (worded by the local model, or a pseudocode title) and whose
// place has not been checked yet, with the stages of their part to choose from. A step in a
// pinned stage stays: the founder fixed that stage.
export function unplacedSteps(db: any): UnplacedStep[] {
  const out: UnplacedStep[] = [];
  const all = recorded(db);
  const pending = new Set(all.map((item) => `${item.workflow.id}|${item.key}`));
  for (const { workflow, key, entry, step, steps } of all) {
    if (entry.placed || entry.asked || needsWords(entry)) continue;
    // A step that called it is placed first: it may take this one along.
    if (entry.caller && pending.has(`${workflow.id}|${entry.caller}`)) continue;
    const stages = db.stages(workflow.id).filter((stage: any) => !stage.pinned);
    if (!stages.some((stage: any) => stage.id === step.stage_id) || stages.length < 2) continue;
    const moving = new Set(blockOf(db.steps(workflow.id, step.stage_id), key).map(keyOf));
    const choices: StageChoice[] = stages.map((stage: any) => ({
      id: stage.id,
      name: stage.name,
      ...(stage.gist ? { gist: stage.gist } : {}),
      steps: db
        .steps(workflow.id, stage.id)
        .filter((row: any) => !moving.has(keyOf(row)))
        .map((row: any) => row.what || row.symbol),
    }));
    choices.sort((a, b) => Number(b.id === step.stage_id) - Number(a.id === step.stage_id));
    out.push({ ...described(db, workflow.id, entry, step, steps), stages: choices });
  }
  return out;
}

// The local agent's words replace a draft, only if the step is still as recorded (checked
// again here: a refresh may have landed while the model was writing). Its place is checked
// next.
export function settleDraft(db: any, workflowId: string, file: string, symbol: string, what: string): boolean {
  if (!db || db.readOnly) return false;
  let done = false;
  db.transaction(() => {
    const all = read(db, workflowId);
    const key = `${file}#${symbol}`;
    const entry = all[key];
    if (!entry) return;
    const step = stillOurs(db, workflowId, key, entry, db.steps(workflowId));
    if (!step) {
      delete all[key];
      write(db, workflowId, all);
      return;
    }
    // Placed already (with the step it is nested under): nothing left to do for it. New words
    // for a step already asked about: its place is checked again under them (the watcher
    // withdraws the question that quoted the old words).
    if (entry.placed) delete all[key];
    else {
      const { asked: _asked, ...rest } = entry;
      all[key] = { ...rest, what, worded: true, stage: step.stage_id };
    }
    write(db, workflowId, all);
    // A write to steps moves the map's revision and says which stage changed.
    db.touch(workflowId, step.stage_id);
    db.run(
      'UPDATE steps SET what = ? WHERE workflow_id = ? AND file = ? AND symbol = ?',
      what,
      workflowId,
      file,
      symbol,
    );
    done = true;
  });
  return done;
}

// A move suggested to the founder: the step waits for the answer (not asked again).
export function markAsked(db: any, workflowId: string, file: string, symbol: string): void {
  if (!db || db.readOnly) return;
  db.transaction(() => {
    const all = read(db, workflowId);
    const key = `${file}#${symbol}`;
    if (!all[key]) return;
    all[key] = { ...all[key], asked: true };
    write(db, workflowId, all);
  });
}

// The founder's answer to a suggested move: yes moves it (if it is still as recorded),
// dismiss keeps it where it is. Either way the step's place is settled. Returns the stage
// it moved to.
export function answerMove(
  db: any,
  place: { part?: string; file?: string; symbol?: string; to?: string; after?: number | null },
  action: 'yes' | 'dismiss',
): string | undefined {
  if (!place.part || !place.file || !place.symbol) return undefined;
  return placeStep(
    db,
    place.part,
    place.file,
    place.symbol,
    action === 'yes' && place.to ? { stage: place.to, after: place.after ?? null } : undefined,
  );
}

// Move a step to the given stage (with the steps nested under it), after the given step of
// that stage (1-based) or last; no stage: it stays. Either way its place is settled and it
// leaves the record. Never into or out of a pinned stage, never past a full stage, and only
// while the step is still as recorded. Returns the stage it moved to.
export function placeStep(
  db: any,
  workflowId: string,
  file: string,
  symbol: string,
  choice: { stage: string; after?: number | null } | undefined,
): string | undefined {
  if (!db || db.readOnly) return undefined;
  let moved: string | undefined;
  db.transaction(() => {
    const all = read(db, workflowId);
    const key = `${file}#${symbol}`;
    const entry = all[key];
    if (!entry) return;
    delete all[key];
    const step = stillOurs(db, workflowId, key, entry, db.steps(workflowId));
    const fromSteps = step ? db.steps(workflowId, step.stage_id) : [];
    const block = step ? blockOf(fromSteps, key) : [];
    // The steps nested under it go where it goes: their place is settled too.
    const settle = (stageId: string) => {
      for (const row of block.slice(1)) {
        const nested = all[keyOf(row)];
        if (!nested) continue;
        // Worded already (or never to be): nothing left to do for it.
        if (nested.worded || !REWRITE.includes(nested.from)) delete all[keyOf(row)];
        else all[keyOf(row)] = { ...nested, stage: stageId, placed: true };
      }
      write(db, workflowId, all);
    };
    if (!step || !choice || choice.stage === step.stage_id) return settle(step?.stage_id);
    const from = db.stage(workflowId, step.stage_id);
    const to = db.stage(workflowId, choice.stage);
    if (!from || !to || from.pinned || to.pinned) return settle(step.stage_id);
    const toSteps = db.steps(workflowId, to.id);
    if (!block.length || toSteps.length + block.length > MAX_STAGE_STEPS) return settle(step.stage_id);
    const after = Number.isInteger(choice.after) ? (choice.after as number) : 0;
    const anchor = after >= 1 && after <= toSteps.length ? toSteps[after - 1] : undefined;
    const depth = anchor ? anchor.depth || 0 : 0;
    const shift = depth - (block[0].depth || 0);
    const moving = block.map((row: any, index: number) => ({
      ...row,
      depth: Math.max(0, Math.min(2, (row.depth || 0) + shift)),
      // The root sits beside its new neighbour; the rest stay under the root.
      ...(index === 0 ? { parent: anchor?.parent || null } : {}),
    }));
    const at = anchor ? after : toSteps.length;
    const keys = new Set(block.map(keyOf));
    db.setSteps(
      workflowId,
      from.id,
      fromSteps.filter((row: any) => !keys.has(keyOf(row))),
    );
    db.setSteps(workflowId, to.id, [...toSteps.slice(0, at), ...moving, ...toSteps.slice(at)]);
    settle(to.id);
    moved = to.id;
  });
  return moved;
}
