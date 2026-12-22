// What a grep found, said in functions: each match's enclosing function, method or
// class with its lines, and the whole of the few most likely to be read next. Agents
// search with grep and then read around each hit; this puts that read in the grep's own
// result (through a hook), so the step after it isn't needed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { relationsOf } from './answer.ts';
import type { CodeIndex, Unit } from './store.ts';

export interface Match {
  file: string;
  line: number;
}

const MAX_FILES = 30;
const MAX_UNITS = 12;
const MAX_BODIES = 3;
const BODY_LINES = 80;

// A path as the file system names it: on Windows a temp folder can be C:\Users\RUNNER~1 in
// one place and C:\Users\runneradmin in another, and only the real form compares.
const realCache = new Map<string, string>();
export function realPath(file: string): string {
  let real = realCache.get(file);
  if (real === undefined) {
    try {
      real = fs.realpathSync.native(file);
    } catch {
      real = file;
    }
    realCache.set(file, real);
  }
  return real;
}

// file:line: or file:line- (rg, grep -n, git grep -n), or line: alone for a search in
// one file (`defaultFile`). Paths are made relative to the project root.
export function matchesIn(
  text: string,
  { root, cwd, defaultFile }: { root: string; cwd: string; defaultFile?: string },
): Match[] {
  const out: Match[] = [];
  const seen = new Set<string>();
  const relative = (file: string) => {
    const absolute = realPath(path.resolve(cwd, file));
    const rel = path.relative(root, absolute);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : undefined;
  };
  // rg's grouped output (its default when not printing to a terminal): a file's name on its own
  // line, then its matches as N:text. Windows line ends are read as plain ones.
  let heading: string | undefined;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    let file: string | undefined;
    let number: number | undefined;
    const full = /^((?:[A-Za-z]:)?[^:\s][^:]*?\.[A-Za-z0-9]{1,8}):(\d+)[:-]/.exec(line);
    if (full) {
      file = relative(full[1] as string);
      number = Number(full[2]);
    } else if (/^(?:[A-Za-z]:)?[^:\s][^:]*\.[A-Za-z0-9]{1,8}$/.test(line.trim())) {
      heading = line.trim();
      continue;
    } else if (heading ?? defaultFile) {
      const bare = /^(\d+)[:-]/.exec(line);
      if (bare) {
        file = relative((heading ?? defaultFile) as string);
        number = Number(bare[1]);
      }
    }
    if (!file || !number) continue;
    const key = `${file}:${number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line: number });
  }
  return out;
}

// The files a grep listed (files-with-matches mode), made relative to the root.
export function filesIn(list: string[], { root, cwd }: { root: string; cwd: string }): string[] {
  return list
    .map((file) =>
      path
        .relative(root, realPath(path.resolve(cwd, file)))
        .split(path.sep)
        .join('/'),
    )
    .filter((rel) => rel && !rel.startsWith('..'));
}

// Lines matching a grep pattern in a few files, read here (for results without lines).
export function searchFiles(
  files: string[],
  pattern: string,
  ignoreCase: boolean,
  sourceOf: (file: string) => string[] | undefined,
): Match[] {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch {
    return [];
  }
  const out: Match[] = [];
  for (const file of files.slice(0, MAX_FILES)) {
    const lines = sourceOf(file) || [];
    lines.forEach((text, index) => {
      if (out.length < 400 && regex.test(text)) out.push({ file, line: index + 1 });
    });
  }
  return out;
}

const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);

export interface AnnotateOptions {
  index: CodeIndex;
  sourceOf: (file: string) => string[] | undefined;
  // file:start-end → sha of what this session was already sent whole.
  sent?: Map<string, string>;
  budgetChars?: number;
  // false: names and lines only, no code (a later search in the session).
  bodies?: boolean;
  // aroundRead: false leaves out the callees' code (callers and callees by name only).
  calleeBodies?: boolean;
}

// Matches grouped by their enclosing unit, with the bodies of the units most likely to
// be read next: those whose definition line matched, then those with the most matches.
export function annotate(
  matches: Match[],
  { index, sourceOf, sent, budgetChars = 5000, bodies: withBodies = true }: AnnotateOptions,
): string {
  const files = [...new Set(matches.map((match) => match.file))].slice(0, MAX_FILES);
  if (!files.length) return '';
  const groups = new Map<string, { unit: Unit; lines: number[]; definition: boolean }>();
  for (const file of files) {
    const units = index.unitsIn(file).filter((unit) => unit.kind !== 'constant');
    if (!units.length) continue;
    for (const match of matches.filter((item) => item.file === file)) {
      const unit = units
        .filter((item) => item.start <= match.line && item.end >= match.line)
        .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
      if (!unit) continue;
      const key = `${file}:${unit.start}-${unit.end}`;
      const group = groups.get(key) || { unit, lines: [], definition: false };
      group.lines.push(match.line);
      // A match on the definition line (or a decorator above it): the agent is looking for it.
      if (match.line <= unit.start + 1) group.definition = true;
      groups.set(key, group);
    }
  }
  if (!groups.size) return '';
  const ranked = [...groups.values()].sort(
    (a, b) =>
      Number(b.definition) - Number(a.definition) || b.lines.length - a.lines.length || a.unit.start - b.unit.start,
  );
  const out = [
    withBodies
      ? 'Yamori: where these matches are (current code, read just now; "whole" means no need to re-read it):'
      : 'Yamori: the functions these matches are in:',
  ];
  let used = out[0]?.length ?? 0;
  let bodies = 0;
  for (const [position, group] of ranked.slice(0, MAX_UNITS).entries()) {
    const { unit } = group;
    const key = `${unit.file}:${unit.start}-${unit.end}`;
    const lines = sourceOf(unit.file) || [];
    const text = lines.slice(unit.start - 1, unit.end);
    const sha = digest(text.join('\n'));
    const size = unit.end - unit.start + 1;
    const repeat = sent?.get(key) === sha;
    const head = `${key} ${unit.label} (${unit.kind}) · matches at ${group.lines.slice(0, 6).join(', ')}${group.lines.length > 6 ? ', …' : ''}`;
    const body =
      withBodies && !repeat && bodies < MAX_BODIES && size <= BODY_LINES && (group.definition || position < 2)
        ? text.map((line, i) => `${unit.start + i}  ${line}`).join('\n')
        : '';
    if (body && used + head.length + body.length + 20 <= budgetChars) {
      out.push(`${head} · whole:`, body);
      used += head.length + body.length + 20;
      bodies++;
      sent?.set(key, sha);
    } else {
      const note = repeat ? ' · already sent whole in this session, unchanged' : '';
      if (used + head.length + note.length > budgetChars) break;
      out.push(head + note);
      used += head.length + note.length;
    }
  }
  if (ranked.length > MAX_UNITS) out.push(`… and ${ranked.length - MAX_UNITS} more functions`);
  return out.length > 1 ? out.join('\n') : '';
}

export interface ReadRange {
  file: string;
  from: number;
  to: number;
}

const READ_UNITS = 4;
const CALLEE_BODY_LINES = 30;
const CALLEE_BODIES = 2;

// What an agent looks up after reading a function: who calls it and what it calls. Said
// for the functions a read covered, with the short callees it didn't read, whole. Every
// function the read covered whole counts as seen, so no hook sends it again.
export function aroundRead(
  ranges: ReadRange[],
  { index, sourceOf, sent, budgetChars = 3000, calleeBodies = true }: AnnotateOptions,
): string {
  const inRead = (file: string, start: number, end: number) =>
    ranges.some((range) => range.file === file && range.from <= start && range.to >= end);
  const touched: Unit[] = [];
  for (const range of ranges) {
    const units = index.unitsIn(range.file).filter((unit) => unit.kind !== 'constant');
    for (const unit of units) {
      if (unit.start > range.to || unit.end < range.from) continue;
      const lines = sourceOf(unit.file) || [];
      if (inRead(unit.file, unit.start, unit.end))
        sent?.set(`${unit.file}:${unit.start}-${unit.end}`, digest(lines.slice(unit.start - 1, unit.end).join('\n')));
      // Functions, not the class around them; a read of one line of a function counts.
      if (unit.kind !== 'class' && unit.kind !== 'block') touched.push(unit);
    }
  }
  // A whole large file read: no telling which functions matter.
  const spread = new Set(touched.map((unit) => unit.file)).size;
  if (!touched.length || touched.length > 12 || spread > 2) return '';
  const context = { index, sourceOf, explanations: {} };
  const out = ['Yamori: around what you just read (current code):'];
  let used = out[0]?.length ?? 0;
  const callees = new Map<number, { unit: Unit; count: number }>();
  for (const unit of touched.slice(0, READ_UNITS)) {
    const { callers, calls } = relationsOf(unit, context);
    const outside = callers.filter((where) => {
      const match = /^(.*):(\d+)/.exec(where);
      return !match || !inRead(match[1] as string, Number(match[2]), Number(match[2]));
    });
    const called = calls.filter((callee) => !inRead(callee.file, callee.start, callee.end));
    for (const callee of called) {
      const entry = callees.get(callee.id) || { unit: callee, count: 0 };
      entry.count++;
      callees.set(callee.id, entry);
    }
    if (!outside.length && !called.length) continue;
    const line = `${unit.file}:${unit.start}-${unit.end} ${unit.label}${outside.length ? ` · called from ${outside.join(', ')}` : ' · no callers found'}${called.length ? ` · calls ${called.map((callee) => `${callee.label} (${callee.file}:${callee.start}-${callee.end})`).join(', ')}` : ''}`;
    if (used + line.length > budgetChars) break;
    out.push(line);
    used += line.length;
  }
  let bodies = 0;
  for (const { unit } of [...callees.values()].sort((a, b) => b.count - a.count)) {
    if (!calleeBodies || bodies >= CALLEE_BODIES) break;
    const size = unit.end - unit.start + 1;
    if (size > CALLEE_BODY_LINES || unit.kind === 'class') continue;
    const key = `${unit.file}:${unit.start}-${unit.end}`;
    const text = (sourceOf(unit.file) || []).slice(unit.start - 1, unit.end);
    const sha = digest(text.join('\n'));
    if (sent?.get(key) === sha) continue;
    const body = `${key} ${unit.label} · whole:\n${text.map((line, i) => `${unit.start + i}  ${line}`).join('\n')}`;
    if (used + body.length > budgetChars) break;
    out.push(body);
    used += body.length;
    sent?.set(key, sha);
    bodies++;
  }
  return out.length > 1 ? out.join('\n') : '';
}
