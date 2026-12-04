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
// minutes old (an editor that quit without stopping it stops counting).
export function watcherState(db: StageDb, now = Date.now()): { on: boolean; mode?: string } {
  try {
    const row = db.get?.("SELECT value FROM watch_state WHERE key = 'watcher'") as { value: string } | undefined;
    const value = row ? JSON.parse(row.value) : undefined;
    if (!value?.on || now - Number(value.at) > 5 * 60_000) return { on: false };
    const mode = (db.get?.("SELECT value FROM watch_state WHERE key = 'mode'") as { value: string } | undefined)?.value;
    return { on: true, ...(mode ? { mode } : {}) };
  } catch {
    return { on: false };
  }
}

// The same check for a folder, without a stage store open: the project around dir (the
// nearest .yamori/yamori.db), read once, read-only. For the MCP server at start.
export function watcherOnAt(dir: string, now = Date.now()): boolean {
  let at = path.resolve(dir);
  for (let depth = 0; depth < 40; depth++) {
    const file = path.join(at, '.yamori', 'yamori.db');
    if (fs.existsSync(file)) {
      try {
        const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
        if (!sqlite) return false;
        const db = new sqlite.DatabaseSync(file, { readOnly: true });
        try {
          return watcherState({ get: (sql: string) => db.prepare(sql).get() }, now).on;
        } finally {
          db.close();
        }
      } catch {
        return false;
      }
    }
    const up = path.dirname(at);
    if (up === at) break;
    at = up;
  }
  return false;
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
export function changeText(changed: { file: string; symbol: string; before: string; after: string }[]): string {
  return changed
    .slice(0, 3)
    .map(
      (step) =>
        `${step.symbol}() in ${step.file}\nBefore:\n${step.before.slice(0, 1500)}\nNow:\n${step.after.slice(0, 1500) || '(removed)'}`,
    )
    .join('\n\n');
}

// --- the 1–2 line local patch of a stale stage note ---
export interface PatchResult {
  op: 'patch' | 'stale' | 'unchanged';
  replace: string | null;
  with: string | null;
}
export const PATCH_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['op', 'replace', 'with'],
  properties: {
    op: { type: 'string', enum: ['patch', 'stale', 'unchanged'] },
    replace: { type: ['string', 'null'], maxLength: 600 },
    with: { type: ['string', 'null'], maxLength: 600 },
  },
};

const lineCount = (text: string) => text.split('\n').length;
// The note after the patch, or "stale" when it cannot be applied safely: replace must
// occur exactly once, change at most 2 lines, and leave every pinned sentence whole.
// A replace that is not in the body is a failed attempt (the model misread the note).
export function applyPatch(
  body: string,
  patch: PatchResult,
  pinned: string[],
): { op: PatchResult['op']; body: string } {
  if (patch.op !== 'patch') return { op: patch.op, body };
  const replace = patch.replace ?? '';
  const next = patch.with ?? '';
  if (!replace.trim()) throw new AttemptFailure('patch', 'A patch needs the text it replaces.');
  const at = body.indexOf(replace);
  if (at < 0) throw new AttemptFailure('patch', 'The text to replace is not in the note.');
  if (body.indexOf(replace, at + 1) >= 0) return { op: 'stale', body };
  if (lineCount(replace) > 2 || lineCount(next) > 2) return { op: 'stale', body };
  const patched = body.slice(0, at) + next + body.slice(at + replace.length);
  for (const sentence of pinned)
    if (body.includes(sentence) && !patched.includes(sentence)) return { op: 'stale', body };
  for (const sentence of pinned)
    if (replace.includes(sentence) || sentence.includes(replace)) return { op: 'stale', body };
  return { op: 'patch', body: patched };
}

// Founder notes, line by line: the sentences no patch may change.
export const pinnedSentences = (notes: string): string[] =>
  notes
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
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
}): AgentTask<{ op: PatchResult['op']; body: string }> {
  return {
    system: [
      `The note for the stage "${stage.name}" may be out of date: its code changed.`,
      'Answer op "unchanged" if the note is still true, "patch" to fix one or two lines (replace: the exact old text,',
      'with: the new text), or "stale" if it needs more than that. Never change the pinned lines.',
    ].join(' '),
    user: [
      `Note:\n${note}`,
      pinned.length ? `Pinned lines (never change):\n- ${pinned.join('\n- ')}` : '',
      `What changed:\n${changed.slice(0, 6000)}`,
      'Return {"op": "patch"|"stale"|"unchanged", "replace": string|null, "with": string|null}.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: PATCH_SCHEMA,
    accept: (value) => applyPatch(note, value as PatchResult, pinned),
    temperature: 0.2,
  };
}
