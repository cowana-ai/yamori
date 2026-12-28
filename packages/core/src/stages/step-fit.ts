// Whether one step still fits another that changed: can it still be called the way it is called, and is
// what it gives back still what the caller reads, compares, counts with or waits for. Two versions of
// the project are compared: the caller's own (what it was written against) and the two features together.
// Only what the code shows is said: `bad` with a reason, `fits` when the caller was plainly written for
// the new way, and nothing at all when neither shows. Nothing here runs the project or asks a model.
import { canon, calledName, type Code, localsOf, type Param, type Step, walk } from './step-code.ts';
import { compareRuns, type Example } from './step-run.ts';
import { type Ref, target, type Version } from './step-use.ts';

export type Why =
  | 'gone' | 'renamed' | 'needs' | 'extra' | 'order' // it can no longer be called as it is
  | 'later' | 'sooner' | 'part' | 'kind' | 'pieces' | 'word' | 'nothing' | 'stops' | 'times' | 'meaning' | 'opposite' | 'rule' | 'twice' | 'shape' | 'turned'; // what it gives is not what is expected
export interface Verdict {
  state: 'bad' | 'fits';
  why: Why;
  // The old and the new value of a rule, when they can be read out; how many times as much it gives.
  was?: string;
  now?: string;
  times?: number;
  // What it now asks for, or no longer takes or gives, as the code calls it.
  name?: string;
  // How it goes wrong, worked through on one small example.
  example?: Example;
}

// --- what a step gives back ----------------------------------------------------------------------------
type Kind = 'number' | 'text' | 'yes or no' | 'thing' | 'list' | 'tuple' | 'nothing' | 'step';
export interface Gives {
  kinds: Set<Kind>;
  // Some of what it may give is not known.
  open: boolean;
  keys: Map<string, Gives>;
  // Some of its parts are not known.
  more: boolean;
  items?: Gives;
  // How many it gives side by side, and what each is.
  count?: number;
  each?: string[];
  // Everything it may give, when that is a few set words or numbers.
  words: Set<string>;
  wordy: boolean;
  later: boolean;
  stops: boolean;
}
const none = (): Gives => ({ kinds: new Set(), open: false, keys: new Map(), more: false, words: new Set(), wordy: true, later: false, stops: false });
const unknown = (): Gives => ({ ...none(), open: true, more: true, wordy: false });
const a = (kind: Kind, over: Partial<Gives> = {}): Gives => ({ ...none(), kinds: new Set([kind]), wordy: false, ...over });
function both(one: Gives, other: Gives): Gives {
  const keys = new Map(one.keys);
  for (const [key, value] of other.keys) keys.set(key, keys.has(key) ? both(keys.get(key) as Gives, value) : value);
  const items = one.items && other.items ? both(one.items, other.items) : (one.items ?? other.items);
  return {
    kinds: new Set([...one.kinds, ...other.kinds]), open: one.open || other.open, keys, more: one.more || other.more, ...(items ? { items } : {}),
    ...(one.count !== undefined && one.count === other.count ? { count: one.count, ...(one.each?.join() === other.each?.join() && one.each ? { each: one.each } : {}) } : {}),
    words: new Set([...one.words, ...other.words]), wordy: one.wordy && other.wordy, later: one.later || other.later, stops: one.stops || other.stops,
  };
}
const LISTS = /^(?:sorted|list|tuple|set|map|filter|flatMap|slice|split|concat|keys|values|entries|items|from|range|splitlines|findall|matchAll|toSorted|reversed|sort|reverse)$/;
const NUMBERS = /^(?:len|sum|round|int|float|abs|floor|ceil|trunc|parseInt|parseFloat|Number|indexOf|findIndex|now|getTime|count|sqrt|pow)$/;
const TEXTS = /^(?:str|String|toFixed|join|trim|strip|upper|lower|toUpperCase|toLowerCase|format|toString|toISOString|isoformat|strftime|replace|replaceAll|padStart|padEnd|repeat|stringify|dumps|title|capitalize|substring|toLocaleString)$/;
const TRUTHS = /^(?:bool|Boolean|isinstance|includes|startsWith|endsWith|startswith|endswith|some|every|any|all|has|test|isArray|isdigit)$/;

const GIVES = new WeakMap<Version, Map<Step, Gives>>();
/** What a step gives back, as far as its code says. */
export function givesOf(version: Version, step: Step, depth = 0): Gives {
  const known = GIVES.get(version) ?? new Map<Step, Gives>();
  GIVES.set(version, known);
  const made = known.get(step);
  if (made) return made;
  if (depth > 5) return unknown();
  known.set(step, unknown());
  let gives: Gives;
  if (step.kind === 'value') gives = valueOf(version, step, step.body, depth);
  else if (step.kind === 'class' || step.kind === 'type') gives = holds(version, step);
  else {
    const given: Gives[] = [];
    let stops = false;
    const look = (node: Code) => {
      if (node.k === 'fn') return;
      if (node.k === 'ret') given.push(node.c[0] ? valueOf(version, step, node.c[0], depth) : a('nothing'));
      if (node.k === 'throw') stops = true;
      for (const one of node.c) look(one);
    };
    look(step.body);
    gives = given.length ? given.reduce(both) : a('nothing');
    if (step.many) gives = a('list', { more: true, open: false });
    gives = { ...gives, later: !!step.later || (gives.later && !step.later), stops };
  }
  known.set(step, gives);
  return gives;
}
// What one of a class holds: its fields, those its maker sets, and its methods.
function holds(version: Version, holder: Step): Gives {
  const keys = new Map<string, Gives>();
  for (const pair of holder.body.c) if (pair.k === 'pair' && pair.v) keys.set(pair.v, pair.c[0] && holder.kind === 'class' ? valueOf(version, holder, pair.c[0], 3) : unknown());
  let more = holder.body.k !== 'obj' && holder.kind === 'type';
  for (const step of version.code(holder.file)?.steps ?? []) {
    if (step.owner !== holder.name) continue;
    keys.set(step.name, a('step'));
    for (const node of walk(step.body)) if (node.k === 'assign' && node.c[0]?.k === 'mem' && node.c[0].c[0]?.k === 'id' && /^(?:this|self)$/.test(node.c[0].c[0].v ?? '')) keys.set(node.c[0].v ?? '', unknown());
  }
  for (const base of holder.bases ?? []) {
    const found = version.find(holder.file, base)?.step;
    if (!found) { if (!/^(?:object|ABC|Protocol|Generic|Enum|NamedTuple|TypedDict)$/.test(base)) more = true; continue; }
    const inner = holds(version, found);
    for (const [key, value] of inner.keys) if (!keys.has(key)) keys.set(key, value);
    more ||= inner.more;
  }
  return a('thing', { keys, more });
}
export function valueOf(version: Version, step: Step, node: Code | undefined, depth = 0, seen = 0): Gives {
  if (!node || seen > 12) return unknown();
  const sub = (one: Code | undefined) => valueOf(version, step, one, depth, seen + 1);
  switch (node.k) {
    case 'num': return a('number', { words: new Set([node.v ?? '']), wordy: true });
    case 'str': return a('text', { words: new Set([node.v ?? '']), wordy: true });
    case 'cat': return a('text');
    case 'lit': return node.v === 'null' ? a('nothing', { wordy: true }) : a('yes or no', { words: new Set([node.v ?? '']), wordy: true });
    case 'obj': {
      const keys = new Map<string, Gives>();
      let more = false;
      for (const one of node.c) {
        if (one.k === 'pair' && one.v) keys.set(one.v, sub(one.c[0]));
        else if (one.k === 'spread') { const from = sub(one.c[0]); for (const [key, value] of from.keys) keys.set(key, value); more ||= from.open || from.more || !from.keys.size; }
        else more = true;
      }
      return a('thing', { keys, more });
    }
    case 'list':
    case 'comp': {
      if (node.v === 'obj') return a('thing', { more: true });
      const each = (node.k === 'comp' ? node.c.slice(0, 1) : node.c).map((one) => (one.k === 'spread' ? unknown() : sub(one)));
      return a('list', { ...(each.length ? { items: each.reduce(both) } : {}), ...(node.k === 'list' ? { count: node.c.length, each: node.c.map((one) => calledName(one) || one.v || one.k) } : {}) });
    }
    case 'tuple': return a('tuple', { count: node.c.length, each: node.c.map((one) => calledName(one) || one.v || one.k), items: node.c.map(sub).reduce(both, none()) });
    case 'bin':
      if (/^(?:[=!<>]=|[<>]|(?:not )?in)$/.test(node.v ?? '')) return a('yes or no');
      if (/^(?:and|or|\?\?)$/.test(node.v ?? '')) return both(sub(node.c[0]), sub(node.c[1]));
      if (/^(?:[-*/%]|\/\/|\*\*)$/.test(node.v ?? '')) { const [x, y] = [sub(node.c[0]), sub(node.c[1])]; return node.v === '*' && [x, y].some((one) => one.kinds.has('text') || one.kinds.has('list')) ? unknown() : a('number'); }
      if (node.v === '+') { const [x, y] = [sub(node.c[0]), sub(node.c[1])]; if ([x, y].some((one) => one.kinds.has('text'))) return a('text'); if ([x, y].every((one) => !one.open && one.kinds.size === 1 && one.kinds.has('number'))) return a('number'); if ([x, y].some((one) => one.kinds.has('list'))) return a('list'); }
      return unknown();
    case 'un': return node.v === 'not' ? a('yes or no') : node.v === '-' ? a('number') : unknown();
    case 'cond': return both(sub(node.c[1]), sub(node.c[2]));
    case 'await': return { ...sub(node.c[0]), later: false };
    case 'fn': return a('step');
    case 'mem': {
      const found = target(version, step, node);
      if (found?.kind === 'value') return givesOf(version, found, depth + 1);
      const from = node.c[0]?.k === 'id' && /^(?:this|self)$/.test(node.c[0].v ?? '') ? undefined : sub(node.c[0]);
      return (!from?.open && from?.keys.get(node.v ?? '')) || unknown();
    }
    case 'call': {
      const found = target(version, step, node.c[0]);
      if (found?.kind === 'class') return holds(version, found);
      if (found) return givesOf(version, found, depth + 1);
      const last = calledName(node.c[0]).split('.').at(-1) ?? '';
      if (last === 'dict' && node.c.slice(1).every((one) => one.k === 'kw')) return a('thing', { keys: new Map(node.c.slice(1).map((one) => [one.v ?? '', sub(one.c[0])])) });
      if (LISTS.test(last)) {
        const inner = node.c[1]?.k === 'fn' && /^(?:map|flatMap)$/.test(last) ? node.c[1].c[0]?.c.at(-1) : undefined;
        const items = inner?.k === 'ret' ? sub(inner.c[0]) : /^(?:filter|slice|sorted|sort|reverse|reversed|list|toSorted)$/.test(last) ? sub(/^(?:sorted|list|reversed)$/.test(last) ? node.c[1] : node.c[0]?.c[0]).items : undefined;
        return a('list', items ? { items } : {});
      }
      if (NUMBERS.test(last)) return a('number');
      if (TEXTS.test(last)) return a('text');
      if (TRUTHS.test(last)) return a('yes or no');
      return unknown();
    }
    case 'id': {
      if (!localsOf(step).has(node.v ?? '')) { const found = version.find(step.file, node.v ?? '', step)?.step; return found?.kind === 'value' ? givesOf(version, found, depth + 1) : found ? a('step') : unknown(); }
      if (step.params?.some((one) => one.name === node.v)) return unknown();
      // A variable: what it is set to, and what is put in it later.
      let out: Gives | undefined, more = false;
      const added = new Map<string, Gives>();
      let item: Gives | undefined;
      for (const one of walk(step.body)) {
        if ((one.k === 'let' || (one.k === 'assign' && one.v === '=')) && one.c[0]?.k === 'id' && one.c[0].v === node.v) { if (one.c[1] && ![...walk(one.c[1])].some((part) => part.k === 'id' && part.v === node.v)) { const next = sub(one.c[1]); out = out ? both(out, next) : next; } else if (one.c[1]) more = true; }
        else if (one.k === 'assign' && one.c[0]?.k === 'id' && one.c[0].v === node.v && one.c[1]) { const next = sub(one.c[1]); out = out && out.kinds.has('text') ? a('text') : out && out.kinds.has('number') ? a('number') : next.open ? unknown() : { ...next, wordy: false, words: new Set() }; }
        else if (one.k === 'assign' && one.c[0]?.k === 'mem' && one.c[0].c[0]?.k === 'id' && one.c[0].c[0].v === node.v) added.set(one.c[0].v ?? '', sub(one.c[1]));
        else if (one.k === 'assign' && one.c[0]?.k === 'idx' && one.c[0].c[0]?.v === node.v) more = true;
        else if (/^(?:for|cfor)$/.test(one.k) && [...walk(one.c[0] as Code)].some((part) => part.k === 'id' && part.v === node.v)) return unknown();
        else if (one.k === 'call' && one.c[0]?.k === 'mem' && one.c[0].c[0]?.k === 'id' && one.c[0].c[0].v === node.v) { if (/^(?:push|append|add)$/.test(one.c[0].v ?? '')) { const next = sub(one.c[1]); item = item ? both(item, next) : next; } else if (/^(?:update|assign|extend|insert)$/.test(one.c[0].v ?? '')) more = true; }
      }
      if (!out) return unknown();
      const counted = item || more ? { count: undefined, each: undefined } : {};
      const items = item ? (out.items ? both(out.items, item) : item) : out.items;
      return { ...out, ...counted, keys: new Map([...out.keys, ...added]), more: out.more || more, ...(items ? { items } : {}) } as Gives;
    }
    default: return unknown();
  }
}

// --- how it is used ---------------------------------------------------------------------------------------
export interface Use {
  how: 'part' | 'place' | 'each' | 'apart' | 'count' | 'compare' | 'test' | 'method' | 'text' | 'wait' | 'given' | 'back' | 'none';
  // The part or the method read; what it is compared with; what it is counted with; whom it is given to.
  name?: string;
  other?: Code;
  op?: string;
  size?: number;
  node: Code;
  // Of each one it gives, not of all of it.
  of?: 'each';
  // It was looked at first: there may be nothing.
  asked?: true;
}
const BUILT = /^(?:length|size|toFixed|toString|valueOf|map|filter|forEach|reduce|find|some|every|includes|push|pop|slice|join|split|trim|get|items|keys|values|append|strip|lower|upper|then|catch|finally|sort|concat|replace|startsWith|endsWith|indexOf|toUpperCase|toLowerCase|flatMap|entries|has|set|add|format|encode|copy|update|index|count|extend|splice|shift|at)$/;
export function usesOf(step: Step, start: Code): Use[] {
  const out: Use[] = [], seen = new Set<Code>();
  const names = (name: string, after: Code, of?: 'each') => { for (const one of walk(step.body)) if (one.k === 'id' && one.v === name && one !== after && !(/^(?:let|assign|for|cfor|pkey|plist)$/.test(one.up?.k ?? '') && one.up?.c[0] === one)) follow(one, of); };
  const bind = (to: Code | undefined, of?: 'each') => {
    if (to?.k === 'id' && to.v) names(to.v, to, of);
    else if (to?.k === 'pobj') for (const key of to.c) if (key.k === 'pkey') out.push({ how: 'part', name: key.v ?? '', node: key, ...(of ? { of } : {}), ...(key.c[1] ? { asked: true as const } : {}) });
    if (to?.k === 'plist') out.push({ how: 'apart', size: to.c.some((one) => one.k === 'rest') ? -1 : to.c.length, node: to, ...(of ? { of } : {}) });
  };
  function follow(node: Code, of?: 'each'): void {
    if (seen.has(node)) return;
    seen.add(node);
    const up = node.up, about = of ? { of } : {};
    const add = (use: Omit<Use, 'node' | 'of'>) => out.push({ ...use, node, ...about });
    if (!up) { add({ how: 'back' }); return; }
    const at = up.c.indexOf(node);
    switch (up.k) {
      case 'await': add({ how: 'wait' }); follow(up, of); return;
      case 'mem': {
        const called = up.up?.k === 'call' && up.up.c[0] === up;
        if (called && /^(?:then|catch|finally)$/.test(up.v ?? '')) { add({ how: 'wait' }); return; }
        if (called && up.v === 'get' && up.up?.c[1]?.k === 'str') { add({ how: 'part', name: up.up.c[1].v ?? '', asked: true }); return; }
        if (called && /^(?:map|forEach|filter|flatMap|some|every|find|sort)$/.test(up.v ?? '') && up.up?.c[1]?.k === 'fn') {
          add({ how: 'each' });
          const inner = up.up.c[1], first = inner.params?.[0];
          if (first?.name) for (const one of walk(inner)) if (one.k === 'id' && one.v === first.name) follow(one, 'each');
          for (const key of first?.keys ?? []) out.push({ how: 'part', name: key.name, node: inner, of: 'each' });
          return;
        }
        add({ how: called ? 'method' : 'part', name: up.v ?? '', ...(up.opt ? { asked: true as const } : {}) });
        return;
      }
      case 'idx': if (at === 0) add({ how: 'place', ...(up.c[1] ? { other: up.c[1] } : {}) }); else add({ how: 'given' }); return;
      case 'let': bind(up.c[0], of); return;
      case 'assign': if (at === 1) { if (up.v === '=') bind(up.c[0], of); else add({ how: 'count', op: (up.v ?? '').slice(0, -1), ...(up.c[0] ? { other: up.c[0] } : {}) }); } return;
      case 'for':
      case 'cfor': if (at === 1) { add({ how: 'each' }); bind(up.c[0], 'each'); if (up.k === 'cfor' && up.c[0]?.k === 'id' && up.up) for (const one of walk(up.up)) if (one.k === 'id' && one.v === up.c[0].v && one !== up.c[0]) follow(one, 'each'); } return;
      case 'bin': {
        const other = up.c[at === 0 ? 1 : 0];
        if (/^(?:and|or|\?\?)$/.test(up.v ?? '')) { add({ how: 'test' }); if (at === 1 || up.v !== 'and') follow(up, of); return; }
        if (/^(?:[=!]=|[<>]=?|(?:not )?in)$/.test(up.v ?? '')) { add({ how: 'compare', op: up.v ?? '', ...(other ? { other } : {}) }); return; }
        add({ how: 'count', op: up.v ?? '', ...(other ? { other } : {}) });
        return;
      }
      case 'un': if (up.v === 'not') add({ how: 'test' }); else add({ how: 'count', op: '-' }); return;
      case 'cond': if (at === 0) add({ how: 'test' }); else follow(up, of); return;
      case 'if':
      case 'cif':
      case 'loop': if (at === 0) add({ how: 'test' }); return;
      case 'cat': add({ how: 'text' }); return;
      case 'ret': add({ how: 'back' }); return;
      case 'switch': for (const one of up.c.slice(1)) if (one.c[0]) add({ how: 'compare', op: '==', other: one.c[0] }); return;
      case 'kw': add({ how: 'given', name: calledName(up.up?.c[0]) }); return;
      case 'call': {
        const name = calledName(up.c[0]).split('.').at(-1) ?? '';
        if (/^(?:Number|float|int|round|abs|Decimal|parseFloat|floor|ceil)$/.test(name)) { add({ how: 'count', op: name }); follow(up, of); return; }
        if (/^(?:str|String|format|print|log|escape)$/.test(name)) { add({ how: 'text' }); return; }
        if (/^(?:all|gather|run|race|allSettled|create_task|wait_for)$/.test(name)) add({ how: 'wait' });
        if (/^(?:len|sum|sorted|list|set|min|max|enumerate|any|all)$/.test(name)) { add({ how: 'each' }); return; }
        add({ how: 'given', name });
        return;
      }
      case 'list': if (up.up?.k === 'call' && /(?:^|\.)(?:all|race|allSettled|gather)$/.test(calledName(up.up.c[0]))) add({ how: 'wait' }); else add({ how: 'given' }); return;
      case 'block':
      case 'other': add({ how: up.v === 'jsx' ? 'text' : 'none' }); return;
      default: add({ how: 'given' });
    }
  }
  follow(start);
  return out;
}

// --- can it still be called ---------------------------------------------------------------------------------
// Whether a value this step was not given stops it from doing its work: it counts with it or looks inside
// it, and never asks whether it is there.
function relies(step: Step, is: (node: Code) => boolean): boolean {
  let uses = false;
  for (const node of walk(step.body)) {
    if (!is(node)) continue;
    const up = node.up;
    if (!up) continue;
    if (node.opt || (up.k === 'mem' && up.opt)) return false;
    if (/^(?:if|cond|cif|loop)$/.test(up.k) && up.c[0] === node) return false;
    if (up.k === 'un' && /^(?:not|typeof)$/.test(up.v ?? '')) return false;
    if (up.k === 'bin' && /^(?:and|or|\?\?)$/.test(up.v ?? '')) return false;
    if (up.k === 'bin' && /^[=!]=$/.test(up.v ?? '') && up.c.some((one) => one.k === 'lit')) return false;
    if (up.k === 'assign' && up.c[0] === node) return false;
    if (up.k === 'bin' || up.k === 'cat' || (up.k === 'mem' && up.c[0] === node) || (up.k === 'idx') || (up.k === 'call' && up.c[0] === node) || up.k === 'for' || (up.k === 'call' && /^(?:round|floor|ceil|abs|len|Number)$/.test(calledName(up.c[0]).split('.').at(-1) ?? ''))) uses = true;
  }
  return uses;
}
const strict = (step: Step) => /\.(?:py|go|java|rs)$/.test(step.file);
interface Missing { needs: boolean; extra: boolean; name?: string }
/** What a call gives against what a step takes. */
function against(step: Step, call: Code): Missing | undefined {
  const given = call.c.slice(1);
  if (given.some((one) => one.k === 'spread')) return undefined;
  let params: Param[] = step.params ?? [];
  // A class with no maker of its own takes its fields (a dataclass) or nothing known.
  if (step.kind === 'class') {
    if (!step.marks.some((one) => /dataclass|attrs?\.|define/.test(calledName(one.k === 'call' ? one.c[0] : one))) || step.bases?.length) return undefined;
    params = step.body.c.filter((one) => one.k === 'pair' && one.v).map((one) => ({ name: one.v as string, ...(one.c.length ? { opt: true as const } : {}) }));
  } else if (step.kind !== 'function') return undefined;
  const named = new Map(given.filter((one) => one.k === 'kw').map((one) => [one.v ?? '', one])), list = given.filter((one) => one.k !== 'kw');
  const places = params.filter((one) => !one.named && !one.rest), anyList = params.some((one) => one.rest === 'list'), anyName = params.some((one) => one.rest === 'named');
  let needs = false, extra = false, name: string | undefined;
  const miss = (what: string) => { needs = true; name ??= what; };
  params.forEach((param) => {
    if (param.rest) return;
    const at = places.indexOf(param), value = at >= 0 && at < list.length ? list[at] : named.get(param.name);
    if (!value) {
      if (param.opt) return;
      if (strict(step) || param.keys?.some((key) => !key.opt && relies(step, (node) => node.k === 'id' && node.v === key.name)) || (!param.keys && relies(step, (node) => node.k === 'id' && node.v === param.name))) miss(param.keys?.find((key) => !key.opt)?.name ?? param.name);
      return;
    }
    // Taken apart: each part it counts on must be in what is given.
    if (value.k === 'obj' && !value.c.some((one) => one.k !== 'pair' || !one.v)) {
      const has = new Set(value.c.map((one) => one.v));
      for (const key of param.keys ?? []) if (!key.opt && !has.has(key.name) && relies(step, (node) => node.k === 'id' && node.v === key.name)) miss(key.name);
      if (param.name) {
        const parts = new Set<string>();
        for (const node of walk(step.body)) if (node.k === 'mem' && node.c[0]?.k === 'id' && node.c[0].v === param.name && node.v && !BUILT.test(node.v)) parts.add(node.v);
        for (const part of parts) if (!has.has(part) && relies(step, (node) => node.k === 'mem' && node.v === part && node.c[0]?.k === 'id' && node.c[0].v === param.name)) miss(part);
      }
    }
  });
  if (!anyList && list.length > places.length) extra = true;
  if (!anyName) for (const name of named.keys()) if (!params.some((one) => one.name === name && !one.rest)) extra = true;
  return { needs, extra: extra && strict(step), ...(name ? { name } : {}) };
}
// Whether what is given by place now lands in another one.
function moved(before: Step, after: Step, call: Code): boolean {
  const list = call.c.slice(1).filter((one) => one.k !== 'kw' && one.k !== 'spread');
  const [old, now] = [before, after].map((step) => (step.params ?? []).filter((one) => !one.named && !one.rest).map((one) => one.name)) as [string[], string[]];
  return list.some((_, at) => !!old[at] && old[at] !== now[at] && now.includes(old[at]));
}
/** Whether a use of a step fails in the two features together, though it works in the caller's own. */
export function callFits(own: Version, before: Step, caller: Step, ref: Ref, together: Version, merged: Step, after: Step | undefined, renamed: boolean): Verdict | undefined {
  void own; void caller; void merged; void together;
  if (!after) return { state: 'bad', why: renamed ? 'renamed' : 'gone' };
  if (!ref.call) return undefined;
  if (before.kind === 'function' && !/^(?:function|class)$/.test(after.kind)) return { state: 'bad', why: 'gone' };
  const old = against(before, ref.call), now = against(after, ref.call);
  if (old && now) {
    if (now.needs && !old.needs) return { state: 'bad', why: 'needs', ...(now.name ? { name: now.name } : {}) };
    if (now.extra && !old.extra) return { state: 'bad', why: 'extra' };
    if (before.kind === 'function' && after.kind === 'function' && moved(before, after, ref.call)) return { state: 'bad', why: 'order' };
    if ((old.needs && !now.needs) || (old.extra && !now.extra)) return { state: 'fits', why: 'needs' };
    // More given than it took: the caller knows of what is new.
    const count = (step: Step) => (step.params ?? []).length;
    if (after.kind === 'function' && count(after) > count(before) && ref.call.c.length - 1 > count(before)) return { state: 'fits', why: 'needs' };
  }
  return undefined;
}

// --- is it still what is expected ------------------------------------------------------------------------------
const VALUES: Kind[] = ['number', 'text', 'yes or no', 'thing', 'list', 'tuple'];
const known = (gives: Gives) => !gives.open && gives.kinds.size > 0;
const solid = (gives: Gives) => new Set([...gives.kinds].filter((one) => VALUES.includes(one)).map((one) => (one === 'tuple' ? 'list' : one)));
const said = (node: Code | undefined, version: Version, step: Step): string | undefined => {
  if (node?.k === 'str' || node?.k === 'num') return node.v;
  const found = node ? target(version, step, node) : undefined;
  return found?.kind === 'value' && /^(?:str|num)$/.test(found.body.k) ? found.body.v : undefined;
};
/** What is given back before and now, against how it is used. */
export function useFits(before: Gives, now: Gives, uses: Use[], version: Version, caller: Step): Verdict | undefined {
  const bad = (why: Why, over: Partial<Verdict> = {}): Verdict => ({ state: 'bad', why, ...over });
  let fits: Verdict | undefined;
  const reads = uses.filter((use) => !/^(?:none|test|wait)$/.test(use.how));
  if (!before.later && now.later && uses.some((use) => !/^(?:back|given|none)$/.test(use.how)) && !uses.some((use) => use.how === 'wait')) return bad('later');
  if (before.later && !now.later && uses.some((use) => use.how === 'wait') && (/\.py$/.test(caller.file) || uses.some((use) => use.node.up?.k === 'mem' && use.node.up.v === 'then'))) return bad('sooner');
  if (!before.later && now.later && uses.some((use) => use.how === 'wait')) fits = { state: 'fits', why: 'later' };
  const check = (old: Gives, next: Gives, list: Use[]): Verdict | undefined => {
    // A part it read is not there any more.
    for (const use of list) {
      if (!/^(?:part|method)$/.test(use.how) || !use.name) continue;
      const had = old.keys.has(use.name), has = next.keys.has(use.name);
      if (had && !has && known(next) && !next.more && !(BUILT.test(use.name) && !next.kinds.has('thing'))) return bad('part', { name: use.name });
      if (!had && has && known(old) && !old.more) fits = { state: 'fits', why: 'part' };
    }
    // It gave nothing when there was none; now it stops, and the caller only looks for nothing.
    if (old.kinds.has('nothing') && !next.kinds.has('nothing') && !old.stops && next.stops && list.some((use) => use.how === 'test' || (use.how === 'compare' && use.other?.k === 'lit')) && !inTry(list)) return bad('stops');
    // Another kind of thing altogether.
    if (known(old) && known(next)) {
      const [was, is] = [solid(old), solid(next)];
      if (was.size && is.size && ![...was].some((one) => is.has(one))) {
        const depends = list.some((use) => /^(?:part|place|each|apart|count|method)$/.test(use.how) || (use.how === 'compare' && use.other?.k !== 'lit') || (use.how === 'text' && (is.has('thing') || is.has('list'))));
        if (depends) return bad('kind');
      }
      if (!old.kinds.has('nothing') && next.kinds.has('nothing') && was.size) {
        const relied = list.some((use) => /^(?:part|place|each|apart|count|method)$/.test(use.how) && !use.asked), asked = list.some((use) => use.how === 'test' || use.asked || (use.how === 'compare' && use.other?.k === 'lit'));
        if (relied && !asked) return bad('nothing');
        if (asked) fits = { state: 'fits', why: 'nothing' };
      }
    }
    for (const use of list) {
      if (use.how === 'apart' && use.size !== undefined && use.size >= 0 && old.count !== undefined && next.count !== undefined) {
        if (use.size === old.count && use.size !== next.count) return bad('pieces');
        if (use.size !== old.count && use.size === next.count) fits = { state: 'fits', why: 'pieces' };
      }
      if ((use.how === 'apart' || use.how === 'place') && old.each && next.each && old.each.length === next.each.length && old.each.join() !== next.each.join() && [...old.each].sort().join() === [...next.each].sort().join()) return bad('turned');
      // It looks for a word that is never given any more.
      if (use.how === 'compare' && /^(?:[=!]=|(?:not )?in)$/.test(use.op ?? '')) {
        const words = use.other?.k === 'list' || use.other?.k === 'tuple' ? use.other.c.map((one) => said(one, version, caller)) : [said(use.other, version, caller)];
        for (const word of words) {
          if (word === undefined) continue;
          const [had, has] = [old.words.has(word), next.words.has(word)];
          if (had && !has && next.wordy) { const fresh = [...next.words].filter((one) => !old.words.has(one)); return bad('word', { was: word, ...(fresh.length === 1 && fresh[0] ? { now: fresh[0] } : {}) }); }
          if (!had && has && old.wordy) fits = { state: 'fits', why: 'word' };
        }
      }
    }
    return undefined;
  };
  const whole = reads.filter((use) => !use.of), each = reads.filter((use) => use.of);
  const tests = uses.filter((use) => use.how === 'test' && !use.of);
  const first = check(before, now, [...whole, ...tests]) ?? (before.items && now.items ? check(before.items, now.items, each) : undefined);
  if (first) return first;
  // One level down: the part it reads, and how that is used.
  for (const use of whole) {
    if (use.how !== 'part' || !use.name) continue;
    const [old, next] = [before.keys.get(use.name), now.keys.get(use.name)];
    const at = use.node.k === 'pkey' ? undefined : use.node.up;
    if (!old || !next || at?.k !== 'mem') continue;
    const inner = usesOf(caller, at), found = check(old, next, inner);
    if (found) return found;
  }
  return fits;
}
const inTry = (uses: Use[]) => uses.some((use) => { for (let node: Code | undefined = use.node; node; node = node.up) if (node.k === 'try') return true; return false; });

// --- a rule or a value written down twice ------------------------------------------------------------------------
const literals = (step: Step) => {
  const out = new Map<string, number>();
  for (const node of walk(step.body)) if (node.k === 'num' || (node.k === 'str' && (node.v ?? '').trim().length > 1)) out.set(`${node.k}:${node.v}`, (out.get(`${node.k}:${node.v}`) ?? 0) + 1);
  for (const param of step.params ?? []) if (param.value && /^(?:num|str)$/.test(param.value.k)) out.set(`${param.value.k}:${param.value.v}`, 1);
  return out;
};
/** The rules a change set anew: the value there was, and the one there is. */
export function rulesChanged(before: Step, after: Step): { was: string; now: string; number: boolean }[] {
  const [old, now] = [literals(before), literals(after)];
  const gone = [...old].filter(([key, count]) => (now.get(key) ?? 0) < count).map(([key]) => key), come = [...now].filter(([key, count]) => (old.get(key) ?? 0) < count).map(([key]) => key);
  const out: { was: string; now: string; number: boolean }[] = [];
  for (const kind of ['num', 'str']) {
    const [was, is] = [gone, come].map((list) => list.filter((one) => one.startsWith(`${kind}:`)).map((one) => one.slice(4))) as [string[], string[]];
    if (was.length && was.length === is.length && was.length <= 3) was.forEach((one, at) => { out.push({ was: one, now: is[at] as string, number: kind === 'num' }); });
  }
  return out;
}
const PLACES = /^(?:toFixed|round|slice|substring|substr|padStart|padEnd|range|setTimeout|sleep|toPrecision)$/;
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).map((word) => word.toLowerCase().replace(/s$/, '')).filter((word) => word.length > 2 && !/^(?:get|set|the|max|min|num|count|value|data|item|list|length|len|size|self|thi|equal|assert)$/.test(word));
// What a number is held against, added to, called or given with.
const beside = (node: Code): string[] => {
  const up = node.up;
  if (!up || !/^(?:bin|let|assign|pair|kw|call)$/.test(up.k)) return [];
  return [...(/^(?:pair|kw)$/.test(up.k) && up.v ? wordsOf(up.v) : []), ...up.c.filter((one) => one !== node).flatMap((one) => walk(one)).flatMap((one) => (/^(?:id|mem)$/.test(one.k) && one.v ? wordsOf(one.v) : []))];
};
/** Whether a step still goes by a value another one's rule had: in a choice, a sum or what it tells people. */
function goesBy(step: Step, rule: { was: string; now: string; number: boolean }, of: Step): boolean {
  const value = Number(rule.was);
  // A small number is everywhere: it is this rule's only where it is about the same thing.
  const small = rule.number && ((Number.isInteger(value) && Math.abs(value) <= 12) || value === 0.5);
  if (small) {
    const about = new Set([...wordsOf(of.name), ...walk(of.body).filter((one) => one.k === 'num' && Number(one.v) === value).flatMap(beside)]);
    return walk(step.body).some((one) => one.k === 'num' && Number(one.v) === value && !PLACES.test(calledName(one.up?.c[0]).split('.').at(-1) ?? '') && beside(one).some((word) => about.has(word)));
  }
  if (rule.number) {
    if (!Number.isFinite(value) || Math.abs(value) === 1 || value === 0) return false;
    const round = [2, 10, 100, 1000, 60, 24].includes(value);
    // 0.2 is also said as 20%, and used as 1.2.
    const rate = value > 0 && value < 1, near = (one: number, other: number) => Math.abs(one - other) < 1e-9;
    for (const node of walk(step.body)) {
      const up = node.up, called = up?.k === 'call' ? (calledName(up.c[0]).split('.').at(-1) ?? '') : '';
      if (node.k === 'num') {
        if (PLACES.test(called) || up?.k === 'idx' || up?.k === 'slice') continue;
        const one = Number(node.v);
        if (near(one, value) && (!round || (up?.k === 'bin' && /^(?:[=!]=|[<>]=?)$/.test(up.v ?? '')) || up?.k === 'let' || up?.k === 'pair')) return true;
        if (rate && up?.k === 'bin' && /^[*/]$/.test(up.v ?? '') && (near(one, 1 + value) || near(one, 1 - value))) return true;
      } else if (node.k === 'str') {
        for (const match of (node.v ?? '').matchAll(/(\d+(?:[.,]\d+)?)(\s?%)?/g)) {
          const one = Number((match[1] ?? '').replace(',', '.'));
          if (!match[2] && near(one, value) && /[a-z]{2}/i.test(node.v ?? '') && !/https?:|\d{4}-\d/.test(node.v ?? '')) return true;
          if (match[2] && (near(one, value) || (rate && (near(one, value * 100) || (value >= 0.5 && near(one, (1 - value) * 100)))))) return true;
        }
      }
    }
    // The value kept in this step itself.
    return step.body.k === 'num' && near(Number(step.body.v), value) && !round;
  }
  for (const node of walk(step.body)) {
    if (node.k !== 'str' || node.v !== rule.was) continue;
    const up = node.up, called = up?.k === 'call' ? (calledName(up.c[0]).split('.').at(-1) ?? '') : '';
    if (up?.k === 'bin' && /^(?:[=!]=|(?:not )?in)$/.test(up.v ?? '')) return true;
    if (up?.k === 'case' && up.c[0] === node) return true;
    if (/^(?:list|tuple)$/.test(up?.k ?? '') && up?.up?.k === 'bin' && /in$/.test(up.up.v ?? '')) return true;
    if (/^(?:getItem|get|open|read|readFile|readFileSync|load|subscribe|on|once|addEventListener|removeItem|count|filter|startsWith|endsWith|includes)$/.test(called)) return true;
  }
  return false;
}
// What each does to a value on the way: the rates and named steps in its sums.
const factors = (node: Code, version: Version, step: Step): Set<string> => {
  const out = new Set<string>();
  for (const one of walk(node)) {
    if (one.k === 'bin' && /^[-+*/]$/.test(one.v ?? '')) for (const side of one.c) {
      if (side.k === 'num' && !['0', '1', '-1', '100', '2'].includes(side.v ?? '')) out.add(String(Number(side.v)));
      const found = side.k === 'id' || side.k === 'mem' ? target(version, step, side) : undefined;
      if (found?.kind === 'value') { out.add(`${found.file}#${found.key}`); if (found.body.k === 'num') out.add(String(Number(found.body.v))); }
    }
    if (one.k === 'call') { const found = target(version, step, one.c[0]); if (found?.kind === 'function') out.add(`${found.file}#${found.key}()`); }
  }
  return out;
};
const FORMS = (rate: string): string[] => { const value = Number(rate); return !Number.isFinite(value) || value <= 0 ? [rate] : value < 1 ? [rate, String(Math.round((1 + value) * 1e9) / 1e9), String(Math.round((1 - value) * 1e9) / 1e9)] : value < 2 ? [rate, String(Math.round((value - 1) * 1e9) / 1e9)] : [rate]; };
// Text made another way, and a caller that takes it apart by where things are in it.
const madeUp = (step: Step) => [...walk(step.body)].filter((one) => one.k === 'cat' || (one.k === 'str' && /[%{][-\w]|[YMDdmyHh]{2}/.test(one.v ?? ''))).map((one) => (one.k === 'cat' ? one.c.map((part) => (part.k === 'str' ? part.v : (calledName(part) || '?'))).join('|') : one.v)).join('\n');
const TAKES = /^(?:split|slice|substring|substr|match|search|partition|rsplit|replace|exec|strptime|parse|fromisoformat)$/;
const sorting = (step: Step): string | undefined => {
  for (const node of walk(step.body)) {
    if (node.k !== 'call') continue;
    const name = calledName(node.c[0]).split('.').at(-1) || (node.c[0]?.v ?? '');
    if (/^(?:sorted|sort|toSorted|order_by|orderBy)$/.test(name)) {
      const back = node.c.find((one) => one.k === 'kw' && one.v === 'reverse')?.c[0]?.v === 'true', by = node.c[1]?.k === 'fn' ? node.c[1] : undefined, ret = by && [...walk(by)].find((one) => one.k === 'ret')?.c[0];
      if (by?.params?.length === 2 && ret?.k === 'bin' && ret.v === '-') return [...walk(ret.c[0] as Code)].some((one) => one.k === 'id' && one.v === by.params?.[0]?.name) ? 'up' : 'down';
      return back ? 'down' : 'up';
    }
  }
  return undefined;
};

export interface Link {
  // How the caller has it: the call, or the read of a value, in the two features together.
  node: Code;
  // What it calls or reads, as the caller was written against it, and as it is now.
  before: Step;
  after: Step;
  // The change itself, when that is further down (what it calls is as it was).
  changed: { before: Step; after: Step };
}
/** Whether a step still assumes what another used to give back. */
export function resultFits(own: Version, together: Version, caller: Step, link: Link): Verdict | undefined {
  const uses = usesOf(caller, link.node);
  const [old, next] = [givesOf(own, link.before), givesOf(together, link.after)];
  const found = useFits(old, next, uses, together, caller);
  if (found?.state === 'bad') return found;
  const direct = uses.filter((use) => !use.of && !/^(?:none|test|wait)$/.test(use.how));
  const counts = direct.filter((use) => use.how === 'count' || (use.how === 'compare' && !/^(?:lit|str)$/.test(use.other?.k ?? '')));
  const { before, after } = link.changed;
  // What it gives now, measured against what it gave.
  const ran = direct.length || uses.some((use) => use.how === 'test') ? compareRuns(link.before, own, link.after, together) : undefined;
  if (ran?.now === 'opposite' && uses.some((use) => /^(?:test|compare)$/.test(use.how))) return { state: 'bad', why: 'opposite' };
  if (ran?.now && ran.now !== 'opposite') {
    const times = typeof ran.now === 'object' ? ran.now.times : undefined;
    const scale = times !== undefined && [100, 1000, 60, 3600, 24, 1024, 7, 12, 1_000_000].some((by) => Math.abs(times / by - 1) < 1e-6 || Math.abs(times * by - 1) < 1e-6);
    if (scale) {
      const by = times >= 1 ? times : 1 / times;
      // It already turns the new amount back into what it needs.
      const turned = counts.some((use) => use.other?.k === 'num' && Math.abs(Number(use.other.v) / by - 1) < 1e-6 && use.op === (times >= 1 ? '/' : '*'));
      if (turned) return { state: 'fits', why: 'times' };
      if (direct.some((use) => /^(?:count|compare|text|method)$/.test(use.how))) return { state: 'bad', why: 'times', times };
    }
    if (times !== undefined && Math.abs(times + 1) < 1e-9 && counts.length) return { state: 'bad', why: 'meaning' };
    if (typeof ran.now === 'string' && counts.length) return { state: 'bad', why: 'meaning' };
  }
  if (ran?.same) return found;
  // The same thing done in both places: what the step now adds itself, the caller adds again.
  const mine = factors(after.body, together, after), was = factors(before.body, own, before);
  const fresh = [...mine].filter((one) => !was.has(one));
  if (fresh.length && direct.length) {
    const theirs = new Set<string>();
    for (const use of uses) if (use.how === 'count') { let top: Code = use.node; while (top.up && /^(?:bin|un)$/.test(top.up.k)) top = top.up; for (const one of factors(top, together, caller)) theirs.add(one); }
    for (let up: Code | undefined = link.node.up; up; up = up.up) if (up.k === 'call') { const wrap = target(together, caller, up.c[0]); if (wrap) theirs.add(`${wrap.file}#${wrap.key}()`); }
    if (fresh.some((one) => FORMS(one).some((form) => theirs.has(form)))) return { state: 'bad', why: 'twice' };
  }
  if (direct.length && madeUp(before) !== madeUp(after) && old.kinds.has('text') && uses.some((use) => (use.how === 'method' && TAKES.test(use.name ?? '')) || (use.how === 'place') || (use.how === 'given' && TAKES.test(use.name ?? '')))) return { state: 'bad', why: 'shape' };
  const [up, down] = [sorting(before), sorting(after)];
  if (up && up !== down && uses.some((use) => use.how === 'place' || (use.how === 'method' && /^(?:pop|shift|at|slice)$/.test(use.name ?? '')))) return { state: 'bad', why: 'turned' };
  return found;
}
/** Whether a step still goes by the old value of a rule the other one changed. */
export function ruleFits(caller: Step, before: Step, after: Step): Verdict | undefined {
  for (const rule of rulesChanged(before, after)) {
    if (goesBy(caller, rule, before)) return { state: 'bad', why: 'rule', was: rule.was, now: rule.now };
    if (goesBy(caller, { ...rule, was: rule.now, now: rule.was }, after)) return { state: 'fits', why: 'rule' };
  }
  return undefined;
}
/** What is held in a shared place before and now, against how it is read there. */
export function heldFits(own: Version, together: Version, caller: Step, node: Code, before: { step: Step; value: Code }, after: { step: Step; value: Code }): Verdict | undefined {
  return useFits(valueOf(own, before.step, before.value), valueOf(together, after.step, after.value), usesOf(caller, node), together, caller);
}
export const sameCode = (one: Step, other: Step): boolean => canon(one) === canon(other);
