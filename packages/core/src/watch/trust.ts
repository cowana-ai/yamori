// Workflow 1, trust on the map (local agent spec §3.1). Deterministic, on every save and
// commit, with no model: a changed file (its digest differs from the mapped one) marks
// its unpinned stages stale through the stage store (so open maps refresh), stamps the
// file as last changed, and marks local drafts in it stale. The trust roll-up for the
// bins map (fresh, mixed, stale per step, stage and job) is read from those marks.
// When idle, the local model may patch 1–2 lines of a stale stage note, or leave it
// stale; a patch that cannot apply or would touch pinned text becomes "stale".
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Schema } from '../ai/json-check.ts';
import { type AgentTask, AttemptFailure } from '../ai/local-agent.ts';
import project from '../project/graph.cjs';
import { lineDiff } from './diff.ts';

// biome-ignore lint/suspicious/noExplicitAny: the stage store is untyped (stages/db.ts).
type StageDb = any;

export function digestOf(root: string, rel: string): string {
  try {
    const raw = fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
    return crypto.createHash('sha256').update(project.sourceView(rel, raw).text).digest('hex');
  } catch {
    return 'removed';
  }
}

// Whether a watcher is on for this project: its heartbeat in watch_state, at most 5
// minutes old (an editor that quit without stopping it stops counting), and which kind of
// host runs it (lease.ts: an editor, the browser map, or an agent's MCP server; a heartbeat
// from before leases is an editor's).
export function watcherState(
  db: StageDb,
  now = Date.now(),
): { on: boolean; mode?: string; holder?: 'editor' | 'serve' | 'mcp'; id?: string } {
  try {
    const row = db.get?.("SELECT value FROM watch_state WHERE key = 'watcher'") as { value: string } | undefined;
    const value = row ? JSON.parse(row.value) : undefined;
    if (!value?.on || now - Number(value.at) > 5 * 60_000) return { on: false };
    const mode = (db.get?.("SELECT value FROM watch_state WHERE key = 'mode'") as { value: string } | undefined)?.value;
    const holder = ['editor', 'serve', 'mcp'].includes(value.holder) ? value.holder : 'editor';
    return { on: true, ...(mode ? { mode } : {}), holder, ...(typeof value.id === 'string' ? { id: value.id } : {}) };
  } catch {
    return { on: false };
  }
}

export type Trust = 'fresh' | 'mixed' | 'stale';
export interface TrustSummary {
  // Mapped files whose code changed since they were mapped: file → last changed (ms).
  files: Record<string, number>;
  // 'part|stage' and part → trust and the last change under it.
  stages: Record<string, { trust: Trust; changedAt?: number }>;
  parts: Record<string, { trust: Trust; changedAt?: number }>;
  system: Trust;
}

const rollUp = (values: Trust[]): Trust =>
  !values.length || values.every((value) => value === 'fresh')
    ? 'fresh'
    : values.every((value) => value === 'stale')
      ? 'stale'
      : 'mixed';

// The roll-up from the stage store and the watcher's stamps. A stage marked stale is
// stale; otherwise its steps decide (all changed: stale, some: mixed). Jobs and the
// system roll up their children. Pinned stages are never stale, but stamps still move.
export function trustSummary(db: StageDb): TrustSummary {
  const touched = new Map<string, number>();
  try {
    for (const row of db.all(
      `SELECT t.file AS file, t.at AS at FROM watch_touched t
       WHERE EXISTS (SELECT 1 FROM files f WHERE f.path = t.file AND f.hash <> t.hash)`,
    ) as { file: string; at: number }[])
      touched.set(row.file, row.at);
  } catch {
    /* No watcher table yet: nothing touched. */
  }
  const stages: TrustSummary['stages'] = {};
  const parts: TrustSummary['parts'] = {};
  const rows = db.all(
    'SELECT s.workflow_id AS part, s.id AS stage, s.stale AS stale, s.pinned AS pinned FROM stages s ORDER BY s.workflow_id, s.position',
  ) as { part: string; stage: string; stale: number; pinned: number }[];
  const stepFiles = db.all('SELECT workflow_id AS part, stage_id AS stage, file FROM steps') as {
    part: string;
    stage: string;
    file: string;
  }[];
  const byStage = new Map<string, string[]>();
  for (const step of stepFiles) {
    const key = `${step.part}|${step.stage}`;
    byStage.set(key, [...(byStage.get(key) ?? []), step.file]);
  }
  const partTrust = new Map<string, Trust[]>();
  for (const row of rows) {
    const key = `${row.part}|${row.stage}`;
    const files = byStage.get(key) ?? [];
    const changed = files.filter((file) => touched.has(file));
    const changedAt = changed.length ? Math.max(...changed.map((file) => touched.get(file) as number)) : undefined;
    const trust: Trust = row.stale
      ? 'stale'
      : row.pinned || !changed.length
        ? 'fresh'
        : changed.length === files.length
          ? 'stale'
          : 'mixed';
    stages[key] = { trust, ...(changedAt ? { changedAt } : {}) };
    partTrust.set(row.part, [...(partTrust.get(row.part) ?? []), trust]);
    if (changedAt)
      parts[row.part] = { trust: 'fresh', changedAt: Math.max(parts[row.part]?.changedAt ?? 0, changedAt) };
  }
  for (const [part, values] of partTrust) parts[part] = { ...parts[part], trust: rollUp(values) };
  return {
    files: Object.fromEntries(touched),
    stages,
    parts,
    system: rollUp(Object.values(parts).map((part) => part.trust)),
  };
}

// Which functions really changed between two versions of a file (the watcher's own
// baseline and now), ignoring blank lines and trailing spaces: symbol → before/after.
const normalize = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .join('\n');
export async function symbolChanges(
  rel: string,
  before: string,
  after: string,
  // biome-ignore lint/suspicious/noExplicitAny: project.Indexer (graph.cjs).
  indexer: any,
): Promise<Map<string, { before: string; after: string }>> {
  const bodies = async (text: string) => {
    const lines = text.split('\n');
    const out = new Map<string, string>();
    if (!text) return out;
    for (const def of ((await indexer.extract(rel, text)).defs ?? []) as {
      name: string;
      line: number;
      start?: number;
      end?: number;
    }[])
      if (!out.has(def.name))
        out.set(
          def.name,
          lines.slice((def.start || def.line) - 1, Math.max(def.end || def.line, def.start || def.line)).join('\n'),
        );
    return out;
  };
  const old = await bodies(before);
  const now = await bodies(after);
  const changed = new Map<string, { before: string; after: string }>();
  for (const name of new Set([...old.keys(), ...now.keys()])) {
    const a = old.get(name) ?? '';
    const b = now.get(name) ?? '';
    if (normalize(a) !== normalize(b)) changed.set(name, { before: a, after: b });
  }
  return changed;
}
// What changed, for the model: only the lines that changed in each step (not the first
// part of a long body, which for a class is its unchanged start). Smallest steps first;
// a step around another (a class around its changed method) shows only the lines not
// already shown, and nothing when there are none.
export function changeText(changed: { file: string; symbol: string; before: string; after: string }[]): string {
  const diffs = changed
    .map((step) => ({ step, lines: lineDiff(step.before, step.after) }))
    .sort((a, b) => a.lines.length - b.lines.length || a.step.after.length - b.step.after.length);
  const shown = new Set<string>();
  const parts: string[] = [];
  for (const { step, lines } of diffs) {
    const rest = lines.filter((line) => !shown.has(`${step.file}\0${line}`));
    if (!rest.length) continue;
    for (const line of rest) shown.add(`${step.file}\0${line}`);
    const what = !step.after ? 'removed' : !step.before ? 'new' : 'changed';
    const body = rest.length > 40 ? [...rest.slice(0, 40), `… ${rest.length - 40} more changed lines`] : rest;
    const label = rest.length < lines.length ? 'other lines that changed' : 'the lines that changed';
    parts.push(`${step.symbol}() in ${step.file} (${what}), ${label} (- removed, + added):\n${body.join('\n')}`);
  }
  return parts.slice(0, 3).join('\n\n');
}

// --- the small local update of a stale stage note ---
// The model sends the whole note back (small models cannot quote text exactly), and
// Yamori decides: at most two sentences changed, most of the note's words kept in order
// (60%, few added: a rewrite or a change log is not an update), every pinned sentence
// still there; otherwise the note stays stale. "unchanged" and "stale" are valid answers.
export interface UpdateResult {
  op: 'update' | 'stale' | 'unchanged';
  note: string | null;
}
export const UPDATE_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['op', 'note'],
  properties: {
    op: { type: 'string', enum: ['update', 'stale', 'unchanged'] },
    note: { type: ['string', 'null'], maxLength: 2000 },
  },
};

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
export const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map(squash)
    .filter(Boolean);
// How many sentences were removed or added (a changed one counts once).
export function sentencesChanged(before: string, after: string): number {
  const a = sentencesOf(before);
  const b = sentencesOf(after);
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (table[i] as number[])[j] =
        a[i] === b[j]
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((table[i + 1] as number[])[j] as number, (table[i] as number[])[j + 1] as number);
  const kept = (table[0] as number[])[0] as number;
  return Math.max(a.length - kept, b.length - kept);
}
// How much of the old note survives, word by word in order (0..1), and how many words
// were added: an update keeps the note and fixes a part of it; a rewrite is not one.
const wordsOf = (text: string) => text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
export function wordsKept(before: string, after: string): { kept: number; added: number } {
  const a = wordsOf(before);
  const b = wordsOf(after);
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = a.length - 1; i >= 0; i--) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = b.length - 1; j >= 0; j--)
      row[j] = a[i] === b[j] ? (previous[j + 1] as number) + 1 : Math.max(previous[j] as number, row[j + 1] as number);
    previous = row;
  }
  const common = previous[0] as number;
  return { kept: a.length ? common / a.length : 1, added: b.length - common };
}
export function applyUpdate(
  body: string,
  result: UpdateResult,
  pinned: string[],
): { op: UpdateResult['op']; body: string } {
  if (result.op !== 'update') return { op: result.op, body };
  const note = (result.note ?? '').trim();
  if (!note) throw new AttemptFailure('patch', 'An update needs the new note.');
  if (squash(note) === squash(body)) return { op: 'unchanged', body };
  const words = wordsKept(body, note);
  if (
    sentencesChanged(body, note) > 2 ||
    words.kept < 0.6 ||
    words.added > Math.max(20, wordsOf(body).length * 0.4) ||
    note.length > body.length * 2 + 200
  )
    return { op: 'stale', body };
  for (const sentence of pinned)
    if (squash(body).includes(squash(sentence)) && !squash(note).includes(squash(sentence)))
      return { op: 'stale', body };
  return { op: 'update', body: note };
}

// Founder notes, line by line: the sentences no patch may change.
export const pinnedSentences = (notes: string): string[] =>
  notes
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
        // A founder note's stamp ("2026-11-30 · You: …") is not part of the sentence.
        .replace(/^\d{4}-\d{2}-\d{2}\s*·\s*[^:]{1,60}:\s*/, '')
        .trim(),
    )
    .filter((line) => line.length > 3);

export function patchTask({
  stage,
  note,
  pinned,
  changed,
}: {
  stage: { name: string };
  note: string;
  pinned: string[];
  changed: string;
}): AgentTask<{ op: UpdateResult['op']; body: string }> {
  return {
    system: [
      `The note for the stage "${stage.name}" may be out of date: its code changed.`,
      'Answer op "unchanged" if the note is still true. If one or two sentences are now wrong, answer',
      '"update" with the whole note, those sentences fixed and every other word kept. If it needs more',
      'than that, answer "stale". The note says what the stage does, never what changed: do not',
      'describe the change. Keep the pinned sentences exactly.',
    ].join(' '),
    user: [
      `Note:\n${note}`,
      pinned.length ? `Pinned sentences (keep exactly):\n- ${pinned.join('\n- ')}` : '',
      `What changed:\n${changed.slice(0, 6000)}`,
      'Return {"op": "update"|"stale"|"unchanged", "note": the whole note | null}.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: UPDATE_SCHEMA,
    accept: (value) => applyUpdate(note, value as UpdateResult, pinned),
    temperature: 0.2,
  };
}
