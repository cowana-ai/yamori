// A plan from an agent's plan mode, reviewed as a commit is (problems/plan-review.ts): what you
// asked, what the plan decided on its own and why the agent says so, from the plan's session
// log. The model only lists; code keeps an item when its plan line is in the plan and its quote
// in the agent's own words. Example data only (Ledgerly), temp folders and a temp home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  type PlanSession,
  parsePlanReview,
  planHash,
  planSession,
  readPlanSaid,
  reviewPlan,
} from '../src/problems/plan-review.ts';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-plan-review-')));
const PLAN = [
  '## Plan',
  '',
  '1. In `refunds/planner.py`, refuse refunds requested more than 30 days after payment.',
  '2. Show "Refund window closed" to the customer when it is refused.',
  '3. Add a test for a 31-day-old payment.',
].join('\n');
const lines = (...records: object[]) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

test("the plan's session from a Claude Code log: your requests since the last plan, and its thinking and words on the way", () => {
  const dir = temp();
  const file = path.join(dir, 'c1.jsonl');
  fs.writeFileSync(
    file,
    lines(
      { type: 'user', message: { content: 'Make an old plan.' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: 'Old plan.' } }] },
      },
      { type: 'user', message: { content: 'Add a refund window to Ledgerly.' } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'file contents' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'thinking',
              thinking: 'The request has no length. I will assume 30 days, the usual card dispute window.',
            },
            { type: 'thinking', thinking: '' },
            { type: 'text', text: 'I read the refund planner. Customers should see why a refund was refused.' },
            { type: 'tool_use', name: 'ExitPlanMode', input: { plan: PLAN } },
          ],
        },
      },
    ),
  );
  const session = planSession(file, 'claude', planHash(PLAN));
  assert.deepEqual(
    session?.requests,
    ['Add a refund window to Ledgerly.'],
    'since the plan before it; a tool result is no request',
  );
  assert.deepEqual(session?.reasoning, [
    'The request has no length. I will assume 30 days, the usual card dispute window.',
    'I read the refund planner. Customers should see why a refund was refused.',
  ]);
  assert.equal(session?.plan, PLAN);
  assert.equal(planSession(file, 'claude', 'nope'), undefined, 'a plan not in the log');
});

test("the plan's session from a Codex log: your message, its reasoning summaries and words, and the proposed plan", () => {
  const dir = temp();
  const file = path.join(dir, 'x1.jsonl');
  fs.writeFileSync(
    file,
    lines(
      { type: 'session_meta', payload: { cwd: dir } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'Add a refund window to Ledgerly.' } },
      {
        type: 'response_item',
        payload: {
          type: 'reasoning',
          summary: [{ type: 'summary_text', text: 'Thirty days matches the card rules.' }],
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: `<proposed_plan>\n${PLAN}\n</proposed_plan>` }],
        },
      },
    ),
  );
  const session = planSession(file, 'codex', planHash(PLAN));
  assert.deepEqual(session?.requests, ['Add a refund window to Ledgerly.']);
  assert.deepEqual(session?.reasoning, ['Thirty days matches the card rules.']);
  assert.equal(session?.plan, PLAN);
});

test("the plan's session from a Grok log: your message, its thoughts and words, and plan.md once it calls exit_plan_mode", () => {
  const dir = temp();
  const file = path.join(dir, 'updates.jsonl');
  const update = (value: object) => ({
    timestamp: 1,
    timestamp_us: 1e6,
    method: 'session/update',
    params: { sessionId: 'g1', update: value },
  });
  fs.writeFileSync(
    file,
    lines(
      update({
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'Add a refund window to Ledgerly.' },
      }),
      update({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Thirty days matches the card rules.' },
      }),
      update({ sessionUpdate: 'tool_call', toolCallId: 'p', title: 'exit_plan_mode', rawInput: {} }),
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'p', rawInput: { variant: 'ExitPlanMode' } }),
    ),
  );
  fs.writeFileSync(path.join(dir, 'plan.md'), `${PLAN}\n`);
  const session = planSession(file, 'grok', planHash(PLAN));
  assert.deepEqual(session?.requests, ['Add a refund window to Ledgerly.']);
  assert.deepEqual(session?.reasoning, ['Thirty days matches the card rules.']);
  assert.equal(session?.plan, PLAN);
});

test("the plan's session from an Antigravity transcript: the words in USER_REQUEST, its thinking, and the plan it wrote for review", () => {
  const dir = temp();
  const file = path.join(dir, 'transcript_full.jsonl');
  fs.writeFileSync(
    file,
    lines(
      {
        step_index: 0,
        type: 'USER_INPUT',
        content:
          '<USER_REQUEST>\nAdd a refund window to Ledgerly.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnoon\n</ADDITIONAL_METADATA>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        thinking: 'Thirty days matches the card rules.',
        tool_calls: [{ name: 'read_file', args: { Path: '/r/refunds/planner.py' } }],
      },
      { step_index: 2, type: 'GENERIC', content: 'file text' },
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'write_file',
            args: {
              Path: '/h/.gemini/antigravity/brain/c1/implementation_plan.md',
              Content: `${PLAN}\n`,
              ArtifactMetadata: { RequestFeedback: true },
            },
          },
        ],
      },
    ),
  );
  const session = planSession(file, 'antigravity', planHash(PLAN));
  assert.deepEqual(session?.requests, ['Add a refund window to Ledgerly.']);
  assert.deepEqual(session?.reasoning, ['Thirty days matches the card rules.']);
  assert.equal(session?.plan, PLAN);
});

const SESSION: PlanSession = {
  requests: ['Add a refund window to Ledgerly.'],
  reasoning: [
    'I will assume 30 days, the usual card dispute window.',
    'Customers should see why a refund was refused.',
  ],
  plan: PLAN,
};

test("the model's list is checked: a plan line must be in the plan, a quote in the agent's own words", () => {
  const reply = JSON.stringify({
    decided: [
      {
        behaviour: 'Refunds asked for more than 30 days after payment are refused',
        asked: 'You asked for a refund window',
        line: 'In `refunds/planner.py`, refuse refunds requested more than 30 days after payment.',
        quote: 'I will assume 30 days, the usual card dispute window.',
      },
      {
        behaviour: 'Customers see a message when a refund is refused',
        asked: '',
        line: '2. Show "Refund window closed" to the customer when it is refused.',
        quote: 'An invented reason the agent never gave.',
      },
      {
        behaviour: 'Refunds are emailed to the finance team',
        asked: '',
        line: 'Email finance about each refund.',
        quote: '',
      },
    ],
    reasons: [
      {
        line: 'Show "Refund window closed" to the customer when it is refused.',
        quote: 'Customers should see why a refund was refused.',
      },
      { line: 'Add a test for a 31-day-old payment.', quote: 'Tests keep it honest.' },
    ],
  });
  const { decided, reasons } = parsePlanReview(reply, SESSION);
  assert.deepEqual(
    decided.map((item) => [item.behaviour, item.asked, item.quote]),
    [
      [
        'Refunds asked for more than 30 days after payment are refused.',
        'You asked for a refund window.',
        'I will assume 30 days, the usual card dispute window.',
      ],
      ['Customers see a message when a refund is refused.', '', ''],
    ],
    'a line not in the plan is dropped; a quote the agent never said is emptied',
  );
  assert.deepEqual(reasons, [
    {
      line: 'Show "Refund window closed" to the customer when it is refused.',
      quote: 'Customers should see why a refund was refused.',
    },
  ]);
  assert.deepEqual(parsePlanReview('not json', SESSION), { decided: [], reasons: [] });
  // A reason already shown with a decision is not said twice; a quote ending in a stop gets no second one.
  const twice = parsePlanReview(
    JSON.stringify({
      decided: [
        {
          behaviour: 'Customers see "Refund window closed."',
          asked: '',
          line: 'Show "Refund window closed" to the customer when it is refused.',
          quote: 'Customers should see why a refund was refused.',
        },
      ],
      reasons: [
        {
          line: 'Show "Refund window closed" to the customer when it is refused.',
          quote: 'Customers should see why a refund was refused.',
        },
      ],
    }),
    SESSION,
  );
  assert.equal(twice.decided[0]?.behaviour, 'Customers see "Refund window closed."');
  assert.deepEqual(twice.reasons, []);
  // A plan line reads without its list number or Markdown marks; a reason that is part of a shown quote is dropped too.
  const tidy = parsePlanReview(
    JSON.stringify({
      decided: [
        {
          behaviour: 'Late refunds are refused',
          asked: '',
          line: '1. In `refunds/planner.py`, refuse refunds requested more than 30 days after payment.',
          quote: 'I will assume 30 days, the usual card dispute window.',
        },
      ],
      reasons: [
        {
          line: '1. In `refunds/planner.py`, refuse refunds requested more than 30 days after payment.',
          quote: 'the usual card dispute window',
        },
      ],
    }),
    SESSION,
  );
  assert.equal(
    tidy.decided[0]?.line,
    'In refunds/planner.py, refuse refunds requested more than 30 days after payment.',
  );
  assert.deepEqual(tidy.reasons, []);
});

test('with no model, its own "I\'ll assume …" words stand alone', () => {
  assert.deepEqual(readPlanSaid(SESSION), ['I will assume 30 days, the usual card dispute window.']);
});

test('a review is asked once per plan and kept outside the repo; with no model it is read again next time', async () => {
  const dir = temp();
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  const home = path.join(dir, 'home');
  const file = path.join(dir, 'c1.jsonl');
  fs.writeFileSync(
    file,
    lines(
      { type: 'user', message: { content: 'Add a refund window to Ledgerly.' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: SESSION.reasoning[0] },
            { type: 'tool_use', name: 'ExitPlanMode', input: { plan: PLAN } },
          ],
        },
      },
    ),
  );
  const native = { agent: 'claude' as const, hash: planHash(PLAN), file };
  const offline = await reviewPlan({ root, native, home, ask: async () => Promise.reject(new Error('no AI CLI')) });
  assert.deepEqual(offline, {
    asked: 'Add a refund window to Ledgerly.',
    decided: [],
    reasons: [],
    said: [SESSION.reasoning[0]],
    model: false,
  });
  let asks = 0;
  const ask = async () => {
    asks++;
    return JSON.stringify({ decided: [], reasons: [] });
  };
  assert.equal((await reviewPlan({ root, native, home, ask }))?.model, true);
  await reviewPlan({ root, native, home, ask });
  assert.equal(asks, 1, 'asked once');
  assert.ok(!fs.existsSync(path.join(root, '.yamori')), 'nothing in the repo');
});

test("a plan from Grok's or Antigravity's plan mode keeps its agent when it is saved", async () => {
  const { normalizePlan } = await import('../src/project/plan.ts');
  for (const agent of ['grok', 'antigravity', 'codex', 'claude', 'other'])
    assert.equal(
      normalizePlan({ goal: 'g', steps: [], origin: 'native', native: { agent, hash: 'h', at: 1 } }, { files: {} }).plan
        .native?.agent,
      agent === 'other' ? 'claude' : agent,
    );
});

test('a plan keeps where it came from and its review when it is normalized again (edits, saves)', async () => {
  const { normalizePlan } = await import('../src/project/plan.ts');
  const graph = { files: { 'refunds/planner.py': { lines: 40, defs: [] } } };
  const review = {
    asked: 'Add a refund window.',
    model: true,
    said: [],
    decided: [
      { behaviour: 'Late refunds are refused.', asked: '', line: 'Refuse late refunds.', quote: '', extra: 'dropped' },
    ],
    reasons: [],
  };
  const raw = {
    goal: 'Add a refund window',
    origin: 'native',
    native: { agent: 'claude', hash: 'abc123', at: 1, file: '/Users/dev/.claude/projects/ledgerly/c1.jsonl' },
    review,
    steps: [
      {
        file: 'refunds/planner.py',
        startLine: 3,
        endLine: 9,
        title: 'Refuse late refunds',
        change: 'Refuse after 30 days.',
      },
    ],
  };
  const { plan } = normalizePlan(raw, graph) as { plan: any };
  assert.equal(plan.native.file, '/Users/dev/.claude/projects/ledgerly/c1.jsonl');
  assert.deepEqual(plan.review.decided, [
    { behaviour: 'Late refunds are refused.', asked: '', line: 'Refuse late refunds.', quote: '' },
  ]);
  const again = (normalizePlan(plan, graph) as { plan: any }).plan;
  assert.deepEqual([again.native.file, again.review.asked], [plan.native.file, 'Add a refund window.']);
  // Who listed its steps and what it changes off the map (project/plan-steps.ts) stay too.
  const listed = (
    normalizePlan(
      { ...raw, native: { ...raw.native, steps: 'model' }, unmapped: ['prompts/refund.md: Mention the window', ''] },
      graph,
    ) as { plan: any }
  ).plan;
  const kept = (normalizePlan(listed, graph) as { plan: any }).plan;
  assert.deepEqual([kept.native.steps, kept.unmapped], ['model', ['prompts/refund.md: Mention the window']]);
  assert.equal(
    (normalizePlan({ ...raw, native: { ...raw.native, steps: 'guess' } }, graph) as { plan: any }).plan.native.steps,
    undefined,
  );
  const relative = (normalizePlan({ ...raw, native: { ...raw.native, file: 'c1.jsonl' } }, graph) as { plan: any })
    .plan;
  assert.equal(relative.native.file, undefined, 'only an absolute path');
});
