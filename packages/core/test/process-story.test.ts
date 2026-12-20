// biome-ignore-all lint/suspicious/noExplicitAny: hand-made processes.
// A process's account (stages/process-story.ts): what the cheap model reads (the outline, each
// line numbered, inner lines indented, unnamed functions marked), what is kept of its answer
// (sentences that point at real lines, words only for the functions it was asked to name), and
// the cache outside the repo (asked once; nothing kept when the model fails or is slow).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Process } from '../src/stages/process.ts';
import { cachedStory, parseStory, processStory, storyTask } from '../src/stages/process-story.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-story-'));
const counts = (ai = 0, rules = 0) => ({ ai, ml: 0, rules });
const process: Process = {
  key: 'art/tools.ts#makePoster@1',
  symbol: 'makePoster',
  file: 'art/tools.ts',
  line: 1,
  end: 30,
  what: 'Makes the set of pictures',
  partName: 'Picture service',
  stageName: 'Make the pictures',
  counts: { ai: 1, ml: 0, rules: 3, models: ['gpt-5.2'] },
  callers: [{ key: 'cli.py#main@1', symbol: 'main', file: 'cli.py', line: 1, depth: 1 }],
  programs: [{ partName: 'Command-line tool', label: 'calls tool make_set', file: 'cli.py', line: 3 }],
  size: 7,
  steps: [
    {
      kind: 'rule',
      file: 'art/tools.ts',
      line: 3,
      end: 3,
      rule: 'check',
      text: 'Rejects when parts is empty: "Nothing to draw"',
    },
    {
      kind: 'call',
      file: 'art/tools.ts',
      line: 4,
      key: 'art/plan.ts#planSet@10',
      symbol: 'planSet',
      at: 10,
      counts: { ...counts(1, 1), models: ['gpt-5.2'] },
      steps: [
        {
          kind: 'call',
          file: 'art/plan.ts',
          line: 11,
          key: 'art/plan.ts#pickStyle@40',
          symbol: 'pickStyle',
          at: 40,
          counts: counts(0, 1),
          steps: [
            {
              kind: 'rule',
              file: 'art/plan.ts',
              line: 41,
              end: 41,
              rule: 'choice',
              text: 'When tone is "dark": "night" · otherwise "day"',
            },
          ],
        },
        {
          kind: 'ai',
          file: 'art/plan.ts',
          line: 14,
          id: 'a1',
          text: 'Asks gpt-5.2 for JSON',
          json: true,
          output: 'text',
          models: [{ value: 'openai/gpt-5.2', key: 'planner.model' }],
          inputs: ['art/style.md'],
          prompts: [
            {
              file: 'art/prompts/plan.md',
              role: 'file',
              line: 1,
              end: 9,
              kind: 'file',
              first: 'Plan one picture about ⟨topic⟩.\nKeep it short.',
              lines: 7,
              slots: ['topic'],
            },
          ],
        },
      ],
    },
    { kind: 'write', file: 'art/tools.ts', line: 20, pattern: 'runs/*/set.json' },
    {
      kind: 'call',
      file: 'art/tools.ts',
      line: 22,
      key: 'art/plan.ts#planSet@10',
      symbol: 'planSet',
      at: 10,
      what: 'Plans the set',
      counts: counts(1, 1),
      seen: true,
    },
  ],
};

test('the model reads the outline: each line numbered, inner lines indented, the functions nobody described marked', () => {
  const task = storyTask(process);
  assert.match(
    task.prompt,
    /The process: makePoster \(Makes the set of pictures\), in Picture service › Make the pictures\. It starts from other programs: Command-line tool \(calls tool make_set\); called by main\./,
  );
  const outline = task.prompt.slice(task.prompt.indexOf('[1]'));
  assert.equal(
    outline,
    [
      '[1] rule (check): Rejects when parts is empty: "Nothing to draw"',
      '[2] calls planSet (no words)',
      '[3]   calls pickStyle (no words)',
      '[4]     rule (choice): When tone is "dark": "night" · otherwise "day"',
      '[5]   AI: asks gpt-5.2 for JSON; told by plan.md: "Plan one picture about ⟨topic⟩."; pasted in style.md',
      '[6] writes runs/*/set.json',
      '[7] calls planSet: Plans the set (again, shown above)',
    ].join('\n'),
  );
  // Each line says where it sits in the panel; the ones to name say which function.
  assert.deepEqual(
    task.lines.map((line) => [line.id, line.unnamed]),
    [
      ['|3', undefined],
      ['>art/plan.ts#planSet@10@4', 'art/plan.ts#planSet@10'],
      ['>art/plan.ts#planSet@10@4>art/plan.ts#pickStyle@40@11', 'art/plan.ts#pickStyle@40'],
      ['>art/plan.ts#planSet@10@4>art/plan.ts#pickStyle@40@11|41', undefined],
      ['>art/plan.ts#planSet@10@4|14', undefined],
      ['|20', undefined],
      ['>art/plan.ts#planSet@10@22', undefined],
    ],
  );
});

test('only sentences that point at real lines survive, and words only for the functions it was asked to name', () => {
  const { lines } = storyTask(process);
  const raw = JSON.stringify({
    story: [
      { text: 'It plans the set with **gpt-5.2** after checking there are parts.', steps: [1, 2, 5, 5] },
      { text: 'It keeps the set in a file.', steps: [6, 99] },
      { text: 'About no line at all.', steps: [42] },
      { text: '', steps: [1] },
    ],
    names: [
      { step: 2, words: 'plans one picture per part.' },
      { step: 3, words: 'Picks the colour style' },
      { step: 1, words: 'A rule is not a function' },
      { step: 7, words: 'Already described' },
    ],
  });
  assert.deepEqual(parseStory(raw, lines), {
    story: [
      {
        text: 'It plans the set with gpt-5.2 after checking there are parts.',
        ids: ['|3', '>art/plan.ts#planSet@10@4', '>art/plan.ts#planSet@10@4|14'],
      },
      { text: 'It keeps the set in a file.', ids: ['|20'] },
    ],
    names: {
      'art/plan.ts#planSet@10': 'Plans one picture per part',
      'art/plan.ts#pickStyle@40': 'Picks the colour style',
    },
  });
  assert.equal(parseStory('not json', lines), undefined);
  assert.equal(parseStory(JSON.stringify({ story: [{ text: 'x', steps: [77] }], names: [] }), lines), undefined);
});

test('accounts are kept outside the repo: asked once, reused; nothing kept when the model fails or is slow; none for a tiny process', async () => {
  const home = temp(),
    root = temp();
  try {
    let asked = 0;
    const ask = async () => {
      asked++;
      return JSON.stringify({
        story: [{ text: 'It plans the set and keeps it.', steps: [2, 6] }],
        names: [{ step: 3, words: 'Picks the style' }],
      });
    };
    assert.equal(await processStory({ root, process, home }), undefined, 'no model, nothing written yet');
    assert.equal(
      await processStory({ root, process, home, ask: async () => Promise.reject(new Error('no CLI')) }),
      undefined,
    );
    // A model that answers too late keeps Node running with a timer of its own, as a real request would.
    let late: ReturnType<typeof setTimeout> | undefined;
    const tooSlow = () =>
      new Promise<string>((resolve) => {
        late = setTimeout(() => resolve('{}'), 5_000);
      });
    try {
      assert.equal(await processStory({ root, process, home, ask: tooSlow, timeoutMs: 20 }), undefined);
    } finally {
      clearTimeout(late);
    }
    assert.equal(cachedStory(root, process, home), undefined);
    const first = await processStory({ root, process, home, ask });
    assert.deepEqual(first?.names, { 'art/plan.ts#pickStyle@40': 'Picks the style' });
    assert.deepEqual(await processStory({ root, process, home, ask }), first);
    assert.equal(asked, 1, 'the same outline is not asked twice');
    assert.deepEqual(cachedStory(root, process, home), first);
    assert.equal(fs.readdirSync(path.join(home, 'process-stories')).length, 1, 'kept in the home folder, not the repo');
    // A changed process is a new outline: asked again.
    await processStory({ root, process: { ...process, what: 'Makes every picture' }, home, ask });
    assert.equal(asked, 2);
    const tiny = { ...process, size: 2, steps: process.steps.slice(0, 2) };
    assert.equal(await processStory({ root, process: tiny, home, ask }), undefined);
    assert.equal(asked, 2, 'one or two lines say it already');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
