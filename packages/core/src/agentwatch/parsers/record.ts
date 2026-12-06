// Reading one log line, shared by the parsers. Total: a line that is not JSON is
// counted, never thrown.
import type { ParseContext, ParsedRecord } from '../types.ts';

// biome-ignore lint/suspicious/noExplicitAny: a log record is untyped JSON, read field by field.
export type Json = any;

/** The line's JSON object, or undefined (counted in ctx.invalid) when it is not one. */
export function readRecord(raw: string, ctx: ParseContext): Json | undefined {
  ctx.line++;
  const text = raw.trim();
  if (!text) return undefined;
  ctx.total++;
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* Counted below. */
  }
  ctx.invalid++;
  return undefined;
}

/** A record's timestamp in ms; a record without one takes the latest seen (and is counted). */
export function timeOf(value: unknown, ctx: ParseContext, required = true): number {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isFinite(ms)) {
    ctx.lastTs = Math.max(ctx.lastTs ?? 0, ms);
    return ms;
  }
  if (required) ctx.missing++;
  return ctx.lastTs ?? 0;
}

export const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Text of a content value: a string, or the text of each {text} part. */
export function textOf(content: unknown, types?: Set<string>): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (part) => part && typeof part === 'object' && typeof part.text === 'string' && (!types || types.has(part.type)),
    )
    .map((part) => part.text as string)
    .join('\n');
}

export interface Header {
  sessionId?: string;
  cwd?: string;
  branch?: string;
  title?: string;
  startedAt?: number;
}

/** Session id, cwd, branch and start time from a log's first lines, read with `parseLine`. */
export function headerOf(parseLine: (raw: string, ctx: ParseContext) => ParsedRecord[], lines: string[]): Header {
  const ctx: ParseContext = { line: 0, total: 0, unknown: 0, invalid: 0, missing: 0 };
  const info: Header = {};
  for (const line of lines) {
    for (const record of parseLine(line, ctx)) {
      if (record.t !== 'meta') {
        if ('ts' in record) info.startedAt ??= record.ts;
        continue;
      }
      info.sessionId ??= record.sessionId;
      info.cwd ??= record.cwd;
      info.branch ??= record.branch;
      info.title ??= record.title;
      if (record.ts !== undefined) info.startedAt ??= record.ts;
    }
    if (info.sessionId && info.cwd) break;
  }
  return info;
}
