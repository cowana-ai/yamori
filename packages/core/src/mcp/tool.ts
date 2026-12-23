// One lean tool: its zod input and output, its annotations, and what it does.
import * as z from 'zod/v4';
import { YamoriError } from '../errors.ts';
import type { Yamori } from '../types.ts';

export interface ToolContext {
  yamori: Yamori;
  root: string;
  // The connecting agent's name (Claude Code, Codex, Cursor …), if it said.
  client(): string | undefined;
  now(): Date;
  // What one agent session has been sent, for leaving out repeats (find). The server's
  // Yamori instance is the session when this is unset.
  session?: object;
}
export interface Annotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}
export interface LeanTool<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: I;
  output: z.ZodType;
  annotations: Annotations;
  run(ctx: ToolContext, args: z.infer<I>): Promise<unknown> | unknown;
}

export const defineTool = <I extends z.ZodType>(tool: LeanTool<I>): LeanTool<I> => tool;

// Arguments are checked here rather than by the SDK, so a bad one comes back as a
// Yamori error (too_large for a long note) like every other failure.
export function parseArgs<I extends z.ZodType>(schema: I, args: unknown): z.infer<I> {
  const result = schema.safeParse(args ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join('.') || 'arguments';
  if (issue?.code === 'too_big' && issue.origin === 'array')
    throw new YamoriError('too_large', `${field} takes at most ${issue.maximum}.`, 'Send fewer.');
  if (issue?.code === 'too_big') throw new YamoriError('too_large', `${field} is too long.`, 'Send less.');
  throw new YamoriError('not_found', `Check ${field}: ${issue?.message ?? 'invalid'}.`);
}

export const WORKFLOW = z.string().max(100).optional();
export const STAGE = z.string().min(1).max(100);
