// Where a function sits in the program, read from the calls (no model): what starts it (a tool, a
// command, a route), the shortest ways from there down to it, the functions that call it with the
// line where each uses it, and whether that use feeds an AI call there. Plain pseudocode is told this
// so it can say why the function exists; the map draws it as a strip above the pseudocode. Nothing
// here names a project.
import type { FnCall, FnLogic } from './logic.ts';

export type WhereNode = { key: string; symbol: string; file: string; line: number; does?: string };
export type WhereCaller = WhereNode & { at: number; code?: string; feeds?: { symbol: string; models: string[] } };
export type WhereInfo = {
  // What starts it: each tool, command or route whose handler leads to it.
  entries: { kind: string; name: string; key: string }[];
  // The shortest ways from what starts it down to it: from the entry's handler to its direct caller.
  paths: WhereNode[][];
  callers: WhereCaller[];
};
export type WhereInput = {
  home: FnLogic;
  fns: Map<string, FnLogic>;
  callsOf: (key: string) => FnCall[];
  // Each tool, command or route, at the function that handles it.
  entries: Map<string, { kind: string; name: string }[]>;
  does: (fn: FnLogic) => string | undefined;
  lineOf?: (file: string, line: number) => string | undefined;
  // An AI call's models, by its id (the function's ai list holds ids).
  modelsOf?: (id: string) => string[];
};

export const WHERE_LIMITS = { depth: 8, paths: 3, callers: 6, nodes: 4000 };

const node = (fn: FnLogic, does: WhereInput['does']): WhereNode => {
  const words = does(fn);
  return { key: fn.key, symbol: fn.symbol, file: fn.file, line: fn.line, ...(words ? { does: words } : {}) };
};

export function whereItSits({ home, fns, callsOf, entries, does, lineOf, modelsOf }: WhereInput): WhereInfo {
  const callersOf = new Map<string, string[]>();
  for (const key of fns.keys()) for (const call of callsOf(key)) if (!call.inner && call.key !== key) (callersOf.get(call.key) ?? callersOf.set(call.key, []).get(call.key))?.push(key);
  // Up from it, breadth first: the first time a function is reached is on a shortest way.
  const next = new Map<string, string>([[home.key, '']]);
  let level = [home.key];
  for (let depth = 0; depth < WHERE_LIMITS.depth && level.length && next.size < WHERE_LIMITS.nodes; depth++) {
    const found: string[] = [];
    for (const key of level) for (const caller of callersOf.get(key) || []) if (!next.has(caller)) { next.set(caller, key); found.push(caller); }
    level = found;
  }
  const reached = [...next.keys()].filter(key => key !== home.key && entries.has(key));
  const paths: WhereNode[][] = [];
  const startOf = new Set<string>();
  for (const key of reached.sort((a, b) => lengthOf(a) - lengthOf(b))) {
    const way: WhereNode[] = [];
    for (let at = key; at && at !== home.key; at = next.get(at) || '') { const fn = fns.get(at); if (fn) way.push(node(fn, does)); }
    // One way per first step below the entry: another entry to the same runner says nothing new.
    const lead = way[1]?.key || way[0]?.key || key;
    if (startOf.has(lead)) continue;
    startOf.add(lead);
    paths.push(way);
    if (paths.length === WHERE_LIMITS.paths) break;
  }
  function lengthOf(key: string) { let n = 0; for (let at = key; at && at !== home.key && n < 50; at = next.get(at) || '') n++; return n; }
  const callers: WhereCaller[] = (callersOf.get(home.key) || []).slice(0, WHERE_LIMITS.callers).flatMap(key => {
    const fn = fns.get(key);
    if (!fn) return [];
    const at = callsOf(key).find(call => call.key === home.key)?.line ?? fn.line;
    const code = lineOf?.(fn.file, at)?.trim();
    // Its use feeds an AI call when that caller asks a model at or after the line it uses it on.
    const ai = (fn.ai || []).find(item => item.line >= at);
    return [{ ...node(fn, does), at, ...(code ? { code: code.slice(0, 200) } : {}), ...(ai ? { feeds: { symbol: fn.symbol, models: modelsOf?.(ai.id) || [] } } : {}) }];
  });
  return {
    entries: reached.flatMap(key => (entries.get(key) || []).map(entry => ({ ...entry, key }))),
    paths,
    callers,
  };
}

/** Where it sits, as lines a model can read: the ways to it and what its result becomes. */
export function whereWords(where: WhereInfo, symbol: string): { paths: string[]; feeds: string[] } {
  const named = (item: WhereNode) => `${item.symbol}${item.does ? ` (${item.does})` : ''}`;
  const entryOf = (key: string) => where.entries.filter(entry => entry.key === key).map(entry => `${entry.kind} ${entry.name}`).join(' or ');
  return {
    paths: where.paths.map(way => [entryOf(way[0]?.key || '') || 'started', ...way.map(named), symbol].join(' → ')),
    feeds: where.callers.map(caller => `${caller.symbol} uses it on line ${caller.at}${caller.code ? `: ${caller.code}` : ''}${caller.feeds ? `; there it builds what ${caller.symbol} sends to ${caller.feeds.models[0] || 'an AI model'}` : ''}`),
  };
}
