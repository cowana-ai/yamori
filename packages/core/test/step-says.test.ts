// What a changed step does by its code alone (stages/step-says.ts): the comment on it when it reads as
// a sentence with no code names, and nothing when it does not; and which changes are steps.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { worktreeNamed } from '../src/project/worktrees.ts';
import { fromComment, stepSays } from '../src/stages/step-says.ts';
import { type ChangesInput, changesTask, stepsIn, worktreeBehaviour } from '../src/stages/worktree-changes.ts';
import { worktreeRepo, write } from './helpers/worktree-repo.ts';

const project = createRequire(import.meta.url)('../src/project/graph.cjs');
const indexer = new project.Indexer();
const grammars = project.GRAMMAR_FOR as Record<string, string>;

test('a comment that says what the step does is its sentence; one that says something else is not', () => {
  const says: [string, string | undefined][] = [
    [
      'Replaces a file in one step: a reader sees the old one or the new one.',
      'Replaces a file in one step: a reader sees the old one or the new one.',
    ],
    ['Return the price of an order.', 'Returns the price of an order.'],
    ['The files an edit changed (as given), each with `text`.', 'Works out the files an edit changed (as given).'],
    ['What the shop at `place` sells; undefined when it is closed.', 'Works out what the shop sells.'],
    // A rule, not something it frees.
    ['Free delivery from 50, 5 below that.', 'Free delivery from 50, 5 below that.'],
    ['Free the seats of a room.', 'Frees the seats of a room.'],
    ['Whether an order can still be changed.', 'Works out whether an order can still be changed.'],
    ['Orders whose payment failed, the latest first.', 'Works out orders whose payment failed, the latest first.'],
    // About the code, not what it does.
    ['The list changed: tell listeners.', undefined],
    ['An old call to it fails outright.', undefined],
    ['FNV-1a: the usual hash takes longer to load.', undefined],
    ['`shop open <name>`, or SHOP_OPEN=1.', undefined],
    ['Calls loadPlan() first.', undefined],
  ];
  for (const [comment, sentence] of says) assert.equal(fromComment(comment), sentence, comment);
});

test('a step’s comment: right above it or its docstring, never a section’s title or a tool’s mark', () => {
  const code = [
    '// --- prices ---',
    '',
    '// biome-ignore lint: x',
    '/** The price of an order. More words. */',
    'export function price() {',
    '  return 1;',
    '}',
    'const kept = () => 1;',
    'export type Order = {};',
  ].join('\n');
  assert.deepEqual(stepSays(code, { name: 'price', kind: 'function', line: 5, start: 5, end: 7 }), {
    says: 'Works out the price of an order.',
  });
  assert.deepEqual(
    stepSays(code, { name: 'kept', kind: 'constant', line: 8, start: 8, end: 8 }),
    { detail: true },
    'a detail of the step that uses it',
  );
  assert.equal(stepSays(code, { name: 'Order', kind: 'type', line: 9, start: 9, end: 9 }).detail, true);
  const py = [
    '@app.post("/pay")',
    'def pay(',
    '    order: Order,',
    '):',
    '    """Charge the card on file.',
    '',
    '    More.',
    '    """',
    '    return 1',
  ].join('\n');
  assert.equal(
    stepSays(py, { name: 'pay', kind: 'function', line: 2, start: 1, end: 9 }).says,
    'Charges the card on file.',
  );
});

test('a feature whose files are not on the map: its steps, without values and tests, with what their author wrote', async () => {
  const repo = worktreeRepo();
  try {
    write(
      repo.students,
      'lib/mail.ts',
      '// How long a letter waits.\nconst WAIT = 5;\n/** Sends a letter to a student. */\nexport function letter(to) {\n  const at = WAIT;\n  return { to, at };\n}\n',
    );
    write(
      repo.students,
      'test/letter.test.ts',
      'export function sent() {\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  return a + b + c;\n}\n',
    );
    const input = {
      wiring: { logic: [], ai: [] },
      indexer,
      parse: async () => undefined,
      stepOf: () => undefined,
      partName: () => undefined,
      stageName: () => undefined,
      isCode: (file: string) => !!grammars[path.extname(file)],
      view: (_file: string, text: string) => text,
    } as unknown as ChangesInput;
    const worktree = await worktreeNamed(repo.root, 'students');
    assert.ok(worktree);
    const changes = await worktreeBehaviour(input, worktree);
    assert.deepEqual(
      stepsIn(changes)
        .map((one) => one.says)
        .sort(),
      ['Sends a letter to a student.', undefined, undefined],
    );
    assert.deepEqual(
      changes
        .filter((one) => one.detail)
        .map((one) => one.symbol)
        .sort(),
      ['WAIT', 'sent'],
    );
    // Only the steps are asked about, with what their author wrote on them.
    const { asked, prompt } = changesTask(changes);
    assert.equal(asked.length, 3);
    assert.match(prompt, /What its author wrote on it: "Sends a letter to a student\."/);
  } finally {
    repo.done();
  }
});
