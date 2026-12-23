// biome-ignore-all lint/suspicious/noExplicitAny: SQLite rows, typed where they are read.
// The code index: every function, method, class and script section of a project in
// one SQLite file next to the project's store (code.db), with a full-text index of
// the words they are made of. Built once, then kept current by file size and
// modification time: an edit re-parses that file only, and a search never reads or
// parses the whole project. Several processes (the editor, one MCP server per agent,
// the CLI) share the file; SQLite's WAL lets them read while one writes.
//
// Ranking is the one find always used: per question word, the most telling field of a
// unit that has it (a step's words 3, the name 2, its pseudocode 1.5, its code or its
// stage 1), weighted by how rare the word is, times the share of the question's words
// the unit has, squared. What changed is where the words come from: posting lists on
// disk instead of every unit's text held in memory and compared word by word.
import fs from 'node:fs';
import path from 'node:path';
import { configure, type Database, sqliteDriver } from '../stages/sqlite.ts';
import { indexable, listFiles } from './files.ts';
import type { ParsedFile, ParseResult } from './parse.ts';
import { ParsePool } from './pool.ts';
import { ftsWord, indexText, parseQuery } from './terms.ts';

export const CODE_DB = 'code.db';
const SCHEMA = 3;

export interface Unit {
  id: number;
  file: string;
  name: string;
  label: string;
  kind: string;
  start: number;
  end: number;
  sig: string;
  lang: string;
  test: boolean;
}
export interface Step {
  file: string;
  symbol: string;
  line?: number;
  what?: string;
  details?: { text?: string }[];
  part?: string;
  stage?: string;
  gist?: string;
}
// Plain-words views of the code the index can't parse itself: the steps of Your
// System and saved pseudocode sections. Rebuilt when their signature changes.
export interface Prose {
  steps: Step[];
  sections: { file: string; start: number; end: number; title?: string; pseudocode?: string }[];
}
export interface SearchHit {
  unit: Unit;
  score: number;
  step?: Step;
}
export interface SearchResult {
  words: string[];
  rare: string[];
  identifiers: string[];
  hits: SearchHit[];
}
export interface RefreshStats {
  files: number;
  parsed: number;
  removed: number;
  ms: number;
  threaded: boolean;
}

const FULL_LIST_MS = 5 * 60_000;

// A statement run() for its effect. FTS5 writes shadow rows whose rowids pass 2^53, and
// run() reports the connection's last insert rowid, so it is read as a BigInt (a Number
// would throw).
function fts(db: Database, sql: string) {
  const statement = db.prepare(sql) as ReturnType<Database['prepare']> & { setReadBigInts?(on: boolean): void };
  statement.setReadBigInts?.(true);
  return statement;
}
const WEIGHT = { step: 3, name: 2, pseudocode: 1.5, body: 1, context: 1 } as const;

export class CodeIndex {
  readonly file: string;
  private db: Database;
  private pool: ParsePool;
  private proseKey = '';
  private stepsByUnit = new Map<number, Step>();
  private refreshing: Promise<RefreshStats> | undefined;
  readonly root: string;
  private constructor(root: string, dir: string, assets?: string) {
    this.root = root;
    const sqlite = sqliteDriver();
    if (!sqlite) throw new Error('The code index needs node:sqlite (Node 22.13 or newer).');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, CODE_DB);
    this.db = CodeIndex.openDb(sqlite, this.file);
    this.pool = new ParsePool(assets);
  }

  static open(options: { root: string; dir: string; assets?: string }): CodeIndex {
    return new CodeIndex(options.root, options.dir, options.assets);
  }
  static available(): boolean {
    return !!sqliteDriver();
  }

  private static openDb(sqlite: NonNullable<ReturnType<typeof sqliteDriver>>, file: string): Database {
    let db = new sqlite.DatabaseSync(file);
    configure(db, file);
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version !== SCHEMA) {
      // A derived file: an older layout is rebuilt, not migrated.
      db.close();
      for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true });
      db = new sqlite.DatabaseSync(file);
      configure(db, file);
      db.exec(`
        PRAGMA user_version = ${SCHEMA};
        CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, size INTEGER, mtime REAL,
          hash TEXT, lang TEXT, lines INTEGER, test INTEGER);
        CREATE TABLE IF NOT EXISTS units (id INTEGER PRIMARY KEY, file INTEGER NOT NULL, name TEXT, label TEXT, kind TEXT,
          start INTEGER, end INTEGER, sig TEXT);
        CREATE INDEX IF NOT EXISTS units_file ON units(file);
        CREATE INDEX IF NOT EXISTS units_name ON units(name);
        CREATE VIRTUAL TABLE IF NOT EXISTS refs USING fts5(names, content='', contentless_delete=1, detail=none,
          tokenize="unicode61 tokenchars '_$' remove_diacritics 0");
        CREATE VIRTUAL TABLE IF NOT EXISTS code USING fts5(name, path, body, content='', contentless_delete=1, detail=column);
        CREATE TABLE IF NOT EXISTS prose (id INTEGER PRIMARY KEY, kind TEXT, file TEXT, start INTEGER, end INTEGER, step TEXT);
        CREATE VIRTUAL TABLE IF NOT EXISTS prose_text USING fts5(what, context, content='', contentless_delete=1, detail=column);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      `);
    }
    return db;
  }

  close(): void {
    this.pool.end();
    try {
      this.db.close();
    } catch {
      /* closed */
    }
  }

  // --- keeping it current ---

  // Brings the index up to date with the folder: only files whose size or modification
  // time changed are read, and only those whose text changed are parsed. `paths` (from a
  // watcher) limits the check to those files.
  refresh(paths?: string[]): Promise<RefreshStats> {
    const run = async () => {
      try {
        return await this.update(paths);
      } finally {
        this.refreshing = undefined;
      }
    };
    // One refresh at a time; a second caller waits for the running one, then checks its paths.
    const previous = this.refreshing;
    this.refreshing = previous ? previous.then(run, run) : run();
    return this.refreshing;
  }

  private async update(paths?: string[]): Promise<RefreshStats> {
    const started = performance.now();
    const known = new Map<string, { id: number; size: number; mtime: number; hash: string | null }>();
    for (const row of this.db.prepare('SELECT id, path, size, mtime, hash FROM files').all() as any[])
      known.set(row.path, row);
    let candidates: string[];
    let removed: string[] = [];
    if (paths && known.size) {
      candidates = [
        ...new Set(
          paths
            .map((item) => (path.isAbsolute(item) ? path.relative(this.root, item) : item).split(path.sep).join('/'))
            .filter((rel) => rel && !rel.startsWith('..') && indexable(rel)),
        ),
      ];
    } else if (known.size && this.foldersUnchanged()) {
      // No folder gained or lost a file since the last listing: the known files are the list.
      candidates = [...known.keys()];
    } else {
      candidates = listFiles(this.root).files;
      const listed = new Set(candidates);
      removed = [...known.keys()].filter((rel) => !listed.has(rel));
      this.saveFolders(candidates);
    }
    const changed: string[] = [];
    for (const rel of candidates) {
      let stat: fs.Stats | undefined;
      try {
        stat = fs.statSync(path.join(this.root, ...rel.split('/')));
      } catch {
        stat = undefined;
      }
      const row = known.get(rel);
      if (!stat?.isFile()) {
        if (row) removed.push(rel);
        continue;
      }
      if (!row || row.size !== stat.size || row.mtime !== stat.mtimeMs) changed.push(rel);
    }
    let added = 0;
    let parsed = 0;
    if (removed.length) this.write([], removed, known);
    await this.pool.parse(this.root, changed, (results) => {
      for (const item of results) {
        if (!known.has(item.path)) added++;
        if (!('skipped' in item) && known.get(item.path)?.hash !== item.hash) parsed++;
      }
      this.write(results, [], known);
    });
    if (changed.length > 200) this.checkpoint();
    return {
      files: known.size + added - removed.length,
      parsed,
      removed: removed.length,
      ms: Math.round(performance.now() - started),
      threaded: this.pool.threaded,
    };
  }

  // Folders' modification times at the last full listing. A file added, removed or
  // renamed changes its folder's time, so equal times mean the list still holds, and a
  // check costs a stat per folder instead of a Git listing. A full listing still runs
  // every FULL_LIST_MS (a .gitignore edit changes no folder).
  private folders: { at: number; times: Record<string, number> } | undefined;
  private foldersUnchanged(): boolean {
    if (!this.folders) {
      const raw = (this.db.prepare("SELECT value FROM meta WHERE key = 'folders'").get() as { value?: string })?.value;
      try {
        this.folders = raw ? JSON.parse(raw) : undefined;
      } catch {
        this.folders = undefined;
      }
    }
    const folders = this.folders;
    if (!folders || Date.now() - folders.at > FULL_LIST_MS) return false;
    for (const [dir, time] of Object.entries(folders.times)) {
      const stat = fs.statSync(path.join(this.root, ...dir.split('/')), { throwIfNoEntry: false });
      if (!stat || stat.mtimeMs !== time) return false;
    }
    return true;
  }
  private saveFolders(files: string[]): void {
    const dirs = new Set<string>(['']);
    for (const rel of files) {
      let at = rel.lastIndexOf('/');
      while (at > 0) {
        const dir = rel.slice(0, at);
        if (dirs.has(dir)) break;
        dirs.add(dir);
        at = dir.lastIndexOf('/');
      }
    }
    const times: Record<string, number> = {};
    for (const dir of dirs) {
      const stat = fs.statSync(path.join(this.root, ...dir.split('/').filter(Boolean)), { throwIfNoEntry: false });
      if (stat) times[dir] = stat.mtimeMs;
    }
    this.folders = { at: Date.now(), times };
    try {
      fts(
        this.db,
        "INSERT INTO meta (key, value) VALUES ('folders', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(JSON.stringify(this.folders));
    } catch {
      /* another process is writing: the next listing saves it */
    }
  }

  private write(results: ParseResult[], removed: string[], known: Map<string, { id: number; hash: string | null }>) {
    const db = this.db;
    const deleteCode = fts(db, 'DELETE FROM code WHERE rowid = ?');
    const deleteRefs = fts(db, 'DELETE FROM refs WHERE rowid = ?');
    const deleteFileUnits = fts(db, 'DELETE FROM units WHERE file = ?');
    const deleteFile = fts(db, 'DELETE FROM files WHERE id = ?');
    const deleteUnits = (fileId: number) => {
      for (const row of db.prepare('SELECT id FROM units WHERE file = ?').all(fileId) as { id: number }[])
        deleteCode.run(row.id);
      deleteFileUnits.run(fileId);
      deleteRefs.run(fileId);
    };
    const insertUnit = fts(
      db,
      'INSERT INTO units (file, name, label, kind, start, end, sig) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insertCode = fts(db, 'INSERT INTO code (rowid, name, path, body) VALUES (?, ?, ?, ?)');
    const insertRefs = fts(db, 'INSERT INTO refs (rowid, names) VALUES (?, ?)');
    const upsertFile = db.prepare(
      `INSERT INTO files (path, size, mtime, hash, lang, lines, test) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, hash = excluded.hash,
         lang = excluded.lang, lines = excluded.lines, test = excluded.test RETURNING id`,
    );
    const touchFile = fts(db, 'UPDATE files SET size = ?, mtime = ? WHERE path = ?');
    this.searchableCount = undefined;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const rel of removed) {
        const row = known.get(rel);
        if (!row) continue;
        deleteUnits(row.id);
        deleteFile.run(row.id);
      }
      for (const result of results) {
        const row = known.get(result.path);
        if ('skipped' in result) {
          if (row) deleteUnits(row.id);
          if (result.size >= 0) upsertFile.get(result.path, result.size, result.mtime, null, null, 0, 0);
          continue;
        }
        const parsed = result as ParsedFile;
        if (row && row.hash === parsed.hash) {
          touchFile.run(parsed.size, parsed.mtime, parsed.path);
          continue;
        }
        if (row) deleteUnits(row.id);
        const { id } = upsertFile.get(
          parsed.path,
          parsed.size,
          parsed.mtime,
          parsed.hash,
          parsed.lang,
          parsed.lines,
          parsed.test ? 1 : 0,
        ) as { id: number };
        const pathText = indexText(parsed.path.replace(/\.[^./]+$/, ''), { compounds: false });
        for (const unit of parsed.units) {
          const { lastInsertRowid } = insertUnit.run(
            id,
            unit.name,
            unit.label,
            unit.kind,
            unit.start,
            unit.end,
            unit.sig,
          );
          // Tests and constants are found by name only (below), not by words.
          if (!parsed.test && unit.nameText)
            insertCode.run(Number(lastInsertRowid), unit.nameText, pathText, unit.bodyText);
        }
        if (parsed.refs.length) insertRefs.run(id, parsed.refs.join(' '));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // A first index writes tens of MB through the WAL: fold it into the file.
  private checkpoint(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* readers still on it: SQLite checkpoints later */
    }
  }

  // Rebuilds the plain-words index when the steps or pseudocode changed.
  setProse(key: string, prose: Prose): void {
    const stored = (this.db.prepare("SELECT value FROM meta WHERE key = 'prose'").get() as { value?: string })?.value;
    if (this.proseKey === key && stored === key) return;
    this.proseKey = key;
    this.stepsByUnit.clear();
    if (stored === key) return;
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM prose; DELETE FROM prose_text;');
      const insert = db.prepare('INSERT INTO prose (kind, file, start, end, step) VALUES (?, ?, ?, ?, ?) RETURNING id');
      const text = fts(db, 'INSERT INTO prose_text (rowid, what, context) VALUES (?, ?, ?)');
      for (const step of prose.steps) {
        if (!step?.file || !step.symbol) continue;
        const { id } = insert.get('step', step.file, step.line ?? null, null, JSON.stringify(step)) as { id: number };
        text.run(
          id,
          indexText([step.what, ...(step.details || []).map((item) => item?.text)].filter(Boolean).join(' '), {
            compounds: false,
          }),
          indexText([step.part, step.stage, step.gist].filter(Boolean).join(' '), { compounds: false }),
        );
      }
      for (const section of prose.sections) {
        if (!section?.file || !Number.isInteger(section.start)) continue;
        const { id } = insert.get('pseudocode', section.file, section.start, section.end, null) as { id: number };
        text.run(id, indexText(`${section.title || ''} ${section.pseudocode || ''}`, { compounds: false }), '');
      }
      fts(
        db,
        "INSERT INTO meta (key, value) VALUES ('prose', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // --- reading ---

  private unitRow = (row: any): Unit => ({
    id: row.id,
    file: row.path,
    name: row.name,
    label: row.label,
    kind: row.kind,
    start: row.start,
    end: row.end,
    sig: row.sig || '',
    lang: row.lang || '',
    test: !!row.test,
  });
  private static UNIT_SELECT =
    'SELECT units.id, files.path, units.name, units.label, units.kind, units.start, units.end, units.sig, files.lang, files.test FROM units JOIN files ON files.id = units.file';

  unitsIn(file: string): Unit[] {
    return (
      this.db.prepare(`${CodeIndex.UNIT_SELECT} WHERE files.path = ? ORDER BY units.start`).all(file) as any[]
    ).map(this.unitRow);
  }
  unitsNamed(name: string): Unit[] {
    return (
      this.db
        .prepare(`${CodeIndex.UNIT_SELECT} WHERE units.name = ? AND (units.label = ? OR units.label LIKE ?) LIMIT 200`)
        .all(name.split('.').pop(), name, name.includes('.') ? name : `%.${name}`) as any[]
    ).map(this.unitRow);
  }
  unitsById(ids: number[]): Map<number, Unit> {
    const out = new Map<number, Unit>();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const row of this.db
        .prepare(`${CodeIndex.UNIT_SELECT} WHERE units.id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk) as any[])
        out.set(row.id, this.unitRow(row));
    }
    return out;
  }
  // Files that mention a name (the most used names per file), for finding callers.
  filesReferencing(name: string, limit = 400): string[] {
    return (
      this.db
        .prepare('SELECT files.path FROM files WHERE files.id IN (SELECT rowid FROM refs WHERE refs MATCH ? LIMIT ?)')
        .all(`"${name.replace(/"/g, '')}"`, limit) as { path: string }[]
    ).map((row) => row.path);
  }
  fileInfo(file: string): { hash: string | null; lang: string; lines: number; test: boolean } | undefined {
    const row = this.db.prepare('SELECT hash, lang, lines, test FROM files WHERE path = ?').get(file) as any;
    return row ? { hash: row.hash, lang: row.lang, lines: row.lines, test: !!row.test } : undefined;
  }
  stats(): { files: number; units: number; bytes: number } {
    const files = (this.db.prepare('SELECT count(*) AS n FROM files').get() as { n: number }).n;
    const units = (this.db.prepare('SELECT count(*) AS n FROM units').get() as { n: number }).n;
    let bytes = 0;
    for (const end of ['', '-wal']) bytes += fs.statSync(this.file + end, { throwIfNoEntry: false })?.size ?? 0;
    return { files, units, bytes };
  }
  allPaths(): string[] {
    return (this.db.prepare('SELECT path FROM files WHERE hash IS NOT NULL').all() as { path: string }[]).map(
      (row) => row.path,
    );
  }

  // How many units can be found by words (not tests or constants): the idf's base.
  private searchableCount: number | undefined;
  private searchable(): number {
    this.searchableCount ??= (
      this.db
        .prepare(
          "SELECT count(*) AS n FROM units JOIN files ON files.id = units.file WHERE files.test = 0 AND units.kind != 'constant'",
        )
        .get() as { n: number }
    ).n;
    return this.searchableCount || 1;
  }

  // A step of Your System for a unit, if it has one.
  stepFor(unit: Unit): Step | undefined {
    for (const row of this.db
      .prepare("SELECT step, start FROM prose WHERE kind = 'step' AND file = ?")
      .all(unit.file) as { step: string; start: number | null }[]) {
      const step = JSON.parse(row.step) as Step;
      if (
        (step.symbol === unit.name || step.symbol === unit.label) &&
        (!row.start || (row.start >= unit.start && row.start <= unit.end))
      )
        return step;
    }
    return undefined;
  }

  // --- searching ---

  private match(table: 'code' | 'prose_text', query: string): number[] {
    try {
      return (
        this.db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ?`).all(query) as { rowid: number }[]
      ).map((row) => row.rowid);
    } catch {
      return [];
    }
  }

  // Units a plain-words row (step or pseudocode section) speaks for.
  private proseUnits(ids: number[], cache: Map<string, Unit[]>): Map<number, number[]> {
    const out = new Map<number, number[]>();
    if (!ids.length) return out;
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const row of this.db
        .prepare(`SELECT id, kind, file, start, end, step FROM prose WHERE id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk) as any[]) {
        let units = cache.get(row.file);
        // Constants are found by their exact name only, never by words.
        if (!units) {
          units = this.unitsIn(row.file).filter((unit) => !unit.test && unit.kind !== 'constant');
          cache.set(row.file, units);
        }
        if (row.kind === 'step') {
          const step = JSON.parse(row.step) as Step;
          out.set(
            row.id,
            units
              .filter(
                (unit) =>
                  (step.symbol === unit.name || step.symbol === unit.label) &&
                  (!row.start || (row.start >= unit.start && row.start <= unit.end)),
              )
              .map((unit) => unit.id),
          );
        } else
          out.set(
            row.id,
            units
              .filter((unit) => unit.kind !== 'class' && row.start <= unit.end && row.end >= unit.start)
              .map((unit) => unit.id),
          );
      }
    }
    return out;
  }

  /** `task`: the query says what to do, not where something is, so most of its words need not be
   * in the code: a unit counts with two of them, or one in its name. */
  search(query: string, { limit = 10, task = false }: { limit?: number; task?: boolean } = {}): SearchResult {
    const parsed = parseQuery(query);
    const words = parsed.words;
    const scored = new Map<number, number>();
    const rare: string[] = [];
    const fileUnits = new Map<string, Unit[]>();
    if (words.length) {
      // Per word, the best field weight each unit has it in.
      const best = words.map(() => new Map<number, number>());
      words.forEach((entry, index) => {
        const into = best[index] as Map<number, number>;
        const lift = (id: number, weight: number) => {
          if ((into.get(id) ?? 0) < weight) into.set(id, weight);
        };
        const fts = (column: string) => ftsWord(entry, column);
        for (const id of this.match('code', fts('name'))) lift(id, WEIGHT.name);
        for (const id of this.match('code', fts('body'))) lift(id, WEIGHT.body);
        const whats = this.match('prose_text', fts('what'));
        const contexts = this.match('prose_text', fts('context'));
        const owners = this.proseUnits([...new Set([...whats, ...contexts])], fileUnits);
        const isStep = new Set<number>();
        if (whats.length)
          for (const row of this.db
            .prepare(`SELECT id FROM prose WHERE kind = 'step' AND id IN (${whats.map(() => '?').join(',')})`)
            .all(...whats) as { id: number }[])
            isStep.add(row.id);
        for (const id of whats)
          for (const unit of owners.get(id) || []) lift(unit, isStep.has(id) ? WEIGHT.step : WEIGHT.pseudocode);
        for (const id of contexts) for (const unit of owners.get(id) || []) lift(unit, WEIGHT.context);
      });
      // Rare words say more than common ones.
      const live = this.searchable();
      const idf = best.map((map) => Math.log(1 + live / (1 + map.size)));
      rare.push(
        ...words
          .map((entry, index) => ({ word: entry.word, idf: idf[index] as number }))
          .sort((a, b) => b.idf - a.idf)
          .map((item) => item.word),
      );
      const need = Math.max(1, Math.ceil(words.length / 2));
      const totals = new Map<number, { score: number; matched: number; named: boolean }>();
      best.forEach((map, index) => {
        for (const [id, weight] of map) {
          const total = totals.get(id) || { score: 0, matched: 0, named: false };
          total.score += weight * (idf[index] as number);
          total.matched++;
          if (weight === WEIGHT.name) total.named = true;
          totals.set(id, total);
        }
      });
      for (const [id, total] of totals)
        if (total.matched >= need || (task && (total.matched > 1 || total.named)))
          scored.set(id, total.score * (total.matched / words.length) ** 2);
    }
    // Only the strongest few hundred need their details.
    const ids = [...scored].sort((a, b) => b[1] - a[1]).slice(0, 300);
    const units = this.unitsById(ids.map(([id]) => id));
    for (const id of [...scored.keys()]) if (!units.has(id)) scored.delete(id);
    // Files the question names lift what is in them.
    const named = new Set<string>();
    if (parsed.files.length) {
      const paths = this.allPaths();
      for (const name of parsed.files) {
        const rel = paths.find((file) => file === name) || paths.find((file) => file.endsWith(`/${name}`));
        if (rel) named.add(rel);
      }
      for (const [id, score] of ids) if (named.has(units.get(id)?.file as string)) scored.set(id, score * 1.5);
    }
    // Each exact name in the question is an answer of its own (the best-matching one
    // when several share it); constants only count that way.
    for (const name of parsed.identifiers) {
      // Class.method matches that method; only if none does, any method of that name.
      const last = name.split('.').pop() as string;
      let same = this.unitsNamed(name).filter(
        (unit) => !unit.test && (unit.label === name || (!name.includes('.') && unit.name === name)),
      );
      if (!same.length && name.includes('.'))
        same = this.unitsNamed(last).filter((unit) => !unit.test && unit.name === last);
      if (!same.length) continue;
      const value = (unit: Unit) => (scored.get(unit.id) || 0) + (named.has(unit.file) ? 1 : 0);
      const top = same.reduce((a, b) => (value(b) > value(a) ? b : a));
      for (const unit of same) {
        units.set(unit.id, unit);
        scored.set(unit.id, (scored.get(unit.id) || 0) + (unit === top ? 100 : 5));
      }
    }
    const ranked = [...scored]
      .filter(([id]) => units.has(id))
      .map(([id, score]) => ({ unit: units.get(id) as Unit, score }))
      .sort((a, b) => b.score - a.score || a.unit.end - a.unit.start - (b.unit.end - b.unit.start));
    const hits: SearchHit[] = [];
    for (const hit of ranked) {
      if (hits.length >= limit) break;
      if (
        hits.some(
          (kept) =>
            kept.unit.file === hit.unit.file && kept.unit.start === hit.unit.start && kept.unit.end === hit.unit.end,
        )
      )
        continue;
      const step = this.stepFor(hit.unit);
      hits.push({ ...hit, score: Math.round(hit.score * 100) / 100, ...(step ? { step } : {}) });
    }
    return { words: words.map((entry) => entry.word), rare, identifiers: parsed.identifiers, hits };
  }
}
