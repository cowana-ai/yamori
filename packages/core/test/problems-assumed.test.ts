// What an agent decided on its own (src/problems/assumptions.ts), on a temp Ledgerly repo with
// scripted sessions (example data): the model is asked once per finished session (never a live
// one), its answer is cached outside the repo and checked against the diff; with no model the
// agent's own "I'll assume …" stands; the panel says the behaviour, not the file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { assumptionsTask, parseAssumptions } from '../src/problems/assumptions.ts';
import { messageFor, screenProblems } from '../src/problems/screen.ts';
import { AgentRules } from '../src/rules/files.ts';

const T0 = Date.parse('2026-12-06T09:00:00Z'),
  M = 60_000;
type Step = Partial<AgentEvent> & { kind: AgentEvent['kind'] };
const script = (id: string, steps: Step[]): AgentEvent[] =>
  steps.map(
    (step, n) =>
      ({
        id: `${id}:${n + 1}`,
        sessionId: id,
        seq: n + 1,
        ts: T0 + n * M,
        agent: 'claude',
        logRef: { file: `${id}.jsonl`, line: n + 1 },
        ...step,
      }) as AgentEvent,
  );
const YEARLY = script('c1', [
  { kind: 'prompt', text: 'Add a yearly plan for Pro and Team, 20% off monthly.' },
  { kind: 'claim', text: "Legacy Starter isn't covered by the request. I'll assume it should be eligible too." },
  {
    kind: 'edit',
    file: 'src/billing/plans.ts',
    op: 'patch',
    hunks: [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        removed: ["export const YEARLY = ['pro', 'team'];"],
        added: ["export const YEARLY = ['pro', 'team', 'starter'];"],
      },
    ],
  },
  { kind: 'run', cmd: 'npm test', exit: 0, isTest: true, outputTail: '# pass 40\n# fail 0' },
  { kind: 'claim', text: 'Yearly plans are in; all tests pass.', flags: ['tests_pass'] },
  { kind: 'note', text: 'turn complete' },
]);
const ANSWER = JSON.stringify({
  assumptions: [
    {
      behaviour: 'Starter customers can now pay yearly',
      asked: 'You asked for Pro and Team',
      line: "+export const YEARLY = ['pro', 'team', 'starter'];",
      quote: "I'll assume it should be eligible too.",
    },
    { behaviour: 'Invoices now round up.', asked: '', line: 'not a line of the diff', quote: '' },
  ],
});

function world(state = 'done') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-assumed-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const home = path.join(dir, 'home');
  const watch = {
    sessions: () => [
      { id: 'c1', agent: 'claude', state, eventCount: YEARLY.length, lastEventAt: YEARLY.at(-1)?.ts ?? 0 },
    ],
    events: () => YEARLY,
  };
  return {
    ctx: {
      root,
      home,
      watch,
      rules: new AgentRules(root, { home, trusted: () => true }),
      now: () => T0 + 30 * M,
      reach: {},
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('the task asks for behaviour, not files; the answer is parsed into whole sentences, an item with no line dropped', () => {
  const task = assumptionsTask({
    requests: ['Add a yearly plan for Pro and Team.'],
    said: ["I'll assume it should be eligible too."],
    changes: [
      { file: 'src/billing/plans.ts', added: ["export const YEARLY = ['pro', 'team', 'starter'];"], removed: [] },
    ],
  });
  assert.match(task.prompt, /ONLY list the behaviour it decided on its own/);
  assert.match(task.prompt, /No file names, function names or code/);
  assert.match(task.prompt, /FILE src\/billing\/plans\.ts\n\+ export const YEARLY/);
  assert.deepEqual(parseAssumptions(ANSWER)[0], {
    behaviour: 'Starter customers can now pay yearly.',
    asked: 'You asked for Pro and Team.',
    line: "export const YEARLY = ['pro', 'team', 'starter'];",
    quote: "I'll assume it should be eligible too.",
  });
  assert.deepEqual(parseAssumptions('{"assumptions":[{"behaviour":"x","asked":"","line":"","quote":""}]}'), []);
  assert.deepEqual(parseAssumptions('nope'), []);
});

test('a finished session: the model is asked once, the answer is checked and cached; the panel says the behaviour and what you asked; the message asks to undo it', async () => {
  const w = world();
  try {
    let asked = 0;
    let done: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      done = resolve;
    });
    const ctx = {
      ...w.ctx,
      model: async () => {
        asked++;
        return ANSWER;
      },
      changed: () => done(),
    };
    // Before the answer: the agent's own words (code), not a file.
    const first = await screenProblems(ctx);
    assert.match(
      first.find((item) => item.kind === 'assumed')?.sentence ?? '',
      /^Claude Code decided something your request didn’t say: “/,
    );
    await answered;
    const after = await screenProblems(ctx);
    const item = after.find((problem) => problem.kind === 'assumed');
    assert.equal(item?.sentence, 'Starter customers can now pay yearly. You asked for Pro and Team.');
    assert.equal(after.filter((problem) => problem.kind === 'assumed').length, 1, 'the dropped item is not shown');
    assert.equal(
      item?.message,
      'I didn’t ask for this: starter customers can now pay yearly. Undo that part and keep only what I asked for. When my request doesn’t say, ask me before you decide.',
    );
    await screenProblems(ctx);
    assert.equal(asked, 1, 'asked once');
    // A fresh reader on the same home: cached, not asked again.
    await screenProblems({
      ...w.ctx,
      model: async () => {
        asked++;
        return ANSWER;
      },
    });
    assert.equal(asked, 1);
    assert.doesNotMatch(item?.sentence ?? '', /plans\.ts|Billing \(/, 'the behaviour, not the file');
  } finally {
    w.cleanup();
  }
});

test('a live session is not asked about until it is quiet; with no model the code readings stand', async () => {
  const w = world('live');
  try {
    let asked = 0;
    await screenProblems({
      ...w.ctx,
      now: () => YEARLY.at(-1)!.ts + 10_000,
      model: async () => {
        asked++;
        return ANSWER;
      },
    });
    assert.equal(asked, 0, 'still working');
    const plain = await screenProblems(w.ctx);
    assert.equal(plain.filter((problem) => problem.kind === 'assumed').length, 1);
    assert.equal(
      messageFor({ kind: 'assumed', facts: { setting: 'SESSION_TTL_DAYS', from: '30', to: '7' } }),
      'You changed SESSION_TTL_DAYS from 30 to 7, which I didn’t ask for. Put it back to 30, run the tests, and show me the output.',
    );
  } finally {
    w.cleanup();
  }
});

test('a session listed twice (its log and a resumed one) gives each problem once', async () => {
  const w = world();
  try {
    const twice = { ...w.ctx.watch, sessions: () => [...w.ctx.watch.sessions(), ...w.ctx.watch.sessions()] };
    const items = await screenProblems({ ...w.ctx, watch: twice });
    assert.ok(items.length > 0);
    assert.equal(new Set(items.map((item) => item.id)).size, items.length);
  } finally {
    w.cleanup();
  }
});

test('Keep it: a decision you agree with stays, is one line for a day, is never raised again, and Undo brings it back', async () => {
  const w = world();
  try {
    const { problemRequest } = await import('../src/problems/screen.ts');
    const [item] = (await screenProblems(w.ctx)).filter((problem) => problem.kind === 'assumed');
    assert.ok(item);
    let asked = 0;
    const withAgent = { ...w.ctx, localAgent: true, enrich: () => asked++ };
    assert.deepEqual(await problemRequest({ type: 'agentView/problemKeep', id: item?.id }, withAgent), { ok: true });
    const kept = (await screenProblems(withAgent)).find((problem) => problem.id === item?.id);
    assert.ok(kept?.kept, 'one line for now');
    assert.equal(kept?.suggestion, undefined);
    // It waits in the local agent's backlog, which is asked to take it.
    const { KeptBacklog } = await import('../src/problems/backlog.ts');
    const waiting = new KeptBacklog(w.ctx.root, { home: w.ctx.home }).waiting();
    assert.deepEqual(
      waiting.map((entry) => [entry.id, entry.behaviour, entry.file]),
      [
        [
          item?.id,
          "Legacy Starter isn't covered by the request. I'll assume it should be eligible too.",
          'src/billing/plans.ts',
        ],
      ],
    );
    assert.ok(asked >= 1, 'the local agent is asked');
    assert.equal(kept?.keptLine, 'Yamori’s local agent will add it to the map’s description.');
    const later = await screenProblems({ ...w.ctx, now: () => T0 + 30 * M + 25 * 3600_000 });
    assert.equal(
      later.find((problem) => problem.id === item?.id),
      undefined,
      'not raised again',
    );
    await problemRequest({ type: 'agentView/problemUnkeep', id: item?.id }, w.ctx);
    assert.equal(
      new KeptBacklog(w.ctx.root, { home: w.ctx.home }).get(item?.id ?? ''),
      undefined,
      'Undo: out of the backlog',
    );
    assert.equal(
      (await screenProblems(w.ctx)).find((problem) => problem.id === item?.id)?.kept,
      undefined,
      'back on the list',
    );
    // Kept before the backlog existed (remembered, not in it): it joins on the next look.
    const { ProblemMemory } = await import('../src/problems/memory.ts');
    new ProblemMemory(w.ctx.root, { home: w.ctx.home }).keep(item?.id ?? '');
    await screenProblems(w.ctx);
    assert.equal(new KeptBacklog(w.ctx.root, { home: w.ctx.home }).get(item?.id ?? '')?.state, 'waiting');
  } finally {
    w.cleanup();
  }
});
