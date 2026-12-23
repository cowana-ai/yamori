// find v2 (agent optimization spec, items 1, 3 and 7): one call that ends the search.
// The answer is plain text, not JSON-escaped code: per hit a header
// (`file:start-end · symbol · does · complete · sha`), its callers with the calling line, then
// its numbered lines; the top hit's most related callees follow with their code. No JSON
// tail: it repeated the headers and was 17% of an answer's tokens; findTail() reads the
// same fields back from the headers. No "read its lines" hint: when something is cut, the
// header names the exact range left out. Code this session already sent, unchanged, is
// not sent again, and a path alone answers with the file's outline.
import * as z from 'zod/v4';
import type { CodeSpan, FindHit, Outline } from '../../types.ts';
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

export interface Answer {
  hits: FindHit[];
  more: number;
  confidence: 'high' | 'low';
  check?: string;
}

const range = (lines: [number, number]) => `${lines[0]}-${lines[1]}`;
// In place of code this session already sent with the same sha.
const SENT = '(same code as sent earlier in this session: unchanged)';
const state = (span: { complete?: boolean; omitted?: [number, number] }) =>
  span.complete ? 'complete' : span.omitted ? `cut, omitted ${range(span.omitted)}` : '';

function renderHit(hit: FindHit): string {
  const head = [
    `${hit.file}:${range(hit.lines)}`,
    hit.symbol,
    hit.does,
    hit.stage ? `stage ${[hit.part, hit.stage].filter(Boolean).join(' › ')}` : undefined,
    hit.repeat ? 'complete' : hit.code ? state(hit) : undefined,
    hit.sha ? `sha ${hit.sha}` : undefined,
    hit.fresh === false ? 'stale: map older than file, code shown is current' : undefined,
  ].filter(Boolean);
  const out = [head.join(' · ')];
  if (hit.callerLines?.length) out.push(`called from: ${hit.callerLines.slice(0, 3).join(' ; ')}`);
  if (hit.repeat) out.push(SENT);
  else if (hit.code) out.push(hit.code);
  else if (hit.signature) out.push(`${hit.lines[0]}  ${hit.signature}`);
  for (const callee of hit.callees || []) {
    out.push(
      `→ calls ${callee.symbol} · ${callee.file}:${range(callee.lines)} · ${callee.repeat ? 'complete' : state(callee)} · sha ${callee.sha}`,
    );
    out.push(callee.repeat ? SENT : callee.code);
  }
  if (!hit.callees?.length && hit.calls.length && hit.code) out.push(`calls: ${hit.calls.slice(0, 5).join(', ')}`);
  return out.join('\n');
}

export function renderFind(answer: Answer): string {
  const more = answer.more ? `\n${MORE(answer.more)}` : '';
  if (!answer.hits.length) return `${NO_MATCH}${answer.check ? ` Try: ${answer.check}` : ''}`;
  const blocks = answer.hits.map(renderHit);
  const low = answer.confidence === 'low' && answer.check ? `\n${LOW} To check, one search: ${answer.check}` : '';
  return `${blocks.join('\n\n')}${low}${more}`;
}
const NO_MATCH = 'No match in the map.';
const LOW = 'Low confidence: the top hits score close.';
const MORE = (count: number) => `+${count} more ${count === 1 ? 'hit' : 'hits'} (limit up to 10).`;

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
  return renderFind(fitFindAnswer(answer, budget));
}
// The answer cut down until its text fits the budget (fitFind), for a reader that renders
// it another way: `yamori find` at a terminal shows the same hits, styled.
export function fitFindAnswer(answer: Answer, budget: number): Answer {
  const value: Answer = structuredClone(answer);
  for (;;) {
    const text = renderFind(value);
    if (tokens(text) <= budget) return value;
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
    return value;
  }
}

export const find = defineTool({
  name: 'find',
  description:
    'Where is X, how does Y work: before grep. Whole functions as current numbered lines, callers, key callees; complete = no re-read. Path: its outline.',
  input: z.strictObject({
    query: QUERY,
    // Asked with too many: the first four count (project.find), rather than an error and another call.
    also: z.array(QUERY).optional(),
    limit: z.number().int().min(1).max(10).optional(),
    code: z.boolean().optional(),
  }),
  output: TAIL,
  annotations: { readOnlyHint: true },
  async run({ yamori, session }, args) {
    const code = args.code ?? true;
    // A path alone ("train.py", "src/app.ts"): the file's outline, a fraction of reading it.
    if (!args.also?.length && PATH.test(args.query.trim())) {
      const outline = await yamori.project.outline?.(args.query);
      if (outline?.units.length) return renderOutline(outline, BUDGETS.find.code);
    }
    const answer = await yamori.project.find(args.query, {
      limit: args.limit ?? 5,
      code,
      ...(args.also?.length ? { also: args.also } : {}),
    });
    if (!code) return fitFind(answer, BUDGETS.find.brief);
    const sent = sentIn(session ?? yamori);
    markRepeats(answer, sent);
    const text = fitFind(answer, BUDGETS.find.code);
    recordSent(answer, text, sent);
    return text;
  },
});

const PATH = /^[\w./-]+\.[A-Za-z]{1,6}$/;

// A file's outline: one line per function, method, class and script section, with its
// lines and first line, indented under its class.
export function renderOutline(outline: Outline, budget: number): string {
  const lines = outline.units.map((unit) => {
    const nested = unit.label.includes('.') ? '  ' : '';
    const sig = unit.sig && unit.sig !== unit.label ? `  ${unit.sig}` : '';
    return `${nested}${range(unit.lines)} ${unit.label}${unit.kind === 'block' ? ' (script section)' : ''}${sig}`;
  });
  const head = `${outline.file} · ${outline.lines} lines · ${outline.units.length} functions, classes and sections. find a name for its code.`;
  let shown = lines;
  while (shown.length > 1 && tokens([head, ...shown].join('\n')) > budget)
    shown = shown.slice(0, Math.floor(shown.length * 0.8));
  const more = lines.length - shown.length;
  return [head, ...shown, ...(more ? [`… ${more} more`] : [])].join('\n');
}

// What each MCP session (one per server and project) has been sent: file:lines → sha.
// Code an agent already has, unchanged, is not sent again; its header still is.
const SENT_BY = new WeakMap<object, Map<string, string>>();
const sentIn = (owner: object) => {
  const known = SENT_BY.get(owner);
  if (known) return known;
  const sent = new Map<string, string>();
  SENT_BY.set(owner, sent);
  return sent;
};
export function markRepeats(answer: Answer, sent: Map<string, string>): void {
  for (const span of answer.hits.flatMap((hit) => [hit, ...(hit.callees || [])])) {
    if (!span.code || !span.sha || !span.complete) continue;
    if (sent.get(`${span.file}:${range(span.lines)}`) !== span.sha) continue;
    span.repeat = true;
    span.code = '';
  }
}
// Records the spans this answer sent whole (the budget may have cut some).
export function recordSent(answer: Answer, text: string, sent: Map<string, string>): void {
  for (const span of answer.hits.flatMap((hit) => [hit, ...(hit.callees || [])]))
    if (span.code && span.sha && span.complete && text.includes(span.code))
      sent.set(`${span.file}:${range(span.lines)}`, span.sha);
  if (sent.size > 2000) sent.clear();
}

// The machine fields of a find answer, read back from its text: each hit's and callee's
// file, symbol, lines, sha and whether it came whole; the confidence, the suggested check
// and how many more hits there were. For tests, the offline eval and `yamori find --json`.
const HEAD = /^(\S+):(\d+)-(\d+) · (.+)$/;
const CALLEE = /^→ calls (.+?) · (\S+):(\d+)-(\d+) · (.*?) · sha (\w+)$/;
const spanState = (parts: string[]) => {
  const omitted = parts.map((part) => /^cut, omitted (\d+)-(\d+)$/.exec(part)).find(Boolean);
  return {
    ...(parts.includes('complete') ? { complete: true } : omitted ? { complete: false } : {}),
    ...(omitted ? { omitted: [Number(omitted[1]), Number(omitted[2])] as [number, number] } : {}),
  };
};
export function findTail(text: string): z.infer<typeof TAIL> {
  const hits: z.infer<typeof TAIL>['hits'] = [];
  let check: string | undefined;
  let low = false;
  let more = 0;
  for (const line of text.split('\n')) {
    const head = HEAD.exec(line);
    if (head) {
      const parts = (head[4] as string).split(' · ');
      const sha = parts.map((part) => /^sha (\w+)$/.exec(part)?.[1]).find(Boolean);
      hits.push({
        file: head[1] as string,
        symbol: parts[0] as string,
        lines: [Number(head[2]), Number(head[3])],
        ...(sha ? { sha } : {}),
        ...spanState(parts),
        ...(parts.some((part) => part.startsWith('stale:')) ? { stale: true } : {}),
      });
      continue;
    }
    const callee = CALLEE.exec(line);
    if (callee && hits.length) {
      const top = hits[hits.length - 1] as NonNullable<typeof hits>[number];
      top.callees ??= [];
      top.callees.push({
        symbol: callee[1] as string,
        file: callee[2] as string,
        lines: [Number(callee[3]), Number(callee[4])],
        sha: callee[6] as string,
        ...spanState([callee[5] as string]),
      });
      continue;
    }
    if (line.startsWith(LOW)) {
      low = true;
      check = /one search: (.+)$/.exec(line)?.[1];
    } else if (line.startsWith(NO_MATCH)) {
      low = true;
      check = /Try: (.+)$/.exec(line)?.[1];
    } else if (/^\+\d+ more hits?/.test(line)) more = Number(/^\+(\d+)/.exec(line)?.[1]);
  }
  return TAIL.parse({ hits, confidence: low || !hits.length ? 'low' : 'high', ...(check ? { check } : {}), more });
}
