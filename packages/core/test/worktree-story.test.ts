// What a feature changes in a part of the map, before and after (stages/worktree-story.ts): the words have to
// agree with the kind of change, something added never reads as if the old thing were gone, what was before is
// never made up, and no file or code name gets through. And the one casual line of each part (part-lines.ts),
// and where code that was moved is on the map (moved-steps.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { movedFiles, movedStep } from '../src/stages/moved-steps.ts';
import { acceptLines, type LinePart, linesTask, PartLines, partLines } from '../src/stages/part-lines.ts';
import type { StepChange } from '../src/stages/worktree-changes.ts';
import {
  acceptStory,
  disagrees,
  type PartStory,
  plainPart,
  type StoryFacts,
  type StoryPart,
  StoryStore,
  storyKey,
  storyTask,
  wholeStory,
  writeStory,
} from '../src/stages/worktree-story.ts';
import { sh, worktreeRepo, write } from './helpers/worktree-repo.ts';

const code = (...diff: string[]) => ({ fn: 'offer', file: 'src/setup.ts', callers: [], diff });
const change = (key: string, over: Partial<StepChange> = {}): StepChange => ({
  key,
  file: 'src/setup.ts',
  symbol: key,
  line: 1,
  part: 'setup',
  stage: 'offer',
  words: 'Offers the tools you can connect',
  affects: 1,
  parts: [{ id: 'setup', name: 'Setup' }],
  stages: [],
  ai: [],
  decisions: [],
  code: code('- offer(claude)', '+ offer(claude, cursor)'),
  ...over,
});
const setup: StoryPart = { id: 'setup', name: 'Setup', what: 'Connects your tools', changes: [change('offer')] };
const receipt: StoryPart = { id: 'receipt', name: 'Receipt', changes: [change('print', { part: 'receipt' })] };
const facts = (parts = [setup, receipt]): StoryFacts => ({
  parts,
  words: {
    offer: { was: 'Offered Claude and ChatGPT', now: 'Offers Claude, ChatGPT and Cursor' },
    print: { was: 'Printed the receipt', now: 'Sends the receipt by email' },
  },
  names: ['offerTools'],
  account: ['You can connect Cursor.'],
});
const ADDED = {
  n: 1,
  kind: 'added',
  line: 'Setup still offers Claude and ChatGPT, and now also Cursor.',
  before: 'The setup screen offered Claude and ChatGPT.',
  after: 'The setup screen still offers Claude and ChatGPT, and now also Cursor.',
  runs: 'When you open setup, Cursor is shown beside the other two. They still work as before.',
};
const REPLACED = {
  n: 2,
  kind: 'replaced',
  line: 'Your receipt comes by email instead of on paper.',
  before: 'Your receipt was printed.',
  after: 'Your receipt is no longer printed. It comes by email instead.',
  runs: 'When you have paid, the receipt is written and sent to your mail address.',
};
const home = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-story-')));

test('an addition says that the old thing still happens and the new one was added; one that reads as a replacement is refused', () => {
  const kinds = (row: object) => disagrees(row as PartStory);
  assert.equal(kinds(ADDED), undefined);
  // "Offers only Cursor", as it was first told: true of the new thing, and wrong about the old.
  assert.match(kinds({ ...ADDED, after: 'The setup screen offers Cursor.' }) ?? '', /"still" happens and what "also"/);
  assert.match(
    kinds({ ...ADDED, after: 'It still opens, and also offers Cursor instead of Claude.' }) ?? '',
    /must not say that the old thing is gone/,
  );
  assert.match(kinds({ ...ADDED, line: 'Setup offers Cursor.' }) ?? '', /"line"/);
  assert.match(kinds({ ...ADDED, runs: 'Setup shows Cursor.' }) ?? '', /"runs"/, 'how it runs has to agree');
  assert.match(
    kinds({ ...ADDED, runs: 'Cursor is also shown. Claude is no longer there.' }) ?? '',
    /old thing is gone/,
  );
  // Something replaced says plainly that the old thing is gone, and what it was.
  assert.equal(kinds(REPLACED), undefined);
  assert.match(kinds({ ...REPLACED, after: 'It comes by email.' }) ?? '', /"no longer" or "instead"/);
  assert.match(kinds({ ...REPLACED, before: undefined }) ?? '', /not known/);
  assert.equal(
    kinds({ kind: 'new', line: 'a', before: 'There was no such list.', after: 'You see a list of orders.', runs: 'a' }),
    undefined,
  );
  assert.match(
    kinds({ kind: 'new', before: 'The list showed two orders.', after: 'You see a list of orders.' }) ?? '',
    /no such thing/,
  );
  assert.match(kinds({ kind: 'inside', after: 'It is faster.' }) ?? '', /still works the same/);
  assert.match(
    kinds({ kind: 'inside', before: 'It stays the same.', after: 'It stays the same.' }) ?? '',
    /must not be the same/,
  );
});

test('the question has every part with what each step did and does, and nothing of where it is; a refused part is asked for again, with why', async () => {
  const at = home();
  try {
    const task = storyTask(facts());
    assert.match(
      task.prompt,
      /PART 1: "Setup" \(Connects your tools\)[\s\S]*Did: "Offered Claude and ChatGPT"[\s\S]*Does now: "Offers Claude, ChatGPT and Cursor"[\s\S]*PART 2: "Receipt"/,
    );
    assert.match(task.prompt, /You can connect Cursor\./);
    assert.doesNotMatch(task.prompt, /src\/setup|feature-x/);
    // Lines only added: what it did, it still does.
    assert.doesNotMatch(task.prompt, /Lines were only added/);
    const more = { ...setup, changes: [change('offer', { code: code('+ offer(cursor)') })] };
    assert.match(storyTask(facts([more])).prompt, /Lines were only added to it, none taken out/);

    const prompts: string[] = [];
    const ask = async (prompt: string) => {
      prompts.push(prompt);
      const first = prompts.length === 1 ? { ...ADDED, after: 'The setup screen offers Cursor.' } : ADDED;
      return JSON.stringify({ about: 'This job is changing which tools you can connect.', parts: [first, REPLACED] });
    };
    const story = await writeStory({ root: at, name: 'feature-x', facts: facts(), ask, home: at });
    assert.equal(prompts.length, 2);
    assert.match(prompts[1] ?? '', /Your last answer was refused: part 1: "after" of something added/);
    assert.equal(story?.about, 'which tools you can connect', 'it ends the sentence “… is changing”');
    assert.deepEqual(story?.parts.map((one) => [one.part, one.kind, one.before, one.after]).sort(), [
      ['receipt', 'replaced', REPLACED.before, REPLACED.after],
      ['setup', 'added', ADDED.before, ADDED.after],
    ]);
    // Kept outside the repo by what it was asked; a while after the code changed again, still said.
    const store = new StoryStore(at, { home: at });
    assert.deepEqual(store.find('feature-x', storyKey(facts())), { story, current: true });
    assert.deepEqual(store.find('feature-x', 'another'), { story, current: true });
    assert.equal(store.find('feature-x', 'another', Date.now() + 11 * 60_000)?.current, false);
    assert.equal(store.find('other', 'another'), undefined, 'never of another feature');
    // No answer: nothing is kept, and what is known without a model stands.
    const none = async () => {
      throw new Error('not signed in');
    };
    assert.equal(await writeStory({ root: at, name: 'other', facts: facts(), ask: none, home: at }), undefined);
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
});

test('a story with a file or a code name in it is not shown, and a before that is not known is left out', () => {
  const asked = [setup, receipt];
  const told = (row: object) => acceptStory({ about: 'x', parts: [{ ...ADDED, ...row }] }, asked, ['offerTools']);
  assert.deepEqual(
    told({}).parts.map((one) => one.part),
    ['setup'],
  );
  assert.match(told({}).refused.join(), /part 2: there is no answer/);
  for (const row of [
    { after: 'It still opens src/setup.ts, and also Cursor.' },
    { runs: 'It still calls offerTools, and also shows Cursor.' },
    { line: `Still ${'very '.repeat(20)}long, and also more.` },
  ])
    assert.deepEqual(told(row).parts, []);
  const unknown = acceptStory(
    {
      parts: [
        {
          n: 1,
          kind: 'new',
          line: 'You can pick Cursor.',
          before: null,
          after: 'You can now pick Cursor in setup.',
          runs: 'You open setup and press Cursor.',
        },
      ],
    },
    [setup],
  );
  assert.deepEqual([unknown.about, 'before' in (unknown.parts[0] ?? {})], [undefined, false]);
  assert.throws(() => acceptStory({}, asked), /reply with/);
});

test('with no model: only what the steps’ words say, and never a made-up before', () => {
  const words = facts().words;
  assert.deepEqual(plainPart(receipt, words), {
    part: 'receipt',
    kind: 'replaced',
    line: 'Sends the receipt by email.',
    before: 'Printed the receipt.',
    after: 'Sends the receipt by email.',
  });
  // What it does now starts with what it did: more of the same, not something else.
  const more = plainPart(setup, { offer: { was: 'Offers Claude', now: 'Offers Claude and Cursor' } });
  assert.deepEqual(
    [more.kind, more.after],
    ['added', 'This still happens, and now there is more to it: offers Claude and Cursor.'],
  );
  assert.deepEqual(
    plainPart({ ...setup, changes: [change('offer', { added: true })] }, { offer: { now: 'Offers Cursor' } }),
    {
      part: 'setup',
      kind: 'new',
      line: 'Offers Cursor.',
      before: 'There was nothing here that did this.',
      after: 'Offers Cursor.',
    },
  );
  assert.deepEqual(plainPart(setup, {}), { part: 'setup', kind: 'unknown' }, 'nothing is known: nothing is said');
  assert.equal(plainPart(setup, { offer: { now: 'Offers Cursor' } }).before, undefined);
  assert.match(plainPart(setup, { offer: { same: true } }).after ?? '', /still does the same/);
  // What a person would notice comes before what only helps it.
  const two = { ...setup, changes: [change('help'), change('offer')] };
  assert.equal(
    plainPart(two, {
      help: { now: 'Reads a setting', inner: true },
      offer: { was: 'Offered one tool', now: 'Offers two tools' },
    }).line,
    'Offers two tools.',
  );
  // The model's words where there are some, the plain ones for the others: every part it changes is told of.
  const whole = wholeStory(facts(), {
    about: 'the receipt',
    parts: [{ part: 'receipt', kind: 'replaced', line: 'By email instead.' }],
  });
  assert.deepEqual(
    whole.parts.map((one) => [one.part, one.line]),
    [
      ['setup', 'Offers Claude, ChatGPT and Cursor.'],
      ['receipt', 'By email instead.'],
    ],
  );
});

test('each part’s line: one casual sentence, asked together, kept until the part changes, with no file or code name', async () => {
  const at = home();
  try {
    const parts: LinePart[] = [
      { id: 'a', name: 'Orders', summary: 'Takes an order.', stages: ['Read it', 'Price it'] },
      { id: 'b', name: 'Receipts', summary: 'Writes receipts.' },
    ];
    assert.match(
      linesTask(parts).prompt,
      /Part 1: "Orders"\n- Its summary: "Takes an order\."\n- What happens in it, in order: Read it; Price it/,
    );
    assert.deepEqual(
      acceptLines(
        {
          lines: [
            { n: 1, line: '**Takes** your order' },
            { n: 2, line: 'Runs src/receipt.ts for you' },
            { n: 7, line: 'Is no part of it.' },
          ],
        },
        parts,
      ),
      { a: 'Takes your order.' },
    );
    assert.throws(
      () => acceptLines({ lines: [{ n: 1, line: 'Calls takeOrder() each time' }] }, parts),
      /no file or code names/,
    );
    let asks = 0;
    const ask = async () => {
      asks++;
      return asks === 1
        ? '{"lines": []}'
        : JSON.stringify({
            lines: [
              { n: 1, line: 'Takes what you want to buy.' },
              { n: 2, line: 'Hands you a receipt.' },
            ],
          });
    };
    const want = { a: 'Takes what you want to buy.', b: 'Hands you a receipt.' };
    assert.deepEqual(await partLines({ root: at, parts, ask, home: at }), want);
    assert.equal(asks, 2, 'a useless answer is asked again, once');
    assert.deepEqual(await partLines({ root: at, parts, ask, home: at }), want);
    assert.equal(asks, 2, 'nothing changed: nothing is asked');
    const changed = [{ ...(parts[0] as LinePart), summary: 'Takes and checks an order.' }, parts[1] as LinePart];
    const read = new PartLines(at, { home: at }).read(changed);
    assert.deepEqual(
      [read.lines, read.missing.map((one) => one.id)],
      [want, ['a']],
      'what was said stands until it is written again',
    );
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
});

test('code that was moved since a checkout left: its step is found by where the file went, or by a name only one step has', async () => {
  const steps = [
    { file: 'src/money/price.ts', symbol: 'priceOf', part: 'shop', stage: 's' },
    { file: 'src/money/off.ts', symbol: 'withDiscount', part: 'shop', stage: 's' },
    { file: 'src/a.ts', symbol: 'receiptFor', part: 'a', stage: 's' },
    { file: 'src/b.ts', symbol: 'receiptFor', part: 'b', stage: 's' },
  ];
  const find = movedStep(
    steps,
    new Map([
      ['src/price.ts', 'src/money/price.ts'],
      ['src/gone.ts', ''],
    ]),
  );
  assert.equal(find('src/price.ts', 'priceOf')?.file, 'src/money/price.ts');
  assert.equal(find('src/price.ts', 'withDiscount')?.file, 'src/money/off.ts', 'on to a file of its own');
  assert.equal(find('src/gone.ts', 'receiptFor'), undefined, 'two have that name: no guess');
  assert.equal(find('src/other.ts', 'withDiscount'), undefined, 'a file that was not moved has its own place');
  assert.equal(find('src/gone.ts', 'off'), undefined);
  const repo = worktreeRepo();
  try {
    const from = sh(repo.root, 'rev-parse', 'HEAD');
    fs.mkdirSync(path.join(repo.root, 'src/money'));
    sh(repo.root, 'mv', 'src/price.ts', 'src/money/price.ts');
    sh(repo.root, 'rm', '-q', 'src/mail.ts');
    write(repo.root, 'src/new.ts', 'export const one = 1;\n');
    sh(repo.root, 'add', '-A');
    sh(repo.root, 'commit', '-qm', 'move');
    assert.deepEqual([...(await movedFiles(repo.root, from))].sort(), [
      ['src/mail.ts', ''],
      ['src/price.ts', 'src/money/price.ts'],
    ]);
    assert.deepEqual([...(await movedFiles(repo.root, 'no-such-commit'))], []);
  } finally {
    repo.done();
  }
});
