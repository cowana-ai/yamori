// What logic each function holds, read from the code with no AI: where it asks an AI model,
// where it uses an ML model, and the decisions it takes by itself: a choice between outcomes,
// a table it picks from, a limit, a check that rejects with a message, a retry, work run in
// parallel. Functions are joined by the calls between them, so each one also knows the logic
// it reaches (draft_all reaches the AI call in draft_part). Plain guards (x is None,
// isinstance, a missing value with no message) are not decisions: they would drown the rest.
import crypto from 'node:crypto';
import { type Assign, constsIn, type FnFlow, flowsIn } from './flows.ts';
import type { MlModel } from './ml-models.ts';
import type { AiSite } from './wiring.ts';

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
type Tree = { rootNode: Node; delete?: () => void };
type Def = { name: string; kind: string; line: number; start?: number; end?: number };

export type DecisionKind = 'choice' | 'table' | 'limit' | 'check' | 'retry' | 'parallel';
// known: what the file itself says a name in the condition stands for (MAX_TEXT is 4000).
export type Decision = { kind: DecisionKind; line: number; end: number; text: string; cases?: { when: string; outcome: string }[]; known?: { name: string; value: string }[] };
export type FnCall = { key: string; line: number; inner?: true };
export type FnLogic = {
  key: string;
  file: string;
  symbol: string;
  line: number;
  end: number;
  part?: string;
  doc?: string;
  ai?: { id: string; line: number }[];
  ml?: { id: string; line: number; what: 'built' | 'weights' | 'trained' | 'used' }[];
  rules?: Decision[];
  calls?: FnCall[];
  writes?: { pattern: string; line: number }[];
  reads?: { pattern: string; line: number }[];
  // What it reaches through its calls, four calls deep: AI calls, ML models, decisions.
  reach?: { ai: string[]; ml: string[]; rules: number };
  // The functions whose results it hands back (return f(…), or out = f(…) … return out / g(out)).
  returns?: string[];
};
export type LogicInput = {
  texts: Map<string, string>;
  defsOf: (file: string) => Def[];
  ownerOf: (file: string) => string | undefined;
  importsFrom: (file: string) => string[];
  parse: (file: string, text: string) => Promise<Tree | undefined>;
  ai: AiSite[];
  ml: MlModel[];
  accesses?: Map<string, { mode: 'read' | 'write'; pattern: string; line: number }[]>;
  // A file's entry kept between runs by its text: its decisions and calls, found once.
  memoOf?: (file: string, text: string) => { logic?: unknown } | undefined;
  // Filled for lineage (lineage.ts): every function (kept or not), its calls before they are
  // narrowed to kept functions, and how it builds its values (flows.ts).
  collect?: { fns: Map<string, FnLogic>; calls: Map<string, FnCall[]>; flows: Map<string, FnFlow>; consts?: Map<string, Assign[]>; imports?: Map<string, string[]> };
};

export const LOGIC_LIMITS = { rulesPerFn: 14, depth: 4, reachFns: 80, text: 160 };
const aiIdOf = (site: { file: string; line: number; symbol?: string }) => crypto.createHash('sha1').update(`${site.file}:${site.line}:${site.symbol ?? ''}`).digest('hex').slice(0, 12);
export const fnKey = (file: string, symbol: string, line: number) => `${file}#${symbol}@${line}`;

// --- words for code ------------------------------------------------------------------------
const field = (node: Node | null | undefined, name: string) => node?.childForFieldName(name) ?? null;
const lineOf = (node: Node) => node.startPosition.row + 1;
const endOf = (node: Node) => node.endPosition.row + 1;
const clip = (text: string, max = LOGIC_LIMITS.text) => (text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text);
// max_words → max words; wordBudget → word budget; _LEAD_NOTE → lead note.
export const nameWords = (name: string) =>
  name
    .replace(/^_+|_+$/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
const HOLDERS = new Set(['self', 'this', 'cls', 'ctx', 'context', 'state', 'props', 'opts', 'options', 'config', 'cfg', 'settings', 'args', 'kwargs', 'params', 'env']);
const code = (node: Node, max = 70) => '`' + clip(node.text.replace(/\s+/g, ' ').trim(), max) + '`';

// A string literal's text ([name] where a value is filled in), or undefined when it is not one.
export function stringValue(node: Node | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'concatenated_string') {
    const parts = node.namedChildren.map(stringValue);
    return parts.every(part => part !== undefined) ? parts.join('') : undefined;
  }
  if (node.type === 'string' || node.type === 'template_string') {
    if (!node.namedChildren.length) return node.text.replace(/^[rRbBuUfF]*("""|'''|"|'|`)/, '').replace(/("""|'''|"|'|`)$/, '');
    return node.namedChildren
      .map(child => {
        if (/^(string_content|string_fragment|escape_sequence)$/.test(child.type)) return child.text;
        if (child.type === 'interpolation' || child.type === 'template_substitution') {
          const inner = child.namedChildren.find(item => item.type !== 'format_specifier' && item.type !== 'type_conversion');
          return '[' + (inner && /^(identifier|attribute|member_expression)$/.test(inner.type) ? nameWords(inner.text.split('.').at(-1) || '') : 'value') + ']';
        }
        return '';
      })
      .join('');
  }
  return undefined;
}

const OPERATORS: Record<string, string> = {
  '==': 'is', '===': 'is', '!=': 'is not', '!==': 'is not', '>': 'is over', '>=': 'is at least', '<': 'is under', '<=': 'is at most',
  in: 'is one of', 'not in': 'is not one of', is: 'is', 'is not': 'is not', and: 'and', or: 'or', '&&': 'and', '||': 'or', '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by', '%': 'modulo',
};
const operatorOf = (node: Node) => {
  const op = field(node, 'operator');
  if (op) return op.text;
  return node.children.filter(child => child.isNamed === false).map(child => child.type).join(' ');
};

// Plain words for a short expression, or undefined when it is too much to say.
export function say(node: Node | null | undefined, depth = 0): string | undefined {
  if (!node || depth > 4) return undefined;
  const t = node.type;
  if (t === 'parenthesized_expression') return say(node.namedChildren[0], depth);
  if (t === 'identifier' || t === 'property_identifier' || t === 'shorthand_property_identifier') return nameWords(node.text);
  if (t === 'attribute' || t === 'member_expression') {
    const parts = node.text.replace(/\?\./g, '.').split('.').filter(part => !HOLDERS.has(part));
    return parts.length && parts.every(part => /^\w+$/.test(part)) ? nameWords(parts.slice(-2).join('_')) : undefined;
  }
  if (/^(integer|float|number)$/.test(t)) return node.text;
  if (t === 'true' || t === 'false') return t;
  if (t === 'none' || t === 'null' || t === 'undefined') return 'nothing';
  if (t === 'string' || t === 'template_string' || t === 'concatenated_string') {
    const value = stringValue(node);
    return value !== undefined && value.length <= 48 ? (value ? `"${value}"` : 'empty') : undefined;
  }
  if (t === 'not_operator') { const inner = say(field(node, 'argument') || node.namedChildren[0], depth + 1); return inner ? 'not ' + inner : undefined; }
  if (t === 'unary_expression' && operatorOf(node) === '!') { const inner = say(field(node, 'argument'), depth + 1); return inner ? 'not ' + inner : undefined; }
  if (t === 'comparison_operator' || t === 'binary_expression' || t === 'boolean_operator' || t === 'binary_operator') {
    const [left, right] = t !== 'comparison_operator' ? [field(node, 'left') || node.namedChildren[0], field(node, 'right') || node.namedChildren[1]] : node.namedChildren;
    const words = OPERATORS[operatorOf(node).replace(/\s+/g, ' ').trim()];
    const a = say(left, depth + 1), b = say(right, depth + 1);
    return words && a && b ? `${a} ${words} ${b}` : undefined;
  }
  if (t === 'call' || t === 'call_expression') {
    const fn = field(node, 'function'), args = (field(node, 'arguments')?.namedChildren || []).filter(arg => arg.type !== 'comment');
    const name = fn?.text.split('.').at(-1) || '';
    if (name === 'len' && args[0]) { const inner = say(args[0], depth + 1); return inner ? 'the number of ' + inner : undefined; }
    if (name === 'range' && args.length && args.length <= 2) { const inner = say(args.at(-1), depth + 1); return inner ? inner + ' times' : undefined; }
    // x.strip() → strip of x; is_spam(msg) → is spam of msg.
    const holder = fn && (fn.type === 'attribute' || fn.type === 'member_expression') ? field(fn, 'object') || fn.namedChildren[0] : undefined;
    if (/^\w+$/.test(name) && !args.length && holder) { const inner = say(holder, depth + 1); return inner ? nameWords(name) + ' of ' + inner : undefined; }
    if (/^\w+$/.test(name) && args.length <= 1) { const inner = args[0] ? say(args[0], depth + 1) : ''; return inner === undefined ? undefined : nameWords(name) + (inner ? ' of ' + inner : ''); }
    return undefined;
  }
  if (t === 'subscript' || t === 'subscript_expression') {
    const value = say(field(node, 'value') || field(node, 'object') || node.namedChildren[0], depth + 1);
    const index = say(field(node, 'subscript') || field(node, 'index') || node.namedChildren[1], depth + 1);
    return value && index ? `${value} ${index}` : undefined;
  }
  if (t === 'list' || t === 'tuple' || t === 'array' || t === 'set') {
    const items = node.namedChildren.map(item => say(item, depth + 1));
    return items.length <= 5 && items.every(Boolean) ? items.join(', ') : undefined;
  }
  return undefined;
}
const sayOr = (node: Node | null | undefined) => (node ? say(node) || code(node) : '');

// --- what counts ---------------------------------------------------------------------------
const GUARD_CALLS = /^(isinstance|hasattr|callable|getattr|issubclass|type|Array\.isArray|Number\.isFinite|Number\.isNaN|Object\.hasOwn|isNaN|exists|is_file|is_dir|isFile|isDirectory|existsSync)$/;
// A guard: truthiness, nothing, a type or presence test. Never a decision on its own.
function guardOnly(node: Node | null | undefined): boolean {
  if (!node) return true;
  const t = node.type;
  if (t === 'parenthesized_expression') return guardOnly(node.namedChildren[0]);
  if (/^(identifier|attribute|member_expression|subscript|subscript_expression|true|false|none|null|undefined)$/.test(t)) return true;
  if (t === 'not_operator') return guardOnly(field(node, 'argument') || node.namedChildren[0]);
  if (t === 'unary_expression') return guardOnly(field(node, 'argument'));
  if (t === 'boolean_operator' || (t === 'binary_expression' && /^(&&|\|\|)$/.test(operatorOf(node)))) return guardOnly(field(node, 'left')) && guardOnly(field(node, 'right'));
  if (t === 'call' || t === 'call_expression') {
    const fn = field(node, 'function')?.text || '';
    const name = fn.split('.').at(-1) || '';
    const args = (field(node, 'arguments')?.namedChildren || []).filter(arg => arg.type !== 'comment');
    // A predicate the code names (is_spam(x), shouldRetry(e)) is a decision; asking a text or
    // a path about itself (x.strip(), path.exists(), line.startswith("#")) is not.
    if (/^(is|has|should|can|needs?|must|allow|accepts?)[A-Z_]/.test(name) && !BUILT_IN_PREDICATE.test(name)) return false;
    return GUARD_CALLS.test(fn) || GUARD_CALLS.test(name) || GUARD_METHODS.test(name) || (fn.includes('.') && !args.length);
  }
  if (t === 'comparison_operator' || t === 'binary_expression') {
    const op = operatorOf(node).replace(/\s+/g, ' ').trim();
    const [left, right] = t === 'binary_expression' ? [field(node, 'left'), field(node, 'right')] : node.namedChildren;
    if (/^(is|is not)$/.test(op) && (right?.type === 'none' || left?.type === 'none')) return true;
    if (/^(===|!==|==|!=)$/.test(op) && [left, right].some(side => side && /^(null|undefined|none)$/.test(side.type))) return true;
    if (/^(===|!==|==|!=)$/.test(op) && [left, right].some(side => side?.type === 'unary_expression' && /^typeof/.test(side.text))) return true;
    if (op === 'instanceof') return true;
    if (/__name__|TYPE_CHECKING|sys\.platform|os\.name|process\.platform/.test(node.text)) return true;
  }
  if (/__name__|TYPE_CHECKING/.test(node.text)) return true;
  return false;
}
const GUARD_METHODS = /^(strip|lstrip|rstrip|trim|startswith|endswith|startsWith|endsWith|isdigit|isalpha|isalnum|isspace|isupper|islower|isnumeric|match|search|fullmatch|test|includes|has|hasOwnProperty|get|exists|is_file|is_dir|is_absolute|any|all|some|every|find|findall|count|keys|values|items|lower|upper)$/;
// Inside markup (JSX): what to show, not what the program decides. Up from a node, markup comes
// before the function or module that holds it.
const MARKUP = /^jsx_/;
const MARKUP_ENDS = /function_definition|function_declaration|method_definition|program|module/;
const inMarkup = (node: Node) => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (MARKUP.test(parent.type)) return true;
    if (MARKUP_ENDS.test(parent.type)) return false;
  }
  return false;
};
// Every node under root with whether it is inside markup, worked out on the way down (one look
// up from root only), not by climbing from each node.
function* walkMarked(root: Node): Generator<[Node, boolean]> {
  const stack: [Node, boolean][] = [[root, inMarkup(root)]];
  while (stack.length) {
    const [next, marked] = stack.pop() as [Node, boolean];
    yield [next, marked];
    const below = MARKUP.test(next.type) ? true : MARKUP_ENDS.test(next.type) ? false : marked;
    for (let i = next.namedChildren.length - 1; i >= 0; i--) stack.push([next.namedChildren[i] as Node, below]);
  }
}
// A condition that decides on a value: a comparison with something other than nothing, a type or
// emptiness (stage == "visuals", score >= 0.8, kind in KINDS), or a predicate the code names.
function decisive(node: Node | null | undefined): boolean {
  if (!node || guardOnly(node)) return false;
  for (const inner of walk(node)) {
    if (inner.type === 'comparison_operator' || inner.type === 'binary_expression') {
      const op = operatorOf(inner).replace(/\s+/g, ' ').trim();
      if (!/^(==|===|!=|!==|<|<=|>|>=|in|not in)$/.test(op)) continue;
      const [left, right] = inner.type === 'binary_expression' ? [field(inner, 'left'), field(inner, 'right')] : inner.namedChildren;
      if (!guardOnly(inner) && !(/^(<|<=|>|>=|==|===|!=|!==)$/.test(op) && [left, right].some(side => side && /^-?[01]$/.test(side.text)))) return true;
    }
    const callee = inner.type === 'call' || inner.type === 'call_expression' ? field(inner, 'function')?.text.split('.').at(-1) || '' : '';
    if (callee && /^(is|has|should|can|needs?|must|allow|accepts?)[A-Z_]/.test(callee) && !BUILT_IN_PREDICATE.test(callee)) return true;
  }
  return false;
}
// Questions a language or a path answers about itself, not predicates the project names.
const BUILT_IN_PREDICATE = /^(is_?(file|dir|directory|absolute|integer|array|finite|nan|empty|none|alpha|digit|numeric|space|upper|lower|title|ascii|identifier|symlink|mount|safe_?integer|buffer|frozen|sealed|extensible)|isEmpty|has_?(attr|own|key)|hasOwnProperty|hasAttribute)$/i;
const TRIVIAL = /^(stops here|returns nothing|returns true|returns false|does nothing|returns empty|returns 0|skips this one)$/;
const LIMIT_NAME = /max|min|limit|budget|threshold|ceiling|floor|cap\b|allowed|words|tokens|rounds|retries|attempts|timeout|size|length|count|score|confidence|ratio|percent|tolerance|slack|top_?k|temperature|quota|deadline|age|days|hours/i;
// A comparison against a number (not 0 or 1) or a named limit (MAX_WORDS, settings.max_words).
function limitLike(node: Node | null | undefined): boolean {
  if (!node) return false;
  const t = node.type;
  if (t === 'comparison_operator' || t === 'binary_expression') {
    const op = operatorOf(node).replace(/\s+/g, ' ').trim();
    const [left, right] = t === 'binary_expression' ? [field(node, 'left'), field(node, 'right')] : node.namedChildren;
    if (/^(>|>=|<|<=)$/.test(op)) {
      const sides = [left, right].filter(Boolean) as Node[];
      // Against 0 or 1 it is emptiness or a first time, not a limit (len(x) > 0, i < 1).
      if (sides.some(side => /^-?[01](\.0)?$/.test(side.text))) return false;
      if (sides.some(side => /^(integer|float|number)$/.test(side.type))) return true;
      if (sides.some(side => /^(identifier|attribute|member_expression)$/.test(side.type) && (/^[A-Z][A-Z0-9_]{2,}$/.test(side.text.split('.').at(-1) || '') || LIMIT_NAME.test(side.text.split('.').at(-1) || '') || /\b(settings|config|cfg|limits|opts)\b/.test(side.text)))) return true;
      if (sides.some(side => /^(call|call_expression|binary_expression|binary_operator)$/.test(side.type) && LIMIT_NAME.test(side.text))) return true;
    }
    if (/^(and|or|&&|\|\|)$/.test(op)) return limitLike(left) || limitLike(right);
  }
  if (t === 'boolean_operator') return limitLike(field(node, 'left')) || limitLike(field(node, 'right'));
  if (t === 'parenthesized_expression' || t === 'not_operator') return limitLike(node.namedChildren[0]);
  return false;
}

const statementsOf = (block: Node | null | undefined): Node[] => {
  if (!block) return [];
  if (block.type === 'block' || block.type === 'statement_block' || block.type === 'switch_body') return block.namedChildren.filter(child => child.type !== 'comment');
  return [block];
};
// The first thing a branch does, in words.
function outcomeOf(body: Node | null | undefined): string {
  const stmts = statementsOf(body).filter(stmt => !(stmt.type === 'expression_statement' && /^(string|comment)$/.test(stmt.namedChildren[0]?.type || '')) && stmt.type !== 'pass_statement');
  const last = stmts.at(-1);
  // A branch that ends by returning or stopping: that is its outcome.
  const first = last && /^(return_statement|raise_statement|throw_statement)$/.test(last.type) ? last : stmts[0];
  if (!first) return 'does nothing';
  return stmtWords(first);
}
function stmtWords(stmt: Node): string {
  const t = stmt.type;
  if (t === 'return_statement') {
    const value = stmt.namedChildren[0];
    if (!value) return 'stops here';
    if (value.type === 'lambda' || value.type === 'arrow_function') {
      const call = [...walk(value)].find(node => node.type === 'call' || node.type === 'call_expression');
      const name = call && field(call, 'function')?.text.split('.').at(-1);
      return name ? 'uses ' + name : 'returns a function';
    }
    if (value.type === 'call' || value.type === 'call_expression') return 'returns ' + (say(value) || (field(value, 'function')?.text.split('.').at(-1) || 'a call') + '(…)');
    return 'returns ' + sayOr(value);
  }
  if (t === 'raise_statement' || t === 'throw_statement') {
    const message = messageOf(stmt);
    return message ? `stops with "${clip(message, 90)}"` : 'stops with ' + clip(((stmt.namedChildren[0]?.text || 'an error').split('(')[0] || '').replace(/^new\s+/, ''), 40);
  }
  if (t === 'continue_statement') return 'skips this one';
  if (t === 'break_statement') return 'stops the loop';
  const expression = t === 'expression_statement' ? stmt.namedChildren[0] : stmt;
  if (expression && (expression.type === 'assignment' || expression.type === 'augmented_assignment' || expression.type === 'assignment_expression')) {
    const left = field(expression, 'left'), right = field(expression, 'right');
    return 'sets ' + (say(left) || code(left as Node, 30)) + ' to ' + sayOr(right);
  }
  if (t === 'lexical_declaration' || t === 'variable_declaration') {
    const declarator = stmt.namedChildren.find(child => child.type === 'variable_declarator');
    return declarator ? 'sets ' + nameWords(field(declarator, 'name')?.text || '') + ' to ' + sayOr(field(declarator, 'value')) : code(stmt, 60);
  }
  if (expression && (expression.type === 'call' || expression.type === 'call_expression' || expression.type === 'await' || expression.type === 'await_expression')) {
    const call = expression.type.startsWith('await') ? expression.namedChildren[0] : expression;
    return 'calls ' + (field(call, 'function')?.text.split('.').at(-1) || clip(call?.text || '', 30));
  }
  return code(stmt, 60);
}
// The message a raise, throw or error list carries.
function messageOf(node: Node): string | undefined {
  for (const inner of walk(node)) {
    const value = stringValue(inner);
    if (value && value.trim().length >= 6 && /\s/.test(value.trim())) return value.trim();
  }
  return undefined;
}
// Tree-sitter hands back a new object on every visit: nodes are told apart by where they start.
const idOf = (node: Node | null | undefined) => (node ? node.type + ':' + node.startIndex : '');
function* walk(node: Node): Generator<Node> {
  const stack = [node];
  while (stack.length) {
    const next = stack.pop() as Node;
    yield next;
    for (let i = next.namedChildren.length - 1; i >= 0; i--) stack.push(next.namedChildren[i] as Node);
  }
}
const insideHandler = (node: Node) => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'except_clause' || parent.type === 'catch_clause') return true;
    if (/function_definition|function_declaration|method_definition|arrow_function|lambda/.test(parent.type)) return false;
  }
  return false;
};

// Something that does it again: a name ending in retry, retries, repair or backoff
// (complete_with_repair, _send_with_retries, withRetry), never one that only reads about it
// (parse_retry_header, fix_message, retry_if_exception_type).
const RETRY_CALL = /(retry|retries|repair|backoff|retrying)$/i;
const NOT_RETRY = /^(parse|get|read|is|has|should|log|format|on|handle)_?/i;
const RETRY_ARG = /round|retr|attempt|tries|times/i;
const PARALLEL_CALL = /^(ThreadPoolExecutor|ProcessPoolExecutor|asyncio\.gather|gather|Promise\.all|Promise\.allSettled|Promise\.any|multiprocessing\.Pool|Pool|pmap|joblib\.Parallel|Parallel)$/;
const ERRORS_LIST = /error|problem|issue|fail|warning|violation|complaint|reason/i;

// --- the decisions in one file ---------------------------------------------------------------
type Found = Decision & { at: number };
type Table = { pairs: { key: string; value: string }[] };

function tablesOf(root: Node): Map<string, Table> {
  const tables = new Map<string, Table>();
  const literalKey = (node: Node | null) => (node ? (node.type === 'property_identifier' ? node.text : node.type === 'integer' || node.type === 'number' ? node.text : stringValue(node)) : undefined);
  const read = (dict: Node): Table | undefined => {
    if (dict.type !== 'dictionary' && dict.type !== 'object') return undefined;
    const pairs = dict.namedChildren.filter(child => child.type === 'pair');
    if (pairs.length < 2 || pairs.length !== dict.namedChildren.filter(child => child.type !== 'comment').length) return undefined;
    const out: Table['pairs'] = [];
    for (const pair of pairs) {
      const key = literalKey(field(pair, 'key')), value = field(pair, 'value');
      if (key === undefined || !value || key.length > 40) return undefined;
      out.push({ key, value: valueWords(value) });
    }
    return { pairs: out };
  };
  const top = (node: Node) => {
    for (const stmt of node.namedChildren) {
      const inner = stmt.type === 'export_statement' ? stmt.namedChildren[0] : stmt;
      if (!inner) continue;
      if (inner.type === 'expression_statement' && inner.namedChildren[0]?.type === 'assignment') {
        const assign = inner.namedChildren[0], left = field(assign, 'left'), right = field(assign, 'right');
        const table = right && left?.type === 'identifier' ? read(right) : undefined;
        if (table && left) tables.set(left.text, table);
      }
      if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration')
        for (const declarator of inner.namedChildren.filter(child => child.type === 'variable_declarator')) {
          const name = field(declarator, 'name'), value = field(declarator, 'value');
          const table = value && name?.type === 'identifier' ? read(value) : undefined;
          if (table && name) tables.set(name.text, table);
        }
      if (inner.type === 'class_definition') top(field(inner, 'body') || inner);
    }
  };
  top(root);
  (tables as any).read = read;
  return tables;
}
// Names in capitals the top of a file gives one plain value, and never another: MAX_TEXT = 4000, LIMITS = { depth: 4 }.
const CAPITALS = /^[A-Z][A-Z0-9_]{2,}$/;
function constantsOf(root: Node): Map<string, string> {
  const out = new Map<string, string>(), twice = new Set<string>();
  const plain = (node: Node | null): string | undefined => {
    if (!node) return undefined;
    if (/^(integer|float|number)$/.test(node.type)) return /^[\d_.]+$/.test(node.text) ? node.text.replace(/_/g, '') : undefined;
    const text = /string/.test(node.type) ? stringValue(node) : undefined;
    return text && text.length <= 40 && !text.includes('[') ? text : undefined;
  };
  const keep = (name: string, value: Node | null) => {
    const own = plain(value);
    if (out.has(name) || twice.has(name)) { out.delete(name); twice.add(name); } else if (own !== undefined) out.set(name, own); else twice.add(name);
  };
  const read = (name: Node | null, value: Node | null) => {
    if (name?.type !== 'identifier' || !value || !CAPITALS.test(name.text)) return;
    keep(name.text, value);
    const inner = value.type === 'as_expression' || value.type === 'satisfies_expression' ? value.namedChildren[0] : value;
    if (inner?.type === 'object') for (const pair of inner.namedChildren) if (pair.type === 'pair' && field(pair, 'key')?.type === 'property_identifier') keep(name.text + '.' + field(pair, 'key')?.text, field(pair, 'value'));
  };
  for (const child of root.namedChildren) {
    const inner = child.type === 'export_statement' ? field(child, 'declaration') : child.type === 'expression_statement' ? child.namedChildren[0] : child;
    if (inner?.type === 'assignment') read(field(inner, 'left'), field(inner, 'right'));
    if (inner?.type === 'lexical_declaration' && /^const\b/.test(inner.text)) for (const one of inner.namedChildren) if (one.type === 'variable_declarator') read(field(one, 'name'), field(one, 'value'));
  }
  return out;
}
function valueWords(value: Node): string {
  const text = stringValue(value);
  if (text !== undefined) return clip(text, 40);
  if (/^(identifier|attribute|member_expression|integer|float|number|true|false|none|null)$/.test(value.type)) return clip(value.type === 'identifier' || value.type === 'attribute' || value.type === 'member_expression' ? value.text.split('.').at(-1) || value.text : value.text, 40);
  if (value.type === 'lambda' || value.type === 'arrow_function') {
    const call = [...walk(value)].find(node => node.type === 'call' || node.type === 'call_expression');
    return call ? clip(field(call, 'function')?.text.split('.').at(-1) || 'a function', 40) : 'a function';
  }
  return clip(value.text.replace(/\s+/g, ' '), 30);
}
const tableText = (table: Table, by: string, otherwise?: string) =>
  clip(`Picks by ${by}: ` + table.pairs.slice(0, 6).map(pair => `${pair.key} → ${pair.value}`).join(' · ') + (table.pairs.length > 6 ? ` · +${table.pairs.length - 6}` : '') + (otherwise ? ` · otherwise ${otherwise}` : ''), 220);

export function decisionsIn(root: Node): Found[] {
  const found: Found[] = [];
  const consumed = new Set<string>();
  const tables = tablesOf(root);
  const readTable = (tables as any).read as (node: Node) => Table | undefined;
  const constants = constantsOf(root);
  // `conds`: what is asked, for the values behind its names.
  const knownIn = (conds: (Node | null | undefined)[]) => {
    const names = new Set<string>();
    if (constants.size) for (const cond of conds) if (cond && /[A-Z]{3}/.test(cond.text)) for (const name of cond.text.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').match(/(?<![\w.])[A-Z][A-Z0-9_]{2,}(?:\.\w+)?/g) ?? []) if (constants.has(name)) names.add(name);
    return [...names].slice(0, 4).map(name => ({ name, value: constants.get(name) as string }));
  };
  const push = (decision: Omit<Found, 'at'>, at: Node, conds: (Node | null | undefined)[] = []) => {
    const known = knownIn(conds);
    found.push({ ...decision, text: clip(decision.text), ...(known.length ? { known } : {}), at: lineOf(at) });
  };
  // A chain of if / elif / else (JS: else if), as cases.
  const chainOf = (node: Node) => {
    const cases: { cond?: Node; body: Node | null }[] = [{ cond: field(node, 'condition') || undefined, body: field(node, 'consequence') }];
    if (node.type === 'if_statement') {
      for (const child of node.namedChildren) {
        if (child.type === 'elif_clause') cases.push({ cond: field(child, 'condition') || undefined, body: field(child, 'consequence') });
        if (child.type === 'else_clause') {
          const body = field(child, 'body') || child.namedChildren.find(item => item.type !== 'comment') || null;
          if (body?.type === 'if_statement') { consumed.add(idOf(body)); cases.push(...chainOf(body)); } else cases.push({ body });
        }
      }
    }
    return cases;
  };
  const subjectOf = (conds: (Node | undefined)[]) => {
    const lefts = conds.filter(Boolean).map(cond => {
      const inner = cond?.type === 'parenthesized_expression' ? cond.namedChildren[0] : cond;
      return inner && /^(comparison_operator|binary_expression)$/.test(inner.type) && /^(==|===|in)$/.test(operatorOf(inner).trim()) ? (field(inner, 'left') || inner.namedChildren[0])?.text : undefined;
    });
    return lefts.length >= 2 && lefts.every(left => left && left === lefts[0]) ? lefts[0] : undefined;
  };
  const caseWhen = (cond: Node | undefined, subject?: string) => {
    if (!cond) return 'otherwise';
    const inner = cond.type === 'parenthesized_expression' ? cond.namedChildren[0] : cond;
    if (subject && inner) { const right = field(inner, 'right') || inner.namedChildren[1]; if (right) return say(right) || code(right, 40); }
    return say(cond) || code(cond, 60);
  };
  const emitChain = (node: Node, cases: { cond?: Node; body: Node | null }[], tail?: Node) => {
    const conds = cases.map(item => item.cond);
    const real = conds.filter(Boolean) as Node[];
    if (!real.length || !real.some(cond => decisive(cond) || limitLike(cond))) return false;
    const outcomes = cases.map(item => outcomeOf(item.body));
    if (tail) outcomes.push(stmtWords(tail));
    // Only early exits (return nothing, true or false): a guard or a test, not a choice.
    if (outcomes.slice(0, real.length).every(item => TRIVIAL.test(item))) return false;
    if (new Set(outcomes).size < 2 && !real.some(limitLike)) return false;
    if (outcomes.every(item => item.startsWith('stops'))) return false;
    const subject = subjectOf(conds);
    const list = cases.map((item, i) => ({ when: caseWhen(item.cond, subject), outcome: outcomes[i] as string }));
    if (tail) list.push({ when: 'otherwise', outcome: outcomes.at(-1) as string });
    const kind: DecisionKind = real.some(limitLike) ? 'limit' : 'choice';
    const lead = kind === 'limit' && list.length <= 2 ? `When ${list[0]?.when}: ${list[0]?.outcome}` : subject ? `Chooses by ${say(field(real[0]?.type === 'parenthesized_expression' ? real[0].namedChildren[0] as Node : real[0] as Node, 'left') || (real[0] as Node).namedChildren[0]) || nameWords(subject)}` : `Chooses between ${list.length} ways`;
    const text = kind === 'limit' && list.length <= 2 ? lead + (list[1] ? ` · otherwise ${list[1].outcome}` : '') : lead + ': ' + list.slice(0, 4).map(item => `${item.when} → ${item.outcome}`).join(' · ') + (list.length > 4 ? ` · +${list.length - 4}` : '');
    push({ kind, line: lineOf(node), end: tail ? endOf(tail) : endOf(node), text, cases: list.slice(0, 10) }, node, real);
    return true;
  };

  for (const [node, marked] of walkMarked(root)) {
    const t = node.type;
    // if / elif / else, and a run of early returns ending in a default return.
    if (marked) continue;
    if (t === 'if_statement' && !consumed.has(idOf(node))) {
      const cases = chainOf(node);
      if (cases.length >= 2) { emitChain(node, cases); continue; }
      const cond = cases[0]?.cond, body = cases[0]?.body;
      const first = statementsOf(body)[0];
      // if cond: raise X("message") / throw new Error(`message`): a check, guards included.
      if (first && (first.type === 'raise_statement' || first.type === 'throw_statement') && !insideHandler(node)) {
        const message = messageOf(first);
        if (message) {
          const when = cond ? say(cond) || code(cond, 60) : '';
          push({ kind: 'check', line: lineOf(node), end: endOf(node), text: `Rejects when ${when}: "${clip(message, 110)}"` }, node, [cond]);
          continue;
        }
      }
      if (cond && limitLike(cond) && !TRIVIAL.test(outcomeOf(body))) { push({ kind: 'limit', line: lineOf(node), end: endOf(node), text: `When ${say(cond) || code(cond, 60)}: ${outcomeOf(body)}`, cases: [{ when: say(cond) || code(cond, 60), outcome: outcomeOf(body) }] }, node, [cond]); continue; }
    }
    if (t === 'block' || t === 'statement_block') {
      const stmts = statementsOf(node);
      for (let i = 0; i < stmts.length; i++) {
        const run: Node[] = [];
        let j = i;
        while (j < stmts.length && stmts[j]?.type === 'if_statement' && chainOf(stmts[j] as Node).length === 1 && statementsOf(field(stmts[j] as Node, 'consequence')).at(-1)?.type === 'return_statement') run.push(stmts[j++] as Node);
        // A few plain statements may sit before the default return (is_last = …; return …).
        let k = j;
        while (run.length && k < Math.min(stmts.length, j + 3) && !/^(if_statement|return_statement|for_statement|while_statement|try_statement|with_statement)$/.test(stmts[k]?.type || '')) k++;
        const tail = stmts[k];
        if (run.length && tail?.type === 'return_statement') {
          const conds = run.map(item => field(item, 'condition'));
          if (conds.some(cond => decisive(cond) || limitLike(cond))) {
            if (emitChain(run[0] as Node, run.map(item => ({ cond: field(item, 'condition') || undefined, body: field(item, 'consequence') })), tail)) run.forEach(item => consumed.add(idOf(item)));
          }
          i = k;
        }
      }
    }
    // a if cond else b / cond ? a : b: a choice of two values, or a check giving a message.
    if (t === 'conditional_expression' || t === 'ternary_expression') {
      const [a, cond, b] = t === 'conditional_expression' ? node.namedChildren : [field(node, 'consequence'), field(node, 'condition'), field(node, 'alternative')];
      if (!a || !cond || !b) continue;
      const message = (side: Node) => (/^(list|array)$/.test(side.type) ? side.namedChildren.map(stringValue).find(Boolean) : undefined);
      const empty = (side: Node) => /^(list|array)$/.test(side.type) && !side.namedChildren.length;
      const bad = empty(a) ? message(b) : empty(b) ? message(a) : undefined;
      if (bad) { push({ kind: 'check', line: lineOf(node), end: endOf(node), text: `Requires ${empty(a) ? say(cond) || code(cond, 60) : 'not ' + (say(cond) || code(cond, 60))}: "${clip(bad, 110)}"` }, node); continue; }
      if (!decisive(cond) && !limitLike(cond)) continue;
      // Two plain values ("light" or "dark", a limit or another): a choice. Building
      // something either way ({...g, color} or g) is not one.
      const left = say(a), right = say(b);
      if (!left || !right || left === right || [a, b].some(side => /^jsx_/.test(side.type))) continue;
      push({ kind: limitLike(cond) ? 'limit' : 'choice', line: lineOf(node), end: endOf(node), text: `When ${say(cond) || code(cond, 60)}: ${left} · otherwise ${right}`, cases: [{ when: say(cond) || code(cond, 60), outcome: left }, { when: 'otherwise', outcome: right }] }, node, [cond]);
    }
    // match / switch with two cases or more.
    if (t === 'match_statement' || t === 'switch_statement') {
      const body = field(node, 'body') || node.namedChildren.at(-1);
      const arms = (body?.namedChildren || []).filter(child => /^(case_clause|switch_case|switch_default)$/.test(child.type));
      if (arms.length < 2) continue;
      const by = say(field(node, 'subject') || field(node, 'value') || node.namedChildren[0]) || 'a value';
      const cases = arms.map(arm => {
        const pattern = arm.type === 'switch_default' ? undefined : field(arm, 'value') || arm.namedChildren.find(child => /pattern/.test(child.type)) || arm.namedChildren[0];
        const bodyNode = field(arm, 'consequence') || field(arm, 'body') || arm;
        const stmts = arm.type === 'case_clause' && arm.namedChildren.at(-1)?.type === 'block' ? statementsOf(arm.namedChildren.at(-1)) : arm.namedChildren.filter(child => idOf(child) !== idOf(pattern) && !/pattern/.test(child.type));
        return { when: pattern ? say(pattern) || clip(pattern.text, 30) : 'otherwise', outcome: stmts[0] ? stmtWords(stmts[0]) : outcomeOf(bodyNode) };
      });
      push({ kind: 'choice', line: lineOf(node), end: endOf(node), text: `Chooses by ${by}: ` + cases.slice(0, 4).map(item => `${item.when} → ${item.outcome}`).join(' · ') + (cases.length > 4 ? ` · +${cases.length - 4}` : ''), cases: cases.slice(0, 10) }, node);
    }
    // Picks from a table: {...}.get(key, default), TABLE[key], TABLE.get(key).
    if (t === 'call' || t === 'call_expression') {
      const fn = field(node, 'function');
      const args = (field(node, 'arguments')?.namedChildren || []).filter(arg => arg.type !== 'comment');
      const name = fn?.text.split('.').at(-1) || '';
      if (fn && (fn.type === 'attribute' || fn.type === 'member_expression') && name === 'get' && args[0]) {
        const holder = field(fn, 'object') || fn.namedChildren[0];
        const table = holder ? (holder.type === 'identifier' ? tables.get(holder.text) : readTable(holder)) : undefined;
        if (table) { push({ kind: 'table', line: lineOf(node), end: endOf(node), text: tableText(table, sayOr(args[0]), args[1] ? valueWords(args[1]) : undefined), cases: [...table.pairs.map(pair => ({ when: pair.key, outcome: pair.value })), ...(args[1] ? [{ when: 'otherwise', outcome: valueWords(args[1]) }] : [])].slice(0, 12) }, node); continue; }
      }
      // Retries: a call to something that retries or repairs, with how many times.
      if (RETRY_CALL.test(name) && !NOT_RETRY.test(name)) {
        const keywords = args.filter(arg => arg.type === 'keyword_argument');
        const count = keywords.find(arg => RETRY_ARG.test(field(arg, 'name')?.text || ''))?.namedChildren.at(-1) || args.find(arg => /^(integer|number)$/.test(arg.type)) || args.find(arg => RETRY_ARG.test(arg.text) && arg.text.length <= 80);
        const repair = /repair/i.test(name);
        const times = count ? (say(count) || code(count, 50)) : '';
        push({ kind: 'retry', line: lineOf(node), end: endOf(node), text: repair ? `Asks again to fix an answer that fails its check${times ? `, up to ${times} rounds` : ''} (${name})` : `Tries again when it fails${times ? `, up to ${times}` : ''} (${name})` }, node);
        continue;
      }
      // Work run at the same time: a pool, gather, Promise.all.
      const holderName = fn && (fn.type === 'attribute' || fn.type === 'member_expression') ? (field(fn, 'object') || fn.namedChildren[0])?.text || '' : '';
      if (PARALLEL_CALL.test(fn?.text || '') || (/^(map|imap|starmap|submit|map_async)$/.test(name) && /pool|executor|workers/i.test(holderName))) {
        const firstCall = (node2: Node | undefined) => { if (!node2) return undefined; for (const inner of walk(node2)) if (inner.type === 'call' || inner.type === 'call_expression') { const callee = field(inner, 'function')?.text.split('.').at(-1); if (callee && !/^(map|from|max|min|all|gather)$/.test(callee)) return callee; } return undefined; };
        const loopOver = (node2: Node | undefined) => { if (!node2) return undefined; for (const inner of walk(node2)) if (inner.type === 'for_in_clause') return say(field(inner, 'right')) || undefined; return undefined; };
        const items = (args[0] && /^(list|array)$/.test(args[0].type) ? args[0].namedChildren : []).map(item => firstCall(item) || say(item)).filter(Boolean);
        const what = /^(map|imap|starmap|map_async)$/.test(name) && args[0]
          ? `${say(args[0]) || firstCall(args[0]) || 'its work'} for each of ${say(args[1] || null) || 'its items'}`
          : items.length >= 2 ? items.slice(0, 4).join(', ')
          : firstCall(args[0]) ? `${firstCall(args[0])}${loopOver(args[0]) ? ' for each of ' + loopOver(args[0]) : ''}` : 'its work';
        if (!/ThreadPoolExecutor|ProcessPoolExecutor|^Pool$/.test(fn?.text || '')) push({ kind: 'parallel', line: lineOf(node), end: endOf(node), text: `Runs ${what} at the same time` }, node);
        continue;
      }
      // errors.append("…") / problems.push(`…`) under a condition: a check with its message.
      if (/^(append|push|add|extend)$/.test(name) && ERRORS_LIST.test(holderName)) {
        const message = args.map(arg => messageOf(arg)).find(Boolean);
        let cond: Node | null = null;
        for (let parent = node.parent; parent && !cond; parent = parent.parent) {
          if (parent.type === 'if_statement' || parent.type === 'elif_clause') cond = field(parent, 'condition');
          if (/function_definition|function_declaration|method_definition|arrow_function/.test(parent.type)) break;
        }
        if (message) push({ kind: 'check', line: lineOf(node), end: endOf(node), text: cond ? `Flags when ${say(cond) || code(cond, 60)}: "${clip(message, 110)}"` : `Flags "${clip(message, 110)}"` }, node);
      }
    }
    if ((t === 'subscript' || t === 'subscript_expression') && !(/^(assignment|assignment_expression|augmented_assignment)$/.test(node.parent?.type || '') && idOf(field(node.parent, 'left')) === idOf(node))) {
      const holder = field(node, 'value') || field(node, 'object') || node.namedChildren[0];
      const index = field(node, 'subscript') || field(node, 'index') || node.namedChildren[1];
      const table = holder ? (holder.type === 'identifier' ? tables.get(holder.text) : readTable(holder)) : undefined;
      if (table && index && !/^(integer|number|string)$/.test(index.type)) push({ kind: 'table', line: lineOf(node), end: endOf(node), text: tableText(table, sayOr(index)), cases: table.pairs.map(pair => ({ when: pair.key, outcome: pair.value })).slice(0, 12) }, node);
    }
    // for attempt in range(3): … break / return: tries up to 3 times.
    if ((t === 'for_statement' || t === 'while_statement') && /attempt|retr|tries|tri\b|round/i.test((field(node, 'left') || field(node, 'condition') || field(node, 'initializer') || node).text.slice(0, 120))) {
      const body = field(node, 'body');
      if (body && [...walk(body)].some(inner => /^(break_statement|return_statement)$/.test(inner.type))) {
        const right = field(node, 'right') || field(node, 'condition');
        const times = right ? say(right) || code(right, 40) : 'a few times';
        push({ kind: 'retry', line: lineOf(node), end: endOf(node), text: `Tries again up to ${times}` }, node);
      }
    }
    if (t === 'decorator' && /retry|backoff/i.test(node.text)) push({ kind: 'retry', line: lineOf(node), end: endOf(node), text: `Tries again on failure (${clip(node.text.replace(/^@/, ''), 60)})` }, node);
  }
  return found;
}

// --- calls between functions ------------------------------------------------------------------
const COMMON = new Set(['get', 'set', 'run', 'main', 'read', 'write', 'load', 'save', 'open', 'close', 'update', 'append', 'push', 'items', 'keys', 'values', 'format', 'join', 'split', 'map', 'filter', 'call', 'apply', 'init', 'start', 'stop', 'send', 'emit', 'log', 'info', 'warn', 'error', 'debug', 'then', 'catch', 'next', 'parse', 'render', 'build', 'create', 'add', 'remove', 'delete', 'copy', 'clear', 'reset', 'check', 'test', 'handle', 'process', 'execute', 'invoke', 'resolve', 'request', 'fetch', 'post', 'put', 'patch', 'json', 'text', 'toString', 'strip', 'lower', 'upper', 'replace', 'encode', 'decode', 'exists', 'mkdir', 'sort', 'sorted', 'len', 'print', 'range', 'list', 'dict', 'str', 'int', 'float', 'bool', 'super', 'isinstance', 'require']);

function callsIn(root: Node): { callee: string; line: number; refs: string[] }[] {
  const out: { callee: string; line: number; refs: string[] }[] = [];
  for (const node of walk(root)) {
    if (node.type !== 'call' && node.type !== 'call_expression' && node.type !== 'new_expression') continue;
    const fn = field(node, 'function') || field(node, 'constructor');
    if (!fn) continue;
    const args = (field(node, 'arguments')?.namedChildren || []).flatMap(arg => (arg.type === 'keyword_argument' ? [field(arg, 'value')] : [arg])).filter(Boolean) as Node[];
    out.push({ callee: fn.text.replace(/\s+/g, ''), line: lineOf(node), refs: args.filter(arg => arg.type === 'identifier').map(arg => arg.text) });
  }
  return out;
}

// The first sentence of a function's docstring or the comment above it.
function docOf(lines: string[], def: Def): string | undefined {
  const start = (def.start ?? def.line) - 1;
  for (let i = start + 1; i < Math.min(lines.length, start + 6); i++) {
    const match = /^\s*[rRbBuU]?("""|''')(.*)$/.exec(lines[i] || '');
    if (match) {
      let text = match[2] || '';
      if (!text.includes(match[1] as string)) for (let j = i + 1; j < Math.min(lines.length, i + 6) && !text.trim(); j++) text = (lines[j] || '').split(match[1] as string)[0] || '';
      return clip(text.split(match[1] as string)[0]?.replace(/\s+/g, ' ').trim() || '', 200) || undefined;
    }
    if ((lines[i] || '').trim()) break;
  }
  const above: string[] = [];
  for (let i = start - 1; i >= Math.max(0, start - 8); i--) {
    const line = (lines[i] || '').trim();
    if (/^(\/\/|\*|\/\*\*?)/.test(line)) { above.unshift(line.replace(/^\/\*\*?|\*\/$|^\*|^\/\//g, '').trim()); continue; }
    if (line.startsWith('@')) continue;
    break;
  }
  const text = above.filter(Boolean).join(' ').trim();
  return text ? clip(text, 200) : undefined;
}

// One file's decisions and calls from its parsed tree, with how each function builds its values
// when flows are wanted: all a file's logic that depends on its text alone.
export function fileLogic(root: Node, file: string, flows: boolean): { decisions: Found[]; calls: ReturnType<typeof callsIn>; flows?: FnFlow[]; consts?: Assign[] } {
  const lang = /\.(py|ipynb)$/i.test(file) ? 'py' : 'js';
  return { decisions: decisionsIn(root), calls: callsIn(root), ...(flows ? { flows: flowsIn(root as never, lang), consts: constsIn(root as never, lang) } : {}) };
}

// --- everything -----------------------------------------------------------------------------
export async function computeLogic(input: LogicInput): Promise<FnLogic[]> {
  const fns = new Map<string, FnLogic>();
  const blocks = new Set<string>();
  const byFile = new Map<string, FnLogic[]>();
  const calls = new Map<string, { callee: string; line: number; refs: string[] }[]>();
  for (const [file, text] of input.texts) {
    const lines = text.split('\n');
    // Functions, methods, blocks of top-level code, and functions kept in a constant (const f = (…) => …).
    const defs = input.defsOf(file).filter(def => (/function|method|block/.test(def.kind) || (def.kind === 'constant' && /=>|\bfunction\b/.test(lines[(def.start ?? def.line) - 1] || ''))) && (def.start ?? def.line) && (def.end ?? 0) >= (def.start ?? def.line));
    if (!defs.length) continue;
    const part = input.ownerOf(file);
    const list = defs.map(def => {
      const start = def.start ?? def.line, end = def.end ?? def.line;
      const fn: FnLogic = { key: fnKey(file, def.name, start), file, symbol: def.name, line: start, end, ...(part ? { part } : {}) };
      if (def.kind === 'block') blocks.add(fn.key);
      const doc = docOf(lines, def);
      if (doc) fn.doc = doc;
      return fn;
    });
    byFile.set(file, list);
    for (const fn of list) fns.set(fn.key, fn);
    // The innermost function on each line.
    const owner: (FnLogic | undefined)[] = new Array(lines.length + 2);
    for (const fn of [...list].sort((a, b) => b.end - b.line - (a.end - a.line))) for (let line = fn.line; line <= fn.end; line++) owner[line] = fn;
    const at = (line: number) => owner[line];
    // The file's decisions and calls: from the run before when its text is the same.
    const memo = input.memoOf?.(file, text);
    let found = memo?.logic as { decisions: Found[]; calls: ReturnType<typeof callsIn>; flows?: FnFlow[]; consts?: Assign[] } | undefined;
    if (!found || (input.collect && (!found.flows || !found.consts))) {
      let tree: Tree | undefined;
      try { tree = await input.parse(file, text); } catch { tree = undefined; }
      if (!tree) continue;
      const lang = /\.(py|ipynb)$/i.test(file) ? 'py' : 'js';
      try { found = fileLogic(tree.rootNode, file, !!input.collect); } finally { tree.delete?.(); }
      if (memo) memo.logic = found;
    }
    // A function's own flow; an unnamed one written inside it (a callback, an arrow) joins it: its
    // values and calls are the named function's, its parameters are names given by whoever calls it.
    if (input.collect && found.consts?.length) (input.collect.consts ??= new Map()).set(file, found.consts);
    if (input.collect) (input.collect.imports ??= new Map()).set(file, input.importsFrom(file));
    if (input.collect) for (const flow of found.flows || []) {
      const fn = at(flow.line);
      if (!fn || fn.line > flow.line) continue;
      const known = input.collect.flows.get(fn.key);
      if (!known) input.collect.flows.set(fn.key, flow);
      else if (flow.line > fn.line) input.collect.flows.set(fn.key, { ...known, assigns: [...known.assigns, ...flow.assigns], calls: [...known.calls, ...flow.calls], locals: [...(known.locals || []), ...flow.params] });
    }
    for (const decision of found.decisions) {
      const fn = at(decision.at);
      if (!fn) continue;
      const { at: _at, ...rest } = decision;
      (fn.rules ??= []).push({ ...rest, ...(rest.cases ? { cases: rest.cases.map(one => ({ ...one })) } : {}) });
    }
    for (const call of found.calls) {
      const fn = at(call.line);
      if (fn) (calls.get(fn.key) ?? calls.set(fn.key, []).get(fn.key))?.push(call);
    }
    for (const fn of list) if (fn.rules) {
      // One decision per line and kind; nested chains already said by the chain they sit in.
      const seen = new Set<string>();
      fn.rules = fn.rules.filter(rule => { const key = rule.line + ':' + rule.kind; if (seen.has(key)) return false; seen.add(key); return true; })
        .filter((rule, _i, all) => !(rule.kind === 'limit' && all.some(other => other !== rule && (other.kind === 'choice' || other.kind === 'limit') && other.line < rule.line && other.end >= rule.end && other.cases && other.cases.length > 2)))
        .sort((a, b) => a.line - b.line).slice(0, LOGIC_LIMITS.rulesPerFn);
    }
    for (const access of input.accesses?.get(file) || []) {
      const fn = at(access.line);
      if (fn) (access.mode === 'write' ? (fn.writes ??= []) : (fn.reads ??= [])).push({ pattern: access.pattern, line: access.line });
    }
  }
  // AI calls: the function holding each one, at the line that sends it.
  for (const site of input.ai) {
    const list = byFile.get(site.site.file) || [];
    const fn = list.filter(item => item.line <= site.site.line && item.end >= site.site.line && (!site.site.symbol || item.symbol === site.site.symbol)).sort((a, b) => a.end - a.line - (b.end - b.line))[0];
    if (!fn) continue;
    const lines = (input.texts.get(fn.file) || '').split('\n');
    const names = site.calls.length ? site.calls : [];
    let line = fn.line;
    for (let i = fn.line; i <= fn.end; i++) {
      const text = lines[i - 1] || '';
      if (i > fn.line && (names.some(name => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(text)) || (!names.length && /\.(create|generate|complete|chat|invoke|messages|responses|completions)\b/.test(text)))) { line = i; break; }
    }
    (fn.ai ??= []).push({ id: aiIdOf(site.site), line });
  }
  // ML models: where each is built, loaded or saved, trained and asked.
  for (const model of input.ml) {
    type What = 'built' | 'weights' | 'trained' | 'used';
    const places: [What, { file: string; line: number }][] = [
      ...model.built.map(item => ['built', item.site] as [What, { file: string; line: number }]),
      ...model.weights.map(item => ['weights', item.site] as [What, { file: string; line: number }]),
      ...model.trained.map(item => ['trained', item.site] as [What, { file: string; line: number }]),
      ...model.used.map(item => ['used', item.site] as [What, { file: string; line: number }]),
    ];
    if (model.kind !== 'class') places.unshift(['built', model.site]);
    for (const [what, place] of places) {
      const fn = (byFile.get(place.file) || []).filter(item => item.line <= place.line && item.end >= place.line).sort((a, b) => a.end - a.line - (b.end - b.line))[0];
      if (fn && !fn.ml?.some(item => item.id === model.id && item.what === what)) (fn.ml ??= []).push({ id: model.id, line: place.line, what });
    }
  }
  // Calls: to a function of the same file, of a file it imports, a method of its class, or the
  // only function of that name in its part. Functions written inside another count as called by it.
  // Blocks of top-level code run by themselves: nothing calls them by name.
  const byName = new Map<string, FnLogic[]>();
  for (const fn of fns.values()) if (!blocks.has(fn.key)) (byName.get(fn.symbol) ?? byName.set(fn.symbol, []).get(fn.symbol))?.push(fn);
  for (const [file, list] of byFile) {
    const imported = input.importsFrom(file);
    for (const fn of list) {
      const out: FnCall[] = [];
      const add = (target: FnLogic | undefined, line: number, inner?: true) => {
        if (!target || target === fn || out.some(item => item.key === target.key)) return;
        out.push({ key: target.key, line, ...(inner ? { inner } : {}) });
      };
      if (!blocks.has(fn.key)) for (const inner of list) if (inner !== fn && !blocks.has(inner.key) && inner.line > fn.line && inner.end <= fn.end && !list.some(mid => mid !== fn && mid !== inner && mid.line < inner.line && mid.end >= inner.end && mid.line > fn.line)) add(inner, inner.line, true);
      for (const call of calls.get(fn.key) || []) {
        const parts = call.callee.split('.');
        const name = parts.at(-1) || '';
        const head = parts.length > 1 ? parts[0] : undefined;
        const pick = (candidates: FnLogic[] | undefined) => {
          if (!candidates?.length) return undefined;
          const here = candidates.filter(item => item.file === file);
          if (here.length) return here.find(item => item.line <= fn.line && item.end >= fn.end) ? here.find(item => !(item.line <= fn.line && item.end >= fn.end)) || here[0] : here[0];
          const imports = candidates.filter(item => imported.includes(item.file));
          if (imports.length === 1) return imports[0];
          const mine = candidates.filter(item => item.part && item.part === fn.part);
          if (mine.length === 1 && (head === undefined || name.length >= 6 || name.includes('_'))) return mine[0];
          if (candidates.length === 1 && (name.length >= 7 || name.includes('_')) && !COMMON.has(name)) return candidates[0];
          return undefined;
        };
        if (!head || /^(self|this|cls)$/.test(head)) { if (!COMMON.has(name) || byName.get(name)?.some(item => item.file === file)) add(pick(byName.get(name)), call.line); }
        else if (!COMMON.has(name)) add(pick(byName.get(name)), call.line);
        // Functions passed along (pool.map(one, …), generate(…, validate), run_job(write_tool, …)):
        // one of this file, or the one function of that name an import brings in.
        for (const ref of call.refs) {
          const candidates = byName.get(ref) || [];
          const imports = candidates.filter(item => imported.includes(item.file));
          add(candidates.find(item => item.file === file) || (imports.length === 1 ? imports[0] : undefined), call.line);
        }
      }
      if (out.length) fn.calls = out.sort((a, b) => a.line - b.line);
    }
  }
  if (input.collect) { for (const [key, fn] of fns) { input.collect.fns.set(key, fn); if (fn.calls) input.collect.calls.set(key, [...fn.calls]); } }
  // What each function reaches, four calls deep.
  const own = (fn: FnLogic) => !!(fn.ai?.length || fn.ml?.length || fn.rules?.length);
  for (const fn of fns.values()) {
    const ai = new Set<string>(), ml = new Set<string>();
    let rules = 0;
    const seen = new Set([fn.key]);
    let frontier = (fn.calls || []).map(call => call.key);
    for (let depth = 0; depth < LOGIC_LIMITS.depth && frontier.length && seen.size < LOGIC_LIMITS.reachFns; depth++) {
      const next: string[] = [];
      for (const key of frontier) {
        if (seen.has(key)) continue;
        seen.add(key);
        const target = fns.get(key);
        if (!target) continue;
        for (const item of target.ai || []) ai.add(item.id);
        for (const item of target.ml || []) ml.add(item.id);
        rules += target.rules?.length || 0;
        next.push(...(target.calls || []).map(call => call.key));
      }
      frontier = next;
    }
    for (const item of fn.ai || []) ai.delete(item.id);
    for (const item of fn.ml || []) ml.delete(item.id);
    if (ai.size || ml.size || rules) fn.reach = { ai: [...ai], ml: [...ml], rules };
  }
  // Kept: functions with logic of their own or reaching some; their calls to kept ones only.
  const kept = [...fns.values()].filter(fn => own(fn) || fn.reach);
  const keys = new Set(kept.map(fn => fn.key));
  for (const fn of kept) {
    if (fn.calls) fn.calls = fn.calls.filter(call => keys.has(call.key));
    if (!fn.calls?.length) delete fn.calls;
  }
  return kept;
}
