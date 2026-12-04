// biome-ignore-all lint/suspicious/noExplicitAny: explanations.json is untyped until C12.
// find's answer from the code index: the best units for the question (and up to two
// more), each with who calls it and what it calls, the top hit whole with its most
// related callees. Only the files an answer shows are read, and callers are looked for
// only in files that mention the name, so the cost follows the answer, not the project.
import crypto from 'node:crypto';
import { relevance, span } from '../project/find.ts';
import type { CodeSpan, FindHit } from '../types.ts';
import type { CodeIndex, SearchHit, Unit } from './store.ts';

// find v2 line budgets: the top hit, a short second hit, and each callee shown with code.
export const TOP_LINES = 150;
export const SECOND_LINES = 60;
export const CALLEE_LINES = 60;
const MAX_CALLERS = 4;
// Files read while looking for callers, at most: a name used everywhere (get, run)
// is not worth reading the project for.
const CALLER_FILES = 60;

// Method names too common to resolve without knowing the receiver's type.
const GENERIC = new Set(
  'get set put add update run call apply bind then catch close open read write send start stop init load save find filter map reduce join split format parse render handle process execute clear reset copy delete remove append extend insert pop push keys values items next'.split(
    ' ',
  ),
);
// Calls stay within one language family (TypeScript and JavaScript are one).
const family = (lang: string) =>
  /^(javascript|typescript|tsx|jsx|js|ts|mjs|cjs)$/i.test(lang || '') ? 'js' : String(lang || '').toLowerCase();
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
const escapeName = (name: string) => name.replace(/[$]/g, '\\$');

export interface AnswerContext {
  index: CodeIndex;
  sourceOf: (file: string) => string[] | undefined;
  explanations: Record<string, any>;
}

export function relationsOf(unit: Unit, { index, sourceOf }: AnswerContext) {
  const byFile = new Map<string, Unit[]>();
  const unitsIn = (file: string) => {
    const known = byFile.get(file);
    if (known) return known;
    const units = index.unitsIn(file);
    byFile.set(file, units);
    return units;
  };
  const body = (sourceOf(unit.file) || []).slice(unit.start - 1, unit.end).join('\n');
  const calls: Unit[] = [];
  // Who a call means: self.x() / this.x() a method of the same class; obj.x() only a name
  // the project defines once (and not a generic one like get or run); x() the same
  // file's first, else the project's.
  const owner = unit.label.includes('.') ? unit.label.slice(0, unit.label.lastIndexOf('.')) : undefined;
  const seen = new Set<string>();
  // Calls in code only: not in comments or docstrings.
  const code = body
    .replace(/("""|''')[\s\S]*?\1/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)(#|\/\/).*$/gm, '$1');
  for (const match of code.matchAll(/(?:\b([A-Za-z_$][\w$]*)\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (calls.length >= 5) break;
    const receiver = match[1];
    const name = match[2] as string;
    const key = `${receiver ?? ''}.${name}`;
    if (seen.has(key) || name === unit.name || /^(if|for|while|switch|return|function|def|print|super)$/.test(name))
      continue;
    seen.add(key);
    const named = index
      .unitsNamed(name)
      .filter(
        (item) =>
          item.kind !== 'constant' &&
          item.kind !== 'block' &&
          item.name === name &&
          !item.test &&
          family(item.lang) === family(unit.lang),
      );
    let callee: Unit | undefined;
    if (receiver === 'self' || receiver === 'this' || receiver === 'cls')
      callee =
        named.find((item) => owner && item.label === `${owner}.${name}`) ||
        named.find((item) => item.file === unit.file);
    else if (receiver)
      callee = named.length === 1 && !GENERIC.has(name.toLowerCase()) && name.length > 3 ? named[0] : undefined;
    else {
      // A bare call is a function (or a class), not some class's method: open() is the
      // builtin, not Renderer.open.
      const plain = named.filter((item) => item.kind !== 'method');
      callee = plain.find((item) => item.file === unit.file) || (plain.length === 1 ? plain[0] : undefined);
    }
    if (callee && !calls.some((item) => item.id === callee.id)) calls.push(callee);
  }
  const callers: string[] = [];
  if (unit.kind !== 'block') {
    const call = new RegExp(`(?:^|[^\\w$.])${escapeName(unit.name)}\\s*\\(|\\.${escapeName(unit.name)}\\s*\\(`);
    const files = [unit.file, ...index.filesReferencing(unit.name).filter((file) => file !== unit.file)].slice(
      0,
      CALLER_FILES,
    );
    for (const file of files) {
      if (callers.length >= MAX_CALLERS) break;
      if (file !== unit.file && index.fileInfo(file)?.lang !== unit.lang) continue;
      const lines = sourceOf(file) || [];
      for (let index = 0; index < lines.length && callers.length < MAX_CALLERS; index++) {
        const text = lines[index] as string;
        const line = index + 1;
        // Code lines only: not definitions, imports, comments or docstrings.
        if (
          (file === unit.file && line >= unit.start && line <= unit.end) ||
          !call.test(text) ||
          /^\s*(def|function|class|async def|from|import|#|\/\/|\*|"""|''')/.test(text)
        )
          continue;
        const where = unitsIn(file)
          .filter((item) => item.kind !== 'constant' && item.start <= line && item.end >= line)
          .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
        callers.push(`${file}:${line}${where ? ` (${where.label})` : ''}`);
      }
    }
  }
  return { callers, calls };
}

export interface FindAnswer {
  hits: FindHit[];
  more: number;
  confidence: 'high' | 'low';
  check?: string;
}

export function answer(
  context: AnswerContext,
  queries: string[],
  { limit = 5, code = true }: { limit?: number; code?: boolean } = {},
): FindAnswer {
  const { index, sourceOf, explanations } = context;
  const ranked = queries.map((item) => index.search(item, { limit: 10 }));
  // One bundle: each query's best hit first, then the rest in turn, no unit twice.
  const merged: (SearchHit & { words: string[] })[] = [];
  const leads = new Set<SearchHit>();
  for (let position = 0; position < 10; position++)
    for (const result of ranked) {
      const item = result.hits[position];
      if (!item) continue;
      if (merged.some((kept) => kept.unit.id === item.unit.id)) continue;
      const entry = { ...item, words: result.words };
      merged.push(entry);
      if (position === 0) leads.add(entry);
    }
  const first = ranked[0];
  const [best, next] = (first?.hits || []).map((item) => item.score || 0);
  // Low confidence: no hit, or the runner-up scored nearly as well. Then one exact
  // search (rg) is worth suggesting, instead of a round of guessing.
  const confidence: 'high' | 'low' =
    best && !((first?.hits.length || 0) > 1 && (next ?? 0) >= best * 0.8) ? 'high' : 'low';
  const pattern = (first?.identifiers.length ? first.identifiers : first?.rare || []).slice(0, 3);
  const check =
    confidence === 'low' && pattern.length
      ? `rg -n -i "${pattern.map((word) => word.replace(/[^\w.$-]/g, '')).join('|')}"`
      : undefined;
  const wanted = Math.max(1, Math.min(10, Math.floor(limit)));
  const hits: FindHit[] = merged.slice(0, wanted).map((item, position) => {
    const { unit, step } = item;
    const relations = unit.kind === 'constant' ? { callers: [], calls: [] as Unit[] } : relationsOf(unit, context);
    const text = sourceOf(unit.file);
    const callers = relations.callers.map((where) => {
      const match = /^(.*):(\d+)(?: \((.+)\))?$/.exec(where);
      return match ? `${match[1]}:${match[3] || match[2]}` : where;
    });
    const callerLines = relations.callers.map((where) => {
      const match = /^(.*):(\d+)/.exec(where);
      const line = match?.[1] ? sourceOf(match[1])?.[Number(match[2]) - 1]?.trim() : undefined;
      return line ? `${where} | ${line.slice(0, 140)}` : where;
    });
    const lead = leads.has(item);
    const max = lead ? TOP_LINES : position === 1 && unit.end - unit.start + 1 <= SECOND_LINES ? SECOND_LINES : 0;
    const shown = code && text && max ? span(text, unit, max) : undefined;
    const callees: CodeSpan[] =
      code && lead && text
        ? relations.calls
            .map((callee) => ({ callee, score: relevance(callee, item.words, { sourceOf, explanations }) }))
            .filter(({ callee, score }) => score > 0 && callee.end - callee.start + 1 <= CALLEE_LINES * 2)
            .sort((x, y) => y.score - x.score)
            .slice(0, 2)
            .flatMap(({ callee }): CodeSpan[] => {
              const calleeText = sourceOf(callee.file);
              if (!calleeText) return [];
              return [
                {
                  file: callee.file,
                  symbol: callee.label,
                  lines: [callee.start, callee.end],
                  ...span(calleeText, callee, CALLEE_LINES),
                  sha: digest(calleeText.slice(callee.start - 1, callee.end).join('\n')).slice(0, 8),
                },
              ];
            })
        : [];
    const view = explanations[unit.file]?.logic || explanations[unit.file]?.overview;
    const fileHash = index.fileInfo(unit.file)?.hash;
    const now = text ? digest(text.join('\n')) : undefined;
    const hit: FindHit = {
      file: unit.file,
      symbol: unit.label,
      lines: [unit.start, unit.end],
      ...(step?.what ? { does: step.what } : {}),
      ...(step?.part ? { part: step.part } : {}),
      ...(step?.stage ? { stage: step.stage } : {}),
      callers,
      calls: relations.calls.map((callee) => callee.label),
      ...(shown ? shown : {}),
      ...(text ? { sha: digest(text.slice(unit.start - 1, unit.end).join('\n')).slice(0, 8) } : {}),
      ...(!shown && text
        ? {
            signature: String(text[unit.start - 1] || '')
              .trim()
              .slice(0, 160),
          }
        : {}),
      ...(callerLines.length ? { callerLines } : {}),
      ...(callees.length ? { callees } : {}),
      fresh: !!now && now === fileHash,
      coverage: {
        pseudocode: !view ? 'none' : view.hash && view.hash === now ? 'current' : 'outdated',
        steps: !!step,
      },
      score: item.score,
    } as FindHit;
    return hit;
  });
  return { hits, more: Math.max(0, merged.length - wanted), confidence, ...(check ? { check } : {}) };
}
