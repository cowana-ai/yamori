'use strict';

// These observations are collected during the existing syntax-tree pass.
// Documentation is kept separately from an observed condition or named invocation.
const functionKinds = new Set(['function_definition', 'function_declaration', 'method_definition', 'method_declaration', 'function_item', 'arrow_function', 'function_expression']);
const field = (node, key) => node.childForFieldName(key);
const line = node => node.startPosition.row + 1;
function owner(node) {
  for (let p = node.parent; p; p = p.parent) if (functionKinds.has(p.type)) return p;
}

function parameterNames(node) {
  const params = field(node, 'parameters');
  const names = [];
  for (const p of params?.namedChildren || []) {
    const name = p.type === 'identifier' ? p : field(p, 'name') || field(p, 'pattern') || field(p, 'left') || p.namedChildren[0];
    if (name?.type === 'identifier') names.push(name.text);
  }
  return names;
}

function documentation(fn) {
  const first = field(fn, 'body')?.namedChildren[0];
  const literal = first?.type === 'expression_statement' && first.namedChildren[0];
  if (literal?.type === 'string') return { text: literal.text.replace(/^["']{1,3}|["']{1,3}$/g, ''), line: line(literal) };
  const outer = fn.parent?.type === 'export_statement' ? fn.parent : fn;
  const comment = outer.previousNamedSibling;
  if (comment && /comment$/.test(comment.type) && outer.startPosition.row - comment.endPosition.row <= 1)
    return { text: comment.text, line: line(comment) };
}

function documentedPaths(fn, inputs) {
  if (!inputs.length) return [];
  const doc = documentation(fn);
  if (!doc) return [];
  const rows = doc.text.slice(0, 6500).split(/\r?\n/).map(row => row.replace(/^\s*(?:\/\*+|\/\/\/?|\*\/?|#)?\s*/, '').trim());
  const paths = [];
  for (let i = 0; i < rows.length; i++) {
    const match = /^(?:with(?:out)?|when|if|unless)\s+(?:(?:a|an|the)\s+)?[`'"]?([\w$]+)/i.exec(rows[i]);
    const input = match && inputs.find(name => name.toLowerCase() === match[1].toLowerCase());
    if (!input) continue;
    let paragraph = rows[i];
    for (let j = i + 1; j < rows.length && rows[j] && paragraph.length < 520 && !/[.!?]$/.test(paragraph); j++) paragraph += ' ' + rows[j];
    const sentence = paragraph.match(/^.*?[.!?](?=\s|$)/)?.[0] || paragraph;
    if (sentence.length <= 520) paths.push({ input, description: sentence, line: doc.line + i });
  }
  return paths;
}

function observePath(kind, node, facts, owners) {
  if (kind === 'dispatch') {
    if (!/^['"][\w.-]{2,80}['"]$/.test(node.text)) return;
    const args = node.parent, call = args?.parent;
    if (!call || !['call', 'call_expression'].includes(call.type)) return;
    const target = field(call, 'function')?.text.split('.').pop();
    if (!/^(?:call|call_tool|callTool|invoke|dispatch|sendCommand)$/.test(target || '')) return;
    const values = args.namedChildren;
    const index = values.findIndex(value => value.id === node.id);
    if (index !== 0 && !(index === 1 && ['string', 'string_literal'].includes(values[0]?.type))) return;
    const fn = owner(call), symbol = fn && field(fn, 'name')?.text;
    if (symbol) facts.push({ kind, symbol, name: node.text.slice(1,-1), line: line(node) });
    return;
  }
  const fn = kind === 'definition' ? node.parent : owner(node);
  if (!fn || !functionKinds.has(fn.type)) return;
  let info = owners.get(fn.id);
  if (!info) {
    const symbol = field(fn, 'name')?.text || (fn.parent && field(fn.parent, 'name')?.text);
    info = { symbol, inputs: parameterNames(fn) };
    owners.set(fn.id, info);
  }
  if (!info.symbol) return;
  if (kind === 'definition') {
    for (const path of documentedPaths(fn, info.inputs)) facts.push({ kind: 'doc', symbol: info.symbol, ownerLine: line(fn), ...path });
    if (fn.parent?.type === 'decorated_definition') {
      for (const child of fn.parent.namedChildren) {
        if (child.type !== 'decorator') continue;
        const registration = /^@[\w.]+\.(tool|command|get|post|put|patch|delete)\(\s*(?:(?:name\s*=\s*)?['"]([^'"\\]+)['"]\s*)?\)$/.exec(child.text);
        if (registration) facts.push({ kind: registration[1] === 'tool' ? 'handler' : 'entry',
          name: registration[2] || info.symbol, symbol: info.symbol, line: line(fn) });
      }
    }
    return;
  }
  const condition = node.text;
  if (condition.length > 120) return;
  // Accept only a formal input (or one of its fields) tested directly.
  // Never infer an alternate route from a similarly named local or a comment.
  const test = condition.trim().replace(/^\((.*)\)$/s, '$1').trim();
  const match = /^(?:not\s+|!\s*)?([\w$]+(?:\.[\w$]+)*?)(?:\.(?:strip|trim)\(\))?(?:\s*(?:===?|!==?|is(?: not)?|!=)\s*(?:null|None|undefined|true|false|True|False|-?\d+|["'][^"'\\]{0,50}["']))?$/.exec(test);
  if (!match || !info.inputs.includes(match[1].split('.')[0])) return;
  const body = field(node.parent, 'consequence');
  if (node.parent.type === 'ternary_expression') {
    const alternative = field(node.parent, 'alternative');
    if (body && alternative && body.text.length <= 140 && alternative.text.length <= 140)
      facts.push({ kind: 'guard', input: match[1], condition, effect: body.text, otherwise: alternative.text, otherwiseLine: line(alternative), symbol: info.symbol, ownerLine: line(fn), line: line(node) });
    return;
  }
  let action = body;
  if (action && ['block','statement_block','compound_statement'].includes(action.type)) action = action.namedChildren.find(child => child.type !== 'comment');
  if (action?.type === 'statement_list') action = action.namedChildren.find(child => child.type !== 'comment');
  if (action?.type === 'expression_statement') action = action.namedChildren[0];
  if (!action || !['assignment', 'assignment_expression', 'return_statement', 'return_expression'].includes(action.type)) return;
  const effect = action.text.split('\n')[0].trim();
  if (effect.length > 140) return;
  const alternate = field(node.parent, 'alternative');
  let other = alternate?.type === 'else_clause' ? (field(alternate, 'body') || alternate.namedChildren[0]) : alternate;
  if (other && ['block','statement_block'].includes(other.type)) other = other.namedChildren.find(child => child.type !== 'comment');
  if (other?.type === 'statement_list') other = other.namedChildren.find(child => child.type !== 'comment');
  const otherwise = other && !['if_statement','elif_clause'].includes(other.type) && other.text.length <= 140 ? other.text : undefined;
  // A straight-line assignment immediately before the guard is the default
  // when the guard overwrites the same local. A tuple may contain that local.
  let previous = node.parent.previousNamedSibling;
  if (previous?.type === 'expression_statement') previous = previous.namedChildren[0];
  if (previous?.type === 'lexical_declaration' && previous.namedChildCount === 1) previous = previous.namedChildren[0];
  const target = field(action, 'left');
  const binding = previous && (field(previous, 'left') || field(previous, 'name'));
  const bound = binding?.type === 'identifier' ? [binding] : binding && ['pattern_list','tuple_pattern'].includes(binding.type) ? binding.namedChildren : [];
  const source = previous && (field(previous, 'right') || field(previous, 'value'));
  const defaultSource = !alternate && target?.type === 'identifier' && bound.some(id => id.type === 'identifier' && id.text === target.text)
    && source && source.text.length <= 120 ? { value: target.text, expression: source.text, line: line(previous) } : undefined;
  facts.push({ kind: 'guard', input: match[1], condition, effect, otherwise, otherwiseLine: otherwise ? line(other) : undefined, defaultSource, ownerLine: line(fn), symbol: info.symbol, line: line(node) });
}
module.exports = { observePath };
