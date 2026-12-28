// Who works in a checkout and how it stands (agentwatch/at-work.ts): the four states a person reads
// on the line above the map, from Orca's word or the agent's own log.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { asksYou, atWork } from '../src/agentwatch/at-work.ts';
import { lastTests } from '../src/agentwatch/last-tests.ts';
import { AgentStore } from '../src/agentwatch/store.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-at-work-'));
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
let made = 0;
const log = (...rows: object[]) => {
  const file = path.join(dir, `${++made}.jsonl`);
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  return file;
};
const use = (id: string, name: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input: {} }] },
});
const result = (id: string) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
});
const orca = (agent: string, state: string, live = true) => ({ agent, state, since: 0, live });

test('a question nobody answered waits for you; an answer, or your next words, end the wait', () => {
  assert.equal(asksYou(log(use('a', 'AskUserQuestion'))), true);
  assert.equal(asksYou(log(use('a', 'ExitPlanMode'))), true);
  assert.equal(asksYou(log(use('a', 'AskUserQuestion'), result('a'))), false);
  assert.equal(
    asksYou(log(use('a', 'AskUserQuestion'), { type: 'user', message: { content: 'Never mind, go on' } })),
    false,
  );
  assert.equal(asksYou(log(use('b', 'Bash'))), false, 'a command that runs is not a question');
  const codex = { type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', call_id: 'c' } };
  assert.equal(asksYou(log(codex)), true);
  assert.equal(
    asksYou(log(codex, { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c' } })),
    false,
  );
  assert.equal(asksYou(path.join(dir, 'none.jsonl')), false);
  assert.equal(asksYou(undefined), false);
});

test('from its own log: at work while its turn is open, waiting on a question, else done', () => {
  const at = (state: string, logPath?: string) =>
    atWork([{ id: 's', agent: 'claude', state, ...(logPath ? { logPath } : {}) }])?.state;
  assert.equal(at('live'), 'working');
  assert.equal(at('idle'), 'working', 'quiet in the middle of a long command');
  assert.equal(at('done'), 'done');
  assert.equal(at('done', log(use('a', 'AskUserQuestion'))), 'waiting');
  assert.equal(atWork([]), undefined, 'nobody has worked there');
});

test('Orca’s word comes first, and of several agents the one that needs you', () => {
  const session = { id: 's', agent: 'claude', state: 'live' };
  assert.deepEqual(atWork([session], { orca: [orca('claude', 'done')] }), { agent: 'claude', state: 'done' });
  assert.deepEqual(atWork([session], { orca: [orca('claude', 'working', false)] }), { agent: 'claude', state: 'done' });
  assert.deepEqual(atWork([{ ...session, state: 'done' }], { orca: [orca('claude', 'waiting')] }), {
    agent: 'claude',
    state: 'waiting',
  });
  assert.deepEqual(atWork([session], { orca: [orca('claude', 'working'), orca('codex', 'waiting')] }), {
    agent: 'codex',
    state: 'waiting',
  });
  assert.deepEqual(
    atWork([session], { orca: [orca('codex', 'done')] }),
    { agent: 'claude', state: 'working' },
    'an agent that is not open in Orca counts by its log',
  );
});

test('tests failed: once it stopped, when its last test run failed', () => {
  const store = new AgentStore(dir, path.join(dir, 'map.db'));
  try {
    const db = store.db;
    const state = (id: string, now: string) => atWork([{ id, agent: 'claude', state: now }], { db: db as never });
    const run = db.prepare(
      'INSERT INTO agent_events (id, session_id, seq, ts, kind, exit, is_test, payload, log_file, log_line) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
    );
    const runs = (id: string, ...exits: number[]) =>
      exits.map((exit, n) => run.run(`${id}${n}`, id, n, n, 'run', exit, '{}', 'log', n));
    runs('red', 0, 1);
    runs('green', 1, 0);
    assert.equal(state('red', 'done')?.state, 'failed');
    assert.equal(state('red', 'live')?.state, 'working', 'a failing test is part of the work');
    assert.equal(state('green', 'done')?.state, 'done');
    assert.equal(state('none', 'done')?.state, 'done');
  } finally {
    store.close();
  }
});

test('the last test run on record: what it said and counted, and whether something was changed after it', () => {
  const store = new AgentStore(dir, path.join(dir, 'proof.db'));
  try {
    const add = store.db.prepare(
      'INSERT INTO agent_events (id, session_id, seq, ts, kind, exit, is_test, payload, log_file, log_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const run = (session: string, ts: number, exit: number | null, outputTail = '') => {
      const payload = JSON.stringify({
        kind: 'run',
        cmd: 'npm test',
        isTest: true,
        exit: exit ?? undefined,
        outputTail,
      });
      add.run(`${session}r${ts}`, session, ts, ts, 'run', exit, 1, payload, 'log', ts);
    };
    const edit = (session: string, ts: number) =>
      add.run(`${session}e${ts}`, session, ts, ts, 'edit', null, 0, '{}', 'log', ts);
    const of = (...sessions: Parameters<typeof lastTests>[1]) => lastTests(store.db as never, sessions);
    run('green', 10, 1);
    run('green', 20, 0, 'ℹ tests 12\nℹ pass 12\nℹ fail 0\n');
    edit('green', 15);
    assert.deepEqual(of({ id: 'green' }), { state: 'passed', at: 20, passed: 12 });
    edit('green', 30);
    assert.deepEqual(of({ id: 'green' }), { state: 'passed', at: 20, passed: 12, stale: true });
    // One that has not ended says nothing.
    run('green', 40, null);
    assert.equal(of({ id: 'green' })?.at, 20);
    run('red', 25, 1, 'ℹ pass 10\nℹ fail 2\n');
    assert.deepEqual(of({ id: 'red' }), { state: 'failed', at: 25, passed: 10, failed: 2 });
    // Of several sessions the latest run counts, and an edit by any of them after it.
    assert.deepEqual(of({ id: 'green' }, { id: 'red' }), {
      state: 'failed',
      at: 25,
      passed: 10,
      failed: 2,
      stale: true,
    });
    // Only what a session did in this checkout: the stretches it was here, until it went on elsewhere.
    assert.equal(of({ id: 'green', spans: [[0, 16]] })?.state, 'failed');
    assert.equal(of({ id: 'green', until: 5 }), undefined);
    assert.equal(of({ id: 'nobody' }), undefined, 'none on record is no answer');
    assert.equal(lastTests(undefined, [{ id: 'green' }]), undefined);
  } finally {
    store.close();
  }
});
