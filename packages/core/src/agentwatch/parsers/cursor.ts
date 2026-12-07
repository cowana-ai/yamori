// Cursor sessions are not read yet (docs/specs/agent-watch/NOTES.md, "Cursor"). The UI
// says "Cursor sessions are not readable yet" only when a Cursor session folder exists
// for the repo; nothing else happens.
import type { ParseContext, ParsedRecord } from '../types.ts';

export const supported = false;

export function cursorSupport(): { supported: false } {
  return { supported: false };
}

export function parseLine(_raw: string, _ctx: ParseContext): ParsedRecord[] {
  return [];
}
