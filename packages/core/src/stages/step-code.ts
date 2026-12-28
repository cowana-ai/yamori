// One file's steps, read from its text alone in one shape for every language the map reads: each
// function, method, class, value and test with what it takes (params) and what it does (a small tree
// of calls, reads, choices and returns), what the file brings in from others, and what it gives out.
// Built on the map's own parser (project/graph.cjs). Two readings of the same step that behave the
// same have the same `canon`: comments, layout, quotes, types, the names of its own variables, a value
// held in a variable once, and a helper taken out of it are no difference. Nothing here runs code,
// asks a model or names a project.
import crypto from 'node:crypto';
import path from 'node:path';
import project from '../project/graph.cjs';

export type Lang = 'js' | 'py' | 'go' | 'java' | 'rust';
/** A piece of code. What `c` holds depends on `k`:
 * num, str, lit, id, regex, tok (v); cat (parts of a string); mem v=name [object]; idx [object, index];
 * call [function, ...args] with kw v=name [value] and spread [value]; bin v=op [a, b]; un v=op [a];
 * cond [test, then, else]; fn (params) [body]; obj of pair v=key [value]; list, tuple; await [a];
 * comp v=kind [body, cfor [target, over]…, cif [test]…]; let [target, value]; assign v=op [target, value];
 * if [test, then, else]; for [target, over, body]; loop [...]; ret [value]; throw [value]; block;
 * try [body, ...rest]; step v=key (a step of its own, defined here); other v=type. Targets: id, plist, pobj of pkey v=key [target, default], rest. */
export interface Code {
  k: string;
  v?: string;
  c: Code[];
  l: number;
  // Where it is held (set once read).
  up?: Code;
  params?: Param[];
  later?: true;
  opt?: true;
  make?: true;
}
export interface Param {
  name: string;
  opt?: true;
  rest?: 'list' | 'named';
  // Given by name only.
  named?: true;
  // Taken apart where it is taken: what it must hold.
  keys?: { name: string; opt?: true }[];
  type?: string;
  value?: Code;
}
export interface Step {
  file: string;
  key: string;
  name: string;
  owner?: string;
  kind: 'function' | 'class' | 'value' | 'type' | 'test' | 'top';
  line: number;
  end: number;
  params?: Param[];
  later?: true;
  // Hands out many, one at a time.
  many?: true;
  body: Code;
  marks: Code[];
  bases?: string[];
  // Defined inside another step: only that one can use it by its name.
  within?: Step;
  types: Set<string>;
  // Every name in it, for a quick no.
  names: Set<string>;
}
export interface Binding {
  spec: string;
  // A name of that file; '*' for the file itself, 'default' for what it gives without a name.
  member: string;
}
export interface FileCode {
  file: string;
  lang: Lang;
  hash: string;
  steps: Step[];
  imports: Map<string, Binding>;
  // Everything of these files (from x import *).
  stars: string[];
  // Given out under another name, or from another file.
  gives: Map<string, { local?: string; from?: Binding }>;
  givesAll: string[];
}

const GRAMMARS = project.GRAMMAR_FOR as Record<string, string>;
const LANG: Record<string, Lang> = { python: 'py', javascript: 'js', tsx: 'js', go: 'go', java: 'java', rust: 'rust' };
export const langOf = (file: string): Lang | undefined => LANG[GRAMMARS[path.posix.extname(file).toLowerCase()] ?? ''];

interface Raw {
  t: string;
  v?: string;
  f?: string;
  n: boolean;
  c: Raw[];
  l: number;
  e: number;
}
const COMMENT = /comment$/;
const PLAIN = /^(?:string|template_string|interpreted_string_literal|raw_string_literal|string_literal|regex)$/;

// The parser's tree as plain objects, so it can be let go at once.
function plain(tree: { walk(): any }): Raw {
  const cursor = tree.walk();
  const read = (): Raw => {
    const node: Raw = { t: cursor.nodeType, n: cursor.nodeIsNamed, c: [], l: cursor.startPosition.row + 1, e: cursor.endPosition.row + 1 };
    const field = cursor.currentFieldName;
    if (field) node.f = field;
    if (PLAIN.test(node.t)) node.v = cursor.nodeText;
    if (cursor.gotoFirstChild()) {
      do {
        if (!COMMENT.test(cursor.nodeType)) node.c.push(read());
      } while (cursor.gotoNextSibling());
      cursor.gotoParent();
    } else node.v = cursor.nodeText;
    return node;
  };
  try {
    return read();
  } finally {
    cursor.delete();
  }
}

const field = (node: Raw | undefined, name: string) => node?.c.find((one) => one.f === name);
const named = (node: Raw | undefined) => (node?.c ?? []).filter((one) => one.n);
const textOf = (node: Raw | undefined): string => (node ? (node.v ?? node.c.map(textOf).join('')) : '');
const make = (k: string, l: number, c: (Code | undefined)[] = [], v?: string): Code => ({ k, ...(v === undefined ? {} : { v }), c: c.filter((one): one is Code => !!one), l });
const NOTHING = (l: number) => make('block', l);

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0' };
const unquote = (text: string) =>
  text
    .replace(/^[rRbBuUfF]*(?:"""|'''|["'`])/, '')
    .replace(/(?:"""|'''|["'`])$/, '')
    .replace(/\\(.)/g, (_, one: string) => ESCAPES[one] ?? one);
const TYPES = /^(?:type_annotation|type_parameters|type_arguments|type|accessibility_modifier|override_modifier|readonly|modifiers|visibility_modifier|asserts|type_predicate_annotation|lifetime|mutable_specifier)$/;
const OPS: Record<string, string> = { '===': '==', '!==': '!=', '&&': 'and', '||': 'or', is: '==', 'is not': '!=', '<>': '!=', 'isnot': '!=', notin: 'not in' };
const DECLARED = /^(?:function_declaration|generator_function_declaration|function_definition|method_definition|class_declaration|abstract_class_declaration|class_definition|interface_declaration|type_alias_declaration|enum_declaration|method_declaration|constructor_declaration|type_declaration|function_item|struct_item|enum_item|trait_item|impl_item|type_item|record_declaration|decorated_definition)$/;
const TEST_CALL = /^(?:it|test|describe|suite|context)(?:\.(?:only|skip|concurrent|each))?$/;

class Reader {
  readonly steps: Step[] = [];
  readonly imports = new Map<string, Binding>();
  readonly stars: string[] = [];
  readonly gives = new Map<string, { local?: string; from?: Binding }>();
  readonly givesAll: string[] = [];
  private types = new Set<string>();
  private within: Step | undefined;
  private readonly file: string;
  private readonly lang: Lang;
  constructor(file: string, lang: Lang) {
    this.file = file;
    this.lang = lang;
  }

  // --- steps -----------------------------------------------------------------------------------
  private add(step: Omit<Step, 'file' | 'key' | 'types' | 'names' | 'marks'> & { marks?: Code[] }): Step {
    const base = [this.within && this.within.kind === 'function' ? `${this.within.key}>` : '', step.owner ? `${step.owner}.` : '', step.name].join('');
    let key = base;
    for (let nth = 2; this.steps.some((one) => one.key === key); nth++) key = `${base}~${nth}`;
    const made: Step = { file: this.file, key, types: new Set(), names: new Set(), marks: [], ...(this.within ? { within: this.within } : {}), ...step };
    this.steps.push(made);
    return made;
  }
  // What is read inside `work` belongs to this step.
  private inside(step: Step, work: () => void): void {
    const [types, within] = [this.types, this.within];
    this.types = step.types;
    this.within = step.kind === 'function' ? step : within;
    work();
    this.types = types;
    this.within = within;
  }
  private define(node: Raw, name: string, { owner, marks = [], span = node }: { owner?: string; marks?: Code[]; span?: Raw } = {}): Step {
    const step = this.add({ name, kind: 'function', line: span.l, end: span.e, body: NOTHING(node.l), marks, ...(owner ? { owner } : {}) });
    this.inside(step, () => {
      step.params = this.params(node);
      if (node.c.some((one) => one.t === 'async' || textOf(one) === 'async')) step.later = true;
      if (node.t.startsWith('generator') || node.c.some((one) => one.t === '*')) step.many = true;
      step.body = this.body(node);
      if (this.lang === 'py' && [...walk(step.body)].some((one) => one.k === 'yield')) step.many = true;
    });
    return step;
  }
  private body(node: Raw): Code {
    const body = field(node, 'body') ?? node.c.find((one) => /block$|_body$/.test(one.t));
    if (!body) return NOTHING(node.l);
    // An arrow without braces gives back what it says.
    if (!/block$|_body$/.test(body.t)) return make('block', body.l, [make('ret', body.l, [this.code(body)])]);
    const block = this.block(body, true);
    // Rust: the last line with no semicolon is what it gives back.
    const last = this.lang === 'rust' ? named(body).at(-1) : undefined;
    if (last && !/statement$|declaration$|_item$/.test(last.t) && block.c.length) block.c[block.c.length - 1] = make('ret', last.l, [block.c.at(-1)]);
    return block;
  }
  private block(node: Raw, first = false): Code {
    let list = named(node).flatMap((one) => (one.t === 'statement_list' ? named(one) : [one]));
    // A docstring says what it does; it does nothing.
    if (first && this.lang === 'py' && list[0]?.t === 'expression_statement' && named(list[0])[0]?.t === 'string') list = list.slice(1);
    return make('block', node.l, list.flatMap((one) => this.lines(one)));
  }
  private params(node: Raw): Param[] {
    const list = field(node, 'parameters') ?? field(node, 'parameter');
    if (!list) return [];
    if (list.t === 'identifier') return [{ name: textOf(list) }];
    const out: Param[] = [];
    let only = false;
    for (const one of list.c) {
      if (one.t === 'keyword_separator' || (one.t === '*' && this.lang === 'py')) { only = true; continue; }
      if (one.t === 'positional_separator' || !one.n || one.t === 'self_parameter' || one.t === 'receiver_parameter') continue;
      for (const made of this.param(one)) {
        if (only && !made.rest) made.named = true;
        if (made.rest === 'list' && this.lang === 'py') only = true;
        out.push(made);
      }
    }
    // The object it works on is not something a caller passes.
    if (this.lang === 'py' && /^(?:self|cls)$/.test(out[0]?.name ?? '')) out.shift();
    if (this.lang === 'js' && out[0]?.name === 'this') out.shift();
    return out;
  }
  private param(node: Raw): Param[] {
    const type = named(field(node, 'type') ?? node.c.find((one) => one.t === 'type_annotation' || one.t === 'type')).at(-1);
    const typed = field(node, 'type') && !named(field(node, 'type')).length ? textOf(field(node, 'type')) : textOf(type);
    if (/^[A-Za-z_]\w*$/.test(typed)) this.types.add(typed);
    const about = /^[A-Za-z_]\w*$/.test(typed) ? { type: typed } : {};
    const keys = (pattern: Raw) => named(pattern).flatMap((one) => {
      if (one.t === 'shorthand_property_identifier_pattern') return [{ name: textOf(one) }];
      if (one.t === 'object_assignment_pattern') return [{ name: textOf(named(one)[0]), opt: true as const }];
      if (one.t === 'pair_pattern') return [{ name: textOf(field(one, 'key')), ...(field(one, 'value')?.t === 'assignment_pattern' ? { opt: true as const } : {}) }];
      return [];
    });
    switch (node.t) {
      case 'identifier': return [{ name: textOf(node) }];
      case 'default_parameter':
      case 'typed_default_parameter':
      case 'assignment_pattern': {
        const target = field(node, 'name') ?? field(node, 'left'), value = this.code(field(node, 'value') ?? field(node, 'right'));
        return [{ name: target?.t === 'object_pattern' ? '' : textOf(target), opt: true, value, ...about, ...(target?.t === 'object_pattern' ? { keys: keys(target) } : {}) }];
      }
      case 'typed_parameter': {
        const inner = named(node)[0];
        const [made] = inner ? this.param(inner) : [];
        return made ? [{ ...made, ...about }] : [];
      }
      case 'list_splat_pattern':
      case 'rest_pattern':
      case 'spread_parameter':
      case 'variadic_parameter_declaration': return [{ name: textOf(named(node).at(-1)), rest: 'list' }];
      case 'dictionary_splat_pattern': return [{ name: textOf(named(node)[0]), rest: 'named' }];
      case 'object_pattern': return [{ name: '', keys: keys(node) }];
      case 'required_parameter':
      case 'optional_parameter': {
        const target = field(node, 'pattern') ?? named(node).find((one) => /identifier|pattern/.test(one.t));
        if (!target || textOf(target) === 'this') return textOf(target) === 'this' ? [{ name: 'this' }] : [];
        const [made] = this.param(target);
        const value = field(node, 'value');
        return made ? [{ ...made, ...about, ...(value || node.t === 'optional_parameter' ? { opt: true as const } : {}), ...(value ? { value: this.code(value) } : {}) }] : [];
      }
      // Go: several names of one type; Java and Rust: one.
      case 'parameter_declaration':
      case 'formal_parameter':
      case 'parameter': {
        const names = node.c.filter((one) => one.f === 'name' || one.f === 'pattern');
        return names.length ? names.map((one) => ({ name: textOf(one), ...about })) : [{ name: '', ...about }];
      }
      default: return node.n && /identifier/.test(node.t) ? [{ name: textOf(node) }] : [];
    }
  }
  private isFn = (node: Raw | undefined) => !!node && /^(?:arrow_function|function_expression|function|generator_function|lambda)$/.test(node.t);
  // What a declaration makes; true when it was one.
  declare(node: Raw, owner?: string, span = node): boolean {
    const name = textOf(field(node, 'name'));
    const own = owner ? { owner } : {};
    switch (node.t) {
      case 'decorated_definition': {
        const marks = node.c.filter((one) => one.t === 'decorator').map((one) => this.code(named(one)[0]));
        const inner = field(node, 'definition');
        if (!inner) return false;
        const before = this.steps.length;
        this.declare(inner, owner, node);
        if (this.steps[before]) this.steps[before].marks = marks;
        return true;
      }
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_definition':
      case 'method_definition':
      case 'constructor_declaration':
        this.define(node, node.t === 'constructor_declaration' ? 'constructor' : name || 'default', { ...own, span });
        return true;
      case 'method_declaration': {
        const receiver = this.lang === 'go' ? /([A-Za-z_]\w*)\s*\)?$/.exec(textOf(field(node, 'receiver')).replace(/\[.*\]/, ''))?.[1] : undefined;
        this.define(node, name, { ...(receiver ? { owner: receiver } : own), span });
        return true;
      }
      case 'function_item':
        this.define(node, name, { ...own, span });
        return true;
      case 'impl_item': {
        const holder = textOf(field(node, 'type')).replace(/<.*>$/, '');
        for (const one of named(field(node, 'body'))) if (!this.declare(one, holder)) this.value(one, holder);
        return true;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class':
      case 'class_definition':
      case 'struct_item':
      case 'record_declaration':
        this.classStep(node, name || 'default', span);
        return true;
      case 'interface_declaration':
      case 'type_alias_declaration':
      case 'trait_item':
      case 'type_item': {
        const step = this.add({ name, kind: 'type', line: span.l, end: span.e, body: NOTHING(node.l) });
        this.inside(step, () => { step.body = this.shape(field(node, 'body') ?? field(node, 'value') ?? node); });
        return true;
      }
      case 'type_declaration': {
        for (const spec of named(node)) {
          const step = this.add({ name: textOf(field(spec, 'name')), kind: field(spec, 'type')?.t === 'struct_type' ? 'class' : 'type', line: spec.l, end: spec.e, body: NOTHING(spec.l) });
          this.inside(step, () => { step.body = this.shape(field(spec, 'type') ?? spec); });
        }
        return true;
      }
      case 'enum_declaration':
      case 'enum_item': {
        const step = this.add({ name, kind: 'value', line: span.l, end: span.e, body: NOTHING(node.l) });
        this.inside(step, () => {
          step.body = make('obj', node.l, named(field(node, 'body')).map((one) => make('pair', one.l, [field(one, 'value') ? this.code(field(one, 'value')) : make('tok', one.l, [], textOf(field(one, 'name') ?? one))], textOf(field(one, 'name') ?? one))));
        });
        return true;
      }
      default:
        return false;
    }
  }
  // The names a type, an interface or a struct holds.
  private shape(node: Raw): Code {
    const pairs: Code[] = [];
    const look = (one: Raw) => {
      if (/^(?:property_signature|method_signature|field_declaration|public_field_definition)$/.test(one.t)) {
        const name = field(one, 'name');
        if (name) { pairs.push({ ...make('pair', one.l, [make('tok', one.l, [], textOf(field(one, 'type')) || textOf(one))], textOf(name)), ...(one.c.some((part) => part.t === '?') ? { opt: true as const } : {}) }); return; }
      }
      for (const part of one.c) look(part);
    };
    look(node);
    return pairs.length ? make('obj', node.l, pairs) : make('tok', node.l, [], textOf(node));
  }
  private classStep(node: Raw, name: string, span: Raw): void {
    const step = this.add({ name, kind: 'class', line: span.l, end: span.e, body: NOTHING(node.l) });
    const above = field(node, 'superclasses') ?? node.c.find((one) => one.t === 'class_heritage') ?? field(node, 'superclass');
    if (above) step.bases = [...textOf(above).replace(/^extends/, '').matchAll(/[A-Za-z_][\w.]*/g)].map((match) => match[0].split('.').at(-1) as string).slice(0, 4);
    this.inside(step, () => {
      const body = field(node, 'body');
      const fields: Code[] = [];
      for (const one of named(body)) {
        if (DECLARED.test(one.t) && this.declare(one, name)) continue;
        if (one.t === 'expression_statement' || one.t === 'assignment') {
          const set = one.t === 'assignment' ? one : named(one)[0];
          if (set?.t === 'assignment') {
            const value = field(set, 'right');
            fields.push(make('pair', set.l, [value ? this.code(value) : undefined], textOf(field(set, 'left'))));
          }
          continue;
        }
        const at = field(one, 'name') ?? field(field(one, 'declarator'), 'name') ?? field(one, 'property');
        if (!at) continue;
        const value = field(one, 'value') ?? field(field(one, 'declarator'), 'value');
        // A method written as a value (total = () => …).
        if (this.isFn(value)) { this.define(value as Raw, textOf(at), { owner: name, span: one }); continue; }
        fields.push(make('pair', one.l, [value ? this.code(value) : undefined], textOf(at)));
      }
      if (field(node, 'parameters')) for (const one of this.params(node)) fields.push(make('pair', node.l, [], one.name));
      step.body = make('obj', node.l, fields);
    });
  }
  // A value of the file, or a function kept in one; false when it is neither.
  value(node: Raw, owner?: string): boolean {
    const own = owner ? { owner } : {};
    const keep = (name: string, at: Raw | undefined, line = node) => {
      if (!name) return false;
      if (this.isFn(at)) { this.define(at as Raw, name, { ...own, span: line }); return true; }
      const step = this.add({ name, kind: 'value', line: line.l, end: line.e, body: NOTHING(node.l), ...own });
      this.inside(step, () => {
        if (at?.t === 'object') {
          // Functions in it are steps of their own: api.total(…).
          const rest = named(at).flatMap((one) => {
            const key = textOf(field(one, 'key') ?? field(one, 'name'));
            if (one.t === 'method_definition') { this.define(one, key, { owner: name }); return []; }
            if (one.t === 'pair' && this.isFn(field(one, 'value'))) { this.define(field(one, 'value') as Raw, key, { owner: name, span: one }); return []; }
            return [this.code(one)];
          });
          step.body = make('obj', at.l, rest);
        } else step.body = at ? this.code(at) : NOTHING(node.l);
      });
      return true;
    };
    switch (node.t) {
      case 'lexical_declaration':
      case 'variable_declaration': {
        const list = named(node).filter((one) => one.t === 'variable_declarator');
        if (list.some((one) => field(one, 'name')?.t !== 'identifier')) return false;
        // Only brings a file in.
        const kept = list.filter((one) => !this.brings(field(one, 'value')));
        for (const one of kept) keep(textOf(field(one, 'name')), field(one, 'value'), list.length === 1 ? node : one);
        return true;
      }
      case 'expression_statement': {
        const set = named(node)[0];
        if (set?.t === 'assignment' && field(set, 'left')?.t === 'identifier') return keep(textOf(field(set, 'left')), field(set, 'right'));
        if (set?.t === 'assignment_expression') {
          const left = textOf(field(set, 'left')), right = field(set, 'right');
          const as = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(left)?.[1];
          if (as) {
            if (right?.t === 'identifier') { this.gives.set(as, { local: textOf(right) }); return true; }
            return keep(as, right);
          }
          if (left === 'module.exports') {
            if (right?.t === 'identifier') { this.gives.set('default', { local: textOf(right) }); return true; }
            if (right?.t !== 'object') return keep('default', right);
            for (const one of named(right)) {
              if (one.t === 'shorthand_property_identifier') { this.gives.set(textOf(one), { local: textOf(one) }); continue; }
              const key = textOf(field(one, 'key') ?? field(one, 'name')), at = field(one, 'value');
              if (one.t === 'method_definition') this.define(one, key);
              else if (at?.t === 'identifier') this.gives.set(key, { local: textOf(at) });
              else if (one.t === 'pair') keep(key, at, one);
            }
            return true;
          }
        }
        return false;
      }
      case 'const_declaration':
      case 'var_declaration':
        for (const spec of node.c.flatMap((one) => (/_spec$/.test(one.t) ? [one] : named(one).filter((inner) => /_spec$/.test(inner.t))))) keep(textOf(field(spec, 'name')), named(field(spec, 'value'))[0], spec);
        return true;
      case 'const_item':
      case 'static_item':
        return keep(textOf(field(node, 'name')), field(node, 'value'));
      default:
        return false;
    }
  }

  // --- what it brings in and gives out ------------------------------------------------------------
  private specOf = (node: Raw | undefined): string | undefined => (node && /string/.test(node.t) ? unquote(textOf(node)) : undefined);
  // require('./x') or await import('./x'): the file it names.
  private brings(node: Raw | undefined): string | undefined {
    const call = node?.t === 'await_expression' ? named(node)[0] : node;
    if (call?.t !== 'call_expression' || !/^(?:require|import)$/.test(textOf(field(call, 'function')))) return undefined;
    return this.specOf(named(field(call, 'arguments'))[0]);
  }
  private bring(node: Raw): void {
    if (this.lang === 'js') {
      if (node.t === 'import_statement' || (node.t === 'export_statement' && field(node, 'source'))) {
        const spec = this.specOf(field(node, 'source')) ?? '';
        const given = node.t === 'export_statement';
        const clause = node.c.find((one) => /_clause$|namespace_export/.test(one.t));
        if (given && !clause) this.givesAll.push(spec);
        for (const one of named(clause)) {
          if (one.t === 'identifier' && !given) this.imports.set(textOf(one), { spec, member: 'default' });
          else if (one.t === 'identifier') this.gives.set(textOf(one), { from: { spec, member: '*' } });
          else if (one.t === 'namespace_import') this.imports.set(textOf(named(one)[0]), { spec, member: '*' });
          for (const item of one.t === 'named_imports' ? named(one) : /_specifier$/.test(one.t) ? [one] : []) {
            const name = textOf(field(item, 'name') ?? named(item)[0]), as = textOf(field(item, 'alias')) || name;
            if (given) this.gives.set(as, { from: { spec, member: name } });
            else this.imports.set(as, { spec, member: name });
          }
        }
        return;
      }
      if (node.t === 'export_statement') {
        for (const item of named(node.c.find((one) => one.t === 'export_clause'))) {
          const name = textOf(field(item, 'name') ?? named(item)[0]);
          this.gives.set(textOf(field(item, 'alias')) || name, { local: name });
        }
        if (node.c.some((one) => one.t === 'default')) {
          const value = field(node, 'value'), made = field(node, 'declaration');
          const name = value?.t === 'identifier' ? textOf(value) : textOf(field(made, 'name'));
          if (name) this.gives.set('default', { local: name });
        }
      }
      if (node.t === 'variable_declarator') {
        const spec = this.brings(field(node, 'value')), target = field(node, 'name');
        if (spec === undefined || !target) return;
        if (target.t === 'identifier') this.imports.set(textOf(target), { spec, member: '*' });
        for (const one of target.t === 'object_pattern' ? named(target) : []) {
          if (one.t === 'shorthand_property_identifier_pattern') this.imports.set(textOf(one), { spec, member: textOf(one) });
          else if (one.t === 'pair_pattern') this.imports.set(textOf(field(one, 'value')), { spec, member: textOf(field(one, 'key')) });
        }
      }
      return;
    }
    if (this.lang === 'py') {
      if (node.t === 'import_from_statement') {
        const spec = textOf(field(node, 'module_name'));
        if (node.c.some((one) => one.t === 'wildcard_import')) this.stars.push(spec);
        for (const one of node.c.filter((item) => item.f === 'name')) {
          const name = textOf(field(one, 'name') ?? one);
          this.imports.set(textOf(field(one, 'alias')) || name, { spec, member: name });
        }
      } else if (node.t === 'import_statement') {
        for (const one of node.c.filter((item) => item.f === 'name')) {
          const name = textOf(field(one, 'name') ?? one);
          this.imports.set(textOf(field(one, 'alias')) || name, { spec: name, member: '*' });
        }
      }
      return;
    }
    if (this.lang === 'go' && node.t === 'import_spec') {
      const spec = unquote(textOf(field(node, 'path')));
      this.imports.set(textOf(field(node, 'name')) || (spec.split('/').at(-1) as string), { spec, member: '*' });
    } else if (this.lang === 'java' && node.t === 'import_declaration') {
      const spec = textOf(named(node).find((one) => /identifier$/.test(one.t)));
      this.imports.set(spec.split('.').at(-1) as string, { spec, member: 'default' });
    } else if (this.lang === 'rust' && node.t === 'use_declaration') {
      const look = (one: Raw | undefined, before: string) => {
        if (!one) return;
        if (one.t === 'scoped_use_list') { const at = [before, textOf(field(one, 'path'))].filter(Boolean).join('::'); for (const item of named(field(one, 'list'))) look(item, at); return; }
        const as = one.t === 'use_as_clause' ? textOf(field(one, 'alias')) : undefined;
        const full = [before, textOf(as ? field(one, 'path') : one)].filter(Boolean).join('::'), name = full.split('::').at(-1) as string;
        this.imports.set(as ?? name, { spec: full, member: name });
      };
      look(field(node, 'argument'), '');
    }
  }

  // --- the whole file --------------------------------------------------------------------------
  read(root: Raw): void {
    const every = (node: Raw) => { this.bring(node); for (const one of node.c) every(one); };
    every(root);
    const top = this.add({ name: '', kind: 'top', line: 1, end: root.e, body: NOTHING(1) });
    this.steps.length = 0;
    const rest: Code[] = [];
    this.inside(top, () => {
      const list = [...named(root)];
      if (this.lang === 'py' && list[0]?.t === 'expression_statement' && named(list[0])[0]?.t === 'string') list.shift();
      for (const node of list) {
        if (/^(?:import_|use_declaration|package_|mod_item|future_import)/.test(node.t)) continue;
        if (node.t === 'export_statement') {
          const made = field(node, 'declaration') ?? field(node, 'value');
          if (!made || made.t === 'identifier') continue;
          if (this.declare(made, undefined, node) || this.value(made)) continue;
          if (this.isFn(made)) { this.define(made, 'default', { span: node }); continue; }
          rest.push(this.code(made));
          continue;
        }
        if (this.declare(node) || this.value(node)) continue;
        rest.push(...this.lines(node).filter((one) => !this.tested(one)));
      }
    });
    top.body = make('block', 1, rest);
    if (rest.length) this.steps.push(top);
  }
  // test('…', () => …): a step of its own, in whatever group it is.
  private tested(node: Code): boolean {
    if (node.k !== 'call' || !node.c[0] || !TEST_CALL.test(calledName(node.c[0]))) return false;
    const inner = node.c.findLast((one) => one.k === 'fn')?.c[0];
    if (!inner) return false;
    const title = node.c[1]?.k === 'str' ? (node.c[1].v ?? '') : 'test';
    if (/^(?:describe|suite|context)/.test(calledName(node.c[0]))) { for (const one of inner.k === 'block' ? inner.c : [inner]) this.tested(one); return true; }
    const step = this.add({ name: title, kind: 'test', line: node.l, end: node.l, body: inner, params: [] });
    step.end = Math.max(...[...walk(inner)].map((one) => one.l), node.l);
    return true;
  }

  // --- the code inside ----------------------------------------------------------------------------
  private lines(node: Raw): Code[] {
    if (DECLARED.test(node.t)) {
      const before = this.steps.length;
      // A class or a function written inside another: a step of its own.
      if (this.declare(node)) return this.steps.slice(before, before + 1).map((one) => make('step', node.l, [], one.key));
    }
    if (/^(?:lexical_declaration|variable_declaration|local_variable_declaration)$/.test(node.t))
      return named(node).filter((one) => one.t === 'variable_declarator' && this.brings(field(one, 'value')) === undefined).map((one) => make('let', one.l, [this.target(field(one, 'name')), this.code(field(one, 'value'))]));
    if (/^(?:import_|use_declaration|pass_statement|empty_statement)/.test(node.t) || TYPES.test(node.t)) return [];
    if (node.t === 'expression_statement') return named(node).map((one) => this.code(one));
    return [this.code(node)];
  }
  private target(node: Raw | undefined): Code {
    if (!node) return make('tok', 0, [], '');
    switch (node.t) {
      case 'object_pattern':
        return make('pobj', node.l, named(node).map((one) => {
          if (one.t === 'shorthand_property_identifier_pattern') return make('pkey', one.l, [make('id', one.l, [], textOf(one))], textOf(one));
          if (one.t === 'object_assignment_pattern') return make('pkey', one.l, [make('id', one.l, [], textOf(named(one)[0])), this.code(named(one)[1])], textOf(named(one)[0]));
          if (one.t === 'pair_pattern') return make('pkey', one.l, [this.target(field(one, 'value'))], textOf(field(one, 'key')));
          return make('rest', one.l, [this.target(named(one)[0])]);
        }));
      case 'array_pattern':
      case 'pattern_list':
      case 'tuple_pattern':
      case 'list_pattern':
      case 'expression_list':
        return named(node).length === 1 && node.t === 'expression_list' ? this.target(named(node)[0]) : make('plist', node.l, named(node).map((one) => this.target(one)));
      case 'assignment_pattern':
        return this.target(field(node, 'left'));
      case 'rest_pattern':
      case 'list_splat_pattern':
        return make('rest', node.l, [this.target(named(node)[0])]);
      case 'parenthesized_expression':
        return this.target(named(node)[0]);
      default:
        return this.code(node);
    }
  }
  private args(node: Raw | undefined): Code[] {
    if (!node) return [];
    if (node.t === 'generator_expression' || node.t === 'template_string') return [this.code(node)];
    return named(node).map((one) => {
      if (one.t === 'keyword_argument') return make('kw', one.l, [this.code(field(one, 'value'))], textOf(field(one, 'name')));
      if (/spread_element|_splat$/.test(one.t)) return make('spread', one.l, [this.code(named(one)[0])], one.t === 'dictionary_splat' ? 'named' : 'list');
      return this.code(one);
    });
  }
  private cat(parts: Code[], l: number): Code {
    const flat = parts.flatMap((one) => (one.k === 'cat' ? one.c : [one]));
    const out: Code[] = [];
    for (const one of flat) {
      const last = out.at(-1);
      if (one.k === 'str' && last?.k === 'str') out[out.length - 1] = make('str', last.l, [], (last.v ?? '') + (one.v ?? ''));
      else if (one.k !== 'str' || one.v) out.push(one);
    }
    return out.every((one) => one.k === 'str') ? (out[0] ?? make('str', l, [], '')) : make('cat', l, out);
  }
  code(node: Raw | undefined): Code {
    if (!node) return NOTHING(0);
    const l = node.l, sub = (name: string) => this.code(field(node, name)), maybe = (name: string) => (field(node, name) ? sub(name) : undefined);
    if (/^(?:number|integer|float|int_literal|float_literal|integer_literal|decimal_integer_literal|decimal_floating_point_literal)$/.test(node.t)) {
      const text = textOf(node).replace(/_/g, '').replace(/(?:n|[iu](?:8|16|32|64|size)|f32|f64|[lLfFdD])$/, '');
      return make('num', l, [], Number.isFinite(Number(text)) ? String(Number(text)) : text);
    }
    if (/^(?:identifier|this|super|self|type_identifier|shorthand_property_identifier|field_identifier|package_identifier)$/.test(node.t)) return make('id', l, [], textOf(node));
    if (/^(?:true|false|null|none|nil|undefined|boolean_literal|null_literal)$/.test(node.t)) {
      const text = textOf(node).toLowerCase();
      return make('lit', l, [], text === 'true' || text === 'false' ? text : 'null');
    }
    switch (node.t) {
      case 'string':
      case 'interpreted_string_literal':
      case 'raw_string_literal':
      case 'string_literal':
      case 'char_literal': {
        const filled = node.c.some((one) => one.t === 'interpolation');
        if (!filled) return make('str', l, [], unquote(node.v ?? textOf(node)));
        return this.cat(node.c.flatMap((one) => (one.t === 'interpolation' ? [this.filled(one)] : one.t === 'string_content' ? [make('str', one.l, [], textOf(one).replace(/\\(.)/g, (_, c: string) => ESCAPES[c] ?? c))] : [])), l);
      }
      case 'template_string':
        return this.cat(node.c.flatMap((one) => (one.t === 'template_substitution' ? [this.code(named(one)[0])] : one.t === 'string_fragment' ? [make('str', one.l, [], textOf(one))] : one.t === 'escape_sequence' ? [make('str', one.l, [], ESCAPES[textOf(one).slice(1)] ?? textOf(one).slice(1))] : [])), l);
      case 'concatenated_string': return this.cat(named(node).map((one) => this.code(one)), l);
      case 'regex': return make('regex', l, [], textOf(node));
      case 'member_expression':
      case 'attribute':
      case 'selector_expression':
      case 'field_access':
      case 'field_expression': {
        const object = field(node, 'object') ?? field(node, 'operand') ?? field(node, 'value') ?? named(node)[0];
        const name = field(node, 'property') ?? field(node, 'attribute') ?? field(node, 'field') ?? named(node).at(-1);
        return { ...make('mem', l, [this.code(object)], textOf(name)), ...(field(node, 'optional_chain') ? { opt: true as const } : {}) };
      }
      case 'scoped_identifier': {
        const at = field(node, 'path') ?? field(node, 'scope');
        return at ? make('mem', l, [this.code(at)], textOf(field(node, 'name'))) : make('id', l, [], textOf(node));
      }
      case 'subscript_expression':
      case 'subscript':
      case 'index_expression':
      case 'array_access': {
        const object = field(node, 'object') ?? field(node, 'value') ?? field(node, 'operand') ?? field(node, 'array') ?? named(node)[0];
        const at = this.code(field(node, 'index') ?? field(node, 'subscript') ?? named(node).at(-1));
        return at.k === 'str' ? make('mem', l, [this.code(object)], at.v) : make('idx', l, [this.code(object), at]);
      }
      case 'slice': return make('slice', l, named(node).map((one) => this.code(one)));
      case 'call':
      case 'call_expression':
      case 'method_invocation':
      case 'new_expression':
      case 'object_creation_expression':
      case 'macro_invocation': {
        let fn = field(node, 'function') ?? field(node, 'constructor') ?? field(node, 'type') ?? field(node, 'macro');
        if (fn?.t === 'instantiation_expression' || fn?.t === 'generic_type') fn = named(fn)[0];
        const object = node.t === 'method_invocation' ? field(node, 'object') : undefined;
        const called = object ? make('mem', l, [this.code(object)], textOf(field(node, 'name'))) : node.t === 'method_invocation' ? make('id', l, [], textOf(field(node, 'name'))) : this.code(fn);
        return { ...make('call', l, [called, ...this.args(field(node, 'arguments') ?? node.c.find((one) => /argument/.test(one.t)))]), ...(/^(?:new_expression|object_creation_expression)$/.test(node.t) ? { make: true as const } : {}) };
      }
      case 'binary_expression':
      case 'binary_operator':
      case 'boolean_operator': {
        const raw = textOf(field(node, 'operator') ?? node.c.find((one) => !one.n)), op = OPS[raw] ?? raw, a = sub('left'), b = sub('right');
        if (op === '+' && [a, b].some((one) => one.k === 'str' || one.k === 'cat')) return this.cat([a, b], l);
        return make('bin', l, [a, b], op);
      }
      case 'comparison_operator': {
        const sides = node.c.filter((one) => one.n && one.f !== 'operators'), ops = node.c.filter((one) => one.f === 'operators').map((one) => textOf(one).trim());
        const parts = ops.map((op, at) => make('bin', l, [this.code(sides[at]), this.code(sides[at + 1])], OPS[op.replace(/\s+/g, ' ')] ?? OPS[op.replace(/\s+/g, '')] ?? op));
        return parts.reduce((all, one) => make('bin', l, [all, one], 'and'));
      }
      case 'unary_expression':
      case 'not_operator':
      case 'unary_operator': {
        const op = node.t === 'not_operator' ? 'not' : textOf(node.c.find((one) => !one.n)), a = this.code(field(node, 'argument') ?? field(node, 'operand') ?? named(node).at(-1));
        if (op === '-' && a.k === 'num') return make('num', l, [], String(-Number(a.v)));
        return make('un', l, [a], op === '!' ? 'not' : op);
      }
      case 'ternary_expression': return make('cond', l, [sub('condition'), sub('consequence'), sub('alternative')]);
      case 'conditional_expression': { const [a, t, b] = named(node); return make('cond', l, [this.code(t), this.code(a), this.code(b)]); }
      case 'parenthesized_expression':
      case 'as_expression':
      case 'satisfies_expression':
      case 'non_null_expression':
      case 'reference_expression':
      case 'expression_list':
      case 'as_pattern':
      case 'jsx_expression':
        return named(node).length > 1 && node.t === 'expression_list' ? make('tuple', l, named(node).map((one) => this.code(one))) : this.code(named(node)[0]);
      case 'arrow_function':
      case 'function_expression':
      case 'function':
      case 'lambda': {
        const list = this.params(node);
        return { ...make('fn', l, [this.body(node)]), params: list, ...(node.c.some((one) => one.t === 'async') ? { later: true as const } : {}) };
      }
      case 'object':
      case 'dictionary': return make('obj', l, named(node).map((one) => this.code(one)));
      case 'pair': {
        const key = field(node, 'key'), at = this.code(field(node, 'value'));
        if (key?.t === 'property_identifier' || key?.t === 'number') return make('pair', l, [at], textOf(key));
        const name = this.code(key);
        return name.k === 'str' ? make('pair', l, [at], name.v) : make('pair', l, [at, name]);
      }
      case 'shorthand_property_identifier': return make('pair', l, [make('id', l, [], textOf(node))], textOf(node));
      case 'method_definition': return make('pair', l, [{ ...make('fn', l, [this.body(node)]), params: this.params(node) }], textOf(field(node, 'name')));
      case 'spread_element':
      case 'dictionary_splat':
      case 'list_splat': return make('spread', l, [this.code(named(node)[0])]);
      case 'array':
      case 'list':
      case 'set': return make('list', l, named(node).map((one) => this.code(one)));
      case 'tuple': return make('tuple', l, named(node).map((one) => this.code(one)));
      case 'list_comprehension':
      case 'set_comprehension':
      case 'generator_expression':
      case 'dictionary_comprehension':
        return make('comp', l, [sub('body'), ...named(node).filter((one) => one.f !== 'body').map((one) => (one.t === 'for_in_clause' ? make('cfor', one.l, [this.target(field(one, 'left')), this.code(field(one, 'right'))]) : make('cif', one.l, [this.code(named(one)[0])])))], node.t === 'dictionary_comprehension' ? 'obj' : 'list');
      case 'await_expression':
      case 'await': return make('await', l, [this.code(named(node)[0])]);
      case 'yield':
      case 'yield_expression': return make('yield', l, named(node).map((one) => this.code(one)));
      case 'assignment':
      case 'assignment_expression':
      case 'short_var_declaration':
      case 'let_declaration':
      case 'assignment_statement':
      case 'named_expression': {
        const target = this.target(field(node, 'left') ?? field(node, 'name') ?? field(node, 'pattern')), from = field(node, 'right') ?? field(node, 'value');
        // Python has no word for a new variable: a name that is set is one.
        const fresh = node.t !== 'assignment_expression' && node.t !== 'assignment_statement' && /^(?:id|plist)$/.test(target.k);
        return make(fresh ? 'let' : 'assign', l, [target, from ? this.code(from) : undefined], fresh ? undefined : '=');
      }
      case 'augmented_assignment':
      case 'augmented_assignment_expression':
      case 'compound_assignment_expr': return make('assign', l, [this.target(field(node, 'left')), sub('right')], textOf(field(node, 'operator')));
      case 'update_expression': return make('assign', l, [this.target(field(node, 'argument') ?? named(node)[0]), make('num', l, [], '1')], textOf(node).includes('--') ? '-=' : '+=');
      case 'return_statement':
      case 'return_expression': return make('ret', l, named(node).slice(0, 1).map((one) => this.code(one)));
      case 'throw_statement':
      case 'raise_statement': return make('throw', l, named(node).slice(0, 1).map((one) => this.code(one)));
      case 'if_statement':
      case 'if_expression': {
        const others = node.c.filter((one) => one.f === 'alternative');
        const otherwise = (at: number): Code | undefined => {
          const one = others[at];
          if (!one) return undefined;
          if (one.t === 'elif_clause') return make('if', one.l, [this.code(field(one, 'condition')), this.arm(field(one, 'consequence')), otherwise(at + 1)]);
          return this.arm(one.t === 'else_clause' ? (field(one, 'body') ?? named(one)[0]) : one);
        };
        return make('if', l, [sub('condition'), this.arm(field(node, 'consequence')), otherwise(0)]);
      }
      case 'for_in_statement':
      case 'enhanced_for_statement':
      case 'for_expression': return make('for', l, [this.target(field(node, 'left') ?? field(node, 'name') ?? field(node, 'pattern')), this.code(field(node, 'right') ?? field(node, 'value')), this.arm(field(node, 'body'))], textOf(field(node, 'operator')) === 'in' ? 'in' : undefined);
      case 'for_statement':
        if (field(node, 'left')) return make('for', l, [this.target(field(node, 'left')), sub('right'), this.arm(field(node, 'body'))]);
        return make('loop', l, [...node.c.filter((one) => one.n && one.f !== 'body').flatMap((one) => this.lines(one)), this.arm(field(node, 'body') ?? node.c.at(-1))]);
      case 'while_statement':
      case 'do_statement': return make('loop', l, [maybe('condition'), this.arm(field(node, 'body'))]);
      case 'switch_statement':
      case 'match_statement': {
        const cases = named(field(node, 'body')).flatMap((one) => (one.t === 'block' ? named(one) : [one]));
        return make('switch', l, [this.code(field(node, 'value') ?? field(node, 'subject')), ...cases.map((one) => make('case', one.l, named(one).flatMap((part) => (part.t === 'case_pattern' ? [this.code(named(part)[0])] : this.lines(part)))))]);
      }
      case 'try_statement': return make('try', l, [this.arm(field(node, 'body')), ...node.c.filter((one) => /catch|except|finally|else/.test(one.t) && one.n).map((one) => make('catch', one.l, named(one).map((part) => (/block/.test(part.t) ? this.block(part) : this.code(part)))))]);
      case 'with_statement': {
        const items = named(node.c.find((one) => one.t === 'with_clause')).map((one) => {
          const at = field(one, 'value') ?? named(one)[0], as = at?.t === 'as_pattern' ? field(at, 'alias') : undefined;
          return as ? make('let', one.l, [this.target(named(as)[0]), this.code(at)]) : this.code(at);
        });
        return make('with', l, [...items, this.arm(field(node, 'body'))]);
      }
      case 'statement_block':
      case 'block': return this.block(node);
      case 'global_statement':
      case 'nonlocal_statement': return make('global', l, named(node).map((one) => make('tok', l, [], textOf(one))));
      case 'jsx_text': return make('str', l, [], textOf(node).replace(/\s+/g, ' ').trim());
      case 'jsx_element':
      case 'jsx_self_closing_element': {
        const open = node.t === 'jsx_element' ? (field(node, 'open_tag') ?? named(node)[0]) : node, name = field(open, 'name');
        const props = make('obj', l, named(open).filter((one) => one.t === 'jsx_attribute').map((one) => make('pair', one.l, [named(one)[1] ? this.code(named(one)[1]) : make('lit', one.l, [], 'true')], textOf(named(one)[0]))));
        const inner = named(node).filter((one) => !/_element$/.test(one.t) || one.t === 'jsx_element' || one.t === 'jsx_self_closing_element').filter((one) => one !== open && !/opening|closing_element/.test(one.t) && one.f !== 'name' && one.t !== 'jsx_attribute').map((one) => this.code(one)).filter((one) => one.k !== 'str' || one.v);
        // <Total of={…} />: Total is called with what it is given.
        return /^[A-Z]/.test(textOf(name)) ? make('call', l, [this.code(name), props, ...inner]) : make('other', l, [props, ...inner], 'jsx');
      }
      default: {
        if (TYPES.test(node.t)) { for (const one of namesOf(node)) this.types.add(one); return NOTHING(l); }
        const list = named(node);
        if (!list.length) return make('tok', l, [], textOf(node));
        return make('other', l, list.flatMap((one) => this.lines(one)), node.t);
      }
    }
  }
  private filled(node: Raw): Code {
    const at = this.code(field(node, 'expression') ?? named(node)[0]), as = node.c.find((one) => one.t === 'format_specifier');
    return as ? make('call', node.l, [make('id', node.l, [], 'format'), at, make('str', node.l, [], textOf(as))]) : at;
  }
  private arm(node: Raw | undefined): Code {
    if (!node) return NOTHING(0);
    return /^(?:statement_block|block)$/.test(node.t) ? this.block(node) : make('block', node.l, this.lines(node));
  }
}
const namesOf = (node: Raw): string[] => (node.c.length ? node.c.flatMap(namesOf) : node.n && node.v ? [node.v] : []);
/** The name of a plain call or read: a.b.c; '' when it is worked out. */
export const calledName = (node: Code | undefined): string => (node?.k === 'id' ? (node.v ?? '') : node?.k === 'mem' ? `${calledName(node.c[0])}.${node.v}` : '');

const WALKED = new WeakMap<Code, Code[]>();
/** A piece of code and all in it, in order. */
export function walk(node: Code): Code[] {
  const known = WALKED.get(node);
  if (known) return known;
  const out: Code[] = [];
  const go = (one: Code) => {
    out.push(one);
    for (const part of one.c) go(part);
    if (one.params) for (const param of one.params) if (param.value) go(param.value);
  };
  go(node);
  WALKED.set(node, out);
  return out;
}

export type Parsers = Map<string, { parse(text: string): { walk(): any; delete(): void } }>;
const LOADED = new WeakMap<object, Parsers>();
/** The parsers for these files, loaded once: reading a file is then done at once. */
export async function parsersFor(indexer: any, files: Iterable<string>): Promise<Parsers> {
  const loaded = LOADED.get(indexer) ?? new Map();
  LOADED.set(indexer, loaded);
  const wanted = new Set<string>();
  for (const file of files) if (langOf(file)) wanted.add(GRAMMARS[path.posix.extname(file).toLowerCase()] as string);
  for (const grammar of wanted) if (!loaded.has(grammar)) loaded.set(grammar, (await indexer.language(grammar)).parser);
  return loaded;
}

const FILES = new Map<string, FileCode>();
/** How many files were read since the start (a second look at the same code reads none). */
export const reads = { count: 0 };
/** A file's steps; undefined when it is no language the map reads. Kept by its text. */
export function fileCode(parsers: Parsers, file: string, text: string): FileCode | undefined {
  const lang = langOf(file), parser = parsers.get(GRAMMARS[path.posix.extname(file).toLowerCase()] ?? '');
  if (!lang || !parser) return undefined;
  const hash = crypto.createHash('sha1').update(`${file}\n${text}`).digest('base64');
  const known = FILES.get(hash);
  if (known) { FILES.delete(hash); FILES.set(hash, known); return known; }
  reads.count++;
  let raw: Raw;
  try {
    const tree = parser.parse(text);
    try { raw = plain(tree); } finally { tree.delete(); }
  } catch { return undefined; }
  const reader = new Reader(file, lang);
  reader.read(raw);
  for (const step of reader.steps) {
    const hold = (node: Code) => { for (const one of node.c) { one.up = node; hold(one); } for (const param of node.params ?? []) if (param.value) { param.value.up = node; hold(param.value); } };
    for (const node of [step.body, ...step.marks]) {
      hold(node);
      for (const one of walk(node)) if (one.v && /^(?:id|mem|pair|pkey)$/.test(one.k)) step.names.add(one.v);
    }
  }
  const made = { file, lang, hash, steps: reader.steps, imports: reader.imports, stars: reader.stars, gives: reader.gives, givesAll: reader.givesAll };
  FILES.set(hash, made);
  if (FILES.size > 600) FILES.delete(FILES.keys().next().value as string);
  return made;
}

// --- the names a step gives its own things ---------------------------------------------------------
function targets(node: Code, out: Set<string>): void {
  if (node.k === 'id' && node.v) out.add(node.v);
  else if (node.k === 'pkey') { if (node.c[0]) targets(node.c[0], out); }
  else if (/^(?:plist|pobj|rest)$/.test(node.k)) for (const one of node.c) targets(one, out);
}
const paramNames = (params: Param[] | undefined, out: Set<string>) => {
  for (const one of params ?? []) { if (one.name) out.add(one.name); for (const key of one.keys ?? []) out.add(key.name); }
};
const LOCALS = new WeakMap<Step, Set<string>>();
/** Its parameters and variables: a name of these is not another step's. */
export function localsOf(step: Step): Set<string> {
  const known = LOCALS.get(step);
  if (known) return known;
  const out = new Set<string>(), shared = new Set<string>();
  paramNames(step.params, out);
  for (const node of walk(step.body)) {
    if (/^(?:let|for|cfor)$/.test(node.k) && node.c[0]) targets(node.c[0], out);
    else if (node.k === 'fn') paramNames(node.params, out);
    else if (node.k === 'global') for (const one of node.c) if (one.v) shared.add(one.v);
  }
  if (step.kind === 'value' || step.kind === 'top') for (const one of shared) out.delete(one);
  for (const one of shared) out.delete(one);
  LOCALS.set(step, out);
  return out;
}

// --- whether two readings behave the same ------------------------------------------------------------
const ENDS = (node: Code | undefined): boolean => !!node && (/^(?:ret|throw)$/.test(node.k) || (node.k === 'block' && ENDS(node.c.at(-1))));
const copy = (node: Code, change: (one: Code) => Code | undefined): Code => change(node) ?? { ...node, c: node.c.map((one) => copy(one, change)) };
/** Steps new beside a changed one (a helper or a value taken out of it): read as if still in it. */
export type Taken = Map<string, Step>;

function settled(body: Code, own: Set<string>, taken: Taken | undefined, depth = 0): Code {
  let node = body;
  // What was taken out of it, back in: a named value, and a helper that only gives something back.
  if (taken?.size && depth < 4)
    node = copy(node, (one) => {
      if (one.k === 'id' && one.v && !own.has(one.v)) {
        const from = taken.get(one.v);
        return from?.kind === 'value' ? settled(from.body, own, taken, depth + 1) : undefined;
      }
      if (one.k !== 'call' || one.c[0]?.k !== 'id' || own.has(one.c[0].v ?? '')) return undefined;
      const from = taken.get(one.c[0].v ?? ''), given = one.c.slice(1), only = from?.body.c.length === 1 ? from.body.c[0] : undefined;
      if (from?.kind !== 'function' || only?.k !== 'ret' || !only.c[0] || from.later || given.some((arg) => /^(?:kw|spread)$/.test(arg.k)) || given.length !== from.params?.length || from.params.some((param) => param.keys || param.rest)) return undefined;
      const with_ = new Map(from.params.map((param, at) => [param.name, given[at] as Code]));
      const inner = localsOf(from);
      const filled = copy(only.c[0], (part) => (part.k === 'id' && with_.has(part.v ?? '') ? settled(with_.get(part.v ?? '') as Code, own, taken, depth + 1) : undefined));
      for (const name of inner) if (!with_.has(name)) own.add(name);
      return settled(filled, own, taken, depth + 1);
    });
  // A value held in a variable and used once is the value itself.
  const uses = new Map<string, number>(), sets = new Map<string, number>();
  for (const one of walk(node)) {
    if (one.k === 'id' && one.v) uses.set(one.v, (uses.get(one.v) ?? 0) + 1);
    if (/^(?:let|assign|for|cfor)$/.test(one.k) && one.c[0]) { const set = new Set<string>(); targets(one.c[0], set); for (const name of set) sets.set(name, (sets.get(name) ?? 0) + 1); }
  }
  const held = new Map<string, Code>();
  const once = (one: Code) => one.k === 'let' && one.c[0]?.k === 'id' && !!one.c[1] && uses.get(one.c[0].v ?? '') === 2 && sets.get(one.c[0].v ?? '') === 1 && one.c[1].k !== 'fn';
  const inLoop = new Set<string>();
  const loops = (one: Code, inside: boolean) => { if (inside && one.k === 'id' && one.v) inLoop.add(one.v); for (const part of one.c) loops(part, inside || /^(?:for|loop|fn|comp)$/.test(one.k)); };
  loops(node, false);
  for (const one of walk(node)) if (once(one) && !inLoop.has(one.c[0]?.v ?? '')) held.set(one.c[0]?.v ?? '', one.c[1] as Code);
  if (held.size) {
    const put = (one: Code): Code => copy(one, (part) => {
      if (part.k === 'block') return { ...part, c: part.c.filter((line) => !(once(line) && held.has(line.c[0]?.v ?? ''))).map(put) };
      return part.k === 'id' && held.has(part.v ?? '') ? put(held.get(part.v ?? '') as Code) : undefined;
    });
    node = put(node);
  }
  return node;
}
function written(node: Code, names: Map<string, string>, own: Set<string>): string {
  const say = (one: Code) => written(one, names, own);
  const name = (text: string) => (own.has(text) ? (names.get(text) ?? names.set(text, `$${names.size}`).get(text) as string) : text);
  switch (node.k) {
    case 'num':
    case 'str':
    case 'lit':
    case 'regex':
    case 'tok': return `${node.k}:${JSON.stringify(node.v)}`;
    case 'id': return name(node.v ?? '');
    case 'block': {
      const lines: Code[] = [];
      const flat = (one: Code) => { if (one.k === 'block') for (const part of one.c) flat(part); else lines.push(one); };
      for (const one of node.c) {
        // Nothing runs after a choice that already gave its answer: `else` says nothing.
        if (one.k === 'if' && one.c[2] && ENDS(one.c[1])) { lines.push({ ...one, c: one.c.slice(0, 2) }); flat(one.c[2]); } else flat(one);
      }
      while (lines.at(-1)?.k === 'ret' && !lines.at(-1)?.c.length) lines.pop();
      return lines.length === 1 ? say(lines[0] as Code) : `{${lines.map(say).join(';')}}`;
    }
    case 'fn': {
      const inner = (node.params ?? []).map((one) => `${one.rest ?? ''}${name(one.name)}${(one.keys ?? []).map((key) => `.${key.name}`).join('')}${one.value ? `=${say(one.value)}` : ''}`);
      return `fn${node.later ? '~' : ''}(${inner.join()})${node.c.map(say).join()}`;
    }
    case 'bin': {
      const [a = '', b = ''] = node.c.map(say);
      if (node.v === '*' || node.v === '==' || node.v === '!=') return `(${[a, b].sort().join(node.v)})`;
      if (node.v === '>' || node.v === '>=') return `(${b}${node.v === '>' ? '<' : '<='}${a})`;
      return `(${a} ${node.v} ${b})`;
    }
    case 'un':
      if (node.v === 'not' && node.c[0]?.k === 'bin' && /^[!=]=$/.test(node.c[0].v ?? '')) return say({ ...node.c[0], v: node.c[0].v === '==' ? '!=' : '==' });
      return `${node.v}(${node.c.map(say).join()})`;
    case 'pkey': return `${node.v}:${node.c.map(say).join('=')}`;
    default: return `${node.k}${node.v ? `.${node.v}` : ''}${node.opt ? '?' : ''}[${node.c.map(say).join()}]`;
  }
}
/** What a step does, as text: the same for two versions that behave the same. */
export function canon(step: Step, taken?: Taken): string {
  const own = new Set(localsOf(step)), names = new Map<string, string>();
  // A file's own name for a value is not its variable's.
  if (step.kind === 'value' || step.kind === 'top') { for (const one of step.names) if (!localsOf(step).has(one)) own.delete(one); }
  const body = settled(step.body, own, taken);
  for (const one of step.params ?? []) if (one.name) names.set(one.name, `$${names.size}`);
  // What it is taken apart into is what a caller must give: those names stay.
  for (const one of step.params ?? []) for (const key of one.keys ?? []) own.delete(key.name);
  const takes = (step.params ?? []).map((one) => [one.rest, one.named && one.name, (one.keys ?? []).map((key) => key.name + (key.opt ? '?' : '')).join('.'), one.value && written(one.value, names, own)].filter(Boolean).join('/')).join();
  return `${step.kind}${step.later ? '~' : ''}${step.many ? '*' : ''}(${takes})${written(body, names, own)}${step.marks.map((one) => `@${written(one, new Map(), new Set())}`).join('')}${step.kind === 'class' ? (step.bases ?? []).join() : ''}`;
}
/** What a caller sees of it: what it takes, in order. */
export const takes = (step: Step): string =>
  (step.params ?? []).map((one) => `${one.rest ?? ''}${one.name}${one.keys ? `{${one.keys.map((key) => key.name + (key.opt ? '?' : '')).join()}}` : ''}${one.opt ? '?' : ''}${one.named ? '!' : ''}`).join();
