// Yamori's stage store: <project>/.yamori/yamori.db.
//
// SQLite is the working datastore for stages. Everything in it is derived
// from code (plus the founder's structural overrides on pinned stages), so it
// can be rebuilt. Human intent lives in the Obsidian vault (see vault.js).
// Pseudocode is never copied here for the stage view: steps point into the
// per-file pseudocode cache by (file, symbol). The one exception is
// `snapshots`, the review baseline, which keeps the step text as it was when
// the founder last accepted the stage so a change can be shown red/green.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR, PROJECT_FILES } from '../shared/constants.ts';
import { readProjectConfig, writeProjectConfig, cleanConnection } from '../config/user-config.ts';
import { allowedNotesDir } from './vault.ts';
import { configure, sqliteDriver, watchCommits, writeTransaction } from './sqlite.ts';

// PRAGMA user_version. v3 is 0.28's store; v4 adds the events table and changes.by.
// Migrations are additive only, so an older Yamori can still read a newer file.
const SCHEMA_VERSION = 4;
// The oldest Yamori that may still write a v4 file: v3 writers add rows without
// events, which other processes then miss, but nothing breaks.
const MIN_WRITER_VERSION = 3;
const EVENTS_KEPT = 2000;
const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS workflows (
  id           TEXT PRIMARY KEY,
  entry_file   TEXT NOT NULL,
  entry_symbol TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  reviewed_at  TEXT,
  base_sha     TEXT
);
CREATE TABLE IF NOT EXISTS files (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  hash        TEXT NOT NULL,
  PRIMARY KEY (workflow_id, path)
);
CREATE TABLE IF NOT EXISTS stages (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  id          TEXT NOT NULL,
  position    INTEGER NOT NULL,
  name        TEXT NOT NULL,
  gist        TEXT,
  input       TEXT,
  output      TEXT,
  pinned      INTEGER NOT NULL DEFAULT 0,
  stale       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workflow_id, id)
);
CREATE TABLE IF NOT EXISTS steps (
  workflow_id TEXT NOT NULL,
  stage_id    TEXT NOT NULL,
  position    INTEGER NOT NULL,
  file        TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  line_start  INTEGER,
  line_end    INTEGER,
  PRIMARY KEY (workflow_id, stage_id, position),
  FOREIGN KEY (workflow_id, stage_id) REFERENCES stages(workflow_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS changes (
  id          INTEGER PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  stage_id    TEXT NOT NULL,
  at          TEXT NOT NULL,
  summary     TEXT NOT NULL,
  base_sha    TEXT,
  head_sha    TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  detail      TEXT,
  why         TEXT,
  decided_at  TEXT
);
CREATE TABLE IF NOT EXISTS snapshots (
  workflow_id TEXT NOT NULL,
  file        TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  text        TEXT NOT NULL,
  PRIMARY KEY (workflow_id, file, symbol)
);
CREATE TABLE IF NOT EXISTS model_calls (
  id            INTEGER PRIMARY KEY,
  at            TEXT NOT NULL,
  day           TEXT NOT NULL,
  run_id        TEXT,
  trigger       TEXT NOT NULL,
  model         TEXT,
  workflow_id   TEXT,
  stage_id      TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL,
  estimated     INTEGER NOT NULL DEFAULT 0,
  note          TEXT
);
CREATE TABLE IF NOT EXISTS part_links (
  from_id TEXT NOT NULL,
  to_id   TEXT NOT NULL,
  label   TEXT,
  PRIMARY KEY (from_id, to_id)
);
CREATE TABLE IF NOT EXISTS requests (
  id      INTEGER PRIMARY KEY,
  at      TEXT NOT NULL,
  intent  TEXT NOT NULL,
  targets TEXT,
  outcome TEXT NOT NULL,
  files   TEXT
);
CREATE TABLE IF NOT EXISTS function_notes (
  file    TEXT NOT NULL,
  symbol  TEXT NOT NULL,
  hash    TEXT NOT NULL,
  what    TEXT,
  details TEXT,
  at      TEXT NOT NULL,
  PRIMARY KEY (file, symbol, hash)
);
CREATE INDEX IF NOT EXISTS steps_by_file ON steps(file);
CREATE INDEX IF NOT EXISTS changes_by_status ON changes(workflow_id, status);
CREATE INDEX IF NOT EXISTS calls_by_day ON model_calls(day);
`;
// v4: one row per change, written in the same transaction, so other processes
// (the editor, agents' MCP servers, the CLI) hear about it (see watchEvents).
const EVENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  workflow_id TEXT,
  stage_id    TEXT,
  ref         TEXT,
  source      TEXT NOT NULL
);
`;
const EVENT_KINDS = ['stages-changed', 'change-added', 'change-decided', 'note-added', 'explanation-updated'];
const SOURCES = ['extension', 'mcp', 'cli', 'serve'];

const driver = (): any => sqliteDriver();
const available = () => !!driver()?.DatabaseSync;
class StageDbUnavailable extends Error { declare code: any;
  constructor() { super('Yamori stages need SQLite support from the editor runtime (Node 22.13 or newer, VS Code 1.101 or newer). Update the editor to use stages.'); this.code = 'YAMORI_NO_SQLITE'; }
}
// A newer Yamori wrote this map in a way this one must not change: it opens read-only.
class SchemaTooNewError extends Error {
  readonly code = 'schema_too_new';
  readonly hint = 'Update Yamori to change this map.';
  constructor() { super('This map was written by a newer Yamori. Update Yamori to change this map.'); }
}

const now = () => new Date().toISOString();
const dayOf = (at = new Date()) => (typeof at === 'string' ? new Date(at) : at).toISOString().slice(0, 10);
const row = (value: any) => value && { ...value };

// The database file for a project folder.
const dbPath = (root: any) => path.join(root, PROJECT_DIR, PROJECT_FILES.db);

class StageDb { declare stepCodeReady: boolean; declare stepCodeText_: boolean; declare file: any; declare statements: any; declare db: any; declare inTransaction: any; declare dirty: any;
  declare source: string; declare readOnly: boolean; declare migrated: boolean; declare pending: any[]; declare touched: Map<string, Set<string>>;
  declare own: Set<number>; declare listeners: Set<(event: any) => void>; declare watch: { dispose(): void } | undefined; declare lastSeq: number;
  constructor(file: any, { source = 'extension' }: { source?: string } = {}) {
    if (!available()) throw new StageDbUnavailable();
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.source = SOURCES.includes(source) ? source : 'extension';
    this.statements = new Map();
    this.pending = []; this.touched = new Map(); this.own = new Set(); this.listeners = new Set(); this.lastSeq = 0;
    this.db = new (driver().DatabaseSync)(file);
    configure(this.db, file);
    this.migrated = this.migrate();
    // A newer Yamori may forbid older writers; this one then only reads.
    this.readOnly = Number(this.meta('min_writer_version') || 0) > SCHEMA_VERSION;
    if (!this.readOnly) {
      this.dropRepoSettings();
      // 0.28 rewrites schema_version to 3 when it opens a newer file; user_version is the truth.
      if (this.meta('schema_version') !== String(SCHEMA_VERSION)) this.setMeta('schema_version', String(SCHEMA_VERSION));
    }
  }
  userVersion() { return Number(this.db.prepare('PRAGMA user_version').get().user_version) || 0; }
  // Brings the file to SCHEMA_VERSION once, even when several processes open it at
  // the same moment: the version is checked again after taking the exclusive lock.
  migrate() {
    if (this.userVersion() >= SCHEMA_VERSION) return false;
    return writeTransaction(this.db, () => {
      if (this.userVersion() >= SCHEMA_VERSION) return false;
      this.db.exec(BASE_SCHEMA);
      // v2: a workflow is a named part of the system; a step says in plain words what it does.
      this.addColumns('workflows', { name: 'TEXT', summary: 'TEXT', folder: 'TEXT', position: 'INTEGER' });
      this.addColumns('steps', { what: 'TEXT', details: 'TEXT', depth: 'INTEGER', parent: 'TEXT' });
      // v4: events, and who made a change.
      this.db.exec(EVENTS_SCHEMA);
      this.addColumns('changes', { by: 'TEXT' });
      const meta = this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      meta.run('schema_version', String(SCHEMA_VERSION));
      this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('min_writer_version', String(MIN_WRITER_VERSION));
      meta.run('migrated:' + SCHEMA_VERSION, JSON.stringify({ at: now(), pid: process.pid }));
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      return true;
    }, { exclusive: true });
  }
  guardWrite() { if (this.readOnly) throw new SchemaTooNewError(); }
  // v3: the AI provider and the notes folder are the user's settings (user-config.js),
  // never the project's: a committed database could name a program to run or a folder
  // to write to. Earlier values move over once, checked (no CLI path), and are deleted
  // here, on every open, wherever they came from.
  dropRepoSettings() {
    const rows = this.db.prepare("SELECT key, value FROM meta WHERE key IN ('connection:cheap', 'vault_root')").all();
    if (!rows.length) return;
    if (this.file !== ':memory:' && path.basename(path.dirname(this.file)) === PROJECT_DIR) {
      try {
        const root = path.dirname(path.dirname(this.file)), have: any = readProjectConfig(root), patch: any = {};
        const old = Object.fromEntries(rows.map((item: any) => [item.key, item.value]));
        let connection; try { connection = cleanConnection(JSON.parse(old['connection:cheap'] || 'null')); } catch { /* Unreadable: dropped. */ }
        if (!have.connection && connection) patch.connection = connection;
        if (!have.vaultDir && allowedNotesDir(old.vault_root, root)) patch.vaultDir = old.vault_root;
        if (Object.keys(patch).length) writeProjectConfig(root, patch);
      } catch { /* The founder's next stage run writes them again. */ }
    }
    this.transaction(() => this.prepare("DELETE FROM meta WHERE key IN ('connection:cheap', 'vault_root')").run());
  }
  addColumns(table: any, columns: any) {
    const have = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map((column: any) => column.name));
    for (const [name, type] of Object.entries(columns)) if (!have.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
  close() { this.watch?.dispose(); this.watch = undefined; this.listeners.clear(); try { this.db.close(); } catch { /* Already closed. */ } }
  prepare(sql: any) {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }
  all(sql: any, ...args: any) { return this.prepare(sql).all(...args).map(row); }
  get(sql: any, ...args: any) { return row(this.prepare(sql).get(...args)); }
  // Every write that changes what the map shows bumps meta('rev'): once per
  // transaction, or once per write outside one. The panel caches map replies by
  // rev and asks again only when it moves. Settings (meta) and the AI-call log
  // are not map data.
  // Every write runs in a write transaction (BEGIN IMMEDIATE), with its events.
  run(sql: any, ...args: any) {
    if (!this.inTransaction) return this.transaction(() => this.run(sql, ...args));
    const result = this.prepare(sql).run(...args);
    if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && !/\b(meta|model_calls|events|step_code)\b/.test(sql)) this.dirty = true;
    return result;
  }
  bumpRev() { this.prepare("INSERT INTO meta (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run(); }
  rev() { return Number(this.meta('rev')) || 0; }
  // All writes of one logical change land together or not at all, with their events.
  transaction(work: any) {
    if (this.inTransaction) return work();
    this.guardWrite();
    let added: number[] = [];
    const result = writeTransaction(this.db, () => {
      this.inTransaction = true; this.dirty = false; this.pending = []; this.touched = new Map();
      try {
        const value = work();
        if (this.dirty) {
          this.bumpRev();
          // Stage or part rows changed: say which. Any other map write with no event of
          // its own (a change, a note) still tells listeners to look again.
          if (!this.pending.some(event => event.kind === 'stages-changed')) {
            if (!this.touched.size && !this.pending.length) this.touched.set('', new Set());
            for (const [workflow, stageIds] of this.touched) this.pending.push({ kind: 'stages-changed', workflow_id: workflow || null, stage_id: [...stageIds].join(',') || null });
          }
        }
        added = this.writeEvents();
        return value;
      } finally { this.inTransaction = false; this.dirty = false; this.pending = []; this.touched = new Map(); }
    });
    for (const seq of added) this.own.add(seq);
    return result;
  }
  // --- events (v4) ---
  // Which workflow and stage a write changed, for its stages-changed event.
  touch(workflowId: any, stageId?: any) {
    if (!this.inTransaction) return;
    const key = workflowId == null ? '' : String(workflowId);
    if (!this.touched.has(key)) this.touched.set(key, new Set());
    if (stageId != null) this.touched.get(key)!.add(String(stageId));
  }
  event(kind: string, { workflow_id = null, stage_id = null, ref = null }: any = {}) {
    if (!EVENT_KINDS.includes(kind)) throw new Error('Unknown event ' + kind);
    if (!this.inTransaction) return this.transaction(() => this.event(kind, { workflow_id, stage_id, ref }));
    this.pending.push({ kind, workflow_id, stage_id, ref: ref == null ? null : String(ref) });
  }
  writeEvents(): number[] {
    if (!this.pending.length) return [];
    const insert = this.prepare('INSERT INTO events (at, kind, workflow_id, stage_id, ref, source) VALUES (?, ?, ?, ?, ?, ?)');
    const seqs = this.pending.map(event => Number(insert.run(now(), event.kind, event.workflow_id ?? null, event.stage_id ?? null, event.ref ?? null, this.source).lastInsertRowid));
    this.prepare('DELETE FROM events WHERE seq <= (SELECT MAX(seq) FROM events) - ?').run(EVENTS_KEPT);
    return seqs;
  }
  // Notes live in the vault, but the map shows them: its revision moves, so open panels ask again.
  noteAdded(workflowId: any, stageId: any) {
    this.transaction(() => { this.dirty = true; this.event('note-added', { workflow_id: workflowId, stage_id: stageId }); });
  }
  explanationUpdated(file: any) { this.event('explanation-updated', { ref: file }); }
  lastEventSeq() { return Number(this.get('SELECT MAX(seq) AS seq FROM events')?.seq) || 0; }
  eventsSince(seq: number) {
    return this.all('SELECT * FROM events WHERE seq > ? ORDER BY seq', seq).map((row: any) => toEvent(row));
  }
  // Events other processes commit, while anyone listens. Polls PRAGMA data_version,
  // which moves only on another connection's commit; one cheap call a second.
  watchEvents(listener: (event: any) => void, intervalMs?: number) {
    if (!this.listeners.size) {
      this.lastSeq = this.lastEventSeq();
      this.watch = watchCommits(this.db, () => {
        let rows: any[];
        try { rows = this.eventsSince(this.lastSeq); } catch { return; }
        for (const event of rows) {
          this.lastSeq = Math.max(this.lastSeq, event.seq);
          if (this.own.delete(event.seq)) continue;
          for (const each of [...this.listeners]) { try { each(event); } catch { /* A listener never stops the others. */ } }
        }
      }, intervalMs);
    }
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); if (!this.listeners.size) { this.watch?.dispose(); this.watch = undefined; } } };
  }

  meta(key: any) { return this.get('SELECT value FROM meta WHERE key = ?', key)?.value; }
  // Step descriptions written by hand (you, or an agent you asked), per part and
  // file#symbol: { what, by, at }. Kept in meta (no schema change) and applied whenever
  // the part's steps are written again, so a map update never replaces them.
  stepTexts(workflowId: any): Record<string, { what: string; by: string; at: string }> {
    try { const value = JSON.parse(this.meta('step_text:' + workflowId) || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
  }
  setStepText(workflowId: any, file: any, symbol: any, what: any, by = 'founder') {
    if (!this.inTransaction) return this.transaction(() => this.setStepText(workflowId, file, symbol, what, by));
    const all = this.stepTexts(workflowId), key = file + '#' + symbol;
    if (what) all[key] = { what, by, at: now() }; else delete all[key];
    this.setMeta('step_text:' + workflowId, JSON.stringify(all));
    for (const row of this.all('SELECT DISTINCT stage_id FROM steps WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol)) this.touch(workflowId, row.stage_id);
    if (what) this.run('UPDATE steps SET what = ? WHERE workflow_id = ? AND file = ? AND symbol = ?', what, workflowId, file, symbol);
  }
  setMeta(key: any, value: any) { this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value == null ? null : String(value)); }

  // --- workflows ---
  workflows() { return this.all('SELECT * FROM workflows ORDER BY COALESCE(position, 1000000), id'); }
  setPart(id: any, { name, summary, folder, position }: any) { this.transaction(() => { this.touch(id); this.run('UPDATE workflows SET name = ?, summary = ?, folder = ?, position = ? WHERE id = ?', name ?? null, summary ?? null, folder ?? null, position ?? null, id); }); }
  links() { return this.all('SELECT from_id AS "from", to_id AS "to", label FROM part_links ORDER BY from_id, to_id'); }
  setLinks(links: any) { this.transaction(() => { this.run('DELETE FROM part_links'); for (const link of links) this.run('INSERT OR REPLACE INTO part_links (from_id, to_id, label) VALUES (?, ?, ?)', link.from, link.to, link.label ?? null); }); }
  workflow(id: any) { return this.get('SELECT * FROM workflows WHERE id = ?', id); }
  upsertWorkflow({ id, entry_file, entry_symbol, generated_at = now(), base_sha = null }: any) {
    this.touch(id);
    this.run(`INSERT INTO workflows (id, entry_file, entry_symbol, generated_at, base_sha) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET entry_file = excluded.entry_file, entry_symbol = excluded.entry_symbol, generated_at = excluded.generated_at, base_sha = excluded.base_sha`,
      id, entry_file, entry_symbol, generated_at, base_sha);
  }
  deleteWorkflow(id: any) {
    this.transaction(() => {
      this.touch(id);
      this.run('DELETE FROM steps WHERE workflow_id = ?', id);
      this.run('DELETE FROM snapshots WHERE workflow_id = ?', id);
      if (this.hasStepCode()) this.run('DELETE FROM step_code WHERE workflow_id = ?', id);
      this.run('DELETE FROM changes WHERE workflow_id = ?', id);
      this.run('DELETE FROM part_links WHERE from_id = ? OR to_id = ?', id, id);
      this.run('DELETE FROM workflows WHERE id = ?', id);
    });
  }
  markReviewed(id: any, at = now()) { this.touch(id); this.run('UPDATE workflows SET reviewed_at = ? WHERE id = ?', at, id); }

  // --- files ---
  files(workflowId: any) { return this.all('SELECT path, hash FROM files WHERE workflow_id = ? ORDER BY path', workflowId); }
  setFiles(workflowId: any, entries: any) {
    this.transaction(() => {
      this.run('DELETE FROM files WHERE workflow_id = ?', workflowId);
      for (const [file, hash] of entries) this.run('INSERT INTO files (workflow_id, path, hash) VALUES (?, ?, ?)', workflowId, file, hash);
    });
  }
  setFileHash(workflowId: any, file: any, hash: any) {
    this.run('INSERT INTO files (workflow_id, path, hash) VALUES (?, ?, ?) ON CONFLICT(workflow_id, path) DO UPDATE SET hash = excluded.hash', workflowId, file, hash);
  }

  // --- stages ---
  stages(workflowId: any) { return this.all('SELECT * FROM stages WHERE workflow_id = ? ORDER BY position, id', workflowId).map(fromStageRow); }
  stage(workflowId: any, id: any) { const value = this.get('SELECT * FROM stages WHERE workflow_id = ? AND id = ?', workflowId, id); return value && fromStageRow(value); }
  steps(workflowId: any, stageId: any) {
    const rows = stageId === undefined
      ? this.all('SELECT * FROM steps WHERE workflow_id = ? ORDER BY stage_id, position', workflowId)
      : this.all('SELECT * FROM steps WHERE workflow_id = ? AND stage_id = ? ORDER BY position', workflowId, stageId);
    return rows.map((row: any) => ({ ...row, depth: row.depth || 0, details: behaviors(safeJson(row.details, [])) }));
  }
  // Replace every unpinned stage with fresh output, keeping pinned stages and
  // their steps exactly. `stages` come in display order.
  replaceStages(workflowId: any, stages: any) {
    this.transaction(() => {
      this.touch(workflowId);
      const pinned = this.stages(workflowId).filter((stage: any) => stage.pinned);
      const pinnedIds = new Set(pinned.map((stage: any) => stage.id));
      for (const stage of this.stages(workflowId)) if (!stage.pinned) {
        this.run('DELETE FROM steps WHERE workflow_id = ? AND stage_id = ?', workflowId, stage.id);
        this.run('DELETE FROM stages WHERE workflow_id = ? AND id = ?', workflowId, stage.id);
      }
      let position = 0;
      const order = [];
      for (const stage of stages) {
        if (pinnedIds.has(stage.id)) { order.push(stage.id); continue; }
        this.insertStage(workflowId, { ...stage, position: position++ });
        order.push(stage.id);
      }
      // Pinned stages the new output did not mention keep their relative place at the end.
      for (const stage of pinned) if (!order.includes(stage.id)) order.push(stage.id);
      this.reorder(workflowId, order);
    });
  }
  insertStage(workflowId: any, stage: any) {
    this.touch(workflowId, stage.id);
    this.run('INSERT INTO stages (workflow_id, id, position, name, gist, input, output, pinned, stale) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      workflowId, stage.id, stage.position ?? 0, stage.name, stage.gist ?? null, stage.input ?? null, stage.output ?? null, stage.pinned ? 1 : 0, stage.stale ? 1 : 0);
    this.setSteps(workflowId, stage.id, stage.steps || []);
  }
  setSteps(workflowId: any, stageId: any, steps: any) {
    if (!this.inTransaction) return this.transaction(() => this.setSteps(workflowId, stageId, steps));
    this.touch(workflowId, stageId);
    this.run('DELETE FROM steps WHERE workflow_id = ? AND stage_id = ?', workflowId, stageId);
    // A description written by hand wins over the one Yamori writes, every time.
    const texts = this.stepTexts(workflowId);
    steps.forEach((step: any, position: any) => this.run('INSERT INTO steps (workflow_id, stage_id, position, file, symbol, line_start, line_end, what, details, depth, parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      workflowId, stageId, position, step.file, step.symbol, step.line_start ?? null, step.line_end ?? null, texts[step.file + '#' + step.symbol]?.what ?? step.what ?? null, Array.isArray(step.details) && step.details.length ? JSON.stringify(step.details) : typeof step.details === 'string' ? step.details : null, step.depth || 0, step.parent || null));
  }
  updateStage(workflowId: any, id: any, fields: any) {
    const allowed = ['name', 'gist', 'input', 'output', 'pinned', 'stale', 'position'];
    const keys = Object.keys(fields).filter(key => allowed.includes(key));
    if (!keys.length) return;
    this.touch(workflowId, id);
    this.run(`UPDATE stages SET ${keys.map(key => key + ' = ?').join(', ')} WHERE workflow_id = ? AND id = ?`,
      ...keys.map(key => typeof fields[key] === 'boolean' ? (fields[key] ? 1 : 0) : fields[key] ?? null), workflowId, id);
  }
  reorder(workflowId: any, ids: any) {
    if (!this.inTransaction) return this.transaction(() => this.reorder(workflowId, ids));
    this.touch(workflowId);
    ids.forEach((id: any, position: any) => this.run('UPDATE stages SET position = ? WHERE workflow_id = ? AND id = ?', position, workflowId, id));
  }
  deleteStage(workflowId: any, id: any) {
    this.transaction(() => {
      this.touch(workflowId, id);
      this.run('DELETE FROM steps WHERE workflow_id = ? AND stage_id = ?', workflowId, id);
      this.run('DELETE FROM stages WHERE workflow_id = ? AND id = ?', workflowId, id);
      this.reorder(workflowId, this.stages(workflowId).map((stage: any) => stage.id));
    });
  }
  // The key query on save: every unpinned stage with a step in this file.
  markStaleForFile(file: any) {
    const result = this.run(`UPDATE stages SET stale = 1
      WHERE pinned = 0 AND stale = 0 AND (workflow_id, id) IN (SELECT workflow_id, stage_id FROM steps WHERE file = ?)`, file);
    return Number(result.changes || 0);
  }
  stagesUsingFile(file: any) {
    return this.all('SELECT DISTINCT s.workflow_id, s.id, s.name, s.pinned, s.stale FROM steps t JOIN stages s ON s.workflow_id = t.workflow_id AND s.id = t.stage_id WHERE t.file = ? ORDER BY s.workflow_id, s.position', file);
  }
  staleStages(workflowId: any) {
    return workflowId === undefined ? this.all('SELECT workflow_id, id FROM stages WHERE stale = 1 ORDER BY workflow_id, position')
      : this.all('SELECT workflow_id, id FROM stages WHERE workflow_id = ? AND stale = 1 ORDER BY position', workflowId);
  }

  // --- step code: a hash of each step's source when its stage was last current, so a
  // save marks only the stages whose own code changed. An extra table created when first
  // needed (no schema version change): an older Yamori ignores it. ---
  hasStepCode() {
    if (!this.stepCodeReady) this.stepCodeReady = !!this.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'step_code'");
    // The step's source at its baseline (for the changed lines), added after the first maps.
    // Checked once per open database.
    if (this.stepCodeReady && !this.stepCodeText_ && !this.readOnly) {
      if (!this.all('PRAGMA table_info(step_code)').some((column: any) => column.name === 'text')) this.db.exec('ALTER TABLE step_code ADD COLUMN text TEXT');
      this.stepCodeText_ = true;
    }
    return this.stepCodeReady;
  }
  stepCodeText(workflowId: any, file: any, symbol: any): string | undefined {
    if (!this.hasStepCode()) return undefined;
    return this.get('SELECT text FROM step_code WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol)?.text ?? undefined;
  }
  stepCode(workflowId: any, file: any, symbol: any): string | undefined {
    if (!this.hasStepCode()) return undefined;
    return this.get('SELECT hash FROM step_code WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol)?.hash;
  }
  setStepCode(workflowId: any, file: any, symbol: any, hash: string | undefined, text?: string) {
    if (this.readOnly) return;
    if (!this.hasStepCode()) {
      this.db.exec('CREATE TABLE IF NOT EXISTS step_code (workflow_id TEXT NOT NULL, file TEXT NOT NULL, symbol TEXT NOT NULL, hash TEXT NOT NULL, text TEXT, PRIMARY KEY (workflow_id, file, symbol))');
      this.stepCodeReady = true;
      this.stepCodeText_ = true;
    }
    if (hash === undefined) this.run('DELETE FROM step_code WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol);
    else this.run('INSERT INTO step_code (workflow_id, file, symbol, hash, text) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workflow_id, file, symbol) DO UPDATE SET hash = excluded.hash, text = excluded.text', workflowId, file, symbol, hash, text === undefined ? null : text.slice(0, 20_000));
  }

  // --- review baseline ---
  snapshot(workflowId: any, file: any, symbol: any) { return this.get('SELECT text FROM snapshots WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol)?.text; }
  setSnapshot(workflowId: any, file: any, symbol: any, text: any) {
    if (text == null) { this.run('DELETE FROM snapshots WHERE workflow_id = ? AND file = ? AND symbol = ?', workflowId, file, symbol); return; }
    this.run('INSERT INTO snapshots (workflow_id, file, symbol, text) VALUES (?, ?, ?, ?) ON CONFLICT(workflow_id, file, symbol) DO UPDATE SET text = excluded.text', workflowId, file, symbol, text);
  }

  // --- changes (the review queue) ---
  addChange({ workflow_id, stage_id, summary, base_sha = null, head_sha = null, detail, at = now(), by = null }: any) {
    return this.transaction(() => {
      const result = this.run('INSERT INTO changes (workflow_id, stage_id, at, summary, base_sha, head_sha, status, detail, by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        workflow_id, stage_id, at, summary, base_sha, head_sha, 'pending', detail === undefined ? null : JSON.stringify(detail), ['agent', 'steer', 'founder'].includes(by) ? by : null);
      const id = Number(result.lastInsertRowid);
      this.event('change-added', { workflow_id, stage_id, ref: id });
      return id;
    });
  }
  changes(workflowId: any, { status, since, stageId }: any = {}) {
    const where = ['workflow_id = ?'], args = [workflowId];
    if (status) { where.push('status = ?'); args.push(status); }
    if (since) { where.push('at > ?'); args.push(since); }
    if (stageId) { where.push('stage_id = ?'); args.push(stageId); }
    return this.all(`SELECT * FROM changes WHERE ${where.join(' AND ')} ORDER BY at, id`, ...args).map(fromChangeRow);
  }
  change(id: any) { const value = this.get('SELECT * FROM changes WHERE id = ?', id); return value && fromChangeRow(value); }
  decideChange(id: any, status: any, why = '') {
    if (!['approved', 'rejected'].includes(status)) throw new Error('A change is approved or rejected.');
    this.transaction(() => {
      this.run('UPDATE changes SET status = ?, why = ?, decided_at = ? WHERE id = ?', status, why || null, now(), id);
      const decided = this.change(id);
      this.event('change-decided', { workflow_id: decided?.workflow_id ?? null, stage_id: decided?.stage_id ?? null, ref: id });
    });
    return this.change(id);
  }
  // A change whose code was already committed when it was recorded (a pull, a merge, a
  // branch switch): nothing to decide. It stays "landed" until you have seen it.
  landChange(id: any, { why = '', commits }: any = {}) {
    this.transaction(() => {
      const row = this.get('SELECT detail FROM changes WHERE id = ?', id);
      const detail = { ...(row?.detail ? JSON.parse(row.detail) : {}), ...(commits ? { commits } : {}) };
      this.run("UPDATE changes SET status = 'landed', why = ?, detail = ?, decided_at = NULL WHERE id = ? AND status = 'pending'", why || null, JSON.stringify(detail), id);
      const landed = this.change(id);
      // It left the review queue: listeners hear it as decided.
      this.event('change-decided', { workflow_id: landed?.workflow_id ?? null, stage_id: landed?.stage_id ?? null, ref: id });
    });
    return this.change(id);
  }
  // Mark the landed changes seen: every part's, one part's, or one stage's.
  markSeen(workflowId?: any, stageId?: any) {
    const where = ["status = 'landed'"], args: any[] = [];
    if (workflowId) { where.push('workflow_id = ?'); args.push(workflowId); }
    if (stageId) { where.push('stage_id = ?'); args.push(stageId); }
    return this.transaction(() => {
      const rows = this.all(`SELECT id, workflow_id, stage_id FROM changes WHERE ${where.join(' AND ')}`, ...args), at = now();
      for (const row of rows) {
        this.run("UPDATE changes SET status = 'seen', decided_at = ? WHERE id = ?", at, row.id);
        this.event('change-decided', { workflow_id: row.workflow_id, stage_id: row.stage_id, ref: row.id });
      }
      return rows.length;
    });
  }
  landedCount(workflowId?: any, stageId?: any) {
    const where = ["status = 'landed'"], args: any[] = [];
    if (workflowId) { where.push('workflow_id = ?'); args.push(workflowId); }
    if (stageId) { where.push('stage_id = ?'); args.push(stageId); }
    return Number(this.get(`SELECT COUNT(*) AS n FROM changes WHERE ${where.join(' AND ')}`, ...args).n);
  }
  pendingCount(workflowId: any) {
    return workflowId === undefined ? Number(this.get("SELECT COUNT(*) AS n FROM changes WHERE status = 'pending'").n)
      : Number(this.get("SELECT COUNT(*) AS n FROM changes WHERE workflow_id = ? AND status = 'pending'", workflowId).n);
  }

  // --- what each function does, keyed by its code: reused until the code changes ---
  functionNote(file: any, symbol: any, hash: any) {
    const row = this.get('SELECT what, details FROM function_notes WHERE file = ? AND symbol = ? AND hash = ?', file, symbol, hash);
    return row && { what: row.what, details: behaviors(safeJson(row.details, [])) };
  }
  setFunctionNote(file: any, symbol: any, hash: any, { what, details = [] }: any) {
    this.run('INSERT INTO function_notes (file, symbol, hash, what, details, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(file, symbol, hash) DO UPDATE SET what = excluded.what, details = excluded.details, at = excluded.at', file, symbol, hash, what ?? null, JSON.stringify(details || []), now());
  }

  // --- what the founder asked for, and what came of it (for the notes) ---
  addRequest({ intent, targets = [], outcome, files = [], at = now() }: any) {
    this.run('INSERT INTO requests (at, intent, targets, outcome, files) VALUES (?, ?, ?, ?, ?)', at, String(intent).slice(0, 2000), JSON.stringify(targets), outcome, JSON.stringify(files));
  }
  requests(limit = 50) {
    return this.all('SELECT * FROM requests ORDER BY id DESC LIMIT ?', limit).map((row: any) => ({ ...row, targets: safeJson(row.targets, []), files: safeJson(row.files, []) }));
  }

  // --- token ledger ---
  logCall({ trigger, model = null, workflow_id = null, stage_id = null, run_id = null, input = 0, cached = 0, output = 0, cost = null, estimated = false, note = null, at = new Date() }: any) {
    const iso = typeof at === 'string' ? at : at.toISOString();
    return Number(this.run('INSERT INTO model_calls (at, day, run_id, trigger, model, workflow_id, stage_id, input_tokens, cached_tokens, output_tokens, cost_usd, estimated, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      iso, dayOf(iso), run_id, trigger, model, workflow_id, stage_id, Math.round(input) || 0, Math.round(cached) || 0, Math.round(output) || 0, Number.isFinite(cost) ? cost : null, estimated ? 1 : 0, note).lastInsertRowid);
  }
  // A call reserved before it ran (rate limits, F8), filled in once it answered.
  updateCall(id: number, { model = null, input = 0, cached = 0, output = 0, estimated = false, note = null }: any) {
    this.run('UPDATE model_calls SET model = COALESCE(?, model), input_tokens = ?, cached_tokens = ?, output_tokens = ?, estimated = ?, note = COALESCE(?, note) WHERE id = ?',
      model, Math.round(input) || 0, Math.round(cached) || 0, Math.round(output) || 0, estimated ? 1 : 0, note, id);
  }
  calls({ day, limit = 200 }: any = {}) {
    return day ? this.all('SELECT * FROM model_calls WHERE day = ? ORDER BY id DESC LIMIT ?', day, limit) : this.all('SELECT * FROM model_calls ORDER BY id DESC LIMIT ?', limit);
  }
  usage({ day, runId }: any = {}) {
    const where = [], args = [];
    if (day) { where.push('day = ?'); args.push(day); }
    if (runId) { where.push('run_id = ?'); args.push(runId); }
    const value = this.get(`SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(cached_tokens), 0) AS cached, COALESCE(SUM(output_tokens), 0) AS output, COALESCE(SUM(cost_usd), 0) AS cost FROM model_calls ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, ...args);
    return { calls: Number(value.calls), input: Number(value.input), cached: Number(value.cached), output: Number(value.output), cost: Number(value.cost) };
  }
}

// Key behaviors of a step, each with a kind the map can draw. Older maps stored plain text.
const KINDS = ['decides', 'ai', 'asks', 'writes', 'reads', 'loops', 'fallback', 'stops', 'limit', 'other'];
function behaviors(list: any) {
  return (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? { kind: 'other', text: item } : item && typeof item.text === 'string' ? { kind: KINDS.includes(item.kind) ? item.kind : 'other', text: item.text } : undefined).filter(Boolean);
}
function safeJson(text: any, fallback: any) { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } }
function toEvent(row: any) {
  const base = { seq: Number(row.seq), at: row.at, kind: row.kind, source: row.source, workflowId: row.workflow_id ?? '' };
  if (row.kind === 'stages-changed') return { ...base, stageIds: row.stage_id ? String(row.stage_id).split(',') : [] };
  if (row.kind === 'change-added' || row.kind === 'change-decided') return { ...base, changeId: Number(row.ref), ...(row.stage_id ? { stageId: row.stage_id } : {}) };
  if (row.kind === 'note-added') return { ...base, stageId: row.stage_id ?? '' };
  return { kind: row.kind, file: row.ref ?? '', seq: Number(row.seq), at: row.at, source: row.source };
}
function fromStageRow(value: any) { return { ...value, pinned: !!value.pinned, stale: !!value.stale }; }
function fromChangeRow(value: any) {
  let detail;
  try { detail = value.detail ? JSON.parse(value.detail) : undefined; } catch { detail = undefined; }
  return { ...value, detail };
}

// One open handle per file inside a process. `source` names the process (extension,
// mcp, cli, serve) on the events its writes record.
const open = new Map();
// One handle per database file, however its path is spelled: a symlinked or 8.3 short
// folder (Windows' RUNNER~1, macOS' /var → /private/var) and, on Windows, any case.
const handleKeys = new Map<string, string>();
function handleKey(file: any) {
  if (file === ':memory:') return file;
  const known = handleKeys.get(file);
  if (known) return known;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const real = path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file));
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    handleKeys.set(file, key);
    return key;
  } catch {
    return file;
  }
}
function openStageDb(file: any, { source }: { source?: string } = {}) {
  const key = handleKey(file);
  let db = open.get(key);
  if (!db) { db = new StageDb(file, source ? { source } : {}); if (file !== ':memory:') open.set(key, db); }
  else if (source && SOURCES.includes(source)) db.source = source;
  return db;
}
function closeStageDb(file: any) { const key = handleKey(file); open.get(key)?.close(); open.delete(key); }
// Every handle this process holds, for a host that is stopping (the editor's extension): the
// local agent and the map share them, and Windows will not remove a folder whose file is open.
function closeAllStageDbs() {
  for (const db of open.values()) {
    try { db.close(); } catch { /* Closing anyway. */ }
  }
  open.clear();
}
// Whether this process already holds the database open (its handle is shared).
function isOpen(file: any) { return open.has(handleKey(file)); }

export {
  behaviors,
  KINDS,
  StageDb,
  StageDbUnavailable,
  openStageDb,
  closeStageDb,
  closeAllStageDbs,
  isOpen,
  dbPath,
  available,
  dayOf,
  now,
  SCHEMA_VERSION,
  MIN_WRITER_VERSION,
  BASE_SCHEMA,
  SchemaTooNewError,
  EVENTS_KEPT,
};
