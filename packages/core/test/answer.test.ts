// What an AI call sends back (stages/answer.ts), with no AI: what its prompt asks for, and its last
// answer when a run saved one next to the prompt it sent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  aboutOf,
  answerMeaning,
  answerName,
  answerOf,
  askedIn,
  cachedMeaning,
  meaningTask,
  parseMeaning,
} from '../src/stages/answer.ts';

test('askedIn: the sentences that say what to send back, not labels in a template', () => {
  const prompt = [
    'You plan one picture at a time.',
    'Use the facts given. Return a readable Markdown document, not a field schema.',
    'Answer: {answer}',
    '## Output format',
    'One line per picture: <title> — <idea>',
  ].join('\n');
  assert.deepEqual(askedIn(prompt), [
    'Return a readable Markdown document, not a field schema.',
    'One line per picture: <title> — <idea>',
  ]);
  assert.deepEqual(askedIn('const SYSTEM = `Reply with JSON only: {"items": []}`;'.replace(/^const SYSTEM = `/, '')), [
    'Reply with JSON only: {"items": []}',
  ]);
  assert.deepEqual(askedIn('Plan a short talk about tides.'), []);
});

test("answerOf: the last answer saved beside the prompt, its first lines and size; a JSON answer's keys", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-answer-')));
  try {
    fs.mkdirSync(path.join(root, 'runs/r1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'runs/r1/01-plan.prompt.md'), '### user\nPlan it. Return Markdown.');
    fs.writeFileSync(path.join(root, 'runs/r1/01-plan.reply.md'), '# The plan\n\nFirst we look.\n\n\n\nThen we act.\n');
    const answer = answerOf({ root, promptText: 'Plan it. Return Markdown.', promptFile: 'runs/r1/01-plan.prompt.md' });
    assert.deepEqual(answer?.asked, ['Return Markdown.']);
    assert.equal(answer?.last?.file, 'runs/r1/01-plan.reply.md');
    assert.deepEqual(answer?.last?.sample, ['# The plan', '', 'First we look.', '', 'Then we act.']);
    assert.equal(answer?.last?.words, 9);
    fs.writeFileSync(path.join(root, 'runs/r1/02-set.prompt.json'), '{}');
    fs.writeFileSync(path.join(root, 'runs/r1/02-set.reply.json'), '{"visuals": [], "notes": "x"}');
    assert.deepEqual(answerOf({ root, promptText: '', promptFile: 'runs/r1/02-set.prompt.json' })?.last?.keys, [
      'visuals',
      'notes',
    ]);
    assert.equal(answerOf({ root, promptText: 'No ask here.' }), undefined, 'nothing asked, nothing saved');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("answerName: the input other calls take it as, else the function's name without its verb", () => {
  assert.equal(answerName('plan_reading_list', ['reading_list', 'reading_list']), 'reading list');
  assert.equal(
    answerName('createSlideSet', ['What the slide must show']),
    'slide set',
    'a label is not a name for the answer',
  );
  assert.equal(answerName('propose_ideas'), 'ideas');
  assert.equal(answerName('historyOf'), 'history', 'not "a history of"');
  assert.equal(answerName('grade_draft'), 'verdict on the draft');
  assert.equal(answerName('summarize'), 'summary');
  assert.equal(answerName('ask', ['prompt']), undefined);
});

test("aboutOf: the docstring, else the prompt's opening sentence without front matter or headings", () => {
  assert.deepEqual(aboutOf('Plan why each section is needed.', 'ignored'), {
    text: 'Plan why each section is needed.',
    from: 'doc',
  });
  assert.deepEqual(
    aboutOf(undefined, '---\nskills: tone\n---\n## Role\nPlan the whole talk before any narration. Use the notes.'),
    { text: 'Plan the whole talk before any narration.', from: 'prompt' },
  );
});

test('answerMeaning: asked once from the code and instructions (never an answer), kept outside the repo; nothing kept when it fails', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-meaning-')));
  try {
    const input = {
      symbol: 'plan_path',
      doc: 'Plan why each part is needed.',
      output: 'text' as const,
      asked: ['Return Markdown.'],
      usedAs: ['path'],
      instructions: 'Plan the whole talk.',
    };
    const { prompt } = meaningTask(input);
    assert.match(prompt, /You never see an answer it gave/);
    assert.match(prompt, /Other AI calls take its answer as: path/);
    let asked = 0;
    const ask = async () => {
      asked++;
      return JSON.stringify({ what: 'a **reading list**', meaning: 'A plan of why each part is needed.' });
    };
    assert.deepEqual(await answerMeaning({ root: home, input, ask, home }), {
      what: 'a reading list',
      meaning: 'A plan of why each part is needed.',
    });
    await answerMeaning({ root: home, input, ask, home });
    assert.equal(asked, 1, 'kept: asked once');
    assert.deepEqual(cachedMeaning(home, input, home)?.what, 'a reading list');
    assert.equal(
      await answerMeaning({ root: home, input: { ...input, symbol: 'other' }, ask: async () => 'not json', home }),
      undefined,
    );
    assert.equal(cachedMeaning(home, { ...input, symbol: 'other' }, home), undefined, 'nothing kept when it fails');
    assert.equal(parseMeaning('{"what": "", "meaning": "x"}'), undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
