// biome-ignore-all lint/suspicious/noExplicitAny: hand-made wiring and an untyped store.
// What a commit changed in how the program behaves, read from the code with no model: only changes
// that many functions run, or more than one part, are kept; comment-only changes are skipped; the
// decisions in a function are read before and after; AI calls it makes or whose prompt it feeds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BEHAVIOUR_LIMITS, behaviourOf, behaviourSentence, decisionChanges } from '../src/stages/behaviour.ts';
import { askAboutCommits, codeFile, LAST_KEY } from '../src/stages/behaviour-commits.ts';
import { acceptWords, behaviourWords, WordsStore, wordsKey } from '../src/stages/behaviour-words.ts';

const require = createRequire(import.meta.url);
const project = require('../src/project/graph.cjs');
const indexer = new project.Indexer();
const parse = async (file: string, text: string) => {
  const grammar = (project.GRAMMAR_FOR as Record<string, string>)[path.extname(file)];
  if (!grammar) return undefined;
  const { parser } = await indexer.language(grammar);
  return parser.parse(text);
};

const BEFORE = [
  'def load(path):',
  '    text = read(path)',
  '    return text',
  '',
  '',
  'def tidy(words):',
  '    # trims the words',
  '    return words.strip()',
  '',
  '',
  'def leaf(x):',
  '    return x + 1',
  '',
].join('\n');
const AFTER = [
  'def load(path):',
  '    text = read(path)',
  '    if not text:',
  '        raise ValueError("the price list is blank")',
  '    return text.strip()',
  '',
  '',
  'def tidy(words):',
  '    # trims the words at both ends',
  '    return words.strip()',
  '',
  '',
  'def leaf(x):',
  '    return x + 2',
  '',
].join('\n');

// load() is run by 12 functions in two parts; leaf() by one; tidy() changes a comment only. The
// writer's AI call builds its prompt with build(), which runs load().
function wiring() {
  const fn = (file: string, symbol: string, part: string, calls: string[] = [], extra: any = {}) => ({
    key: `${file}#${symbol}`,
    file,
    symbol,
    line: 1,
    end: 5,
    part,
    calls: calls.map((key) => ({ key, line: 2 })),
    ...extra,
  });
  const logic: any[] = [
    fn('lib.py', 'load', 'shared'),
    fn('lib.py', 'tidy', 'shared'),
    fn('lib.py', 'leaf', 'shared'),
    fn('app.py', 'one', 'reader', ['lib.py#leaf']),
    fn('writer.py', 'build', 'writer', ['lib.py#load']),
    fn('writer.py', 'write', 'writer', ['writer.py#build'], { ai: [{ id: 'ai-writer', line: 3 }] }),
  ];
  for (let index = 0; index < 11; index++)
    logic.push(fn(`r${index}.py`, `step${index}`, index < 6 ? 'reader' : 'writer', ['lib.py#load']));
  const site = { file: 'writer.py', line: 3, symbol: 'write' };
  const id = require('node:crypto')
    .createHash('sha1')
    .update(`${site.file}:${site.line}:${site.symbol}`)
    .digest('hex')
    .slice(0, 12);
  for (const one of logic) if (one.ai) one.ai = [{ id, line: 3 }];
  return {
    id,
    wiring: {
      logic,
      ai: [{ site, via: 'sdk', calls: [], models: [{ value: 'vendor/fast-model' }], prompts: [], output: 'text' }],
      lineage: {
        [id]: {
          id,
          file: 'writer.py',
          line: 3,
          callee: 'chat',
          nodes: 3,
          computed: 0,
          parts: [
            {
              name: 'user',
              from: { kind: 'built', symbol: 'build', key: 'writer.py#build', file: 'writer.py', line: 2 },
            },
          ],
        },
      },
    } as any,
  };
}
const names: Record<string, string> = { shared: 'Shared', reader: 'Reader', writer: 'Writer' };
const common = {
  indexer,
  parse,
  stepOf: (file: string, symbol: string) =>
    symbol === 'load'
      ? { part: 'shared', stage: 'inputs', what: 'Reads the price list' }
      : symbol === 'write'
        ? { part: 'writer', stage: 'draft', what: 'Asks the AI writer for a draft' }
        : undefined,
  partName: (id: string) => names[id],
  stageName: (_part: string, stage: string) => ({ inputs: 'Gather inputs', draft: 'Draft' })[stage],
};

test('a change many functions run is kept; a leaf is not; a comment-only change is skipped', async () => {
  const { wiring: wired, id } = wiring();
  const result = await behaviourOf({
    ...common,
    commit: 'abc',
    wiring: wired,
    files: [{ file: 'lib.py', before: BEFORE, after: AFTER }],
  });
  assert.ok(result);
  assert.deepEqual(
    result.changes.map((change) => change.symbol),
    ['load'],
    'leaf (1 function) and tidy (a comment) are left out',
  );
  const [load] = result.changes;
  assert.equal(load?.affects, 13, 'build, write and the 11 steps');
  assert.deepEqual(load?.parts.map((part) => part.name).sort(), ['Reader', 'Shared', 'Writer']);
  assert.equal(load?.words, 'Reads the price list');
  assert.deepEqual(load?.ai, [
    {
      id,
      symbol: 'write',
      file: 'writer.py',
      words: 'Asks the AI writer for a draft',
      models: ['fast-model'],
      how: 'feeds',
    },
  ]);
  assert.deepEqual(
    load?.decisions.map((one) => [one.change, one.kind]),
    [['added', 'check']],
  );
  assert.match(load?.decisions[0]?.after ?? '', /blank/);
  assert.ok(load?.code.raises, 'the code facts stay for "See the code"');
  assert.equal(
    behaviourSentence(result),
    'This changes how Shared, Writer and Reader work: 13 functions run the changed code, and it reaches 1 AI call.',
  );
  // With a higher bar and one part only, nothing is important.
  const one = wiring().wiring;
  for (const fn of one.logic) fn.part = 'shared';
  assert.equal(
    await behaviourOf({
      ...common,
      commit: 'abc',
      wiring: one,
      files: [{ file: 'lib.py', before: BEFORE, after: AFTER }],
      minFunctions: 20,
    }),
    undefined,
  );
  assert.equal(BEHAVIOUR_LIMITS.functions, 10);
});

test('decisions before → after: unchanged, changed, removed, added', () => {
  assert.deepEqual(
    decisionChanges(
      [
        { kind: 'check', text: 'Stops when the file is missing' },
        { kind: 'limit', text: 'At most 3 tries' },
        { kind: 'choice', text: 'When kind is a, b or c' },
      ],
      [
        { kind: 'check', text: 'Stops when the file is missing' },
        { kind: 'limit', text: 'At most 5 tries' },
        { kind: 'retry', text: 'Tries again on a timeout' },
      ],
    ),
    [
      { change: 'changed', kind: 'limit', before: 'At most 3 tries', after: 'At most 5 tries' },
      { change: 'removed', kind: 'choice', before: 'When kind is a, b or c' },
      { change: 'added', kind: 'retry', after: 'Tries again on a timeout' },
    ],
  );
});

test('each new commit with an important change becomes one question, with who made it; asked once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-behaviour-'));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    run('init', '-q');
    run('config', 'user.email', 'me@example.com');
    run('config', 'user.name', 'Me');
    fs.writeFileSync(path.join(root, 'lib.py'), BEFORE);
    fs.writeFileSync(path.join(root, 'notes.md'), 'notes\n');
    run('add', '-A');
    run('commit', '-q', '-m', 'Start');
    const meta = new Map<string, string>([[LAST_KEY, run('rev-parse', 'HEAD')]]);
    const db = {
      readOnly: false,
      meta: (key: string) => meta.get(key),
      setMeta: (key: string, value: string) => meta.set(key, value),
    };
    const added: any[] = [];
    const questions = { add: (finding: any) => (added.push(finding), added.length) };
    const input = {
      ...common,
      root,
      db,
      questions,
      wiring: wiring().wiring,
      isCode: codeFile(project.GRAMMAR_FOR),
      view: (_file: string, text: string) => text,
    };
    fs.writeFileSync(path.join(root, 'lib.py'), AFTER);
    run('commit', '-q', '-am', 'Stop on a blank price list');
    fs.writeFileSync(path.join(root, 'notes.md'), 'more notes\n');
    run('commit', '-q', '-am', 'Notes only');
    assert.equal(await askAboutCommits(input as any), 1, 'the notes commit changes no code');
    const [question] = added;
    assert.equal(question.kind, 'behaviour');
    assert.equal(question.key, `behaviour:${run('rev-parse', 'HEAD~1')}`);
    assert.equal(question.detail.origin.subject, 'Stop on a blank price list');
    assert.equal(question.detail.origin.mine, true);
    assert.equal(question.detail.origin.author, 'Me');
    assert.deepEqual(
      question.detail.behaviour.changes.map((change: any) => change.symbol),
      ['load'],
    );
    assert.deepEqual(question.place, { part: 'shared', stage: 'inputs', file: 'lib.py', line: 1, symbol: 'load' });
    assert.doesNotMatch(
      question.template,
      /load|lib\.py|\(\)/,
      'no code names in the words shown before the model writes',
    );
    assert.equal(meta.get(LAST_KEY), run('rev-parse', 'HEAD'));
    assert.equal(await askAboutCommits(input as any), 0, 'nothing new: nothing asked');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// --- the casual words (behaviour-words.ts) ---
const commitFacts = (): any => ({
  commit: 'abc',
  changes: [
    {
      key: 'lib.py#load',
      file: 'lib.py',
      symbol: 'load',
      line: 1,
      part: 'shared',
      stage: 'inputs',
      words: 'Reads the price list',
      affects: 13,
      parts: [
        { id: 'shared', name: 'Shared' },
        { id: 'writer', name: 'Writer' },
      ],
      stages: [{ part: 'shared', stage: 'inputs', name: 'Gather inputs' }],
      ai: [
        {
          id: 'x',
          symbol: 'write',
          file: 'writer.py',
          words: 'Asks the AI writer for a draft',
          models: ['fast-model'],
          how: 'feeds',
        },
      ],
      decisions: [{ change: 'added', kind: 'check', after: 'Rejects when not text: "the price list is blank"' }],
      code: {
        fn: 'load()',
        file: 'lib.py',
        diff: ['+     if not text:', '+         raise ValueError("the price list is blank")'],
        callers: [],
      },
    },
  ],
});

test('the words read like a person and name no code: headers, lists and code names are refused', () => {
  const good = {
    message:
      "Heads up: the price list reader now stops if the list is blank (it used to carry on), and the writer's draft depends on it.",
    question: 'Should a blank list really stop the writer?',
  };
  assert.deepEqual(acceptWords(good), good);
  assert.deepEqual(acceptWords({ ...good, question: null }), { message: good.message });
  for (const [bad, why] of [
    [{ ...good, message: 'BEHAVIOUR CHANGE: the reader now stops on a blank price list and more.' }, /headers/],
    [{ ...good, message: '- the reader now stops on a blank price list\n- the writer waits' }, /headers/],
    [
      { ...good, message: 'Heads up: load_prices now stops when the list is blank, so the writer may fail.' },
      /no function/,
    ],
    [
      { ...good, message: 'Heads up: loadPrices now stops when the list is blank, so the writer may fail.' },
      /no function/,
    ],
    [{ ...good, message: 'Heads up: load() now stops when the list is blank, so the writer may fail.' }, /no function/],
    [{ ...good, message: 'Heads up: lib.py now stops when the list is blank, so the writer may fail.' }, /no function/],
    [{ ...good, message: 'Too short now.' }, /too short/],
    [{ ...good, question: 'Is it fine' }, /question/],
    [{ ...good, question: 'Want me to check the old lists?' }, /never offer/],
  ] as const)
    assert.throws(() => acceptWords(bad), why, JSON.stringify(bad));
});

test('the words: asked once with the facts, refused answers retried once, then cached; none without a model', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-words-'));
  const mine = path.join(home, 'project'),
    other = path.join(home, 'other');
  fs.mkdirSync(mine);
  fs.mkdirSync(other);
  try {
    const behaviour = commitFacts();
    const origin = { commit: 'abc', subject: 'Stop on a blank price list', author: 'Me', mine: true };
    const prompts: string[] = [];
    const replies = [
      JSON.stringify({
        message: 'BEHAVIOUR CHANGE: load() now raises on blank input in the shared part.',
        question: null,
      }),
      JSON.stringify({
        message: 'Heads up: the price list reader now stops when the list is blank, and the writer drafts from it.',
        question: 'Want the writer to stop too?',
      }),
    ];
    const ask = async (prompt: string) => {
      prompts.push(prompt);
      return replies.shift() as string;
    };
    const words = await behaviourWords({ root: mine, behaviour, origin, ask, home });
    assert.deepEqual(words, {
      message: 'Heads up: the price list reader now stops when the list is blank, and the writer drafts from it.',
      question: 'Want the writer to stop too?',
    });
    assert.equal(prompts.length, 2, 'one retry');
    assert.match(prompts[1] ?? '', /Your last answer was refused: write it as a message to a person/);
    const task = prompts[0] ?? '';
    assert.match(task, /The commit: "Stop on a blank price list" by you \(the reader\)\./);
    assert.match(task, /Change 1: "Reads the price list", in Shared › Gather inputs\./);
    assert.match(task, /13 functions run it, in Shared and Writer/);
    assert.match(task, /It feeds what this AI call is sent: "Asks the AI writer for a draft" \(fast-model\)/);
    assert.match(task, /A new decision: Rejects when not text/);
    assert.match(task, /Never write a function, file, variable or class name/);
    assert.deepEqual(
      await behaviourWords({ root: mine, behaviour, origin, ask: async () => assert.fail('cached'), home }),
      words,
      'the same commit is never asked twice',
    );
    assert.deepEqual(new WordsStore(mine, { home }).get(wordsKey(behaviour, origin)), words);
    assert.equal(
      await behaviourWords({ root: other, behaviour, origin, home }),
      undefined,
      'no model (an untrusted folder): no words',
    );
    const failing = await behaviourWords({ root: other, behaviour, origin, ask: async () => '{"message": "x"}', home });
    assert.equal(failing, undefined, 'two refused answers: the plain sentence stands');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
