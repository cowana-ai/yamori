// Where each AI call's prompt comes from, traced back through the code with no AI (flows.ts facts).
// From the call's prompt arguments (messages, system, prompt, contents, input, …), each value is
// followed to its sources: text written in the code with what is filled into it, named parts
// (a dict of inputs, the messages by role), a file it reads, a prompt file it loads, the answer of
// another AI call, a value its caller hands in (followed into the callers), a setting, or code it
// computes. Bounded: a few calls deep, a few dozen sources per call; what it can't follow it says.
import path from 'node:path';
import type { Expr, FnFlow } from './flows.ts';
import type { FnCall, FnLogic } from './logic.ts';
import type { AiSite, PromptPiece, Wiring } from './wiring.ts';
import { AI_METHODS } from './wiring-rules.ts';

type By = { symbol: string; key: string };
type Where = { file: string; line: number };
export type Source =
  | ({ kind: 'text'; text: string; fill: Source[]; by?: By; end?: number } & Where)
  | ({ kind: 'parts'; entries: { name: string; from: Source }[]; by?: By } & Where)
  | ({ kind: 'messages'; items: { role: string; from: Source }[]; by?: By } & Where)
  | ({ kind: 'many'; of: Source; each?: Source; by?: By } & Where)
  // Pieces joined in this order: [a] + [b for …], a list built up.
  | { kind: 'seq'; items: Source[]; by?: By }
  | { kind: 'either'; options: Source[] }
  // found: the one project file it names, worked out after tracing (stages/folders.ts).
  | ({ kind: 'file'; pattern: string; via?: string; found?: string } & Where)
  | ({ kind: 'prompt'; files: string[]; field?: string; via?: string } & Where)
  | ({ kind: 'ai'; id: string; symbol: string; key: string } & Where)
  | { kind: 'caller'; param: string; symbol: string; callers: ({ symbol: string; key: string; from: Source } & Where)[] }
  | ({ kind: 'config'; key: string } & Where)
  | ({ kind: 'computed'; code: string; uses?: Source[] } & Where)
  // Made by a function of the program, not unrolled here: open it to see how.
  | ({ kind: 'built'; symbol: string; key: string } & Where)
  // A picture in the message (a content part of type image), made from what it names.
  | ({ kind: 'image'; from?: Source } & Where)
  // A fixed value written in the code: a number, a flag, a short word, by its name when it has one.
  | ({ kind: 'constant'; name?: string; value: string } & Where)
  // Not followed: no caller hands it in (its default is used), too many steps, or it comes back to itself.
  | { kind: 'cut'; why?: 'default' | 'budget' | 'loop' };
export type LineagePart = { name: string; from: Source };
export type Lineage = { id: string; file: string; line: number; callee: string; parts: LineagePart[]; nodes: number; computed: number };

export const LINEAGE_LIMITS = { nodes: 4000, perInput: 16, depth: 5, callers: 3, uses: 3 };

// Arguments that carry what a model is told, by their names in SDKs and helpers.
const PROMPT_KEY = /^(messages|system|system_?prompt|systemInstruction|system_instruction|instructions|prompt|prompts|contents|input|inputs|user|user_?prompt|query|question|text|content|history|convo|conversation|chat)$/i;
const PROMPT_WORD = /prompt|message|instruction|system|convo|conversation|content/i;
// Calls that hand their value through: str(x), json.dumps(x), x.strip(), x.items(), dedent(x).
const PASS = /^(str|String|repr|dumps|stringify|dedent|strip|lstrip|rstrip|trim|trimStart|trimEnd|lower|upper|toLowerCase|toUpperCase|items|keys|values|copy|deepcopy|list|tuple|dict|Object\.entries|entries|from|join|format|encode|decode|splitlines|cast|freeze|clone|structuredClone|slice|concat|filter|split|rsplit|partition|rpartition|replace|replaceAll|removeprefix|removesuffix|substring|substr)$/;
// A content part of a message: {"type": "text", "text": …}, {"type": "image_url", …}.
const PART_TYPE = /^(text|input_text|output_text|image|image_url|input_image|document|file)$/;
// Names whose attributes are settings: settings.model, config.agents.x, process.env.KEY, cfg.limit.
const SETTING = /(^|\.)(settings|config|cfg|conf|configuration|options|opts|env|environ|process\.env|os\.environ)(\.|$)/i;
const MESSAGE_CONTENT = ['content', 'parts', 'text'];

type Facts = NonNullable<Wiring['facts']>;
// shallow: inside a named input, how many functions may still be stepped into (undefined: no limit).
// left: what one named input may still spend, so one input can't use up the others' share.
// narrow: names that hold one word where this function is being followed (inside
// `elif kind == "review":`, kind is "review").
type Ctx = { fn: FnLogic; flow: FnFlow; line?: number; binds?: Map<string, { expr: Expr; ctx: Ctx }>; depth: number; shallow?: number; left?: { n: number }; narrow?: Map<string, string> };

// Inside a block run only when a name holds one word, that name is the word: where the function
// never sets it itself (a parameter tested to pick what to do).
function narrowAt(flow: FnFlow, line: number): Map<string, string> | undefined {
  const found = (flow.guards || []).filter(guard => guard.line <= line && line <= guard.end && !flow.assigns.some(one => one.name === guard.name));
  return found.length ? new Map(found.map(guard => [guard.name, guard.value])) : undefined;
}

const last = (callee: string) => callee.split('.').pop() || callee;
// A value written as it is (3, True, "<none>", "gpt-5"): not text a model is told in words.
const literalOf = (expr: Expr): string | undefined => {
  if (expr.k === 'other' && /^(-?\d[\d_.]*|True|False|None|true|false|null|undefined)$/.test(expr.code.trim())) return expr.code.trim();
  if (expr.k === 'text' && !expr.parts.length && expr.text.length <= 40 && !/\n/.test(expr.text) && !/[A-Za-z]+[ \t]+[A-Za-z]+/.test(expr.text)) return JSON.stringify(expr.text);
  return undefined;
};
const chainOf = (expr: Expr): string => (expr.k === 'ref' ? expr.name : expr.k === 'attr' ? `${chainOf(expr.object)}.${expr.field}` : expr.k === 'call' ? `${expr.callee}()` : '…');
const codeOf = (expr: Expr): string => {
  switch (expr.k) {
    case 'text': return JSON.stringify(expr.text.slice(0, 60));
    case 'call': return `${expr.callee}(…)`;
    case 'ref': return expr.name;
    case 'attr': return chainOf(expr);
    case 'other': return expr.code;
    case 'dict': return '{…}';
    case 'list': return '[…]';
    case 'each': return `each of ${codeOf(expr.of)}`;
    default: return '…';
  }
};

// A path as written, as a pattern: dir / "a.md", f"{dir}/a.md", path.join(dir, "a.md") → {dir}/a.md.
// Only a path that names a file of its own (a part with an extension) says anything.
// follow: what a name was set to (file = path.join(dir, "a.md") a line before), a few steps.
function pathOf(expr: Expr, follow?: (name: string, line: number) => Expr | undefined): string | undefined {
  let hops = 0;
  const piece = (one: Expr): string | undefined => {
    if (one.k === 'text') return one.text.replace(/⟨([^⟩]*)⟩/g, '{$1}');
    if (one.k === 'ref') {
      const set = follow && hops < 4 ? (hops++, follow(one.name, one.line)) : undefined;
      return (set && piece(set)) || `{${one.name}}`;
    }
    if (one.k === 'pick') return one.parts.map(piece).find(found => found && /\.[A-Za-z0-9]{1,6}$/.test(found));
    if (one.k === 'attr') return `{${one.field}}`;
    if (one.k === 'call' && /^(join|joinpath|resolve|Path|PurePath|URL)$/.test(last(one.callee))) {
      const items = [...(one.object && last(one.callee) === 'joinpath' ? [one.object] : []), ...one.args].map(piece);
      return items.every(Boolean) ? items.join('/') : undefined;
    }
    if (one.k === 'other' && /\s\/\s/.test(one.code)) {
      const items = one.code.split(/\s+\/\s+/).map(bit => (/^(['"])(.*)\1$/.exec(bit.trim())?.[2] ?? (/^[\w.]+$/.test(bit.trim()) ? `{${bit.trim().split('.').pop()}}` : undefined)));
      return items.every(item => item !== undefined) ? items.join('/') : undefined;
    }
    return undefined;
  };
  const found = piece(expr);
  return found && /\.[A-Za-z0-9]{1,6}$/.test(found.replace(/\{[^}]*\}/g, 'x')) && /[^{}/]\.[A-Za-z0-9]{1,6}$/.test(found) ? found.replace(/\/{2,}/g, '/') : undefined;
}

/** Each file a lineage's trace names, where it is read and through which function: a read in a
 * shared helper (judges_dir / kind / "judge.md") is the file it names for this call. */
export function tracedReads(lineage: Lineage): { file: string; line: number; via?: string; pattern: string; found: string }[] {
  const out: { file: string; line: number; via?: string; pattern: string; found: string }[] = [];
  const visit = (one: Source, depth = 0) => {
    if (depth > 10 || out.length >= 40) return;
    if (one.kind === 'file') { if (one.found) out.push({ file: one.file, line: one.line, ...(one.via ? { via: one.via } : {}), pattern: one.pattern, found: one.found }); }
    else if (one.kind === 'parts') for (const entry of one.entries) visit(entry.from, depth + 1);
    else if (one.kind === 'messages') for (const item of one.items) visit(item.from, depth + 1);
    else if (one.kind === 'seq') for (const item of one.items) visit(item, depth + 1);
    else if (one.kind === 'either') for (const option of one.options) visit(option, depth + 1);
    else if (one.kind === 'text') for (const fill of one.fill) visit(fill, depth + 1);
    else if (one.kind === 'many') { visit(one.of, depth + 1); if (one.each) visit(one.each, depth + 1); }
    else if (one.kind === 'caller') for (const caller of one.callers) visit(caller.from, depth + 1);
    else if (one.kind === 'computed') for (const use of one.uses || []) visit(use, depth + 1);
    else if (one.kind === 'image' && one.from) visit(one.from, depth + 1);
  };
  for (const part of lineage.parts) visit(part.from);
  return out;
}

const SYSTEM_PART = /^(system|system_?prompt|systemInstruction|system_instruction|instructions?)$/i;
/** Every file an AI call is told, as patterns: from its instructions (system) or its message, with
 * where each is read (the folders in its path are worked out from there). */
export function toldFiles(lineage: Lineage): { pattern: string; near: string; system: boolean; source?: Extract<Source, { kind: 'file' }> }[] {
  const out: { pattern: string; near: string; system: boolean; source?: Extract<Source, { kind: 'file' }> }[] = [];
  const visit = (one: Source, system: boolean, depth = 0) => {
    if (depth > 8 || out.length >= 24) return;
    if (one.kind === 'file') out.push({ pattern: one.pattern, near: one.file, system, source: one });
    else if (one.kind === 'prompt') for (const file of one.files) out.push({ pattern: file, near: one.file, system });
    else if (one.kind === 'parts') for (const entry of one.entries) visit(entry.from, system || SYSTEM_PART.test(entry.name), depth + 1);
    else if (one.kind === 'messages') for (const item of one.items) visit(item.from, system || /^(system|developer)$/i.test(item.role), depth + 1);
    else if (one.kind === 'seq') for (const item of one.items) visit(item, system, depth + 1);
    else if (one.kind === 'either') for (const option of one.options) visit(option, system, depth + 1);
    else if (one.kind === 'text') for (const fill of one.fill) visit(fill, system, depth + 1);
    else if (one.kind === 'many') visit(one.of, system, depth + 1);
    else if (one.kind === 'caller') for (const caller of one.callers) visit(caller.from, system, depth + 1);
  };
  for (const part of lineage.parts) visit(part.from, SYSTEM_PART.test(part.name));
  return out.filter((one, at) => out.findIndex(other => other.pattern === one.pattern && other.near === one.near) === at);
}

// Traces kept between reads, by AI id: the call they were made for, every lookup they made into
// what is shared with what it gave then, and the trace. One is used again only when the call is the
// same and every lookup gives the same now, so an edit retraces only the calls it reaches.
export type LineageMemo = Map<string, { input: string; asked: string[]; gave: string[]; out?: Lineage }>;

/** The lineage of every AI call the wiring knows, by AI id. memo: traces kept from the read
 * before, with fileSig, what a file's text and parse are now (its flows and module values follow). */
export function lineages(wiring: Wiring, aiIdOf: (site: AiSite['site']) => string, memo?: { kept: LineageMemo; fileSig: (file: string) => string }): Record<string, Lineage> {
  const out: Record<string, Lineage> = {};
  if (!wiring.facts) return out;
  const facts = wiring.facts;
  const shared = piecesOf(wiring);
  const gives = memo ? lookupGives(facts, shared, memo.fileSig) : undefined;
  const seen = new Set<string>();
  for (const site of wiring.ai) {
    const id = aiIdOf(site.site);
    seen.add(id);
    if (!memo || !gives) {
      const found = lineageOf(facts, wiring, site, id, shared);
      if (found) out[id] = found;
      continue;
    }
    const input = JSON.stringify(site);
    const kept = memo.kept.get(id);
    if (kept && kept.input === input && kept.asked.every((query, at) => gives(query) === kept.gave[at])) {
      if (kept.out) out[id] = structuredClone(kept.out);
      continue;
    }
    const asked = new Set<string>();
    const found = lineageOf(facts, wiring, site, id, shared, asked);
    const list = [...asked];
    memo.kept.set(id, { input, asked: list, gave: list.map(gives), ...(found ? { out: structuredClone(found) } : {}) });
    if (found) out[id] = found;
  }
  if (memo) for (const id of memo.kept.keys()) if (!seen.has(id)) memo.kept.delete(id);
  return out;
}

// What one lookup a trace made gives now, as text to compare: the functions, calls and pieces it
// returns written out, and for what comes from a file's text (flows, module values), the file's
// text and parse.
function lookupGives(facts: Facts, shared: ReturnType<typeof piecesOf>, fileSig: (file: string) => string): (query: string) => string {
  const { callersOf, byName, homeOf, fields } = lookups(facts);
  // Many traces make the same lookups and meet the same functions: each written out once.
  const written = new Map<FnLogic, string>();
  const fnText = (fn: FnLogic | undefined) => {
    if (!fn) return 'null';
    let text = written.get(fn);
    if (text === undefined) written.set(fn, (text = JSON.stringify(fn)));
    return text;
  };
  const fnsText = (list: FnLogic[] | undefined) => (list ? `[${list.map(fnText).join(',')}]` : 'null');
  const given = new Map<string, string>();
  return (query: string) => {
    const known = given.get(query);
    if (known !== undefined) return known;
    const text = give(query);
    given.set(query, text);
    return text;
  };
  function give(query: string): string {
    const at = query.indexOf('\u0000');
    const kind = query.slice(0, at), key = query.slice(at + 1);
    switch (kind) {
      case 'fn':
        return fnText(facts.fns.get(key));
      case 'home':
        return fnText(homeOf.get(key));
      case 'flow': {
        const fn = facts.fns.get(key);
        return facts.flows.has(key) && fn ? fileSig(fn.file) : 'none';
      }
      case 'calls':
        return JSON.stringify(facts.calls.get(key) ?? null);
      case 'callers':
        return (callersOf.get(key) || []).map(({ fn, call }) => `${fnText(fn)}${JSON.stringify(call)}`).join('\n');
      case 'byName':
        return fnsText(byName.get(key));
      case 'fields':
        return (fields.get(key) || []).map(set => `${fnText(set.fn)}${fileSig(set.fn.file)}`).join('\n');
      case 'piece':
        return JSON.stringify(shared.pieces.get(key) ?? null);
      case 'promptFile':
        return shared.promptFiles.get(key) ?? '';
      case 'imports':
        return JSON.stringify(facts.imports?.get(key) ?? null);
      case 'consts':
        return facts.consts?.has(key) ? fileSig(key) : 'none';
      default:
        return `?${query}`;
    }
  }
}

// Lookups over every function, made once per set of facts and shared by every AI call traced
// from it: callers of each function, functions by name, the home of each AI call, and where
// each object field gets its value (self.field = …, obj.field = {…}, Name(field=…)), by part.
type FieldSet = { fn: FnLogic; flow: FnFlow; own?: FnFlow['assigns'][number]; added?: FnFlow['assigns'][number]; built?: Extract<Expr, { k: 'call' }> };
type Lookups = { callersOf: Map<string, { fn: FnLogic; call: FnCall }[]>; byName: Map<string, FnLogic[]>; homeOf: Map<string, FnLogic>; fields: Map<string, FieldSet[]> };
const lookupsOf = new WeakMap<Facts, Lookups>();
function lookups(facts: Facts): Lookups {
  const known = lookupsOf.get(facts);
  if (known) return known;
  const callersOf = new Map<string, { fn: FnLogic; call: FnCall }[]>();
  for (const [key, list] of facts.calls) for (const one of list) (callersOf.get(one.key) ?? callersOf.set(one.key, []).get(one.key))?.push({ fn: facts.fns.get(key) as FnLogic, call: one });
  const byName = new Map<string, FnLogic[]>();
  const homeOf = new Map<string, FnLogic>();
  for (const fn of facts.fns.values()) {
    (byName.get(fn.symbol) ?? byName.set(fn.symbol, []).get(fn.symbol))?.push(fn);
    for (const item of fn.ai || []) if (!homeOf.has(item.id)) homeOf.set(item.id, fn);
  }
  // In the order of the flows, each function once per field, with the first of each kind of set.
  const fields = new Map<string, FieldSet[]>();
  for (const [key, flow] of facts.flows) {
    const fn = facts.fns.get(key);
    if (!fn) continue;
    const mine = new Map<string, FieldSet>();
    const entry = (field: string) => mine.get(field) ?? mine.set(field, { fn, flow }).get(field) as FieldSet;
    for (const one of flow.assigns) {
      const self = /^(self|this)\.(.+)$/.exec(one.name);
      if (self) { const set = entry(self[2] as string); set.own ??= one; }
      if (one.add && one.expr.k === 'dict' && one.expr.entries.length === 1) { const field = one.expr.entries[0]?.key; if (typeof field === 'string') { const set = entry(field); set.added ??= one; } }
    }
    for (const one of flow.calls) {
      if (one.k !== 'call' || !/^[A-Z]/.test(last(one.callee))) continue;
      for (const [field, value] of Object.entries(one.kw)) if (value) { const set = entry(field); set.built ??= one; }
    }
    for (const [field, set] of mine) {
      const at = `${fn.part || ''}\u0000${field}`;
      (fields.get(at) ?? fields.set(at, []).get(at))?.push(set);
    }
  }
  const made = { callersOf, byName, homeOf, fields };
  lookupsOf.set(facts, made);
  return made;
}

// Every prompt piece of the wiring by its name, and prompt files by their names.
function piecesOf(wiring: Pick<Wiring, 'ai'>): { pieces: Map<string, PromptPiece>; promptFiles: Map<string, string> } {
  const pieces = new Map<string, PromptPiece>();
  const promptFiles = new Map<string, string>();
  for (const one of wiring.ai) for (const piece of one.pieces || []) {
    if (piece.symbol && !pieces.has(piece.symbol)) pieces.set(piece.symbol, piece);
    if (piece.role === 'file') promptFiles.set(path.posix.basename(piece.file).replace(/\.[^.]+$/, '').toLowerCase(), piece.file);
  }
  return { pieces, promptFiles };
}

// shared: the wiring's pieces, when tracing many calls of one wiring (lineages).
// asked: filled with every lookup the trace makes into what is shared (kind and key), so a trace
// kept from an earlier read can be checked against the facts now (lineageQueries).
export function lineageOf(facts: Facts, wiring: Pick<Wiring, 'ai'>, site: AiSite, id: string, shared?: ReturnType<typeof piecesOf>, asked?: Set<string>): Lineage | undefined {
  const { callersOf, byName, homeOf, fields } = lookups(facts);
  const ask = (kind: string, key: string) => asked?.add(`${kind}\u0000${key}`);
  const fnOf = (key: string) => (ask('fn', key), facts.fns.get(key));
  const flowOf = (key: string) => (ask('flow', key), facts.flows.get(key));
  const callsOf = (key: string) => (ask('calls', key), facts.calls.get(key));
  const callersTo = (key: string) => (ask('callers', key), callersOf.get(key));
  const byNameOf = (name: string) => (ask('byName', name), byName.get(name));
  const fieldSets = (key: string) => (ask('fields', key), fields.get(key));
  const pieceOf = (name: string) => (ask('piece', name), pieces.get(name));
  const promptFileOf = (word: string) => (ask('promptFile', word), promptFiles.get(word));
  const importsOf = (file: string) => (ask('imports', file), facts.imports?.get(file));
  const constsOf = (file: string) => (ask('consts', file), facts.consts?.get(file));
  ask('home', id);
  const home = homeOf.get(id);
  const flow = home && flowOf(home.key);
  if (!home || !flow) return undefined;
  const line = (home.ai || []).find(item => item.id === id)?.line ?? site.site.line;
  const names = new Set(site.calls);
  const all = flow.calls.filter(call => call.k === 'call') as Extract<Expr, { k: 'call' }>[];
  // A call through a model SDK is placed at its function: the SDK call in it (…chat.completions.create),
  // else the call there that is handed what a model is told (messages=…, prompt=…).
  let calls = all.filter(call => call.line === line);
  // The call as written, enough for the SDK rules: llm.ainvoke(prompt), client.messages.create(…).
  const written = (call: Extract<Expr, { k: 'call' }>) => { const first = call.args[0]; return `${call.callee}(${first?.k === 'ref' ? first.name : first?.k === 'list' ? '[' : Object.keys(call.kw)[0] || ''})`; };
  if (!calls.length) calls = all.filter(call => AI_METHODS.test(written(call)));
  if (!calls.length) calls = all.filter(call => Object.keys(call.kw).some(key => PROMPT_KEY.test(key)));
  const call = calls.find(one => names.has(last(one.callee))) || calls.sort((a, b) => b.args.length + Object.keys(b.kw).length - (a.args.length + Object.keys(a.kw).length))[0];
  if (!call) return undefined;

  // Every prompt piece by its name.
  const { pieces, promptFiles } = shared ?? piecesOf(wiring);

  let nodes = 0, computed = 0;
  const seen = new Set<string>();
  const where = (ctx: Ctx, line: number): Where => ({ file: ctx.fn.file, line });
  const tag = <T extends Source>(source: T, by?: By): T => (by && !('by' in source && source.by) && ['text', 'parts', 'messages', 'many', 'seq'].includes(source.kind) ? { ...source, by } : source);
  const comp = (ctx: Ctx, expr: Expr, uses?: Source[]): Source => { computed++; return { kind: 'computed', code: codeOf(expr), ...where(ctx, expr.line), ...(uses?.length ? { uses } : {}) }; };

  // The function a call at this line goes to: the call graph's edge, else the only one of that name in its part.
  const targetOf = (ctx: Ctx, expr: Extract<Expr, { k: 'call' }>): FnLogic | undefined => {
    const name = last(expr.callee);
    const edge = (callsOf(ctx.fn.key) || []).find(one => one.line === expr.line && fnOf(one.key)?.symbol === name);
    if (edge) return fnOf(edge.key);
    // x.get(k), items.append(v): a method of some object, not a function of the program found by its name.
    const head = expr.callee.includes('.') ? expr.callee.split('.')[0] : undefined;
    if (head !== undefined && !/^(self|this|cls)$/.test(head)) return undefined;
    const same = (byNameOf(name) || []).filter(fn => fn.file === ctx.fn.file);
    if (same.length === 1) return same[0];
    const imported = importsOf(ctx.fn.file) || [];
    const fromImport = (byNameOf(name) || []).filter(fn => imported.includes(fn.file));
    if (fromImport.length === 1) return fromImport[0];
    const part = (byNameOf(name) || []).filter(fn => fn.part && fn.part === ctx.fn.part);
    return part.length === 1 && name.length >= 5 ? part[0] : undefined;
  };
  // Plain words a call's arguments name: the literal names a prompt loader is given ("body-writer").
  const literals = (source: Source, out: string[] = []): string[] => {
    if (source.kind === 'text' && !source.fill.length && source.text.length <= 80) out.push(source.text);
    if (source.kind === 'either') for (const one of source.options) literals(one, out);
    return out;
  };
  // Two values joined: dicts merge (later keys win), messages and lists add up in order.
  const asParts = (one: Source): Extract<Source, { kind: 'parts' }> | undefined => {
    if (one.kind === 'parts') return one;
    // if c: x["a"] = …, else nothing: each named part it may hold.
    const options = one.kind === 'either' ? one.options : one.kind === 'seq' ? one.items : undefined;
    if (!options?.length || !options.every(option => option.kind === 'parts')) return undefined;
    const entries = (options as Extract<Source, { kind: 'parts' }>[]).flatMap(option => option.entries);
    return { kind: 'parts', entries: entries.filter((entry, at) => entries.findIndex(other => other.name === entry.name) === at), file: (options[0] as Extract<Source, { kind: 'parts' }>).file, line: (options[0] as Extract<Source, { kind: 'parts' }>).line };
  };
  const combine = (a: Source, b: Source): Source => {
    if (a.kind === 'cut') return b;
    if (b.kind === 'cut') return a;
    const left = asParts(a), right = asParts(b);
    if (left && right) {
      const entries = [...left.entries.filter(entry => !right.entries.some(other => other.name === entry.name)), ...right.entries];
      return { ...left, entries, ...(a.kind === 'parts' && a.by ? { by: a.by } : {}) };
    }
    // A dict joined with something it can't open (a caller's extra inputs): its parts, and more.
    if (left && !right) return { ...left, entries: [...left.entries, { name: '…', from: b }] };
    if (right && !left) return { ...right, entries: [{ name: '…', from: a }, ...right.entries] };
    if (a.kind === 'messages' && b.kind === 'messages') return { ...a, items: [...a.items, ...b.items] };
    const items = (one: Source) => (one.kind === 'seq' && !one.by ? one.items : [one]);
    return { kind: 'seq', items: [...items(a), ...items(b)] };
  };
  // One value or another: nested choices flattened, the same one once, messages by role.
  const either = (options: Source[]): Source => {
    const same = (a: Source, b: Source) => JSON.stringify(a) === JSON.stringify(b);
    // [x[:n], x[n:]] joined back is x.
    const squeeze = (one: Source): Source => (one.kind === 'seq' && one.items.length > 1 && one.items.every(item => same(item, one.items[0] as Source)) ? (one.items[0] as Source) : one);
    const flat = options.flatMap(one => (one.kind === 'either' ? one.options : [one])).filter(one => one.kind !== 'cut').map(squeeze);
    const unique = flat.filter((one, at) => flat.findIndex(other => same(other, one)) === at);
    if (unique.length > 1 && unique.every(one => one.kind === 'messages')) {
      const roles = new Map<string, Source[]>();
      for (const one of unique as Extract<Source, { kind: 'messages' }>[]) for (const item of one.items) (roles.get(item.role) ?? roles.set(item.role, []).get(item.role))?.push(item.from);
      const first = unique[0] as Extract<Source, { kind: 'messages' }>;
      return { ...first, items: [...roles].map(([role, from]) => ({ role, from: from.length === 1 ? (from[0] as Source) : either(from) })) };
    }
    return unique.length === 1 ? (unique[0] as Source) : unique.length ? { kind: 'either', options: unique } : { kind: 'cut' };
  };

  // A name's value is worked out once per place it is read from (a value used twice is one source).
  const known = new Map<string, Source>();
  // Each set of values a call hands in is its own: the same name means another value for another call.
  const bindIds = new WeakMap<object, number>();
  const bindId = (binds?: Ctx['binds']) => (binds ? (bindIds.get(binds) ?? (bindIds.set(binds, bindIds.has(binds) ? 0 : nodes + 1), bindIds.get(binds) as number)) : 0);
  function resolveRef(name: string, ctx: Ctx, line: number): Source {
    const bound = ctx.binds?.get(name);
    if (bound) return resolve(bound.expr, bound.ctx);
    const key = `${ctx.fn.key}|${name}|${ctx.line ?? ''}|${bindId(ctx.binds)}|${ctx.depth}|${ctx.shallow ?? ''}|${ctx.narrow ? [...ctx.narrow].join(',') : ''}`;
    const done = known.get(key);
    if (done) return done;
    if (seen.has(key)) return { kind: 'cut', why: 'loop' };
    seen.add(key);
    try {
      const value = refValue(name, ctx, line);
      known.set(key, value);
      return value;
    } finally {
      seen.delete(key);
    }
  }
  function refValue(name: string, ctx: Ctx, line: number): Source {
    {
      // Tested for one word around where it is followed (elif kind == "review": …): that word.
      const fixed = ctx.narrow?.get(name);
      if (fixed !== undefined) return { kind: 'constant', name, value: JSON.stringify(fixed), ...where(ctx, line) };
      const before = ctx.flow.assigns.filter(one => one.name === name && (ctx.line === undefined || one.line < ctx.line));
      const base = [...before].reverse().find(one => !one.add);
      if (base) {
        // k = 3: the value, by the name it is given (unless it is added to later).
        const literal = literalOf(base.expr);
        if (literal !== undefined && !before.some(one => one.add && one.line > base.line)) return { kind: 'constant', name, value: literal, ...where(ctx, base.line) };
        let value = resolve(base.expr, { ...ctx, line: base.line });
        for (const add of before.filter(one => one.add && one.line > base.line)) value = combine(value, resolve(add.expr, { ...ctx, line: add.line }));
        return value;
      }
      // A parameter: what each caller hands in. A name an unnamed callback is given: its caller's.
      const index = ctx.flow.params.indexOf(name);
      if (index >= 0) return fromCallers(name, index, ctx);
      // A constant of its file, or of a file it imports (SYSTEM = "…", RULES = load(…)).
      for (const file of [ctx.fn.file, ...(importsOf(ctx.fn.file) || [])]) {
        const set = constsOf(file)?.find(one => one.name === name);
        const literal = set && literalOf(set.expr);
        if (set && literal !== undefined) return { kind: 'constant', name, value: literal, file, line: set.line };
        if (set) return resolve(set.expr, { fn: { key: `${file}#(module)`, file, symbol: '(module)', line: set.line, end: set.line, ...(ctx.fn.part ? { part: ctx.fn.part } : {}) }, flow: { line: 1, end: 1, params: [], assigns: constsOf(file) || [], returns: [], calls: [] }, line: set.line + 1, depth: ctx.depth + 1, ...(ctx.shallow !== undefined ? { shallow: ctx.shallow } : {}), ...(ctx.left ? { left: ctx.left } : {}) });
      }
      // A prompt kept in a constant or a template function (SYSTEM = "…").
      const piece = pieceOf(name);
      if (piece) return { kind: 'text', text: name, fill: [], file: piece.file, line: piece.line };
      return comp(ctx, { k: 'ref', name, line });
    }
  }

  function fromCallers(param: string, index: number, ctx: Ctx): Source {
    if (ctx.depth >= LINEAGE_LIMITS.depth) return comp(ctx, { k: 'ref', name: param, line: ctx.fn.line });
    const offset = /^(self|cls|this)$/.test(ctx.flow.params[0] || '') ? 1 : 0;
    const callers = (callersTo(ctx.fn.key) || []).slice(0, LINEAGE_LIMITS.callers).flatMap(({ fn, call }) => {
      const flow = fn && flowOf(fn.key);
      let at = flow?.calls.find(one => one.k === 'call' && one.line === call.line && last(one.callee) === ctx.fn.symbol) as Extract<Expr, { k: 'call' }> | undefined;
      // Handed along to be run (pool.submit(fn, a, b), partial(fn, a), Thread(target=fn, args=(a, b)),
      // pool.map(fn, items)): the values handed with it are its arguments.
      if (!at && flow) {
        const handing = flow.calls.find(one => one.k === 'call' && one.line === call.line && (one.args.some(arg => arg.k === 'ref' && arg.name === ctx.fn.symbol) || (one.kw.target?.k === 'ref' && one.kw.target.name === ctx.fn.symbol))) as Extract<Expr, { k: 'call' }> | undefined;
        if (handing) {
          const k = handing.args.findIndex(arg => arg.k === 'ref' && arg.name === ctx.fn.symbol);
          const listed = handing.kw.args?.k === 'list' ? handing.kw.args.items : undefined;
          const rest = k >= 0 ? handing.args.slice(k + 1) : listed || [];
          const each = /^(map|imap|imap_unordered|starmap)$/.test(last(handing.callee)) && rest[0] ? [{ k: 'each', of: rest[0], line: handing.line } as Expr] : rest;
          const kw = Object.fromEntries(Object.entries(handing.kw).filter(([key]) => key !== 'target' && key !== 'args'));
          at = { ...handing, callee: ctx.fn.symbol, args: offset ? [handing.args[0] as Expr, ...each] : each, kw };
        }
      }
      if (!fn || !flow || !at) return [];
      // f({ prompt, aspect }) into function f({ prompt, aspect }): the key of that name in the object handed in.
      const unpacked = at.args.flatMap(arg => (arg.k === 'dict' ? arg.entries : [])).find(entry => entry.key === param)?.value;
      const expr = at.kw[param] || (at.args.length === 1 && at.args[0]?.k === 'dict' ? unpacked : at.args[index - offset]) || unpacked;
      if (!expr) return [];
      const narrow = narrowAt(flow, call.line);
      return [{ symbol: fn.symbol, key: fn.key, file: fn.file, line: call.line, from: resolve(expr, { fn, flow, line: call.line, depth: ctx.depth + 1, ...(narrow ? { narrow } : {}) }) }];
    });
    // Callers that leave it out use its default: nothing to follow.
    if (!callers.length && (callersTo(ctx.fn.key) || []).length) return { kind: 'cut', why: 'default' };
    return { kind: 'caller', param, symbol: ctx.fn.symbol, callers };
  }

  // The file a value holds, or is made from (an object loaded from rules.yaml): only one it
  // names ({dir}/tone/rules.yaml), not "some file" ({path}).
  const fileIn = (one: Source, depth = 0): Source | undefined => {
    if (one.kind === 'file') return (one.pattern.split('/').at(-1) || '').includes('{') ? undefined : one;
    if (depth > 3) return undefined;
    // A value a caller hands in (checklist, loaded from checklists/review.yaml by the caller): what it was loaded from.
    const inner = one.kind === 'parts' ? one.entries.map(entry => entry.from) : one.kind === 'seq' ? one.items : one.kind === 'either' ? one.options : one.kind === 'messages' ? one.items.map(item => item.from) : one.kind === 'many' ? [one.of] : one.kind === 'caller' ? one.callers.map(caller => caller.from) : [];
    for (const item of inner) { const found = fileIn(item, depth + 1); if (found) return found; }
    return undefined;
  };
  // Another call's answer, or a file, that a value is (or is one of the ways it is).
  const answerIn = (one: Source): Source | undefined => (one.kind === 'ai' || one.kind === 'file' ? one : one.kind === 'either' ? one.options.find(option => option.kind === 'ai' || option.kind === 'file') : undefined);
  // rows, names = await ask(…): the answer of the AI call that function makes, for the one of the
  // values it returns that is made from it (rows, not names it made itself).
  function answerAt(expr: Extract<Expr, { k: 'other' }>, ctx: Ctx): Source | undefined {
    const [call] = expr.parts;
    if (expr.nth === undefined || call?.k !== 'call') return undefined;
    const target = targetOf(ctx, call), flow = target && flowOf(target.key);
    if (!target || !flow || target.key === ctx.fn.key || !(target.ai?.length || target.reach?.ai.length)) return undefined;
    const from = resolve(call, ctx);
    if (from.kind !== 'ai') return undefined;
    const asked = new Set((target.ai || []).map(one => one.line)), read = new Set<string>();
    const made = (one: unknown): boolean => {
      if (!one || typeof one !== 'object') return false;
      if (Array.isArray(one)) return one.some(made);
      const part = one as Expr;
      if (part.k === 'call' && (asked.has(part.line) || (!asked.size && targetOf({ fn: target, flow, depth: 0 }, part)?.reach?.ai.length))) return true;
      if (part.k === 'ref' && !read.has(part.name)) {
        read.add(part.name);
        if ([...flow.assigns, ...(flow.loops || [])].some(set => set.name === part.name && made(set.expr))) return true;
      }
      return Object.values(one).some(value => typeof value === 'object' && made(value));
    };
    const at = expr.nth;
    return flow.returns.some(one => made(one.k === 'other' && one.items ? one.items[at] : one.k === 'list' ? one.items[at] : undefined)) ? from : undefined;
  }
  function resolveCall(expr: Extract<Expr, { k: 'call' }>, ctx: Ctx): Source {
    const name = last(expr.callee);
    // A model asked right here (reply = await complete(…) where this function asks AI): that call's answer.
    const here = (ctx.fn.ai || []).find(one => one.line === expr.line) || (AI_METHODS.test(written(expr)) ? ctx.fn.ai?.[0] : undefined);
    if (here) return { kind: 'ai', id: here.id, symbol: ctx.fn.symbol, key: ctx.fn.key, file: ctx.fn.file, line: expr.line };
    const target = targetOf(ctx, expr);
    // TEMPLATE.format(brief=…, research=…): the template, each gap filled by what is handed in.
    if (!target && /^(format|format_map)$/.test(name) && expr.object && expr.object.k !== 'text') {
      const base = resolve(expr.object, ctx);
      if (base.kind === 'text') {
        const text = base.text.replace(/\{([A-Za-z_]\w*|\d*)\}/g, '⟨$1⟩');
        let at = 0;
        const named = name === 'format_map' && expr.args[0] ? asParts(resolve(expr.args[0], ctx)) : undefined;
        // Named values are named inputs (brief, research), whether or not their gaps are in the text kept.
        const names = Object.keys(expr.kw);
        if (names.length) {
          const entries = names.slice(0, 16).map(key => ({ name: key, from: resolve(expr.kw[key] as Expr, { ...ctx, shallow: Math.min(ctx.shallow ?? 1, 1), left: { n: LINEAGE_LIMITS.perInput } }) }));
          return { kind: 'seq', items: [{ ...base, text, fill: [] }, { kind: 'parts', entries, ...where(ctx, expr.line) }] };
        }
        const fill = [...text.matchAll(/⟨([^⟩]*)⟩/g)].slice(0, 12).map(([, slot = '']): Source => {
          const given = /^\d*$/.test(slot) ? expr.args[slot ? Number(slot) : at++] : undefined;
          return given ? resolve(given, ctx) : named?.entries.find(entry => entry.name === slot)?.from || { kind: 'cut' };
        });
        return { ...base, text, fill };
      }
    }
    // A value handed through: str(x), x.strip(), inputs.items(), json.dumps(x).
    if (!target && PASS.test(name)) {
      const method = expr.callee.includes('.') ? expr.callee.slice(0, expr.callee.lastIndexOf('.')) : '';
      if (expr.object && !/^(json|JSON|textwrap|copy|Object|str|String)$/.test(method)) return resolve(expr.object, ctx);
      if (expr.args[0]) return resolve(expr.args[0], ctx);
    }
    // x.get(key, default) / x.pop(key, default): one of x's values, or the default.
    if (!target && expr.object && /^(get|pop|setdefault)$/.test(name)) {
      const whole = resolve(expr.object, ctx);
      // A piece of another call's answer, or of a file, is still that (plan = answer ?? new Map()).
      const answer = answerIn(whole);
      if (answer) return answer;
      const object = asParts(whole);
      const fallback = expr.args[1] ? [resolve(expr.args[1], ctx)] : [];
      if (object) {
        const key = expr.args[0]?.k === 'text' && !expr.args[0].parts.length ? expr.args[0].text : undefined;
        const hit = key !== undefined ? object.entries.find(entry => entry.name === key) : undefined;
        return either(hit ? [hit.from] : [...object.entries.map(entry => entry.from), ...fallback]);
      }
    }
    if (target) {
      // The answer of another AI call.
      const ai = target.ai?.[0]?.id || target.reach?.ai[0];
      if (ai && target.key !== ctx.fn.key) return { kind: 'ai', id: ai, symbol: target.symbol, key: target.key, file: target.file, line: target.line };
      const flow = flowOf(target.key);
      // A function reading the file it is handed (read(path)): that file, named by what is handed in.
      const offset0 = /^(self|cls|this)$/.test(flow?.params[0] || '') ? 1 : 0;
      const given = (flow?.params || []).slice(offset0);
      // It reads the path named by a parameter, or, with one parameter and only a bare name as its path, that one.
      const bare = (target.reads || []).length > 0 && (target.reads || []).every(one => /^\{[^}/]*\}$/.test(one.pattern));
      const named = given.findIndex(param => (target.reads || []).some(one => one.pattern === `{${param}}`));
      const handed = named >= 0 ? named : bare && given.length === 1 ? 0 : -1;
      if (flow && handed >= 0) {
        const arg = expr.kw[flow.params[handed + offset0] as string] || expr.args[handed];
        // A name is followed to what it was set to: here, in the caller that hands it in, or the module.
        const follow = (name: string, line: number): Expr | undefined => {
          const bound = ctx.binds?.get(name);
          if (bound) return bound.expr;
          const set = ctx.flow.assigns.filter(one => one.name === name && one.line <= line && !one.add).at(-1);
          if (set) return set.expr;
          for (const file of [ctx.fn.file, ...(importsOf(ctx.fn.file) || [])]) { const found = constsOf(file)?.find(one => one.name === name); if (found) return found.expr; }
          return undefined;
        };
        const pattern = arg ? pathOf(arg, follow) : undefined;
        if (pattern) return { kind: 'file', pattern, via: target.symbol, ...where(ctx, expr.line) };
      }
      // A prompt file loaded by the names it is given (load_prompt("intro-writer")), or a file it reads.
      // The file it reads, its gaps filled with what this call hands in (load_rules(dir, "tone")
      // reading {dir}/{name}/rules.yaml: {dir}/tone/rules.yaml).
      const readFile = (): Source | undefined => {
        const pattern = target.reads?.[0]?.pattern;
        if (!pattern || !flow) return undefined;
        const binds = new Map<string, { expr: Expr; ctx: Ctx }>();
        const offset = /^(self|cls|this)$/.test(flow.params[0] || '') ? 1 : 0;
        flow.params.slice(offset).forEach((param, at) => { const arg = expr.kw[param] || expr.args[at]; if (arg) binds.set(param, { expr: arg, ctx }); });
        const named = filled(pattern, { fn: target, flow, depth: ctx.depth + 1, binds });
        // Only a file this call names ({dir}/tone/rules.yaml), not "some file" ({path}).
        if ((named.split('/').at(-1) || '').includes('{')) return undefined;
        return { kind: 'file', pattern: named, via: target.symbol, ...where(ctx, expr.line) };
      };
      if (target.reads?.length) {
        const args = expr.args.slice(0, 2).map(arg => resolve(arg, ctx));
        // Only a prompt file the read could be of: in such a folder, with its kind of name ({name}.md
        // reads prompts/intro.md; notes/{topic} does not).
        const fits = (file: string) => (target.reads || []).some(read => {
          const segments = read.pattern.split('/');
          const ext = /\.[A-Za-z0-9]+$/.exec(segments.at(-1) || '')?.[0];
          return !!ext && file.endsWith(ext) && segments.slice(0, -1).filter(seg => !seg.includes('{') && seg !== '..' && seg !== '.').every(seg => file.split('/').includes(seg));
        });
        const files = [...new Set(args.flatMap(arg => literals(arg)).map(word => promptFileOf(word.toLowerCase())).filter((file): file is string => !!file && fits(file)))];
        if (files.length) return { kind: 'prompt', files, via: target.symbol, ...where(ctx, expr.line) };
        if (!flow?.returns.length) return readFile() || { kind: 'file', pattern: target.reads[0]?.pattern || '', via: target.symbol, ...where(ctx, expr.line) };
      }
      // Inside a named input: the function that builds it, not how; made from another call's answer
      // it is handed (parsePlan(reply)), that answer.
      if (ctx.shallow !== undefined && ctx.shallow <= 0) {
        const handed = expr.args.slice(0, 2).filter(arg => arg.k === 'ref').map(arg => resolve(arg, { ...ctx, shallow: 0 })).map(answerIn).find(Boolean);
        return handed || { kind: 'built', symbol: target.symbol, key: target.key, file: target.file, line: target.line };
      }
      if (flow?.returns.length && ctx.depth < LINEAGE_LIMITS.depth) {
        // Its parameters are what this call hands in.
        const binds = new Map<string, { expr: Expr; ctx: Ctx }>();
        const offset = /^(self|cls|this)$/.test(flow.params[0] || '') ? 1 : 0;
        flow.params.slice(offset).forEach((param, at) => { const arg = expr.kw[param] || expr.args[at]; if (arg) binds.set(param, { expr: arg, ctx }); });
        const inner: Ctx = { fn: target, flow, depth: ctx.depth + 1, binds, ...(ctx.shallow !== undefined ? { shallow: ctx.shallow - 1 } : {}) };
        // A function handing back what it was given (return messages) keeps that value; its other
        // returns are what it adds to it.
        const branches = (one: Expr): Expr[] => (one.k === 'pick' ? one.parts.flatMap(branches) : [one]);
        const returned = flow.returns.flatMap(branches);
        const through = returned.find(one => one.k === 'ref' && binds.has(one.name));
        if (through) {
          const main = resolve(through, inner);
          // What it adds to it (images after the last message): the new pieces, into the last message.
          const added = returned.filter(one => one !== through).map(one => resolve(one, inner));
          const extra = added.flatMap(one => (one.kind === 'seq' ? one.items : [one])).flatMap(one => (one.kind === 'messages' ? one.items.map(item => item.from) : []))
            .flatMap(one => (one.kind === 'seq' ? one.items : [one])).filter(one => !['computed', 'cut', 'either', 'caller'].includes(one.kind) && !JSON.stringify(main).includes(JSON.stringify(one)));
          if (main.kind === 'messages' && extra.length && main.items.length) {
            const items = [...main.items];
            const lastItem = items[items.length - 1] as { role: string; from: Source };
            items[items.length - 1] = { role: lastItem.role, from: combine(lastItem.from, { kind: 'seq', items: extra, by: { symbol: target.symbol, key: target.key } }) };
            return { ...main, items };
          }
          return main;
        }
        const options = flow.returns.slice(0, 3).map(one => tag(resolve(one, inner), { symbol: target.symbol, key: target.key }));
        // Returns it builds out of sight (a new object around what it was given, parsePlan(reply) →
        // { plan, errors }): what it was given that came from a prompt file, a file or another AI call.
        const given = expr.args.slice(0, 3).map(arg => resolve(arg, { ...ctx, ...(ctx.shallow !== undefined ? { shallow: 0 } : {}) })).find(one => one.kind === 'prompt' || one.kind === 'file' || one.kind === 'ai');
        const weak = (one: Source) => one.kind === 'computed' || one.kind === 'cut' || one.kind === 'built';
        // A method of something loaded from a file (rules.only(kinds) of rules.yaml): that file.
        const held = () => (expr.object && (expr.object.k === 'ref' || expr.object.k === 'call') ? fileIn(resolve(expr.object, ctx)) : undefined);
        if (options.every(weak)) return given || readFile() || held() || { kind: 'built', symbol: target.symbol, key: target.key, file: target.file, line: target.line };
        // Its fields worked out in code are made from that too.
        const fill = (one: Source): Source => (weak(one) && given ? given : one.kind === 'parts' ? { ...one, entries: one.entries.map(entry => ({ ...entry, from: fill(entry.from) })) } : one.kind === 'either' ? { ...one, options: one.options.map(fill) } : one);
        return either(given ? options.map(fill) : options);
      }
    }
    // A prompt file named by a call's words (render("stages/propose"), load("writer")).
    if (!target) {
      const words = expr.args.slice(0, 2).filter(arg => arg.k === 'text' && !arg.parts.length).map(arg => (arg as Extract<Expr, { k: 'text' }>).text.toLowerCase());
      const files = [...new Set(words.flatMap(word => [...promptFiles].filter(([base, file]) => base === word || file.toLowerCase().replace(/\.[^.]+$/, '').endsWith(`/${word}`)).map(([, file]) => file)))];
      if (files.length) return { kind: 'prompt', files, via: name, ...where(ctx, expr.line) };
    }
    // A prompt template kept in code (const planInput = (…) => `…`), filled with these values.
    const template = pieceOf(name);
    if (template) return { kind: 'text', text: name, fill: [...expr.args, ...Object.values(expr.kw)].slice(0, 6).map(arg => resolve(arg, ctx)), file: template.file, line: template.line };
    // A file read here (path.read_text(), fs.readFileSync(p)).
    const read = (ctx.fn.reads || []).find(one => one.line === expr.line);
    if (read) return { kind: 'file', pattern: filled(read.pattern, ctx), ...where(ctx, expr.line) };
    // A method of something read from a file (rules.text() of rules loaded from rules.yaml):
    // still that file.
    if (!target && expr.object && (expr.object.k === 'ref' || expr.object.k === 'call')) {
      const base = fileIn(resolve(expr.object, ctx));
      if (base) return base;
    }
    // What computed code is made from, only near the call: deeper it would drown the rest.
    const uses = ctx.depth ? [] : [...expr.args, ...Object.values(expr.kw)].filter(arg => arg.k === 'ref' || arg.k === 'attr').slice(0, LINEAGE_LIMITS.uses).map(arg => resolve(arg, ctx));
    return comp(ctx, expr, uses);
  }
  // What a parameter falls back to when no caller hands it in: its default in the signature
  // (path=PROFILE_FILE), or `path = path or PROFILE_FILE` in the function.
  const fallbackOf = (name: string, ctx: Ctx): Expr | undefined => {
    if (!ctx.flow.params.includes(name)) return undefined;
    const set = ctx.flow.assigns.find(one => one.name === name && one.expr.k === 'pick' && one.expr.parts.some(part => part.k === 'ref' && part.name === name));
    const other = set && set.expr.k === 'pick' ? set.expr.parts.find(part => !(part.k === 'ref' && part.name === name)) : undefined;
    return other || ctx.flow.defaults?.[name];
  };
  // A path's gaps a caller fills with a short word (judges/{kind}/judge.md, handed "tone").
  function filled(pattern: string, ctx: Ctx): string {
    // Path(__file__).parent / "judges": beside the file that reads it.
    const here = pattern.replace(/^\{__file__\}((?:\/\.\.)+)/, (_whole, ups: string) => path.posix.normalize(`${path.posix.dirname(ctx.fn.file)}${ups.slice(3)}`));
    return here.replace(/\{([A-Za-z_$][\w$]*)\}/g, (whole, name: string) => {
      const bound = ctx.binds?.get(name);
      if (!bound) {
        // Left out by its caller: what it falls back to, by the name the code gives it ({PROFILE_FILE}),
        // so the file it stands for can be worked out from that name.
        const fallback = fallbackOf(name, ctx);
        if (fallback?.k === 'text' && !fallback.parts.length && /^[\w./-]{1,120}$/.test(fallback.text)) return fallback.text;
        if (fallback?.k === 'ref') return `{${fallback.name}}`;
        if (fallback?.k === 'attr') return `{${fallback.field}}`;
        return whole;
      }
      const value = resolve(bound.expr, bound.ctx);
      let word: unknown = value.kind === 'text' && !value.fill.length ? value.text : undefined;
      if (value.kind === 'constant') { try { word = JSON.parse(value.value); } catch { word = undefined; } }
      if (typeof word === 'string' && /^[\w.-]{1,60}$/.test(word)) return word;
      // Not a word: the name the caller gives it (settings.checklists_dir → {checklists_dir}), so the
      // folder it stands for can be worked out from that name.
      if (bound.expr.k === 'attr') return `{${bound.expr.field}}`;
      if (bound.expr.k === 'ref' && bound.expr.name !== name) return `{${bound.expr.name}}`;
      return whole;
    });
  }
  // Where an object's field gets its value: self.field = … in its file, or Name(field=…) in its part.
  function setFrom(field: string, ctx: Ctx): Source | undefined {
    if (ctx.depth >= LINEAGE_LIMITS.depth) return undefined;
    const found: Source[] = [];
    // Only the functions of the part that set this field, in the order of every function.
    for (const { fn, flow, own: ownSet, added: addedSet, built } of fieldSets(`${ctx.fn.part || ''}\u0000${field}`) || []) {
      if (found.length >= 2) break;
      if (fn.part !== ctx.fn.part) continue;
      const own = fn.file === ctx.fn.file ? ownSet : undefined;
      if (own) { found.push(resolve(own.expr, { fn, flow, line: own.line + 1, depth: ctx.depth + 1, shallow: 0, left: { n: LINEAGE_LIMITS.perInput } })); continue; }
      // obj.x = … anywhere in the part (kept as an addition to obj), when the name is telling enough.
      const added = field.length >= 6 ? addedSet : undefined;
      if (added && added.expr.k === 'dict') found.push(resolve((added.expr.entries[0] as { value: Expr }).value, { fn, flow, line: added.line + 1, depth: ctx.depth + 1, shallow: 0, left: { n: LINEAGE_LIMITS.perInput } }));
      if (built) found.push(resolve(built.kw[field] as Expr, { fn, flow, line: built.line, depth: ctx.depth + 1, shallow: 0, left: { n: LINEAGE_LIMITS.perInput } }));
    }
    const useful = found.filter(one => !['computed', 'cut'].includes(one.kind));
    return useful.length ? either(useful) : undefined;
  }
  const refOf = (chain: string, line: number): Expr => {
    const parts = chain.split('.');
    let expr: Expr = { k: 'ref', name: parts[0] as string, line };
    for (const field of parts.slice(1)) expr = { k: 'attr', object: expr, field, line };
    return expr;
  };

  function resolve(expr: Expr, ctx: Ctx): Source {
    if (++nodes > LINEAGE_LIMITS.nodes || (ctx.left && --ctx.left.n < 0)) return { kind: 'cut', why: 'budget' };
    switch (expr.k) {
      case 'text': {
        const fill = expr.parts.slice(0, 12).map(part => resolve(part, ctx));
        // "\n\n".join(parts): the text is its parts.
        if (/^[\s.,;:|+\-–—]*$/.test(expr.text.replace(/⟨[^⟩]*⟩/g, '')) && fill.length) return fill.length === 1 ? (fill[0] as Source) : { kind: 'seq', items: fill };
        return { kind: 'text', text: expr.text, fill, ...where(ctx, expr.line), ...(expr.end ? { end: expr.end } : {}) };
      }
      case 'ref':
        return resolveRef(expr.name, ctx, expr.line);
      case 'attr': {
        const chain = chainOf(expr);
        if (SETTING.test(chain)) return { kind: 'config', key: chain, ...where(ctx, expr.line) };
        // self.x / this.x set elsewhere in the function.
        const own = expr.object.k === 'ref' && /^(self|this)$/.test(expr.object.name);
        if (own && ctx.flow.assigns.some(one => one.name === chain)) return resolveRef(chain, ctx, expr.line);
        // self itself is not followed into the callers: its fields are found where they are set.
        const object = own ? undefined : resolve(expr.object, ctx);
        // A field of the object, or of each object it may be (r = parsePlan(…) returns one of two).
        const fields = object && asParts(object);
        if (fields) { const entry = fields.entries.find(one => one.name === expr.field); if (entry) return entry.from; }
        if (object?.kind === 'prompt') return { ...object, field: expr.field };
        if (object && (object.kind === 'file' || object.kind === 'ai' || object.kind === 'cut')) return object;
        // The only property or method of that name in the program, with nothing to be given.
        const owners = (byNameOf(expr.field) || []).filter(fn => fn.part === ctx.fn.part && (flowOf(fn.key)?.params.filter(param => !/^(self|cls|this)$/.test(param)).length || 0) === 0);
        const owner = owners.length === 1 ? owners[0] : undefined;
        const flow = owner && flowOf(owner.key);
        if (owner && flow?.returns.length && ctx.depth < LINEAGE_LIMITS.depth) {
          if (ctx.shallow !== undefined && ctx.shallow <= 0) return { kind: 'built', symbol: owner.symbol, key: owner.key, file: owner.file, line: owner.line };
          return either(flow.returns.slice(0, 3).map(one => tag(resolve(one, { fn: owner, flow, depth: ctx.depth + 1, ...(ctx.shallow !== undefined ? { shallow: ctx.shallow - 1 } : {}) }), { symbol: owner.symbol, key: owner.key })));
        }
        // self.x set in another method of the class, or x=… given where the object is built (Ctx(x=…)).
        const set = own || object?.kind === 'caller' || object?.kind === 'computed' ? setFrom(expr.field, ctx) : undefined;
        if (set) return set;
        return comp(ctx, expr, object?.kind === 'config' ? [object] : undefined);
      }
      case 'call':
        return resolveCall(expr, ctx);
      case 'dict': {
        // A content part: its text, or a picture.
        const partType = expr.entries.find(entry => entry.key === 'type' && entry.value.k === 'text' && PART_TYPE.test(entry.value.text));
        if (partType && partType.value.k === 'text') {
          const text = expr.entries.find(entry => entry.key === 'text');
          if (/text/.test(partType.value.text) && text) return resolve(text.value, ctx);
          const data = expr.entries.find(entry => entry.key !== 'type' && entry.key !== 'cache_control');
          return { kind: 'image', ...(data ? { from: resolve(data.value, { ...ctx, shallow: 0 }) } : {}), ...where(ctx, expr.line) };
        }
        // A Gemini-style part: {text: …}.
        if (expr.entries.length === 1 && expr.entries[0]?.key === 'text') return resolve((expr.entries[0] as { value: Expr }).value, ctx);
        // A message: {role, content}.
        const role = expr.entries.find(entry => entry.key === 'role');
        const content = expr.entries.find(entry => MESSAGE_CONTENT.includes(entry.key));
        if (role && content) {
          const name = role.value.k === 'text' ? role.value.text : codeOf(role.value);
          return { kind: 'messages', items: [{ role: name, from: resolve(content.value, ctx) }], ...where(ctx, expr.line) };
        }
        // A named input: one step to where it comes from, not all of how it is made.
        const named = (): Ctx => ({ ...ctx, shallow: Math.min(ctx.shallow ?? 1, 1), left: { n: Math.min(ctx.left?.n ?? LINEAGE_LIMITS.perInput, LINEAGE_LIMITS.perInput) } });
        let value: Source = { kind: 'parts', entries: expr.entries.map(entry => ({ name: entry.key, from: resolve(entry.value, named()) })), ...where(ctx, expr.line) };
        for (const spread of expr.spread) value = combine(resolve(spread, ctx), value);
        return value;
      }
      case 'list': {
        // [p for p in parts] and [*parts] are parts.
        if (expr.items.length && expr.items.every(item => item.k === 'each')) {
          const inner = expr.items.map(item => resolve((item as Extract<Expr, { k: 'each' }>).of, ctx));
          return inner.length === 1 ? (inner[0] as Source) : { kind: 'seq', items: inner };
        }
        const items = expr.items.map(item => resolve(item, ctx));
        const messages = items.filter(item => item.kind === 'messages') as Extract<Source, { kind: 'messages' }>[];
        if (messages.length && messages.length === items.filter(item => item.kind !== 'cut' && item.kind !== 'many').length) return { kind: 'messages', items: messages.flatMap(one => one.items), ...where(ctx, expr.line) };
        // [f(x) for x in xs]: what it makes for each of xs.
        if (items[0]?.kind === 'many' && items.length === 2 && expr.items[0]?.k === 'each') return { ...items[0], each: items[1] as Source };
        if (items.length === 1) return items[0] as Source;
        return { kind: 'seq', items };
      }
      case 'merge':
        return expr.parts.map(part => resolve(part, ctx)).reduce((all, one) => combine(all, one));
      case 'pick': {
        const options = expr.parts.map(part => resolve(part, ctx)).filter(one => !(one.kind === 'computed' && /^(None|null|undefined|''|""|\{\}|\[\]|0|False|false)$/.test(one.code)) && !(one.kind === 'constant' && /^(None|null|undefined|""|0|False|false)$/.test(one.value)) && !(one.kind === 'parts' && !one.entries.length) && !(one.kind === 'seq' && !one.items.length) && !(one.kind === 'text' && !one.text.trim() && !one.fill.length));
        return either(options);
      }
      case 'each':
        return { kind: 'many', of: resolve(expr.of, ctx), ...where(ctx, expr.line) };
      case 'omit': {
        // The dict it copies, without the keys it leaves out.
        const whole = resolve(expr.of, ctx);
        const fields = asParts(whole);
        return fields ? { ...fields, entries: fields.entries.filter(entry => !expr.keys.includes(entry.name)) } : whole;
      }
      default: {
        const literal = literalOf(expr);
        if (literal !== undefined) return { kind: 'constant', value: literal, ...where(ctx, expr.line) };
        // Unpacked or cut from a file's text (head, *rest = text.split(…)): still that file.
        if (expr.k === 'other') {
          const answer = answerAt(expr, ctx);
          if (answer) return answer;
          for (const part of expr.parts.filter(one => one.k === 'ref' || one.k === 'call').slice(0, 2)) {
            const found = fileIn(resolve(part, ctx), 3);
            if (found) return found;
          }
        }
        return comp(ctx, expr, ctx.depth ? [] : expr.parts.filter(part => part.k === 'ref' || part.k === 'attr').slice(0, LINEAGE_LIMITS.uses).map(part => resolve(part, ctx)));
      }
    }
  }

  // The call's prompt arguments, by name; a helper's by its parameters' names; an object argument's keys.
  const choose = (one: Extract<Expr, { k: 'call' }>, params: string[] | undefined) => {
    const out: { name: string; expr: Expr }[] = [];
    for (const [key, value] of Object.entries(one.kw)) if (PROMPT_KEY.test(key) || PROMPT_WORD.test(key)) out.push({ name: key, expr: value });
    one.args.forEach((arg, at) => {
      if (arg.k === 'dict') { for (const entry of arg.entries) if (PROMPT_KEY.test(entry.key) || PROMPT_WORD.test(entry.key)) out.push({ name: entry.key, expr: entry.value }); return; }
      const param = params?.[at];
      if (param ? PROMPT_KEY.test(param) || PROMPT_WORD.test(param) : !params && (arg.k === 'ref' || arg.k === 'text' || arg.k === 'list')) out.push({ name: param || `argument ${at + 1}`, expr: arg });
    });
    return out;
  };
  // What is set before the call itself (an SDK call is placed at its function's first line).
  const narrowHere = narrowAt(flow, call.line);
  let ctx: Ctx = { fn: home, flow, line: Math.max(line, call.line) + 1, depth: 0, ...(narrowHere ? { narrow: narrowHere } : {}) };
  const target = targetOf(ctx, call);
  const params = target ? flowOf(target.key)?.params.filter(param => !/^(self|cls|this)$/.test(param)) : undefined;
  let chosen = choose(call, params);
  // Sent through a wrapper other AI calls share (ask_judge(kind, …)): what the model is told is
  // built inside it from what this call hands in, so the trace steps in with those values, a
  // wrapper or two deep (ask_judge → chat), to the call it hands the messages to.
  let stepped = false;
  if (site.shared && target && target.symbol === site.shared.symbol) {
    const helpers = new Set(site.shared.calls);
    let wrapper: FnLogic | undefined = target, outer = call, here = ctx;
    for (let depth = 1; depth <= 3 && wrapper; depth++) {
      const inner = flowOf(wrapper.key);
      if (!inner) break;
      const theirs = inner.calls.filter(one => one.k === 'call') as Extract<Expr, { k: 'call' }>[];
      const asks = theirs.find(one => helpers.has(last(one.callee))) || theirs.find(one => AI_METHODS.test(written(one))) || theirs.find(one => Object.keys(one.kw).some(key => PROMPT_KEY.test(key)));
      if (!asks) break;
      const binds = new Map<string, { expr: Expr; ctx: Ctx }>();
      const offset = /^(self|cls|this)$/.test(inner.params[0] || '') ? 1 : 0;
      const handing = here;
      inner.params.slice(offset).forEach((param, at) => { const arg = outer.kw[param] || outer.args[at]; if (arg) binds.set(param, { expr: arg, ctx: handing }); });
      // Still the call's own place: what computed code there is made from stays shown.
      here = { fn: wrapper, flow: inner, line: asks.line + 1, depth: 0, binds };
      const next = targetOf(here, asks);
      const theirParams = next ? flowOf(next.key)?.params.filter(param => !/^(self|cls|this)$/.test(param)) : undefined;
      const found = choose(asks, theirParams);
      // Only what it hands the model counts; with nothing found the call is traced as written.
      if (found.length) { chosen = found; ctx = here; stepped = true; break; }
      if (!next) break;
      wrapper = next;
      outer = asks;
    }
  }
  // A helper handed no prompt (outline(brief, path)) builds it: its own model call, with what this call hands in.
  const inner = !stepped && !chosen.length && target ? flowOf(target.key) : undefined;
  if (inner && target) {
    const theirs = inner.calls.filter(one => one.k === 'call') as Extract<Expr, { k: 'call' }>[];
    const asks = theirs.find(one => AI_METHODS.test(written(one))) || theirs.find(one => Object.keys(one.kw).some(key => PROMPT_KEY.test(key)));
    if (asks) {
      const binds = new Map<string, { expr: Expr; ctx: Ctx }>();
      const offset = /^(self|cls|this)$/.test(inner.params[0] || '') ? 1 : 0;
      inner.params.slice(offset).forEach((param, at) => { const arg = call.kw[param] || call.args[at]; if (arg) binds.set(param, { expr: arg, ctx }); });
      ctx = { fn: target, flow: inner, line: asks.line + 1, depth: 1, binds };
      chosen = choose(asks, undefined);
    }
  }
  // A wrapper whose parameters say nothing (invoke(input)): the first value it is handed.
  if (!chosen.length) {
    const at = call.args.findIndex(arg => arg.k === 'ref' || arg.k === 'text' || arg.k === 'list' || arg.k === 'call');
    if (at >= 0) chosen.push({ name: 'prompt', expr: call.args[at] as Expr });
  }
  const parts: LineagePart[] = [];
  for (const one of chosen) {
    const from = resolve(one.expr, ctx);
    // Messages are told by role: the system part, the user part, each with what it is made of.
    if (from.kind === 'messages') for (const item of from.items) { const same = parts.find(part => part.name === item.role); if (same) same.from = combine(same.from, item.from); else parts.push({ name: item.role, from: item.from }); }
    else parts.push({ name: one.name, from });
  }
  return { id, file: home.file, line, callee: call.callee, parts, nodes, computed };
}
