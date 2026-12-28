// Who uses what, in one version of the project's files: the step a name in the code means (in its own
// file, brought in from another, handed on by a third), the calls and reads of a step in another, and
// the values one step writes that another reads (a field of the same thing, a shared value, what is
// kept under the same name). From the code alone, in the languages the map reads; where a name could
// mean two things, nothing is said. Nothing here names a project.
import path from 'node:path';
import project from '../project/graph.cjs';
import { type Binding, calledName, type Code, type FileCode, fileCode, localsOf, type Parsers, type Step, walk } from './step-code.ts';

const { posix } = path;
export interface Found {
  step?: Step;
  // The file itself, when the name stands for all of it.
  file?: string;
}
export const sameStep = (a: Step, b: Step) => a.file === b.file && a.key === b.key;
const MANIFEST = /(^|\/)(?:package\.json|go\.mod|Cargo\.toml)$/;

/** One version of the project: which files it has and what they say. Each is read when it is asked for. */
export class Version {
  private readonly codes = new Map<string, FileCode | undefined>();
  private about: any;
  private packages: Map<string, string> | undefined;
  readonly parsers: Parsers;
  readonly files: Set<string>;
  readonly read: (file: string) => string | undefined;
  constructor(parsers: Parsers, files: Set<string>, read: (file: string) => string | undefined) {
    this.parsers = parsers;
    this.files = files;
    this.read = read;
  }
  code(file: string): FileCode | undefined {
    if (!this.codes.has(file)) {
      const text = this.files.has(file) ? this.read(file) : undefined;
      this.codes.set(file, text === undefined || text.length > 600_000 ? undefined : fileCode(this.parsers, file, project.sourceView(file, text).text));
    }
    return this.codes.get(file);
  }
  step(like: Pick<Step, 'file' | 'key'>): Step | undefined {
    return this.code(like.file)?.steps.find((one) => one.key === like.key);
  }
  private get context() {
    if (!this.about) {
      const manifests: Record<string, string> = {};
      for (const file of this.files) if (MANIFEST.test(file) && !/(^|\/)node_modules\//.test(file)) manifests[file] = this.read(file) ?? '';
      this.about = project.resolutionContext([...this.files], manifests);
      this.packages = new Map();
      for (const [file, text] of Object.entries(manifests)) {
        const name = posix.basename(file) === 'package.json' ? /"name"\s*:\s*"([^"]+)"/.exec(text)?.[1] : undefined;
        if (name) this.packages.set(name, posix.dirname(file) === '.' ? '' : posix.dirname(file));
      }
    }
    return this.about;
  }
  private readonly homes = new Map<string, string[]>();
  /** The files an import may mean. */
  resolve(from: string, { spec, member }: Binding): string[] {
    const key = `${from}\0${spec}\0${member}`, known = this.homes.get(key);
    if (known) return known;
    const context = this.context;
    let found = project.resolveImport(from, { spec, names: member === '*' || member === 'default' ? [] : [member], kind: 'module', line: 1 }, context) as string[];
    if (!found.length && /\.[cm]?[jt]sx?$/.test(from) && spec && !spec.startsWith('.')) {
      // Another package of this project, or a short name for a folder of it (@/lib/price).
      const own = [...(this.packages ?? [])].find(([name]) => spec === name || spec.startsWith(`${name}/`));
      const rest = own ? spec.slice(own[0].length + 1) : /^(?:@|~|#|src)\//.test(spec) ? spec.replace(/^[^/]*\//, '') : undefined;
      if (rest !== undefined) {
        const tail = rest.replace(/\.[cm]?[jt]sx?$/, ''), wanted = new RegExp(`(?:^|/)${tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || '(?:index|main)'}(?:/index)?\\.[cm]?[jt]sx?$`);
        const inside = [...this.files].filter((file) => (own ? !own[1] || file.startsWith(`${own[1]}/`) : true) && wanted.test(file) && !/(^|\/)(?:dist|node_modules)\//.test(file));
        found = inside.length > 3 ? [] : inside;
      }
    }
    // Go gives the whole package; the same one is where it is asked from too.
    this.homes.set(key, found);
    return found;
  }
  /** What a file gives under a name. */
  given(file: string, name: string, depth = 0): Found | undefined {
    const code = this.code(file);
    if (!code || depth > 5) return undefined;
    const as = code.gives.get(name);
    if (as?.local) { const own = code.steps.find((one) => one.name === as.local && !one.owner && !one.within && one.kind !== 'test'); return own ? { step: own } : this.find(file, as.local, undefined, depth + 1); }
    if (as?.from) return this.bound(file, as.from, depth + 1);
    const own = code.steps.find((one) => one.name === name && !one.owner && !one.within && one.kind !== 'test' && one.kind !== 'top');
    if (own) return { step: own };
    // A Python package hands on what it brings in.
    if (code.lang === 'py' && code.imports.has(name)) return this.bound(file, code.imports.get(name) as Binding, depth + 1);
    for (const spec of [...code.givesAll, ...code.stars]) { const found = this.bound(file, { spec, member: name }, depth + 1); if (found) return found; }
    return undefined;
  }
  private bound(from: string, binding: Binding, depth: number): Found | undefined {
    const files = this.resolve(from, binding), lang = this.code(from)?.lang;
    if (binding.member === '*') {
      const file = files[0];
      if (!file) return undefined;
      // module.exports = one thing: the file is that thing.
      const only = lang === 'js' && this.code(file)?.gives.get('default');
      return { file, ...(only ? { step: this.given(file, 'default', depth)?.step } : {}) };
    }
    if (binding.member === 'default') {
      if (lang === 'java') { const name = binding.spec.split('.').at(-1) as string; for (const file of files) { const found = this.given(file, name, depth); if (found) return found; } return undefined; }
      const file = files[0];
      return file ? (this.given(file, 'default', depth) ?? { file }) : undefined;
    }
    for (const file of files) {
      const found = this.given(file, binding.member, depth);
      if (found) return found;
    }
    // from pkg import price: price is a file of it.
    const as = files.find((file) => new RegExp(`(?:^|/)${binding.member.replace(/[^\w]/g, '')}(?:/__init__\\.py|/mod\\.rs|\\.\\w+)$`).test(file));
    return as ? { file: as } : undefined;
  }
  /** What a name means in a file; `at`: inside this step. */
  find(file: string, name: string, at?: Step, depth = 0): Found | undefined {
    const code = this.code(file);
    if (!code || depth > 5) return undefined;
    for (let step = at; step; step = step.within) {
      const inner = code.steps.find((one) => one.name === name && one.within && sameStep(one.within, step as Step));
      if (inner) return { step: inner };
    }
    const own = code.steps.find((one) => one.name === name && !one.owner && !one.within && one.kind !== 'test' && one.kind !== 'top');
    if (own) return { step: own };
    const binding = code.imports.get(name);
    if (binding) return this.bound(file, binding, depth + 1);
    for (const spec of code.stars) { const found = this.bound(file, { spec, member: name }, depth + 1); if (found) return found; }
    // Go and Java files of one folder see each other.
    if (code.lang === 'go' || code.lang === 'java')
      for (const other of this.context.dirs.get(posix.dirname(file)) ?? []) {
        if (other === file || !other.endsWith(posix.extname(file))) continue;
        const found = this.code(other)?.steps.find((one) => one.name === name && !one.owner);
        if (found) return { step: found };
      }
    return undefined;
  }
  /** A method or a field of a class, in it or in what it is built on. */
  member(holder: Step, name: string, depth = 0): Step | undefined {
    const own = this.code(holder.file)?.steps.find((one) => one.owner === holder.name && one.name === name);
    if (own || depth > 3) return own;
    for (const base of holder.bases ?? []) {
      const found = this.find(holder.file, base)?.step;
      const inner = found && !sameStep(found, holder) ? this.member(found, name, depth + 1) : undefined;
      if (inner) return inner;
    }
    return undefined;
  }
  holderOf(step: Step): Step | undefined {
    return step.owner ? this.code(step.file)?.steps.find((one) => one.name === step.owner && !one.owner) : undefined;
  }
  /** What makes one of a class: its constructor. */
  maker(holder: Step): Step | undefined {
    return this.member(holder, 'constructor') ?? this.member(holder, '__init__');
  }
}

// --- what a thing in the code is ---------------------------------------------------------------------
/** The class a thing in a step is one of, when the code says so. */
export function classOf(version: Version, step: Step, node: Code | undefined, depth = 0): Step | undefined {
  if (!node || depth > 3) return undefined;
  if (node.k === 'await') return classOf(version, step, node.c[0], depth + 1);
  if (node.k === 'id') {
    if (/^(?:this|self|cls|super)$/.test(node.v ?? '')) return version.holderOf(step);
    const param = step.params?.find((one) => one.name === node.v);
    if (param?.type) { const found = version.find(step.file, param.type, step)?.step; return found && /^(?:class|type)$/.test(found.kind) ? found : undefined; }
    if (localsOf(step).has(node.v ?? '')) return classOf(version, step, heldIn(step, node.v ?? '')?.c[1], depth + 1);
    const found = version.find(step.file, node.v ?? '', step)?.step;
    if (found?.kind === 'class') return found;
    return found?.kind === 'value' ? classOf(version, found, found.body, depth + 1) : undefined;
  }
  if (node.k === 'call') {
    const made = target(version, step, node.c[0]);
    return made?.kind === 'class' ? made : undefined;
  }
  return undefined;
}
const HELD = new WeakMap<Step, Map<string, Code | undefined>>();
/** Where a variable of the step gets its value, when that is one place. */
export function heldIn(step: Step, name: string): Code | undefined {
  let held = HELD.get(step);
  if (!held) {
    held = new Map();
    for (const node of walk(step.body)) if ((node.k === 'let' || (node.k === 'assign' && node.v === '=')) && node.c[0]?.k === 'id' && node.c[0].v && node.c[1]) held.set(node.c[0].v, held.has(node.c[0].v) ? undefined : node);
    HELD.set(step, held);
  }
  return held.get(name);
}
/** The step a called or read thing is, when that is certain. */
export function target(version: Version, step: Step, node: Code | undefined): Step | undefined {
  if (node?.k === 'id') return !node.v || localsOf(step).has(node.v) ? undefined : version.find(step.file, node.v, step)?.step;
  if (node?.k !== 'mem' || !node.v) return undefined;
  const on = node.c[0];
  if (on?.k === 'id' && on.v && !localsOf(step).has(on.v) && !/^(?:this|self|cls|super)$/.test(on.v)) {
    const found = version.find(step.file, on.v, step);
    if (found?.file) { const inner = version.given(found.file, node.v)?.step; if (inner) return inner; }
    if (found?.step && /^(?:class|value)$/.test(found.step.kind)) { const inner = version.member(found.step, node.v); if (inner) return inner; }
  } else if (on?.k === 'mem') {
    // pkg.price.total: a file inside a file.
    const path_ = calledName(on), code = version.code(step.file);
    const binding = path_ && code?.lang === 'py' ? [...code.imports.values()].find((one) => one.member === '*' && one.spec === path_) : undefined;
    const file = binding && version.resolve(step.file, binding)[0];
    if (file) return version.given(file, node.v)?.step;
  }
  const holder = classOf(version, step, on);
  return holder && version.member(holder, node.v);
}

export interface Ref {
  // The step as this version has it.
  to: Step;
  // The name where it is used, and the call when it is called. None: only its kind of thing is named.
  node?: Code;
  call?: Code;
}
const COMMON = new Set(
  'get set run main read write load save open close update append push items keys values format join split map filter call apply init start stop send emit log info warn error debug then catch next parse render build create add remove delete copy clear reset check test handle process execute invoke resolve request fetch post put patch json text toString strip lower upper replace encode decode exists sort sorted find match show hide draw toggle on off name id length size'.split(' '),
);
const plainName = (text: string) => text.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
/** Every use of these steps inside another one. `only`: whether a method's name is that one method's
 * in the whole project, for a thing whose class the code does not say. */
export function refsTo(version: Version, step: Step, wanted: Step[], only?: (name: string) => boolean): Ref[] {
  const names = new Map<string, Step[]>();
  const want = (name: string, one: Step) => names.set(name, [...(names.get(name) ?? []), one]);
  for (const one of wanted) {
    if (sameStep(one, step) || one.kind === 'top' || one.kind === 'test') continue;
    want(one.name, one);
    if (/^(?:constructor|__init__)$/.test(one.name) && one.owner) want(one.owner, one);
  }
  for (const spec of version.code(step.file)?.imports ?? []) if (names.has(spec[1].member)) for (const one of names.get(spec[1].member) as Step[]) want(spec[0], one);
  const out: Ref[] = [];
  if (![...step.names, ...step.types].some((name) => names.has(name)) && !names.has('default')) return out;
  const calls = (node: Code) => (node.up?.k === 'call' && node.up.c[0] === node ? node.up : undefined);
  const add = (to: Step | undefined, node: Code) => {
    if (!to) return false;
    const call = calls(node);
    const made = to.kind === 'class' && call ? version.maker(to) : undefined;
    const hit = wanted.some((one) => sameStep(one, to)) ? to : made && wanted.some((one) => sameStep(one, made)) ? made : undefined;
    if (hit) out.push({ to: hit, node, ...(call ? { call } : {}) });
    return true;
  };
  for (const root of [step.body, ...step.marks])
    for (const node of walk(root)) {
      if (node.k !== 'id' && node.k !== 'mem') continue;
      // The target of an assignment is a write, not a use.
      if (/^(?:let|assign)$/.test(node.up?.k ?? '') && node.up?.c[0] === node && node.k === 'id') continue;
      const known = target(version, step, node);
      if (add(known, node) || node.k !== 'mem' || !node.v) continue;
      // A method of something the code does not name the class of: by what the thing is called, or
      // when no other step has that name.
      for (const one of names.get(node.v) ?? []) {
        if (!one.owner && !one.within) continue;
        if (node.c[0]?.k === 'id' && !localsOf(step).has(node.c[0].v ?? '') && version.find(step.file, node.c[0].v ?? '', step)) continue;
        const on = plainName(calledName(node.c[0]).split('.').at(-1) ?? ''), holder = plainName(one.owner ?? '');
        const alike = holder.length > 2 && on.length > 2 && (on === holder || on.endsWith(holder) || holder.endsWith(on));
        const telling = !COMMON.has(node.v) && (node.v.length >= 7 || /[a-z][A-Z]|_/.test(node.v)) && only?.(node.v) === true;
        if (alike || (telling && !(classOf(version, step, node.c[0]) && one.owner))) { add(version.step(one), node); break; }
      }
    }
  for (const type of step.types) {
    if (!names.has(type) || out.some((ref) => ref.to.name === type)) continue;
    const found = version.find(step.file, type, step)?.step;
    if (found && wanted.some((one) => sameStep(one, found))) out.push({ to: found });
  }
  return out;
}

// --- a value one writes and another reads --------------------------------------------------------------
export interface Held {
  // What it is kept under, and in what: a thing both know by the same name, a class, a store.
  key: string;
  of: string;
  node: Code;
  value?: Code;
}
const WRITES = /^(?:set|setItem|put|save|store|write|writeFile|writeFileSync|writeText|write_text|dump|insert|publish|emit|dispatchEvent|hset|setex|add_job|enqueue)$/;
const READS = /^(?:get|getItem|read|readFile|readFileSync|readText|read_text|load|open|subscribe|on|once|addEventListener|consume|hget|getenv)$/;
// Names that say nothing of what the thing is.
const ANY = /^(?:data|result|results|res|ret|out|output|item|items|obj|object|options|opts|config|cfg|props|state|value|values|row|rows|entry|node|el|element|event|req|request|response|ctx|context|args|params|self|this|input|info|record|body|payload|message|msg|list|map|tmp|temp|one|other|target|source|module|exports|process|window|document|console|style|dataset|env|st|ui)$/i;
const noun = (text: string) => { const last = text.replace(/([a-z0-9])([A-Z])/g, '$1_$2').split(/[_.]+/).filter(Boolean).at(-1)?.toLowerCase() ?? ''; return last.length > 3 && last.endsWith('s') && !last.endsWith('ss') ? last.slice(0, -1) : last; };
// What a thing is, for two steps to mean the same one: the same class, the same shared value, or a
// thing handed from step to step under the same name.
function thing(version: Version, step: Step, node: Code | undefined): string | undefined {
  if (!node) return undefined;
  const holder = classOf(version, step, node);
  if (holder) return `class ${holder.name}@${holder.file}`;
  if (node.k === 'mem') { const name = noun(node.v ?? ''); return name.length > 2 && !ANY.test(name) ? `a ${name}` : undefined; }
  if (node.k === 'idx') return thing(version, step, node.c[0]);
  if (node.k !== 'id' || !node.v) return undefined;
  if (!localsOf(step).has(node.v)) { const found = version.find(step.file, node.v, step)?.step; return found ? `${found.file}#${found.key}` : undefined; }
  const name = noun(node.v);
  if (name.length < 3 || ANY.test(name)) return undefined;
  // One made and kept here is nobody else's.
  const from = heldIn(step, node.v);
  if (from?.c[1]?.k === 'obj' && ![...walk(step.body)].some((one) => one !== from.c[0] && one.k === 'id' && one.v === node.v && (/^(?:ret|call|pair|list|kw|spread)$/.test(one.up?.k ?? '')))) return undefined;
  return `a ${name}`;
}
const kept = (node: Code | undefined, version: Version, step: Step): string | undefined => {
  if (node?.k === 'str') return node.v && node.v.length > 2 ? node.v : undefined;
  if (node?.k !== 'id' || localsOf(step).has(node.v ?? '')) return undefined;
  const found = version.find(step.file, node.v ?? '', step)?.step;
  return found?.kind === 'value' ? (found.body.k === 'str' ? found.body.v : `${found.file}#${found.key}`) : undefined;
};
const TABLE = /\b(insert\s+into|update|delete\s+from|from|join)\s+["'`]?([A-Za-z_][\w.]*)/gi;
function tables(node: Code, write: boolean): string[] {
  const text = node.k === 'str' ? (node.v ?? '') : node.k === 'cat' ? node.c.map((one) => (one.k === 'str' ? one.v : '?')).join('') : '';
  if (!/\b(?:select|insert|update|delete)\b/i.test(text) || !/\b(?:from|into|set)\b/i.test(text)) return [];
  return [...text.matchAll(TABLE)].filter((match) => /^(?:insert|update|delete)/i.test(match[1] ?? '') === write).map((match) => (match[2] ?? '').toLowerCase());
}
const opens = (call: Code): boolean => [...call.c.slice(1)].some((one) => { const at = one.k === 'kw' ? one.c[0] : one; return at?.k === 'str' && /^[rbt+]*[wax][bt+]*$/.test(at.v ?? ''); });

export function writesOf(version: Version, step: Step): Held[] {
  const out: Held[] = [];
  const fields = (obj: Code, of: string | undefined) => { if (of) for (const pair of obj.c) if (pair.k === 'pair' && pair.v && pair.c[0]) out.push({ key: pair.v, of, node: pair, value: pair.c[0] }); };
  for (const node of walk(step.body)) {
    if (node.k === 'assign' || node.k === 'let') {
      const to = node.c[0];
      if (to?.k === 'mem' && to.v) { const of = thing(version, step, to.c[0]); if (of) out.push({ key: to.v, of, node, ...(node.c[1] ? { value: node.c[1] } : {}) }); }
      else if (to?.k === 'id' && to.v && !localsOf(step).has(to.v)) { const found = version.find(step.file, to.v, step)?.step; if (found) out.push({ key: '', of: `${found.file}#${found.key}`, node, ...(node.c[1] ? { value: node.c[1] } : {}) }); }
      if (node.c[1]?.k === 'obj' && to) fields(node.c[1], thing(version, step, to));
    } else if (node.k === 'ret' && node.c[0]?.k === 'obj') {
      const name = noun(step.name);
      if (name.length > 2 && !ANY.test(name)) fields(node.c[0], `a ${name}`);
    } else if (node.k === 'call') {
      const name = calledName(node.c[0]).split('.').at(-1) ?? '';
      if (WRITES.test(name) || (name === 'open' && opens(node))) { const key = kept(node.c[1]?.k === 'kw' ? node.c[1].c[0] : node.c[1], version, step); if (key) out.push({ key, of: 'kept', node, ...(node.c[2] ? { value: node.c[2] } : {}) }); }
    } else if (node.k === 'str' || node.k === 'cat') for (const table of tables(node, true)) out.push({ key: table, of: 'table', node });
  }
  return out;
}
export function readsOf(version: Version, step: Step): Held[] {
  const out: Held[] = [];
  for (const node of walk(step.body)) {
    if (node.k === 'mem' && node.v && node.v !== 'length') {
      if (/^(?:let|assign)$/.test(node.up?.k ?? '') && node.up?.c[0] === node && node.up.v !== '+=' && node.up.v !== '-=') continue;
      if (node.up?.k === 'call' && node.up.c[0] === node) continue;
      const of = thing(version, step, node.c[0]);
      if (of) out.push({ key: node.v, of, node });
    } else if (node.k === 'let' && node.c[0]?.k === 'pobj') {
      const of = thing(version, step, node.c[1]);
      if (of) for (const one of node.c[0].c) if (one.k === 'pkey' && one.v) out.push({ key: one.v, of, node: one });
    } else if (node.k === 'id' && node.v && !localsOf(step).has(node.v) && !(/^(?:let|assign)$/.test(node.up?.k ?? '') && node.up?.c[0] === node)) {
      const found = version.find(step.file, node.v, step)?.step;
      if (found?.kind === 'value') out.push({ key: '', of: `${found.file}#${found.key}`, node });
    } else if (node.k === 'call') {
      const name = calledName(node.c[0]).split('.').at(-1) ?? '';
      if (name === 'get' && node.c[1]?.k === 'str' && node.c[0]?.k === 'mem') { const of = thing(version, step, node.c[0].c[0]); if (of) out.push({ key: node.c[1].v ?? '', of, node }); }
      if (READS.test(name) && !(name === 'open' && opens(node))) { const key = kept(node.c[1], version, step); if (key) out.push({ key, of: 'kept', node }); }
    } else if (node.k === 'str' || node.k === 'cat') for (const table of tables(node, false)) out.push({ key: table, of: 'table', node });
  }
  return out;
}
