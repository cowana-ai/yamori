// An agent's own task list and written plan, read from its log (agentwatch/session-plan.ts): each
// agent's way of keeping it, when a step was done, and a log that says nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sessionPlan } from '../src/agentwatch/session-plan.ts';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-plan-')));
const T = Date.parse('2026-12-01T09:00:00Z');
const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString();
const log = (folder: string, name: string, rows: object[]) => {
  const file = path.join(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  return file;
};
const use = (minutes: number, name: string, input: object) => ({
  type: 'assistant',
  timestamp: at(minutes),
  message: { content: [{ type: 'tool_use', id: `t${minutes}`, name, input }] },
});
const said = (plan: ReturnType<typeof sessionPlan>) =>
  plan?.steps.map((step) => [step.text, step.status, step.at ? (step.at - T) / 60_000 : undefined]);

test('Claude Code: a list written whole each time, a host’s list with advance, done and start, tasks made one by one, and its written plan', () => {
  const folder = temp();
  try {
    const todo = (...rows: [string, string][]) => ({
      todos: rows.map(([content, status]) => ({ content, status, activeForm: content })),
    });
    const whole = log(folder, 'whole.jsonl', [
      use(1, 'ExitPlanMode', { plan: '# Student price\n\n1. Change src/price.ts' }),
      use(
        2,
        'TodoWrite',
        todo(['Read the price code', 'in_progress'], ['Add the student rate', 'pending'], ['Run the tests', 'pending']),
      ),
      use(
        5,
        'TodoWrite',
        todo(
          ['Read the price code', 'completed'],
          ['Add the student rate', 'in_progress'],
          ['Run the tests', 'pending'],
        ),
      ),
      { type: 'user', timestamp: at(6), message: { content: 'TodoWrite is only a word here' } },
      use(
        9,
        'TodoWrite',
        todo(
          ['Read the price code', 'completed'],
          ['Add the student rate', 'completed'],
          ['Run the tests', 'in_progress'],
        ),
      ),
    ]);
    const plan = sessionPlan('claude', whole);
    assert.deepEqual(said(plan), [
      ['Read the price code', 'done', 5],
      ['Add the student rate', 'done', 9],
      ['Run the tests', 'now', undefined],
    ]);
    assert.equal(plan?.at, T + 9 * 60_000);
    assert.match(plan?.text ?? '', /^# Student price/);

    const item = (content: string, status: string) => ({ content, status });
    const host = log(folder, 'host.jsonl', [
      use(1, 'mcp__host__update_plan', { advance: true }),
      use(2, 'mcp__host__update_plan', {
        items: [
          item('Look', 'in_progress'),
          item('Build', 'pending'),
          item('Test', 'pending'),
          item('Report', 'pending'),
        ],
      }),
      use(4, 'mcp__host__update_plan', { advance: true }),
      use(7, 'mcp__host__update_plan', { done: [2], start: 4 }),
    ]);
    assert.deepEqual(said(sessionPlan('claude', host)), [
      ['Look', 'done', 4],
      ['Build', 'done', 7],
      ['Test', 'left', undefined],
      ['Report', 'now', undefined],
    ]);

    const tasks = log(folder, 'tasks.jsonl', [
      use(1, 'TaskCreate', { subject: 'Find the bug' }),
      use(1, 'TaskCreate', { subject: 'Fix it' }),
      use(1, 'TaskCreate', { subject: 'Never mind this one' }),
      use(3, 'TaskUpdate', { taskId: '1', status: 'completed' }),
      use(3, 'TaskUpdate', { taskId: '2', status: 'in_progress' }),
      use(4, 'TaskUpdate', { taskId: '3', status: 'deleted' }),
    ]);
    assert.deepEqual(said(sessionPlan('claude', tasks)), [
      ['Find the bug', 'done', 3],
      ['Fix it', 'now', undefined],
    ]);

    // A log with neither, one that is not there, and one read again only when it changed.
    const quiet = log(folder, 'quiet.jsonl', [
      { type: 'assistant', timestamp: at(1), message: { content: [{ type: 'text', text: 'A plan? No.' }] } },
    ]);
    assert.equal(sessionPlan('claude', quiet), undefined);
    assert.equal(sessionPlan('claude', path.join(folder, 'gone.jsonl')), undefined);
    assert.equal(sessionPlan('claude', undefined), undefined);
    assert.equal(sessionPlan('claude', whole), plan, 'the same answer for the same log');
    fs.appendFileSync(whole, `${JSON.stringify(use(12, 'TodoWrite', todo(['Run the tests', 'completed'])))}\n`);
    assert.deepEqual(said(sessionPlan('claude', whole)), [['Run the tests', 'done', 12]]);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('Codex, Grok and Antigravity keep theirs in their own ways', () => {
  const folder = temp();
  try {
    const codex = log(folder, 'rollout.jsonl', [
      {
        timestamp: at(1),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ text: 'Here:\n<proposed_plan>\nMove the retry into the mail step\n</proposed_plan>' }],
        },
      },
      {
        timestamp: at(2),
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'update_plan',
          arguments: JSON.stringify({
            plan: [
              { step: 'Move the retry', status: 'completed' },
              { step: 'Test it', status: 'in_progress' },
            ],
          }),
        },
      },
    ]);
    const first = sessionPlan('codex', codex);
    assert.deepEqual(said(first), [
      ['Move the retry', 'done', 2],
      ['Test it', 'now', undefined],
    ]);
    assert.equal(first?.text, 'Move the retry into the mail step');

    const grok = log(folder, 'grok/updates.jsonl', [
      {
        timestamp: T / 1000 + 60,
        params: {
          sessionId: 's',
          update: {
            sessionUpdate: 'plan',
            entries: [
              { content: 'Brief the workers', status: 'completed', priority: 'high' },
              { content: 'Review them', status: 'pending', priority: 'high' },
            ],
          },
        },
      },
      {
        timestamp: T / 1000 + 120,
        params: {
          sessionId: 's',
          update: {
            sessionUpdate: 'tool_call',
            rawInput: {
              todos: [
                { content: 'Brief the workers', status: 'completed' },
                { content: 'Review them', status: 'in_progress' },
              ],
            },
          },
        },
      },
    ]);
    fs.writeFileSync(path.join(folder, 'grok', 'plan.md'), '# Two workers\n');
    const second = sessionPlan('grok', grok);
    assert.deepEqual(said(second), [
      ['Brief the workers', 'done', 1],
      ['Review them', 'now', undefined],
    ]);
    assert.equal(second?.text, '# Two workers');

    const brain = path.join(folder, 'brain', 'abc', '.system_generated', 'logs', 'transcript_full.jsonl');
    log(folder, path.relative(folder, brain), [{}]);
    fs.writeFileSync(
      path.join(folder, 'brain', 'abc', 'task.md'),
      '# Task\n- [x] Read the queue\n- [/] Sort urgent first\n- [ ] Add a test\nNot a step\n',
    );
    assert.deepEqual(
      sessionPlan('antigravity', brain)?.steps.map((step) => [step.text, step.status]),
      [
        ['Read the queue', 'done'],
        ['Sort urgent first', 'now'],
        ['Add a test', 'left'],
      ],
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
