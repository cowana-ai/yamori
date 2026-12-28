// A small, read-only view of explicit Python rule registries. Dynamic dispatch
// and conditions we cannot resolve stay in the project's descriptions.
interface SyntaxNode {
  type: string;
  text: string;
  namedChildren: SyntaxNode[];
  parent: SyntaxNode | null;
  startPosition: { row: number };
  endPosition: { row: number };
  childForFieldName(name: string): SyntaxNode | null;
  descendantsOfType?(types: string[]): (SyntaxNode | null)[];
}

const words = (name: string) => name.replace(/^_+/, '').replace(/[_-]+/g, ' ');
const field = (node: SyntaxNode, name: string) => node.childForFieldName(name);
const lineOf = (node: SyntaxNode) => node.startPosition.row + 1;
const scalar = /^(integer|float|true|false)$/;
const severity = /^(?:\w+\.)?(FAIL|ERROR|WARN|WARNING|INFO)$/i;

function* descend(node: SyntaxNode): Generator<SyntaxNode> {
  yield node;
  for (const child of node.namedChildren) yield* descend(child);
}

function stringContent(node: SyntaxNode) {
  if (node.type !== 'string') return '';
  return node.namedChildren.map(child => {
    if (child.type === 'string_content') return child.text;
    const expression = field(child, 'expression');
    return expression?.type === 'identifier' ? '[' + words(expression.text) + ']' : child.type === 'interpolation' ? '[calculated value]' : '';
  }).join('').trim().slice(0, 240);
}

const operators: Record<string, string> = {
  '>': 'is greater than', '>=': 'is at least', '<': 'is less than', '<=': 'is at most', '==': 'equals', '!=': 'does not equal',
  'is': 'is', 'is not': 'is not', '-': 'minus', '+': 'plus', '*': 'times', '/': 'divided by',
};
function readable(node: SyntaxNode, constants: Map<string, string>, depth = 0): string {
  if (depth > 3) return '';
  if (node.type === 'identifier') return constants.get(node.text) || words(node.text.toLowerCase());
  if (scalar.test(node.type)) return node.text;
  if (node.type === 'none') return 'missing';
  if (node.type === 'attribute') return node.text.split('.').map(words).join(' › ');
  const [left, right] = node.namedChildren;
  if (!left || !right || node.namedChildren.length !== 2 || !['comparison_operator', 'binary_operator'].includes(node.type)) return '';
  const operator = node.text.slice(left.text.length, node.text.length - right.text.length).trim();
  const a = readable(left, constants, depth + 1), b = readable(right, constants, depth + 1);
  return a && b && operators[operator] ? a + ' ' + operators[operator] + ' ' + b : '';
}

function condition(node: SyntaxNode, def: SyntaxNode, constants: Map<string, string>) {
  for (let parent = node.parent; parent && (parent.type !== def.type || lineOf(parent) !== lineOf(def)); parent = parent.parent) {
    if (parent.type === 'else_clause') return '';
    if (parent.type !== 'if_statement' && parent.type !== 'elif_clause') continue;
    const test = field(parent, 'condition');
    return test ? readable(test, constants) : '';
  }
  return '';
}

function summarizeRule(def: SyntaxNode, file: string, constants: Map<string, string>) {
  const symbol = field(def, 'name')?.text || '';
  const findings = new Map<string, { level: string; label: string; message: string; when?: string }>();
  const limits = new Map<string, { name: string; value: string }>();
  for (const node of descend(def)) {
    const literal = node.type === 'identifier' ? constants.get(node.text) : undefined;
    if (literal !== undefined) limits.set(node.text, { name: words(node.text.toLowerCase()).replace(/ l?ms$/, ' (ms)').replace(/ s$/, ' (seconds)'), value: literal });
    if (node.type !== 'call') continue;
    const [severityArg, labelArg, messageArg] = field(node, 'arguments')?.namedChildren || [];
    if (!severityArg || !labelArg || !messageArg) continue;
    const rawLevel = severity.exec(severityArg.text)?.[1]?.toUpperCase();
    const label = stringContent(labelArg), message = stringContent(messageArg);
    if (!rawLevel || !label || !message || !/^[\w -]+$/.test(label)) continue;
    const level = rawLevel === 'ERROR' || rawLevel === 'FAIL' ? 'Failure' : rawLevel.startsWith('WARN') ? 'Warning' : 'Info';
    const when = condition(node, def, constants);
    findings.set(level + label + message + when, { level, label: words(label), message, ...(when ? { when } : {}) });
  }
  const doc = field(def, 'body')?.namedChildren[0]?.namedChildren[0];
  return { file, symbol, line: lineOf(def), title: words(symbol), description: doc ? stringContent(doc) : '', findings: [...findings.values()].slice(0, 24), limits: [...limits.values()].slice(0, 12) };
}

export function inspectPythonStep(root: SyntaxNode, file: string, symbol: string, line: number) {
  const definitions = new Map<string, SyntaxNode>(), lists = new Map<string, string[]>(), constants = new Map<string, string>();
  for (const statement of root.namedChildren) {
    const def = statement.type === 'decorated_definition' ? field(statement, 'definition') : statement;
    const name = def && field(def, 'name')?.text;
    if (def?.type === 'function_definition' && name) definitions.set(name, def);
    const assignment = statement.namedChildren[0];
    if (statement.type !== 'expression_statement' || assignment?.type !== 'assignment') continue;
    const left = field(assignment, 'left'), right = field(assignment, 'right');
    if (left?.type !== 'identifier' || !right) continue;
    if (scalar.test(right.type)) constants.set(left.text, right.text);
    if (['tuple', 'list'].includes(right.type)) {
      const entries = right.namedChildren.filter(item => item.type !== 'comment');
      if (entries.length && entries.every(item => item.type === 'identifier')) lists.set(left.text, entries.map(item => item.text));
    }
  }
  const selected = [...descend(root)].find(node => node.type === 'function_definition' && field(node, 'name')?.text === symbol
    && line >= lineOf(node.parent?.type === 'decorated_definition' ? node.parent : node) && line <= node.endPosition.row + 1);
  if (!selected) return { settings: [], rules: [] };
  const settings = new Set<string>(), ruleNames = new Set<string>();
  for (const node of descend(selected)) {
    if (node.type === 'attribute' && node.parent?.type !== 'attribute') {
      const setting = /(?:^|\.)settings\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)$/.exec(node.text)?.[1];
      if (setting) settings.add(setting);
    }
    if (node.type !== 'for_in_clause' && node.type !== 'for_statement') continue;
    const variable = field(node, 'left'), collection = field(node, 'right');
    if (variable?.type !== 'identifier' || collection?.type !== 'identifier') continue;
    const body = node.type === 'for_statement' ? field(node, 'body') : node.parent;
    if (!body || ![...descend(body)].some(child => child.type === 'call' && field(child, 'function')?.text === variable.text)) continue;
    for (const name of lists.get(collection.text) || []) if (definitions.has(name)) ruleNames.add(name);
  }
  return { settings: [...settings], rules: [...ruleNames].slice(0, 40).flatMap(name => { const def = definitions.get(name); return def ? [summarizeRule(def, file, constants)] : []; }) };
}

const JS_FUNCTIONS = ['function_declaration', 'function_expression', 'generator_function_declaration', 'method_definition', 'arrow_function'];
const JS_FUNCTION = new RegExp(`^(?:${JS_FUNCTIONS.join('|')})$`);
const JS_REFERENCE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

export function referenceLabel(ref: string) {
  return words(ref.split('.').slice(-2).join(' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase());
}

function* statements(node: SyntaxNode): Generator<SyntaxNode> {
  if (JS_FUNCTION.test(node.type)) return;
  yield node;
  for (const child of node.namedChildren) yield* statements(child);
}

type Decision = { kind: 'Fallback' | 'Validation'; file: string; line: number; cases: { when: string; outcome: string }[] };

// The two source patterns here expose outcomes directly. Avoid evaluating predicates
// or pretending to simulate the enclosing function.
function isPresenceGuard(node: SyntaxNode, subject: string) {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent;
    if (JS_FUNCTION.test(parent.type)) return false;
    if (
      parent.type === 'if_statement' &&
      field(parent, 'consequence')?.startPosition.row === current.startPosition.row &&
      field(parent, 'consequence')?.text === current.text &&
      field(parent, 'condition')?.namedChildren[0]?.text === subject
    ) return true;
  }
  return false;
}

// The named functions of a parsed file, found once: every step of the file is one of them.
const functionsIn = new WeakMap<SyntaxNode, Map<string, { node: SyntaxNode; start: number; end: number }[]>>();
function namedFunctions(root: SyntaxNode) {
  const known = functionsIn.get(root);
  if (known) return known;
  const out = new Map<string, { node: SyntaxNode; start: number; end: number }[]>();
  for (const node of root.descendantsOfType?.(JS_FUNCTIONS) ?? [...descend(root)].filter(one => JS_FUNCTION.test(one.type))) {
    if (!node) continue;
    const declaration = node.parent?.type === 'variable_declarator' ? node.parent : node;
    const name = field(declaration, 'name')?.text;
    if (!name) continue;
    const start = declaration.parent?.type === 'export_statement' ? declaration.parent : declaration;
    const found = out.get(name) ?? [];
    found.push({ node, start: lineOf(start), end: node.endPosition.row + 1 });
    out.set(name, found);
  }
  functionsIn.set(root, out);
  return out;
}

export function inspectJavaScriptStep(root: SyntaxNode, file: string, symbol: string, line: number): Decision[] {
  const selected = namedFunctions(root).get(symbol)?.find(one => line >= one.start && line <= one.end)?.node;
  const body = selected && field(selected, 'body');
  if (!body) return [];
  const results: Decision[] = [];
  for (const node of statements(body)) {
    const value = node.type === 'variable_declarator' ? field(node, 'value') : undefined;
    if (value?.type === 'binary_expression' && field(value, 'operator')?.type === '??') {
      const left = field(value, 'left')?.text || '', right = field(value, 'right')?.text || '';
      if (JS_REFERENCE.test(left) && JS_REFERENCE.test(right)) results.push({ kind: 'Fallback', file, line: lineOf(value), cases: [
        { when: referenceLabel(left) + ' has a value', outcome: 'Use ' + referenceLabel(left) + '.' },
        { when: referenceLabel(left) + ' has no value', outcome: 'Use the supplied ' + referenceLabel(right) + '.' },
      ] });
    }
    if (node.type !== 'if_statement') continue;
    const test = field(node, 'condition')?.namedChildren[0];
    const call = test?.type === 'unary_expression' && field(test, 'operator')?.type === '!' ? field(test, 'argument') : undefined;
    const fn = call?.type === 'call_expression' ? field(call, 'function') : undefined;
    const args = call && field(call, 'arguments')?.namedChildren;
    const consequence = field(node, 'consequence');
    const stop = consequence?.type === 'statement_block' && consequence.namedChildren.length === 1 ? consequence.namedChildren[0] : consequence;
    const error = stop?.type === 'throw_statement' ? stop.namedChildren[0] : undefined;
    const type = error?.type === 'new_expression' ? field(error, 'constructor')?.text : undefined;
    const subject = args?.length === 1 ? args[0]?.text || '' : '';
    if (fn?.type === 'member_expression' && field(fn, 'property')?.text === 'includes' && JS_REFERENCE.test(subject) && type) {
      results.push({ kind: 'Validation', file, line: lineOf(node), cases: [
        { when: referenceLabel(subject) + (isPresenceGuard(node, subject) ? ' is set and outside the allowed list' : ' is outside the allowed list'), outcome: 'Reject with ' + type + '.' },
      ] });
    }
  }
  return results.slice(0, 16);
}
