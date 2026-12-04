// The local agent's prefilled first turn (local agent spec §4): the function (path,
// signature, a short numbered source window), its current card if any, the signatures
// of its callers and callees, and the note of the bin it sits in. With this the model
// rarely needs a tool; it opens another file only when a call is still unclear.
import fs from 'node:fs';
import path from 'node:path';

// biome-ignore lint/suspicious/noExplicitAny: the project graph is untyped JSON.
type Graph = any;
export interface Def {
  name: string;
  kind: string;
  line: number;
  start?: number;
  end?: number;
}
export interface FunctionContext {
  file: string;
  language: string;
  def: Def;
  start: number;
  end: number;
  signature: string;
  window: string;
  card?: string;
  callers: string[];
  callees: string[];
  binNote?: string;
}

const STEP_KINDS = new Set(['function', 'method', 'class', 'block']);
export function definitionsOf(graph: Graph, rel: string): Def[] {
  const file = graph?.files?.[rel];
  const seen = new Set<string>();
  const out: Def[] = [];
  for (const def of [...(file?.defs ?? []), ...(file?.blocks ?? [])]) {
    if (!STEP_KINDS.has(def.kind) || seen.has(def.name)) continue;
    seen.add(def.name);
    out.push(def);
  }
  return out;
}
export const startOf = (def: Def): number => def.start || def.line;
export const endOf = (def: Def): number => Math.max(def.end || def.line, startOf(def));

export function readLines(root: string, rel: string): string[] | undefined {
  try {
    return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8').split(/\r?\n/);
  } catch {
    return undefined;
  }
}
const numbered = (lines: string[], from: number, to: number) =>
  lines
    .slice(from - 1, to)
    .map((text, index) => `${String(from + index).padStart(4)} | ${text}`)
    .join('\n');
const signatureAt = (lines: string[] | undefined, def: Def) =>
  (lines?.[startOf(def) - 1] ?? def.name).trim().slice(0, 160);
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The card cached for a function (pseudocode sections overlapping it), as plain text.
export function cardFor(explanations: Graph, rel: string, def: Def): string | undefined {
  const view = explanations?.[rel]?.logic || explanations?.[rel]?.overview;
  const sections = (view?.sections ?? []).filter(
    (section: { startLine: number; endLine: number }) =>
      section.startLine <= endOf(def) && section.endLine >= startOf(def),
  );
  if (!sections.length) return undefined;
  return sections
    .map(
      (section: { title: string; startLine: number; endLine: number; pseudocode: string }) =>
        `## ${section.title} (L${section.startLine}–${section.endLine})\n${section.pseudocode}`,
    )
    .join('\n\n')
    .slice(0, 2500);
}

// Which functions call this one ('file#name'), from their bodies; at most limit.
export function callersOf(root: string, graph: Graph, rel: string, name: string, limit = 8): string[] {
  const out: string[] = [];
  const call = new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`);
  for (const file of Object.keys(graph?.files ?? {})) {
    if (out.length >= limit || graph.files[file]?.test) continue;
    const text = readLines(root, file);
    if (!text) continue;
    for (const other of definitionsOf(graph, file)) {
      if (file === rel && other.name === name) continue;
      if (other.kind === 'class') continue;
      if (call.test(text.slice(startOf(other), endOf(other)).join('\n'))) {
        out.push(`${file}#${other.name}`);
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

// The lines that call name (outside its own body), with where they are: what a check reads
// first. "file:line: text" (and the next `around` lines), at most limit.
export function callSites(root: string, graph: Graph, rel: string, name: string, limit = 6, around = 0): string[] {
  const out: string[] = [];
  const call = new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`);
  const own = definitionsOf(graph, rel).find((def) => def.name === name);
  for (const file of Object.keys(graph?.files ?? {})) {
    if (out.length >= limit || graph.files[file]?.test) continue;
    const text = readLines(root, file);
    if (!text) continue;
    text.forEach((line, index) => {
      const at = index + 1;
      if (out.length >= limit || !call.test(line)) return;
      if (file === rel && own && at >= startOf(own) && at <= endOf(own)) return;
      if (/^\s*(?:def|function|async function)\s/.test(line)) return;
      const block = text
        .slice(at - 1, at + around)
        .map((item, offset) => `${file}:${at + offset}: ${item.trimEnd().slice(0, 160)}`);
      out.push(block.join('\n'));
    });
  }
  return out;
}

export function functionContext({
  root,
  graph,
  explanations,
  rel,
  def,
  binNote,
  windowLines = 80,
}: {
  root: string;
  graph: Graph;
  explanations?: Graph;
  rel: string;
  def: Def;
  binNote?: string;
  windowLines?: number;
}): FunctionContext {
  const lines = readLines(root, rel) ?? [];
  const start = startOf(def);
  const end = Math.min(endOf(def), lines.length || endOf(def));
  const body = lines.slice(start - 1, end).join('\n');
  // Callees: names called in the body that the project defines.
  const callees: string[] = [];
  const calledNames = new Set([...body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((match) => match[1] as string));
  calledNames.delete(def.name);
  for (const [file, info] of Object.entries(graph?.files ?? {}) as [string, Graph][]) {
    if (info?.test) continue;
    for (const other of definitionsOf(graph, file)) {
      if (!calledNames.has(other.name) || callees.length >= 6) continue;
      calledNames.delete(other.name);
      callees.push(`${other.name} — ${file} L${startOf(other)}: ${signatureAt(readLines(root, file), other)}`);
    }
  }
  // Callers: functions elsewhere whose body calls this one.
  const callers: string[] = [];
  const call = new RegExp(`\\b${escapeRegExp(def.name)}\\s*\\(`);
  for (const file of Object.keys(graph?.files ?? {})) {
    if (callers.length >= 5) break;
    const text = readLines(root, file);
    if (!text) continue;
    for (const other of definitionsOf(graph, file)) {
      if (file === rel && other.name === def.name) continue;
      const otherBody = text.slice(startOf(other), endOf(other)).join('\n');
      if (call.test(otherBody)) {
        callers.push(`${other.name} — ${file} L${startOf(other)}: ${signatureAt(text, other)}`);
        if (callers.length >= 5) break;
      }
    }
  }
  const card = explanations ? cardFor(explanations, rel, def) : undefined;
  return {
    file: rel,
    language: graph?.files?.[rel]?.language ?? '',
    def,
    start,
    end,
    signature: signatureAt(lines, def),
    window: numbered(lines, start, Math.min(end, start + windowLines - 1)),
    ...(card ? { card } : {}),
    callers,
    callees,
    ...(binNote ? { binNote } : {}),
  };
}

export function contextText(context: FunctionContext): string {
  return [
    `File: ${context.file}${context.language ? ` (${context.language})` : ''}`,
    `Function: ${context.def.name}, lines ${context.start}–${context.end}`,
    `Signature: ${context.signature}`,
    `Source:\n${context.window}`,
    `Current card: ${context.card ? `\n${context.card}` : 'none'}`,
    `Called by: ${context.callers.length ? `\n- ${context.callers.join('\n- ')}` : 'nothing found in the project'}`,
    `Calls: ${context.callees.length ? `\n- ${context.callees.join('\n- ')}` : 'nothing defined in the project'}`,
    ...(context.binNote ? [`Bin note: ${context.binNote}`] : []),
  ].join('\n\n');
}
