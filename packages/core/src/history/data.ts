// Module-level data and the steps that read it. A list of plans, a dict of prices or a
// constant at the top of a file has no step of its own; a change to it changes what every
// step that reads it does. A step's card is its own code plus the data it reads: in its own
// file, or in a file it imports (its text names that file's module). Shared by the history
// evidence (evidence.ts) and the timeline's commit cards (timeline/cards.ts).
import type { CodeSymbol, StepInfo, StepMap } from './evidence.ts';

const COMMENT = /^\s*(?:\/\/|#|\/\*|\*\/?|--|<!--|-->|"""|''')/;
/** A step's code as its card sees it: no comment lines, no blank lines, single spaces. */
export function normalize(code: string): string {
  return code
    .split('\n')
    .filter((line) => line.trim() && !COMMENT.test(line))
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');
}

// The indexer's kinds for data, and values that are really functions (`const f = () => …`).
const DATA_KINDS = new Set(['constant', 'variable']);
const FUNCTION_VALUE = /=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]*)?=>|[\w$]+\s*=>|lambda\b)/;

export interface DataBlock {
  file: string;
  name: string;
  start: number;
  end: number;
  // Normalized, as a card.
  card: string;
}

/** A file's module-level data: constants, lists and dicts outside every function and class. */
export function dataBlocks(file: string, text: string, symbols: CodeSymbol[], steps: Set<string>): DataBlock[] {
  const lines = text.split('\n');
  const code = symbols.filter((symbol) => symbol.kind && !DATA_KINDS.has(symbol.kind));
  return symbols
    .filter(
      (symbol) =>
        !!symbol.kind &&
        DATA_KINDS.has(symbol.kind) &&
        !steps.has(symbol.name) &&
        !code.some((other) => other.start <= symbol.start && other.end >= symbol.end),
    )
    .map((symbol) => ({ symbol, raw: lines.slice(symbol.start - 1, symbol.end).join('\n') }))
    .filter(({ raw }) => !FUNCTION_VALUE.test(raw.split('\n')[0] ?? ''))
    .map(({ symbol, raw }) => ({
      file,
      name: symbol.name,
      start: symbol.start,
      end: symbol.end,
      card: normalize(raw),
    }));
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether code names `name` as a whole word. */
export const names = (code: string, name: string) => new RegExp(`(?<![\\w$])${literal(name)}(?![\\w$])`).test(code);
// A file's module name as an import names it: "plans" for src/billing/plans.ts, the folder
// for an index file.
const moduleOf = (file: string) => {
  const parts = file.split('/');
  const stem = (parts.at(-1) ?? '').replace(/\.[^.]+$/, '');
  return stem === 'index' || stem === '__init__' ? (parts.at(-2) ?? stem) : stem;
};
/** Whether a file's text imports from another file (names its module). */
export const imports = (text: string, from: string) => names(text, moduleOf(from));

export interface StepCard {
  start: number;
  end: number;
  // Its code and the data it reads, normalized.
  card: string;
  // Where that data sits, for "a hunk lies inside this step".
  data: { file: string; name: string; start: number; end: number }[];
}

/**
 * The cards of a file's steps: each step's symbol (the one of its name nearest the line the
 * map knows) and the data it reads, from `data` (blocks of this file and of files this
 * file imports).
 */
export function stepCards(
  file: string,
  text: string,
  symbols: CodeSymbol[],
  steps: StepInfo[],
  data: DataBlock[],
): Map<string, StepCard> {
  const out = new Map<string, StepCard>();
  const lines = text.split('\n');
  const reachable = data.filter((block) => block.file === file || imports(text, block.file));
  for (const step of steps) {
    const found = symbols
      .filter((symbol) => symbol.name === step.symbol)
      .sort((a, b) => Math.abs(a.start - step.line) - Math.abs(b.start - step.line))[0];
    if (!found) continue;
    const code = lines.slice(found.start - 1, found.end).join('\n');
    const read = reachable
      .filter((block) => names(code, block.name))
      .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
    out.set(step.id, {
      start: found.start,
      end: found.end,
      card: [normalize(code), ...read.map((block) => block.card)].join('\n'),
      data: read.map((block) => ({ file: block.file, name: block.name, start: block.start, end: block.end })),
    });
  }
  return out;
}

/** The step symbols of a file (never data of its own). */
export const stepSymbols = (map: StepMap, file: string) => new Set(map.steps(file).map((step) => step.symbol));

// How many other files the map is searched for readers of changed data, at most.
export const READER_FILES = 400;
/**
 * Files outside `touched` whose steps may read data that changed: they name one of the
 * changed names and import the file it is in. `read` gives a file's text.
 */
export async function readerFiles(
  map: StepMap,
  touched: Set<string>,
  changed: { file: string; name: string }[],
  read: (file: string) => Promise<string | undefined>,
): Promise<string[]> {
  if (!changed.length || !map.files) return [];
  const out: string[] = [];
  for (const file of map.files().slice(0, READER_FILES)) {
    if (touched.has(file)) continue;
    const text = await read(file);
    if (text !== undefined && changed.some((item) => names(text, item.name) && imports(text, item.file)))
      out.push(file);
  }
  return out.sort();
}
