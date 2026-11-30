// find v2 (agent optimization spec, items 1, 3 and 7): one call that ends the search.
// The answer is plain text, not JSON-escaped code: per hit a header
// (`file:start-end · symbol · does · complete · sha`), its callers with the calling line, then
// its numbered lines; the top hit's most related callees follow with their code. A last
// line of JSON carries the machine fields. No "read its lines" hint: when something is cut,
// the header names the exact range left out.
import * as z from 'zod/v4';
import type { CodeSpan, FindHit } from '../../types.ts';
import { BUDGETS, tokens } from '../budgets.ts';
import { defineTool } from '../tool.ts';

const QUERY = z.string().min(1).max(200);
const SPAN = z.object({
  file: z.string(),
  symbol: z.string(),
  lines: z.tuple([z.number(), z.number()]),
  sha: z.string().optional(),
  complete: z.boolean().optional(),
  omitted: z.tuple([z.number(), z.number()]).optional(),
});
const TAIL = z.object({
  hits: z
    .array(
      SPAN.extend({
        stale: z.boolean().optional(),
        pseudocode: z.enum(['current', 'outdated', 'none']).optional(),
        mapped: z.boolean().optional(),
        callees: z.array(SPAN).optional(),
      }),
    )
    .optional(),
  confidence: z.enum(['high', 'low']),
  check: z.string().optional(),
  more: z.number(),
});

interface Answer {
  hits: FindHit[];
  more: number;
  confidence: 'high' | 'low';
  check?: string;
}

const range = (lines: [number, number]) => `${lines[0]}-${lines[1]}`;
const state = (span: { complete?: boolean; omitted?: [number, number] }) =>
  span.complete ? 'complete' : span.omitted ? `cut, omitted ${range(span.omitted)}` : '';

function renderHit(hit: FindHit): string {
  const head = [
    `${hit.file}:${range(hit.lines)}`,
    hit.symbol,
    hit.does,
    hit.stage ? `stage ${[hit.part, hit.stage].filter(Boolean).join(' › ')}` : undefined,
    hit.code ? state(hit) : undefined,
    hit.sha ? `sha ${hit.sha}` : undefined,
    hit.fresh === false ? 'stale: map older than file, code shown is current' : undefined,
  ].filter(Boolean);
  const out = [head.join(' · ')];
  if (hit.callerLines?.length) out.push(`called from: ${hit.callerLines.slice(0, 3).join(' ; ')}`);
  if (hit.code) out.push(hit.code);
  else if (hit.signature) out.push(`${hit.lines[0]}  ${hit.signature}`);
  for (const callee of hit.callees || []) {
    out.push(`→ calls ${callee.symbol} · ${callee.file}:${range(callee.lines)} · ${state(callee)} · sha ${callee.sha}`);
    out.push(callee.code);
  }
  if (!hit.callees?.length && hit.calls.length && hit.code) out.push(`calls: ${hit.calls.slice(0, 5).join(', ')}`);
  return out.join('\n');
}

const tail = (answer: Answer) => ({
  hits: answer.hits.map((hit) => ({
    file: hit.file,
    symbol: hit.symbol,
    lines: hit.lines,
    ...(hit.sha ? { sha: hit.sha } : {}),
    ...(hit.code ? { complete: !!hit.complete } : {}),
    ...(hit.omitted ? { omitted: hit.omitted } : {}),
    ...(hit.fresh === false ? { stale: true } : {}),
    ...(hit.coverage ? { pseudocode: hit.coverage.pseudocode, mapped: hit.coverage.steps } : {}),
    ...(hit.callees?.length
      ? {
          callees: hit.callees.map((callee) => ({
            file: callee.file,
            symbol: callee.symbol,
            lines: callee.lines,
            sha: callee.sha,
            complete: callee.complete,
            ...(callee.omitted ? { omitted: callee.omitted } : {}),
          })),
        }
      : {}),
  })),
  confidence: answer.confidence,
  ...(answer.check ? { check: answer.check } : {}),
  more: answer.more,
});

export function renderFind(answer: Answer): string {
  if (!answer.hits.length)
    return `No match in the map.${answer.check ? ` Try: ${answer.check}` : ''}\n${JSON.stringify(tail(answer))}`;
  const blocks = answer.hits.map(renderHit);
  const low =
    answer.confidence === 'low' && answer.check
      ? `\nLow confidence: the top hits score close. To check, one search: ${answer.check}`
      : '';
  return `${blocks.join('\n\n')}${low}\n${JSON.stringify(tail(answer))}`;
}

// Shrinks an answer until it fits the budget: others' code, then callees, then hits, and
// only then the top hit's own lines (saying which range was left out).
function cut(span: CodeSpan | FindHit, keep: number) {
  const code = String(span.code || '').split('\n');
  if (code.length <= keep) return false;
  const kept = code.slice(0, keep);
  const lastShown = Number(/^(\d+)/.exec(kept.at(-1) || '')?.[1] || span.lines[0]);
  span.code = kept.join('\n');
  span.complete = false;
  span.omitted = [lastShown + 1, span.lines[1]];
  return true;
}
export function fitFind(answer: Answer, budget: number): string {
  const value: Answer = structuredClone(answer);
  for (;;) {
    const text = renderFind(value);
    if (tokens(text) <= budget) return text;
    const [top, ...rest] = value.hits;
    const withCode = [...rest].reverse().find((hit) => hit.code);
    if (withCode) {
      withCode.signature = String(withCode.code)
        .split('\n')[0]
        ?.replace(/^\d+\s+/, '')
        .trim();
      delete withCode.code;
      delete withCode.complete;
      delete withCode.omitted;
      continue;
    }
    const callees = top?.callees;
    if (callees?.length) {
      callees.pop();
      continue;
    }
    if (value.hits.length > 1) {
      value.hits.pop();
      value.more++;
      continue;
    }
    if (top?.code && cut(top, Math.max(5, Math.floor(String(top.code).split('\n').length * 0.75)))) continue;
    return text;
  }
}

export const find = defineTool({
  name: 'find',
  description:
    'For "where is X / how does Y work", before grep: whole functions as current numbered lines, key callees, callers. complete means don\'t re-open it.',
  input: z.strictObject({
    query: QUERY,
    also: z.array(QUERY).max(2).optional(),
    limit: z.number().int().min(1).max(10).optional(),
    code: z.boolean().optional(),
  }),
  output: TAIL,
  annotations: { readOnlyHint: true },
  async run({ yamori }, args) {
    const code = args.code ?? true;
    const answer = await yamori.project.find(args.query, {
      limit: args.limit ?? 5,
      code,
      ...(args.also?.length ? { also: args.also } : {}),
    });
    return fitFind(answer, code ? BUDGETS.find.code : BUDGETS.find.brief);
  },
});

// The machine fields of a find answer: its last line.
export const findTail = (text: string): z.infer<typeof TAIL> =>
  TAIL.parse(JSON.parse(text.trim().split('\n').at(-1) || '{}'));
