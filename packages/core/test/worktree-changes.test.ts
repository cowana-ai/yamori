// biome-ignore-all lint/suspicious/noExplicitAny: hand-made wiring and a model's raw answers.
// What a worktree changes in how the program behaves (stages/worktree-changes.ts): every changed
// function against the commit it left, not committed work and new functions included; and the pair
// of short sentences a model writes for each, kept once, with code names refused.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { worktreeNamed } from '../src/project/worktrees.ts';
import {
  acceptChanges,
  ChangeWordsStore,
  changesTask,
  changeWords,
  type StepChange,
  worktreeBehaviour,
} from '../src/stages/worktree-changes.ts';
import { worktreeRepo } from './helpers/worktree-repo.ts';

const require = createRequire(import.meta.url);
const project = require('../src/project/graph.cjs');
const indexer = new project.Indexer();
const grammars = project.GRAMMAR_FOR as Record<string, string>;
const STEPS: Record<string, { part: string; stage: string; what: string }> = {
  'src/price.ts#priceOf': { part: 'shop', stage: 'pricing', what: 'Works out the price for some months' },
  'src/price.ts#withDiscount': { part: 'shop', stage: 'pricing', what: 'Takes 10% off a full year' },
};
const input = () => {
  const fn = (file: string, symbol: string, calls: string[] = []) => ({
    key: `${file}#${symbol}`,
    file,
    symbol,
    line: 1,
    end: 5,
    part: 'shop',
    calls: calls.map((key) => ({ key, line: 2 })),
  });
  return {
    wiring: {
      logic: [fn('src/price.ts', 'priceOf', ['src/price.ts#withDiscount']), fn('src/price.ts', 'withDiscount')],
      ai: [],
    } as any,
    indexer,
    parse: async (file: string, text: string) => {
      const grammar = grammars[path.extname(file)];
      if (!grammar) return undefined;
      const { parser } = await indexer.language(grammar);
      return parser.parse(text);
    },
    stepOf: (file: string, symbol: string) => STEPS[`${file}#${symbol}`],
    partName: () => 'Shop',
    stageName: () => 'Work out the price',
    isCode: (file: string) => !!grammars[path.extname(file)],
    view: (_file: string, text: string) => text,
  };
};

test('a worktree’s changes: a changed step with the map’s words, a new function, and nothing that did not change', async () => {
  const repo = worktreeRepo();
  try {
    const students = await worktreeNamed(repo.root, 'students');
    assert.ok(students?.forkedAt, 'when it left the line it was cut from');
    const changes = await worktreeBehaviour(input(), students as any);
    assert.deepEqual(
      changes.map((one) => [one.symbol, one.part, one.stage, one.words, one.added, one.affects]),
      [
        ['withDiscount', 'shop', 'pricing', 'Takes 10% off a full year', undefined, 1],
        ['isStudent', undefined, undefined, undefined, true, 0],
      ],
    );
    // Committed work counts the same way.
    const cheaper = await worktreeNamed(repo.root, 'feat/cheaper');
    assert.deepEqual(
      (await worktreeBehaviour(input(), cheaper as any)).map((one) => one.symbol),
      ['withDiscount'],
    );
    assert.equal(await worktreeNamed(repo.root, 'nobody'), undefined);
  } finally {
    repo.done();
  }
});

test('a part with many changes does not leave another without a sentence', async () => {
  const repo = worktreeRepo();
  try {
    const [one] = await worktreeBehaviour(input(), (await worktreeNamed(repo.root, 'feat/cheaper')) as any);
    assert.ok(one);
    const many = Array.from({ length: 20 }, (_, at) => ({ ...one, key: `a${at}` }));
    const { asked } = changesTask([...many, { ...one, key: 'b0', part: 'mail' }, { ...one, key: 'b1', part: 'mail' }]);
    assert.equal(asked.length, 22, 'few enough: all of them');
    assert.equal(changesTask(Array.from({ length: 50 }, (_, at) => ({ ...one, key: `c${at}` }))).asked.length, 40);
    assert.deepEqual(
      asked.slice(0, 5).map((change) => change.key),
      ['a0', 'b0', 'a1', 'b1', 'a2'],
    );
  } finally {
    repo.done();
  }
});

test('every step gets its words, a few at a time, each lot shown as it comes', async () => {
  const repo = worktreeRepo();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-words-')));
  try {
    const [one] = await worktreeBehaviour(input(), (await worktreeNamed(repo.root, 'feat/cheaper')) as any);
    assert.ok(one);
    const many = Array.from({ length: 90 }, (_, at) => ({ ...one, key: `a${at}` }));
    const lots: number[] = [];
    const seen: number[] = [];
    let answers = true;
    const ask = async (prompt: string) => {
      const count = prompt.match(/^Change \d+:/gm)?.length ?? 0;
      lots.push(count);
      if (!answers) throw new Error('not signed in');
      return JSON.stringify({
        changes: Array.from({ length: count }, (_, at) => ({
          n: at + 1,
          was: null,
          now: 'Takes a fifth off every year',
        })),
      });
    };
    const words = await changeWords({
      root: repo.root,
      changes: many,
      ask,
      home,
      onWords: (now) => seen.push(Object.keys(now).length),
    });
    assert.deepEqual([lots, seen, Object.keys(words ?? {}).length], [[40, 40, 10], [40, 80], 90]);
    // One step changed since: one is asked about.
    lots.length = 0;
    await changeWords({ root: repo.root, changes: [...many.slice(1), { ...one, key: 'a0', added: true }], ask, home });
    assert.deepEqual(lots, [1]);
    // It does not answer: the rest is not tried, and what was said stands.
    lots.length = 0;
    answers = false;
    const others = Array.from({ length: 50 }, (_, at) => ({ ...one, key: `b${at}` }));
    assert.equal(await changeWords({ root: repo.root, changes: others, ask, home }), undefined);
    assert.deepEqual(lots, [40, 40]);
  } finally {
    repo.done();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the words: a pair for each change, asked once, a sentence with a code name left out', async () => {
  const repo = worktreeRepo();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-words-')));
  try {
    const changes = await worktreeBehaviour(input(), (await worktreeNamed(repo.root, 'students')) as any);
    const task = changesTask(changes);
    assert.match(task.prompt, /Change 1: "Takes 10% off a full year", in Shop › Work out the price\./);
    assert.match(task.prompt, /Change 2: a helper with no description \(new\)\./);
    assert.doesNotMatch(task.prompt, /shop-cheaper|students/, 'nothing about where it is');

    let asks = 0;
    const ask = async () => {
      asks++;
      return JSON.stringify({
        changes: [
          { n: 1, was: 'Shorter plans cost the full amount', now: 'Shorter plans get 5% off' },
          { n: 2, was: null, now: 'Tells a student by the end of their mail address' },
        ],
      });
    };
    assert.match(task.prompt, /at most 10 words: it is one line of a list/);
    const words = await changeWords({ root: repo.root, name: 'students', changes, ask, home });
    assert.deepEqual(words, {
      'src/price.ts#withDiscount': { was: 'Shorter plans cost the full amount', now: 'Shorter plans get 5% off' },
      'src/students.ts#isStudent': { now: 'Tells a student by the end of their mail address' },
    });
    assert.deepEqual(await changeWords({ root: repo.root, changes, ask, home }), words);
    assert.equal(asks, 1, 'kept outside the repo, each step by its change');
    assert.deepEqual(await changeWords({ root: repo.root, changes: [], home }), {});
    // The changes are others by now: what was last said of those still there, for that worktree only.
    const store = new ChangeWordsStore(repo.root, { home });
    assert.deepEqual(store.read(changes, 'students'), { words, last: {}, missing: [] });
    const [price, mail] = changes as [StepChange, StepChange];
    const again = { ...mail, code: { ...mail.code, diff: [...mail.code.diff, '+ another line'] } };
    const pupil = { now: 'Tells a student by the end of their mail address' };
    assert.deepEqual(store.read([price, again], 'students'), {
      words: { [price.key]: words['src/price.ts#withDiscount'] },
      last: { [mail.key]: pupil },
      missing: [again],
    });
    assert.deepEqual(store.read([price, again], 'shop-cheaper').last, {});
    // Only the step that changed again is asked about; one with no fit sentence is not asked for ever.
    const prompts: string[] = [];
    const none = async (prompt: string) => (
      prompts.push(prompt),
      '{"changes": [{"n": 1, "was": null, "now": "Calls is_student for every mail"}, {"n": 2, "was": null, "now": "Never asked about"}]}'
    );
    assert.equal(
      await changeWords({ root: repo.root, name: 'students', changes: [price, again], ask: none, home }),
      undefined,
    );
    assert.equal(prompts.length, 2, 'the one step, and once more with why it was refused');
    assert.doesNotMatch(prompts[0] ?? '', /Takes 10% off a full year/);

    // Code names are refused sentence by sentence; tidying is said as such, but never of a new step.
    assert.deepEqual(
      acceptChanges(
        {
          changes: [
            { n: 1, was: 'Calls withDiscount() first', now: null },
            { n: 2, was: null, now: null },
            { n: 9, was: null, now: 'Nothing this refers to' },
          ],
        },
        task.asked,
      ),
      { 'src/price.ts#withDiscount': { same: true } },
    );
    // One that only supports another change is told apart; left unsaid, it is a change.
    assert.deepEqual(
      acceptChanges(
        {
          changes: [
            { n: 1, was: null, now: 'Reads the price list twice', noticed: false },
            { n: 2, was: null, now: 'Students pay a fifth less', noticed: true },
          ],
        },
        task.asked,
      ),
      {
        'src/price.ts#withDiscount': { now: 'Reads the price list twice', inner: true },
        'src/students.ts#isStudent': { now: 'Students pay a fifth less' },
      },
    );
    assert.throws(
      () => acceptChanges({ changes: [{ n: 1, was: null, now: 'It runs is_student now for every mail' }] }, task.asked),
      /no function, file or variable names/,
    );
    // An answer that stays wrong leaves no words: the facts stand.
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-words-')));
    let tries = 0;
    assert.equal(
      await changeWords({ root: repo.root, changes, home: other, ask: async () => (tries++, '{"changes": []}') }),
      undefined,
    );
    assert.equal(tries, 2);
    fs.rmSync(other, { recursive: true, force: true });
  } finally {
    repo.done();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
