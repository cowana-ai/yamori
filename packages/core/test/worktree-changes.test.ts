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
import { acceptChanges, changesTask, changeWords, worktreeBehaviour } from '../src/stages/worktree-changes.ts';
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
    const words = await changeWords({ root: repo.root, changes, ask, home });
    assert.deepEqual(words, {
      'src/price.ts#withDiscount': { was: 'Shorter plans cost the full amount', now: 'Shorter plans get 5% off' },
      'src/students.ts#isStudent': { now: 'Tells a student by the end of their mail address' },
    });
    assert.deepEqual(await changeWords({ root: repo.root, changes, ask, home }), words);
    assert.equal(asks, 1, 'kept outside the repo, by the task');
    assert.deepEqual(await changeWords({ root: repo.root, changes: [], home }), {});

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
