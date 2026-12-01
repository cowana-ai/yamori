'use strict';
// Several processes on one stage store (core spec §9): the editor, agents' MCP
// servers and the CLI. WAL, BEGIN IMMEDIATE, a busy timeout with retries, additive
// migrations run once, and events other processes hear.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { available, StageDb, BASE_SCHEMA, SCHEMA_VERSION, EVENTS_KEPT, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { configure, writeTransaction, BusyError } = require('../src/stages/sqlite.ts');
const { openYamori } = require('../src/index.ts');
const { mapped } = require('./helpers/mapped.cjs');

const skip = !available() && 'node:sqlite is not available in this runtime';
const SRC = path.join(__dirname, '..', 'src');

// Runs a CommonJS script in a child Node process and returns its last JSON line.
function child(script, env = {}) {
  return new Promise((resolve, reject) => {
    const run = spawn(process.execPath, ['-e', script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    run.stdout.on('data', chunk => { out += chunk; });
    run.stderr.on('data', chunk => { err += chunk; });
    run.on('error', reject);
    run.on('close', status => status === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1))) : reject(new Error(`child exited ${status}: ${err.slice(0, 800)}`)));
  });
}

test('a child adds 500 notes while the parent reads stages: no SQLITE_BUSY reaches either, and the parent hears all 500, in order', { skip, timeout: 120000 }, async () => {
  const ctx = await mapped();
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, source: 'extension' });
  const heard = [];
  const subscription = yamori.events.subscribe(event => { if (event.kind === 'note-added' && event.source === 'mcp') heard.push(event); });
  try {
    const script = `
      const { openYamori } = require(${JSON.stringify(path.join(SRC, 'index.ts'))});
      (async () => {
        const y = await openYamori({ root: ${JSON.stringify(ctx.root)}, home: ${JSON.stringify(ctx.home)}, source: 'mcp' });
        let busy = 0;
        for (let i = 0; i < 500; i++) {
          try { y.notes.add('act', 'Note ' + i + ' from an agent.', { author: 'Agent' }); }
          catch (error) { if (error.code === 'busy') busy++; else throw error; }
        }
        console.log(JSON.stringify({ busy }));
      })().catch(error => { console.error(error.stack); process.exit(1); });`;
    const done = child(script, { YAMORI_HOME: ctx.home });
    let finished = false, reads = 0;
    const errors = [];
    done.finally(() => { finished = true; });
    while (!finished) {
      try {
        yamori.stages.list('run-agent');
        yamori.stages.get('act');
        reads++;
      } catch (error) { errors.push(error.code || error.message); }
      await new Promise(resolve => setImmediate(resolve));
    }
    const result = await done;
    for (let i = 0; i < 100 && heard.length < 500; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(result.busy, 0, 'the writer never saw SQLITE_BUSY');
    assert.deepEqual(errors, [], 'the reader never failed');
    assert.ok(reads > 10, 'the parent kept reading while the child wrote');
    assert.equal(heard.length, 500);
    assert.ok(heard.every((event, index) => index === 0 || event.seq > heard[index - 1].seq), 'in commit order');
    assert.ok(heard.every(event => event.workflowId === 'run-agent' && event.stageId === 'act'));
    assert.equal((yamori.notes.forStage('act').match(/from an agent/g) || []).length, 500);
  } finally { subscription.dispose(); await yamori.close(); ctx.cleanup(); }
});

function v3File() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-v3-'));
  const file = path.join(dir, 'yamori.db');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(BASE_SCHEMA);
  for (const [table, column] of [['workflows', 'name'], ['workflows', 'summary'], ['workflows', 'folder'], ['workflows', 'position'], ['steps', 'what'], ['steps', 'details'], ['steps', 'depth'], ['steps', 'parent']])
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${column === 'position' || column === 'depth' ? 'INTEGER' : 'TEXT'}`);
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '3')");
  db.exec("INSERT INTO workflows (id, entry_file, entry_symbol, generated_at) VALUES ('train', 'train.py', 'main', '2026-11-01T00:00:00Z')");
  db.close();
  return { dir, file };
}

test('two processes opening a v3 (0.28) file at once leave it at v4, migrated exactly once, data intact', { skip, timeout: 120000 }, async () => {
  for (let round = 0; round < 4; round++) {
    const { dir, file } = v3File();
    try {
      const script = `const { StageDb } = require(${JSON.stringify(path.join(SRC, 'stages', 'db.ts'))});
        const db = new StageDb(${JSON.stringify(file)}, { source: 'cli' });
        console.log(JSON.stringify({ migrated: db.migrated, version: db.userVersion() })); db.close();`;
      const results = await Promise.all([child(script), child(script)]);
      assert.deepEqual(results.map(item => item.version), [SCHEMA_VERSION, SCHEMA_VERSION]);
      assert.equal(results.filter(item => item.migrated).length, 1, 'exactly one process migrated');
      const db = new StageDb(file);
      try {
        assert.equal(db.migrated, false);
        assert.ok(db.meta('migrated:' + SCHEMA_VERSION));
        assert.equal(db.meta('min_writer_version'), '3', 'a 0.28 writer may still write');
        assert.deepEqual(db.workflows().map(item => item.id), ['train'], 'nothing lost');
        assert.ok(db.all("SELECT name FROM pragma_table_info('changes')").some(column => column.name === 'by'));
        assert.equal(db.lastEventSeq(), 0);
      } finally { db.close(); }
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
});

test('a map a newer Yamori forbids this one to write opens read-only and says why', { skip }, () => {
  const { dir, file } = v3File();
  try {
    let db = new StageDb(file);
    db.setMeta('min_writer_version', String(SCHEMA_VERSION + 1));
    db.close();
    db = new StageDb(file);
    try {
      assert.equal(db.readOnly, true);
      assert.deepEqual(db.workflows().map(item => item.id), ['train'], 'reads still work');
      assert.throws(() => db.setMeta('x', '1'), error => error.code === 'schema_too_new' && /Update Yamori/.test(error.hint));
    } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('a write still blocked after the busy timeout and two retries fails as busy, without running twice', { skip }, () => {
  const { dir, file } = v3File();
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const holder = new DatabaseSync(file), writer = new DatabaseSync(file);
  try {
    configure(holder, file); configure(writer, file);
    writer.exec('PRAGMA busy_timeout = 20');
    holder.exec('BEGIN IMMEDIATE');
    let ran = 0;
    assert.throws(() => writeTransaction(writer, () => { ran++; }), error => error instanceof BusyError && error.code === 'busy');
    assert.equal(ran, 0);
    holder.exec('COMMIT');
    assert.equal(writeTransaction(writer, () => { ran++; return 'ok'; }), 'ok');
    assert.equal(ran, 1);
  } finally { holder.close(); writer.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('events: kept to the last 2,000; a process hears other connections, never its own writes', { skip }, async () => {
  const { dir, file } = v3File();
  const own = new StageDb(file, { source: 'extension' }), other = new StageDb(file, { source: 'cli' });
  try {
    const heard = [];
    const watch = own.watchEvents(event => heard.push(event), 20);
    own.noteAdded('train', 'own');
    other.noteAdded('train', 'theirs');
    other.addChange({ workflow_id: 'train', stage_id: 'loop', summary: 'Added accumulation', by: 'agent' });
    for (let i = 0; i < 50 && heard.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    watch.dispose();
    assert.deepEqual(heard.map(event => [event.kind, event.source, event.stageId]), [['note-added', 'cli', 'theirs'], ['change-added', 'cli', 'loop']]);
    assert.equal(typeof heard[1].changeId, 'number');
    other.transaction(() => { for (let i = 0; i < EVENTS_KEPT + 50; i++) other.event('note-added', { workflow_id: 'train', stage_id: 's' + i }); });
    const count = Number(other.get('SELECT COUNT(*) AS n FROM events').n);
    assert.equal(count, EVENTS_KEPT);
  } finally { own.close(); other.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
