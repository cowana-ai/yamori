// A derived index of code observations. Matching observations form an edge without a model call.
import crypto from 'node:crypto';
import path from 'node:path';
import project from '../project/graph.cjs';
import { definitions, docOf } from './callgraph.ts';
import { fileAccess } from './datafiles.ts';
import { type Database, writeTransaction } from './sqlite.ts';
import { referenceLabel } from './step-logic.ts';

type Source = { file: string; line: number; end: number; hash: string; symbol?: string };
type Anchor = { file: string; symbol?: string; line: number; end: number };
type Fact = { file: string; line: number; end: number; hash: string; symbol: string; kind: 'fallback' | 'read' | 'write' | 'call' | 'import' | 'expose' | 'return-choice'; key: string; name: string; binding?: string };
type Record = { hash: string; language?: string; imports?: { spec: string; line: number; kind: string; names: string[] }[] };
type Graph = { files: { [file: string]: Record }; edges?: { from: string; to: string; imported: boolean; names?: string[] }[] };
type Read = (file: string) => string | Promise<string>;
type Syntax = { type: string; text: string; parent: Syntax | null; startIndex: number; startPosition: { row: number }; endPosition: { row: number }; namedChildren: Syntax[]; childForFieldName(name: string): Syntax | null };

export type ConnectionAnnotation = { title: string; comment: string; story?: string[] };
type CallHandoff = { inputs: string[]; result?: { kind: 'pass' | 'store'; name: string } | { kind: 'return' } };
type ReturnChoice = {
  supplied: string; otherwise: string; scope?: { subject: string; field: string };
  lookup?: { overview: string; site: Source };
};
export type Connection = {
  id: string; kind: 'fallback' | 'data' | 'import' | 'call' | 'caller'; title: string; detail: string; related: string; sites: Source[];
  note?: string; annotation?: ConnectionAnnotation; overview?: string;
  handoff?: CallHandoff;
  choice?: ReturnChoice;
  callName?: string;
  work?: { files: { access: 'read' | 'write'; path: string }[]; prompts: string[]; tools: string[] };
  rule?: { preferred: string; otherwise: string };
  sharedFile?: { path: string; first: 'read' | 'write'; second: 'read' | 'write' };
};

const cleanNoteText = (text: unknown, limit: number) => typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
export function connectionAnnotation(value: unknown): ConnectionAnnotation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const fields = value as Partial<ConnectionAnnotation>;
  const title = cleanNoteText(fields.title, 56), comment = cleanNoteText(fields.comment, 300);
  if (!title || comment.length < 12) return undefined;
  const story = Array.isArray(fields.story) ? [...new Set(fields.story.map(paragraph => cleanNoteText(paragraph, 550))
    .filter(paragraph => paragraph && paragraph !== comment))].slice(0, 4) : undefined;
  return { title, comment, ...(story ? { story } : {}) };
}

function storedAnnotation(value: string | undefined) {
  if (value?.startsWith('{')) {
    try { return connectionAnnotation(JSON.parse(value)); } catch { /* A legacy plain-text note may start with a brace. */ }
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS connections_files (file TEXT PRIMARY KEY, digest TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS connections_facts (
    file TEXT NOT NULL, hash TEXT NOT NULL, line INTEGER NOT NULL, end INTEGER NOT NULL,
    symbol TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, binding TEXT
  );
  CREATE INDEX IF NOT EXISTS connections_facts_file ON connections_facts (file, line);
  CREATE INDEX IF NOT EXISTS connections_facts_key ON connections_facts (key);
  CREATE TABLE IF NOT EXISTS connections_notes (id TEXT PRIMARY KEY, note TEXT NOT NULL, saved INTEGER NOT NULL);
`;
const VERSION = '5:';
const MAX_BYTES = 128_000;
const reference = /^[\w$]+(?:\.[\w$]+)*$/;
const identifier = /^[a-z_$][\w$]*$/i;
const callable = /^(?:function_definition|function_declaration|generator_function_declaration|function_expression|generator_function|arrow_function|method_definition|lambda)$/;
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
const grammarOf = (file: string) => project.GRAMMAR_FOR[path.posix.extname(file).toLowerCase() as keyof typeof project.GRAMMAR_FOR];
const canScan = (file: string) => ['javascript', 'tsx', 'python'].includes(grammarOf(file));
const short = (file: string) => path.posix.basename(file);

type Observation = Omit<Fact, 'symbol' | 'file' | 'hash'>;
type Scope = { parent?: Scope; names: Set<string> };
const field = (node: Syntax, name: string) => node.childForFieldName(name);
const span = (node: Syntax) => ({ line: node.startPosition.row + 1, end: node.endPosition.row + 1 });

function bind(scope: Scope, node: Syntax | null, parameters = false) {
  if (!node || /^(?:attribute|member_expression|subscript|subscript_expression)$/.test(node.type)) return;
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier_pattern') {
    scope.names.add(node.text);
  } else if (parameters || /(?:pattern|parameter|tuple|list|splat)/.test(node.type)) {
    for (const child of node.namedChildren) bind(scope, child, parameters);
  }
}

function importNames(node: Syntax): { original: string; local: string }[] {
  if (node.type === 'import_from_statement') {
    const module = field(node, 'module_name');
    return node.namedChildren.filter(child => child.startIndex !== module?.startIndex)
      .flatMap(child => child.type === 'aliased_import'
        ? [{ original: field(child, 'name')?.text || '', local: field(child, 'alias')?.text || '' }]
        : child.type === 'dotted_name' ? [{ original: child.text, local: child.text }] : []);
  }
  const descend = (node: Syntax): { original: string; local: string }[] => {
    if (node.type === 'import_specifier') {
      const original = field(node, 'name')?.text || '';
      return [{ original, local: field(node, 'alias')?.text || original }];
    }
    return node.namedChildren.flatMap(descend);
  };
  return descend(node);
}

function callHandoff(node: Syntax): CallHandoff {
  const args = field(node, 'arguments');
  const inputs = args?.namedChildren.map(argument => argument.text).filter(text => text.length < 56 && reference.test(text)).slice(0, 4) || [];
  const parent = node.parent;
  const consumer = parent && /^(?:arguments|argument_list)$/.test(parent.type) && parent.parent;
  if (consumer && /^(?:call|call_expression)$/.test(consumer.type)) {
    const next = field(consumer, 'function');
    if (next && identifier.test(next.text)) return { inputs, result: { kind: 'pass', name: next.text } };
  }
  if (parent?.type === 'return_statement') return { inputs, result: { kind: 'return' } };
  if (parent && /^(?:assignment|assignment_expression|variable_declarator)$/.test(parent.type)) {
    const place = field(parent, 'left') || field(parent, 'name');
    const value = field(parent, 'right') || field(parent, 'value');
    if (place && value?.startIndex === node.startIndex && reference.test(place.text))
      return { inputs, result: { kind: 'store', name: place.text } };
  }
  return { inputs };
}

function observedHandoff(call: Fact): CallHandoff | undefined {
  if (!call.binding) return undefined;
  try { return JSON.parse(call.binding) as CallHandoff; } catch { return undefined; }
}

// A short selector may return an explicitly supplied option before doing a lookup.
// Record the guard rather than inferring behavior from the function name.
function returnChoice(node: Syntax): ReturnChoice | undefined {
  const body = field(node, 'body');
  const statements = body?.namedChildren.filter(child => child.type !== 'comment') || [];
  const [guard, tail] = statements;
  if (statements.length !== 2 || guard?.type !== 'if_statement' || tail?.type !== 'return_statement' || field(guard, 'alternative')) return undefined;
  const test = field(guard, 'condition')?.namedChildren[0];
  const left = test && field(test, 'left'), right = test && field(test, 'right');
  const branch = field(guard, 'consequence');
  const early = branch?.type === 'statement_block' && branch.namedChildren.length === 1 ? branch.namedChildren[0] : branch;
  const supplied = left?.text || '', other = tail.namedChildren[0];
  const params = field(node, 'parameters')?.namedChildren.map(parameter =>
    (parameter.type === 'identifier' ? parameter : field(parameter, 'left') || field(parameter, 'pattern'))?.text);
  if (!params?.includes(supplied.split('.')[0])) return undefined;
  if (test?.type !== 'binary_expression' || field(test, 'operator')?.type !== '!==' || right?.type !== 'undefined' ||
      !reference.test(supplied) || early?.type !== 'return_statement' || early.namedChildren[0]?.text !== supplied ||
      !other || other.text.length > 140) return undefined;
  const lookup = field(other, 'function');
  if (other.type !== 'call_expression' || lookup?.type !== 'identifier') return undefined;
  const choice: ReturnChoice = { supplied, otherwise: lookup.text };
  for (const argument of field(other, 'arguments')?.namedChildren || []) {
    if (argument.type !== 'member_expression') continue;
    const getter = field(argument, 'object'), property = field(argument, 'property');
    const args = getter?.type === 'call_expression' && field(getter, 'arguments')?.namedChildren;
    if (property?.type === 'property_identifier' && args && args.length === 1 && args[0]?.type === 'identifier' && params.includes(args[0].text)) {
      choice.scope = { subject: args[0].text, field: property.text };
      break;
    }
  }
  return choice;
}

function syntaxFacts(root: Syntax, add: (fact: Observation) => void) {
  const moduleScope: Scope = { names: new Set() };
  const calls: { fact: Observation; scope: Scope }[] = [];
  const work: { node: Syntax; scope: Scope }[] = [{ node: root, scope: moduleScope }];
  while (work.length) {
    const item = work.pop();
    if (!item) break;
    const { node } = item;
    let { scope } = item;
    if (callable.test(node.type)) {
      // A nested declaration shadows outer names, even when it comes after the call.
      if (scope !== moduleScope && /(?:definition|declaration)$/.test(node.type)) bind(scope, field(node, 'name'));
      scope = { names: new Set(), parent: scope };
      bind(scope, field(node, 'parameters') || field(node, 'parameter'), true);
      const choice = returnChoice(node);
      if (choice) add({ kind: 'return-choice', key: 'return-choice', name: choice.supplied, binding: JSON.stringify(choice), ...span(node) });
    }
    if (/^(?:variable_declarator|assignment|assignment_expression|augmented_assignment|named_expression|for_statement|for_in_statement|for_in_clause|class_definition|class_declaration)$/.test(node.type)) {
      bind(scope, field(node, 'name') || field(node, 'left'));
    }
    if (node.type === 'catch_clause' || node.type === 'as_pattern') bind(scope, field(node, 'parameter') || field(node, 'alias'));
    if (node.type === 'import_statement' || node.type === 'import_from_statement') {
      const names = importNames(node).filter(({ original, local }) => identifier.test(original) && identifier.test(local));
      for (const { original, local } of names) {
        if (scope === moduleScope && /^(?:program|module)$/.test(node.parent?.type || '')) add({ kind: 'import', key: 'import:' + local, name: original, ...span(node) });
        else scope.names.add(local);
      }
      if (node.type === 'import_statement') {
        for (const child of node.namedChildren) {
          const local = child.type === 'aliased_import' ? field(child, 'alias')?.text : child.type === 'dotted_name' ? child.text.split('.')[0] : undefined;
          if (local) scope.names.add(local);
          if (child.type === 'import_clause') {
            for (const part of child.namedChildren) {
              if (part.type === 'identifier' || part.type === 'namespace_import') bind(scope, part.type === 'identifier' ? part : part.namedChildren[0] || null);
            }
          }
        }
      }
    }
    if (node.type === 'decorated_definition') {
      const decorated = field(node, 'definition');
      const name = decorated && field(decorated, 'name');
      const surrounding = node.parent?.parent;
      const params = surrounding && field(surrounding, 'parameters');
      if (name && surrounding?.type === 'function_definition' && params) {
        for (const annotation of node.namedChildren.filter(child => child.type === 'decorator')) {
          const call = annotation.namedChildren[0];
          const target = call?.type === 'call' && field(call, 'function');
          const receiver = target && target.type === 'attribute' && field(target, 'object');
          const method = target && target.type === 'attribute' && field(target, 'attribute');
          // A nested Python function exposed on the supplied MCP server.
          if (receiver && receiver.type === 'identifier' && /^(?:prompt|tool)$/.test(method ? method.text : '') &&
              params.namedChildren.some(parameter => parameter.type === 'typed_parameter' &&
                parameter.namedChildren[0]?.text === receiver.text && field(parameter, 'type')?.text === 'FastMCP')) {
            add({ kind: 'expose', key: 'expose:' + (method ? method.text : ''), name: name.text,
              line: surrounding.startPosition.row + 1, end: surrounding.endPosition.row + 1 });
          }
        }
      }
    }
    if (node.type === 'call' || node.type === 'call_expression') {
      const target = field(node, 'function');
      if (target?.type === 'identifier' && scope.parent && identifier.test(target.text)) calls.push({
        fact: { kind: 'call', key: 'call:' + target.text, name: target.text, binding: JSON.stringify(callHandoff(node)), ...span(target) }, scope,
      });
    }
    if (node.type === 'binary_expression' && node.childForFieldName('operator')?.type === '??') {
      const left = node.childForFieldName('left')?.text || '', right = node.childForFieldName('right')?.text || '';
      if (left.includes('.') && reference.test(left) && reference.test(right) && left.length + right.length <= 120) {
        const expression = `${left} ?? ${right}`;
        const binding = node.parent?.type === 'variable_declarator' ? node.parent.childForFieldName('name')?.text : undefined;
        add({ kind: 'fallback', key: 'fallback:' + expression, name: expression, binding,
          line: node.startPosition.row + 1, end: node.endPosition.row + 1 });
      }
    }
    for (const child of [...node.namedChildren].reverse()) work.push({ node: child, scope });
  }
  for (const { fact, scope } of calls) {
    let shadowed = false;
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      if (current.names.has(fact.name)) { shadowed = true; break; }
    }
    if (!shadowed) add(fact);
  }
}

export class Connections {
  private db: Database;
  private parser: InstanceType<typeof project.Indexer>;
  private recent = new Map<string, number>();

  constructor(db: Database, parser = new project.Indexer()) {
    this.db = db;
    this.parser = parser;
    db.exec(SCHEMA);
  }

  progress(graph: Graph) {
    const eligible = Object.keys(graph.files).filter(canScan);
    const hashes = new Map((this.db.prepare('SELECT file,digest FROM connections_files').all() as { file: string; digest: string }[]).map(row => [row.file, row.digest]));
    const notes = this.db.prepare('SELECT COUNT(*) AS saved, MAX(saved) AS lastSaved FROM connections_notes').get() as { saved: number; lastSaved: number | null };
    return { checkedFiles: eligible.filter(file => hashes.get(file) === VERSION + graph.files[file]?.hash).length,
      eligibleFiles: eligible.length, notesSaved: notes.saved, lastNoteAt: notes.lastSaved };
  }

  // A stale scan never replaces an up-to-date index with observations from another revision.
  private async update(graph: Graph, file: string, read: Read) {
    const hash = graph.files[file]?.hash;
    if (!canScan(file) || !hash) return;
    const lookup = this.db.prepare('SELECT digest FROM connections_files WHERE file = ?');
    const indexed = () => (lookup.get(file) as { digest: string } | undefined)?.digest;
    const before = indexed();
    if (before === VERSION + hash) return;
    let text: string;
    try { text = await read(file); } catch { return; }
    if (digest(text) !== hash) return;
    const facts: Fact[] = [];
    if (Buffer.byteLength(text) <= MAX_BYTES) {
      const defs = definitions(graph, file);
      const calls = new Set<string>();
      const counts = new Map<string, number>();
      const add = (fact: Omit<Fact, 'symbol' | 'file' | 'hash'>) => {
        const count = counts.get(fact.kind) || 0;
        if (count >= (fact.kind === 'call' ? 2000 : 240)) return;
        const owner = defs.findLast(def => def.start <= fact.line && def.end >= fact.end);
        if (fact.kind === 'call') {
          const key = `${owner?.start ?? 0}:${fact.name}`;
          if (!owner || calls.has(key)) return;
          calls.add(key);
        }
        counts.set(fact.kind, count + 1);
        facts.push({ ...fact, file, hash, symbol: owner?.name || short(file) });
      };
      const grammar = grammarOf(file);
      if (grammar === 'javascript' || grammar === 'tsx' || grammar === 'python') {
        const { parser } = await this.parser.language(grammar);
        const tree = parser.parse(text);
        try { if (tree) syntaxFacts(tree.rootNode, add); } finally { tree?.delete(); }
      }
      for (const { mode, pattern, line } of fileAccess(text, { lang: grammar })) {
        if (typeof pattern !== 'string' || !/\.[\w-]{1,10}$/.test(pattern) || /[{}\n]/.test(pattern) || pattern.length > 140) continue;
        add({ kind: mode === 'write' ? 'write' : 'read', key: 'path:' + pattern, name: pattern, line, end: line });
      }
    }
    // Reading and parsing finish before taking the writer lock.
    writeTransaction(this.db, () => {
      if (indexed() !== before) return;
      this.db.prepare('DELETE FROM connections_facts WHERE file = ?').run(file);
      const put = this.db.prepare('INSERT INTO connections_facts(file,hash,line,end,symbol,kind,key,name,binding) VALUES (?,?,?,?,?,?,?,?,?)');
      for (const fact of facts) put.run(fact.file, fact.hash, fact.line, fact.end, fact.symbol, fact.kind, fact.key, fact.name, fact.binding ?? null);
      this.db.prepare('INSERT OR REPLACE INTO connections_files(file,digest) VALUES (?,?)').run(file, VERSION + hash);
    });
  }

  async warmNext(graph: Graph, read: Read, latest?: string): Promise<string | undefined> {
    const indexed = new Map((this.db.prepare('SELECT file,digest FROM connections_files').all() as { file: string; digest: string }[]).map(row => [row.file, row.digest]));
    const files = Object.keys(graph.files);
    if (latest && Object.hasOwn(graph.files, latest)) files.unshift(latest);
    const now = Date.now();
    const file = files.find(file => canScan(file) && indexed.get(file) !== VERSION + graph.files[file]?.hash && (this.recent.get(file) ?? 0) <= now);
    if (file) {
      this.recent.set(file, now + 5 * 60_000);
      await this.update(graph, file, read);
    }
    return file;
  }

  async forStep(graph: Graph, anchor: Anchor, read: Read, value = '') {
    const file = anchor.file;
    const imports = (graph.edges || []).filter(edge => edge.imported && (edge.from === file || edge.to === file));
    const adjacent = imports.map(edge => edge.from === file ? edge.to : edge.from);
    const folder = path.posix.dirname(file);
    // The selected file first, then a bounded neighborhood. Idle indexing fills in the rest.
    const neighbors = [...new Set([file, ...adjacent, ...Object.keys(graph.files).filter(candidate => path.posix.dirname(candidate) === folder)])].filter(canScan).slice(0, 14);
    for (const candidate of neighbors) await this.update(graph, candidate, read);
    const matches = this.matched(graph, anchor, value);
    if (value) return matches;
    // The graph can also contain inferred name matches. Require an actual, resolvable import statement for a citation.
    const context = project.resolutionContext(Object.keys(graph.files));
    matches.push(...this.callConnections(graph, anchor, context));
    let imported = 0;
    for (const edge of imports) {
      const from = graph.files[edge.from], to = graph.files[edge.to];
      if (!from?.hash || !to?.hash) continue;
      const statement = from.imports?.find(item => project.resolveImport(edge.from, item, context).includes(edge.to));
      if (!statement) continue;
      const incoming = edge.to === file;
      const related = incoming ? edge.from : edge.to;
      matches.push(this.connection('import', incoming ? 'Imported by ' + short(related) : 'Imports ' + short(related),
        `Import in ${short(edge.from)}.`, related,
        [{ file: edge.from, line: statement.line, end: statement.line, hash: from.hash }]));
      if (++imported >= 18) break;
    }
    return matches;
  }

  private callTarget(graph: Graph, context?: ReturnType<typeof project.resolutionContext>) {
    const byName = this.db.prepare("SELECT * FROM connections_facts WHERE file = ? AND key = ? AND kind = 'import'");
    const sources = new Map<string, ReturnType<typeof definitions>>();
    const defs = (file: string) => {
      if (!sources.has(file)) sources.set(file, definitions(graph, file));
      return sources.get(file) || [];
    };
    return (fact: Fact) => {
      const record = graph.files[fact.file];
      if (!record || record.hash !== fact.hash) return undefined;
      const bindings = (byName.all(fact.file, 'import:' + fact.name) as Fact[]).filter(row => row.hash === fact.hash);
      const topLevel = (file: string, name: string) => defs(file).filter(def => def.name === name && def.kind === 'function'
        && !defs(file).some(owner => ['function', 'method', 'class'].includes(owner.kind) && owner.start < def.start && owner.end >= def.end));
      const bound = bindings[0];
      const local = topLevel(fact.file, fact.name);
      if (!bound) return local.length === 1 ? { file: fact.file, def: local[0] } : undefined;
      if (bindings.length !== 1 || local.length) return undefined;
      const statement = record.imports?.find(item => item.line === bound.line && item.names.includes(bound.name));
      if (!statement) return undefined;
      context ??= project.resolutionContext(Object.keys(graph.files));
      const targets = project.resolveImport(fact.file, statement, context).flatMap((file: string) =>
        topLevel(file, bound.name).map(def => ({ file, def })));
      return targets.length === 1 ? targets[0] : undefined;
    };
  }

  private callConnections(graph: Graph, anchor: Anchor, context: ReturnType<typeof project.resolutionContext>) {
    const target = this.callTarget(graph, context);
    const calls = this.db.prepare("SELECT * FROM connections_facts WHERE file = ? AND kind = 'call' AND line BETWEEN ? AND ? ORDER BY line").all(anchor.file, anchor.line, anchor.end) as Fact[];
    const result: Connection[] = [];
    const seen = new Set<string>();
    for (const call of calls) {
      if (anchor.symbol && call.symbol !== anchor.symbol) continue;
      const resolved = target(call);
      if (!resolved?.def || !graph.files[resolved.file]?.hash || (resolved.file === anchor.file && resolved.def.name === call.symbol)) continue;
      const key = `${resolved.file}:${resolved.def.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const link = this.connection('call', resolved.def.name, `${call.symbol} calls ${resolved.def.name}.`, resolved.file,
        [call, { file: resolved.file, line: resolved.def.start, end: resolved.def.start, hash: graph.files[resolved.file]!.hash, symbol: resolved.def.name }]);
      link.handoff = observedHandoff(call);
      link.callName = call.name;
      result.push(link);
      if (result.length >= 6) break;
    }
    if (!anchor.symbol) return result;
    const incoming = this.db.prepare(`SELECT * FROM connections_facts WHERE kind = 'call' AND key = ?
      ORDER BY (file = ?) DESC, file, line LIMIT 80`).all('call:' + anchor.symbol, anchor.file) as Fact[];
    let callers = 0;
    for (const call of incoming) {
      if (call.file === anchor.file && call.symbol === anchor.symbol || project.isTest(call.file)) continue;
      const resolved = target(call);
      if (resolved?.file !== anchor.file || resolved.def?.start !== anchor.line) continue;
      const link = this.connection('caller', call.symbol, `This function calls ${anchor.symbol}.`, call.file,
        [{ file: anchor.file, line: anchor.line, end: anchor.line, hash: graph.files[anchor.file]!.hash, symbol: anchor.symbol }, call]);
      link.handoff = observedHandoff(call);
      link.callName = call.name;
      result.push(link);
      if (++callers >= 6) break;
    }
    return result;
  }

  async describeCalls(graph: Graph, links: Connection[], read: Read) {
    const sources = new Map<string, Promise<string[] | undefined>>();
    const rowsAt = (file: string, hash: string) => {
      if (graph.files[file]?.hash !== hash) return undefined;
      if (!sources.has(file)) sources.set(file, Promise.resolve().then(() => read(file))
        .then(text => digest(text) === hash ? text.split(/\r?\n/) : undefined).catch(() => undefined));
      return sources.get(file);
    };
    const target = this.callTarget(graph);
    await Promise.all(links.filter(edge => edge.kind === 'call' || edge.kind === 'caller').slice(0, 8).map(async edge => {
      const site = edge.sites[edge.kind === 'call' ? 1 : 0];
      if (!site) return;
      const rows = await rowsAt(site.file, site.hash);
      if (!rows) return;
      const def = definitions(graph, site.file).find(item => item.name === site.symbol && item.start <= site.line && item.end >= site.line);
      if (!def) return;
      edge.overview = docOf(rows, def) || undefined;
      const work = this.db.prepare(`SELECT * FROM connections_facts
        WHERE file = ? AND hash = ? AND symbol = ? AND line BETWEEN ? AND ?
        AND kind IN ('expose', 'read', 'write', 'return-choice') ORDER BY line, rowid LIMIT 24`)
        .all(site.file, site.hash, site.symbol!, def.start, def.end) as Fact[];
      const choice = work.find(fact => fact.kind === 'return-choice')?.binding;
      if (choice) {
        try { edge.choice = JSON.parse(choice) as ReturnChoice; } catch { /* Old indexes can only show the source description. */ }
      }
      const actions = work.filter(fact => fact.kind !== 'return-choice');
      if (actions.length) edge.work = {
        files: actions.filter(fact => fact.kind === 'read' || fact.kind === 'write')
          .map(fact => ({ access: fact.kind as 'read' | 'write', path: fact.name })),
        prompts: actions.filter(fact => fact.key === 'expose:prompt').map(fact => fact.name),
        tools: actions.filter(fact => fact.key === 'expose:tool').map(fact => fact.name),
      };
      // A selector's name rarely explains the thing it picks. The actual lookup's docs can.
      if (!edge.choice) return;
      const calls = this.db.prepare(`SELECT * FROM connections_facts WHERE file = ? AND hash = ? AND symbol = ?
        AND kind = 'call' AND key = ? AND line BETWEEN ? AND ?`).all(site.file, site.hash, def.name,
        'call:' + edge.choice.otherwise, def.start, def.end) as Fact[];
      const lookup = calls.length === 1 && calls[0] && target(calls[0]);
      if (!lookup || !lookup.def) return;
      const hash = graph.files[lookup.file]?.hash;
      if (!hash) return;
      const lookupRows = await rowsAt(lookup.file, hash);
      const overview = lookupRows && docOf(lookupRows, lookup.def);
      if (overview) edge.choice.lookup = { overview, site: { file: lookup.file, hash,
        symbol: lookup.def.name, line: lookup.def.start, end: lookup.def.end } };
    }));
  }

  matched(graph: Graph, anchor: Anchor, value = '') {
    const own = this.db.prepare("SELECT * FROM connections_facts WHERE file = ? AND kind IN ('fallback','read','write') AND line >= ? AND line <= ? ORDER BY line").all(anchor.file, anchor.line, anchor.end) as Fact[];
    const related = this.db.prepare('SELECT * FROM connections_facts WHERE key = ? ORDER BY (file = ?) DESC, file, line LIMIT 48');
    const result = new Map<string, Connection>();
    for (const fact of own) {
      if (fact.hash !== graph.files[fact.file]?.hash || (anchor.symbol && fact.symbol !== anchor.symbol)) continue;
      if (value && fact.binding !== value && !fact.name.split(/[^\w.$]+/).includes(value)) continue;
      for (const other of related.all(fact.key, fact.file) as Fact[]) {
        if (!Object.hasOwn(graph.files, other.file) || other.hash !== graph.files[other.file]?.hash || (other.file === fact.file && other.symbol === fact.symbol)) continue;
        const key = JSON.stringify([fact.key, other.file, other.symbol]);
        if (result.has(key)) continue;
        const fallback = fact.kind === 'fallback';
        const edge = this.connection(fallback ? 'fallback' : 'data', other.symbol,
          fallback ? `Uses the same fallback expression: ${fact.name}.` : `References the same file path: ${fact.name}.`,
          other.file, [fact, other]);
        if (fallback) {
          const [first, second] = fact.name.split(' ?? ');
          if (first && second) {
            edge.rule = { preferred: referenceLabel(first), otherwise: referenceLabel(second) };
            edge.overview = `Both use ${edge.rule.preferred} when it’s set and fall back to ${edge.rule.otherwise} when it’s missing.`;
          }
        } else if ((fact.kind === 'read' || fact.kind === 'write') && (other.kind === 'read' || other.kind === 'write')) {
          edge.sharedFile = { path: fact.name, first: fact.kind, second: other.kind };
        }
        result.set(key, edge);
        if (result.size >= 10) return [...result.values()];
      }
    }
    return [...result.values()];
  }

  unannotated(graph: Graph, preferred: string | undefined, skip: (id: string) => boolean) {
    const shared = this.db.prepare(`SELECT DISTINCT a.file FROM connections_facts a
      WHERE a.kind IN ('fallback','read','write') AND EXISTS (SELECT 1 FROM connections_facts b WHERE b.key = a.key AND (b.file <> a.file OR b.symbol <> a.symbol))
      ORDER BY (a.file = ?) DESC, a.file LIMIT 32`).all(preferred ?? '') as { file: string }[];
    const files = new Set([...(preferred ? [preferred] : []), ...shared.map(row => row.file)]);
    for (const file of files) {
      const match = this.matched(graph, { file, line: 1, end: Number.MAX_SAFE_INTEGER }).find(edge => !edge.note && !skip(edge.id));
      if (match) return match;
    }
    if (preferred && Object.hasOwn(graph.files, preferred)) {
      const context = project.resolutionContext(Object.keys(graph.files));
      for (const def of definitions(graph, preferred).slice(0, 24)) {
        const match = this.callConnections(graph, { file: preferred, symbol: def.name, line: def.start, end: def.end }, context)
          .find(edge => !edge.note && !skip(edge.id));
        if (match) return match;
      }
    }
    return undefined;
  }

  private storedNote(id: string) {
    return (this.db.prepare('SELECT note FROM connections_notes WHERE id = ?').get(id) as { note: string } | undefined)?.note;
  }

  hasStory(id: string): boolean {
    return !!storedAnnotation(this.storedNote(id))?.story;
  }

  private connection(kind: Connection['kind'], title: string, detail: string, related: string, evidence: Source[]): Connection {
    const sites = evidence.map(({ file, line, end, hash }) => ({ file, line, end, hash }));
    const id = digest(JSON.stringify([kind, detail, [...sites].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)]));
    const stored = this.storedNote(id), annotation = storedAnnotation(stored);
    const note = annotation?.comment || stored;
    return { id, kind, title, detail, related, sites: sites.map((site, index) => ({ ...site, symbol: evidence[index]?.symbol })),
      ...(note ? { note } : {}), ...(annotation ? { annotation } : {}) };
  }

  async evidence(connection: Connection, graph: Graph, read: Read, { withContext = false } = {}) {
    const snippets = [];
    const callee = connection.kind === 'call' ? 1 : connection.kind === 'caller' ? 0 : -1;
    const lookup = connection.choice?.lookup?.site;
    for (const [index, site] of (lookup ? [...connection.sites, lookup] : connection.sites).entries()) {
      let text: string | undefined;
      try { if (Object.hasOwn(graph.files, site.file)) text = await read(site.file); } catch { /* Missing source. */ }
      if (text === undefined || digest(text) !== site.hash) {
        if (site === lookup) continue;
        return undefined;
      }
      const rows = text.split(/\r?\n/), start = Math.max(1, site.line - 2);
      const def = (withContext || index === callee) && definitions(graph, site.file).find(item => item.name === site.symbol && item.start <= site.line && item.end >= site.line);
      const context = withContext && def ? {
        description: docOf(rows, def) || undefined,
        // The first lines show what comes in. The last lines often show what goes back.
        start: rows.slice(def.start - 1, Math.min(def.end, def.start + 11)).map(row => row.slice(0, 180)).join('\n'),
        end: def.end > def.start + 11 ? rows.slice(Math.max(def.start + 11, def.end - 5), def.end).map(row => row.slice(0, 180)).join('\n') : undefined,
      } : undefined;
      const end = !withContext && index === callee && def ? Math.min(def.end, site.line + 21) : Math.min(site.end + 2, site.line + 20);
      snippets.push({ ...(context ? { context } : {}), file: site.file, line: site.line, end: site.end, symbol: site.symbol, language: graph.files[site.file]?.language,
        lines: rows.slice(start - 1, end).map((text, index) => ({
          number: start + index, text: text.slice(0, 400), matched: start + index >= site.line && start + index <= site.end,
        })) });
    }
    return snippets;
  }

  saveNote(id: string, note: string | ConnectionAnnotation) {
    const stored = typeof note === 'string' ? note : JSON.stringify(note);
    return writeTransaction(this.db, () => {
      const existing = this.storedNote(id);
      if (existing && (typeof note === 'string' || !note.story || storedAnnotation(existing)?.story)) return false;
      this.db.prepare('INSERT INTO connections_notes (id,note,saved) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET note=excluded.note, saved=excluded.saved').run(id, stored, Date.now());
      this.db.exec('DELETE FROM connections_notes WHERE id IN (SELECT id FROM connections_notes ORDER BY saved DESC LIMIT -1 OFFSET 512)');
      return true;
    });
  }
}
