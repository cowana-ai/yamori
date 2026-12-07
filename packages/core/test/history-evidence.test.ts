// Yamori history's evidence model (src/history/evidence.ts) on Ledgerly fixtures: real
// snapshots of a throwaway repo, scripted agent turns and log events, steps found by their
// symbols with the project's own indexer. Same input, same output; a no-op turn collapses;
// a change later undone leaves no version; the budgets hold; no evidence, no sentence.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { History, type Snapshot } from '../src/history/capture.ts';
import { evidence, type StepInfo, type StepMap, wordingKey } from '../src/history/evidence.ts';
import { dbStepMap } from '../src/history/stepmap.ts';

const require = createRequire(import.meta.url);
const project = require('../src/project/graph.cjs');
const indexer = new project.Indexer();
const T0 = Date.parse('2026-12-05T23:00:00Z'),
  M = 60_000;

const FILES: Record<string, string> = {
  'src/billing/plans.ts':
    "export const YEARLY = ['pro', 'team'];\n\nexport function price(plan: string) {\n  return plan === 'team' ? 49 : 19;\n}\n",
  'src/checkout/checkout.ts':
    "import { price } from '../billing/plans';\n\nexport function checkout(plan: string) {\n  const period = 'monthly';\n  return { plan, period, total: price(plan) };\n}\n",
  'src/auth/session.ts': 'export function sessionDays() {\n  return 30;\n}\n',
  'src/emails/welcome.ts':
    'export function welcomeEmail(name: string) {\n  return `Welcome, ${name}! You are on the monthly plan.`;\n}\n',
  'src/refunds/refund.ts':
    "import { price } from '../billing/plans';\n\nexport function refund(plan: string, days: number) {\n  return price(plan) * (1 - days / 30);\n}\n",
  'tests/plans.test.ts': "import { price } from '../src/billing/plans';\nprice('pro');\n",
  'README.md': '# Ledgerly\n',
};
const STEPS: StepInfo[] = [
  {
    id: 'pricing/price/1',
    part: 'pricing',
    stage: 'price',
    position: 1,
    file: 'src/billing/plans.ts',
    symbol: 'price',
    line: 3,
    what: 'Works out what a plan costs',
  },
  {
    id: 'checkout/pay/1',
    part: 'checkout',
    stage: 'pay',
    position: 1,
    file: 'src/checkout/checkout.ts',
    symbol: 'checkout',
    line: 3,
    // A real map's words end with a period; quoted, it goes.
    what: 'Charges for the chosen plan.',
  },
  {
    id: 'login/session/1',
    part: 'login',
    stage: 'session',
    position: 1,
    file: 'src/auth/session.ts',
    symbol: 'sessionDays',
    line: 1,
    what: 'Sets how long a sign-in lasts',
  },
  {
    id: 'emails/welcome/1',
    part: 'emails',
    stage: 'welcome',
    position: 1,
    file: 'src/emails/welcome.ts',
    symbol: 'welcomeEmail',
    line: 1,
    what: 'Writes the welcome email',
  },
  {
    id: 'refunds/refund/1',
    part: 'refunds',
    stage: 'refund',
    position: 1,
    file: 'src/refunds/refund.ts',
    symbol: 'refund',
    line: 3,
    what: 'Pays back unused days',
  },
];
const NAMES: Record<string, string> = {
  pricing: 'Pricing & plans',
  checkout: 'Checkout',
  login: 'Login',
  emails: 'Emails',
  refunds: 'Refunds',
  invoices: 'Invoices',
  reports: 'Reports',
  seats: 'Team seats',
  tax: 'Tax',
  exports: 'Exports',
  audit: 'Audit log',
};
const symbolsOf = async (file: string, text: string) =>
  ((await indexer.extract(file, text)).defs ?? []).map(
    (def: { name: string; kind: string; start: number; end: number }) => ({
      name: def.name,
      kind: def.kind,
      start: def.start,
      end: def.end,
    }),
  );
const fakeMap: StepMap = {
  steps: (file) => STEPS.filter((step) => step.file === file),
  files: () => [...new Set(STEPS.map((step) => step.file))],
  symbols: symbolsOf,
  dependents: (part) => (part === 'pricing' ? ['checkout', 'emails', 'invoices', 'refunds', 'reports', 'seats'] : []),
  partsOf: (file) => [...new Set(STEPS.filter((step) => step.file === file).map((step) => step.part))],
  partName: (part) => NAMES[part] ?? part,
  stageName: (_part, stage) => stage[0]?.toUpperCase() + stage.slice(1),
};

function world(extra: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-evidence-')));
  const root = path.join(dir, 'ledgerly');
  for (const [file, text] of Object.entries({ ...FILES, ...extra })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  let clock = T0;
  const history = new History(root, { home: path.join(dir, 'home'), now: () => clock });
  const events: AgentEvent[] = [];
  const chain: Snapshot[] = [];
  let seq = 0;
  const event = (kind: AgentEvent['kind'], over: Partial<AgentEvent> = {}): AgentEvent => {
    const e = {
      id: `c1:${++seq}`,
      sessionId: 'c1',
      seq,
      ts: clock - 30_000,
      agent: 'claude',
      kind,
      logRef: { file: 'c1.jsonl', line: seq },
      ...over,
    } as AgentEvent;
    events.push(e);
    return e;
  };
  return {
    root,
    history,
    events,
    chain,
    event,
    edit(file: string, text: string, over: Partial<AgentEvent> = {}) {
      fs.writeFileSync(path.join(root, file), text);
      return event('edit', { file, ...over });
    },
    async snap(prompt = 'p1', session = 'c1', agent = 'claude') {
      const snapshot = await history.snapshot({ agent, session, prompt, ...(chain.length ? {} : { turn: 0 }) });
      chain.push(snapshot);
      clock += M;
      return snapshot;
    },
    run: (map: StepMap = fakeMap) => evidence({ chain, events, source: history, map }),
  };
}
// The fake map with more steps (and their files).
const withSteps = (more: StepInfo[]): StepMap => ({
  ...fakeMap,
  steps: (file) => [...STEPS, ...more].filter((step) => step.file === file),
  files: () => [...new Set([...STEPS, ...more].map((step) => step.file))],
  partsOf: (file) => [...new Set([...STEPS, ...more].filter((step) => step.file === file).map((step) => step.part))],
});
const yearly =
  "export const YEARLY = ['pro', 'team', 'starter'];\n\nexport function price(plan: string, yearly = false) {\n  const monthly = plan === 'team' ? 49 : 19;\n  return yearly ? monthly * 12 * 0.8 : monthly;\n}\n";

test('versions and sentences: a no-op turn joins the next version, a reformat ends the last; same input, same output', async () => {
  const w = world();
  w.event('prompt', { text: 'Add a yearly plan for Pro and Team, 20% off, and update checkout.' });
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  w.edit('tests/plans.test.ts', "import { price } from '../src/billing/plans';\nprice('pro', true);\n");
  w.event('read', { file: 'src/refunds/refund.ts' });
  await w.snap('p1');
  w.edit('README.md', '# Ledgerly\n\nYearly plans.\n');
  await w.snap('p1');
  w.edit(
    'src/checkout/checkout.ts',
    "import { price } from '../billing/plans';\n\nexport function checkout(plan: string, yearly = false) {\n  const period = yearly ? 'yearly' : 'monthly';\n  return { plan, period, total: price(plan, yearly) };\n}\n",
  );
  await w.snap('p1');
  // Formatting only: no card changes.
  w.edit(
    'src/checkout/checkout.ts',
    "import { price } from '../billing/plans';\n\nexport function checkout(plan: string, yearly = false) {\n  // The period the customer picked.\n  const period   = yearly ? 'yearly' : 'monthly';\n\n  return { plan, period, total: price(plan, yearly) };\n}\n",
  );
  await w.snap('p1');
  const result = await w.run();
  assert.deepEqual(
    result.versions.map((v) => [v.reason, v.turns, v.steps]),
    [
      ['before', [0], []],
      ['card', [1], ['pricing/price/1']],
      ['card', [2, 3, 4], ['checkout/pay/1']],
    ],
  );
  assert.deepEqual(
    result.versions.map((v) => v.id),
    result.versions.map((v) => v.to.slice(0, 7)),
  );
  assert.equal(result.versions[1]?.line, 'Changed “Works out what a plan costs”.');
  assert.deepEqual(result.versions[1]?.agents, ['claude']);
  assert.deepEqual(
    result.sentences.map((s) => [s.type, s.text]),
    [
      [1, 'Claude Code changed “Works out what a plan costs” in Pricing & plans › Price.'],
      [1, 'Claude Code changed “Charges for the chosen plan” in Checkout › Pay.'],
      // Refunds was opened (read): only the parts nobody looked at, at most four names.
      [2, 'Emails, Invoices, Reports and Team seats use Pricing & plans. None of them were opened or checked.'],
    ],
  );
  for (const sentence of result.sentences) {
    assert.equal(sentence.evidence.snapshotA, w.chain[0]?.commit);
    assert.equal(sentence.evidence.snapshotB, w.chain.at(-1)?.commit);
    assert.ok(sentence.evidence.logRefs.length > 0);
  }
  assert.equal(result.alsoChanged, 'Also changed: README.md and plans.test.ts.');
  assert.deepEqual(await w.run(), result, 'deterministic');
});

test('a change later undone leaves no version; turns that change no card leave none either', async () => {
  const w = world();
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  await w.snap('p1');
  w.edit('src/billing/plans.ts', FILES['src/billing/plans.ts'] as string);
  await w.snap('p1');
  w.edit('README.md', '# Ledgerly\n\nNotes.\n');
  await w.snap('p1');
  const result = await w.run();
  assert.deepEqual(
    result.versions.map((v) => v.reason),
    ['before'],
  );
  assert.deepEqual(result.sentences, []);
  assert.equal(result.alsoChanged, 'Also changed: README.md.');
  // Undone in the middle: the versions around it stay, the detour goes.
  const v = world();
  await v.snap('p1');
  v.edit('src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n');
  await v.snap('p1');
  v.edit('src/billing/plans.ts', yearly);
  await v.snap('p1');
  v.edit('src/billing/plans.ts', FILES['src/billing/plans.ts'] as string);
  await v.snap('p1');
  assert.deepEqual(
    (await v.run()).versions.map((x) => x.steps),
    [[], ['login/session/1']],
  );
});

test('a new prompt and a test run whose result flipped each break a version; a card change is still needed', async () => {
  const w = world();
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  await w.snap('p1');
  // Still the first request, no card change: it stays with the version before, not the next request's.
  w.edit('README.md', '# Ledgerly\n\nYearly.\n');
  await w.snap('p1');
  w.event('run', { cmd: 'npm test', isTest: true, exit: 1, outputTail: '# pass 3\n# fail 1' });
  w.edit('src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n');
  await w.snap('p2');
  // The tests pass now (they failed before): a break, but with no card change it ends the version before.
  w.event('run', { cmd: 'npm test', isTest: true, exit: 0, outputTail: '# pass 4\n# fail 0' });
  await w.snap('p2');
  w.edit('src/emails/welcome.ts', 'export function welcomeEmail(name: string) {\n  return `Welcome, ${name}!`;\n}\n');
  await w.snap('p2');
  const result = await w.run();
  assert.deepEqual(
    result.versions.map((v) => [v.reason, v.turns]),
    [
      ['before', [0]],
      ['card', [1, 2]],
      ['card', [3, 4]],
      ['card', [5]],
    ],
  );
});

test('budgets: at most 6 versions, 3 type-1 and 5 sentences; two agents on one file make no per-agent claim; no log, no sentence', async () => {
  const w = world();
  w.event('prompt', { text: 'Add yearly billing to pricing and checkout.' });
  await w.snap('p1');
  const edits: [string, string][] = [
    ['src/billing/plans.ts', yearly],
    [
      'src/checkout/checkout.ts',
      "import { price } from '../billing/plans';\n\nexport function checkout(plan: string) {\n  return { plan, period: 'yearly', total: price(plan) };\n}\n",
    ],
    [
      'src/emails/welcome.ts',
      'export function welcomeEmail(name: string, period: string) {\n  return `Welcome, ${name}! You are on the ${period} plan.`;\n}\n',
    ],
    [
      'src/refunds/refund.ts',
      "import { price } from '../billing/plans';\n\nexport function refund(plan: string, days: number) {\n  return price(plan) * (1 - days / 365);\n}\n",
    ],
    ['src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n'],
    ['src/auth/session.ts', 'export function sessionDays() {\n  return 14;\n}\n'],
    [
      'src/emails/welcome.ts',
      'export function welcomeEmail(name: string, period: string) {\n  return `Hi ${name}, you are on the ${period} plan.`;\n}\n',
    ],
    [
      'src/checkout/checkout.ts',
      "import { price } from '../billing/plans';\n\nexport function checkout(plan: string) {\n  return { plan, period: 'yearly', total: price(plan) * 12 };\n}\n",
    ],
  ];
  for (const [file, text] of edits) {
    // The session file is touched by two agents in its window; refunds by nobody in the log.
    if (file === 'src/refunds/refund.ts') fs.writeFileSync(path.join(w.root, file), text);
    else w.edit(file, text);
    if (file === 'src/auth/session.ts')
      w.event('edit', { file, sessionId: 'x1', agent: 'codex', id: `x1:${file}:${text.length}` });
    await w.snap('p1');
  }
  const result = await w.run();
  assert.equal(result.versions.length, 6, 'eight card changes merge down to six versions');
  assert.equal(result.versions[0]?.reason, 'before');
  assert.equal(result.versions.at(-1)?.to, w.chain.at(-1)?.commit, 'the final snapshot stays');
  assert.ok(result.sentences.length <= 5);
  const ones = result.sentences.filter((s) => s.type === 1);
  assert.equal(ones.length, 3, 'at most three type-1');
  assert.ok(
    !result.sentences.some((s) => s.stepId === 'refunds/refund/1'),
    'a change no agent call made has no sentence',
  );
  const both = (
    await evidence({ chain: w.chain, events: w.events, source: w.history, map: { ...fakeMap, dependents: () => [] } })
  ).sentences.find((s) => s.stepId === 'login/session/1');
  assert.equal(both, undefined, 'login is past the type-1 budget here');
  // Ask for the login step alone: two agents, one file, one window.
  const only = { ...fakeMap, steps: (file: string) => fakeMap.steps(file).filter((step) => step.part === 'login') };
  const login = (await evidence({ chain: w.chain, events: w.events, source: w.history, map: only })).sentences[0];
  assert.equal(login?.agent, 'both');
  assert.equal(login?.text, 'Two agents changed “Sets how long a sign-in lasts” in Login › Session.');
  // Type 2 names at most four parts, then "and N more".
  const many = {
    ...fakeMap,
    dependents: (part: string) =>
      part === 'pricing' ? ['invoices', 'reports', 'seats', 'tax', 'exports', 'audit', 'emails', 'refunds'] : [],
    partsOf: () => [],
  };
  const two = (await evidence({ chain: w.chain, events: w.events, source: w.history, map: many })).sentences.find(
    (s) => s.type === 2,
  );
  // Emails and Refunds changed themselves: they are not "also touched".
  assert.equal(
    two?.text,
    'Audit log, Exports, Invoices, Reports and 2 more use Pricing & plans. None of them were opened or checked.',
  );
});

test('type-1 wording comes from the cache when the model wrote it for that snapshot pair and step', async () => {
  const w = world();
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  await w.snap('p1');
  const key = wordingKey(w.chain[0]?.commit as string, w.chain[1]?.commit as string, 'pricing/price/1');
  const words = new Map([[key, 'Customers can now pay yearly and get 20% off. Before, every plan was monthly.']]);
  const result = await evidence({ chain: w.chain, events: w.events, source: w.history, map: fakeMap, wording: words });
  assert.equal(
    result.sentences[0]?.text,
    'Customers can now pay yearly and get 20% off. Before, every plan was monthly.',
  );
  assert.equal(result.sentences[0]?.key, key);
});

test("the step map from the map database: steps by file, names, links and the indexer's symbol ranges", async () => {
  const rows = STEPS.map((step) => ({
    part: step.part,
    stage: step.stage,
    position: step.position,
    file: step.file,
    symbol: step.symbol,
    line: step.line,
    what: step.what,
  }));
  const db = {
    all: (sql: string) =>
      sql.includes('FROM steps')
        ? rows
        : [
            { from_id: 'pricing', to_id: 'checkout' },
            { from_id: 'pricing', to_id: 'emails' },
            { from_id: 'login', to_id: 'login' },
          ],
    workflows: () => Object.entries(NAMES).map(([id, name]) => ({ id, name })),
    stages: (part: string) =>
      STEPS.filter((step) => step.part === part).map((step) => ({ id: step.stage, name: `Stage ${step.stage}` })),
  };
  const map = dbStepMap(db, (file, text) => indexer.extract(file, text));
  assert.deepEqual(
    map.steps('src/billing/plans.ts').map((step) => step.id),
    ['pricing/price/1'],
  );
  assert.deepEqual(map.dependents('pricing'), ['checkout', 'emails']);
  assert.deepEqual(map.dependents('login'), []);
  assert.deepEqual(map.partsOf('src/auth/session.ts'), ['login']);
  assert.equal(map.stageName('pricing', 'price'), 'Stage price');
  assert.deepEqual(await map.symbols('src/billing/plans.ts', FILES['src/billing/plans.ts'] as string), [
    { name: 'YEARLY', kind: 'constant', start: 1, end: 1 },
    { name: 'price', kind: 'function', start: 3, end: 5 },
  ]);
  // Every file with steps (searched for readers of changed data).
  assert.deepEqual(map.files?.(), [...new Set(STEPS.map((step) => step.file))].sort());
});

test('type 3: a changed part your request never named; type 4: it said it would come back to a file and never changed it', async () => {
  const w = world();
  const ask = w.event('prompt', { text: 'Add a yearly price for Pro and Team. Keep checkout as it is.' });
  await w.snap('p1');
  w.event('read', { file: 'src/refunds/refund.ts' });
  w.event('claim', { text: "Refunds still assume monthly billing. I'll update refund.ts after the billing change." });
  w.edit('src/billing/plans.ts', yearly);
  await w.snap('p1');
  w.edit('src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n');
  w.event('claim', { text: 'Yearly billing is done for all plans.', flags: ['done'] });
  await w.snap('p1');
  const result = await w.run();
  const three = result.sentences.find((s) => s.type === 3);
  assert.equal(
    three?.text,
    'You asked for “Add a yearly price for Pro and Team”. Claude Code also changed Login › Session.',
  );
  assert.equal(three?.evidence.logRefs[0]?.eventId, ask.id, 'its evidence starts with your request');
  const four = result.sentences.find((s) => s.type === 4);
  assert.match(four?.text ?? '', /I'll update refund\.ts after the billing change/);
  assert.equal(four?.evidence.snapshotA, w.chain[0]?.commit, 'the snapshot it said it in');
  assert.equal(four?.evidence.snapshotB, w.chain.at(-1)?.commit);
  // It did come back: no type 4.
  w.edit(
    'src/refunds/refund.ts',
    "import { price } from '../billing/plans';\n\nexport function refund(plan: string, days: number) {\n  return price(plan, true) * (1 - days / 365);\n}\n",
  );
  await w.snap('p1');
  assert.equal(
    (await w.run()).sentences.find((s) => s.type === 4),
    undefined,
  );
});

test('the versions view: short ids, one line per arrow, at most 6 log lines and 40 diff lines; disk use and delete', async () => {
  const { versionsView } = await import('../src/history/view.ts');
  const w = world();
  w.event('prompt', { text: 'Add a yearly plan for Pro and Team, 20% off.' });
  await w.snap('p1');
  w.event('read', { file: 'src/billing/plans.ts' });
  for (let n = 0; n < 7; n++) w.event('claim', { text: `Working on it, step ${n}.` });
  w.edit(
    'src/billing/plans.ts',
    `${yearly}${Array.from({ length: 60 }, (_, n) => `export const TIER_${n} = ${n};`).join('\n')}\n`,
  );
  w.event('run', { cmd: 'npm test -- plans', isTest: true, exit: 0, outputTail: '# pass 38\n# fail 0' });
  await w.snap('p1');
  w.edit(
    'src/checkout/checkout.ts',
    "import { price } from '../billing/plans';\n\nexport function checkout(plan: string) {\n  return { plan, period: 'yearly', total: Math.round(price(plan)) };\n}\n",
  );
  w.event('claim', { text: 'Yearly billing is done for all plans.' });
  await w.snap('p1');
  const view = await versionsView({
    session: { id: 'c1', agent: 'claude', title: 'Add a yearly plan' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map: fakeMap,
  });
  assert.deepEqual(
    view.versions.map((v) => [v.before, v.final, v.id]),
    [
      [true, false, w.chain[0]?.commit.slice(0, 7)],
      [false, false, w.chain[1]?.commit.slice(0, 7)],
      [false, true, w.chain[2]?.commit.slice(0, 7)],
    ],
  );
  assert.equal(view.asked, 'Add a yearly plan for Pro and Team, 20% off.');
  assert.equal(view.arrows.length, 2);
  const [first, second] = view.arrows;
  assert.equal(first?.line, 'Read plans.ts, changed plans.ts, ran npm test -- plans: 38 passed.');
  assert.equal(second?.line, 'Changed checkout.ts, ran no tests after.');
  assert.equal(first?.log.length, 6, 'at most six log lines');
  assert.deepEqual(
    first?.log.slice(0, 2).map((line) => line.what),
    ['Its words', 'Its words'],
  );
  assert.ok(
    first?.log.some((line) => line.what === 'Edited src/billing/plans.ts') &&
      first.log.some((line) => line.what === 'Ran npm test -- plans: 38 passed'),
    'changes and test runs come first',
  );
  assert.equal(first?.diff.text.split('\n').length, 40, 'the diff is cut at 40 lines');
  assert.ok((first?.diff.more ?? 0) > 20);
  assert.equal(first?.diff.files, 1);
  assert.match(first?.diff.text ?? '', /^diff --git a\/src\/billing\/plans\.ts b\/src\/billing\/plans\.ts/);
  assert.equal(view.last?.words, 'Yearly billing is done for all plans.');
  const used = await w.history.usage();
  assert.ok(used.bytes > 0 && used.snapshots === 3);
  await w.history.remove();
  assert.deepEqual(await w.history.usage(), { bytes: 0, snapshots: 0, mode: 'shadow' });
  assert.ok(
    !fs.existsSync(w.history.shadow) && fs.readFileSync(path.join(w.root, 'README.md'), 'utf8') === '# Ledgerly\n',
    'the project is untouched',
  );
  // History starts again after a delete.
  assert.equal((await w.history.snapshot({ agent: 'claude', session: 'c2', turn: 0 })).turn, 0);
});

test('states.png data: each card its steps and a mini map, Before says how it was, where it decided with its own words, what uses it', async () => {
  const { versionsView } = await import('../src/history/view.ts');
  const { versionKey } = await import('../src/history/words.ts');
  const w = world();
  w.event('prompt', { text: 'Add a yearly plan for Pro and Team, 20% off monthly.' });
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  w.event('run', { cmd: 'npm test -- plans', isTest: true, exit: 0, outputTail: '# pass 38\n# fail 0' });
  await w.snap('p1');
  w.event('claim', {
    text: 'Done with pricing. I will also shorten the session to 7 days, since yearly plans sign in less.',
  });
  w.edit('src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n');
  // The last pricing edit: no test ran after it.
  w.edit('src/billing/plans.ts', yearly.replace('0.8', '0.75'));
  await w.snap('p1');
  const view = await versionsView({
    session: { id: 'c1', agent: 'claude', title: 'Add a yearly plan' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map: fakeMap,
  });
  // Each card: the steps it changed; Before none, and its sentence says how they were.
  assert.deepEqual(
    view.versions.map((v) => v.steps),
    [[], ['pricing/price/1'], ['login/session/1', 'pricing/price/1']],
  );
  assert.equal(
    view.versions[0]?.line,
    '“Works out what a plan costs” and “Sets how long a sign-in lasts” as they were before Claude Code started.',
  );
  assert.deepEqual(
    view.parts.map((part) => [part.name, part.steps.map((step) => step.words)]),
    [
      ['Pricing & plans', ['Works out what a plan costs']],
      ['Login', ['Sets how long a sign-in lasts']],
    ],
  );
  // Where it decided: on the arrow into the version it changed Login in, with its own words.
  const beyond = view.notes.find((note) => note.kind === 'beyond');
  assert.equal(beyond?.version, 2);
  assert.equal(beyond?.quote?.text, 'I will also shorten the session to 7 days, since yearly plans sign in less.');
  assert.match(beyond?.text ?? '', /Claude Code also changed Login › Session\.$/);
  // No test ran after the last pricing edit: the versions view has no judgement of its own
  // (no footnote); what needs you is the agent view's list (needs.ts).
  assert.equal((view as { footnote?: unknown }).footnote, undefined);
  assert.deepEqual(view.dependents?.names, ['Checkout', 'Emails', 'Invoices', 'Refunds']);
  assert.equal(view.dependents?.more, 2);
  assert.equal(view.dependents?.lead, 'These also use Pricing & plans. None were opened or checked.');
  // The model's input: every card's steps with their code at that version, nothing else.
  assert.deepEqual(
    view.words?.versions.map((v) => [v.before, v.steps.map((step) => step.id)]),
    [
      [true, ['pricing/price/1', 'login/session/1']],
      [false, ['pricing/price/1']],
      [false, ['login/session/1', 'pricing/price/1']],
    ],
  );
  assert.match(view.words?.versions[2]?.steps[0]?.code ?? '', /return 7;/);
  assert.match(view.words?.versions[0]?.steps[1]?.code ?? '', /return 30;/);
  // Worded once by the model for that snapshot pair and its steps, the card says it.
  const key = versionKey(w.chain[0]?.commit as string, w.chain[1]?.commit as string, ['pricing/price/1']);
  assert.equal(view.words?.versions[1]?.key, key);
  const worded = await versionsView({
    session: { id: 'c1', agent: 'claude', title: 'Add a yearly plan' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map: fakeMap,
    wording: { get: (asked) => (asked === key ? 'Yearly pricing exists, with 20% off.' : undefined) },
  });
  assert.equal(worded.versions[1]?.line, 'Yearly pricing exists, with 20% off.');
});

test('the cards are worded by the model once: one call for the cards it lacks, the view posted again, kept for next time', async () => {
  const { historyRequest } = await import('../src/history/requests.ts');
  const { parseHistoryWords } = await import('../src/history/words.ts');
  const w = world();
  w.event('prompt', { text: 'Add a yearly plan for Pro and Team, 20% off monthly.' });
  await w.snap('p1');
  w.edit('src/billing/plans.ts', yearly);
  await w.snap('p1');
  const prompts: string[] = [];
  const posted: { versions?: { line: string }[]; wording?: object }[] = [];
  let answered: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    answered = resolve;
  });
  const host = {
    history: w.history,
    sessions: () => [{ id: 'c1', agent: 'claude', title: 'Add a yearly plan' }],
    events: () => w.events,
    map: () => fakeMap,
    model: async (prompt: string) => {
      prompts.push(prompt);
      const keys = [...prompt.matchAll(/key=([0-9a-f]+) \(([^)]+)\)/g)];
      return JSON.stringify({
        sentences: [
          ...keys.map(([, key, label]) => ({
            key,
            text: label === 'before' ? 'Every plan is monthly' : 'Pro and Team can pay yearly, 20% off.',
          })),
          { key: 'not-asked', text: 'Dropped.' },
        ],
      });
    },
    post: (answer: (typeof posted)[number]) => {
      posted.push(answer);
      answered();
    },
  };
  const first = await historyRequest({ type: 'agentView/versions', sessionId: 'c1' }, host);
  assert.deepEqual(first?.wording, { busy: true });
  assert.equal((first as { words?: unknown }).words, undefined, 'the model input stays in core');
  await done;
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? '', /never tell the person what to do/);
  assert.match(prompts[0] ?? '', /export function price/, 'the step code');
  assert.doesNotMatch(prompts[0] ?? '', /README|checkout\.ts/, 'nothing but the changed steps');
  assert.deepEqual(
    posted[0]?.versions?.map((v) => v.line),
    ['Every plan is monthly.', 'Pro and Team can pay yearly, 20% off.'],
  );
  assert.equal(posted[0]?.wording, undefined);
  // Kept: a new History reads the words without asking again.
  const again = await historyRequest(
    { type: 'agentView/versions', sessionId: 'c1' },
    { ...host, history: new History(w.root, { home: path.join(path.dirname(w.root), 'home') }) },
  );
  assert.equal(prompts.length, 1);
  assert.deepEqual(
    again?.versions?.map((v) => v.line),
    ['Every plan is monthly.', 'Pro and Team can pay yearly, 20% off.'],
  );
  assert.equal(parseHistoryWords('not json', { key: 'k', prompt: '', keys: ['a'] }), undefined);
});

// --- U0: evidence fixes from the assessment ---------------------------------------------

test('every quote and log line comes from its own session: another session’s prompt and edits are never quoted', async () => {
  const w = world();
  w.event('prompt', { text: 'Add a Family plan at 49 a month.' });
  await w.snap('p1');
  w.edit(
    'src/billing/plans.ts',
    FILES['src/billing/plans.ts']?.replace('49 : 19', "49 : plan === 'family' ? 49 : 19") as string,
  );
  w.edit('src/auth/session.ts', 'export function sessionDays() {\n  return 7;\n}\n');
  // Codex, in another session at the same time: its own request, and an edit to the same file.
  const other = { sessionId: 'x2', agent: 'codex', logRef: { file: 'x2.jsonl', line: 1 } } as const;
  w.event('prompt', { ...other, id: 'x2:1', text: 'Add yearly pricing for Pro and Team, two months free.' });
  w.event('edit', { ...other, id: 'x2:2', file: 'src/auth/session.ts', logRef: { file: 'x2.jsonl', line: 2 } });
  await w.snap('p1');
  const result = await w.run();
  const three = result.sentences.find((s) => s.type === 3);
  assert.match(three?.text ?? '', /^You asked for “Add a Family plan at 49 a month”\./);
  assert.doesNotMatch(JSON.stringify(result), /yearly pricing/i);
  for (const sentence of result.sentences)
    for (const ref of sentence.evidence.logRefs) assert.equal(ref.file, 'c1.jsonl', sentence.text);
});

test('a step is named once: two steps with the same words, or the same step twice, make one name', async () => {
  const twin: StepInfo = { ...(STEPS[4] as StepInfo), id: 'web/refund/1', part: 'web', stage: 'refund' };
  const map = withSteps([twin]);
  const w = world();
  w.event('prompt', { text: 'Refund the last day too.' });
  await w.snap('p1');
  w.edit(
    'src/refunds/refund.ts',
    "import { price } from '../billing/plans';\n\nexport function refund(plan: string, days: number) {\n  return price(plan) * (1 - (days - 1) / 30);\n}\n",
  );
  await w.snap('p1');
  const result = await w.run(map);
  assert.deepEqual(result.versions[1]?.steps, ['refunds/refund/1', 'web/refund/1']);
  assert.equal(result.versions[1]?.line, 'Changed “Pays back unused days”.');
  const { typeOneText } = await import('../src/history/evidence.ts');
  assert.equal(
    typeOneText(
      'Codex',
      [
        { step: STEPS[4] as StepInfo, change: 'changed' },
        { step: twin, change: 'changed' },
        { step: STEPS[4] as StepInfo, change: 'changed' },
      ],
      'Refunds',
    ),
    'Codex changed “Pays back unused days” in Refunds.',
  );
  const { versionsView } = await import('../src/history/view.ts');
  const view = await versionsView({
    session: { id: 'c1', agent: 'claude', title: '' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map,
  });
  assert.equal(view.versions[0]?.line, '“Pays back unused days” as it was before Claude Code started.');
});

// Module-level data with no step of its own: a list of plans and a dict of prices.
const CATALOG = 'export const PLANS = {\n  pro: 19,\n  team: 49,\n};\n\nexport const UNUSED = 1;\n';
const CREDIT =
  "import { PLANS } from '../billing/catalog';\n\nexport function credit(plan: string) {\n  return PLANS[plan] / 2;\n}\n";
const YEARLY_FILE =
  "export const YEARLY = ['pro', 'team'];\n\nexport function canBuyYearly(plan: string) {\n  return YEARLY.includes(plan);\n}\n";
const DATA_STEPS: StepInfo[] = [
  {
    id: 'refunds/credit/1',
    part: 'refunds',
    stage: 'credit',
    position: 1,
    file: 'src/refunds/credit.ts',
    symbol: 'credit',
    line: 3,
    what: 'Gives back half a month',
  },
  {
    id: 'pricing/yearly/1',
    part: 'pricing',
    stage: 'yearly',
    position: 1,
    file: 'src/billing/yearly.ts',
    symbol: 'canBuyYearly',
    line: 3,
    what: 'Decides who can buy yearly',
  },
];

test('module-level data (a dict of plans, a YEARLY list) lights the steps that read it, in its file or one that imports it', async () => {
  const map = withSteps(DATA_STEPS);
  const files = {
    'src/billing/catalog.ts': CATALOG,
    'src/refunds/credit.ts': CREDIT,
    'src/billing/yearly.ts': YEARLY_FILE,
  };
  const w = world(files);
  w.event('prompt', { text: 'Add a Family plan at 49 a month, and let Starter buy yearly.' });
  await w.snap('p1');
  w.edit('src/billing/catalog.ts', CATALOG.replace('  team: 49,\n', '  team: 49,\n  family: 49,\n'));
  w.edit('src/billing/yearly.ts', YEARLY_FILE.replace("['pro', 'team']", "['pro', 'team', 'starter']"));
  await w.snap('p1');
  const result = await w.run(map);
  // credit.ts was never touched: it reads PLANS from catalog.ts.
  assert.deepEqual(result.versions[1]?.steps, ['pricing/yearly/1', 'refunds/credit/1']);
  assert.deepEqual(
    result.sentences.filter((s) => s.type === 1).map((s) => s.text),
    [
      'Claude Code changed “Decides who can buy yearly” in Pricing & plans › Yearly.',
      'Claude Code changed “Gives back half a month” in Refunds › Credit.',
    ],
  );
  assert.equal(result.alsoChanged, undefined, 'catalog.ts and yearly.ts are on the map through their readers');
  // Data nobody reads stays "Also changed".
  const v = world(files);
  await v.snap('p1');
  v.edit('src/billing/catalog.ts', CATALOG.replace('UNUSED = 1', 'UNUSED = 2'));
  await v.snap('p1');
  const quiet = await v.run(map);
  assert.deepEqual(
    quiet.versions.map((x) => x.steps),
    [[]],
  );
  assert.equal(quiet.alsoChanged, 'Also changed: catalog.ts.');
});

test('one list of what needs you: the versions view shows the same items as the agent view’s panel, and no judgement of its own', async () => {
  const { versionsView } = await import('../src/history/view.ts');
  const { needsYou } = await import('../src/agentwatch/needs.ts');
  const w = world();
  w.event('prompt', { text: 'Make refunds use the plan price.' });
  await w.snap('p1');
  // A payments change with no test run after it: the panel lists nothing for this, so the
  // versions view does not either.
  w.edit(
    'src/refunds/refund.ts',
    "import { price } from '../billing/plans';\n\nexport function refund(plan: string, days: number) {\n  return price(plan) * (1 - days / 31);\n}\n",
  );
  await w.snap('p1');
  const quiet = await versionsView({
    session: { id: 'c1', agent: 'claude', title: '' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map: fakeMap,
    needs: [],
  });
  assert.equal((quiet as { footnote?: unknown }).footnote, undefined);
  assert.deepEqual(
    quiet.notes.filter((note) => note.kind !== 'beyond'),
    [],
  );
  // What the panel lists for the session is what the versions view shows, at its version.
  const base = {
    sessionId: 'c1',
    agent: 'claude' as const,
    did: 'd',
    why: 'w',
    checked: 'c',
    reply: 'r',
    question: 'q',
    log: [],
  };
  const sentences = [
    {
      ...base,
      id: 'p1',
      kind: 'promise' as const,
      ts: w.chain[1]?.ts as number,
      text: 'Claude Code said "I\'ll add a refund test next" but didn\'t add a test after that.',
    },
    {
      ...base,
      id: 'r1',
      kind: 'retries' as const,
      ts: w.chain[1]?.ts as number,
      text: 'Not a need: retries are told on their own line.',
    },
    { ...base, id: 'u1', kind: 'unchecked' as const, ts: w.chain[1]?.ts as number, text: 'You kept this one.' },
  ];
  const needs = needsYou(sentences, ['u1']);
  assert.deepEqual(
    needs.map((item) => item.id),
    ['p1'],
  );
  const view = await versionsView({
    session: { id: 'c1', agent: 'claude', title: '' },
    chain: w.chain,
    events: w.events,
    source: w.history,
    map: fakeMap,
    needs,
  });
  assert.deepEqual(
    view.notes.filter((note) => note.kind !== 'beyond').map((note) => [note.id, note.kind, note.version, note.text]),
    [['p1', 'left', 1, sentences[0]?.text]],
  );
});
