// The rules for agents, kept in a managed block of the repo's root AGENTS.md (DESIGN v8,
// "The file: managed block"). Pure functions on strings: no fs, no clock, no model.
//
//   <!-- yamori:rules start -->
//   ## Rules for agents
//
//   - Ask before adding a package. <!--y:3f1a-->
//
//   ### When working in src/billing/
//   - Run the billing tests after every edit. <!--y:9c02-->
//   <!-- yamori:rules end -->
//
// Whole-repo rules come first, then one group per folder. Each rule is one line ending in a
// hidden id. Nothing outside the markers is ever changed; broken markers (one missing, two
// of one, or in the wrong order) refuse every write. A line you add or reword inside the
// block is kept (it gets an id on the next write); the md is the source of truth for text.
// Every change returns the new text, a unified diff and an exact inverse. The block is
// capped (MAX_LINES, MAX_BYTES): over it, a change refuses and names a rule that could go;
// it never drops one itself.
import crypto from 'node:crypto';
import { diffArrays } from '../vendor/diff.min.cjs';

export const START = '<!-- yamori:rules start -->';
export const END = '<!-- yamori:rules end -->';
export const TITLE = '## Rules for agents';
export const MAX_LINES = 40;
export const MAX_BYTES = 4096;
export const FILE = 'AGENTS.md';

export type Scope = 'repo' | { folder: string };
export interface Rule {
  id: string;
  text: string;
  scope: Scope;
  // Written by hand in the block, with no id yet (it gets one on the next write).
  hand: boolean;
}
export interface Tombstone {
  id: string;
  text: string;
  deletedAt: number;
}
// What Yamori keeps outside the repo about each rule (files.ts stores it): where it came
// from (a message you sent an agent, and when), whether you pinned it, rules you deleted,
// and when you first said yes to writing rules into this project's AGENTS.md.
export interface RuleSource {
  sessionId?: string;
  agent?: string;
  ts?: number;
  message?: string;
}
export interface SideData {
  rules: Record<string, { text: string; created: number; pinned?: boolean; source?: RuleSource }>;
  tombstones: Tombstone[];
  confirmed?: number;
}
// Undo: the text before (undefined: there was no file) and the text the change wrote.
export interface Inverse {
  before: string | undefined;
  after: string;
}
export type Read = { ok: true; rules: Rule[]; found: boolean } | { ok: false; error: string };
export type Change =
  | { ok: true; text: string; diff: string; undo: Inverse; rule?: Rule; existing?: boolean }
  | { ok: false; error: string; text: string | undefined; droppable?: Rule; tombstoned?: boolean };
export interface Options {
  // Rules you pinned: never named as the one that could go.
  pinned?: (id: string) => boolean;
  // When each rule was made (the oldest unpinned one is named when the block is full).
  created?: (id: string) => number | undefined;
  // Rules you deleted: a suggestion does not bring them back; your click does.
  tombstoned?: Tombstone[];
  source?: 'click' | 'suggestion';
}

const ID = /<!--\s*y:([0-9a-f]{4,8})\s*-->/;
const GROUP = /^\s*###\s+When working in\s+(.+?)\s*$/i;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const norm = (text: string) => text.trim().toLowerCase();
const folderOf = (folder: string) => {
  const clean = folder
    .trim()
    .replace(/^\.?\/+/, '')
    .replace(/\\/g, '/');
  return clean.endsWith('/') ? clean : `${clean}/`;
};
const sameScope = (a: Scope, b: Scope) => (a === 'repo' ? b === 'repo' : b !== 'repo' && a.folder === b.folder);
const eolOf = (text: string | undefined) => (text?.includes('\r\n') ? '\r\n' : '\n');

// Where the block is: both markers once each, the start first. No markers: not found.
function locate(text: string): { start: number; end: number } | undefined | { error: string } {
  const starts = text.split(START).length - 1;
  const ends = text.split(END).length - 1;
  if (!starts && !ends) return undefined;
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (starts !== 1 || ends !== 1 || end < start)
    return {
      error:
        "The Yamori rules block in AGENTS.md has broken markers (one missing, doubled or out of order). Fix them by hand; Yamori won't write the file until then.",
    };
  return { start, end: end + END.length };
}

/** The rules in the block, in order, with their scope. */
export function readRules(text: string | undefined): Read {
  if (text === undefined) return { ok: true, rules: [], found: false };
  const at = locate(text);
  if (at && 'error' in at) return { ok: false, error: at.error };
  if (!at || !('start' in at)) return { ok: true, rules: [], found: false };
  const inside = text.slice(at.start + START.length, at.end - END.length).split(/\r?\n/);
  const rules: Rule[] = [];
  let scope: Scope = 'repo';
  for (const line of inside) {
    if (!line.trim() || line.trim() === TITLE) continue;
    const group = GROUP.exec(line);
    if (group) {
      scope = { folder: folderOf(group[1] as string) };
      continue;
    }
    const id = ID.exec(line)?.[1];
    const words = line.replace(ID, '').replace(BULLET, '').trim();
    if (!words) continue;
    rules.push({ id: id ?? '', text: words, scope, hand: !id });
  }
  return { ok: true, rules, found: true };
}

// A rule's id: from its words (the same words, the same id), unless taken.
function newId(text: string, taken: Set<string>): string {
  for (let n = 0; ; n++) {
    const id = crypto
      .createHash('sha256')
      .update(n ? `${norm(text)}\n${n}` : norm(text))
      .digest('hex')
      .slice(0, 4);
    if (!taken.has(id)) return id;
  }
}
// Every rule with an id (hand lines get theirs now).
function withIds(rules: Rule[]): Rule[] {
  const taken = new Set(rules.map((rule) => rule.id).filter(Boolean));
  return rules.map((rule) => {
    if (rule.id) return { ...rule, hand: false };
    const id = newId(rule.text, taken);
    taken.add(id);
    return { ...rule, id, hand: false };
  });
}

/** The block for these rules: whole-repo ones first, then a group per folder (first seen first). */
export function render(rules: Rule[], eol = '\n'): string {
  const lines = [TITLE];
  const repo = rules.filter((rule) => rule.scope === 'repo');
  const line = (rule: Rule) => `- ${rule.text} <!--y:${rule.id}-->`;
  if (repo.length) lines.push('', ...repo.map(line));
  const folders = [...new Set(rules.flatMap((rule) => (rule.scope === 'repo' ? [] : [rule.scope.folder])))];
  for (const folder of folders)
    lines.push(
      '',
      `### When working in ${folder}`,
      ...rules.filter((rule) => rule.scope !== 'repo' && rule.scope.folder === folder).map(line),
    );
  return [START, ...lines, END].join(eol);
}
const blockLines = (block: string) => block.split(/\r?\n/).length - 2;

/** A unified diff of one file (no file before: from /dev/null). */
export function unifiedDiff(file: string, before: string | undefined, after: string | undefined, context = 3): string {
  const split = (text: string | undefined) =>
    text === undefined || text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const a = split(before),
    b = split(after);
  const parts = diffArrays(a, b) as { value: string[]; added?: boolean; removed?: boolean }[];
  // Lines with their kind and numbers.
  const rows: { kind: ' ' | '-' | '+'; text: string; ai: number; bi: number }[] = [];
  let ai = 0,
    bi = 0;
  for (const part of parts)
    for (const text of part.value) {
      if (part.added) rows.push({ kind: '+', text, ai, bi: bi++ });
      else if (part.removed) rows.push({ kind: '-', text, ai: ai++, bi });
      else rows.push({ kind: ' ', text, ai: ai++, bi: bi++ });
    }
  const changed = rows.map((row, index) => (row.kind === ' ' ? -1 : index)).filter((index) => index >= 0);
  if (!changed.length) return '';
  const out = [
    `--- ${before === undefined ? '/dev/null' : `a/${file}`}`,
    `+++ ${after === undefined ? '/dev/null' : `b/${file}`}`,
  ];
  let index = 0;
  while (index < changed.length) {
    let from = Math.max(0, (changed[index] as number) - context);
    let to = Math.min(rows.length - 1, (changed[index] as number) + context);
    while (index + 1 < changed.length && (changed[index + 1] as number) - context <= to + 1) {
      index++;
      to = Math.min(rows.length - 1, (changed[index] as number) + context);
    }
    from = Math.max(0, from);
    const hunk = rows.slice(from, to + 1);
    const aLines = hunk.filter((row) => row.kind !== '+').length;
    const bLines = hunk.filter((row) => row.kind !== '-').length;
    const aStart = aLines ? (hunk.find((row) => row.kind !== '+')?.ai ?? 0) + 1 : (hunk[0]?.ai ?? 0);
    const bStart = bLines ? (hunk.find((row) => row.kind !== '-')?.bi ?? 0) + 1 : (hunk[0]?.bi ?? 0);
    out.push(`@@ -${aStart},${aLines} +${bStart},${bLines} @@`, ...hunk.map((row) => row.kind + row.text));
    index++;
  }
  return `${out.join('\n')}\n`;
}

// The file with its block written as these rules (added at the end when it had none).
function write(text: string | undefined, rules: Rule[], options: Options): Change {
  const eol = eolOf(text);
  const named = withIds(rules);
  const block = render(named, eol);
  if (blockLines(block) > MAX_LINES || Buffer.byteLength(block, 'utf8') > MAX_BYTES) {
    const over = blockLines(block) > MAX_LINES ? `${MAX_LINES} lines` : '4 KB';
    const unpinned = named.filter((rule) => !options.pinned?.(rule.id));
    const droppable = [...unpinned].sort(
      (a, b) =>
        (options.created?.(a.id) ?? 0) - (options.created?.(b.id) ?? 0) || unpinned.indexOf(a) - unpinned.indexOf(b),
    )[0];
    return {
      ok: false,
      text,
      error: `The rules block is full (${over} at most).${droppable ? ` “${droppable.text}” could go to make room.` : ''} Yamori never removes a rule by itself.`,
      ...(droppable ? { droppable } : {}),
    };
  }
  let next: string;
  const at = text === undefined ? undefined : locate(text);
  if (text === undefined || text === '') next = `${block}${eol}`;
  else if (!at) next = `${text}${text.endsWith(eol) ? '' : eol}${eol}${block}${eol}`;
  else if ('error' in at) return { ok: false, error: at.error, text };
  else next = text.slice(0, at.start) + block + text.slice(at.end);
  return { ok: true, text: next, diff: unifiedDiff(FILE, text, next), undo: { before: text, after: next } };
}
function current(text: string | undefined): { ok: true; rules: Rule[] } | { ok: false; error: string } {
  const read = readRules(text);
  return read.ok ? { ok: true, rules: withIds(read.rules) } : read;
}

/** Adds a rule (in your words) to a scope; the same rule (by words or id) is not added twice. */
export function addRule(
  text: string | undefined,
  rule: { text: string; id?: string },
  scope: Scope,
  options: Options = {},
): Change {
  const now = current(text);
  if ('error' in now) return { ok: false, error: now.error, text };
  const words = rule.text.replace(/\s+/g, ' ').trim();
  if (!words) return { ok: false, error: 'A rule needs words.', text };
  const same = now.rules.find((item) => (rule.id && item.id === rule.id) || norm(item.text) === norm(words));
  // Already there: nothing changes.
  if (same && text !== undefined)
    return { ok: true, text, diff: '', undo: { before: text, after: text }, rule: same, existing: true };
  const stone = options.tombstoned?.find((item) => (rule.id && item.id === rule.id) || norm(item.text) === norm(words));
  if (stone && options.source !== 'click')
    return {
      ok: false,
      error: 'You deleted this rule. Yamori will not add it again unless you do.',
      text,
      tombstoned: true,
    };
  const where: Scope = scope === 'repo' ? 'repo' : { folder: folderOf(scope.folder) };
  // After the last rule of its scope (a new group goes last).
  const index = now.rules.map((item) => sameScope(item.scope, where)).lastIndexOf(true);
  const fresh: Rule = { id: rule.id ?? '', text: words, scope: where, hand: false };
  const rules =
    index < 0
      ? where === 'repo'
        ? [fresh, ...now.rules]
        : [...now.rules, fresh]
      : [...now.rules.slice(0, index + 1), fresh, ...now.rules.slice(index + 1)];
  const written = write(text, rules, options);
  if (!written.ok) return written;
  const added = readRules(written.text).ok
    ? (readRules(written.text) as { rules: Rule[] }).rules.find(
        (item) => norm(item.text) === norm(words) && sameScope(item.scope, where),
      )
    : undefined;
  return { ...written, ...(added ? { rule: added } : {}) };
}

/** Rewords a rule; its id and place stay. */
export function editRule(text: string | undefined, id: string, words: string, options: Options = {}): Change {
  const now = current(text);
  if ('error' in now) return { ok: false, error: now.error, text };
  const rule = now.rules.find((item) => item.id === id);
  if (!rule) return { ok: false, error: 'That rule is not in AGENTS.md any more.', text };
  const clean = words.replace(/\s+/g, ' ').trim();
  if (!clean) return { ok: false, error: 'A rule needs words.', text };
  return write(
    text,
    now.rules.map((item) => (item.id === id ? { ...item, text: clean } : item)),
    options,
  );
}

/** Removes a rule (the file layer keeps a tombstone). */
export function deleteRule(text: string | undefined, id: string, options: Options = {}): Change {
  const now = current(text);
  if ('error' in now) return { ok: false, error: now.error, text };
  if (!now.rules.some((item) => item.id === id))
    return { ok: false, error: 'That rule is not in AGENTS.md any more.', text };
  return write(
    text,
    now.rules.filter((item) => item.id !== id),
    options,
  );
}

/** Moves a rule to another scope; it keeps its id and words. */
export function moveRule(text: string | undefined, id: string, scope: Scope, options: Options = {}): Change {
  const now = current(text);
  if ('error' in now) return { ok: false, error: now.error, text };
  const rule = now.rules.find((item) => item.id === id);
  if (!rule) return { ok: false, error: 'That rule is not in AGENTS.md any more.', text };
  const where: Scope = scope === 'repo' ? 'repo' : { folder: folderOf(scope.folder) };
  const rest = now.rules.filter((item) => item.id !== id);
  const index = rest.map((item) => sameScope(item.scope, where)).lastIndexOf(true);
  const moved = { ...rule, scope: where };
  const rules =
    index < 0
      ? where === 'repo'
        ? [moved, ...rest]
        : [...rest, moved]
      : [...rest.slice(0, index + 1), moved, ...rest.slice(index + 1)];
  return write(text, rules, options);
}

/** Undo: the exact bytes before, unless the file changed since the change was written. */
export function undoChange(
  current: string | undefined,
  inverse: Inverse,
): { ok: true; text: string | undefined } | { ok: false; error: string } {
  if (current !== inverse.after)
    return {
      ok: false,
      error: 'AGENTS.md has changed since that change, so undoing it would lose your edit. Change it by hand instead.',
    };
  return { ok: true, text: inverse.before };
}

/**
 * CLAUDE.md and the rules: Claude Code reads AGENTS.md through an `@AGENTS.md` import. One
 * that has no import gets it (one line at its end); one that has it is left alone; when there
 * is none, none is made: a CLAUDE.md holding only the import is offered.
 */
export function claudeImport(
  text: string | undefined,
): { action: 'none' } | { action: 'add'; text: string; diff: string } | { action: 'offer'; text: string } {
  if (text === undefined) return { action: 'offer', text: '@AGENTS.md\n' };
  if (/(^|\s)@\.?\/?AGENTS\.md\b/m.test(text)) return { action: 'none' };
  const eol = eolOf(text);
  const next = `${text}${text === '' || text.endsWith(eol) ? '' : eol}${text === '' ? '' : eol}@AGENTS.md${eol}`;
  return { action: 'add', text: next, diff: unifiedDiff('CLAUDE.md', text, next) };
}

/**
 * The side data after reading the block: rules it knew that are gone are tombstones (you
 * deleted them by hand); rules in the block it did not know are recorded (you added them).
 */
export function reconcile(rules: Rule[], side: SideData, now: number): SideData {
  const ids = new Set(rules.map((rule) => rule.id));
  const tombstones = [...side.tombstones];
  const known: SideData['rules'] = {};
  for (const [id, info] of Object.entries(side.rules)) {
    if (ids.has(id)) known[id] = info;
    else if (!tombstones.some((stone) => stone.id === id)) tombstones.push({ id, text: info.text, deletedAt: now });
  }
  for (const rule of rules) {
    if (!rule.id) continue;
    const info = known[rule.id];
    known[rule.id] = info ? { ...info, text: rule.text } : { text: rule.text, created: now };
  }
  return { ...(side.confirmed ? { confirmed: side.confirmed } : {}), rules: known, tombstones };
}
