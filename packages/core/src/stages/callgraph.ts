// A function-level call tree for one part, built locally (no AI): from the
// part's entry function, what each function calls, defines inside itself (tool
// handlers registered in a function, closures) and uses from other files, with
// the first line of its docstring or leading comment. This is what lets the
// mapper see the real flow of a part instead of only file notes.
const STEP_KINDS = new Set(['function', 'method', 'class', 'block']);
const LIMITS = { nodes: 160, depth: 10, doc: 220 };

// Code without comments and string literals, so names in docstrings, log
// messages and prompts are not mistaken for calls.
function codeOnly(text: any) {
  return text
    .replace(/[rRbBuUfF]{0,2}("""|''')[\s\S]*?\1/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, ' ')
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, ' ')
    .replace(/(^|[^:\w])\/\/.*$/gm, '$1')
    .replace(/(^|\s)#.*$/gm, '$1');
}
const byStart = (a: any, b: any) => (a.start || a.line) - (b.start || b.line);
function definitions(graph: any, file: any) {
  const seen = new Set();
  return [...(graph.files[file]?.defs || []), ...(graph.files[file]?.blocks || [])].filter(def => STEP_KINDS.has(def.kind) && !seen.has(def.name + ':' + def.line) && seen.add(def.name + ':' + def.line)).map(def => ({ ...def, start: def.start || def.line, end: def.end || def.line })).sort(byStart);
}

// The first sentence of a function's docstring (Python) or leading comment (JS/TS/Go/Rust/Java).
function docOf(lines: any, def: any) {
  const clip = (text: any) => text.replace(/\s+/g, ' ').trim().slice(0, LIMITS.doc);
  for (let i = def.line; i < Math.min(lines.length, def.line + 12); i++) {
    const match: any = /^\s*[rRbBuU]?("""|''')(.*)$/.exec(lines[i]);
    if (match) {
      let text = match[2];
      if (!text!.includes(match[1]!)) for (let j = i + 1; j < Math.min(lines.length, i + 8) && !text!.trim(); j++) text = lines[j].includes(match[1]) ? lines[j].split(match[1])[0] : lines[j];
      return clip(text!.split(match[1])[0]);
    }
    if (/^\s*(def |class |async def |@)/.test(lines[i]) && i > def.line) break;
  }
  const above = [];
  for (let i = def.start - 2; i >= Math.max(0, def.start - 12); i--) {
    const line = lines[i].trim();
    if (/^(\/\/|\*|\/\*\*|\/\*|#)/.test(line) && !/^#!/.test(line)) above.unshift(line.replace(/^(\/\*\*|\/\*|\*\/|\*|\/\/|#)\s?/, '').replace(/\*\/$/, ''));
    else if (line.startsWith('@')) continue;
    else break;
  }
  return clip(above.filter(Boolean).join(' '));
}

/**
 * texts: Map(file → source). files: the part's files (search scope).
 * Returns { nodes: [{ id, file, symbol, line, end, doc, depth, calls: [id], inside: id? }], reached: Set(id) }.
 */
function callTree(graph: any, texts: any, files: any, entryFile: any, entrySymbol: any, { maxNodes = LIMITS.nodes, maxDepth = LIMITS.depth }: any = {}) {
  const scope = new Set(files.filter((file: any) => texts.has(file)));
  const defs = new Map([...scope].map(file => [file, definitions(graph, file)]));
  const lines = new Map([...scope].map(file => [file, texts.get(file).split('\n')]));
  const id = (file: any, def: any) => file + '#' + def.name + ':' + def.start;
  // Names a file imports, and from where.
  const imports = new Map();
  for (const edge of graph.edges || []) if (scope.has(edge.from) && scope.has(edge.to)) for (const name of edge.names || []) { const key = edge.from + '\0' + name; if (!imports.has(key)) imports.set(key, []); imports.get(key).push(edge.to); }
  // Defs by name across the part, for package re-exports and unresolved names.
  const byName = new Map();
  for (const [file, list] of defs) for (const def of list) { if (!byName.has(def.name)) byName.set(def.name, []); byName.get(def.name).push({ file, def }); }
  const children = (file: any, def: any) => def.kind === 'block' ? [] : defs.get(file)!.filter(other => other !== def && other.kind !== 'block' && other.start > def.start && other.end <= def.end && !defs.get(file)!.some(mid => mid !== def && mid !== other && mid.start > def.start && mid.end <= def.end && other.start > mid.start && other.end <= mid.end));
  const resolve = (file: any, name: any, owner: any) => {
    const local = defs.get(file)!.filter(def => def.name === name && def !== owner);
    if (local.length) return local.map(def => ({ file, def }));
    for (const target of imports.get(file + '\0' + name) || []) { const found = defs.get(target)?.filter(def => def.name === name) || []; if (found.length) return found.map(def => ({ file: target, def })); }
    const anywhere = (byName.get(name) || []).filter((item: any) => item.def.kind !== 'class' || /^[A-Z]/.test(name));
    if (anywhere.length === 1) return anywhere;
    // Several with that name: the one in the nearest folder.
    const dir = file.split('/').slice(0, -1).join('/');
    const near = anywhere.filter((item: any) => item.file.startsWith(dir.split('/').slice(0, -1).join('/') + '/'));
    return near.length === 1 ? near : [];
  };
  const entryDef = defs.get(entryFile)?.find(def => def.name === entrySymbol);
  if (!entryDef) return { nodes: [], reached: new Set() };
  const nodes = new Map(), queue: any[] = [{ file: entryFile, def: entryDef, depth: 0 }];
  nodes.set(id(entryFile, entryDef), undefined);
  // A script runs its top-level blocks one after another: all of them start the tree, in order.
  if (entryDef.kind === 'block') for (const block of defs.get(entryFile)!.filter(def => def.kind === 'block' && def !== entryDef && def.start > entryDef.start)) { nodes.set(id(entryFile, block), undefined); queue.push({ file: entryFile, def: block, depth: 0 }); }
  while (queue.length && [...nodes.values()].filter(Boolean).length < maxNodes) {
    const { file, def, depth, inside } = queue.shift();
    const all = lines.get(file), nested = children(file, def);
    // The body without the bodies of functions defined inside it.
    const body = all.slice(def.start - 1, def.end).filter((_: any, index: any) => !nested.some(child => def.start + index >= child.start && def.start + index <= child.end)).join('\n');
    const calls: any = [];
    const add = (target: any, extra = {}) => { const key = id(target.file, target.def); if (key === id(file, def) || calls.includes(key)) return; calls.push(key); if (!nodes.has(key) && depth + 1 <= maxDepth) { nodes.set(key, undefined); queue.push({ file: target.file, def: target.def, depth: depth + 1, ...extra }); } };
    for (const child of nested) add({ file, def: child }, { inside: id(file, def) });
    const names = new Set((codeOnly(body).match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) || []).filter((name: any) => name !== def.name && name.length > 2));
    for (const name of names) for (const target of resolve(file, name, def)) add(target);
    nodes.set(id(file, def), { id: id(file, def), file, symbol: def.name, kind: def.kind, line: def.start, end: def.end, doc: docOf(all, def), depth, calls, ...(inside ? { inside } : {}) });
  }
  const list = [...nodes.values()].filter(Boolean);
  const known = new Set(list.map(node => node.id));
  for (const node of list) node.calls = node.calls.filter((key: any) => known.has(key));
  return { nodes: list, reached: known };
}

// The tree as compact indented text for a prompt: each function once, in call order.
// The call tree as text for the planner, within maxLines. Every branch gets its share of
// the lines (split evenly among siblings, what one leaves goes to the next), so a part with
// many tools or routes shows all of them, each cut shorter, instead of the first few in full.
function treeText(tree: any, { maxLines = 260, rest = true }: any = {}) {
  const byId: Map<any, any> = new Map(tree.nodes.map((node: any) => [node.id, node])), shown = new Set(), out: any = [];
  const walk = (node: any, indent: any, from: any, budget: number): number => {
    if (!node || budget <= 0) return 0;
    const pad = '  '.repeat(indent);
    if (shown.has(node.id)) { out.push(pad + '- ' + node.symbol + ' (see above)'); return 1; }
    // A function defined inside another is listed under its home; elsewhere it is only named.
    if (node.inside && from && node.inside !== from) { out.push(pad + '- ' + node.symbol + ' (defined in ' + (byId.get(node.inside)?.symbol || 'another function') + ')'); return 1; }
    shown.add(node.id); out.push(pad + '- ' + node.symbol + ' (' + node.file + ':' + node.line + ')' + (node.doc ? ' — ' + node.doc : ''));
    // Data classes name their field types; their insides are not the flow.
    if (node.kind === 'class') return 1;
    const kids = node.calls.map((key: any) => byId.get(key)).filter(Boolean);
    let left = budget - 1, used = 1;
    for (let index = 0; index < kids.length; index++) {
      if (left <= 0) break;
      // The last line left names what is cut rather than one more call.
      if (left === 1 && kids.length - index > 1) { out.push(pad + '  - … ' + (kids.length - index) + ' more: ' + kids.slice(index, index + 6).map((kid: any) => kid.symbol).join(', ') + (kids.length - index > 6 ? ', …' : '')); used++; left = 0; break; }
      const spent = walk(kids[index], indent + 1, node.id, Math.max(1, Math.floor(left / (kids.length - index))));
      left -= spent; used += spent;
    }
    return used;
  };
  if (tree.nodes[0]) walk(tree.nodes[0], 0, undefined, maxLines);
  // Anything reached but not printed yet (its home was cut by the line limit).
  if (rest) for (const node of tree.nodes) if (!shown.has(node.id) && out.length < maxLines && !node.inside) walk(node, 0, undefined, Math.min(8, maxLines - out.length));
  return out.join('\n');
}

// How much of what a part's code reaches is on its map (no AI). Covered: the steps, what
// they call, and what leads to them from the entry (a server's tool registry, a CLI's
// dispatch). Gaps: the outermost uncovered functions, each with how many functions it
// holds; `ignore` leaves out plumbing (logging, settings, tiny helpers).
function coverage(tree: any, refs: Iterable<string>, ignore: (node: any) => boolean = () => false) {
  const mapped = new Set(refs), byId: Map<any, any> = new Map(tree.nodes.map((node: any) => [node.id, node]));
  const entry = tree.nodes[0], isStep = (node: any) => mapped.has(node.file + '#' + node.symbol);
  const parent = new Map();
  for (const node of tree.nodes) for (const key of node.calls) if (!parent.has(key) && key !== node.id) parent.set(key, node.id);
  // Leads to a step: on the way from the entry to the map, along each function's first
  // caller (a tool that only shares a helper with a step does not count).
  const kids = new Map<any, any[]>();
  for (const [child, from] of parent) { if (!kids.has(from)) kids.set(from, []); kids.get(from)!.push(child); }
  const leads = new Map<any, boolean>();
  const toStep = (node: any): boolean => {
    if (leads.has(node.id)) return leads.get(node.id)!;
    leads.set(node.id, false);
    const value = isStep(node) || (kids.get(node.id) || []).some((key: any) => byId.has(key) && toStep(byId.get(key)));
    leads.set(node.id, value);
    return value;
  };
  // Inside a step: reached from one.
  const inside = new Set(), queue = tree.nodes.filter(isStep).map((node: any) => node.id);
  while (queue.length) { const id = queue.shift(); if (inside.has(id)) continue; inside.add(id); for (const key of byId.get(id)?.calls || []) if (byId.has(key)) queue.push(key); }
  const real = tree.nodes.filter((node: any) => node !== entry && !ignore(node));
  // Glue: the path from the entry down to where it branches, and any function that
  // dispatches to two or more mapped places (a tool registry, a CLI). A wrapper that only
  // leads to one shared helper is not glue: it is work the map does not show.
  const leading = (node: any) => (kids.get(node.id) || []).filter((key: any) => byId.has(key) && toStep(byId.get(key)));
  const chain = new Set();
  for (let node = entry; node && !chain.has(node.id); ) {
    chain.add(node.id);
    const next = leading(node);
    if (next.length !== 1 || isStep(byId.get(next[0]))) break;
    node = byId.get(next[0]);
  }
  const glue = (node: any) => chain.has(node.id) || (toStep(node) && leading(node).length >= 2);
  const covered = (node: any) => isStep(node) || inside.has(node.id) || glue(node);
  const missing = real.filter((node: any) => !covered(node)), missingIds = new Set(missing.map((node: any) => node.id));
  const size = (node: any) => { let n = 0; const seen = new Set(), list = [node.id]; while (list.length) { const id = list.pop(); if (seen.has(id) || !missingIds.has(id)) continue; seen.add(id); n++; list.push(...(byId.get(id)?.calls || [])); } return n; };
  const gaps = missing.filter((node: any) => !missingIds.has(parent.get(node.id))).map((node: any) => ({ file: node.file, symbol: node.symbol, line: node.line, id: node.id, size: size(node) })).sort((a: any, b: any) => b.size - a.size);
  const files = new Set(real.map((node: any) => node.file)), coveredFiles = new Set(real.filter(covered).map((node: any) => node.file));
  return { functions: real.length, covered: real.length - missing.length, percent: real.length ? Math.round(100 * (real.length - missing.length) / real.length) : 100, files: files.size, coveredFiles: coveredFiles.size, gaps };
}

// One branch of the tree as text (for the gap planner).
function branchText(tree: any, id: any, maxLines = 12) {
  const byId: Map<any, any> = new Map(tree.nodes.map((node: any) => [node.id, node])), seen = new Set(), list = [id], nodes = [];
  while (list.length && nodes.length < 60) { const key = list.shift(); if (seen.has(key) || !byId.has(key)) continue; seen.add(key); nodes.push(byId.get(key)); list.push(...byId.get(key).calls); }
  return treeText({ nodes }, { maxLines, rest: false });
}

export { branchText, callTree, coverage, treeText, docOf, definitions, codeOnly, LIMITS };
