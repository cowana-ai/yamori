// What a commit changed in how the program behaves, read from the code with no model: for each
// function whose code really changed (not only comments, not only renames), how many functions run
// it and in which parts and stages, the AI calls it makes or whose prompt it feeds, and the decisions
// in it before and after. Only important changes are kept: one that many functions run, or that
// functions in two other parts run. Yamori asks words them for a person who does not read code (behaviour-words.ts).
// Nothing here names a project.
import crypto from 'node:crypto';
import { describeChange } from './diff.ts';
import { type ChangeFacts, changeFacts } from './questions.ts';
import { symbolChanges } from './staleness.ts';
import type { Source } from './lineage.ts';
import { type DecisionKind, decisionsIn, type FnLogic } from './logic.ts';
import type { Wiring } from './wiring.ts';
import { pause } from './turns.ts';

export const BEHAVIOUR_LIMITS = {
  // Important: run by at least this many functions, or by functions in two other parts.
  functions: 10,
  perCommit: 3,
  files: 60,
  depth: 8,
  nodes: 4000,
  decisions: 6,
  ai: 6,
  stages: 8,
  // Commits looked at on a start: this many at most, this many days back.
  commits: 5,
  days: 7,
};

export type DecisionChange = { change: 'added' | 'removed' | 'changed'; kind: DecisionKind; before?: string; after?: string };
export type ReachedAi = { id: string; symbol: string; file: string; words?: string; models: string[]; how: 'makes' | 'feeds' };
export type BehaviourChange = {
  key: string;
  file: string;
  symbol: string;
  line: number;
  // Where it is on the map, and the map's words for it (a step's text, else its docstring).
  part?: string;
  stage?: string;
  words?: string;
  // Functions that run it (it not counted), and the parts and stages they are in (its own first).
  affects: number;
  parts: { id: string; name: string }[];
  stages: { part: string; stage: string; name: string }[];
  ai: ReachedAi[];
  decisions: DecisionChange[];
  code: ChangeFacts;
  added?: true;
};
export type CommitBehaviour = { commit: string; changes: BehaviourChange[] };

type Parsed = { rootNode: unknown; delete?: () => void } | undefined;
export type BehaviourInput = {
  commit: string;
  wiring: Pick<Wiring, 'logic' | 'ai'> & Partial<Pick<Wiring, 'lineage'>>;
  // Each changed file, as it was before the commit and after it.
  files: { file: string; before: string; after: string }[];
  // biome-ignore lint/suspicious/noExplicitAny: project.Indexer (graph.cjs).
  indexer: any;
  parse: (file: string, text: string) => Promise<Parsed>;
  // The map's place and words for a function, when it is a step.
  stepOf: (file: string, symbol: string) => { part: string; stage: string; what?: string } | undefined;
  partName: (id: string) => string | undefined;
  stageName: (part: string, stage: string) => string | undefined;
  minFunctions?: number;
  // Every change, however few functions run it, and functions the map does not know yet (new ones).
  all?: boolean;
};

const short = (model: string) => model.replace(/^.*\//, '');
const firstSentence = (text?: string) => text?.split(/(?<=[.!?])\s|\n/)[0]?.trim() || undefined;
const squash = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

// Every function key a lineage source names (by whom it is made, built, asked or handed in).
function keysIn(source: Source | undefined, out: Set<string>, depth = 0): void {
  if (!source || depth > 40) return;
  const by = (source as { by?: { key: string } }).by;
  if (by?.key) out.add(by.key);
  switch (source.kind) {
    case 'text': for (const one of source.fill) keysIn(one, out, depth + 1); break;
    case 'parts': for (const entry of source.entries) keysIn(entry.from, out, depth + 1); break;
    case 'messages': for (const item of source.items) keysIn(item.from, out, depth + 1); break;
    case 'many': keysIn(source.of, out, depth + 1); keysIn(source.each, out, depth + 1); break;
    case 'seq': for (const one of source.items) keysIn(one, out, depth + 1); break;
    case 'either': for (const one of source.options) keysIn(one, out, depth + 1); break;
    case 'ai': case 'built': out.add(source.key); break;
    case 'caller': for (const caller of source.callers) { out.add(caller.key); keysIn(caller.from, out, depth + 1); } break;
    case 'computed': for (const one of source.uses || []) keysIn(one, out, depth + 1); break;
    case 'image': keysIn(source.from, out, depth + 1); break;
    default: break;
  }
}

// The decisions in one function of a version of its file, by the lines it spans there. A version is read once
// for all that changed in it: a big file with many changed steps is otherwise read again for each of them.
function decisionsReader(input: BehaviourInput) {
  type Def = { name: string; line: number; start?: number; end?: number };
  type Decisions = ReturnType<typeof decisionsIn>;
  const versions = new Map<string, Map<string, { defs: Promise<Def[]>; found?: Promise<Decisions> }>>();
  const read = async (file: string, text: string): Promise<Decisions> => {
    const tree = await input.parse(file, text).catch(() => undefined);
    if (!tree) return [];
    try {
      return decisionsIn(tree.rootNode as Parameters<typeof decisionsIn>[0]);
    } finally {
      tree.delete?.();
    }
  };
  return async (file: string, text: string, symbol: string): Promise<Decisions> => {
    if (!text) return [];
    const own = versions.get(file) ?? new Map();
    versions.set(file, own);
    const version = own.get(text) ?? { defs: input.indexer.extract(file, text).then((one: { defs?: Def[] } | undefined) => one?.defs ?? [], () => []) };
    own.set(text, version);
    const def = (await version.defs).find((one: Def) => one.name === symbol);
    if (!def) return [];
    version.found ??= read(file, text);
    const from = def.start ?? def.line, to = def.end ?? def.line;
    return ((await version.found) as Decisions).filter(one => one.line >= from && one.line <= to);
  };
}

// Decisions before → after: the same kind and words are unchanged; the rest are paired by kind in
// order (changed), and what is left was removed or added.
export function decisionChanges(before: { kind: DecisionKind; text: string }[], after: { kind: DecisionKind; text: string }[]): DecisionChange[] {
  const left = [...before], right = [...after];
  for (let index = left.length - 1; index >= 0; index--) {
    const at = right.findIndex(one => one.kind === left[index]?.kind && squash(one.text) === squash(left[index]?.text || ''));
    if (at >= 0) { right.splice(at, 1); left.splice(index, 1); }
  }
  const out: DecisionChange[] = [];
  for (const old of [...left]) {
    const at = right.findIndex(one => one.kind === old.kind);
    if (at < 0) continue;
    const [now] = right.splice(at, 1);
    left.splice(left.indexOf(old), 1);
    out.push({ change: 'changed', kind: old.kind, before: old.text, after: now?.text });
  }
  for (const old of left) out.push({ change: 'removed', kind: old.kind, before: old.text });
  for (const now of right) out.push({ change: 'added', kind: now.kind, after: now.text });
  return out.slice(0, BEHAVIOUR_LIMITS.decisions);
}

/** The important behaviour changes of one commit, most functions first; undefined: none. */
export async function behaviourOf(input: BehaviourInput): Promise<CommitBehaviour | undefined> {
  const min = input.minFunctions ?? BEHAVIOUR_LIMITS.functions, decisionsOf = decisionsReader(input);
  const fns = new Map<string, FnLogic>((input.wiring.logic || []).map(fn => [fn.key, fn]));
  const callersOf = new Map<string, string[]>();
  for (const fn of fns.values()) for (const call of fn.calls || []) if (!call.inner && call.key !== fn.key) (callersOf.get(call.key) ?? callersOf.set(call.key, []).get(call.key))?.push(fn.key);
  // Up from a function: everything that runs it, a few calls up at most.
  const runners = (key: string) => {
    const seen = new Set<string>([key]);
    let level = [key];
    for (let depth = 0; depth < BEHAVIOUR_LIMITS.depth && level.length && seen.size < BEHAVIOUR_LIMITS.nodes; depth++) {
      const next: string[] = [];
      for (const at of level) for (const caller of callersOf.get(at) || []) if (!seen.has(caller)) { seen.add(caller); next.push(caller); }
      level = next;
    }
    seen.delete(key);
    return seen;
  };
  // Down from a function: what it runs, a few calls deep (for a prompt built by something that calls it).
  const runs = (key: string) => {
    const seen = new Set<string>();
    let level = [key];
    for (let depth = 0; depth <= 4 && level.length; depth++) {
      const next: string[] = [];
      for (const at of level) { if (seen.has(at)) continue; seen.add(at); next.push(...(fns.get(at)?.calls || []).map(call => call.key)); }
      level = next;
    }
    return seen;
  };
  const sites = new Map((input.wiring.ai || []).map(site => [aiIdOf(site.site), site]));
  const fedBy = new Map<string, Set<string>>();
  for (const [id, lineage] of Object.entries(input.wiring.lineage || {})) {
    const keys = new Set<string>();
    for (const part of lineage.parts) keysIn(part.from, keys);
    fedBy.set(id, keys);
  }
  const aiWords = (id: string, how: ReachedAi['how']): ReachedAi | undefined => {
    const site = sites.get(id);
    if (!site) return undefined;
    const symbol = site.site.symbol || '';
    const step = symbol ? input.stepOf(site.site.file, symbol) : undefined;
    const fn = [...fns.values()].find(one => one.file === site.site.file && one.symbol === symbol);
    const words = step?.what || firstSentence(fn?.doc);
    return { id, symbol, file: site.site.file, ...(words ? { words } : {}), models: (site.models || []).map(model => short(String(model.value))).slice(0, 2), how };
  };

  const changes: BehaviourChange[] = [];
  for (const { file, before, after } of input.all ? input.files : input.files.slice(0, BEHAVIOUR_LIMITS.files)) {
    if (!after) continue;
    await pause();
    const changed = await symbolChanges(file, before, after, input.indexer).catch(() => new Map<string, { before: string; after: string }>());
    for (const [symbol, change] of changed) {
      await pause();
      if (!change.after) continue;
      if (change.before && describeChange(change.before, change.after).kind !== 'other') continue;
      const fn = [...fns.values()].filter(one => one.file === file && one.symbol === symbol).sort((a, b) => b.end - b.line - (a.end - a.line))[0];
      if (!fn) {
        // New in this change, so the map's calls do not hold it yet.
        if (!input.all) continue;
        const own = input.stepOf(file, symbol);
        const first = change.after.split('\n')[0] ?? '';
        changes.push({
          key: `${file}#${symbol}`,
          file,
          symbol,
          line: Math.max(1, after.split('\n').indexOf(first) + 1),
          ...(own ? { part: own.part, stage: own.stage } : {}),
          ...(own?.what ? { words: own.what } : {}),
          affects: 0,
          parts: own ? [{ id: own.part, name: input.partName(own.part) || own.part }] : [],
          stages: own ? [{ part: own.part, stage: own.stage, name: input.stageName(own.part, own.stage) || own.stage }] : [],
          ai: [],
          decisions: decisionChanges(await decisionsOf(file, before, symbol), await decisionsOf(file, after, symbol)),
          code: changeFacts(`${symbol}()`, file, change.before, change.after, []),
          ...(change.before ? {} : { added: true as const }),
        });
        continue;
      }
      const by = runners(fn.key);
      const own = input.stepOf(file, symbol);
      const partIds = [...new Set([fn.part, own?.part, ...[...by].map(key => fns.get(key)?.part)].filter((id): id is string => !!id))];
      // Important: many functions run it, or functions in two other parts do.
      const home = own?.part ?? fn.part;
      if (!input.all && by.size < min && partIds.filter(id => id !== home).length < 2) continue;
      const stages = new Map<string, { part: string; stage: string; name: string }>();
      for (const key of [fn.key, ...by]) {
        const one = fns.get(key);
        const step = one && input.stepOf(one.file, one.symbol);
        if (step && !stages.has(`${step.part}|${step.stage}`)) stages.set(`${step.part}|${step.stage}`, { part: step.part, stage: step.stage, name: input.stageName(step.part, step.stage) || step.stage });
        if (stages.size >= BEHAVIOUR_LIMITS.stages) break;
      }
      // AI calls: its own, and those whose prompt is built from it (it, or something that runs it,
      // is named in the call's lineage).
      const ai: ReachedAi[] = [];
      for (const item of fn.ai || []) { const one = aiWords(item.id, 'makes'); if (one) ai.push(one); }
      for (const [id, keys] of fedBy) {
        if (ai.some(one => one.id === id) || ai.length >= BEHAVIOUR_LIMITS.ai) continue;
        if (keys.has(fn.key) || [...keys].some(key => runs(key).has(fn.key))) { const one = aiWords(id, 'feeds'); if (one) ai.push(one); }
      }
      const decisions = decisionChanges(await decisionsOf(file, before, symbol), await decisionsOf(file, after, symbol));
      const words = own?.what || firstSentence(fn.doc);
      changes.push({
        key: fn.key,
        file,
        symbol,
        line: fn.line,
        ...(own ? { part: own.part, stage: own.stage } : fn.part ? { part: fn.part } : {}),
        ...(words ? { words } : {}),
        affects: by.size,
        parts: partIds.map(id => ({ id, name: input.partName(id) || id })),
        stages: [...stages.values()],
        ai,
        decisions,
        code: changeFacts(`${symbol}()`, file, change.before, change.after, (callersOf.get(fn.key) || []).slice(0, 6)),
        ...(change.before ? {} : { added: true as const }),
      });
    }
  }
  if (!changes.length) return undefined;
  changes.sort((a, b) => b.affects - a.affects || b.parts.length - a.parts.length);
  return { commit: input.commit, changes: input.all ? changes : changes.slice(0, BEHAVIOUR_LIMITS.perCommit) };
}

// The id the wiring gives an AI call (ai-index.ts aiId).
const aiIdOf = (site: { file: string; line: number; symbol?: string }) => crypto.createHash('sha1').update(`${site.file}:${site.line}:${site.symbol ?? ''}`).digest('hex').slice(0, 12);

/** A plain sentence for a commit's behaviour, with no code names: shown until the words are written. */
export function behaviourSentence(behaviour: CommitBehaviour): string {
  const parts = [...new Map(behaviour.changes.flatMap(change => change.parts).map(part => [part.id, part.name])).values()];
  const most = Math.max(...behaviour.changes.map(change => change.affects));
  const ai = new Set(behaviour.changes.flatMap(change => change.ai.map(one => one.id))).size;
  const list = parts.length <= 1 ? parts[0] || 'the program' : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `This changes how ${list} ${parts.length === 1 ? 'works' : 'work'}: ${most} function${most === 1 ? '' : 's'} run the changed code${ai ? `, and it reaches ${ai} AI call${ai === 1 ? '' : 's'}` : ''}.`;
}
