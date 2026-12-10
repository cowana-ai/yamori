// How `yamori` text output looks: one accent color, dim for what is secondary, box-drawing
// rules between sections, and words wrapped to the terminal. Colors come from
// node:util styleText (no dependency) and only when the Io says so: never with --json,
// when piped, with NO_COLOR or --no-color. Every renderer returns plain text otherwise.
import os from 'node:os';
import path from 'node:path';
import { styleText } from 'node:util';

type Format = Parameters<typeof styleText>[0];

export interface Style {
  readonly color: boolean;
  // Columns to wrap at.
  readonly width: number;
  bold(text: string): string;
  dim(text: string): string;
  accent(text: string): string;
  title(text: string): string;
  good(text: string): string;
  warn(text: string): string;
  bad(text: string): string;
  // "── Parts ───────…", as wide as the text column.
  rule(label: string): string;
  // Words wrapped to the width, every line after the first indented by `indent` (the
  // first line is indented by `first`, default the same).
  wrap(text: string, indent?: number, first?: number): string;
  // A section title in help, doctor and status pages.
  heading(text: string): string;
  // A command or code a person may type, as in "run yamori doctor".
  code(text: string): string;
  // An address to open.
  link(text: string): string;
  // The status mark at the start of a line: ✓ ok, ! warn, ✗ fail, · neutral.
  mark(kind: Mark): string;
  // Label and value rows, labels padded to one column and values wrapped under
  // themselves: `  Label   value that wraps`.
  rows(
    rows: Row[],
    options?: { indent?: number; gap?: number; labelWidth?: number; marked?: boolean; dimLabels?: boolean },
  ): string;
}
export type Mark = 'ok' | 'warn' | 'fail' | 'none';
// A row: label, value, and an optional mark before the label.
export type Row = readonly [label: string, value: string, mark?: Mark];

const MARKS: Record<Mark, string> = { ok: '✓', warn: '!', fail: '✗', none: '·' };

// Wrapping stays readable on wide terminals and usable on narrow ones.
export const MIN_WIDTH = 40;
export const MAX_WIDTH = 100;
export const PLAIN_WIDTH = 80;

export function createStyle({ color, columns }: { color: boolean; columns?: number }): Style {
  const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, columns && columns > 0 ? columns : PLAIN_WIDTH));
  // The Io has already decided whether color is on; styleText shouldn't decide again.
  const paint = (format: Format) => (text: string) =>
    color && text ? styleText(format, text, { validateStream: false }) : text;
  const dim = paint('dim');
  const wrap = (text: string, indent = 0, first = indent) => {
    const out: string[] = [];
    for (const paragraph of String(text).split('\n')) {
      let line = ' '.repeat(out.length ? indent : first);
      let start = line.length;
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        if (line.length > start && line.length + 1 + word.length > width) {
          out.push(line);
          line = ' '.repeat(indent);
          start = indent;
        }
        line += (line.length > start ? ' ' : '') + word;
      }
      out.push(line);
    }
    return out.join('\n');
  };
  const good = paint('green');
  const warn = paint('yellow');
  const bad = paint('red');
  const bold = paint('bold');
  const mark = (kind: Mark) => ({ ok: good, warn, fail: bad, none: dim })[kind](MARKS[kind]);
  const rows = (
    items: Row[],
    {
      indent = 2,
      gap = 3,
      ...fixed
    }: { indent?: number; gap?: number; labelWidth?: number; marked?: boolean; dimLabels?: boolean } = {},
  ) => {
    // A fixed label width and mark column line several tables up as one.
    const marked = fixed.marked ?? items.some((item) => item[2]);
    const lead = indent + (marked ? 2 : 0);
    const labelWidth = fixed.labelWidth ?? Math.max(0, ...items.map((item) => item[0].length));
    const valueAt = lead + labelWidth + gap;
    return items
      .map(([label, value, kind]) => {
        const head = `${' '.repeat(indent)}${marked ? `${kind ? mark(kind) : ' '} ` : ''}${fixed.dimLabels ? dim(label.padEnd(labelWidth)) : label.padEnd(labelWidth)}${' '.repeat(gap)}`;
        // Values too wide for the column go on the next line, indented.
        const body = valueAt + 12 > width ? `\n${wrap(value, lead + 2)}` : wrap(value, valueAt).slice(valueAt);
        return `${head}${body}`.trimEnd();
      })
      .join('\n');
  };
  return {
    color,
    width,
    bold,
    dim,
    accent: paint('cyan'),
    title: paint(['bold', 'cyan']),
    good,
    warn,
    bad,
    rule: (label: string) => dim(`── ${label} ${'─'.repeat(Math.max(3, width - label.length - 4))}`),
    wrap,
    heading: bold,
    code: paint('cyan'),
    link: paint(['cyan', 'underline']),
    mark,
    rows,
  };
}

// A path under the home folder, as ~/… (shorter, and the same on every machine).
export function tilde(file: string, home: string = os.homedir()): string {
  if (!home || home === path.sep) return file;
  if (file === home) return '~';
  return file.startsWith(home + path.sep) ? `~${path.sep}${file.slice(home.length + 1)}` : file;
}

// The escape sequences styleText writes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point.
const ESCAPES = /\x1b\[[0-9;]*m/g;
export const strip = (text: string): string => text.replace(ESCAPES, '');
export const hasColor = (text: string): boolean => strip(text) !== text;
// Visible length of a string that may hold color codes.
export const visible = (text: string): number => strip(text).length;
export const pad = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - visible(text)));
