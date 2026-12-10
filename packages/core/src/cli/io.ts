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
  // A step that takes a while, on stderr: a spinner (or a bar, once `bar` is called) at a
  // terminal, plain lines elsewhere; nothing with --quiet or --json.
  progress(text: string): Progress;
}

export interface Progress {
  // New words for the same step.
  text(text: string): void;
  // How far a download is.
  bar(received: number, total: number): void;
  // The step ended: ✓ and these words (the step's own words by default).
  done(text?: string): void;
  // The step failed or stopped: the line is cleared, then ✗ and these words if any.
  fail(text?: string): void;
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const BAR = 24;
// "1.2 GB": sizes in a progress line.
const size = (bytes: number) =>
  bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6
      ? `${Math.round(bytes / 1e6)} MB`
      : `${Math.round(bytes / 1e3)} kB`;

function createProgress(write: (text: string) => void, live: boolean, style: Style, first: string): Progress {
  let words = first;
  let frame = 0;
  let line = '';
  let shown = -10;
  let ended = false;
  const draw = () => {
    if (ended) return;
    const spin = style.accent(FRAMES[frame++ % FRAMES.length] ?? '');
    write(`\r\x1b[2K${spin} ${words}${line ? `  ${line}` : ''}`);
  };
  const timer = live ? setInterval(draw, 80) : undefined;
  timer?.unref?.();
  if (live) draw();
  else write(`${words}…\n`);
  const end = (mark: string) => {
    if (ended) return;
    ended = true;
    if (timer) clearInterval(timer);
    if (live) write('\r\x1b[2K');
    if (mark) write(`${mark}\n`);
  };
  return {
    text: (text) => {
      words = text;
      if (!live) write(`${text}…\n`);
    },
    bar: (received, total) => {
      const share = total > 0 ? Math.min(1, received / total) : 0;
      const percent = Math.floor(share * 100);
      if (live) {
        const filled = Math.round(share * BAR);
        line = `${style.accent('█'.repeat(filled))}${style.dim('░'.repeat(BAR - filled))} ${String(percent).padStart(3)}%  ${style.dim(`${size(received)} of ${size(total)}`)}`;
      } else if (percent >= shown + 10) {
        shown = percent - (percent % 10);
        write(style.dim(`  ${percent}% of ${size(total)}\n`));
      }
    },
    done: (text) => end(`${style.mark('ok')} ${text ?? words}`),
    fail: (text) => end(text ? `${style.mark('fail')} ${text}` : ''),
  };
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
  // Progress is drawn in place only on a terminal stderr, and colored as stderr allows.
  const liveProgress = !!streams.stderr.isTTY && streams.env.TERM !== 'dumb';
  const progressStyle = createStyle({
    color: options.color !== false && !streams.env.NO_COLOR && !json && (force || liveProgress),
  });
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
    progress: (text) =>
      quiet || json
        ? { text: () => {}, bar: () => {}, done: () => {}, fail: () => {} }
        : createProgress((chunk) => streams.stderr.write(chunk), liveProgress, progressStyle, text),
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
