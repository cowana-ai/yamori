// When Yamori history snapshots (src/history/observer.ts): "before" the first time a session
// is seen live, then after edits and at turn end, debounced; a new prompt ends the turn at
// once; backfilled lines never trigger. And end to end: the log tailer drives real snapshots
// of a throwaway repo, including an edit made only by a shell command.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claudeDirName } from '../src/agentwatch/paths.ts';
import { AgentWatch } from '../src/agentwatch/service.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { History, type Snapshot, type SnapshotInput } from '../src/history/capture.ts';
import { HistoryObserver } from '../src/history/observer.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let seq = 0;
const event = (kind: AgentEvent['kind'], line: number, over: Partial<AgentEvent> = {}): AgentEvent => ({
  id: `s1:${++seq}`,
  sessionId: 's1',
  seq,
  ts: Date.now(),
  agent: 'claude',
  kind,
  logRef: { file: 's1.jsonl', line },
  ...over,
});
function recorder() {
  const taken: SnapshotInput[] = [];
  const snapshot = async (input: SnapshotInput): Promise<Snapshot> => {
    taken.push(input);
    return { ref: 'r', tree: 't'.repeat(40) } as Snapshot;
  };
  return { taken, history: { snapshot } };
}

test('what it saved is one line once snapshots stop, not a line per snapshot; a failure is said at once', async () => {
  // A busy session used to print "history: refs/yamori/s/… 6b30468b" for every turn.
  const { history } = recorder();
  const logged: string[] = [];
  const observer = new HistoryObserver(history, { debounceMs: 5, summaryMs: 40, log: (line) => logged.push(line) });
  const turn = (session: string, agent: string, line: number) => {
    observer.observe({
      sessionId: session,
      agent,
      logPath: `/logs/${session}.jsonl`,
      events: [event('prompt', line, { sessionId: session, id: `${session}:${line}` })],
      backfill: false,
    });
    observer.observe({
      sessionId: session,
      agent,
      logPath: `/logs/${session}.jsonl`,
      events: [event('edit', line + 1, { sessionId: session, file: 'a.ts' })],
      backfill: false,
    });
  };
  for (let line = 1; line < 12; line += 2) {
    turn('c1', 'claude', line);
    await sleep(10);
  }
  assert.equal(logged.length, 0, 'nothing while it is busy');
  await sleep(80);
  assert.deepEqual(logged, ['history: saved 7 snapshots of agent turns (1 Claude Code session)']);
  // Two agents, then said at once when settled.
  turn('c2', 'claude', 1);
  turn('x1', 'codex', 1);
  await observer.settle();
  assert.equal(logged.at(-1), 'history: saved 4 snapshots of agent turns (2 sessions: Claude Code, Codex)');
  // A failure: said at once, and not counted.
  const failing = new HistoryObserver(
    {
      snapshot: async () => {
        throw new Error('the folder is not a git checkout');
      },
    },
    { debounceMs: 5, summaryMs: 40, log: (line) => logged.push(line) },
  );
  failing.observe({
    sessionId: 'f1',
    agent: 'claude',
    logPath: '/logs/f1.jsonl',
    events: [event('prompt', 1, { sessionId: 'f1' })],
    backfill: false,
  });
  await failing.settle();
  assert.equal(logged.at(-1), 'history: the folder is not a git checkout');
  assert.equal(logged.filter((line) => line.startsWith('history: saved')).length, 2);
});

test('before when first seen live, one snapshot per quiet spell, a new prompt ends the turn, backfill never', async () => {
  const { taken, history } = recorder();
  const observer = new HistoryObserver(history, { debounceMs: 40 });
  const batch = (events: AgentEvent[], backfill = false) =>
    observer.observe({ sessionId: 's1', agent: 'claude', logPath: '/logs/s1.jsonl', events, backfill });
  batch([event('prompt', 1), event('edit', 2, { file: 'a.ts' })], true);
  await sleep(60);
  assert.equal(taken.length, 0, 'backfilled lines are in the past');
  batch([event('prompt', 3, { id: 'p3' })]);
  await sleep(5);
  assert.deepEqual(
    taken.map((input) => [input.turn, input.log]),
    [[0, { path: '/logs/s1.jsonl', from: 3, to: 3 }]],
  );
  batch([event('edit', 4, { file: 'a.ts' })]);
  await sleep(20);
  batch([event('run', 5), event('claim', 6)]);
  await sleep(20);
  assert.equal(taken.length, 1, 'still busy: no snapshot yet');
  await sleep(40);
  assert.deepEqual(taken.at(-1), {
    agent: 'claude',
    session: 's1',
    prompt: 'p3',
    log: { path: '/logs/s1.jsonl', from: 4, to: 6 },
  });
  // An edit, then the next request at once: the turn's snapshot is taken before the new prompt.
  batch([event('edit', 7, { file: 'b.ts' })]);
  batch([event('prompt', 8, { id: 'p8' })]);
  await sleep(5);
  assert.deepEqual(taken.at(-1)?.log, { path: '/logs/s1.jsonl', from: 7, to: 7 });
  assert.equal(taken.at(-1)?.prompt, 'p3');
  // Words alone after that: a turn end. A helper's events count for the parent session.
  observer.observe({
    sessionId: 's1~agent-a1',
    agent: 'claude',
    logPath: '/logs/s1/agent-a1.jsonl',
    events: [event('claim', 2)],
    backfill: false,
  });
  observer.stop();
  await observer.settle();
  assert.equal(taken.at(-1)?.session, 's1');
  assert.equal(taken.at(-1)?.prompt, 'p8');
  assert.equal(taken.filter((input) => input.turn === 0).length, 1, 'one before snapshot per session');
});

test('end to end: the tailer drives real snapshots of a repo, a shell-only edit included', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-hist-e2e-')));
  const root = path.join(base, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'session.ts'), 'export const SESSION_TTL_DAYS = 30;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const dirs = { claudeHome: path.join(base, 'claude'), codexHome: path.join(base, 'codex') };
  const project = path.join(dirs.claudeHome, 'projects', claudeDirName(root));
  fs.mkdirSync(project, { recursive: true });
  const history = new History(root, { home: path.join(base, 'home') });
  const observer = new HistoryObserver(history, { debounceMs: 30 });
  const store = new AgentStore(root, path.join(base, 'db', 'yamori.db'));
  const watch = new AgentWatch({
    root,
    dirs,
    store,
    history: observer,
    watcher: { watch: () => ({ dispose() {} }) },
    worktrees: async () => [root],
    pollMs: 20,
  });
  await watch.start();
  const log = path.join(project, 'c1.jsonl');
  const record = (type: string, s: number, content: unknown) =>
    JSON.stringify({
      type,
      sessionId: 'c1',
      cwd: root,
      gitBranch: 'main',
      timestamp: new Date(Date.now() + s).toISOString(),
      message: { role: type === 'user' ? 'user' : 'assistant', content },
    });
  fs.writeFileSync(log, `${record('user', 0, 'People get logged out at random. Fix the timeouts.')}\n`);
  const journal = () => history.journal();
  const until = async (check: () => boolean, label: string) => {
    for (let i = 0; i < 300 && !check(); i++) await sleep(10);
    assert.ok(check(), label);
  };
  await until(() => journal().length === 1, 'the before snapshot');
  // The agent changes the file with a shell command only.
  execFileSync('sh', ['-c', "sed -i.bak 's/30/7/' src/session.ts && rm src/session.ts.bak"], { cwd: root });
  fs.appendFileSync(
    log,
    `${[
      record('assistant', 1, [
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: "sed -i 's/30/7/' src/session.ts" } },
      ]),
      record('user', 2, [{ type: 'tool_result', tool_use_id: 't1', content: '' }]),
      record('assistant', 3, [{ type: 'text', text: 'Sign-ins now last 7 days.' }]),
    ].join('\n')}\n`,
  );
  await until(() => journal().length === 2, 'the turn snapshot');
  const [before, after] = journal();
  assert.deepEqual([before?.turn, after?.turn], [0, 1]);
  assert.equal(after?.parent, before?.commit);
  assert.match(after?.log ?? '', /c1\.jsonl:2-4$/);
  assert.match(
    await history.diff(before!.commit, after!.commit),
    /-export const SESSION_TTL_DAYS = 30;\n\+export const SESSION_TTL_DAYS = 7;/,
  );
  watch.stop();
  store.close();
});

test('an old log read live (copied in while watching) takes no snapshot: the tree now is not its', async () => {
  const taken: unknown[] = [];
  const observer = new HistoryObserver(
    {
      snapshot: async (input) => {
        taken.push(input);
        return {} as never;
      },
    },
    { debounceMs: 5 },
  );
  const old = Date.now() - 3 * 86_400_000;
  observer.observe({
    sessionId: 's9',
    agent: 'codex',
    logPath: '/logs/s9.jsonl',
    events: [event('prompt', 1, { ts: old }), event('edit', 2, { ts: old, file: 'src/billing/plans.ts' })],
    backfill: false,
  });
  await observer.settle();
  assert.deepEqual(taken, []);
});
