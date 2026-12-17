// biome-ignore-all lint/suspicious/noExplicitAny: model answers and hand-made cards.
// A short summary of what an AI call is told (stages/ai-summaries.ts): what the model reads (the
// instructions with numbered lines, no project's names), that only real lines survive, and the
// cache outside the repo (asked once, kept only when answered). No real model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { aiSummary, cachedSummary, parseSummary, summaryTask } from '../src/stages/ai-summaries.ts';

const card: any = {
  symbol: 'paint',
  does: 'Draws one picture',
  output: 'image',
  models: [{ value: 'openai/gpt-image-1' }],
  pieceList: [
    {
      role: 'system',
      kind: 'code',
      file: 'prompts/paint.ts',
      line: 1,
      end: 9,
      symbol: 'RULES',
      slots: [],
      text: 'You draw one flat picture.\n\nUse only the numbers given.\nNever draw a logo.',
    },
    {
      role: 'template',
      kind: 'code',
      file: 'prompts/paint.ts',
      line: 11,
      end: 14,
      symbol: 'paintPrompt',
      via: 'makePicture',
      slots: ['request'],
      text: 'What the picture must show:\n⟨request⟩',
    },
  ],
};
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-summary-')));

test('the model reads every line of the instructions numbered, piece by piece, with who sends it; blank lines get no number', () => {
  const task = summaryTask(card);
  assert.match(
    task.prompt,
    /--- Piece 1 \(system, RULES, paint\.ts\)\n\[1\] You draw one flat picture\.\n\[2\] Use only the numbers given\.\n\[3\] Never draw a logo\./,
  );
  assert.match(
    task.prompt,
    /--- Piece 2 \(template, paintPrompt, sent by makePicture, paint\.ts\)\n\[4\] What the picture must show:\n\[5\] ⟨request⟩/,
  );
  assert.match(
    task.prompt,
    /The call: paint \(Draws one picture\)\. Model: openai\/gpt-image-1\. It answers with a picture\./,
  );
  assert.match(task.prompt, /not whether they are good/, 'facts, not verdicts');
  assert.deepEqual(task.numbering, [
    { piece: 0, line: 1 },
    { piece: 0, line: 3 },
    { piece: 0, line: 4 },
    { piece: 1, line: 1 },
    { piece: 1, line: 2 },
  ]);
});

test('only points that cite real lines survive, as ranges within each piece; names keep their underscores', () => {
  const { numbering } = summaryTask(card);
  const raw = JSON.stringify({
    points: [
      { text: 'It draws one **flat** picture from the request.', lines: [1, 4, 5] },
      { text: 'It must not invent facts_exact numbers.', lines: [2, 3, 99] },
      { text: 'A point with no real line.', lines: [42] },
      { text: '', lines: [1] },
    ],
  });
  assert.deepEqual(parseSummary(raw, numbering), [
    {
      text: 'It draws one flat picture from the request.',
      lines: [
        { piece: 0, from: 1, to: 1 },
        { piece: 1, from: 1, to: 2 },
      ],
    },
    { text: 'It must not invent facts_exact numbers.', lines: [{ piece: 0, from: 3, to: 4 }] },
  ]);
  assert.equal(parseSummary('not json', numbering), undefined);
  assert.equal(parseSummary(JSON.stringify({ points: [{ text: 'x', lines: [77] }] }), numbering), undefined);
});

test('summaries are kept outside the repo: asked once, reused; nothing kept when the model fails or is slow; none without instructions', async () => {
  const home = temp(),
    root = temp();
  try {
    let asked = 0;
    const ask = async () => {
      asked++;
      return JSON.stringify({ points: [{ text: 'It draws one flat picture.', lines: [1] }] });
    };
    assert.equal(await aiSummary({ root, card, home }), undefined, 'no model, nothing written yet');
    assert.equal(
      await aiSummary({ root, card, home, ask: async () => Promise.reject(new Error('no CLI')) }),
      undefined,
    );
    // A model that answers too late keeps Node running with a timer of its own, as a real request would.
    let late: ReturnType<typeof setTimeout> | undefined;
    const tooSlow = () =>
      new Promise<string>((resolve) => {
        late = setTimeout(() => resolve('{}'), 5_000);
      });
    assert.equal(await aiSummary({ root, card, home, ask: tooSlow, timeoutMs: 20 }), undefined);
    clearTimeout(late);
    assert.equal(cachedSummary(root, card, home), undefined, 'nothing kept');
    const first = await aiSummary({ root, card, home, ask });
    const again = await aiSummary({ root, card, home, ask });
    assert.deepEqual(
      [asked, first?.[0]?.text, again?.[0]?.text],
      [1, 'It draws one flat picture.', 'It draws one flat picture.'],
    );
    assert.equal(cachedSummary(root, card, home)?.length, 1);
    assert.ok(
      fs.readdirSync(path.join(home, 'ai-calls')).length === 1 && !fs.existsSync(path.join(root, '.yamori')),
      'outside the repo',
    );
    // Changed instructions are new instructions: asked again.
    await aiSummary({
      root,
      card: { ...card, pieceList: [{ ...card.pieceList[0], text: 'You draw two pictures.' }] },
      home,
      ask,
    });
    assert.equal(asked, 2);
    assert.equal(
      await aiSummary({ root, card: { ...card, pieceList: [] }, home, ask }),
      undefined,
      'no instructions found: nothing to sum up',
    );
    assert.equal(asked, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
