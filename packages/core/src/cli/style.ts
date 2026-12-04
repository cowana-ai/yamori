// How `yamori` text output looks: one accent color, dim for what is secondary, box-drawing
// rules between sections, and words wrapped to the terminal. Colors come from
// node:util styleText (no dependency) and only when the Io says so: never with --json,
// when piped, with NO_COLOR or --no-color. Every renderer returns plain text otherwise.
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
}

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
  return {
    color,
    width,
    bold: paint('bold'),
    dim,
    accent: paint('cyan'),
    title: paint(['bold', 'cyan']),
    good: paint('green'),
    warn: paint('yellow'),
    bad: paint('red'),
    rule: (label: string) => dim(`── ${label} ${'─'.repeat(Math.max(3, width - label.length - 4))}`),
    wrap,
  };
}

// The escape sequences styleText writes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point.
const ESCAPES = /\x1b\[[0-9;]*m/g;
export const strip = (text: string): string => text.replace(ESCAPES, '');
export const hasColor = (text: string): boolean => strip(text) !== text;
// Visible length of a string that may hold color codes.
export const visible = (text: string): number => strip(text).length;
export const pad = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - visible(text)));
