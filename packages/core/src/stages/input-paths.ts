// Only literal dispatches with a unique declared tool name are shown, and
// explicitly as references by name. Runtime routing may still select another service.
type Fact = { kind: string; symbol: string; line: number; name?: string; input?: string;
  defaultSource?: { value: string; expression: string; line: number }; ownerLine?: number; condition?: string; effect?: string; otherwise?: string; description?: string };
type Site = Fact & { file: string };
type Graph = { files: Record<string, { inputPaths?: Fact[]; test?: boolean }> };
type Step = { file: string; symbol: string; stage_id: string; line_start?: number; line_end?: number; details?: {kind: string; text: string}[] };
const indexes = new WeakMap<Graph, Map<string, Site[]>>();
function namedReferences(graph: Graph) {
  let found = indexes.get(graph);
  if (found) return found;
  const names = new Map<string, number>();
  found = new Map();
  for (const [file, record] of Object.entries(graph.files)) {
    if (record.test) continue;
    for (const fact of record.inputPaths || []) {
      if (!fact.name) continue;
      if (fact.kind === 'handler') names.set(fact.name, (names.get(fact.name) || 0) + 1);
      if (fact.kind !== 'dispatch') continue;
      const rows = found.get(fact.name) || [];
      rows.push({ ...fact, file });
      found.set(fact.name, rows);
    }
  }
  for (const name of found.keys()) if (names.get(name) !== 1) found.delete(name);
  indexes.set(graph, found);
  return found;
}

export function inputPaths(graph: Graph, steps: Step[], folder?: string) {
  const byFile = new Map<string, Step[]>();
  for (const step of steps) {
    const rows = byFile.get(step.file) || [];
    rows.push(step);
    byFile.set(step.file, rows);
  }
  const groups = new Map<string, { stage: string; input: string; evidence: Site[]; references: Site[] }>();
  // Include source paths that the stage generator never placed. They belong
  // on the job overview without guessing which stage runs them.
  if (folder) for (const [file, record] of Object.entries(graph.files)) {
    const inside = folder === '(root)' ? !file.includes('/') : file.startsWith(folder + '/');
    if (inside && !record.test && record.inputPaths?.length && !byFile.has(file)) byFile.set(file, []);
  }
  const named = namedReferences(graph);
  for (const [file, rows] of byFile) {
    const facts = graph.files[file]?.inputPaths || [];
    for (const fact of facts) {
      if (!fact.input) continue;
      const step = rows.find(row => row.symbol === fact.symbol && (!row.line_end || fact.line <= row.line_end) &&
        (!row.line_start || (fact.ownerLine ?? fact.line) >= row.line_start));
      if (!step && !folder) continue;
      const stage = step?.stage_id || '';
      const key = JSON.stringify([stage, fact.input]);
      const group = groups.get(key) || { stage, input: fact.input, evidence: [], references: [] };
      group.evidence.push({ ...fact, file });
      const registration = facts.find(row => row.kind === 'handler' && row.symbol === fact.symbol);
      if (registration?.name) {
        for (const ref of named.get(registration.name) || []) if (!group.references.includes(ref)) group.references.push(ref);
      }
      groups.set(key, group);
    }
  }
  // Other languages and runtime-selected paths may have only a map description.
  // Keep the provenance visible rather than upgrading a summary to a verified branch.
  for (const step of steps) {
    if (!Array.isArray(step.details) || !step.line_start) continue;
    const evidence = step.details.filter(d => ['decides', 'fallback', 'asks'].includes(d.kind) && d.text)
      .map(d => ({ kind: 'mapped', file: step.file, symbol: step.symbol, line: step.line_start!, description: d.text }));
    if (evidence.length) groups.set(JSON.stringify(['mapped', step.stage_id, step.file, step.symbol]), {
      stage: step.stage_id, input: step.symbol, evidence, references: [],
    });
  }
  return [...groups.values()].sort((a, b) => Number(!!b.references.length) - Number(!!a.references.length)
    || Number(b.evidence.some(e => e.kind === 'doc')) - Number(a.evidence.some(e => e.kind === 'doc'))
    || Number(b.evidence.some(e => e.kind === 'guard')) - Number(a.evidence.some(e => e.kind === 'guard')));
}
