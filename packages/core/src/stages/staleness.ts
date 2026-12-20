// The map's trust marks, with no model: a mapped file whose code changed since the map read it
// is stamped as last changed (watch_touched, kept by the controller on saves and when the map
// opens), and the roll-up for the bins map (fresh, mixed, stale per stage and job) is read from
// those stamps and the stages' own stale marks. Also: which functions really changed between
// two versions of a file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import project from '../project/graph.cjs';
import { dbPath } from './db.ts';
import { configure, type Database, sqliteDriver } from './sqlite.ts';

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

// The roll-up from the stage store and the stamps. A stage marked stale is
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
    /* No stamps yet: nothing touched. */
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

// Which functions really changed between two versions of a file, ignoring blank lines and trailing spaces: symbol → before/after.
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

// The stamps: when each mapped file last changed, and the digest it had then. Kept in
// .yamori/yamori.db's watch_touched table (an older Yamori's other watch_* tables stay in the
// file, unread).
const TOUCHED = `
CREATE TABLE IF NOT EXISTS watch_touched (
  file TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  at INTEGER NOT NULL,
  commit_sha TEXT
);
`;
export class TouchedStore {
  readonly db: Database;
  constructor(root: string) {
    const sqlite = sqliteDriver();
    if (!sqlite) throw new Error('node:sqlite is not available.');
    const file = dbPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new sqlite.DatabaseSync(file);
    configure(this.db, file);
    this.db.exec(TOUCHED);
  }
  touched(file: string): { hash: string; at: number } | undefined {
    return this.db.prepare('SELECT hash, at FROM watch_touched WHERE file = ?').get(file) as
      | { hash: string; at: number }
      | undefined;
  }
  /**
   * A mapped file seen now with this digest: stamped as changed when the map has another
   * digest for it, and settled (the stamp takes the map's digest, keeping when it changed) when
   * the map already has this one. Returns whether anything moved.
   */
  see(file: string, digest: string, mapped: string[], at = Date.now()): boolean {
    if (!mapped.length) return false;
    const before = this.touched(file);
    if (mapped.some((hash) => hash !== digest)) {
      if (before?.hash === digest) return false;
      this.db
        .prepare(
          `INSERT INTO watch_touched (file, hash, at) VALUES (?, ?, ?)
           ON CONFLICT(file) DO UPDATE SET hash = excluded.hash, at = excluded.at`,
        )
        .run(file, digest, at);
      return true;
    }
    if (!before || before.hash === digest) return false;
    this.db.prepare('UPDATE watch_touched SET hash = ? WHERE file = ?').run(digest, file);
    return true;
  }
  close(): void {
    try {
      this.db.close();
    } catch {
      /* Closed already. */
    }
  }
}
