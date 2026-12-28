// What a step works out, compared between two versions of it by working it through on made-up values:
// whether it gives the same whatever it is given (it was only tidied), or what the new answer is to the
// old one (a hundred times as much, the rest of what it was given, the opposite). Nothing of the project
// is run: the code is read, and only plain sums, choices, texts and lists are worked out here. What this
// cannot follow gives no answer.
import { calledName, type Code, localsOf, type Step, walk } from './step-code.ts';
import { sameStep, target, type Version } from './step-use.ts';

class Unknown extends Error {}
class Given extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super();
    this.value = value;
  }
}
class Stopped extends Error {}
// Something handed in, or made elsewhere: what it is shows in how it is used.
class Thing {
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }
}
interface Fn { params: string[]; keys: (string[] | undefined)[]; rest: boolean; body: Code; env: Env }
type Env = Map<string, unknown>[];
const isFn = (value: unknown): value is Fn => !!value && typeof value === 'object' && 'env' in value && 'params' in value;
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const isDict = (value: unknown): value is Map<string, unknown> => value instanceof Map;

const hash = (text: string) => {
  let at = 2166136261;
  for (let i = 0; i < text.length; i++) at = Math.imul(at ^ text.charCodeAt(i), 16777619);
  at ^= at >>> 13;
  return Math.imul(at, 1540483477) >>> 0;
};
const show = (value: unknown): string => {
  if (value instanceof Thing) return `<${value.path}>`;
  if (typeof value === 'number') return String(Math.round(value * 1e6) / 1e6);
  if (isList(value)) return `[${value.map(show).join()}]`;
  if (isDict(value)) return `{${[...value].map(([key, one]) => `${key}:${show(one)}`).sort().join()}}`;
  if (isFn(value)) return 'fn';
  return JSON.stringify(value) ?? 'null';
};
const ROUND: Record<string, (value: number) => number> = { round: Math.round, floor: Math.floor, ceil: Math.ceil, trunc: Math.trunc, abs: Math.abs, sqrt: Math.sqrt };

class Run {
  fuel = 4000;
  readonly numbers = new Map<string, number>();
  readonly done: string[] = [];
  private readonly seed: number;
  private readonly pool: number[];
  private readonly words: string[];
  private readonly version: Version;
  private readonly stable: (step: Step) => boolean;
  // Only numbers of the pool are made up: an example for a person to read.
  private readonly plain: boolean;
  // What these pieces of code came to, the last time they were worked out.
  readonly watch = new Map<Code, unknown>();
  constructor(version: Version, seed: number, pool: number[], words: string[], stable: (step: Step) => boolean, plain = false) {
    this.version = version;
    this.seed = seed;
    this.pool = pool;
    this.words = words;
    this.stable = stable;
    this.plain = plain;
  }
  private number(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof Thing) {
      const known = this.numbers.get(value.path);
      if (known !== undefined) return known;
      const at = hash(`${this.seed}:${value.path}`), made = (this.plain || at % 3 === 0) && this.pool.length ? (this.pool[(at >>> 3) % this.pool.length] as number) : ((at >>> 3) % 40_000) / 100 + 1;
      this.numbers.set(value.path, made);
      return made;
    }
    throw new Unknown();
  }
  private text(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return show(value);
    if (value instanceof Thing) return `‹${value.path}›`;
    if (value === null || typeof value === 'boolean') return String(value);
    throw new Unknown();
  }
  private list(value: unknown): unknown[] {
    if (isList(value)) return value;
    if (value instanceof Thing) return [new Thing(`${value.path}.0`), new Thing(`${value.path}.1`)];
    if (isDict(value)) return [...value.keys()];
    if (typeof value === 'string') return [...value];
    throw new Unknown();
  }
  private truth(value: unknown): boolean {
    if (value instanceof Thing) return hash(`${this.seed}?${value.path}`) % 4 !== 0;
    if (isList(value)) return this.version.code(this.lang)?.lang === 'py' ? value.length > 0 : true;
    return isDict(value) || isFn(value) ? true : !!value;
  }
  private lang = '';
  private equal(a: unknown, b: unknown): boolean {
    if (a instanceof Thing && b instanceof Thing) return a.path === b.path;
    if (b instanceof Thing) return this.equal(b, a);
    if (a instanceof Thing) {
      if (typeof b === 'number') return this.number(a) === b;
      if (b === null) return hash(`${this.seed}0${a.path}`) % 8 === 0;
      if (typeof b === 'boolean') return this.truth(a) === b;
      if (typeof b === 'string') return this.words.length ? this.words[hash(`${this.seed}w${a.path}`) % this.words.length] === b : false;
      throw new Unknown();
    }
    if (typeof a === 'object' && a && typeof b === 'object' && b) return show(a) === show(b);
    return a === b;
  }
  private get(env: Env, name: string): { value: unknown } | undefined {
    for (const scope of env) if (scope.has(name)) return { value: scope.get(name) };
    return undefined;
  }
  private put(env: Env, node: Code | undefined, value: unknown, step: Step, fresh: boolean): void {
    if (!node) return;
    if (node.k === 'id' && node.v) {
      const scope = fresh ? undefined : env.find((one) => one.has(node.v as string));
      if (!fresh && !scope && !localsOf(step).has(node.v)) { this.done.push(`${node.v}=${show(value)}`); return; }
      // A name set again is the same name (Python has no word for a new one).
      (env.find((one) => one.has(node.v as string)) ?? env[0] as Map<string, unknown>).set(node.v, value);
    } else if (node.k === 'plist') {
      const list = this.list(value);
      if (value instanceof Thing) { node.c.forEach((one, at) => { this.put(env, one, new Thing(`${value.path}.${at}`), step, fresh); }); return; }
      node.c.forEach((one, at) => { this.put(env, one.k === 'rest' ? one.c[0] : one, one.k === 'rest' ? list.slice(at) : list[at] ?? null, step, fresh); });
    } else if (node.k === 'pobj') {
      for (const one of node.c) { if (one.k !== 'pkey') throw new Unknown(); this.put(env, one.c[0], this.member(value, one.v ?? ''), step, fresh); }
    } else if (node.k === 'mem') {
      const on = this.eval(node.c[0], env, step);
      if (isDict(on)) on.set(node.v ?? '', value);
      else if (on instanceof Thing) this.done.push(`${on.path}.${node.v}=${show(value)}`);
      else throw new Unknown();
    } else if (node.k === 'idx') {
      const on = this.eval(node.c[0], env, step), at = this.eval(node.c[1], env, step);
      if (isDict(on)) on.set(this.text(at), value);
      else if (isList(on) && typeof at === 'number') on[at] = value;
      else if (on instanceof Thing) this.done.push(`${on.path}[${show(at)}]=${show(value)}`);
      else throw new Unknown();
    } else throw new Unknown();
  }
  private member(on: unknown, name: string): unknown {
    if (isDict(on)) return on.has(name) ? on.get(name) : null;
    if (on instanceof Thing) return name === 'length' ? 2 : new Thing(`${on.path}.${name}`);
    if (name === 'length' && (isList(on) || typeof on === 'string')) return on.length;
    if (on === null) throw new Stopped();
    throw new Unknown();
  }
  call(fn: Fn, args: unknown[], step: Step): unknown {
    const scope = new Map<string, unknown>();
    fn.params.forEach((name, at) => {
      const value = fn.rest && at === fn.params.length - 1 ? args.slice(at) : at < args.length ? args[at] : null;
      for (const key of fn.keys[at] ?? []) scope.set(key, this.member(value, key));
      scope.set(name, value);
    });
    return this.body(fn.body, [scope, ...fn.env], step);
  }
  private body(node: Code, env: Env, step: Step): unknown {
    try { this.eval(node, env, step); } catch (error) { if (error instanceof Given) return error.value; throw error; }
    return null;
  }
  /** A step worked through with these values. */
  step(step: Step, args: unknown[], named: Map<string, unknown>, depth: number): unknown {
    if (depth > 5 || step.many || step.kind === 'class') throw new Unknown();
    const before = this.lang;
    this.lang = step.file;
    try {
      if (step.kind === 'value') return this.eval(step.body, [new Map()], step, depth);
      const scope = new Map<string, unknown>();
      (step.params ?? []).forEach((param, at) => {
        const value = param.rest === 'list' ? args.slice(at) : param.rest ? new Map(named) : at < args.length && !param.named ? args[at] : named.has(param.name) ? named.get(param.name) : param.value ? this.eval(param.value, [scope], step, depth) : null;
        for (const key of param.keys ?? []) scope.set(key.name, this.member(value, key.name));
        scope.set(param.name, value);
      });
      this.depth = depth;
      return this.body(step.body, [scope], step);
    } finally { this.lang = before; }
  }
  private depth = 0;
  private sum(a: unknown, b: unknown, op: string): unknown {
    if (op === '+') {
      if (isList(a) && isList(b)) return [...a, ...b];
      if (typeof a === 'string' || typeof b === 'string') return this.text(a) + this.text(b);
    }
    const [x, y] = [this.number(a), this.number(b)];
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return x / y;
      case '//': return Math.floor(x / y);
      case '%': return x % y;
      case '**': return x ** y;
      default: throw new Unknown();
    }
  }
  private compare(a: unknown, b: unknown, op: string): boolean {
    if (op === '==' || op === '!=') return this.equal(a, b) === (op === '==');
    if (op === 'in' || op === 'not in') {
      if (b instanceof Thing) return (hash(`${this.seed}in${b.path}${show(a)}`) % 2 === 0) === (op === 'in');
      return (typeof b === 'string' ? b.includes(this.text(a)) : isDict(b) ? b.has(this.text(a)) : this.list(b).some((one) => this.equal(one, a))) === (op === 'in');
    }
    if (typeof a === 'string' && typeof b === 'string') return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
    const [x, y] = [this.number(a), this.number(b)];
    return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : op === '>=' ? x >= y : (() => { throw new Unknown(); })();
  }
  eval(node: Code | undefined, env: Env, step: Step, depth = this.depth): unknown {
    if (!node) return null;
    const value = this.work(node, env, step, depth);
    if (this.watch.has(node)) this.watch.set(node, value);
    return value;
  }
  private work(node: Code, env: Env, step: Step, depth: number): unknown {
    if (this.fuel-- < 0) throw new Unknown();
    const on = (at: number) => this.eval(node.c[at], env, step, depth);
    switch (node.k) {
      case 'num': { const value = Number(node.v); if (!Number.isFinite(value)) throw new Unknown(); return value; }
      case 'str': return node.v ?? '';
      case 'lit': return node.v === 'null' ? null : node.v === 'true';
      case 'cat': return node.c.map((one) => this.text(this.eval(one, env, step, depth))).join('');
      case 'id': {
        const known = this.get(env, node.v ?? '');
        if (known) return known.value;
        const found = target(this.version, step, node);
        if (found?.kind === 'value') {
          try { return this.step(found, [], new Map(), depth + 1); } catch (error) { if (!(error instanceof Unknown) || !this.stable(found)) throw error; }
          return new Thing(`${found.file}#${found.key}`);
        }
        if (found && !this.stable(found)) throw new Unknown();
        return new Thing(node.v ?? '');
      }
      case 'mem': {
        const found = target(this.version, step, node);
        if (found?.kind === 'value') return this.step(found, [], new Map(), depth + 1);
        const held = on(0);
        return node.opt && held === null ? null : this.member(held, node.v ?? '');
      }
      case 'idx': {
        const [held, at] = [on(0), on(1)];
        if (isList(held) && typeof at === 'number') return held[at < 0 ? held.length + at : at] ?? null;
        if (held instanceof Thing) return new Thing(`${held.path}[${show(at)}]`);
        return isDict(held) ? this.member(held, this.text(at)) : (() => { throw new Unknown(); })();
      }
      case 'bin': {
        if (node.v === 'and') { const a = on(0); return this.truth(a) ? on(1) : a; }
        if (node.v === 'or') { const a = on(0); return this.truth(a) ? a : on(1); }
        if (node.v === '??') { const a = on(0); return a === null ? on(1) : a; }
        return /^(?:[=!<>]=|[<>]|(?:not )?in)$/.test(node.v ?? '') ? this.compare(on(0), on(1), node.v as string) : this.sum(on(0), on(1), node.v ?? '');
      }
      case 'un': return node.v === 'not' ? !this.truth(on(0)) : node.v === '-' ? -this.number(on(0)) : node.v === '+' ? this.number(on(0)) : (() => { throw new Unknown(); })();
      case 'cond': return this.truth(on(0)) ? on(1) : on(2);
      case 'await': return on(0);
      case 'fn': return { params: (node.params ?? []).map((one) => one.name), keys: (node.params ?? []).map((one) => one.keys?.map((key) => key.name)), rest: !!node.params?.at(-1)?.rest, body: node.c[0], env } as Fn;
      case 'list':
      case 'tuple': return node.c.flatMap((one) => (one.k === 'spread' ? this.list(this.eval(one.c[0], env, step, depth)) : [this.eval(one, env, step, depth)]));
      case 'obj': {
        const out = new Map<string, unknown>();
        for (const one of node.c) {
          if (one.k === 'spread') { const more = this.eval(one.c[0], env, step, depth); if (isDict(more)) for (const [key, value] of more) out.set(key, value); else if (more instanceof Thing) out.set(`...${more.path}`, true); else throw new Unknown(); }
          else if (one.k === 'pair') out.set(one.v ?? this.text(this.eval(one.c[1], env, step, depth)), this.eval(one.c[0], env, step, depth));
          else throw new Unknown();
        }
        return out;
      }
      case 'comp': {
        const out: unknown[] = [];
        const each = (at: number, scope: Env): void => {
          const one = node.c[at];
          if (!one) { out.push(node.v === 'obj' ? [this.text(this.eval(node.c[0]?.c[1], scope, step, depth)), this.eval(node.c[0]?.c[0], scope, step, depth)] : this.eval(node.c[0], scope, step, depth)); return; }
          if (one.k === 'cif') { if (this.truth(this.eval(one.c[0], scope, step, depth))) each(at + 1, scope); return; }
          for (const item of this.list(this.eval(one.c[1], scope, step, depth))) { const inner: Env = [new Map(), ...scope]; this.fresh(inner, one.c[0], item, step); each(at + 1, inner); }
        };
        each(1, env);
        return node.v === 'obj' ? new Map(out as [string, unknown][]) : out;
      }
      case 'block': { for (const one of node.c) this.eval(one, env, step, depth); return null; }
      case 'let': this.put(env, node.c[0], node.c[1] ? on(1) : null, step, true); return null;
      case 'assign': {
        const value = node.v === '=' ? on(1) : this.sum(on(0), on(1), (node.v ?? '').slice(0, -1));
        this.put(env, node.c[0], value, step, false);
        return value;
      }
      case 'if': if (this.truth(on(0))) on(1); else on(2); return null;
      case 'for': for (const item of this.list(on(1))) { this.fresh(env, node.c[0], item, step); on(2); } return null;
      case 'ret': throw new Given(on(0));
      case 'throw': throw new Stopped();
      case 'step': return null;
      case 'call': return this.called(node, env, step, depth);
      default: throw new Unknown();
    }
  }
  private fresh(env: Env, node: Code | undefined, value: unknown, step: Step): void {
    const names = node?.k === 'id' ? [node.v ?? ''] : (node?.c ?? []).map((one) => one.v ?? one.c[0]?.v ?? '');
    for (const name of names) env[0]?.set(name, null);
    this.put(env, node, value, step, true);
  }
  private called(node: Code, env: Env, step: Step, depth: number): unknown {
    const fn = node.c[0], given = node.c.slice(1), name = calledName(fn), last = name.split('.').at(-1) ?? '';
    const args: unknown[] = [], named = new Map<string, unknown>();
    for (const one of given) {
      if (one.k === 'kw') named.set(one.v ?? '', this.eval(one.c[0], env, step, depth));
      else if (one.k === 'spread') args.push(...this.list(this.eval(one.c[0], env, step, depth)));
      else args.push(this.eval(one, env, step, depth));
    }
    const apply = (value: unknown, list: unknown[]): unknown => (isFn(value) ? this.call(value, list, step) : (() => { throw new Unknown(); })());
    const [a, b] = args;
    const local = fn?.k === 'id' ? this.get(env, fn.v ?? '') : undefined;
    if (local) return isFn(local.value) ? this.call(local.value, args, step) : this.elsewhere(name, args, named, node);
    const found = target(this.version, step, fn);
    if (found) {
      const before = this.depth;
      try { return this.step(found, args, named, depth + 1); } catch (error) {
        if (!(error instanceof Unknown) || !this.stable(found)) throw error;
        return this.elsewhere(name, args, named, node);
      } finally { this.depth = before; }
    }
    if (fn?.k === 'id' || /^(?:Math|math|Number|Object|JSON|Array|builtins)\./.test(name)) {
      if (last in ROUND && (args.length === 1 || last === 'round')) {
        const value = this.number(a);
        if (typeof b === 'number') { const by = 10 ** b; return Math.round(value * by) / by; }
        return (ROUND[last] as (value: number) => number)(value);
      }
      switch (last) {
        case 'len': return a instanceof Thing ? 2 : isDict(a) ? a.size : this.list(a).length;
        case 'sum': return this.list(a).reduce((all: number, one) => all + this.number(one), args.length > 1 ? this.number(b) : 0);
        case 'min':
        case 'max': { const list = (args.length === 1 ? this.list(a) : args).map((one) => this.number(one)); return last === 'min' ? Math.min(...list) : Math.max(...list); }
        case 'int':
        case 'parseInt': return Math.trunc(this.number(a));
        case 'float':
        case 'Number':
        case 'parseFloat':
        case 'Decimal': return typeof a === 'string' && Number.isFinite(Number(a)) ? Number(a) : this.number(a);
        case 'str':
        case 'String': return this.text(a);
        case 'bool':
        case 'Boolean': return this.truth(a);
        case 'list':
        case 'tuple':
        case 'from': return args.length ? [...this.list(a)] : [];
        case 'dict': if (!args.length) return new Map(named); break;
        case 'any': return this.list(a).some((one) => this.truth(one));
        case 'all': return this.list(a).every((one) => this.truth(one));
        case 'enumerate': return this.list(a).map((one, at) => [at, one]);
        case 'range': if (typeof a === 'number' && a < 50 && args.length === 1) return Array.from({ length: a }, (_, at) => at); break;
        case 'keys': if (isDict(a)) return [...a.keys()]; break;
        case 'values': if (isDict(a)) return [...a.values()]; break;
        case 'pow': return this.number(a) ** this.number(b);
        default:
      }
    }
    if (fn?.k === 'mem') {
      const on = this.eval(fn.c[0], env, step, depth);
      if (isList(on) || (on instanceof Thing && /^(?:map|filter|reduce|some|every|forEach|flatMap)$/.test(last) && isFn(a))) {
        const list = this.list(on);
        switch (last) {
          case 'map': return list.map((one, at) => apply(a, [one, at]));
          case 'flatMap': return list.flatMap((one, at) => { const made = apply(a, [one, at]); return isList(made) ? made : [made]; });
          case 'filter': return list.filter((one, at) => this.truth(apply(a, [one, at])));
          case 'some': return list.some((one, at) => this.truth(apply(a, [one, at])));
          case 'every': return list.every((one, at) => this.truth(apply(a, [one, at])));
          case 'forEach': list.forEach((one, at) => { apply(a, [one, at]); }); return null;
          case 'reduce': return args.length > 1 ? list.reduce((all, one, at) => apply(a, [all, one, at]), b) : list.slice(1).reduce((all, one, at) => apply(a, [all, one, at + 1]), list[0]);
          case 'push':
          case 'append': list.push(...args); return null;
          case 'join': return list.map((one) => this.text(one)).join(args.length ? this.text(a) : ',');
          case 'includes': return list.some((one) => this.equal(one, a));
          case 'slice': return list.slice(this.number(a), args.length > 1 ? this.number(b) : undefined);
          case 'concat': return [...list, ...this.list(a)];
          case 'reverse': return [...list].reverse();
          default: throw new Unknown();
        }
      }
      if (isDict(on)) {
        if (last === 'get') return on.has(this.text(a)) ? on.get(this.text(a)) : (args[1] ?? null);
        if (last === 'items') return [...on].map(([key, value]) => [key, value]);
        if (last === 'keys') return [...on.keys()];
        if (last === 'values') return [...on.values()];
        throw new Unknown();
      }
      if (last === 'toFixed') { const value = this.number(on).toFixed(args.length ? this.number(a) : 0); return value; }
      if (typeof on === 'string') {
        switch (last) {
          case 'trim':
          case 'strip': return on.trim();
          case 'upper':
          case 'toUpperCase': return on.toUpperCase();
          case 'lower':
          case 'toLowerCase': return on.toLowerCase();
          case 'startsWith':
          case 'startswith': return on.startsWith(this.text(a));
          case 'endsWith':
          case 'endswith': return on.endsWith(this.text(a));
          case 'includes': return on.includes(this.text(a));
          case 'join': return this.list(a).map((one) => this.text(one)).join(on);
          case 'replace': return on.replace(this.text(a), this.text(b));
          case 'split': if (args.length) return on.split(this.text(a)); break;
          default:
        }
        throw new Unknown();
      }
      if (on instanceof Thing) {
        if (last === 'get' && typeof a === 'string') return new Thing(`${on.path}.${a}`);
        return this.elsewhere(`${on.path}.${last}`, args, named, node);
      }
      if (typeof on === 'number') return new Thing(`${last}(${[on, ...args].map(show).join()})`);
      throw new Unknown();
    }
    return this.elsewhere(name, args, named, node);
  }
  // Not of this project, or the same in both versions: the same for the same values. On its own line it
  // is something the step does, not only something it works out.
  private elsewhere(name: string, args: unknown[], named: Map<string, unknown>, node: Code): Thing {
    if (!name || args.some(isFn)) throw new Unknown();
    const said = `${name}(${[...args.map(show), ...[...named].map(([key, value]) => `${key}=${show(value)}`)].join()})`;
    if (node.up?.k === 'block' || (node.up?.k === 'await' && node.up.up?.k === 'block')) this.done.push(said);
    return new Thing(said);
  }
}

const numbersIn = (step: Step) => [...walk(step.body)].filter((one) => one.k === 'num').map((one) => Number(one.v)).filter(Number.isFinite);
const chooses = (step: Step) => [...walk(step.body)].some((one) => /^(?:if|cond|cif|switch)$/.test(one.k) || (one.k === 'bin' && /^(?:[=!<>]=|[<>]|and|or|\?\?|(?:not )?in)$/.test(one.v ?? '')));

export interface Compared {
  // It gives the same, whatever it is given.
  same: boolean;
  // What the new answer is to the old one: `times` it, the opposite, what is left of what it was given
  // (rest), or the old answer with or without what it was given.
  now?: { times: number } | 'opposite' | 'rest' | 'with' | 'without';
}
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** Two versions of one step, worked through on the same made-up values; undefined when either has
 * something in it that cannot be worked out here. */
export function compareRuns(before: Step, old: Version, after: Step, now: Version): Compared | undefined {
  if (!/^(?:function|value)$/.test(before.kind) || before.kind !== after.kind) return undefined;
  const near_ = (step: Step, version: Version) => [step, ...[...step.names].flatMap((name) => { const found = localsOf(step).has(name) ? undefined : version.find(step.file, name, step)?.step; return found && /^(?:value|function)$/.test(found.kind) ? [found] : []; })];
  const parts = [near_(before, old), near_(after, now)] as [Step[], Step[]];
  const literals = parts.map((list) => list.flatMap(numbersIn).sort((a, b) => a - b)) as [number[], number[]];
  const pool = [...new Set(literals.flat().flatMap((one) => [one, one + 1, Math.max(0, one - 1), one / 2, one * 1.5]))].slice(0, 80);
  const words = [...new Set(parts.flat().flatMap((step) => [...walk(step.body)].filter((one) => one.k === 'str').map((one) => one.v ?? '')))].slice(0, 12);
  // Something it uses that cannot be worked out is the same thing in both when its code is.
  const stable = (step: Step) => { const [a, b] = [old.step(step), now.step(step)]; return !!a && !!b && old.code(step.file)?.hash === now.code(step.file)?.hash; };
  const outcomes: [unknown, unknown, Map<string, number>][] = [];
  let same = true;
  for (let seed = 0; seed < 48; seed++) {
    const answers: unknown[] = [], traces: string[] = [];
    let numbers = new Map<string, number>();
    for (const [step, version] of [[before, old], [after, now]] as [Step, Version][]) {
      const run = new Run(version, seed, pool, [...words, '…'], stable);
      let value: unknown, stopped = false;
      try {
        // By place, and as many as before: a caller does not see what it calls what it is given.
        value = run.step(step, (before.params ?? []).map((param, at) => new Thing(param.keys ? 'given' : `given ${at}`)), new Map((before.params ?? []).filter((one) => one.named).map((one) => [one.name, new Thing(`given ${one.name}`)])), 0);
      } catch (error) {
        if (error instanceof Stopped) stopped = true;
        else return undefined;
      }
      answers.push(stopped ? undefined : value);
      traces.push(`${run.done.join(';')}→${stopped ? 'stopped' : show(value)}`);
      numbers = new Map([...numbers, ...run.numbers]);
    }
    if (traces[0] !== traces[1]) same = false;
    outcomes.push([answers[0], answers[1], numbers]);
  }
  // A limit moved out of sight of these values: not the same for certain.
  if (same && (chooses(before) || chooses(after)) && literals[0].join() !== literals[1].join()) return undefined;
  if (same) return { same };
  if (outcomes.every(([a, b]) => typeof a === 'boolean' && typeof b === 'boolean' && a !== b)) return { same, now: 'opposite' };
  // A thing handed on as it is counts as the number it stands for.
  const value = (one: unknown, numbers: Map<string, number>) => (typeof one === 'number' ? one : one instanceof Thing ? numbers.get(one.path) : undefined);
  const pairs = outcomes.map(([a, b, numbers]) => [value(a, numbers), value(b, numbers), numbers] as [number | undefined, number | undefined, Map<string, number>]);
  if (pairs.some(([a, b]) => a === undefined || b === undefined)) return { same };
  const sure = pairs as [number, number, Map<string, number>][];
  const telling = sure.filter(([a, b]) => Math.abs(a) > 1e-9 || Math.abs(b) > 1e-9);
  if (telling.length < (before.kind === 'value' ? 1 : 8)) return { same };
  if (before.kind === 'function')
    for (const path of telling[0]?.[2].keys() ?? []) {
      const given = telling.map(([a, b, numbers]) => [a, b, numbers.get(path) ?? Number.NaN] as [number, number, number]);
      if (given.every(([a, b, x]) => near(a + b, x))) return { same, now: 'rest' };
      if (given.every(([a, b, x]) => near(b - a, x))) return { same, now: 'with' };
      if (given.every(([a, b, x]) => near(a - b, x))) return { same, now: 'without' };
    }
  const times = telling.every(([a]) => Math.abs(a) > 1e-9) ? (telling[0] as [number, number, unknown])[1] / (telling[0] as [number, number, unknown])[0] : Number.NaN;
  if (Number.isFinite(times) && telling.every(([a, b]) => near(b, a * times) || (Math.abs(b) > 100 && Math.abs(b - a * times) <= 0.51) || Math.abs(b - a * times) <= 0.0051)) return { same, now: { times } };
  return { same };
}
export const sameAnswer = (before: Step, old: Version, after: Step, now: Version): boolean => sameStep(before, after) && compareRuns(before, old, after, now)?.same === true;

// --- one example, for a person --------------------------------------------------------------------------
type Told = number | string | boolean;
export interface Example {
  // What the changed step was given, when that is one number.
  given?: number;
  // What it gave for that, and what it gives now.
  was: Told;
  now: Told;
  // The number a person reads in what the other step writes with it, then and now, with what stands beside
  // it there: the sign before it, the word after it.
  read?: { was: number; now: number; before?: string; after?: string };
  // What the other step works out with it, when that is a number.
  out?: { was: number; now: number };
}
const PLAIN = [5, 1, 0, 10, 2, 5, 1, 20];
const SEEDS = 96;
const NOTHING = Symbol('not worked out');
const told = (value: unknown, run: Run): Told | undefined => {
  if (value instanceof Thing) return run.numbers.get(value.path);
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined;
  return typeof value === 'boolean' || (typeof value === 'string' && value.length > 0 && value.length <= 40 && !value.includes('‹')) ? value : undefined;
};
// A small whole number says it best.
const hard = (value: Told): number => (typeof value !== 'number' ? 0 : value === 0 ? 40 : (Number.isInteger(value) ? 0 : 60) + (value < 0 ? 30 : 0) + Math.abs(Math.log(Math.abs(value) / 5)) * 4);
const poolOf = (steps: Step[]) => [...PLAIN, ...new Set(steps.flatMap(numbersIn).filter((one) => one > 2).flatMap((one) => [one, one + 10]))].slice(0, 24);
const wordsIn = (steps: Step[]) => [...new Set(steps.flatMap((step) => [...walk(step.body)].filter((one) => one.k === 'str').map((one) => one.v ?? '')))].slice(0, 12);
const stably = (old: Version, now: Version) => (step: Step) => { const [a, b] = [old.step(step), now.step(step)]; return !!a && !!b && old.code(step.file)?.hash === now.code(step.file)?.hash; };
const handed = (step: Step): [unknown[], Map<string, unknown>] => [(step.params ?? []).map((param, at) => new Thing(param.keys ? 'given' : `given ${at}`)), new Map((step.params ?? []).filter((one) => one.named).map((one) => [one.name, new Thing(`given ${one.name}`)]))];
const work = (run: Run, step: Step, args: [unknown[], Map<string, unknown>]): unknown => { try { return run.step(step, ...args, 0); } catch (error) { if (error instanceof Unknown || error instanceof Stopped || error instanceof RangeError) return NOTHING; throw error; } };

/** One small example of what a changed step gives now and what it gave. */
export function stepExample(before: Step, old: Version, after: Step, now: Version): Example | undefined {
  if (!/^(?:function|value)$/.test(before.kind) || before.kind !== after.kind) return undefined;
  const pool = poolOf([before, after]), words = wordsIn([before, after]), args = handed(before);
  let best: { example: Example; cost: number } | undefined;
  for (let seed = 0; seed < SEEDS; seed++) {
    const [a, b] = [new Run(old, seed, pool, words, stably(old, now), true), new Run(now, seed, pool, words, stably(old, now), true)];
    const [was, is] = [told(work(a, before, args), a), told(work(b, after, args), b)];
    if (was === undefined || is === undefined || typeof was !== typeof is || was === is) continue;
    const numbers = [...new Map([...a.numbers, ...b.numbers])].filter(([path]) => /^given( \d+)?$/.test(path)), given = numbers.length === 1 ? numbers[0]?.[1] : undefined;
    const cost = hard(was) + hard(is) / 2 + (given === undefined ? 0 : hard(given) / 4);
    if (!best || cost < best.cost) best = { example: { was, now: is, ...(given === undefined ? {} : { given }) }, cost };
  }
  return best?.example;
}
// The texts a step puts together, whole.
const textsOf = (step: Step): Code[] => { const join = (one?: Code) => !!one && (one.k === 'cat' || (one.k === 'bin' && one.v === '+')); return [...walk(step.body)].filter((one) => join(one) && !join(one.up)); };
const NUMBER = /\d+(?:\.\d+)?/g;
function readIn(was: unknown, now: unknown): Example['read'] {
  if (typeof was !== 'string' || typeof now !== 'string' || was === now) return undefined;
  // The numbers of things that are only named here are no numbers of the text.
  const [a, b] = [was, now].map((text) => [...text.replace(/‹[^›]*›/g, (one) => '·'.repeat(one.length)).matchAll(NUMBER)]) as [RegExpMatchArray[], RegExpMatchArray[]];
  if (a.length !== b.length || was.replace(NUMBER, '#') !== now.replace(NUMBER, '#')) return undefined;
  const at = a.findIndex((one, index) => Number(one[0]) !== Number(b[index]?.[0]));
  if (at < 0) return undefined;
  const one = a[at] as RegExpMatchArray, start = one.index ?? 0, sign = /([$€£¥])\s?$/.exec(was.slice(0, start))?.[1], word = /^\s?(%|[A-Za-z€£]+)/.exec(was.slice(start + one[0].length))?.[1];
  return { was: Number(one[0]), now: Number(b[at]?.[0]), ...(sign ? { before: sign } : {}), ...(word ? { after: word } : {}) };
}
/** One small example of what a step gets from another that changed, and what it makes of it: `node` is
 * where it is used, in the caller as it was written and in the two features together. */
export function useExample(own: Version, caller: Step, node: Code, together: Version, here: Step, there: Code, parts: Step[]): Example | undefined {
  if (caller.kind !== 'function' || here.kind !== 'function') return undefined;
  const pool = poolOf([caller, ...parts]), words = wordsIn([caller, ...parts]), args = handed(caller);
  const [texts, others] = [textsOf(caller), textsOf(here)];
  let best: { example: Example; cost: number } | undefined;
  for (let seed = 0; seed < SEEDS; seed++) {
    const [a, b] = [new Run(own, seed, pool, words, stably(own, together), true), new Run(together, seed, pool, words, stably(own, together), true)];
    for (const [run, nodes] of [[a, [node, ...texts]], [b, [there, ...others]]] as [Run, Code[]][]) for (const one of nodes) run.watch.set(one, NOTHING);
    const [first, second] = [work(a, caller, args), work(b, here, args)];
    const [was, is] = [told(a.watch.get(node), a), told(b.watch.get(there), b)];
    if (was === undefined || is === undefined || typeof was !== typeof is || was === is) continue;
    const read = texts.length === others.length ? texts.map((one, at) => readIn(a.watch.get(one), b.watch.get(others[at] as Code))).find((one) => one) : undefined;
    const out = [told(first, a), told(second, b)];
    const example: Example = { was, now: is, ...(read ? { read } : {}), ...(typeof out[0] === 'number' && typeof out[1] === 'number' && out[0] !== out[1] ? { out: { was: out[0], now: out[1] } } : {}) };
    const cost = hard(was) + hard(is) / 2 + (read ? hard(read.was) / 2 : texts.length ? 80 : 0) + (example.out ? hard(example.out.was) / 4 : 0);
    if (!best || cost < best.cost) best = { example, cost };
  }
  return best?.example;
}
