// A plan from an agent's plan mode turned into steps on the map by a cheap model
// (project/plan-steps.ts): one step per file the plan changes. The model only picks; code keeps a
// file the plan names, finds its lines on the map, and lists the rest as not on the map. Example
// data only (Ledgerly), temp homes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  filesFor,
  namesIn,
  parsePlanSteps,
  placeSteps,
  planStepsTask,
  readPlanSteps,
} from '../src/project/plan-steps.ts';

const graph = {
  files: {
    'billing/api/src/config/settings.py': { lines: 80, defs: [{ name: 'Settings', start: 10, end: 60 }] },
    'refunds/api/src/config/settings.py': { lines: 70, defs: [] },
    'refunds/api/src/workflows/refund.py': {
      lines: 200,
      defs: [
        { name: 'RefundFlow', start: 5, end: 150 },
        { name: 'check', start: 40, end: 70 },
        { name: 'check', start: 160, end: 190 },
      ],
    },
    'refunds/api/src/nodes/notify.py': { lines: 50, defs: [] },
    'packages/contracts/src/ledgerly/paths.py': { lines: 30, defs: [{ name: 'REPO_DIR', start: 3, end: 3 }] },
    'docs/refunds.md': { lines: 40, defs: [] },
  },
};

const PLAN = `# Refund window

## Context
Refunds have no time limit. Like \`paths.py\` finds REPO_DIR, the window comes from one place.

## Changes
- Each service reads the window: \`billing/.../config/settings.py:22\` and \`refunds/…/config/settings.py\`.
- \`workflows/refund.py:45\` refuses a late refund; \`nodes/notify.py\` tells the customer.
- New \`packages/contracts/src/ledgerly/window.py\` with \`refund_window()\`, tested in packages/contracts/tests.
- Update the prompt in \`agents/refund.md\`.
- \`docs/refunds.md\`: no change needed.

## Where it goes
A new branch \`feat/refund-window\`. Check with \`refund.py\` e.g. once.
`;

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-plan-steps-')));

test('names in a plan mean the map files they can: a whole path, its end, or across a "…" or "..." gap', () => {
  const names = namesIn(PLAN, graph);
  assert.ok(names.includes('billing/.../config/settings.py'));
  assert.ok(names.includes('refunds/…/config/settings.py'));
  assert.ok(names.includes('agents/refund.md'));
  assert.ok(!names.some((name) => /^e\.g/.test(name)), '"e.g." is not a file');
  assert.deepEqual(filesFor('billing/.../config/settings.py', graph), ['billing/api/src/config/settings.py']);
  assert.deepEqual(filesFor('refunds/…/config/settings.py', graph), ['refunds/api/src/config/settings.py']);
  assert.deepEqual(filesFor('workflows/refund.py', graph), ['refunds/api/src/workflows/refund.py']);
  assert.deepEqual(filesFor('./docs/refunds.md', graph), ['docs/refunds.md']);
  assert.equal(filesFor('config/settings.py', graph).length, 2, 'two services: the model picks');
  assert.deepEqual(filesFor('agents/refund.md', graph), []);
});

test("the model's task lists each name in the plan with the map's files it can mean, and the plan", () => {
  const { prompt, schema } = planStepsTask(PLAN, graph);
  assert.match(prompt, /billing\/\.\.\.\/config\/settings\.py → billing\/api\/src\/config\/settings\.py/);
  assert.match(prompt, /config\/settings\.py|settings\.py/);
  assert.match(prompt, /agents\/refund\.md → not on the map/);
  assert.match(prompt, /only as an example, a pattern to copy or background/);
  assert.match(prompt, /THE PLAN:\n# Refund window/);
  assert.equal(schema.properties.steps.maxItems, 30);
});

test("the model's answer: each step on its file's lines, new files, files left alone, and the rest not on the map", () => {
  const answer = JSON.stringify({
    steps: [
      {
        file: 'billing/api/src/config/settings.py',
        kind: 'change',
        title: 'Read the refund window',
        change: 'Add refund_window_days.',
        symbol: '',
        line: 22,
      },
      {
        file: 'refunds/api/src/config/settings.py',
        kind: 'change',
        title: 'Read the refund window',
        change: 'Add refund_window_days.',
        symbol: '',
        line: 0,
      },
      {
        file: 'refunds/api/src/workflows/refund.py',
        kind: 'change',
        title: 'Refuse late refunds',
        change: 'Refuse after the window.',
        symbol: 'check',
        line: 45,
      },
      {
        file: 'nodes/notify.py',
        kind: 'change',
        title: 'Tell the customer why',
        change: 'Say the window closed.',
        symbol: 'RefundFlow.check',
        line: 0,
      },
      {
        file: 'packages/contracts/src/ledgerly/window.py',
        kind: 'new',
        title: 'Keep the window in one place',
        change: 'refund_window().',
        symbol: 'refund_window',
        line: 0,
      },
      {
        file: 'agents/refund.md',
        kind: 'change',
        title: 'Mention the window',
        change: 'Update the prompt.',
        symbol: '',
        line: 0,
      },
      // A folder is not a new file.
      {
        file: 'packages/contracts/tests',
        kind: 'new',
        title: 'Test the window',
        change: 'Missing and set.',
        symbol: '',
        line: 0,
      },
      {
        file: 'docs/refunds.md',
        kind: 'leave',
        title: 'Leave the docs',
        change: 'No change needed.',
        symbol: '',
        line: 0,
      },
      // Not in the plan at all: dropped.
      { file: 'refunds/api/src/app/ledger.py', kind: 'change', title: 'Invented', change: 'x', symbol: '', line: 0 },
      // The same step twice: once.
      {
        file: 'refunds/api/src/workflows/refund.py',
        kind: 'change',
        title: 'Refuse late refunds',
        change: 'Again.',
        symbol: 'check',
        line: 45,
      },
    ],
  });
  const items = parsePlanSteps(answer, PLAN);
  assert.ok(!items.some((item) => item.file.endsWith('ledger.py')), 'a file the plan never names is dropped');
  const { steps, unplaced } = placeSteps(items, graph);
  const by = (file: string) => steps.filter((step) => step.file === file);
  assert.deepEqual(
    [by('billing/api/src/config/settings.py')[0]?.startLine, by('billing/api/src/config/settings.py')[0]?.endLine],
    [10, 60],
    'a line the plan gives: the function holding it',
  );
  assert.equal(by('refunds/api/src/config/settings.py')[0]?.startLine, undefined, 'no line: the whole file');
  assert.deepEqual(
    [by('refunds/api/src/workflows/refund.py')[0]?.startLine, by('refunds/api/src/workflows/refund.py')[0]?.endLine],
    [40, 70],
    'the innermost function at the line',
  );
  assert.equal(by('refunds/api/src/workflows/refund.py').length, 1, 'the same step once');
  assert.equal(by('refunds/api/src/nodes/notify.py').length, 1, 'a name as the plan writes it, found on the map');
  const created = by('packages/contracts/src/ledgerly/window.py')[0];
  assert.deepEqual([created?.newFile, created?.startLine, created?.endLine], [true, 0, 0]);
  assert.equal(by('docs/refunds.md')[0]?.status, 'skipped');
  assert.deepEqual(
    unplaced,
    ['agents/refund.md: Mention the window', 'packages/contracts/tests: Test the window'],
    'not on the map, and not made a new file',
  );
  assert.deepEqual(parsePlanSteps('not json', PLAN), []);
});

test('a plan asks the model once: its answer is kept by the plan hash; no model, a failure or a slow one leaves it to the Markdown', async () => {
  const home = temp();
  const root = temp();
  try {
    const answer = JSON.stringify({
      steps: [
        {
          file: 'workflows/refund.py',
          kind: 'change',
          title: 'Refuse late refunds',
          change: 'Refuse after the window.',
          symbol: '',
          line: 45,
        },
      ],
    });
    let asked = 0;
    const ask = async () => {
      asked++;
      return answer;
    };
    const first = await readPlanSteps({ root, home, hash: 'h1', plan: PLAN, graph, ask });
    assert.deepEqual(
      first?.steps.map((step) => step.file),
      ['refunds/api/src/workflows/refund.py'],
    );
    const again = await readPlanSteps({ root, home, hash: 'h1', plan: PLAN, graph });
    assert.deepEqual(again, first, 'read from the cache, with no model');
    assert.equal(asked, 1);
    assert.equal(await readPlanSteps({ root, home, hash: 'h2', plan: PLAN, graph }), undefined, 'no model, no cache');
    const failing = async () => {
      throw new Error('this folder is not trusted');
    };
    assert.equal(await readPlanSteps({ root, home, hash: 'h3', plan: PLAN, graph, ask: failing }), undefined);
    const slow = () => new Promise<string>((resolve) => setTimeout(() => resolve(answer), 200));
    assert.equal(
      await readPlanSteps({ root, home, hash: 'h4', plan: PLAN, graph, ask: slow, timeoutMs: 20 }),
      undefined,
    );
    const empty = async () => JSON.stringify({ steps: [] });
    assert.equal(await readPlanSteps({ root, home, hash: 'h5', plan: PLAN, graph, ask: empty }), undefined);
    // None of those is kept: the model is asked again next time.
    assert.deepEqual(await readPlanSteps({ root, home, hash: 'h3', plan: PLAN, graph, ask }), first);
    assert.equal(asked, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
