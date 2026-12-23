// The past_sessions MCP tool (mcp/tools/past-sessions.ts): earlier sessions by file, by step
// and by words, at most 5 within 600 tokens; read-only, and a plain sentence with no store.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentStore } from '../src/agentwatch/store.ts';
import type { AgentEvent, Hunk } from '../src/agentwatch/types.ts';
import { BUDGETS, tokens } from '../src/mcp/budgets.ts';
import { parseArgs } from '../src/mcp/tool.ts';
import { NO_SESSIONS, pastSessions, pastSessionsAnswer } from '../src/mcp/tools/past-sessions.ts';
import { dbPath } from '../src/stages/db.ts';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const M = 60_000;
const ref = { file: '/logs/x.jsonl', line: 1 };
const hunk = (newStart: number, newLines = 1): Hunk => ({
  oldStart: newStart,
  oldLines: newLines,
  newStart,
  newLines,
  removed: [],
  added: ['x'],
});
function event(sessionId: string, seq: number, extra: Partial<AgentEvent>): AgentEvent {
  return {
    id: `${sessionId}:${seq}`,
    sessionId,
    seq,
    ts: T0 + seq * M,
    agent: 'claude',
    kind: 'note',
    logRef: ref,
    ...extra,
  };
}

// A project with a map (two steps in src/plans.ts) and three past sessions.
function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-past-')));
  const store = new AgentStore(root, dbPath(root));
  store.db.exec(`CREATE TABLE IF NOT EXISTS steps (workflow_id TEXT NOT NULL, stage_id TEXT NOT NULL, position INTEGER NOT NULL,
    file TEXT NOT NULL, symbol TEXT NOT NULL, line_start INTEGER, line_end INTEGER, PRIMARY KEY (workflow_id, stage_id, position))`);
  store.db.exec(
    `INSERT INTO steps VALUES ('billing', 'plans', 0, 'src/plans.ts', 'price', 1, 10), ('billing', 'plans', 1, 'src/plans.ts', 'discount', 12, 20)`,
  );
  const save = (id: string, agent: 'claude' | 'codex', events: AgentEvent[]) => {
    store.saveLog({
      id,
      agent,
      logPath: `/logs/${id}.jsonl`,
      cwd: '.',
      title: `Work ${id}`,
      startedAt: T0,
      lastEventAt: Math.max(...events.map((one) => one.ts)),
      state: 'done',
      partial: false,
      unreadLines: 0,
      parserVersion: 1,
      offset: 0,
      size: 0,
      inode: 0,
    });
    store.putEvents(id, events);
  };
  save('a', 'claude', [
    event('a', 1, { kind: 'prompt', text: 'Make yearly plans cheaper' }),
    event('a', 2, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(3)] }),
    event('a', 3, { kind: 'run', cmd: 'npm test', exit: 1, outputTail: 'price test failed' }),
  ]);
  save('b', 'codex', [
    event('b', 10, { kind: 'prompt', text: 'Add a student discount' }),
    event('b', 11, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(14)] }),
  ]);
  save('c', 'claude', [
    event('c', 20, { kind: 'prompt', text: 'Rewrite the README' }),
    event('c', 21, { kind: 'edit', file: 'README.md', hunks: [hunk(1)] }),
  ]);
  store.close();
  return root;
}
const answer = (root: string, args: Parameters<typeof pastSessionsAnswer>[1]) => {
  const text = pastSessionsAnswer(root, args);
  return text.startsWith('{') ? JSON.parse(text) : text;
};

test('by file: the sessions that edited it, newest first, with what was asked, edits, failed commands', () => {
  const root = project();
  const got = answer(root, { file: 'src/plans.ts' });
  assert.deepEqual(
    got.sessions.map((one: any) => [one.agent, one.asked]),
    [
      ['Codex', 'Add a student discount'],
      ['Claude Code', 'Make yearly plans cheaper'],
    ],
  );
  assert.deepEqual(got.sessions[1].edited, ['src/plans.ts']);
  assert.deepEqual(got.sessions[1].failed, ['npm test (exit 1)']);
  assert.equal(got.sessions[1].date, '2026-12-01');
  // An empty answer says what there is, so nobody asks again in other words.
  assert.match(
    answer(root, { file: 'nope.ts' }),
    /^No past session matches\. On record: 3, the latest "[^"]+" \(2026-12-01\), /,
  );
});

test('by step (symbol or file:symbol): only sessions whose edits fall in its lines', () => {
  const root = project();
  assert.deepEqual(
    answer(root, { step: 'discount' }).sessions.map((one: any) => one.asked),
    ['Add a student discount'],
  );
  assert.deepEqual(
    answer(root, { step: 'src/plans.ts:price' }).sessions.map((one: any) => one.asked),
    ['Make yearly plans cheaper'],
  );
  assert.match(answer(root, { step: 'missing_fn' }), /No step "missing_fn" on the map/);
});

test('by words, and words with a file: sessions whose prompts, output or edits say them', () => {
  const root = project();
  assert.deepEqual(
    answer(root, { query: 'README' }).sessions.map((one: any) => one.asked),
    ['Rewrite the README'],
  );
  assert.deepEqual(
    answer(root, { query: 'price test', file: 'src/plans.ts' }).sessions.map((one: any) => one.asked),
    ['Make yearly plans cheaper'],
  );
  assert.match(answer(root, { query: 'README', file: 'src/plans.ts' }), /^No past session matches\. On record: 3/);
});

test('at most 5 sessions within 600 tokens: lists shorten and the oldest go to "more"', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-past-')));
  const store = new AgentStore(root, dbPath(root));
  const words = (n: number) => Array.from({ length: n }, () => crypto.randomBytes(4).toString('hex')).join(' ');
  for (let i = 0; i < 9; i++) {
    const id = `s${i}`;
    const files = Array.from({ length: 12 }, (_, k) => `src/module_${i}/very/long/path/file_${k}.ts`);
    store.saveLog({
      id,
      agent: 'claude',
      logPath: `/logs/${id}.jsonl`,
      cwd: '.',
      title: id,
      startedAt: T0,
      lastEventAt: T0 + i * M,
      state: 'done',
      partial: false,
      unreadLines: 0,
      parserVersion: 1,
      offset: 0,
      size: 0,
      inode: 0,
    });
    store.putEvents(id, [
      event(id, 1, { kind: 'prompt', text: `shared topic ${words(60)}`, ts: T0 + i * M }),
      ...files.map((file, k) => event(id, 2 + k, { kind: 'edit', file, hunks: [hunk(1)], ts: T0 + i * M + k })),
      ...Array.from({ length: 6 }, (_, k) =>
        event(id, 40 + k, { kind: 'run', cmd: `npm run task-${k} ${words(10)}`, exit: 2, ts: T0 + i * M + 20 + k }),
      ),
    ]);
  }
  store.close();
  const text = pastSessionsAnswer(root, { query: 'shared topic' });
  assert.ok(tokens(text) <= BUDGETS.pastSessions.brief, `${tokens(text)} tokens`);
  const got = JSON.parse(text);
  assert.ok(got.sessions.length >= 1 && got.sessions.length <= 5);
  assert.equal(got.sessions.length + got.more, 9, 'every match counted');
  assert.equal(JSON.parse(pastSessionsAnswer(root, { query: 'shared topic', limit: 2 })).sessions.length <= 2, true);
});

test('read-only, and a plain sentence where nothing is indexed; step, file or query is required', () => {
  const root = project();
  const file = dbPath(root);
  const before = fs.readFileSync(file);
  const tables = () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as any;
    const db = new DatabaseSync(file, { readOnly: true });
    const names = db
      .prepare('SELECT name FROM sqlite_master ORDER BY name')
      .all()
      .map((row: any) => row.name)
      .join(',');
    db.close();
    return names;
  };
  const was = tables();
  answer(root, { file: 'src/plans.ts' });
  answer(root, { step: 'price' });
  answer(root, { query: 'discount' });
  assert.ok(fs.readFileSync(file).equals(before), 'the database file is unchanged');
  assert.equal(tables(), was);
  // No database: nothing made.
  const empty = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-past-')));
  assert.equal(pastSessionsAnswer(empty, { query: 'anything' }), NO_SESSIONS);
  assert.equal(fs.existsSync(path.join(empty, '.yamori')), false);
  // A map database with no agent tables.
  const mapOnly = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-past-')));
  fs.mkdirSync(path.dirname(dbPath(mapOnly)), { recursive: true });
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as any;
  const db = new DatabaseSync(dbPath(mapOnly));
  db.exec('CREATE TABLE meta (key TEXT)');
  db.close();
  assert.equal(pastSessionsAnswer(mapOnly, { file: 'a.ts' }), NO_SESSIONS);
  // Agent tables with nothing in them.
  const none = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-past-')));
  new AgentStore(none, dbPath(none)).close();
  assert.equal(pastSessionsAnswer(none, { file: 'a.ts' }), NO_SESSIONS);
  assert.throws(() => parseArgs(pastSessions.input, {}), /step, file or query/);
  assert.deepEqual(parseArgs(pastSessions.input, { file: 'a.ts' }), { file: 'a.ts' });
});
