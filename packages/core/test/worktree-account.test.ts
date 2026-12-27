// biome-ignore-all lint/suspicious/noExplicitAny: hand-made changes and a model's raw answers.
// How a feature changes the system, in a few sentences for someone who does not read code
// (stages/worktree-account.ts): written once by a model from all a feature changed, with any file or
// code name refused, and what its commits say until then. Never the name of a file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { worktreeNamed } from '../src/project/worktrees.ts';
import {
  AccountStore,
  acceptAccount,
  accountFacts,
  accountKey,
  accountTask,
  plain,
  plainAccount,
  writeAccount,
} from '../src/stages/worktree-account.ts';
import { type ChangesInput, worktreeBehaviour } from '../src/stages/worktree-changes.ts';
import { PRICE, sh, type WorktreeRepo, worktreeRepo, write } from './helpers/worktree-repo.ts';

const project = createRequire(import.meta.url)('../src/project/graph.cjs');
const indexer = new project.Indexer();
const input = {
  wiring: { logic: [], ai: [] },
  indexer,
  parse: async () => undefined,
  stepOf: () => undefined,
  partName: () => undefined,
  stageName: () => undefined,
  isCode: (file: string) => file.endsWith('.ts'),
  view: (_file: string, text: string) => text,
} as unknown as ChangesInput;
const factsOf = async (repo: WorktreeRepo, name: string) => {
  const worktree = await worktreeNamed(repo.root, name);
  assert.ok(worktree);
  return accountFacts(worktree, await worktreeBehaviour(input, worktree));
};
const NAMES = /price-list|student_rules|priceList|\.(ts|md|json|yaml)\b|withDiscount|isStudent/;

test('the task has all a feature changed: its steps, what its commits say, and only what is new in its documents and settings', async () => {
  const repo = worktreeRepo();
  try {
    write(repo.cheaper, 'docs/price-list.md', '# Prices\n\nA year is 20% off.\n');
    write(repo.cheaper, 'settings.yaml', 'yearly_discount: 20\n');
    write(repo.cheaper, 'package-lock.json', '{ "made": "by a tool" }\n');
    write(repo.cheaper, 'CHANGELOG.md', 'Written at the release.\n');
    sh(repo.cheaper, 'add', '-A');
    sh(
      repo.cheaper,
      'commit',
      '-q',
      '-m',
      'Say the yearly price up front',
      '-m',
      'People asked for it.\n\nCo-Authored-By: Mina <mina@example.com>',
    );
    write(repo.cheaper, 'docs/price-list.md', '# Prices\n\nA year is 20% off.\nA month is not.\n');
    const facts = await factsOf(repo, 'feat/cheaper');
    assert.deepEqual(facts.commits, [
      { subject: 'Say the yearly price up front', body: 'People asked for it.' },
      { subject: 'Yearly plans cost less', body: '' },
    ]);
    assert.deepEqual(facts.texts, [
      { kind: 'document', lines: ['# Prices', 'A year is 20% off.', 'A month is not.'] },
      { kind: 'setting', lines: ['yearly_discount: 20'] },
    ]);
    assert.deepEqual([facts.quiet, facts.names.includes('price-list')], [false, true]);
    const { prompt, asked } = accountTask(facts);
    assert.deepEqual(
      asked.map((one) => one.symbol),
      ['withDiscount'],
    );
    for (const said of [/Yearly plans cost less/, /A month is not\./, /Change 1:/, /do not read code/, /never a file/i])
      assert.match(prompt, said);
    assert.doesNotMatch(
      prompt,
      /price-list|mina@|by a tool|at the release|shop-cheaper/,
      'no names of files, nothing of who, and nothing a tool wrote',
    );
    // The same changes are the same task; another change is another.
    assert.equal(accountKey(facts), accountKey(await factsOf(repo, 'feat/cheaper')));
    write(repo.cheaper, 'src/price.ts', PRICE.replace('0.9', '0.7'));
    assert.notEqual(accountKey(facts), accountKey(await factsOf(repo, 'feat/cheaper')));
  } finally {
    repo.done();
  }
});

test('a sentence that names a file or code is left out, and nothing takes its place', async () => {
  for (const text of [
    'It changes store.ts.',
    'It changes live-alerts.md.',
    'The loadPlan step asks twice',
    'Reads src/price before it answers',
    'Calls withDiscount() for a year',
    'The price-list says it first',
    'Costs less now',
  ])
    assert.equal(plain(text, ['price-list']), false, text);
  assert.ok(plain('A student pays 15% less for a short plan, and/or a year.', ['price-list']));
  const changes = [{ key: 'a' }, { key: 'b' }] as any[];
  assert.deepEqual(
    acceptAccount(
      {
        account: [
          { text: '- A student pays 5% less for a **short** plan', steps: [1, 2, 2, 9] },
          { text: 'It changes store.ts.', steps: [1] },
          { text: 'a student pays 5% less for a short plan', steps: [] },
          { text: 'A refund over 100 waits for a person.', steps: [] },
        ],
      },
      changes,
    ),
    [
      { text: 'A student pays 5% less for a short plan.', keys: ['a', 'b'] },
      { text: 'A refund over 100 waits for a person.', keys: [] },
    ],
  );
  assert.throws(
    () => acceptAccount({ account: [{ text: 'It changes store.ts.', steps: [1] }] }, changes),
    /no file, function or variable names/,
  );
  // A word of the trade: its line goes when enough is said without it.
  const said = (...texts: string[]) =>
    acceptAccount({ account: texts.map((text) => ({ text, steps: [] })) }, changes).map((one) => one.text);
  const hooks = 'Agents without hooks get one line.';
  assert.deepEqual(said('A student pays less.', hooks), ['A student pays less.', hooks]);
  assert.equal(
    said('A student pays less.', hooks, 'A teacher pays in full.', 'A price holds one day.').includes(hooks),
    false,
  );
  assert.deepEqual(acceptAccount({ account: [] }, changes), [], 'nothing behaves differently: that is an answer');
});

test('without a model: what the commits say, else what was written on the steps; never a file’s name', async () => {
  const repo = worktreeRepo();
  try {
    for (const subject of [
      'feat(price): students pay less for a short plan (#12)',
      'wip',
      'Rename price-list.md',
      'chore: tidy the settings of the linter',
      'Fix loadPlan',
    ])
      sh(repo.cheaper, 'commit', '-q', '--allow-empty', '-m', subject);
    assert.deepEqual(await plainAccountOf(repo, 'feat/cheaper'), [
      'Students pay less for a short plan.',
      'Yearly plans cost less.',
    ]);
    // Nothing committed: the students' feature has one step its author wrote on, and one with no word on it.
    assert.deepEqual(await plainAccountOf(repo, 'students'), []);
    write(
      repo.students,
      'src/student_rules.ts',
      '/** Asks a student for their school before the first order. */\nexport function school(who) {\n  const a = who;\n  const b = a;\n  return b;\n}\n',
    );
    assert.deepEqual(await plainAccountOf(repo, 'students'), [
      'Asks a student for their school before the first order.',
    ]);
  } finally {
    repo.done();
  }
});
const plainAccountOf = async (repo: WorktreeRepo, name: string) => {
  const lines = plainAccount(await factsOf(repo, name)).map((one) => one.text);
  for (const line of lines) assert.doesNotMatch(line, NAMES);
  return lines;
};

test('only documents and tests: the program itself is as it was', async () => {
  const repo = worktreeRepo();
  try {
    sh(repo.cheaper, 'reset', '-q', '--hard', 'main');
    write(repo.cheaper, 'docs/live-alerts.md', 'How alerts will work one day.\n');
    write(repo.cheaper, 'test/more.test.ts', 'export const a = 1;\n');
    const facts = await factsOf(repo, 'feat/cheaper');
    assert.equal(facts.quiet, true);
    assert.deepEqual(plainAccount(facts), []);
  } finally {
    repo.done();
  }
});

test('the account is written once for a set of changes, outside the repo; the last one stands while a newer one is written', async () => {
  const repo = worktreeRepo();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-accounts-')));
  try {
    const facts = await factsOf(repo, 'students'),
      key = accountKey(facts),
      store = new AccountStore(repo.root, { home });
    assert.equal(store.find('students', key), undefined);
    const prompts: string[] = [];
    const answers = [
      '{"account": [{"text": "It changes src/price.ts.", "steps": [1]}]}',
      '```json\n{"account": [{"text": "Everyone pays 5% less for a short plan.", "steps": [1]}]}\n```',
    ];
    const lines = await writeAccount({
      root: repo.root,
      name: 'students',
      facts,
      home,
      ask: async (prompt) => (prompts.push(prompt), answers[prompts.length - 1] ?? ''),
    });
    assert.deepEqual(lines, [{ text: 'Everyone pays 5% less for a short plan.', keys: [facts.changes[0]?.key] }]);
    assert.match(prompts[1] ?? '', /Your last answer was refused: no file, function or variable names/);
    assert.deepEqual(store.find('students', key), { lines, current: true });
    // The code moved on: it still stands for a while, then it is shown until there is a newer one.
    assert.deepEqual(store.find('students', 'other'), { lines, current: true });
    assert.deepEqual(store.find('students', 'other', Date.now() + 3_600_000), { lines, current: false });
    assert.equal(store.find('cheaper', 'other'), undefined);
    assert.deepEqual(fs.readdirSync(home), ['worktree-accounts']);
    assert.equal(
      await writeAccount({ root: repo.root, name: 'cheaper', facts, home, ask: async () => 'no' }),
      undefined,
    );
    assert.equal(store.find('cheaper', 'other'), undefined, 'a bad answer is not kept');
  } finally {
    repo.done();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
