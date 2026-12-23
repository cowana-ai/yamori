// The run around one AI call, read from the calls (no model): what starts it, the steps from there down
// to it, what its caller runs just before it, the call itself, what runs after it on the way back up, and
// the AI calls that take its answer. Each stop is a box of the map (a step of a stage), so the map can
// number them in the order they run and draw the way between them. Functions the map has no box for are
// passed over; a box of another part that the call only borrows code from is left out, so the run stays
// the one the call's part runs. Nothing here names a project.
import type { Wiring } from './wiring.ts';
import type { FnCall, FnLogic } from './logic.ts';
import type { mapContext } from './flow.ts';
import { logicTools } from './logic-index.ts';
import { whereItSits } from './where.ts';
import { lineageView, usedBy } from './lineage-view.ts';

export type RunRole = 'start' | 'way' | 'before' | 'call' | 'after' | 'next';
export type RunStop = {
  role: RunRole;
  symbol: string;
  file: string;
  line: number;
  // Its box: the part, the stage and the step (file#symbol) the map shows it in.
  part: string;
  partName: string;
  stage: string;
  stageName: string;
  ref: string;
  what?: string;
  // What starts the run, at the first stop: a tool, a command or a route.
  entry?: { kind: string; name: string };
  // The call's inputs this step hands it (the names its prompt gives them: "section", "notes").
  gives?: string[];
  // An AI call that takes this call's answer: the input it takes it as.
  takes?: string;
  // Asks a model itself (another AI call), besides this one.
  ai?: true;
};
export type AiRun = { stops: RunStop[]; also?: { kind: string; name: string }[] };

export const RUN_LIMITS = { before: 4, after: 3, back: 3, next: 3, stops: 20, up: 8 };

type MapContext = ReturnType<typeof mapContext>;

export function runOf({ wiring, map, id }: { wiring: Wiring | undefined; map: MapContext; id: string }): AiRun | undefined {
  if (!wiring?.logic) return undefined;
  // Every function and all its calls when this run read the code (facts), else the saved logic's.
  const facts = wiring.facts, fns: Map<string, FnLogic> = facts?.fns || logicTools(wiring).fns;
  const home = [...fns.values()].find(fn => (fn.ai || []).some(item => item.id === id));
  if (!home) return undefined;
  const callsOf = (key: string): FnCall[] => facts?.calls.get(key) || fns.get(key)?.calls || [];

  // Each function's box: the step the map shows it as, in its part.
  const boxes = new Map<string, { part: string; stage: string; what?: string }>();
  for (const [part, steps] of map.stepsOf) for (const step of steps as any[]) {
    const key = `${step.file}#${step.symbol}`;
    if (step.stage_id && !boxes.has(key)) boxes.set(key, { part, stage: step.stage_id, ...(step.what ? { what: step.what } : {}) });
  }
  const stageName = (part: string, stage: string) => (map.stagesOf.get(part) || []).find((row: any) => row.id === stage)?.name || stage;
  const boxOf = (fn: FnLogic) => boxes.get(`${fn.file}#${fn.symbol}`);
  const ownPart = boxOf(home)?.part || home.part;
  // The AI calls that take its answer, and the input each takes it as.
  const used = usedBy(wiring.lineage, id);
  const stopOf = (fn: FnLogic, role: RunRole, extra: Partial<RunStop> = {}): RunStop | undefined => {
    const box = boxOf(fn);
    if (!box) return undefined;
    const other = (fn.ai || []).some(item => item.id !== id);
    const took = role === 'call' ? undefined : used.find(one => (fn.ai || []).some(item => item.id === one.id));
    if (took) extra = { takes: took.part, ...extra };
    return { role, symbol: fn.symbol, file: fn.file, line: fn.line, part: box.part, partName: map.names.get(box.part) || box.part, stage: box.stage,
      stageName: stageName(box.part, box.stage), ref: `${fn.file}#${fn.symbol}`, ...(box.what ? { what: box.what } : {}), ...(other ? { ai: true as const } : {}), ...extra };
  };

  // What starts the work: each tool, command or route at the function that handles it.
  const entries = new Map<string, { kind: string; name: string }[]>();
  const byFile = new Map<string, FnLogic[]>();
  for (const fn of fns.values()) (byFile.get(fn.file) ?? byFile.set(fn.file, []).get(fn.file))?.push(fn);
  for (const offer of wiring.offers || []) {
    if (offer.kind === 'entry') continue;
    const fn = (byFile.get(offer.site.file) || []).filter(one => one.line <= offer.site.line && one.end >= offer.site.line).sort((a, b) => a.end - a.line - (b.end - b.line))[0];
    if (fn) (entries.get(fn.key) ?? entries.set(fn.key, []).get(fn.key))?.push({ kind: offer.kind, name: offer.name });
  }
  // The way down: from what starts it to the call, else up its first callers as far as they go.
  const where = whereItSits({ home, fns, callsOf, entries, does: () => undefined });
  let way: FnLogic[] = (where.paths[0] || []).flatMap(node => fns.get(node.key) || []);
  if (!way.length) {
    const callersOf = new Map<string, string[]>();
    for (const fn of fns.values()) for (const call of callsOf(fn.key)) if (!call.inner && call.key !== fn.key) (callersOf.get(call.key) ?? callersOf.set(call.key, []).get(call.key))?.push(fn.key);
    const seen = new Set([home.key]);
    // Up the callers in the call's part first: a helper another part borrows is not its run.
    for (let at = home.key, depth = 0; depth < RUN_LIMITS.up; depth++) {
      const callers = (callersOf.get(at) || []).filter(key => !seen.has(key)).flatMap(key => fns.get(key) || []);
      const up = callers.find(fn => boxOf(fn)?.part === ownPart) || callers[0];
      if (!up) break;
      seen.add(up.key);
      way.unshift(up);
      at = up.key;
    }
  }
  way = [...way, home];

  // What a function hands the call: the inputs of its prompt whose sources name it (it builds one, or
  // passes one along). Inputs named for a file or for the call's own text say nothing of a step.
  const gives = new Map<string, string[]>();
  const raw = wiring.lineage?.[id];
  for (const row of raw ? lineageView(raw).rows : []) {
    if (/[./]|^written in the code$|^more inputs$/.test(row.name)) continue;
    const keys = new Set<string>();
    const walk = (value: unknown, depth: number): void => {
      if (!value || typeof value !== 'object' || depth > 40) return;
      if (Array.isArray(value)) { for (const one of value) walk(one, depth + 1); return; }
      const node = value as Record<string, unknown>;
      if (typeof node.symbol === 'string') keys.add(typeof node.key === 'string' ? node.key : node.symbol);
      for (const one of Object.values(node)) walk(one, depth + 1);
    };
    walk(row.chips, 0);
    for (const key of keys) { const list = gives.get(key) ?? gives.set(key, []).get(key) ?? []; if (!list.includes(row.name)) list.push(row.name); }
  }
  const givesOf = (fn: FnLogic) => { const list = [...(gives.get(fn.key) || []), ...(gives.get(fn.symbol) || [])].filter((name, index, all) => all.indexOf(name) === index); return list.length ? { gives: list.slice(0, 4) } : {}; };

  const stops: RunStop[] = [];
  const own = (fn: FnLogic | undefined) => !!fn && boxOf(fn)?.part === ownPart;
  // Down the way: each box once, the first with what starts it.
  const start = way.find(fn => entries.has(fn.key));
  for (const fn of way) {
    const stop = stopOf(fn, fn === home ? 'call' : 'way', { ...(fn === start ? { entry: (entries.get(fn.key) || [])[0] } : {}), ...(fn === home ? {} : givesOf(fn)) });
    if (fn === home) {
      // What the direct caller runs just before it: its own part's boxes, nearest first, kept in order.
      const caller = way.at(-2);
      if (caller) {
        const at = callsOf(caller.key).find(call => call.key === home.key)?.line ?? 0;
        const before = callsOf(caller.key).filter(call => call.line <= at && call.key !== home.key && !call.inner).sort((a, b) => a.line - b.line).map(call => fns.get(call.key)).filter(fn => own(fn)) as FnLogic[];
        for (const one of before.slice(-RUN_LIMITS.before)) { const item = stopOf(one, 'before', givesOf(one)); if (item) stops.push(item); }
      }
      // A call the map has no box for sits in the box that holds it: its stage's caller, lit as the call.
      if (stop) stops.push(stop);
      else {
        const holder = [...way].reverse().find(one => one !== home && boxOf(one));
        const lit = holder && stopOf(holder, 'call');
        if (lit) stops.push({ ...lit, symbol: home.symbol, file: home.file, line: home.line });
      }
      continue;
    }
    if (stop && !stops.some(item => item.ref === stop.ref)) stops.push(stop);
  }
  // Back up the way: what each runs after the step below it returns, nearest level first.
  for (let index = way.length - 1; index > 0; index--) {
    const parent = way[index - 1] as FnLogic, child = way[index] as FnLogic;
    const at = callsOf(parent.key).find(call => call.key === child.key)?.line ?? Number.MAX_SAFE_INTEGER;
    // A call on the same line hands the step its input (run(read_settings())): before it, not after.
    const after = callsOf(parent.key).filter(call => call.line > at && call.key !== child.key && !call.inner).sort((a, b) => a.line - b.line).map(call => fns.get(call.key)).filter(fn => own(fn)) as FnLogic[];
    const limit = index === way.length - 1 ? RUN_LIMITS.after : RUN_LIMITS.back;
    for (const one of after.slice(0, limit)) { const item = stopOf(one, 'after'); if (item && !stops.some(other => other.ref === item.ref)) stops.push(item); }
  }
  // The AI calls that take its answer, wherever they are.
  for (const one of used.slice(0, RUN_LIMITS.next)) {
    const fn = [...fns.values()].find(item => (item.ai || []).some(ai => ai.id === one.id));
    const item = fn && stopOf(fn, 'next');
    if (item && !stops.some(other => other.ref === item.ref)) stops.push(item);
  }
  // What starts it has no box of its own (a command's bare function): its first box says it.
  const first = stops[0];
  if (start && first && !stops.some(item => item.entry) && first.role !== 'call') first.entry = (entries.get(start.key) || [])[0];
  // Other things that start it too (another command, a tool), named by the run's list.
  const also = where.entries.filter(item => item.key !== start?.key).map(({ kind, name }) => ({ kind, name })).slice(0, 4);
  return stops.length > 1 ? { stops: stops.slice(0, RUN_LIMITS.stops), ...(also.length ? { also } : {}) } : undefined;
}
