// biome-ignore-all lint/suspicious/noExplicitAny: graph.cjs records are untyped until C12.
// Reads and parses source files into code-index rows: one per function, method,
// class, constant or script section, with the words to find it by. Runs in a worker
// thread (parse-worker.ts) where it can, so tree-sitter's memory goes away with the
// worker, or in this thread when no worker can start (bundles without the worker file).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import graphModule from '../project/graph.cjs';
import { indexText } from './terms.ts';

const { GRAMMAR_FOR, isTest, sourceView, sourceLimit, MAX_FILE_BYTES } = graphModule as any;

// Kinds a search answers with; types, fields and the like only lift their file.
const UNIT_KINDS = new Set(['function', 'method', 'class', 'constant']);
// Longer bodies are indexed by their first lines only: a 2,000-line function matches
// every question.
const BODY_LINES = 400;

export interface ParsedUnit {
  name: string;
  label: string;
  kind: string;
  start: number;
  end: number;
  sig: string;
  // Index text for the name and body columns ('' when the unit has no body to search).
  nameText: string;
  bodyText: string;
}
export interface ParsedFile {
  path: string;
  size: number;
  mtime: number;
  hash: string;
  lang: string;
  lines: number;
  test: boolean;
  units: ParsedUnit[];
  refs: string[];
}
export interface SkippedFile {
  path: string;
  size: number;
  mtime: number;
  skipped: true;
}
export type ParseResult = ParsedFile | SkippedFile;

export interface Extractor {
  extract(rel: string, text: string): Promise<any>;
}

export const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');

export function unitsFrom(record: any, text: string): ParsedUnit[] {
  const lines = text.split('\n');
  const defs = [...(record.defs || []), ...(record.blocks || [])].filter(
    (def: any) => UNIT_KINDS.has(def.kind) || def.kind === 'block',
  );
  const classes = defs.filter((def: any) => def.kind === 'class');
  const seen = new Set<string>();
  const out: ParsedUnit[] = [];
  for (const def of defs) {
    const start = def.start || def.line;
    const end = Math.max(start, def.end || start);
    const key = `${def.name}:${start}:${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const owner =
      def.kind === 'class'
        ? undefined
        : classes
            .filter((item: any) => item !== def && (item.start || item.line) <= start && (item.end || item.line) >= end)
            .sort((a: any, b: any) => (b.start || b.line) - (a.start || a.line))[0];
    const label = (owner ? `${owner.name}.` : '') + def.name;
    const searchable = def.kind !== 'class' && def.kind !== 'constant';
    out.push({
      name: def.name,
      label,
      kind: def.kind,
      start,
      end,
      sig: String(lines[(def.line || start) - 1] || lines[start - 1] || '')
        .trim()
        .slice(0, 160),
      nameText: def.kind === 'constant' ? '' : indexText(label),
      bodyText: searchable ? indexText(lines.slice(start - 1, Math.min(end, start + BODY_LINES - 1)).join('\n')) : '',
    });
  }
  return out;
}

export async function parseOne(root: string, rel: string, extractor: Extractor): Promise<ParseResult> {
  const file = path.join(root, ...rel.split('/'));
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return { path: rel, size: -1, mtime: 0, skipped: true };
  }
  const base = { path: rel, size: stat.size, mtime: stat.mtimeMs };
  if (!stat.isFile() || stat.size > sourceLimit(rel)) return { ...base, skipped: true };
  let view: { text: string; notebookCells?: unknown; language?: string };
  try {
    view = sourceView(rel, fs.readFileSync(file, 'utf8'));
  } catch {
    return { ...base, skipped: true };
  }
  const text = view.text;
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_FILE_BYTES || text.includes('\0'))
    return { ...base, skipped: true };
  const ext = path.posix.extname(rel).toLowerCase();
  let record: any;
  try {
    record = await extractor.extract(
      view.notebookCells && view.language === 'python' ? rel.replace(/\.ipynb$/i, '.py') : rel,
      text,
    );
  } catch {
    record = { defs: [], refs: [] };
  }
  return {
    ...base,
    hash: sha(text),
    lang: view.language || GRAMMAR_FOR[ext] || ext.slice(1),
    lines: text.split('\n').length,
    test: !!isTest(rel),
    units: unitsFrom(record, text),
    refs: [...new Set<string>((record.refs || []).map((ref: any) => ref[0]))],
  };
}

export async function parseMany(root: string, rels: string[], extractor: Extractor): Promise<ParseResult[]> {
  const out: ParseResult[] = [];
  for (const rel of rels) out.push(await parseOne(root, rel, extractor));
  return out;
}

export function newExtractor(assets?: string): Extractor {
  const { Indexer } = graphModule as any;
  return assets ? new Indexer(assets) : new Indexer();
}
