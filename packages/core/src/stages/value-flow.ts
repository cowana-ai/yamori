import path from 'node:path';
import engine from '../engine/engine.cjs';
import project from '../project/graph.cjs';
import { definitions } from './callgraph.ts';

interface Node {
  type: string;
  text: string;
  startIndex: number;
  endIndex: number;
  startPosition: { row: number };
  endPosition: { row: number };
  namedChildren: Node[];
  parent: Node | null;
  childForFieldName(name: string): Node | null;
}

type Location = { file: string; line: number; end: number };
type Value = { id: string; name: string; site: Location; kind: string };
type Connection = {
  from?: string;
  to?: string;
  title: string;
  site: Location;
  condition?: string;
  boundary?: string;
  call?: Call;
};
type Call = { name: string; index?: number; keyword?: string; result?: boolean; indirect?: boolean };
type Scope = { parent?: Scope; names: Map<string, string> };
type Entry = { file: string; symbol: string; line: number };
type Argument = { site: Location; call: Call; line: number; value?: string; producer?: Call };
type CallSite = { entry: Entry; name: string; line: number };
type Model = {
  entry: Entry;
  hash: string;
  span: Location;
  values: Map<string, Value>;
  edges: Connection[];
  params: string[];
  namedParams: Set<string>;
  args: Argument[];
  result?: string;
};

const field = (node: Node | undefined | null, name: string) => node?.childForFieldName(name) || undefined;
const idOf = (node: Node) => node.startIndex + ':' + node.endIndex;
const ownLine = (node: Node) => node.startPosition.row + 1;
const compact = (text: string, limit = 110) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
};
const fn =
  /^(?:function_definition|function_declaration|generator_function_declaration|function_expression|generator_function|arrow_function|method_definition|lambda)$/;
const member = /^(?:member_expression|attribute)$/;
const simpleName = /^[A-Za-z_$][\w$]*$/;
const assignment =
  /^(?:assignment|assignment_expression|augmented_assignment|augmented_assignment_expression|variable_declarator)$/;
const callType = /^(?:call|call_expression|new_expression)$/;

function locate(root: Node, symbol: string, line: number): Node | undefined {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop() as Node;
    const parent = node.parent;
    const wrapper =
      parent && ['decorated_definition', 'variable_declarator', 'export_statement'].includes(parent.type)
        ? parent
        : node;
    if (ownLine(wrapper) > line + 1 || node.endPosition.row + 1 < line) continue;
    const name = field(node, 'name') || (parent?.type === 'variable_declarator' ? field(parent, 'name') : undefined);
    if (fn.test(node.type) && name?.text === symbol) return node;
    stack.push(...node.namedChildren.slice().reverse());
  }
  return undefined;
}

function pathParts(node: Node | undefined): string[] | undefined {
  if (!node) return undefined;
  if (node.type === 'identifier' || node.type === 'this') return [node.text];
  if (!member.test(node.type)) return undefined;
  const base = pathParts(field(node, 'object'));
  const prop = field(node, 'property') || field(node, 'attribute');
  return base && prop && simpleName.test(prop.text) ? [...base, prop.text] : undefined;
}

type Binding = { node: Node; path: string[]; fallback?: Node };
function bindings(node: Node | undefined, prefix: string[] = []): Binding[] {
  if (!node) return [];
  if (/^(?:identifier|shorthand_property_identifier_pattern)$/.test(node.type)) return [{ node, path: prefix }];
  if (
    /^(?:default_parameter|typed_default_parameter|required_parameter|optional_parameter|typed_parameter|assignment_pattern|object_assignment_pattern)$/.test(
      node.type,
    )
  ) {
    const fallback = field(node, 'value') || field(node, 'right');
    const target = field(node, 'name') || field(node, 'pattern') || field(node, 'left') || node.namedChildren[0];
    return bindings(target, prefix).map((binding) => (fallback ? { ...binding, fallback } : binding));
  }
  if (node.type === 'pair_pattern') {
    const key = field(node, 'key');
    return key && simpleName.test(key.text) ? bindings(field(node, 'value'), [...prefix, key.text]) : [];
  }
  if (node.type === 'object_pattern') {
    return node.namedChildren.flatMap((child) =>
      child.type === 'shorthand_property_identifier_pattern' || child.type === 'object_assignment_pattern'
        ? bindings(child, [...prefix, (field(child, 'left') || child).text])
        : bindings(child, prefix),
    );
  }
  if (/^(?:array_pattern|tuple_pattern|pattern_list|list_pattern)$/.test(node.type)) {
    let index = 0;
    const children = (node as Node & { children?: Node[] }).children || node.namedChildren;
    return children.flatMap((child) => {
      if (child.type === ',') index++;
      return bindings(child, [...prefix, String(index)]);
    });
  }
  if (node.type === 'rest_pattern' || node.type === 'list_splat_pattern' || node.type === 'dictionary_splat_pattern')
    return bindings(node.namedChildren[0], prefix);
  return [];
}

function syntaxModel(root: Node, entry: Entry, hash: string, python: boolean): Model | undefined {
  const selected = locate(root, entry.symbol, entry.line);
  const body = field(selected, 'body');
  if (!selected || !body) return undefined;
  const bodyStart = body.startIndex;
  const site = (node: Node): Location => ({ file: entry.file, line: ownLine(node), end: node.endPosition.row + 1 });
  const model: Model = {
    entry,
    hash,
    span: site(selected),
    values: new Map(),
    edges: [],
    params: [],
    namedParams: new Set(),
    args: [],
  };
  const main: Scope = { names: new Map() };
  const scopes = new Map<string, Scope>();
  const nodes: Node[] = [];
  const declare = (scope: Scope, name: string) => {
    if (!scope.names.has(name)) scope.names.set(name, 'binding:' + scopes.size + ':' + name);
  };
  const params =
    field(selected, 'parameters')?.namedChildren ||
    [field(selected, 'parameter')].filter((node): node is Node => !!node);
  for (const param of params) for (const binding of bindings(param)) declare(main, binding.node.text);
  const makeScopes = (node: Node, outer: Scope) => {
    if (fn.test(node.type)) {
      if (!python && node.type === 'function_declaration') {
        const name = field(node, 'name');
        if (name) declare(outer, name.text);
      }
      return;
    }
    if (node.type === 'class_definition' || node.type === 'class_declaration') return;
    const scope =
      !python && /^(?:statement_block|for_statement|for_in_statement|catch_clause|switch_body)$/.test(node.type)
        ? { parent: outer, names: new Map<string, string>() }
        : outer;
    scopes.set(idOf(node), scope);
    nodes.push(node);
    if (node.type === 'variable_declarator' || (python && assignment.test(node.type))) {
      const target = field(node, 'name') || field(node, 'left');
      const owner = python || node.parent?.type === 'variable_declaration' ? main : scope;
      for (const binding of bindings(target)) declare(owner, binding.node.text);
    }
    if (!python && node.type === 'catch_clause')
      for (const binding of bindings(field(node, 'parameter'))) declare(scope, binding.node.text);
    for (const child of node.namedChildren) makeScopes(child, scope);
  };
  makeScopes(body, main);
  function bindingId(name: string, scope: Scope | undefined): string {
    for (let cursor = scope; cursor; cursor = cursor.parent) {
      const found = cursor.names.get(name);
      if (found) return found;
    }
    return 'outside:' + name;
  }
  function value(parts: string[], at: Node, scope = scopes.get(idOf(at)) || main) {
    const first = parts[0];
    if (!first) return undefined;
    const rootId = bindingId(first, scope);
    const id = rootId + (parts.length > 1 ? '.' + parts.slice(1).join('.') : '');
    if (!model.values.has(id))
      model.values.set(id, {
        id,
        name: parts.join('.'),
        site: site(at),
        kind: parts.length > 1 ? 'Field' : rootId.startsWith('outside:') ? 'Outside this function' : 'Value',
      });
    return id;
  }
  function ref(node: Node | undefined) {
    const parts = pathParts(node);
    return node && parts ? value(parts, node) : undefined;
  }
  function refs(node: Node): string[] {
    const reference = ref(node);
    if (reference) return [reference];
    if (fn.test(node.type) || /(?:string|comment|type_annotation|type_identifier|property_identifier)/.test(node.type))
      return [];
    if (callType.test(node.type)) return field(node, 'arguments')?.namedChildren.flatMap(refs) || [];
    return node.namedChildren.flatMap(refs);
  }
  function guard(at: Node) {
    const conditions: string[] = [];
    let child = at;
    for (let cursor = at.parent; cursor && cursor.startIndex >= bodyStart; child = cursor, cursor = cursor.parent) {
      const condition = field(cursor, 'condition');
      if (!condition) continue;
      const under = (node: Node | undefined) =>
        !!node && node.startIndex <= child.startIndex && node.endIndex >= child.endIndex;
      if (under(field(cursor, 'consequence') || field(cursor, 'body'))) conditions.unshift(compact(condition.text));
      else if (under(field(cursor, 'alternative'))) conditions.unshift('otherwise (' + compact(condition.text) + ')');
    }
    return conditions.length ? 'When ' + conditions.join(' and ') : undefined;
  }
  const relationship = (at: Node, data: Omit<Connection, 'site' | 'condition'>, condition = guard(at)) => {
    model.edges.push({ ...data, site: site(at), ...(condition ? { condition } : {}) });
  };
  function callName(node: Node) {
    const callee = field(node, 'function') || field(node, 'constructor');
    const raw = callee?.text || 'call';
    const name = compact(raw, 70);
    return {
      name,
      indirect: !simpleName.test(raw) || bindingId(raw, scopes.get(idOf(node)) || main).startsWith('binding:'),
    };
  }
  function connect(to: string, expression: Node, at: Node, suffix: string[] = [], condition = guard(at)) {
    if (
      /^(?:await|await_expression|parenthesized_expression)$/.test(expression.type) &&
      expression.namedChildren.length === 1
    ) {
      connect(to, expression.namedChildren[0] as Node, at, suffix, condition);
      return;
    }
    const direct = pathParts(expression);
    if (direct) {
      const from = value([...direct, ...suffix], expression);
      if (from !== to) relationship(at, { from, to, title: 'Take ' + [...direct, ...suffix].join('.') }, condition);
      return;
    }
    const left = field(expression, 'left'),
      right = field(expression, 'right');
    if (
      expression.type === 'binary_expression' &&
      left &&
      right &&
      (field(expression, 'operator')?.text || expression.text.slice(left.text.length, -right.text.length).trim()) ===
        '??'
    ) {
      const conditionOf = (part: string) => (condition ? condition + ' and ' + part : 'When ' + part);
      connect(to, left, left, suffix, conditionOf(compact(left.text) + ' is present'));
      connect(to, right, right, suffix, conditionOf(compact(left.text) + ' is null or undefined'));
      return;
    }
    if (/^(?:object|dictionary)$/.test(expression.type) && !suffix.length) {
      const object = model.values.get(to);
      for (const part of expression.namedChildren) {
        const key = field(part, 'key');
        const rhs = field(part, 'value');
        const name =
          key?.text.replace(/^['"]|['"]$/g, '') || (part.type === 'shorthand_property_identifier' ? part.text : '');
        if (name && simpleName.test(name) && object) {
          const property = value([...object.name.split('.'), name], at);
          if (!property) continue;
          if (rhs) connect(property, rhs, part, [], condition);
          else
            relationship(
              part,
              { from: value([name], part), to: property, title: 'Set ' + object.name + '.' + name },
              condition,
            );
          relationship(part, { from: property, to, title: 'Include ' + name + ' in ' + object.name }, condition);
        } else if (/^(?:spread_element|dictionary_splat)$/.test(part.type)) {
          const inner = part.namedChildren[0];
          for (const from of inner ? refs(inner) : [])
            relationship(part, { from, to, title: 'Copy fields from ' + model.values.get(from)?.name }, condition);
        } else
          relationship(
            part,
            { to, title: 'Computed object field', boundary: 'The field name cannot be traced statically.' },
            condition,
          );
      }
      return;
    }
    if (callType.test(expression.type)) {
      const call = callName(expression);
      relationship(
        expression,
        {
          to,
          title: 'Read the result of ' + call.name + '()',
          call: { ...call, result: true },
          ...(suffix.length ? { boundary: 'The returned field cannot be identified statically.' } : {}),
        },
        condition,
      );
      return;
    }
    const dependencies = [...new Set(refs(expression))].filter((from) => from !== to);
    const indexed = /^(?:subscript|subscript_expression)$/.test(expression.type);
    const literal = /^(?:string|number|integer|float|true|false|none|null|undefined)$/.test(expression.type);
    for (const from of dependencies.length ? dependencies : [undefined])
      relationship(
        at,
        {
          from,
          to,
          title: indexed
            ? 'Use in the lookup ' + compact(expression.text)
            : literal
              ? 'Set to ' + compact(expression.text)
              : 'Combine values in ' + compact(expression.text),
          ...(indexed ? { boundary: 'The selected entry depends on the lookup at runtime.' } : {}),
          ...(!indexed && !literal && !dependencies.length
            ? { boundary: 'This expression cannot be traced statically.' }
            : {}),
        },
        condition,
      );
  }
  let positional = true;
  for (const param of params) {
    if (param.type === 'positional_separator') continue;
    const variadic = /(?:splat|rest_pattern|keyword_separator)/.test(param.type);
    if (variadic) positional = false;
    const locals = bindings(param);
    const first = locals[0];
    const plain = !variadic && first && locals.length === 1 && !first.path.length ? first.node.text : '';
    if (plain) model.namedParams.add(plain);
    model.params.push(positional ? plain : '');
    for (const item of locals) {
      const to = value([item.node.text], item.node);
      if (!to) continue;
      const record = model.values.get(to);
      if (record) record.kind = 'Input';
      relationship(param, {
        to,
        title: item.path.length
          ? 'Read ' + item.path.join('.') + ' from the input'
          : 'Receive ' + item.node.text + ' as an input',
      });
      if (item.fallback) connect(to, item.fallback, item.fallback, [], 'When this input is omitted');
    }
  }
  for (const node of nodes) {
    if (assignment.test(node.type)) {
      const lhs = field(node, 'name') || field(node, 'left'),
        rhs = field(node, 'value') || field(node, 'right');
      if (!lhs || !rhs) continue;
      const left = ref(lhs);
      if (left && /^(?:augmented_assignment|augmented_assignment_expression)$/.test(node.type)) {
        const operands = [...new Set(refs(rhs))].filter((from) => from !== left);
        for (const from of operands.length ? operands : [undefined])
          relationship(node, {
            from,
            to: left,
            title: 'Update ' + (model.values.get(left)?.name || lhs.text) + ' using ' + compact(rhs.text),
            boundary: 'This update also uses the previous value.',
          });
      } else if (left) connect(left, rhs, node);
      else
        for (const { node: target, path: suffix, fallback } of bindings(lhs)) {
          const id = value([target.text], target);
          if (!id) continue;
          connect(id, rhs, node, suffix);
          if (fallback) connect(id, fallback, fallback, [], 'When this field is missing');
        }
    } else if (
      node.type === 'return_statement' ||
      (node === body && selected.type === 'arrow_function' && body.type !== 'statement_block')
    ) {
      const expression = node.type === 'return_statement' ? node.namedChildren[0] : node;
      if (!expression) continue;
      model.result = 'return';
      model.values.set('return', { id: 'return', name: 'Return value', kind: 'Output', site: site(node) });
      connect('return', expression, node);
    }
    if (callType.test(node.type)) {
      const call = callName(node);
      const args = field(node, 'arguments')?.namedChildren || [];
      const uncertain = args.some((arg) => /(?:splat|spread)/.test(arg.type));
      args.forEach((arg, index) => {
        const keyword = field(arg, 'name')?.text;
        const actual = arg.type === 'keyword_argument' ? field(arg, 'value') || arg : arg;
        if (!uncertain && !call.indirect) {
          const direct = ref(actual);
          const producer = callType.test(actual.type) ? callName(actual) : undefined;
          if (direct || producer) model.args.push({ site: site(actual), call: { ...call, index, keyword }, line: ownLine(node), value: direct, producer });
        }
        for (const from of new Set(refs(actual))) {
          relationship(arg, {
            from,
            title: 'Pass into ' + call.name + '()' + (keyword ? ' as ' + keyword : ''),
            call: { ...call, index, ...(keyword ? { keyword } : {}), indirect: uncertain || call.indirect },
            ...(actual === arg && !pathParts(actual)
              ? { boundary: 'The argument is combined with other data here.' }
              : {}),
          });
        }
      });
    } else if (/^(?:if_statement|elif_clause|while_statement)$/.test(node.type)) {
      const condition = field(node, 'condition');
      if (condition)
        for (const from of new Set(refs(condition)))
          relationship(condition, { from, title: 'Check ' + compact(condition.text) });
    }
  }
  const written = new Set(model.edges.map((edge) => edge.to));
  for (const item of model.values.values()) {
    if (item.kind !== 'Field' || written.has(item.id)) continue;
    const separator = item.id.indexOf('.');
    const base = model.values.get(item.id.slice(0, separator));
    if (base)
      model.edges.push({
        from: base.id,
        to: item.id,
        title: 'Read ' + item.name.slice(item.name.indexOf('.') + 1) + ' from ' + base.name,
        site: item.site,
      });
    else
      model.edges.push({
        to: item.id,
        title: 'Read ' + item.name,
        site: item.site,
        boundary: 'The object comes from outside this function.',
      });
  }
  return model;
}

type Graph = {
  files: Record<string, { hash?: string; language?: string }>;
  edges?: { from: string; to: string; names?: string[] }[];
};
type Read = (file: string) => Promise<string>;
type Target = { entry: Entry; id: string; hop: number; hash: string };
type Session = {
  root: Entry;
  rootHash: string;
  selections: Map<string, Target>;
  evidence: Map<string, { site: Location; span: Location; hash: string }>;
};

export class ValueFlow {
  private cache = new Map<string, Model>();
  private sessions = new Map<string, Session>();
  private parser: InstanceType<typeof project.Indexer>;
  constructor(parser = new project.Indexer()) {
    this.parser = parser;
  }

  private async model(graph: Graph, entry: Entry, read: Read): Promise<Model | undefined> {
    if (!Object.hasOwn(graph.files, entry.file)) return undefined;
    const extension = path.extname(entry.file).toLowerCase() as keyof typeof project.GRAMMAR_FOR;
    const grammar = project.GRAMMAR_FOR[extension];
    if (!['python', 'javascript', 'tsx'].includes(grammar)) return undefined;
    const text = await read(entry.file);
    if (text.length > 500_000) return undefined;
    const hash = engine.hash(text);
    const key = JSON.stringify([entry, hash]);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const { parser } = await this.parser.language(grammar);
    const tree = parser.parse(text);
    try {
      const found = tree && syntaxModel(tree.rootNode, entry, hash, grammar === 'python');
      if (!found) return undefined;
      if (this.cache.size >= 16) this.cache.delete(this.cache.keys().next().value || '');
      this.cache.set(key, found);
      return found;
    } finally {
      tree?.delete();
    }
  }

  private callee(graph: Graph, model: Model, name: string): Entry | undefined {
    const file = model.entry.file;
    const indexed = graph.files[file]?.hash;
    const imports = !indexed || indexed === model.hash ? graph.edges || [] : [];
    const files = new Set([
      file,
      ...imports.filter((edge) => edge.from === file && edge.names?.includes(name)).map((edge) => edge.to),
    ]);
    const matches = [...files].flatMap((file) =>
      definitions(graph, file)
        .filter((def) => def.name === name && def.kind === 'function')
        .map((def) => ({ file, symbol: name, line: def.start })),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  // Start at the actual argument on the selected call. Follow local assignments, return
  // values, and incoming arguments without guessing a file from the variable's spelling.
  async noteReferences(graph: Graph, call: CallSite, read: Read, callers: (entry: Entry) => Promise<CallSite[]>) {
    const root = await this.model(graph, call.entry, read).catch(() => undefined);
    if (!root) return [];
    const parents = new Map<string, Promise<CallSite[]>>();
    const models = new Map<string, Promise<Model | undefined>>();
    const load = (entry: Entry) => {
      const key = JSON.stringify(entry);
      if (!models.has(key)) {
        if (models.size >= 12) return Promise.resolve(undefined);
        models.set(key, this.model(graph, entry, read).catch(() => undefined));
      }
      return models.get(key)!;
    };
    const reachingWrites = (model: Model, id: string, before: number) => {
      const candidates = model.edges.filter(edge => edge.to === id && edge.site.line <= before &&
        !/^Receive |^Read .* from the input$/.test(edge.title));
      const last = Math.max(0, ...candidates.filter(edge => !edge.condition).map(edge => edge.site.line));
      return { last, writes: candidates.filter(edge => edge.site.line >= last) };
    };
    const returnSites = (model: Model | undefined) => {
      if (!model?.result) return [];
      const sites: Location[] = [], seen = new Set<string>();
      const queue = model.edges.filter(edge => edge.to === model.result);
      while (queue.length && seen.size < 20) {
        const edge = queue.shift()!;
        if (edge.call?.result) sites.push(edge.site);
        if (!edge.from) continue;
        const key = edge.from + ':' + edge.site.line;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(...reachingWrites(model, edge.from, edge.site.line).writes);
      }
      return sites;
    };
    const found = root.args.filter(arg => arg.call.name === call.name && arg.line === call.line && arg.value);
    return Promise.all(found.slice(0, 8).map(async arg => {
      const subject = root.values.get(arg.value!);
      if (!subject) return undefined;
      const seen = new Set<string>();
      const evidence = new Map<string, { entry: Entry; entire: boolean }>();
      let binding = subject.site;
      let complete = true;
      const traceCall = (model: Model, producer: Call, entire: boolean) => {
        const callee = !producer.indirect && this.callee(graph, model, producer.name);
        if (!callee) { complete = false; return; }
        const key = callee.file + '#' + callee.symbol;
        evidence.set(key, { entry: callee, entire: entire || !!evidence.get(key)?.entire });
        if (!entire) complete = false;
      };
      const walk = async (model: Model, id: string, before: number, depth: number, entire = true): Promise<void> => {
        const key = JSON.stringify([model.entry, id, before, entire]);
        if (seen.has(key)) return;
        if (depth > 5 || seen.size >= 18) { complete = false; return; }
        seen.add(key);
        // Later unconditional writes replace earlier ones. Conditions may leave more than one origin.
        const { last, writes } = reachingWrites(model, id, before);
        if (writes.length) {
          if (model === root && id === arg.value) binding = writes.at(-1)!.site;
          for (const edge of writes) {
            // A tuple element or object field may come from the same helper without
            // containing the file that helper read. Keep the code reference only.
            const whole = entire && !edge.boundary && (!!edge.call?.result || !edge.title.startsWith('Read '));
            if (edge.call?.result) traceCall(model, edge.call, whole);
            else if (edge.from) await walk(model, edge.from, edge.site.line, depth + 1, whole);
            else if (edge.boundary) complete = false;
          }
          if (last || model.values.get(id)?.kind !== 'Input') {
            if (!last) complete = false;
            return;
          }
        }
        const value = model.values.get(id);
        if (value?.kind !== 'Input') {
          complete = false;
          return;
        }
        const parentKey = JSON.stringify(model.entry);
        if (!parents.has(parentKey)) parents.set(parentKey, callers(model.entry).catch(() => []));
        const incoming = await parents.get(parentKey)!;
        if (!incoming.length) complete = false;
        for (const parent of incoming.slice(0, 4)) {
          const owner = await load(parent.entry);
          const inputs = owner?.args.filter(item => item.call.name === parent.name && item.line === parent.line &&
            (item.call.keyword ? item.call.keyword === value.name : model.params[item.call.index!] === value.name));
          if (!owner || !inputs?.length) { complete = false; continue; }
          for (const input of inputs) {
            if (input.producer) traceCall(owner, input.producer, entire);
            else if (input.value) await walk(owner, input.value, input.site.line, depth + 1, entire);
          }
        }
        if (incoming.length > 4) complete = false;
      };
      await walk(root, subject.id, arg.site.line, 0);
      const origins = await Promise.all([...evidence.values()].map(async ({ entry, entire }) => ({
        ...entry, returnSites: entire ? returnSites(await load(entry)) : [],
      })));
      return { name: subject.name, binding, origins, complete };
    })).then(items => items.filter(item => item !== undefined));
  }

  async ask(
    graph: Graph,
    root: Entry,
    read: Read,
    input: { target?: string; evidence?: string; start?: number; end?: number; full?: boolean },
  ) {
    const rootModel = await this.model(graph, root, read);
    if (!rootModel) return { status: input.target || input.evidence ? 'changed' : 'unsupported' };
    const key = JSON.stringify(root);
    let session = this.sessions.get(key);
    if (!session || session.rootHash !== rootModel.hash) {
      if (input.target || input.evidence) return { status: 'changed' };
      session = { root, rootHash: rootModel.hash, selections: new Map(), evidence: new Map() };
      if (this.sessions.size >= 16) this.sessions.delete(this.sessions.keys().next().value || '');
      this.sessions.set(key, session);
    }
    const save = (target: Target) => {
      const id = JSON.stringify([target.entry, target.id, target.hop, target.hash]);
      session.selections.set(id, target);
      return id;
    };
    if (input.evidence) {
      const evidence = session.evidence.get(input.evidence);
      if (!evidence) return { status: 'changed' };
      const text = await read(evidence.site.file);
      if (engine.hash(text) !== evidence.hash) return { status: 'changed' };
      const { file, line, end } = evidence.site,
        rows = text.split(/\r?\n/);
      const start = input.full ? Math.min(line, evidence.span.line) : Math.max(1, line - 2);
      const finish = Math.min(
        rows.length,
        input.full ? Math.max(end, evidence.span.end) : Math.min(line + 61, end + 2),
      );
      return {
        status: 'found',
        source: {
          file,
          line,
          end,
          language: graph.files[file]?.language,
          truncated: finish < end,
          lines: rows.slice(start - 1, finish).map((text, index) => ({
            number: start + index,
            text,
            matched: start + index >= line && start + index <= end,
          })),
        },
      };
    }
    if (!input.target) {
      const nearby = new Map<string, number>();
      const start = input.start, end = input.end ?? start;
      if (start && end) {
        for (const edge of rootModel.edges) {
          if (edge.site.line > end || edge.site.end < start) continue;
          for (const id of [edge.from, edge.to]) {
            if (id && !nearby.has(id)) nearby.set(id, Math.max(start, edge.site.line));
          }
        }
      }
      const priority = (value: Value) =>
        (nearby.has(value.id) || (start && end && value.site.line >= start && value.site.line <= end) ? -8 : 0) +
        (value.kind === 'Value' ? 0 : value.kind === 'Field' ? 1 : value.kind === 'Input' ? 2 : 3);
      const values = [...rootModel.values.values()].sort(
        (a, b) => priority(a) - priority(b) || a.site.line - b.site.line,
      );
      return {
        status: 'found',
        candidates: values
          .slice(0, 180)
          .map((value) => ({
            name: value.name,
            kind: value.kind,
            line: nearby.get(value.id) ?? value.site.line,
            target: save({ entry: root, id: value.id, hop: 0, hash: rootModel.hash }),
          })),
      };
    }
    const target = session.selections.get(input.target);
    if (!target) return { status: 'changed' };
    const model = target.hop === 0 ? rootModel : await this.model(graph, target.entry, read);
    if (!model || model.hash !== target.hash) return { status: 'changed' };
    const value = model.values.get(target.id);
    if (!value) return { status: 'changed' };
    const directions = async (incoming: boolean) => {
      const queue = [{ id: target.id, depth: 0 }],
        seen = new Set<string>([target.id]),
        emitted = new Set<Connection>();
      const rows = [];
      while (queue.length && rows.length < 18) {
        const current = queue.shift();
        if (!current) break;
        for (const edge of model.edges) {
          if ((incoming ? edge.to : edge.from) !== current.id || emitted.has(edge)) continue;
          emitted.add(edge);
          const other = incoming ? edge.from : edge.to,
            connected = other && model.values.get(other);
          if (connected && !seen.has(connected.id) && current.depth < 2) {
            queue.push({ id: connected.id, depth: current.depth + 1 });
            seen.add(connected.id);
          }
          let follow = connected ? { name: connected.name, target: save({ ...target, id: connected.id }) } : undefined;
          let boundary = edge.boundary;
          if (edge.call && !boundary) {
            const callee =
              target.hop === 0 && !edge.call.indirect ? this.callee(graph, model, edge.call.name) : undefined;
            const next = callee && (await this.model(graph, callee, read).catch(() => undefined));
            const param = edge.call.keyword
              ? next?.namedParams.has(edge.call.keyword) && edge.call.keyword
              : edge.call.index !== undefined && next?.params[edge.call.index];
            const destination = edge.call.result
              ? next?.values.get(next.result || '')
              : param &&
                [...(next?.values.values() || [])].find((item) => item.kind === 'Input' && item.name === param);
            if (next && destination)
              follow = {
                name: next.entry.symbol + ' › ' + destination.name,
                target: save({ entry: next.entry, id: destination.id, hop: 1, hash: next.hash }),
              };
            else
              boundary = target.hop
                ? 'This view follows one call at a time.'
                : 'Yamori can’t resolve this call or argument uniquely.';
          }
          const evidence = JSON.stringify([edge.site, model.hash, edge.from, edge.to, edge.title, edge.condition]);
          session.evidence.set(evidence, { site: edge.site, span: model.span, hash: model.hash });
          const title = !incoming && connected && edge.title.startsWith('Take ') ? 'Set ' + connected.name : edge.title;
          rows.push({
            title,
            condition: edge.condition,
            boundary,
            site: edge.site,
            evidence,
            follow,
            depth: current.depth,
          });
          if (rows.length >= 18) break;
        }
      }
      return rows;
    };
    const [origins, uses] = await Promise.all([directions(true), directions(false)]);
    const currentHash = engine.hash(await read(model.entry.file));
    if (currentHash !== model.hash || (target.hop && engine.hash(await read(root.file)) !== rootModel.hash))
      return { status: 'changed' };
    return { status: 'found', trace: { name: value.name, kind: value.kind, site: value.site, origins, uses } };
  }
}
