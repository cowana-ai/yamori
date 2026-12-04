// What every `yamori` command shares: where output goes, color, exit codes and the
// token confirmation for costly steps (core spec §6). stdout carries the answer (JSON
// with --json); notes, progress and errors go to stderr.
import readline from 'node:readline';
import * as z from 'zod/v4';
import { asYamoriError, type ErrorCode } from '../errors.ts';
import { prune } from '../mcp/budgets.ts';
import { createStyle, type Style } from './style.ts';

// 0 ok; 1 error; 2 bad usage; 3 no map or no explanation; 4 no provider or logged
// out; 5 rate limited, or the user declined a costly step.
export const EXIT = { ok: 0, error: 1, usage: 2, missing: 3, provider: 4, declined: 5 } as const;

export function exitFor(code: ErrorCode | undefined): number {
  if (code === 'no_map') return EXIT.missing;
  if (code === 'no_provider' || code === 'provider_logged_out') return EXIT.provider;
  if (code === 'rate_limited' || code === 'declined') return EXIT.declined;
  return EXIT.error;
}

// A failure the command reports and exits with; `code` is the Yamori error code shown
// with --json.
export class CliError extends Error {
  readonly exitCode: number;
  readonly code: string;
  readonly hint?: string;
  constructor(exitCode: number, code: string, message: string, hint?: string) {
    super(message);
    this.exitCode = exitCode;
    this.code = code;
    if (hint) this.hint = hint;
  }
}
export const usage = (message: string, hint?: string): CliError => new CliError(EXIT.usage, 'usage', message, hint);

export interface GlobalOptions {
  root?: string;
  json?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  color?: boolean;
}

export interface Io {
  readonly json: boolean;
  readonly quiet: boolean;
  readonly color: boolean;
  // Colors, width and wrapping for text output (plain when color is off).
  readonly style: Style;
  // A person at a terminal who can answer a question.
  readonly interactive: boolean;
  out(text: string): void;
  // Notes and progress: dropped with --quiet.
  note(text: string): void;
  // A value printed as JSON (with --json), without empty fields, checked against its
  // schema first.
  value(schema: z.ZodType, value: unknown): void;
  bold(text: string): string;
  dim(text: string): string;
  ask(question: string): Promise<string>;
}

export interface Streams {
  stdout: NodeJS.WritableStream & { isTTY?: boolean; columns?: number };
  stderr: NodeJS.WritableStream & { isTTY?: boolean };
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  env: NodeJS.ProcessEnv;
}

export function createIo(options: GlobalOptions, streams: Streams): Io {
  const json = !!options.json;
  const quiet = !!options.quiet;
  // --no-color and NO_COLOR win; FORCE_COLOR colors piped output (as other CLIs do);
  // otherwise only a terminal gets color. --json never does.
  const force = !!streams.env.FORCE_COLOR && streams.env.FORCE_COLOR !== '0';
  const color =
    options.color !== false &&
    !streams.env.NO_COLOR &&
    !json &&
    (force || (streams.env.TERM !== 'dumb' && !!streams.stdout.isTTY));
  const style = (open: string, close: string) => (text: string) =>
    color ? `\x1b[${open}m${text}\x1b[${close}m` : text;
  const look = createStyle({ color, ...(streams.stdout.isTTY ? { columns: streams.stdout.columns } : {}) });
  return {
    json,
    quiet,
    color,
    style: look,
    interactive: !!streams.stdin.isTTY && !!streams.stderr.isTTY,
    out: (text) => streams.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
    note: (text) => {
      if (!quiet) streams.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
    },
    value: (schema, value) => {
      streams.stdout.write(`${JSON.stringify(schema.parse(prune(value) ?? {}), null, 2)}\n`);
    },
    bold: style('1', '22'),
    dim: style('2', '22'),
    ask: (question) =>
      new Promise((resolve) => {
        const prompt = readline.createInterface({ input: streams.stdin, output: streams.stderr });
        prompt.question(question, (answer) => {
          prompt.close();
          resolve(answer);
        });
        prompt.on('close', () => resolve(''));
      }),
  };
}

// "12k", "1.2M": how big a model call is.
export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}k`;
  return String(count);
}

// Before a costly step: without --yes it asks at a terminal, and without a terminal it
// stops (exit 5) before anything runs.
export function requireConsent(io: Io, yes: boolean | undefined, what: string): void {
  if (yes || io.interactive) return;
  throw new CliError(
    EXIT.declined,
    'declined',
    `${what} calls your AI provider and costs tokens.`,
    'Run it at a terminal to confirm, or pass --yes.',
  );
}
export function confirmTokens(io: Io, yes: boolean | undefined, provider: string) {
  return async (estimate: number): Promise<boolean> => {
    if (yes) return true;
    const answer = await io.ask(
      `This will use about ${formatTokens(estimate)} tokens of your ${provider} plan. Continue? [y/N] `,
    );
    return /^y(es)?$/i.test(answer.trim());
  };
}

export const ErrorOutput = z.object({ error: z.string(), message: z.string(), hint: z.string().optional() });

// Any failure, as a CliError with its exit code.
export function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  const known = asYamoriError(error);
  if (known) return new CliError(exitFor(known.code), known.code, known.message, known.hint);
  return new CliError(EXIT.error, 'error', String((error as Error)?.message || error));
}
