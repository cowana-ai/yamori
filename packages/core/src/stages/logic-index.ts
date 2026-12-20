// Where logic sits on the map, read from the wiring the map saved (logic.ts): no model is asked.
// map/logic: for each part, stage and step, the AI calls, ML models and decisions in it,
// counting what its functions reach through their calls (a stage whose step plans every section
// holds the planner's AI call even when the call sits in a helper file). map/logicFor: one
// step's marks line by line, for its pseudocode, and the logic behind each function it names.
import { aiId } from './ai-index.ts';
import { mapContext } from './flow.ts';
import { LOGIC_LIMITS, type Decision, type FnLogic } from './logic.ts';
import type { AiSite, Wiring } from './wiring.ts';

// aiIds / mlIds (the map's marks only): which AI calls and models these are, so a mark lists
// exactly the ones it counts.
export type LogicCounts = { ai: number; ml: number; rules: number; models?: string[]; aiIds?: string[]; mlIds?: string[] };
export type LogicIndex = {
  parts: Record<string, LogicCounts>;
  // `${part}/${stage}`
  stages: Record<string, LogicCounts>;
  // `${file}#${symbol}`: its own logic, and with what it reaches.
  steps: Record<string, LogicCounts & { own: LogicCounts }>;
  // `${file}#${symbol}` of a step that only hands the work on: the functions it wraps, nearest first
  // (a tool around a runner around the workhorse), each as `${file}#${symbol}`.
  wraps?: Record<string, string[]>;
  // In what order things run, read from the calls: a part's stages by stage id, a stage's steps
  // (`${part}/${stage}`) by `${file}#${symbol}`. Each lane starts where the work starts (a tool, a
  // command, a route, or a box no other box calls) and lists the boxes it runs, in the order of the
  // code.
  order?: { parts: Record<string, Lane[]>; stages: Record<string, Lane[]> };
  total: LogicCounts;
};
// from: what starts it (tool write_report, command run); uses: boxes of other lanes it calls into;
// alone: a box nothing here starts or runs.
export type Lane = { items: string[]; from?: { kind: string; name: string }[]; uses?: string[]; alone?: true };
export type LineMark =
  | { kind: 'ai'; line: number; end: number; id: string; text: string; models: string[] }
  | { kind: 'ml'; line: number; end: number; id: string; text: string }
  | { kind: 'rule'; line: number; end: number; rule: Decision['kind']; text: string; cases?: Decision['cases'] }
  | { kind: 'call'; line: number; end: number; key: string; symbol: string; text: string; counts: LogicCounts };
export type LogicFor = { key?: string; marks: LineMark[]; names: Record<string, { key: string; counts: LogicCounts }> };

// A short model name: vendor/model-x → model-x.
const short = (value: string) => value.split('/').at(-1) || value;

// ---- Order ----------------------------------------------------------------------------------
// Boxes (a part's stages, or a stage's steps) in the order the code runs them, as lanes. A lane
// starts at a box that holds an entry (a tool, a command, a route), else at a box no other box
// calls; it walks that box's calls in line order, through helpers of no box and functions of the
// box itself, and a call into another box puts that box next and walks on from what was called.
// A function three or more boxes call is a helper they share (parse a file, load the settings):
// reached from inside a flow, it does not make its box the next one. A box already in another
// lane is named as one this lane uses, not repeated. Read from the code, no names.
export const ORDER = { shared: 3, depth: 6, walk: 600 };
type OrderBox = { id: string; fns: string[]; starts: string[]; from: { kind: string; name: string }[] };
export function lanesOf(boxes: OrderBox[], fns: Map<string, FnLogic>): Lane[] | undefined {
  if (boxes.length < 2) return undefined;
  const boxOf = new Map<string, string>();
  for (const box of boxes) for (const key of box.fns) if (!boxOf.has(key)) boxOf.set(key, box.id);
  // The calls into other boxes that a box's functions reach, in line order: through functions of
  // no box (helpers) and of the box itself.
  const crossFrom = (id: string, start: string[]) => {
    const out: { key: string; box: string }[] = [], seen = new Set<string>();
    const walk = (key: string, depth: number) => {
      if (seen.has(key) || depth > ORDER.depth || seen.size > ORDER.walk) return;
      seen.add(key);
      for (const call of [...(fns.get(key)?.calls || [])].sort((a, b) => a.line - b.line)) {
        const to = boxOf.get(call.key);
        if (to && to !== id) out.push({ key: call.key, box: to });
        else walk(call.key, depth + 1);
      }
    };
    for (const key of start) walk(key, 0);
    return out;
  };
  const fanIn = new Map<string, Set<string>>();
  const reached = new Map<string, { key: string; box: string }[]>();
  for (const box of boxes) {
    const calls = crossFrom(box.id, box.fns);
    reached.set(box.id, calls);
    for (const call of calls) (fanIn.get(call.key) ?? fanIn.set(call.key, new Set()).get(call.key))?.add(box.id);
  }
  const shared = (key: string) => (fanIn.get(key)?.size || 0) >= ORDER.shared;
  const called = new Set(boxes.flatMap(box => (reached.get(box.id) || []).filter(call => !shared(call.key)).map(call => call.box)));
  let roots = boxes.filter(box => box.from.length);
  if (!roots.length) roots = boxes.filter(box => !called.has(box.id));
  if (!roots.length) roots = boxes.slice(0, 1);
  const owner = new Map<string, number>(roots.map((root, index) => [root.id, index]));
  const lanes: Lane[] = roots.map((root, index) => {
    const items = [root.id], uses: string[] = [];
    const visit = (id: string, start: string[], nested: boolean) => {
      for (const call of crossFrom(id, start)) {
        if (items.includes(call.box) || uses.includes(call.box)) continue;
        const lane = owner.get(call.box);
        if (lane !== undefined && lane !== index) { if (!shared(call.key)) uses.push(call.box); continue; }
        if (nested && shared(call.key)) continue;
        owner.set(call.box, index);
        items.push(call.box);
        visit(call.box, [call.key], true);
      }
    };
    visit(root.id, root.starts.length ? root.starts : root.fns, false);
    return { items, ...(root.from.length ? { from: root.from } : {}), ...(uses.length ? { uses } : {}) };
  });
  for (const box of boxes) if (!owner.has(box.id)) lanes.push({ items: [box.id], alone: true });
  return lanes.length < boxes.length ? lanes : undefined;
}

// One set of tools per copy of the wiring: every request that copy answers shares them.
const toolsOf = new WeakMap<Wiring, ReturnType<typeof makeTools>>();
export function logicTools(wiring: Wiring | undefined) {
  if (!wiring) return makeTools(wiring);
  return toolsOf.get(wiring) ?? toolsOf.set(wiring, makeTools(wiring)).get(wiring) as ReturnType<typeof makeTools>;
}
function makeTools(wiring: Wiring | undefined) {
  const fns = new Map<string, FnLogic>((wiring?.logic || []).map(fn => [fn.key, fn]));
  const sites = new Map<string, AiSite>((wiring?.ai || []).map(site => [aiId(site.site), site]));
  const models = new Map((wiring?.ml || []).map(model => [model.id, model]));
  const modelsOf = (ids: Iterable<string>) => [...new Set([...ids].flatMap(id => (sites.get(id)?.models || []).map(model => short(model.value))))].slice(0, 3);
  // The functions a set reaches, four calls deep, the set included.
  const closure = (start: Iterable<string>) => {
    const seen = new Set<string>();
    let frontier = [...start];
    for (let depth = 0; depth <= LOGIC_LIMITS.depth && frontier.length; depth++) {
      const next: string[] = [];
      for (const key of frontier) {
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(...(fns.get(key)?.calls || []).map(call => call.key));
      }
      frontier = next;
    }
    return seen;
  };
  const countsOf = (keys: Iterable<string>, ids = false): LogicCounts => {
    const ai = new Set<string>(), ml = new Set<string>();
    let rules = 0;
    for (const key of keys) {
      const fn = fns.get(key);
      if (!fn) continue;
      for (const item of fn.ai || []) ai.add(item.id);
      for (const item of fn.ml || []) ml.add(item.id);
      rules += fn.rules?.length || 0;
    }
    const names = modelsOf(ai);
    return { ai: ai.size, ml: ml.size, rules, ...(names.length ? { models: names } : {}), ...(ids && ai.size ? { aiIds: [...ai] } : {}), ...(ids && ml.size ? { mlIds: [...ml] } : {}) };
  };
  // The function at a step: by its name, else the smallest one holding the line; and the ones
  // written inside it.
  const inside = (file: string, symbol: string, line?: number) => {
    const all = [...fns.values()].filter(fn => fn.file === file);
    const home = all.filter(fn => fn.symbol === symbol && (line === undefined || (fn.line <= line && fn.end >= line))).sort((a, b) => a.end - a.line - (b.end - b.line))[0] ||
      (line !== undefined ? all.filter(fn => fn.line <= line && fn.end >= line).sort((a, b) => a.end - a.line - (b.end - b.line))[0] : undefined);
    return { home, keys: home ? all.filter(fn => fn.line >= home.line && fn.end <= home.end).map(fn => fn.key) : [] };
  };
  return { fns, sites, models, modelsOf, closure, countsOf, inside };
}

// A function that only hands the work to one bigger function of the program (a tool or a command
// around the function that does it): no AI or model of its own, a few rules at most, short, and one
// callee that clearly outweighs everything else it calls. Read from the code, no names.
export const WRAPPER = { lines: 25, rules: 2, callees: 4, lead: 2.5, apart: 3 };
export function wrappedOf(fn: FnLogic, fns: Map<string, FnLogic>): FnLogic | undefined {
  if (fn.ai?.length || fn.ml?.length || (fn.rules?.length || 0) > WRAPPER.rules) return undefined;
  const size = fn.end - fn.line + 1;
  if (size > WRAPPER.lines) return undefined;
  const callees = [...new Map((fn.calls || []).filter(call => !call.inner && call.key !== fn.key).map(call => [call.key, fns.get(call.key)])).values()].filter((one): one is FnLogic => !!one && !(one.line >= fn.line && one.end <= fn.end));
  if (!callees.length || callees.length > WRAPPER.callees) return undefined;
  const weight = (one: FnLogic) => one.end - one.line + 1 + 20 * ((one.ai?.length || 0) + (one.reach?.ai.length || 0) + (one.ml?.length || 0) + (one.reach?.ml.length || 0)) + 2 * (one.rules?.length || 0) + (one.reach?.rules || 0);
  // Same language: a name a function of another language happens to share is not what it calls.
  const lang = (file: string) => (/\.(py|ipynb)$/i.test(file) ? 'py' : /\.(m?[jt]sx?|cjs|mts|cts)$/i.test(file) ? 'js' : file.split('.').pop());
  const [main, next] = callees.filter(one => lang(one.file) === lang(fn.file)).sort((a, b) => weight(b) - weight(a));
  if (!main || weight(main) < size * WRAPPER.lead) return undefined;
  // It hands back what that function gives it, or nothing at all (a command that runs it); a check
  // that only decides on it (raise if it says approved) is not a wrapper. Handing it to a runner on
  // the line it returns (return run_job(ctx, write_tool, topic)) hands back what it gives too.
  if (!fn.returns) return undefined;
  const at = (fn.calls || []).filter(call => call.key === main.key).map(call => call.line);
  const runner = (fn.calls || []).some(call => call.key !== main.key && at.includes(call.line) && fn.returns?.includes(fns.get(call.key)?.symbol || ''));
  if (fn.returns.length && !fn.returns.includes(main.symbol) && !runner) return undefined;
  if (!fn.returns.length && (fn.rules || []).some(rule => at.some(line => line >= rule.line && line <= rule.end))) return undefined;
  if (next && weight(next) * WRAPPER.apart > weight(main)) return undefined;
  return main;
}

export function logicIndex(db: any, wiring: Wiring | undefined): LogicIndex {
  const empty = { ai: 0, ml: 0, rules: 0 };
  if (!wiring?.logic) return { parts: {}, stages: {}, steps: {}, total: empty };
  const tools = logicTools(wiring);
  const map = mapContext(db, wiring);
  const parts: LogicIndex['parts'] = {}, stages: LogicIndex['stages'] = {}, steps: LogicIndex['steps'] = {}, wraps: Record<string, string[]> = {};
  const order: NonNullable<LogicIndex['order']> = { parts: {}, stages: {} };
  // What starts the work: each tool, command or route at the function that handles it.
  const entries = new Map<string, { kind: string; name: string }[]>();
  for (const offer of wiring.offers || []) {
    const fn = [...tools.fns.values()].filter(one => one.file === offer.site.file && one.line <= offer.site.line && one.end >= offer.site.line).sort((a, b) => a.end - a.line - (b.end - b.line))[0];
    if (fn && !(entries.get(fn.key) || []).some(one => one.kind === offer.kind && one.name === offer.name)) (entries.get(fn.key) ?? entries.set(fn.key, []).get(fn.key))?.push({ kind: offer.kind, name: offer.name });
  }
  const boxOfKeys = (id: string, keys: string[]): OrderBox => {
    const starts = keys.filter(key => entries.has(key));
    return { id, fns: keys, starts, from: starts.flatMap(key => entries.get(key) || []) };
  };
  for (const workflow of map.workflows) {
    const part = workflow.id as string;
    const byStage = new Map<string, Set<string>>();
    const stageBoxes = new Map<string, string[]>(), stepBoxes = new Map<string, OrderBox[]>();
    for (const step of map.stepsOf.get(part) || []) {
      const { keys, home } = tools.inside(step.file, step.symbol, step.line_start || undefined);
      if (!keys.length) continue;
      (stageBoxes.get(step.stage_id) ?? stageBoxes.set(step.stage_id, []).get(step.stage_id))?.push(...keys);
      // A stage's steps as the map shows them: the ones not inside another step of the stage.
      const ref = `${step.file}#${step.symbol}`;
      const siblings = (map.stepsOf.get(part) || []).filter(one => one.stage_id === step.stage_id);
      if (!step.parent || !siblings.some(one => `${one.file}#${one.symbol}` === step.parent)) {
        const list = stepBoxes.get(step.stage_id) ?? stepBoxes.set(step.stage_id, []).get(step.stage_id) as OrderBox[];
        if (!list.some(box => box.id === ref)) list.push(boxOfKeys(ref, keys));
      }
      // What it hands the work to, through any further wrappers (a few deep).
      const chain: string[] = [];
      for (let at = home && wrappedOf(home, tools.fns); at && chain.length < 4 && !chain.includes(`${at.file}#${at.symbol}`); at = wrappedOf(at, tools.fns)) chain.push(`${at.file}#${at.symbol}`);
      if (chain.length) wraps[`${step.file}#${step.symbol}`] = chain;
      const reached = tools.closure(keys);
      const counts = tools.countsOf(reached, true);
      if (counts.ai || counts.ml || counts.rules) steps[`${step.file}#${step.symbol}`] = { ...counts, own: tools.countsOf(keys) };
      const set = byStage.get(step.stage_id) ?? byStage.set(step.stage_id, new Set()).get(step.stage_id);
      for (const key of reached) set?.add(key);
    }
    for (const [stage, keys] of byStage) {
      const counts = tools.countsOf(keys, true);
      if (counts.ai || counts.ml || counts.rules) stages[`${part}/${stage}`] = counts;
    }
    const stageList = (map.stagesOf.get(part) || []).filter((stage: any) => stageBoxes.has(stage.id)).map((stage: any) => boxOfKeys(stage.id, [...new Set(stageBoxes.get(stage.id))]));
    const partLanes = lanesOf(stageList, tools.fns);
    if (partLanes) order.parts[part] = partLanes;
    for (const [stage, list] of stepBoxes) {
      const stepLanes = lanesOf(list, tools.fns);
      if (stepLanes) order.stages[`${part}/${stage}`] = stepLanes;
    }
    // A part: every function of its own, and what they reach.
    const mine = [...tools.fns.values()].filter(fn => fn.part === part).map(fn => fn.key);
    const counts = tools.countsOf(tools.closure(mine), true);
    if (counts.ai || counts.ml || counts.rules) parts[part] = counts;
  }
  const ordered = Object.keys(order.parts).length || Object.keys(order.stages).length;
  return { parts, stages, steps, ...(Object.keys(wraps).length ? { wraps } : {}), ...(ordered ? { order } : {}), total: tools.countsOf(tools.fns.keys()) };
}

// One step's marks: its AI calls, ML models and decisions at their lines, and each call to a
// function with logic behind it (what that function holds and reaches).
export function logicFor(wiring: Wiring | undefined, file: string, symbol: string, line?: number): LogicFor {
  if (!wiring?.logic) return { marks: [], names: {} };
  const tools = logicTools(wiring);
  const { home, keys } = tools.inside(file, symbol, line);
  if (!home) return { marks: [], names: {} };
  const marks: LineMark[] = [];
  const names: LogicFor['names'] = {};
  const local = new Set(keys);
  for (const key of keys) {
    const fn = tools.fns.get(key) as FnLogic;
    for (const item of fn.ai || []) {
      const site = tools.sites.get(item.id);
      const models = tools.modelsOf([item.id]);
      marks.push({ kind: 'ai', line: item.line, end: item.line, id: item.id, models, text: `Asks ${models[0] || 'an AI model'}${site?.output === 'image' ? ' for a picture' : ''}${site?.json ? ' for JSON' : ''}` });
    }
    for (const item of fn.ml || []) {
      const model = tools.models.get(item.id);
      const verb = { built: 'Builds', weights: 'Loads or saves the weights of', trained: 'Trains', used: 'Asks' }[item.what];
      marks.push({ kind: 'ml', line: item.line, end: item.line, id: item.id, text: `${verb} ${model?.name || 'an ML model'}` });
    }
    for (const rule of fn.rules || []) marks.push({ kind: 'rule', line: rule.line, end: rule.end, rule: rule.kind, text: rule.text, ...(rule.cases ? { cases: rule.cases } : {}) });
    for (const call of fn.calls || []) {
      if (local.has(call.key)) continue;
      const target = tools.fns.get(call.key);
      if (!target) continue;
      const counts = tools.countsOf(tools.closure([call.key]));
      if (!counts.ai && !counts.ml && !counts.rules) continue;
      const parts = [counts.ai ? `asks ${counts.models?.[0] || 'AI'}${counts.ai > 1 ? ` (+${counts.ai - 1})` : ''}` : '', counts.ml ? `${counts.ml} ML model${counts.ml > 1 ? 's' : ''}` : '', counts.rules ? `${counts.rules} decision${counts.rules > 1 ? 's' : ''}` : ''].filter(Boolean);
      marks.push({ kind: 'call', line: call.line, end: call.line, key: call.key, symbol: target.symbol, counts, text: `${target.symbol}: ${parts.join(', ')}` });
      names[target.symbol] ??= { key: call.key, counts };
    }
  }
  marks.sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind));
  return { key: home.key, marks, names };
}
