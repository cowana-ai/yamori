// Past sessions by place (agentwatch/step-touches.ts, past.ts) and the session a commit came
// from, as the map asks for them through the agent link (map/pastSessions, map/commitSession).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentLink } from '../src/agentwatch/link.ts';
import { commitSession, pastSession, problemsKnown } from '../src/agentwatch/past.ts';
import { sessionsAt, stepsOfEvent, syncStepTouches } from '../src/agentwatch/step-touches.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import type { AgentEvent, Hunk } from '../src/agentwatch/types.ts';
import type { StepInfo, StepMap } from '../src/history/evidence.ts';
import type { TimelineSession } from '../src/timeline/types.ts';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const M = 60_000;
const ref = { file: '/logs/x.jsonl', line: 1 };
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-steps-')));

const step = (id: string, file: string, line: number, end?: number): StepInfo => {
  const [part, stage, position] = id.split('/') as [string, string, string];
  return {
    id,
    part,
    stage,
    position: Number(position),
    file,
    symbol: `fn${position}`,
    line,
    ...(end ? { end } : {}),
    what: '',
  };
};
const stepMap = (steps: StepInfo[]): StepMap => ({
  steps: (file) => steps.filter((one) => one.file === file),
  files: () => [...new Set(steps.map((one) => one.file))],
  symbols: async () => [],
  dependents: () => [],
  partsOf: (file) => [...new Set(steps.filter((one) => one.file === file).map((one) => one.part))],
  partName: (part) => part,
  stageName: (_part, stage) => stage,
});
const hunk = (newStart: number, newLines: number): Hunk => ({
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
function session(store: AgentStore, id: string, agent: 'claude' | 'codex' = 'claude') {
  store.saveLog({
    id,
    agent,
    logPath: `/logs/${id}.jsonl`,
    cwd: '.',
    title: `Work ${id}`,
    startedAt: T0,
    lastEventAt: T0 + 60 * M,
    state: 'done',
    partial: false,
    unreadLines: 0,
    parserVersion: 1,
    offset: 0,
    size: 0,
    inode: 0,
  });
}

const BILLING = [
  step('billing/plans/0', 'src/plans.ts', 1, 10),
  step('billing/plans/1', 'src/plans.ts', 12, 20),
  step('billing/checkout/0', 'src/checkout.ts', 1, 30),
];

test('stepsOfEvent: an edit counts for the steps its lines fall in; unknown lines and reads count for the whole file', () => {
  const steps = BILLING.filter((one) => one.file === 'src/plans.ts');
  const ids = (list: StepInfo[]) => list.map((one) => one.id);
  assert.deepEqual(
    ids(stepsOfEvent(event('s', 1, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(14, 2)] }), steps)),
    ['billing/plans/1'],
  );
  assert.deepEqual(
    ids(stepsOfEvent(event('s', 2, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(9, 5)] }), steps)),
    ['billing/plans/0', 'billing/plans/1'],
  );
  // Between the two steps: none.
  assert.deepEqual(
    ids(stepsOfEvent(event('s', 3, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(11, 1)] }), steps)),
    [],
  );
  // Where it went is not known: every step of the file.
  assert.equal(
    stepsOfEvent(event('s', 4, { kind: 'edit', file: 'src/plans.ts', approx: true, hunks: [hunk(14, 1)] }), steps)
      .length,
    2,
  );
  assert.equal(
    stepsOfEvent(event('s', 5, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(0, 1)] }), steps).length,
    2,
  );
  assert.equal(stepsOfEvent(event('s', 6, { kind: 'read', file: 'src/plans.ts' }), steps).length, 2);
  assert.deepEqual(stepsOfEvent(event('s', 7, { kind: 'run', cmd: 'ls' }), steps), []);
});

test('syncStepTouches: sessions by part, stage and step; only new events read again; a new map version starts over', () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  session(store, 'a');
  session(store, 'b');
  store.putEvents('a', [
    event('a', 1, { kind: 'prompt', text: 'Make yearly plans cheaper' }),
    event('a', 2, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(3, 1)] }),
    event('a', 3, { kind: 'read', file: 'src/checkout.ts' }),
  ]);
  store.putEvents('b', [event('b', 10, { kind: 'edit', file: 'src/checkout.ts', approx: true, hunks: [hunk(0, 1)] })]);
  const map = stepMap(BILLING);
  syncStepTouches(store.db, map, 1);
  const at = (place: Parameters<typeof sessionsAt>[1]) =>
    sessionsAt(store.db, place).map((one) => [one.sessionId, one.edits, one.reads]);
  assert.deepEqual(at({ part: 'billing' }), [
    ['b', 1, 0],
    ['a', 1, 1],
  ]);
  assert.deepEqual(at({ part: 'billing', stage: 'plans' }), [['a', 1, 0]]);
  assert.deepEqual(at({ part: 'billing', stage: 'plans', step: 0 }), [['a', 1, 0]]);
  assert.deepEqual(at({ part: 'billing', stage: 'plans', step: 1 }), []);
  assert.deepEqual(at({ part: 'billing', stage: 'checkout' }), [
    ['b', 1, 0],
    ['a', 0, 1],
  ]);
  // The same version: nothing counted twice; a new event is added.
  assert.equal(syncStepTouches(store.db, map, 1), 0);
  store.putEvents('a', [event('a', 4, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(15, 1)] })]);
  assert.equal(syncStepTouches(store.db, map, 1), 1);
  assert.deepEqual(at({ part: 'billing', stage: 'plans', step: 1 }), [['a', 1, 0]]);
  // A new version of the map (the plans steps moved): worked out again from the start.
  const moved = stepMap([step('billing/plans/0', 'src/plans.ts', 1, 20), BILLING[2] as StepInfo]);
  syncStepTouches(store.db, moved, 2);
  assert.deepEqual(at({ part: 'billing', stage: 'plans', step: 0 }), [['a', 2, 0]]);
  assert.deepEqual(at({ part: 'billing', stage: 'plans', step: 1 }), []);
  // A log read again from the start: worked out again on the next look.
  store.transaction(() => store.clearLog('b', 'b'));
  syncStepTouches(store.db, moved, 2);
  assert.deepEqual(at({ part: 'billing', stage: 'checkout' }), [['a', 0, 1]]);
  store.close();
});

test('pastSession: when, who, what was asked, the files and steps it edited, failed commands, its problems', () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  session(store, 'a', 'codex');
  store.putEvents('a', [
    event('a', 1, { kind: 'prompt', text: 'Make yearly plans cheaper' }),
    event('a', 2, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(3, 1)] }),
    event('a', 3, { kind: 'run', cmd: 'npm test', exit: 1, outputTail: '1 failing' }),
    event('a', 4, { kind: 'run', cmd: 'npm run lint', exit: 0 }),
  ]);
  syncStepTouches(store.db, stepMap(BILLING), 1);
  const one = pastSession(store.db, 'a');
  assert.ok(one);
  assert.equal(one.agent, 'codex');
  assert.equal(one.request, 'Make yearly plans cheaper');
  assert.deepEqual(one.files, ['src/plans.ts']);
  assert.deepEqual(one.steps, ['billing/plans/0']);
  assert.deepEqual(one.failed, [{ cmd: 'npm test', exit: 1 }]);
  assert.ok(Array.isArray(one.problems));
  assert.equal(pastSession(store.db, 'nope'), undefined);
  store.close();
});

// --- the session a commit came from -------------------------------------------------------
const ENV = (() => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_AUTHOR_NAME: 'Ada',
    GIT_AUTHOR_EMAIL: 'ada@example.test',
    GIT_COMMITTER_NAME: 'Ada',
    GIT_COMMITTER_EMAIL: 'ada@example.test',
  };
})();
const git = (cwd: string, args: string[], at?: number) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: at
      ? {
          ...ENV,
          GIT_AUTHOR_DATE: `${Math.floor(at / 1000)} +0000`,
          GIT_COMMITTER_DATE: `${Math.floor(at / 1000)} +0000`,
        }
      : ENV,
  });
function repo() {
  const root = path.join(temp(), 'shop');
  fs.mkdirSync(root);
  git(root, ['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'plans.ts'), 'export const PRICE = 19;\n');
  fs.writeFileSync(path.join(root, 'README.md'), '# Shop\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Start'], T0);
  const commit = (at: number, message: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', message], at);
    return git(root, ['rev-parse', 'HEAD']).trim();
  };
  return { root, commit };
}
const timelineSession = (
  id: string,
  agent: string,
  start: number,
  end: number,
  edited: string[] = [],
  prompt = `Work ${id}`,
): TimelineSession => ({
  id,
  agent,
  title: `Work ${id}`,
  start,
  end,
  cwd: '',
  worktree: false,
  spans: [{ start, end }],
  prompts: [{ ts: start, text: prompt, log: ref }],
  messages: [],
  edited: edited.map((file) => ({ path: file, ts: start + M, log: ref })),
  snapshots: [],
});

test('commitSession: a Yamori-Session trailer, an agent trailer, time and paths; two sessions or none match nothing', async () => {
  const { root, commit } = repo();
  const s7 = timelineSession('s7', 'claude', T0 + 10 * M, T0 + 20 * M, [], 'Mention yearly plans in the README');
  const named = commit(T0 + 3 * 60 * M, 'Mention yearly plans\n\nYamori-Session: s7', {
    'README.md': '# Shop\n\nYearly plans.\n',
  });
  assert.deepEqual(await commitSession(root, named, [s7]), {
    sessionId: 's7',
    agent: 'claude',
    rule: 'snapshot',
    prompt: 'Mention yearly plans in the README',
  });
  const c1 = timelineSession('c1', 'claude', T0 + 4 * 60 * M, T0 + 5 * 60 * M);
  const trailer = commit(
    T0 + 5 * 60 * M + 10 * M,
    'Invoices\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
    { 'README.md': '# Shop\n\nInvoices.\n' },
  );
  assert.equal((await commitSession(root, trailer, [c1]))?.rule, 'trailer');
  const c2 = timelineSession('c2', 'claude', T0 + 4 * 60 * M + 30 * M, T0 + 5 * 60 * M + 5 * M);
  assert.equal(await commitSession(root, trailer, [c1, c2]), undefined, 'two sessions qualify: none');
  const x1 = timelineSession('x1', 'codex', T0 + 6 * 60 * M, T0 + 7 * 60 * M, ['src/plans.ts']);
  const paths = commit(T0 + 7 * 60 * M + 20 * M, 'Prices', { 'src/plans.ts': 'export const PRICE = 15;\n' });
  assert.deepEqual(await commitSession(root, paths, [x1]), {
    sessionId: 'x1',
    agent: 'codex',
    rule: 'time-paths',
    prompt: 'Work x1',
  });
  assert.equal(await commitSession(root, paths, []), undefined, 'no session read');
  assert.equal(await commitSession(root, 'not-a-sha', [x1]), undefined);
});

test('the link answers map/pastSessions and map/commitSession through the map channel', async () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  session(store, 'a');
  store.putEvents('a', [
    event('a', 1, { kind: 'prompt', text: 'Make yearly plans cheaper' }),
    event('a', 2, { kind: 'edit', file: 'src/plans.ts', hunks: [hunk(3, 1)] }),
  ]);
  const { root, commit } = repo();
  const sha = commit(T0 + 3 * 60 * M, 'Cheaper\n\nYamori-Session: s7', { 'src/plans.ts': 'export const PRICE = 9;\n' });
  const posted: { type: string; payload: Record<string, unknown> }[] = [];
  const last = (): any => posted[posted.length - 1]?.payload ?? {};
  const versions: any[] = [];
  const watch = {
    sessions: () => [],
    events: (id: string) => store.events(id, { limit: 1000 }),
    sentences: () => [],
    database: () => store.db,
    searchSessions: () => [],
    indexProgress: () => ({ done: 2, total: 5 }),
  };
  const link = agentLink({
    root,
    entry: () => ({ root: { fsPath: root } }),
    watch: watch as any,
    map: {
      agents: () => {},
      stepMap: () => stepMap(BILLING),
      mapRev: () => 3,
      sessionsPost: (_entry, type, payload) => posted.push({ type, payload }),
      agentVersions: (_entry, answer) => versions.push(answer),
    },
    deps: {
      makeTimeline: () => ({
        sessions: () => [timelineSession('s7', 'claude', T0, T0 + M, [], 'Make yearly plans cheaper')],
      }),
      openHistory: () => ({ wording: () => ({ get: () => undefined }) }) as any,
    },
  });
  await link.request({ type: 'map/pastSessions', req: 7, part: 'billing', stage: 'plans' });
  const past = posted.find((one) => one.type === 'pastSessions')?.payload as any;
  assert.equal(past.req, 7);
  assert.deepEqual(
    past.sessions.map((one: any) => [one.sessionId, one.request, one.files, one.edits]),
    [['a', 'Make yearly plans cheaper', ['src/plans.ts'], 1]],
  );
  await link.request({ type: 'map/pastSessions', req: 8, part: 'billing', stage: 'checkout' });
  assert.deepEqual(last().sessions, []);
  await link.request({ type: 'map/commitSession', req: 9, sha });
  assert.deepEqual(posted.at(-1), {
    type: 'commitSession',
    payload: {
      req: 9,
      sha,
      session: { sessionId: 's7', agent: 'claude', rule: 'snapshot', prompt: 'Make yearly plans cheaper' },
    },
  });
  await link.request({ type: 'map/commitSession', req: 10, sha: 'f'.repeat(40) });
  assert.deepEqual(last().session, null, 'unmatched: null');
  await link.request({ type: 'map/sessionIndex', req: 11 });
  assert.deepEqual(last(), { req: 11, done: 2, total: 5, enabled: true, cursor: last().cursor });
  // A session Yamori history has no snapshots of (here: no history kept): what its log said.
  await link.request({ type: 'agentView/versions', sessionId: 'a' });
  const fromLog = versions.at(-1);
  assert.equal(fromLog.sessionId, 'a');
  assert.equal(fromLog.error, undefined);
  assert.deepEqual(fromLog.past.prompts, ['Make yearly plans cheaper']);
  assert.deepEqual(fromLog.past.edits, [{ file: 'src/plans.ts', edits: 1, added: 1, removed: 0 }]);
  assert.deepEqual(fromLog.past.steps, [{ id: 'billing/plans/0', label: 'billing › plans · fn0' }]);
  await link.request({ type: 'agentView/versions', sessionId: 'nope' });
  assert.deepEqual(versions.at(-1), { sessionId: 'nope', error: 'No record of this session on this computer.' });
  link.stop(false);
  // With history kept: its versions when it has snapshots; the log's facts when it has none.
  const answers: any[] = [];
  const kept = agentLink({
    root,
    entry: () => ({ root: { fsPath: root } }),
    watch: watch as any,
    history: { wording: () => ({ get: () => undefined }) } as any,
    map: {
      agents: () => {},
      stepMap: () => stepMap(BILLING),
      mapRev: () => 3,
      agentVersions: (_entry, answer) => answers.push(answer),
    },
    deps: {
      historyRequest: async (value: any) =>
        value.sessionId === 'snap'
          ? { sessionId: 'snap', versions: [{ id: 'v1' }] }
          : { sessionId: value.sessionId, error: 'Yamori history has no snapshots of this session.' },
    },
  });
  await kept.request({ type: 'agentView/versions', sessionId: 'snap' });
  assert.deepEqual(answers.at(-1), { sessionId: 'snap', versions: [{ id: 'v1' }] });
  await kept.request({ type: 'agentView/versions', sessionId: 'a' });
  assert.deepEqual(answers.at(-1).past.prompts, ['Make yearly plans cheaper']);
  await kept.request({ type: 'agentView/versions', sessionId: 'nope' });
  assert.deepEqual(answers.at(-1), { sessionId: 'nope', error: 'Yamori history has no snapshots of this session.' });
  kept.stop(false);
  store.close();
});

test('a session is searched for problems once, until its log says more; a list that only counts them can take a count from a moment ago', () => {
  const base = temp();
  const store = new AgentStore(base, path.join(base, 'yamori.db'));
  session(store, 'long');
  const events = [
    event('long', 1, { kind: 'prompt', text: 'Fix the build' }),
    event('long', 2, { kind: 'run', cmd: 'npm test', exit: 1, isTest: true, outputTail: '# pass 3\n# fail 1' }),
  ];
  store.putEvents('long', events);
  let reads = 0;
  const read = () => {
    reads++;
    return store.events('long', { limit: 100 });
  };
  const first = pastSession(store.db, 'long', { events: read });
  assert.equal(first?.problems.length, 1);
  assert.deepEqual(pastSession(store.db, 'long', { events: read }), first);
  assert.equal(reads, 1);
  store.putEvents('long', [
    event('long', 3, { kind: 'run', cmd: 'npm test', exit: 0, isTest: true, outputTail: '# pass 4\n# fail 0' }),
  ]);
  assert.equal(problemsKnown(store.db, 'long'), false);
  assert.equal(problemsKnown(store.db, 'long', 60_000), true);
  assert.equal(pastSession(store.db, 'long', { events: read, within: 60_000 })?.problems.length, 1);
  assert.equal(reads, 1);
  assert.deepEqual(pastSession(store.db, 'long', { events: read })?.problems, []);
  assert.equal(reads, 2);
  store.close();
});
