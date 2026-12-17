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
  total: LogicCounts;
};
export type LineMark =
  | { kind: 'ai'; line: number; end: number; id: string; text: string; models: string[] }
  | { kind: 'ml'; line: number; end: number; id: string; text: string }
  | { kind: 'rule'; line: number; end: number; rule: Decision['kind']; text: string; cases?: Decision['cases'] }
  | { kind: 'call'; line: number; end: number; key: string; symbol: string; text: string; counts: LogicCounts };
export type LogicFor = { key?: string; marks: LineMark[]; names: Record<string, { key: string; counts: LogicCounts }> };

// A short model name: anthropic/claude-opus-5.5 → claude-opus-5.5.
const short = (value: string) => value.split('/').at(-1) || value;

export function logicTools(wiring: Wiring | undefined) {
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

export function logicIndex(db: any, wiring: Wiring | undefined): LogicIndex {
  const empty = { ai: 0, ml: 0, rules: 0 };
  if (!wiring?.logic) return { parts: {}, stages: {}, steps: {}, total: empty };
  const tools = logicTools(wiring);
  const map = mapContext(db, wiring);
  const parts: LogicIndex['parts'] = {}, stages: LogicIndex['stages'] = {}, steps: LogicIndex['steps'] = {};
  for (const workflow of map.workflows) {
    const part = workflow.id as string;
    const byStage = new Map<string, Set<string>>();
    for (const step of map.stepsOf.get(part) || []) {
      const { keys } = tools.inside(step.file, step.symbol, step.line_start || undefined);
      if (!keys.length) continue;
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
    // A part: every function of its own, and what they reach.
    const mine = [...tools.fns.values()].filter(fn => fn.part === part).map(fn => fn.key);
    const counts = tools.countsOf(tools.closure(mine), true);
    if (counts.ai || counts.ml || counts.rules) parts[part] = counts;
  }
  return { parts, stages, steps, total: tools.countsOf(tools.fns.keys()) };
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
