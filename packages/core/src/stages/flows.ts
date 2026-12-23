// How each function builds its values, read from the code with no AI (tree-sitter, Python and
// JS/TS): its parameters, what it assigns to each name (and adds to it later: x["k"] = v,
// x.update(y), x.push(y)), what it returns, and the calls it makes with their arguments. Each
// value is a small summary of its expression: text (with the values filled into it), a call, a
// dict or list, a merge, a name, an attribute, a loop over something, or other code. Lineage
// (lineage.ts) follows these back from an AI call's arguments to where each part comes from.
import { readableText } from './ai-cards.ts';

type Node = {
  type: string;
  text: string;
  isNamed?: boolean;
  startIndex: number;
  namedChildren: Node[];
  children: Node[];
  parent: Node | null;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  childForFieldName(name: string): Node | null;
};

export type Expr =
  | { k: 'text'; text: string; parts: Expr[]; line: number; end?: number }
  | { k: 'call'; callee: string; args: Expr[]; kw: Record<string, Expr>; line: number; object?: Expr }
  | { k: 'dict'; entries: { key: string; value: Expr }[]; spread: Expr[]; line: number }
  | { k: 'list'; items: Expr[]; line: number }
  | { k: 'merge'; parts: Expr[]; line: number }
  // One or the other: a or b, a ?? b, x if c else y, c ? x : y.
  | { k: 'pick'; parts: Expr[]; line: number }
  | { k: 'ref'; name: string; line: number }
  | { k: 'attr'; object: Expr; field: string; line: number }
  | { k: 'each'; of: Expr; line: number }
  // A dict copied without some keys: {k: v for k, v in d.items() if k not in {"a", "b"}}.
  | { k: 'omit'; of: Expr; keys: string[]; line: number }
  // nth: one of the values a call hands back together (rows, names = load(…)); items: those values, where it returns them.
  | { k: 'other'; code: string; parts: Expr[]; line: number; nth?: number; items?: Expr[] };
export type Assign = { name: string; line: number; expr: Expr; add?: true };
// locals: the parameters of unnamed functions written inside it (their values come from whoever calls them).
// guards: blocks run only when a name holds one word (if kind == "review": …, elif, else if),
// with the lines they span.
export type Guard = { name: string; value: string; line: number; end: number };
// loops: the other names a loop sets (reply in for model, reply in replies.items()).
// defaults: what a parameter is when a caller leaves it out (def read(path=PROFILE_FILE)).
export type FnFlow = { line: number; end: number; params: string[]; assigns: Assign[]; returns: Expr[]; calls: Expr[]; locals?: string[]; guards?: Guard[]; defaults?: Record<string, Expr>; loops?: Assign[] };

// How much one function's summary holds, so a huge file stays small.
export const FLOW_LIMITS = { depth: 5, text: 300, code: 80, entries: 30, items: 20, args: 12, assigns: 80, calls: 60, returns: 8 };

const field = (node: Node | null | undefined, name: string) => node?.childForFieldName(name) ?? null;
const lineOf = (node: Node) => node.startPosition.row + 1;
// The last line of a text that runs over several (a prompt kept in a multi-line string).
const endOf = (node: Node): { end?: number } => (node.endPosition.row > node.startPosition.row ? { end: node.endPosition.row + 1 } : {});
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

const FUNCTION = new Set(['function_definition', 'lambda', 'function_declaration', 'method_definition', 'arrow_function', 'function_expression', 'function', 'generator_function_declaration', 'generator_function']);
const SCOPE_END = new Set([...FUNCTION, 'class_definition', 'class_declaration', 'class']);
const STRING = new Set(['string', 'concatenated_string', 'template_string']);
const INNER = new Set(['parenthesized_expression', 'await', 'await_expression', 'as_expression', 'satisfies_expression', 'non_null_expression', 'type_assertion']);

// A string literal's words: its content, or its text as read with the values marked ⟨name⟩.
function textOf(node: Node, lang: 'py' | 'js'): string {
  const read = readableText(node.text, lang);
  if (read) return read;
  const raw = node.text.replace(/^[rRbBuUfF]{0,2}("""|'''|"|'|`)/, '').replace(/("""|'''|"|'|`)$/, '');
  // Short text made only of values ("{head}\n{body}"): its values marked, as readableText does.
  const slot = (inner: string) => `⟨${(inner.split(/[(\s,?:!|[]/)[0] || '').split('.').filter(word => /^[A-Za-z_$][\w$]*$/.test(word) && !/^(strip|trim|lower|upper|format|join|self|this)$/.test(word)).pop() || 'value'}⟩`;
  if (lang === 'js' && node.type === 'template_string') return raw.replace(/\$\{([^}]*)\}/g, (_, inner: string) => slot(inner));
  if (lang === 'py' && /^[rRbBuU]?[fF]/.test(node.text)) return raw.replace(/\{\{|\}\}|\{([^{}]*)\}/g, (all: string, inner?: string) => (inner === undefined ? (all[0] as string) : slot(inner)));
  return raw;
}
// The values filled into a text: f-string {…}, template ${…}.
function filled(node: Node, lang: 'py' | 'js', depth: number): Expr[] {
  const out: Expr[] = [];
  const visit = (one: Node) => {
    if (one.type === 'interpolation' || one.type === 'template_substitution') {
      const inner = field(one, 'expression') || one.namedChildren.find(child => child.type !== 'format_specifier' && child.type !== 'type_conversion');
      if (inner) out.push(exprOf(inner, lang, depth + 1));
      return;
    }
    for (const child of one.namedChildren) visit(child);
  };
  visit(node);
  return out.slice(0, FLOW_LIMITS.items);
}
const calleeOf = (node: Node) => flat((field(node, 'function') || field(node, 'constructor'))?.text || '');

/** The summary of one expression. */
export function exprOf(node: Node, lang: 'py' | 'js', depth = 0): Expr {
  const line = lineOf(node);
  if (depth > FLOW_LIMITS.depth) return { k: 'other', code: clip(flat(node.text), FLOW_LIMITS.code), parts: [], line };
  const type = node.type;
  if (INNER.has(type) && node.namedChildren.length) return exprOf(node.namedChildren[node.namedChildren.length - 1] as Node, lang, depth);
  if (STRING.has(type)) return { k: 'text', text: clip(textOf(node, lang), FLOW_LIMITS.text), parts: filled(node, lang, depth), line, ...endOf(node) };
  if (type === 'identifier' || type === 'shorthand_property_identifier' || type === 'this') return { k: 'ref', name: node.text, line };
  if (type === 'attribute' || type === 'member_expression') {
    const object = field(node, 'object'), name = field(node, 'attribute') || field(node, 'property');
    if (object && name) return { k: 'attr', object: exprOf(object, lang, depth + 1), field: name.text, line };
  }
  if (type === 'subscript' || type === 'subscript_expression') {
    const object = field(node, 'value') || field(node, 'object'), index = field(node, 'subscript') || field(node, 'index');
    if (object && index && STRING.has(index.type)) return { k: 'attr', object: exprOf(object, lang, depth + 1), field: textOf(index, lang), line };
    // parts[:n], parts[1:], text.split(…)[0], items[-1]: some of the same value.
    if (object && (index?.type === 'slice' || (index && /^-?\d+$/.test(index.text)))) return exprOf(object, lang, depth + 1);
    if (object) return { k: 'other', code: clip(flat(node.text), FLOW_LIMITS.code), parts: [exprOf(object, lang, depth + 1)], line };
  }
  if (type === 'binary_operator' || type === 'binary_expression') {
    const left = field(node, 'left'), right = field(node, 'right'), op = field(node, 'operator')?.text || node.children.find(child => !child.isNamed)?.text || '';
    if (left && right) {
      // "Write about " + topic + ".", "…%s" % x: text with what is joined into it, the whole chain at once.
      const chain = (one: Node): Node[] => {
        const l = field(one, 'left'), r = field(one, 'right'), o = field(one, 'operator')?.text || one.children.find(child => !child.isNamed)?.text;
        return (one.type === 'binary_operator' || one.type === 'binary_expression') && o === '+' && l && r ? [...chain(l), ...chain(r)] : [one];
      };
      const operands = op === '+' ? chain(node) : [left, right];
      if (op === '+' && operands.some(side => STRING.has(side.type))) {
        // The text as it is joined: each string's words, each value as ⟨name⟩.
        const text = operands.map(side => (STRING.has(side.type) ? textOf(side, lang) : `⟨${(side.text.split(/[(\s,?:!|[]/)[0] || 'value').split('.').filter(word => /^[A-Za-z_$][\w$]*$/.test(word)).pop() || 'value'}⟩`)).join('');
        // What fills it, in the order of its gaps: a template's own values, then each joined value.
        const parts = operands.flatMap(side => (STRING.has(side.type) ? filled(side, lang, depth) : [exprOf(side, lang, depth + 1)]));
        return { k: 'text', text: clip(text, FLOW_LIMITS.text), parts, line, ...endOf(node) };
      }
      if (op === '%' && STRING.has(left.type)) {
        const read = readableText(node.text, lang);
        return { k: 'text', text: clip(read || textOf(left, lang), FLOW_LIMITS.text), parts: [exprOf(right, lang, depth + 1)], line, ...endOf(node) };
      }
      if (op === '|' || op === '+') return { k: 'merge', parts: [exprOf(left, lang, depth + 1), exprOf(right, lang, depth + 1)], line };
      if (op === '||' || op === '??' || op === 'or') return { k: 'pick', parts: [exprOf(left, lang, depth + 1), exprOf(right, lang, depth + 1)], line };
    }
  }
  if (type === 'boolean_operator') {
    const left = field(node, 'left'), right = field(node, 'right');
    if (left && right) return { k: 'pick', parts: [exprOf(left, lang, depth + 1), exprOf(right, lang, depth + 1)], line };
  }
  if (type === 'conditional_expression' || type === 'ternary_expression') {
    const kids = type === 'ternary_expression' ? [field(node, 'consequence'), field(node, 'alternative')] : [node.namedChildren[0], node.namedChildren[2]];
    return { k: 'pick', parts: kids.filter(Boolean).map(kid => exprOf(kid as Node, lang, depth + 1)), line };
  }
  if (type === 'dictionary' || type === 'object') {
    const entries: { key: string; value: Expr }[] = [], spread: Expr[] = [];
    for (const child of node.namedChildren) {
      if (child.type === 'pair') {
        const key = field(child, 'key'), value = field(child, 'value');
        if (key && value && entries.length < FLOW_LIMITS.entries) entries.push({ key: STRING.has(key.type) ? textOf(key, lang) : key.text, value: exprOf(value, lang, depth + 1) });
      } else if (child.type === 'shorthand_property_identifier') entries.push({ key: child.text, value: { k: 'ref', name: child.text, line: lineOf(child) } });
      else if (child.type === 'dictionary_splat' || child.type === 'spread_element') { const inner = child.namedChildren[0]; if (inner) spread.push(exprOf(inner, lang, depth + 1)); }
    }
    return { k: 'dict', entries, spread, line };
  }
  if (type === 'list' || type === 'tuple' || type === 'array' || type === 'set') {
    const items: Expr[] = [];
    for (const child of node.namedChildren.slice(0, FLOW_LIMITS.items)) {
      if (child.type === 'list_splat' || child.type === 'spread_element') { const inner = child.namedChildren[0]; if (inner) items.push({ k: 'each', of: exprOf(inner, lang, depth + 1), line: lineOf(child) }); }
      else items.push(exprOf(child, lang, depth + 1));
    }
    return { k: 'list', items, line };
  }
  // {k: v for k, v in d.items() if k not in {…}}: d, without the keys it leaves out.
  if (type === 'dictionary_comprehension') {
    const body = field(node, 'body') || node.namedChildren[0];
    const loop = node.namedChildren.find(child => child.type === 'for_in_clause');
    const over = loop && field(loop, 'right');
    const names = (loop && field(loop, 'left')?.namedChildren.map(one => one.text)) || [];
    const key = body && field(body, 'key'), value = body && field(body, 'value');
    if (over && names.length === 2 && key?.text === names[0] && value?.text === names[1]) {
      const guard = node.namedChildren.find(child => child.type === 'if_clause');
      const left = guard && /\bnot\s+in\b/.test(guard.text) ? [...guard.text.matchAll(/["']([^"']+)["']/g)].map(found => found[1] as string) : [];
      const of = exprOf(over, lang, depth + 1);
      return left.length ? { k: 'omit', of, keys: left, line } : of;
    }
  }
  if (type === 'list_comprehension' || type === 'generator_expression' || type === 'set_comprehension') {
    const body = field(node, 'body') || node.namedChildren[0];
    const loop = node.namedChildren.find(child => child.type === 'for_in_clause');
    const over = loop && field(loop, 'right');
    // [p for p in parts]: just each of parts; [f(x) for x in xs]: each of xs, made into f(x).
    const same = body && loop && body.type === 'identifier' && field(loop, 'left')?.text === body.text;
    return { k: 'list', items: body ? [over ? { k: 'each', of: exprOf(over, lang, depth + 1), line } : exprOf(body, lang, depth + 1), ...(over && !same ? [exprOf(body as Node, lang, depth + 1)] : [])] : [], line };
  }
  if (type === 'call' || type === 'call_expression' || type === 'new_expression') {
    const callee = calleeOf(node);
    const args: Expr[] = [], kw: Record<string, Expr> = {};
    const given = field(node, 'arguments');
    // f(x for x in xs): the generator is the one argument.
    const list = given?.type === 'generator_expression' ? [given] : given?.namedChildren || [];
    // A few given in order; named ones up to as many as a dict keeps (a context built with 30 fields).
    for (const arg of list) {
      if (arg.type === 'keyword_argument') { const name = field(arg, 'name')?.text, value = field(arg, 'value'); if (name && value && Object.keys(kw).length < FLOW_LIMITS.entries) kw[name] = exprOf(value, lang, depth + 1); }
      else if (args.length >= FLOW_LIMITS.args || arg.type === 'comment') continue;
      else if (arg.type === 'list_splat' || arg.type === 'dictionary_splat' || arg.type === 'spread_element') { const inner = arg.namedChildren[0]; if (inner) args.push({ k: 'each', of: exprOf(inner, lang, depth + 1), line: lineOf(arg) }); }
      else args.push(exprOf(arg, lang, depth + 1));
    }
    // "…".format(x), "\n".join(parts), [...].join("\n"): text made of those values.
    const fn = field(node, 'function');
    const object = fn && (field(fn, 'object') || null);
    const method = fn && (field(fn, 'attribute') || field(fn, 'property'))?.text;
    if (object && method && STRING.has(object.type) && method === 'format') return { k: 'text', text: clip(textOf(object, lang), FLOW_LIMITS.text), parts: [...args, ...Object.values(kw)], line, ...endOf(object) };
    // A separator joining parts says nothing itself: the text is its parts.
    if (object && method === 'join' && STRING.has(object.type)) return { k: 'text', text: '', parts: [...args], line };
    // [...].join("\n") in JS: the parts are the array's.
    const separator = given?.type === 'generator_expression' ? undefined : given?.namedChildren[0];
    if (object && method === 'join' && separator && STRING.has(separator.type)) return { k: 'text', text: '', parts: [exprOf(object, lang, depth + 1)], line };
    // A method's object, so x.get(k, d) and x.strip() can be followed to x.
    return { k: 'call', callee, args, kw, line, ...(object ? { object: exprOf(object, lang, depth + 1) } : {}) };
  }
  // return rows, names: the values handed back together.
  const items = type === 'expression_list' ? { items: node.namedChildren.slice(0, 6).map(child => exprOf(child, lang, depth + 1)) } : {};
  // Anything else: its code, and the names it uses.
  const parts: Expr[] = [];
  const names = (one: Node) => {
    if (parts.length >= 6 || SCOPE_END.has(one.type)) return;
    if (one.type === 'identifier') { parts.push({ k: 'ref', name: one.text, line: lineOf(one) }); return; }
    for (const child of one.namedChildren) names(child);
  };
  names(node);
  return { k: 'other', code: clip(flat(node.text), FLOW_LIMITS.code), parts, line, ...items };
}

// What each parameter with a default is set to when a caller leaves it out (path=PROFILE_FILE,
// { path = PROFILE_FILE }).
function paramDefaults(node: Node | null, lang: 'py' | 'js'): Record<string, Expr> | undefined {
  if (!node) return undefined;
  const out: Record<string, Expr> = {};
  for (const child of node.namedChildren) {
    const pair = ['default_parameter', 'typed_default_parameter'].includes(child.type) ? [field(child, 'name'), field(child, 'value')]
      : child.type === 'assignment_pattern' ? [field(child, 'left'), field(child, 'right')]
      : child.type === 'optional_parameter' ? [field(child, 'pattern'), field(child, 'value')] : [];
    const [name, value] = pair;
    if (name?.type === 'identifier' && value) out[name.text] = exprOf(value, lang);
  }
  return Object.keys(out).length ? out : undefined;
}

// A parameter's name, for every shape of parameter.
function paramNames(node: Node | null): string[] {
  if (!node) return [];
  const out: string[] = [];
  for (const child of node.namedChildren) {
    if (child.type === 'identifier') out.push(child.text);
    else if (['typed_parameter', 'list_splat_pattern', 'dictionary_splat_pattern'].includes(child.type)) { const name = child.namedChildren.find(one => one.type === 'identifier'); if (name) out.push(name.text); }
    else if (['default_parameter', 'typed_default_parameter'].includes(child.type)) { const name = field(child, 'name'); if (name) out.push(name.text); }
    else if (['required_parameter', 'optional_parameter'].includes(child.type)) {
      const pattern = field(child, 'pattern');
      if (pattern?.type === 'identifier') out.push(pattern.text);
      else if (pattern) out.push(...paramNames(pattern));
    } else if (child.type === 'assignment_pattern') { const left = field(child, 'left'); if (left?.type === 'identifier') out.push(left.text); }
    else if (child.type === 'object_pattern' || child.type === 'array_pattern') out.push(...paramNames(child));
    else if (child.type === 'shorthand_property_identifier_pattern') out.push(child.text);
    else if (child.type === 'pair_pattern') { const value = field(child, 'value'); if (value?.type === 'identifier') out.push(value.text); }
    else if (child.type === 'rest_pattern') { const name = child.namedChildren[0]; if (name?.type === 'identifier') out.push(name.text); }
  }
  return out;
}

// The names a statement assigns, with their values; a target that is x["k"] or x.k adds to x.
function assignsOf(target: Node, value: Node, lang: 'py' | 'js', add: boolean): Assign[] {
  const line = lineOf(target);
  if (target.type === 'identifier') return [{ name: target.text, line, expr: exprOf(value, lang), ...(add ? { add: true as const } : {}) }];
  if (target.type === 'subscript' || target.type === 'subscript_expression' || target.type === 'attribute' || target.type === 'member_expression') {
    const object = field(target, 'value') || field(target, 'object');
    const key = field(target, 'subscript') || field(target, 'index') || field(target, 'attribute') || field(target, 'property');
    if (object?.type === 'identifier' && key && !/^(self|this|cls)$/.test(object.text)) return [{ name: object.text, line, expr: { k: 'dict', entries: [{ key: STRING.has(key.type) ? textOf(key, lang) : key.text, value: exprOf(value, lang) }], spread: [], line }, add: true }];
    // self.x = … / this.x = …: an attribute of the object, by its dotted name.
    if (object && key && /^(self|this)$/.test(object.text)) return [{ name: `${object.text}.${key.text}`, line, expr: exprOf(value, lang), ...(add ? { add: true as const } : {}) }];
  }
  if (target.type === 'pattern_list' || target.type === 'tuple_pattern' || target.type === 'array_pattern' || target.type === 'object_pattern') {
    // head, *rest = …  /  [first, ...rest] = …: the starred name too.
    const names = target.namedChildren.flatMap(one => (one.type === 'identifier' || one.type === 'shorthand_property_identifier_pattern' ? [one.text] : ['list_splat_pattern', 'rest_pattern'].includes(one.type) ? one.namedChildren.filter(inner => inner.type === 'identifier').map(inner => inner.text) : []));
    // rows, names = load(…): which of them each name is (not past a starred one, nor by an object's keys).
    const placed = target.type !== 'object_pattern' && target.namedChildren.every(one => one.type === 'identifier');
    return names.map((name, nth) => ({ name, line, expr: { k: 'other', code: clip(flat(value.text), FLOW_LIMITS.code), parts: [exprOf(value, lang)], line, ...(placed ? { nth } : {}) } }));
  }
  return [];
}

// Calls that add to a name: x.update(y), x.append(y), x.extend(y), x.push(y), Object.assign(x, y).
const ADDS = /^(update|append|extend|push|unshift|add|insert|setdefault)$/;
function addsOf(call: Node, lang: 'py' | 'js'): Assign[] {
  const fn = field(call, 'function');
  const args = (field(call, 'arguments')?.namedChildren || []).filter(arg => arg.type !== 'comment');
  if (!fn) return [];
  if (fn.text.replace(/\s+/g, '') === 'Object.assign' && args[0]?.type === 'identifier' && args[1]) return [{ name: args[0].text, line: lineOf(call), expr: { k: 'merge', parts: args.slice(1).map(arg => exprOf(arg, lang)), line: lineOf(call) }, add: true }];
  const object = field(fn, 'object'), method = (field(fn, 'attribute') || field(fn, 'property'))?.text || '';
  if (object?.type === 'identifier' && ADDS.test(method) && args.length) {
    const value = args[args.length - 1] as Node;
    return [{ name: object.text, line: lineOf(call), expr: method === 'update' || method === 'setdefault' || method === 'extend' ? exprOf(value, lang) : { k: 'list', items: [exprOf(value, lang)], line: lineOf(call) }, add: true }];
  }
  return [];
}

/** Every function's flow in a file, by the line its definition starts on. */
// name == "word", "word" == name, name === 'word', name is "word": the name and its word.
const GUARD = /^\(?\s*(?:([A-Za-z_$][\w$]*)\s*(?:===?|\bis\b)\s*(['"])([^'"\n\\]{1,60})\2|(['"])([^'"\n\\]{1,60})\4\s*===?\s*([A-Za-z_$][\w$]*))\s*\)?$/;
function guardOf(condition: Node, block: Node): Guard | undefined {
  const match = GUARD.exec(condition.text.trim());
  if (!match) return undefined;
  const name = match[1] ?? match[6];
  const value = match[3] ?? match[5];
  return name && value !== undefined ? { name, value, line: lineOf(block), end: block.endPosition.row + 1 } : undefined;
}

export function flowsIn(root: Node, lang: 'py' | 'js'): FnFlow[] {
  const out: FnFlow[] = [];
  const visitFn = (fn: Node) => {
    const body = field(fn, 'body');
    const flow: FnFlow = { line: lineOf(fn), end: fn.endPosition.row + 1, params: paramNames(field(fn, 'parameters') || field(fn, 'parameter')), assigns: [], returns: [], calls: [] };
    if (field(fn, 'parameter')?.type === 'identifier' && !flow.params.length) flow.params.push((field(fn, 'parameter') as Node).text);
    const defaults = paramDefaults(field(fn, 'parameters'), lang);
    if (defaults) flow.defaults = defaults;
    // An arrow function that is one expression returns it.
    if (body && fn.type === 'arrow_function' && body.type !== 'statement_block') flow.returns.push(exprOf(body, lang));
    if (body && fn.type === 'lambda') flow.returns.push(exprOf(body, lang));
    const visit = (node: Node) => {
      for (const child of node.namedChildren) {
        if (FUNCTION.has(child.type)) { visitFn(child); continue; }
        if (SCOPE_END.has(child.type)) { visit(child); continue; }
        const type = child.type;
        if ((type === 'assignment' || type === 'assignment_expression') && field(child, 'left') && field(child, 'right')) flow.assigns.push(...assignsOf(field(child, 'left') as Node, field(child, 'right') as Node, lang, false));
        else if ((type === 'augmented_assignment' || type === 'augmented_assignment_expression') && field(child, 'left') && field(child, 'right')) flow.assigns.push(...assignsOf(field(child, 'left') as Node, field(child, 'right') as Node, lang, true));
        else if (type === 'variable_declarator' && field(child, 'name') && field(child, 'value')) flow.assigns.push(...assignsOf(field(child, 'name') as Node, field(child, 'value') as Node, lang, false));
        else if (type === 'return_statement') { const value = child.namedChildren[0]; if (value && flow.returns.length < FLOW_LIMITS.returns) flow.returns.push(exprOf(value, lang)); }
        else if ((type === 'for_statement' || type === 'for_in_statement') && field(child, 'left') && field(child, 'right')) {
          const left = field(child, 'left') as Node, right = field(child, 'right') as Node;
          const name = left.type === 'identifier' ? left.text : left.namedChildren.find(one => one.type === 'identifier')?.text;
          if (name) flow.assigns.push({ name, line: lineOf(left), expr: { k: 'each', of: exprOf(right, lang), line: lineOf(right) } });
          const others = left.type === 'identifier' ? [] : left.namedChildren.filter(one => one.type === 'identifier' && one.text !== name);
          if (others.length && (flow.loops ??= []).length < FLOW_LIMITS.items) flow.loops.push(...others.map(one => ({ name: one.text, line: lineOf(left), expr: { k: 'each' as const, of: exprOf(right, lang), line: lineOf(right) } })));
        } else if (type === 'as_pattern') {
          const value = child.namedChildren[0], alias = field(child, 'alias') || child.namedChildren[1];
          const name = alias?.type === 'identifier' ? alias.text : alias?.namedChildren.find(one => one.type === 'identifier')?.text;
          if (value && name) flow.assigns.push({ name, line: lineOf(child), expr: exprOf(value, lang) });
        }
        // if name == "word": the block below it runs only with that word.
        if ((type === 'if_statement' || type === 'elif_clause') && field(child, 'condition') && field(child, 'consequence')) {
          const guard = guardOf(field(child, 'condition') as Node, field(child, 'consequence') as Node);
          if (guard && (flow.guards ??= []).length < 40) flow.guards.push(guard);
        }
        if (type === 'call' || type === 'call_expression') {
          flow.assigns.push(...addsOf(child, lang));
          if ((field(child, 'arguments')?.namedChildren.length || 0) > 0 && flow.calls.length < FLOW_LIMITS.calls) flow.calls.push(exprOf(child, lang));
        }
        visit(child);
      }
    };
    if (body) visit(body);
    flow.assigns = flow.assigns.slice(0, FLOW_LIMITS.assigns);
    out.push(flow);
  };
  const top = (node: Node) => {
    for (const child of node.namedChildren) {
      if (FUNCTION.has(child.type)) visitFn(child);
      else top(child);
    }
  };
  top(root);
  return out.sort((a, b) => a.line - b.line);
}

/** The values a file sets at its top level (const SYSTEM = "…", RULES = load(…)): a module's constants. */
export function constsIn(root: Node, lang: 'py' | 'js'): Assign[] {
  const out: Assign[] = [];
  const visit = (node: Node) => {
    for (const child of node.namedChildren) {
      if (SCOPE_END.has(child.type) || out.length >= FLOW_LIMITS.assigns) continue;
      if (child.type === 'variable_declarator' && field(child, 'name') && field(child, 'value') && !FUNCTION.has((field(child, 'value') as Node).type)) out.push(...assignsOf(field(child, 'name') as Node, field(child, 'value') as Node, lang, false));
      else if (child.type === 'assignment' && field(child, 'left') && field(child, 'right')) out.push(...assignsOf(field(child, 'left') as Node, field(child, 'right') as Node, lang, false));
      else if (['expression_statement', 'lexical_declaration', 'variable_declaration', 'export_statement', 'decorated_definition'].includes(child.type)) visit(child);
    }
  };
  visit(root);
  return out;
}
