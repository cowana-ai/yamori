// A plan from an agent's own plan mode, turned into steps on the map by a model: one step per
// file the plan changes, creates or removes, with a title that says what changes there.
// Agents write plans as they like: several files in one bullet, paths with "…" in them, files
// named only as an example ("like trace.py does"), sections about branches and checks. The
// Markdown reading in the extension (vscode src/project/native-plans.js planFromMarkdown) is
// the fallback when there is no model.
//
// The model only picks: each file it gives must be named in the plan, and a mapped file must be
// one of the map's files that match a name in the plan (FILES ON THE MAP below). Code finds the
// lines (a line the plan gives, else the function it names, else the whole file). A file that
// is not on the map and not new is listed as not on the map, never made a new file.
//
// One cheap model call per plan, cached outside the repo by the plan's hash
// (~/.yamori/plans/<repo-id>-steps.json): both map hosts read the same answer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';

export interface PlanStepItem {
  file: string;
  kind: 'change' | 'new' | 'remove' | 'leave';
  title: string;
  change: string;
  symbol: string;
  line: number;
}
// A step as the plan store takes it (project/plan.ts normalizePlan).
export interface PlacedStep {
  file: string;
  title: string;
  change: string;
  why: string;
  startLine?: number;
  endLine?: number;
  newFile?: true;
  status?: 'skipped';
}
export interface PlacedSteps {
  steps: PlacedStep[];
  // Files the plan changes that are not on the map: "file: what changes".
  unplaced: string[];
}

interface Def {
  name: string;
  start: number;
  end: number;
}
interface Graph {
  files: Record<string, { lines?: number; defs?: Def[] }>;
}

const MAX_STEPS = 30;
const PLAN_CHARS = 12000;
const one = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

// Names that look like files in a plan: a/b/c.py, c.py, `a/…/c.py`, a/.../c.py (with :12 or
// :12-30 after it, which is left out here).
const NAME = /(?:\.{0,2}\/)?[\w@.-]+(?:\/(?:[\w@.-]+|…))*\.[A-Za-z][\w]{0,7}\b/g;
// Without ./, ../ or / before it ("<repo>/assets/x.md") or punctuation after it.
const tidyName = (raw: string) => raw.replace(/^\.{0,2}\//, '').replace(/[.,;:]+$/, '');
const KINDS = 'py js mjs cjs ts tsx jsx md mdx json yaml yml toml go rs java kt rb php sh css scss html sql swift c h cpp cs txt cfg ini'.split(' ');
export function namesIn(plan: string, graph?: Graph): string[] {
  // Extensions of code and docs, and of the map's own files ("e.g." is not a file).
  const kinds = new Set([...KINDS, ...Object.keys(graph?.files || {}).map((rel) => rel.split('.').pop() || '')]);
  const out = new Set<string>();
  for (const match of String(plan).matchAll(NAME)) {
    const name = tidyName(match[0]);
    if (!kinds.has(name.split('.').pop() || '')) continue;
    out.add(name);
  }
  return [...out];
}

/** The map's files a name in a plan can mean: the file itself, else by its end or its "…" gap. */
export function filesFor(name: string, graph: Graph): string[] {
  const files = Object.keys(graph?.files || {});
  const clean = tidyName(name);
  if (Object.hasOwn(graph?.files || {}, clean)) return [clean];
  const gap = clean.split(/\/(?:\.\.\.|…)\//);
  if (gap.length === 2) {
    const [head, tail] = gap as [string, string];
    return files.filter((rel) => rel.startsWith(`${head}/`) && rel.endsWith(`/${tail}`));
  }
  return files.filter((rel) => rel.endsWith(`/${clean}`));
}

export const PLAN_STEPS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      maxItems: MAX_STEPS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'kind', 'title', 'change', 'symbol', 'line'],
        properties: {
          file: { type: 'string', maxLength: 300 },
          kind: { type: 'string', enum: ['change', 'new', 'remove', 'leave'] },
          title: { type: 'string', maxLength: 100 },
          change: { type: 'string', maxLength: 400 },
          symbol: { type: 'string', maxLength: 120 },
          line: { type: 'integer', minimum: 0 },
        },
      },
    },
  },
} as const;

/** The model's task: the plan's steps, one per file it changes, over the map's own file names. */
export function planStepsTask(plan: string, graph: Graph): { prompt: string; schema: typeof PLAN_STEPS_SCHEMA } {
  const lines: string[] = [];
  for (const name of namesIn(plan, graph)) {
    const found = filesFor(name, graph);
    if (found.length) lines.push(`${name} → ${found.slice(0, 6).join(', ')}${found.length > 6 ? ', …' : ''}`);
    else lines.push(`${name} → not on the map`);
    if (lines.length >= 150) break;
  }
  return {
    prompt: `A coding agent wrote this plan before changing any code. List its steps for a map of the code: one step for each file the plan changes, creates or removes.
- file: the file's exact path from FILES ON THE MAP when the plan means one of them (use the plan's sections and folders to pick between several); otherwise the path as the plan writes it.
- kind: change, new (the plan creates the file), remove (the plan deletes the file), or leave (the plan says to leave this file as it is).
- title: what changes in this file, in a few plain words, starting with a verb. No file names.
- change: what the plan says to do in this file, in one or two sentences, in the plan's own terms.
- symbol: the function, class or setting the change is in, as the plan names it; empty if none.
- line: the line number the plan gives for this change in this file; 0 if none.
A bullet that changes three files is three steps. Two changes to different functions of one file may be two steps. Tests the plan adds or changes are steps.
Leave out: files the plan names only as an example, a pattern to copy or background ("the way X does", "like X finds Y"); context, verification, commands to run, branches, pull requests and rollout.
At most ${MAX_STEPS} steps, in the plan's order.

FILES ON THE MAP (name in the plan → the map's files it can mean):
${lines.join('\n') || '(the plan names no files)'}

THE PLAN:
${clip(String(plan), PLAN_CHARS)}`,
    schema: PLAN_STEPS_SCHEMA,
  };
}

/** The model's list as read: well-formed items only, each naming a file the plan names. */
export function parsePlanSteps(raw: string, plan: string): PlanStepItem[] {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const text = String(plan);
  const kinds = ['change', 'new', 'remove', 'leave'];
  return (Array.isArray(value?.steps) ? value.steps : [])
    .map((item: any) => ({
      file: tidyName(one(item?.file, 300)),
      kind: kinds.includes(item?.kind) ? item.kind : 'change',
      title: one(item?.title, 100),
      change: one(item?.change, 400),
      symbol: one(item?.symbol, 120).replace(/\(\)$/, ''),
      line: Number.isInteger(item?.line) && item.line > 0 ? item.line : 0,
    }))
    .filter((item: PlanStepItem) => item.file && item.title && text.includes(path.posix.basename(item.file)))
    .slice(0, MAX_STEPS);
}

// The innermost function or class holding a line; a name (Owner.name) as the plan writes it.
function defAt(defs: Def[], line: number) {
  return defs
    .filter((def) => def.start <= line && def.end >= line)
    .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
}
function defNamed(defs: Def[], symbol: string) {
  const parts = symbol.split('.');
  const name = parts.pop();
  const owner = parts.pop();
  const outer = owner ? defs.find((def) => def.name === owner) : undefined;
  return defs.find((def) => def.name === name && (!outer || (def.start >= outer.start && def.end <= outer.end)));
}
// A new file the plan creates: a path with a file name ("tests/" or "mla/tests" is a folder).
const safeNew = (file: string) =>
  file.length <= 500 &&
  /\.[A-Za-z][\w]{0,7}$/.test(path.posix.basename(file)) &&
  !/[\\:\0]/.test(file) &&
  !file.startsWith('/') &&
  file.split('/').every((part) => part && part !== '.' && part !== '..' && part !== '…');

/** The model's steps on the map: mapped files with their lines, new files, the rest not on the map. */
export function placeSteps(items: PlanStepItem[], graph: Graph): PlacedSteps {
  const steps: PlacedStep[] = [];
  const unplaced: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const found = filesFor(item.file, graph);
    const file = found.length === 1 ? found[0] : undefined;
    const base: PlacedStep = { file: file ?? item.file, title: item.title, change: item.change || item.title, why: '' };
    if (file) {
      const entry = graph.files[file];
      const defs = entry?.defs || [];
      const lines = entry?.lines || 0;
      const at = item.line && item.line <= lines ? item.line : 0;
      const def = at ? defAt(defs, at) : item.symbol ? defNamed(defs, item.symbol) : undefined;
      if (def) Object.assign(base, { startLine: def.start, endLine: def.end });
      else if (at) Object.assign(base, { startLine: at, endLine: at });
      if (item.kind === 'leave') base.status = 'skipped';
    } else if (item.kind === 'new' && safeNew(item.file)) Object.assign(base, { newFile: true, startLine: 0, endLine: 0 });
    else {
      const words = `${item.file}: ${item.title}`;
      if (!unplaced.includes(words)) unplaced.push(words);
      continue;
    }
    const key = `${base.file}\u0000${base.startLine ?? ''}\u0000${base.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(base);
  }
  return { steps, unplaced };
}

/** The model's list for each plan (by the plan's hash), outside the repo. */
export class PlanStepsStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'plans', `${repoId(root)}-steps.json`);
  }
  private all(): Record<string, PlanStepItem[]> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      return {};
    }
  }
  get(hash: string): PlanStepItem[] | undefined {
    const found = this.all()[hash];
    return Array.isArray(found) ? found : undefined;
  }
  set(hash: string, items: PlanStepItem[]): void {
    const data = this.all();
    data[hash] = items;
    const keys = Object.keys(data);
    for (const old of keys.slice(0, Math.max(0, keys.length - 100))) delete data[old];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }
}

/**
 * A plan's steps read by a model (`ask`: the map's own AI CLI, the cheap model), placed on the
 * map; cached by the plan's hash. Undefined with no model, when it fails or takes longer than
 * `timeoutMs`, or when it finds no step: the caller reads the plan's Markdown instead.
 */
export async function readPlanSteps({
  root,
  hash,
  plan,
  graph,
  ask,
  home,
  timeoutMs = 60_000,
}: {
  root: string;
  hash: string;
  plan: string;
  graph: Graph;
  ask?: (prompt: string, schema: object) => Promise<string>;
  home?: string;
  timeoutMs?: number;
}): Promise<PlacedSteps | undefined> {
  const store = new PlanStepsStore(root, home ? { home } : {});
  let items = store.get(hash);
  if (!items) {
    if (!ask) return undefined;
    const task = planStepsTask(plan, graph);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the model took too long')), timeoutMs);
        timer.unref?.();
      });
      items = parsePlanSteps(await Promise.race([ask(task.prompt, task.schema), late]), plan);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
    if (!items.length) return undefined;
    store.set(hash, items);
  }
  const placed = placeSteps(items, graph);
  return placed.steps.length ? placed : undefined;
}
