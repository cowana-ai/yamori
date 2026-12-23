// A step's pseudocode in short (stages/plain-pseudocode.ts): only what a function decides, asks,
// stops on, repeats, gives back or saves, each on its own lines; asked once per version of the code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parsePlain, partialPlain, plainPseudocode, plainTask } from '../src/stages/plain-pseudocode.ts';

const code = [
  'import math',
  '',
  'def settle(order, note):',
  '    items = order.items or []',
  '    state = "paid" if not order.owed else "waiting"',
  '    return {"state": state, "total": math.fsum(item.price for item in items), "note": note}',
  '',
].join('\n');
const input = { symbol: 'settle', what: 'Sums up an order', text: code, start: 3, end: 6 };

test('the task gives what the map knows around the function, then its own lines as numbered in its file', () => {
  const task = plainTask({
    ...input,
    context: {
      where: 'Shop › Checkout',
      callers: [{ name: 'close_order', does: 'Closes a paid order', code: '    out = settle(order, "closed")' }],
      calls: [{ name: 'fsum', does: 'Adds numbers' }],
      types: ['class Order:\n    owed: float'],
      paths: ['tool pay → pay → close_order (Closes a paid order) → settle'],
      feeds: ['close_order uses it on line 9: receipt = render(settle(order))'],
    },
  });
  assert.match(task.prompt, /^3: def settle\(order, note\):$/m);
  assert.match(task.prompt, /^6: {5}return/m);
  assert.doesNotMatch(task.prompt, /^1: import math$/m, 'only the function');
  assert.match(task.prompt, /It is part of: Shop › Checkout\./);
  assert.match(task.prompt, /It is called by: close_order \(Closes a paid order\)\./);
  assert.match(task.prompt, /Where close_order calls it:\n {4}out = settle\(order, "closed"\)/);
  assert.match(task.prompt, /A type it is given:\nclass Order:/);
  // Ins and outs first and last, concretely: who calls it, what each input is, what goes back to whom.
  assert.match(task.prompt, /1\. CALLED BY: who calls it and when, by what they do/);
  assert.match(task.prompt, /2\. GIVEN: one indented line \(depth 1\) per input/);
  assert.match(task.prompt, /4\. RETURN: who gets it, then one indented line per part/);
  assert.match(task.prompt, /Never a vague noun alone: say whose and what/);
  // Why it is there: from the ways a person gets to it and what its result becomes.
  assert.match(task.prompt, /0\. WHY: one or two lines first, the purpose it serves in the whole program/);
  assert.match(
    task.prompt,
    /How a person gets to it, from what starts it:\n- tool pay → pay → close_order \(Closes a paid order\) → settle/,
  );
  assert.match(
    task.prompt,
    /What its result becomes:\n- close_order uses it on line 9: receipt = render\(settle\(order\)\)/,
  );
});

test('the answer keeps plain lines, their depth and the function’s own lines; anything else is dropped', () => {
  const raw = JSON.stringify({
    lines: [
      { text: 'IF **nothing** is owed', depth: 0, start: 5, end: 5 },
      { text: 'the order is paid', depth: 1, start: 5, end: 5 },
      { text: 'RETURN its state, its total and the note', depth: 9, start: 6, end: 6 },
      { text: 'Outside the function', depth: 0, start: 1, end: 2 },
      { text: '', depth: 0, start: 4, end: 4 },
    ],
  });
  assert.deepEqual(parsePlain(raw, 3, 6), [
    { text: 'IF nothing is owed', depth: 0, from: 5, to: 5 },
    { text: 'the order is paid', depth: 1, from: 5, to: 5 },
    { text: 'RETURN its state, its total and the note', depth: 3, from: 6, to: 6 },
  ]);
  assert.equal(parsePlain('not json', 3, 6), undefined);
  assert.equal(parsePlain(JSON.stringify({ lines: [] }), 3, 6), undefined);
});

test('asked once per version of the code, kept outside the repo; nothing kept when the model fails', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-plain-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-plain-repo-'));
  try {
    let asked = 0;
    const ask = async () => {
      asked++;
      return JSON.stringify({ lines: [{ text: 'IF nothing is owed', depth: 0, start: 5, end: 5 }] });
    };
    const first = await plainPseudocode({ root, input, ask, home });
    const again = await plainPseudocode({ root, input, ask, home });
    assert.deepEqual(first, again);
    assert.equal(asked, 1, 'the same code is not asked about twice');
    assert.deepEqual(await plainPseudocode({ root, input, home }), first, 'without a model, the kept one');
    const changed = { ...input, text: code.replace('waiting', 'owing') };
    assert.equal(
      await plainPseudocode({ root, input: changed, home }),
      undefined,
      'changed code: none kept yet, and no model to ask',
    );
    assert.equal(
      await plainPseudocode({
        root,
        input: changed,
        ask: async () => {
          throw new Error('down');
        },
        home,
      }),
      undefined,
    );
    assert.equal(await plainPseudocode({ root, input: changed, home }), undefined, 'a failure is not kept');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an answer still being written gives the lines finished so far, by the same rules', () => {
  const done =
    '{"lines": [{"text": "CALLED BY: the checkout, once paid", "depth": 0, "start": 3, "end": 3}, {"text": "IF nothing is owed {or \\"due\\"}", "depth": 0, "start": 5, "end": 5}, ';
  assert.deepEqual(
    partialPlain(done + '{"text": "the order is pa', 3, 6),
    [
      { text: 'CALLED BY: the checkout, once paid', depth: 0, from: 3, to: 3 },
      { text: 'IF nothing is owed {or "due"}', depth: 0, from: 5, to: 5 },
    ],
    'the line being written is not shown yet; braces and quotes inside text do not confuse it',
  );
  assert.equal(
    partialPlain(done + '{"text": "x", "depth": 0, "start": 1, "end": 1}', 3, 6).length,
    2,
    'a line outside the function is dropped',
  );
  assert.deepEqual(partialPlain('{"li', 3, 6), []);
  assert.deepEqual(partialPlain('', 3, 6), []);
});
