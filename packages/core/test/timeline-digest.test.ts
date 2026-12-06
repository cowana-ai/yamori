// "Your project's history" T2 (src/timeline/digest.ts, words.ts): one sentence per commit
// from its step cards, the session rows (You asked, It decided only with a cited agent
// line, It left or "Nothing."), the test line (and "none of them use" only when the test
// files prove it), "From the code only" for commits with no log, evidence on everything,
// the budgets, and model words cached by commit and steps. Throwaway Ledgerly repos only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { History } from '../src/history/capture.ts';
import type { StepInfo, StepMap } from '../src/history/evidence.ts';
import { BUDGET, CODE_ONLY, commitKey, listRows, Timeline } from '../src/timeline/index.ts';
import { commitWordsTask, parseCommitWords } from '../src/timeline/words.ts';

const require = createRequire(import.meta.url);
const indexer = new (require('../src/project/graph.cjs').Indexer)();
const M = 60_000,
  H = 60 * M;
const T0 = Date.UTC(2026, 11, 3, 15, 0, 0);
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const ENV = (() => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_AUTHOR_NAME: 'Ada',
    GIT_AUTHOR_EMAIL: 'ada@ledgerly.example',
    GIT_COMMITTER_NAME: 'Ada',
    GIT_COMMITTER_EMAIL: 'ada@ledgerly.example',
  };
})();
const FILES: Record<string, string> = {
  'src/billing/plans.ts':
    "export const YEARLY = ['pro', 'team'];\n\nexport function price(plan: string) {\n  return plan === 'team' ? 49 : 19;\n}\n\nexport function canBuyYearly(plan: string) {\n  return YEARLY.includes(plan);\n}\n",
  'src/refunds/refund.ts':
    'export function refund(paid: number, days: number) {\n  return paid * (1 - days / 30);\n}\n',
  'tests/refund.test.ts': "import { refund } from '../src/refunds/refund';\nrefund(30, 10);\n",
  'README.md': '# Ledgerly\n',
};
const step = (id: string, file: string, symbol: string, line: number, what: string): StepInfo => {
  const [part, stage, position] = id.split('/') as [string, string, string];
  return { id, part, stage, position: Number(position), file, symbol, line, what };
};
const STEPS = [
  step('billing/plans/0', 'src/billing/plans.ts', 'price', 3, 'Work out the price'),
  step('billing/plans/1', 'src/billing/plans.ts', 'canBuyYearly', 7, 'Who can buy yearly'),
  step('billing/refunds/0', 'src/refunds/refund.ts', 'refund', 1, 'Work out the refund'),
];
const map: StepMap = {
  steps: (file) => STEPS.filter((item) => item.file === file),
  symbols: async (file, text) =>
    ((await indexer.extract(file, text)).defs ?? []).map((def: { name: string; start: number; end: number }) => ({
      name: def.name,
      start: def.start,
      end: def.end,
    })),
  dependents: () => [],
  partsOf: () => ['billing'],
  partName: (part) => ({ billing: 'Billing' })[part] ?? part,
  stageName: (_part, stage) => ({ plans: 'Plans', refunds: 'Refunds' })[stage] ?? stage,
};

const run = (cwd: string, args: string[], at?: number) =>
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
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const commit = (root: string, at: number, message: string) => {
  run(root, ['add', '-A']);
  run(root, ['commit', '-q', '-m', message], at);
  return run(root, ['rev-parse', 'HEAD']).trim();
};
function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-digest-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  run(root, ['init', '-q', '-b', 'main']);
  write(root, FILES);
  commit(root, T0 - 2 * H, 'Start Ledgerly');
  return { dir, root };
}
// A scripted session log: events in order, a minute apart from its start.
function session(id: string, agent: string, start: number, script: Partial<AgentEvent>[]) {
  const events = script.map(
    (over, n) =>
      ({
        id: `${id}:${n + 1}`,
        sessionId: id,
        seq: n + 1,
        agent,
        ts: start + n * M,
        logRef: { file: `${id}.jsonl`, line: n + 1 },
        ...over,
      }) as AgentEvent,
  );
  return {
    id,
    agent,
    events,
    row: { id, agent, title: id, cwd: '', startedAt: start, lastEventAt: start + (script.length - 1) * M },
  };
}
const source = (...sessions: ReturnType<typeof session>[]) => ({
  sessions: () => sessions.map((item) => item.row),
  events: (id: string) => sessions.find((item) => item.id === id)?.events ?? [],
});
const yearlyRefund =
  'export function refund(paid: number, days: number, yearly = false) {\n  const month = yearly ? paid / 12 : paid;\n  return month * (1 - days / 30);\n}\n';

test('an agent commit: one sentence from its step cards, You asked, It decided with its own line, It left, the test line with the grep proof', async () => {
  const { root } = repo();
  const codex = session('x1', 'codex', T0, [
    { kind: 'prompt', text: 'Make refunds prorated by days left.' },
    { kind: 'read', file: 'src/refunds/refund.ts' },
    {
      kind: 'claim',
      text: "I'll assume yearly plans should be prorated by days left in the month too, so a yearly customer gets back at most one month.",
    },
    { kind: 'edit', file: 'src/refunds/refund.ts' },
    { kind: 'claim', text: "I'll come back to refund.ts for the yearly test later." },
    { kind: 'run', cmd: 'npm test -- tests/refund.test.ts', isTest: true, exit: 0, outputTail: '# pass 12\n# fail 0' },
    // The log parser marks a claim that says the work is done.
    { kind: 'claim', text: 'Done. Refunds are prorated.', flags: ['done'] },
  ]);
  write(root, { 'src/refunds/refund.ts': yearlyRefund });
  const sha = commit(root, T0 + 10 * M, 'Prorate refunds');
  const timeline = new Timeline(root, { sessions: source(codex), map: () => map, now: () => NOW });
  const { commits } = await timeline.page();
  const found = commits.find((item) => item.sha === sha);
  assert.equal(found?.match?.session, 'x1');
  const digest = await timeline.digest(found as never);
  const parent = commits.find((item) => item.subject === 'Start Ledgerly')?.sha;
  assert.equal(digest?.small, false);
  assert.equal(digest?.codeOnly, undefined);
  // The type-1 sentence (no model words yet): who changed which step, where.
  assert.deepEqual(digest?.sentence, {
    text: 'Codex changed “Work out the refund” in Billing › Refunds.',
    key: commitKey(sha, ['billing/refunds/0']),
    steps: ['billing/refunds/0'],
    evidence: { sha, parent, logRefs: [{ file: 'x1.jsonl', line: 4 }] },
  });
  assert.deepEqual(
    digest?.rows.map((row) => [row.label, row.text, row.evidence.logRefs.map((item) => item.line)]),
    [
      ['You asked', '“Make refunds prorated by days left.”', [1]],
      [
        'It decided',
        "“I'll assume yearly plans should be prorated by days left in the month too, so a yearly customer gets back at most one month.”",
        [3, 4],
      ],
      ['It left', "It said “I'll come back to refund.ts for the yearly test later.” It didn't.", [1, 5, 7]],
    ],
  );
  for (const row of digest?.rows ?? []) assert.deepEqual([row.evidence.sha, row.evidence.parent], [sha, parent]);
  // The test run came after the last edit; the test file it ran has no "yearly".
  assert.deepEqual(digest?.tests, {
    text: '12 tests in refund.test.ts ran and passed. None of them use “yearly”.',
    files: ['tests/refund.test.ts'],
    evidence: { sha, parent, logRefs: [{ file: 'x1.jsonl', line: 6 }] },
  });
  // A test file that does use it: the run is reported, the "none of them" part is not.
  const later = session('x3', 'codex', T0 + 20 * M, [
    { kind: 'prompt', text: 'Test yearly refunds.' },
    { kind: 'edit', file: 'tests/refund.test.ts' },
    { kind: 'edit', file: 'src/refunds/refund.ts' },
    { kind: 'run', cmd: 'npm test -- tests/refund.test.ts', isTest: true, exit: 0, outputTail: '# pass 12\n# fail 0' },
  ]);
  write(root, {
    'tests/refund.test.ts': "import { refund } from '../src/refunds/refund';\nrefund(30, 10, true); // yearly\n",
    'src/refunds/refund.ts': yearlyRefund.replace('paid / 12', 'paid / 12.0'),
  });
  const again = commit(root, T0 + 30 * M, 'Test yearly refunds');
  const both = new Timeline(root, { sessions: source(codex, later), map: () => map, now: () => NOW });
  const second = (await both.page()).commits.find((item) => item.sha === again);
  assert.equal(second?.match?.session, 'x3');
  assert.equal((await both.digest(second as never))?.tests?.text, '12 tests in refund.test.ts ran and passed.');
});

test('no "It decided" without a cited agent line; no promise means "It left: Nothing."; no test after the last edit means no test line', async () => {
  const { root } = repo();
  const claude = session('c1', 'claude', T0, [
    { kind: 'prompt', text: 'Make refunds prorated by days left.' },
    // A choice in words the request already had, and a question: neither is a decision.
    { kind: 'claim', text: 'I chose to make refunds prorated by days left. Should I also cover yearly plans?' },
    { kind: 'run', cmd: 'npm test', isTest: true, exit: 0, outputTail: '# pass 3\n# fail 0' },
    { kind: 'edit', file: 'src/refunds/refund.ts' },
    { kind: 'claim', text: 'Done.' },
  ]);
  write(root, { 'src/refunds/refund.ts': yearlyRefund });
  const sha = commit(root, T0 + 6 * M, 'Prorate refunds');
  const timeline = new Timeline(root, { sessions: source(claude), map: () => map, now: () => NOW });
  const found = (await timeline.page()).commits.find((item) => item.sha === sha);
  const digest = await timeline.digest(found as never);
  assert.deepEqual(
    digest?.rows.map((row) => [row.label, row.text]),
    [
      ['You asked', '“Make refunds prorated by days left.”'],
      ['It left', 'Nothing.'],
    ],
  );
  assert.deepEqual(
    digest?.rows[1]?.evidence.logRefs,
    [{ file: 'c1.jsonl', line: 5 }],
    '"Nothing." rests on the log read',
  );
  assert.equal(digest?.tests, undefined, 'the only test run came before the last edit');
});

test('It left: "I\'ll add a test for yearly refunds next" and no test was added is not "Nothing."; a test added after is', async () => {
  const { root } = repo();
  const script: Partial<AgentEvent>[] = [
    { kind: 'prompt', text: 'Let yearly customers get refunds too.' },
    { kind: 'edit', file: 'src/refunds/refund.ts' },
    { kind: 'run', cmd: 'npm test', isTest: true, exit: 0, outputTail: '# pass 3\n# fail 0' },
    { kind: 'claim', text: "Yearly refunds work now. I'll add a test for yearly refunds next." },
    { kind: 'note', text: 'turn complete' },
  ];
  const claude = session('c1', 'claude', T0, script);
  write(root, { 'src/refunds/refund.ts': yearlyRefund });
  const sha = commit(root, T0 + 6 * M, 'Yearly refunds');
  const timeline = new Timeline(root, { sessions: source(claude), map: () => map, now: () => NOW });
  const found = (await timeline.page()).commits.find((item) => item.sha === sha);
  const left = (await timeline.digest(found as never))?.rows.find((row) => row.label === 'It left');
  assert.equal(left?.text, "It said “I'll add a test for yearly refunds next.” It didn't.");
  // It did add one (a test file changed after it said so): Nothing.
  const kept = session('c2', 'claude', T0, [
    ...script.slice(0, 4),
    { kind: 'edit', file: 'tests/refund.test.ts' },
    script[4] as Partial<AgentEvent>,
  ]);
  const again = new Timeline(root, { sessions: source(kept), map: () => map, now: () => NOW });
  const commit2 = (await again.page()).commits.find((item) => item.sha === sha);
  assert.equal((await again.digest(commit2 as never))?.rows.find((row) => row.label === 'It left')?.text, 'Nothing.');
});

test('From the code only: a commit with no agent log, or two sessions that qualify, gets the line and no session rows', async () => {
  const { root } = repo();
  write(root, {
    'src/billing/plans.ts': FILES['src/billing/plans.ts']?.replace(
      "return plan === 'team' ? 49 : 19;",
      "return plan === 'team' ? 45 : 19;",
    ) as string,
  });
  const sha = commit(root, T0 + 30 * M, 'Cheaper team plan');
  const alone = new Timeline(root, { map: () => map, now: () => NOW });
  const found = (await alone.page()).commits.find((item) => item.sha === sha);
  const digest = await alone.digest(found as never);
  assert.equal(digest?.codeOnly, CODE_ONLY);
  assert.equal(CODE_ONLY, 'From the code only. No agent log for this commit.');
  assert.deepEqual(digest?.rows, []);
  assert.equal(digest?.tests, undefined);
  assert.equal(digest?.sentence?.text, 'Ada changed “Work out the price” in Billing › Plans.');
  // Two sessions edited the same file around it: neither digest, the code only.
  const edit = (id: string, agent: string) =>
    session(id, agent, T0 + 5 * M, [
      { kind: 'prompt', text: 'Cheaper team plan.' },
      { kind: 'edit', file: 'src/billing/plans.ts' },
    ]);
  const both = new Timeline(root, {
    sessions: source(edit('c2', 'claude'), edit('x2', 'codex')),
    map: () => map,
    now: () => NOW,
  });
  const ambiguous = (await both.page()).commits.find((item) => item.sha === sha);
  assert.deepEqual(ambiguous?.unmatched?.ambiguous?.sessions, ['c2', 'x2']);
  const code = await both.digest(ambiguous as never);
  assert.equal(code?.codeOnly, CODE_ONLY);
  assert.deepEqual(code?.rows, []);
});

test('small commits get no sentence; one sentence a commit, at most three rows, at most eight list rows; a snapshot match carries its snapshot', async () => {
  const { dir, root } = repo();
  let clock = T0;
  const history = new History(root, { home: path.join(dir, 'home'), now: () => clock });
  await history.snapshot({ agent: 'claude', session: 'c3', turn: 0 });
  // Two steps in one commit: still one sentence.
  write(root, {
    'src/billing/plans.ts':
      "export const YEARLY = ['pro', 'team', 'starter'];\n\nexport function price(plan: string, yearly = false) {\n  const monthly = plan === 'team' ? 49 : 19;\n  return yearly ? monthly * 12 * 0.8 : monthly;\n}\n\nexport function canBuyYearly(plan: string) {\n  return plan !== 'free' && YEARLY.includes(plan);\n}\n",
  });
  clock = T0 + 5 * M;
  const snap = await history.snapshot({ agent: 'claude', session: 'c3' });
  const two = commit(root, T0 + 3 * H, 'Yearly plans');
  write(root, { 'README.md': '# Ledgerly\n\nYearly plans.\n' });
  const small = commit(root, T0 + 4 * H, 'Readme');
  const timeline = new Timeline(root, { history, map: () => map, now: () => NOW });
  const { commits } = await timeline.page();
  const yearly = await timeline.digest(commits.find((item) => item.sha === two) as never);
  // Matched by its snapshot (the session only Yamori history knows): the agent, not the author.
  assert.equal(
    yearly?.sentence?.text,
    'Claude Code changed “Work out the price” and “Who can buy yearly” in Billing › Plans.',
  );
  assert.equal(commits.find((item) => item.sha === two)?.match?.rule, 'snapshot');
  assert.deepEqual(yearly?.sentence?.steps, ['billing/plans/0', 'billing/plans/1']);
  assert.deepEqual(yearly?.sentence?.evidence.snapshots, [snap.commit]);
  const tick = await timeline.digest(commits.find((item) => item.sha === small) as never);
  assert.equal(tick?.small, true);
  assert.equal(tick?.sentence, undefined);
  assert.ok((yearly?.rows.length ?? 0) <= BUDGET.rows);
  // A filtered list: newest first, at most eight, small commits left out.
  const items = Array.from({ length: 12 }, (_, n) => ({
    commit: { ...(commits[0] as object), sha: `${n}`.padStart(40, '0'), commitTime: T0 + n * H } as never,
    digest: {
      sha: '',
      parent: '',
      small: n === 5,
      rows: [],
      ...(n === 5
        ? {}
        : { sentence: { text: `Change ${n}.`, key: '', steps: [], evidence: { sha: '', parent: '', logRefs: [] } } }),
    } as never,
  }));
  const list = listRows(items);
  assert.equal(list.total, 11);
  assert.equal(list.rows.length, BUDGET.list);
  assert.deepEqual(
    list.rows.map((row) => row.text),
    ['Change 11.', 'Change 10.', 'Change 9.', 'Change 8.', 'Change 7.', 'Change 6.', 'Change 4.', 'Change 3.'],
  );
});

test('model words are cached by commit and steps: the task asks only for missing ones, with the cards and nothing else', async () => {
  const { root } = repo();
  write(root, { 'src/refunds/refund.ts': yearlyRefund });
  const sha = commit(root, T0 + 10 * M, 'Prorate refunds');
  const words = new Map<string, string>();
  const timeline = new Timeline(root, { map: () => map, wording: { get: (key) => words.get(key) }, now: () => NOW });
  const found = (await timeline.page()).commits.find((item) => item.sha === sha);
  const digest = await timeline.digest(found as never);
  const cards = await timeline.cards(found as never);
  const input = timeline.wordsInput(digest as never, cards as never);
  assert.equal(input?.key, commitKey(sha, ['billing/refunds/0']));
  const task = commitWordsTask([input as never], (key) => words.has(key));
  assert.deepEqual(task?.keys, [input?.key]);
  assert.match(task?.prompt ?? '', /card before:\n {4}export function refund\(paid: number, days: number\)/);
  assert.match(
    task?.prompt ?? '',
    /card after:\n {4}export function refund\(paid: number, days: number, yearly = false\)/,
  );
  assert.doesNotMatch(task?.prompt ?? '', /README|Prorate refunds|Ada/, 'only the cards');
  const got = parseCommitWords(
    JSON.stringify({
      sentences: [
        { key: input?.key, text: 'Refunds can now be worked out for yearly plans' },
        { key: 'other', text: 'Dropped.' },
      ],
    }),
    task as never,
  );
  assert.deepEqual(got, { [input?.key as string]: 'Refunds can now be worked out for yearly plans.' });
  for (const [key, text] of Object.entries(got ?? {})) words.set(key, text);
  assert.equal(
    (await timeline.digest(found as never))?.sentence?.text,
    'Refunds can now be worked out for yearly plans.',
  );
  assert.equal(
    commitWordsTask([input as never], (key) => words.has(key)),
    undefined,
    'not asked again',
  );
});
