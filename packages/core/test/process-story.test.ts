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

test('a rule gets a few words and what it means; words with code, or with a number or a quote the rule does not have, are dropped', () => {
  const rule = (line: number, text: string, known?: { name: string; value: string }[]) =>
    ({
      kind: 'rule',
      file: 'a.ts',
      line,
      end: line,
      rule: 'limit',
      text,
      ...(known ? { known } : {}),
    }) as Process['steps'][number];
  const { lines, prompt } = storyTask({
    ...process,
    steps: [
      rule(1, 'When text length is over max text: "cut"', [{ name: 'MAX_TEXT', value: '4000' }]),
      rule(2, 'When age is under 18: "minor"'),
      rule(3, 'When list length is under 3: calls push'),
      rule(4, 'When a: b'),
      rule(5, 'When c: d'),
      rule(6, 'When e: f'),
      rule(6, 'When g: h'),
    ],
  });
  assert.match(prompt, /\[1\] rule \(limit\): When text length is over max text: "cut" \(MAX_TEXT is 4000\)/);
  const say = (step: number, label: string, about = '') => ({ step, label, about });
  const read = (rules: unknown[]) =>
    parseStory(JSON.stringify({ story: [{ text: 'It reads.', steps: [1] }], names: [], rules }), lines)?.rules;
  assert.deepEqual(
    read([
      say(1, 'skips text that is too long.', 'Over 4,000 characters the text is “cut”; shorter text stays.'),
      say(2, 'Handles minors', 'Under 21 it is refused.'),
      say(3, '', 'Not said.'),
      say(4, 'Keeps a.length <= 3'),
      say(5, 'Stops after 9 tries'),
      say(6, 'Two on one line'),
      say(40, 'No such line'),
    ]),
    {
      '|1': {
        label: 'Skips text that is too long',
        about: 'Over 4,000 characters the text is “cut”; shorter text stays.',
      },
      '|2': { label: 'Handles minors' },
      '|3': { label: '' },
    },
  );
  assert.equal(read([]), undefined);
});

test('what an AI call is asked for and why, what the whole process is for, and plain words for what only a comment in the code says', () => {
  const found = {
    ...process,
    what: 'The set of every part the memo knows',
    doc: true,
    steps: [
      {
        kind: 'ai',
        file: 'a.ts',
        line: 5,
        id: 'a1',
        text: 'Asks an AI model',
        output: 'text',
        models: [],
        inputs: [],
        prompts: [],
      },
      // A retry on the line of the call: each has its own words.
      { kind: 'rule', file: 'a.ts', line: 5, end: 5, rule: 'retry', text: 'Tries again up to 3 times' },
      {
        kind: 'call',
        file: 'a.ts',
        line: 9,
        key: 'a.ts#setOf@40',
        symbol: 'setOf',
        at: 40,
        what: 'Memoised set, by id',
        doc: true,
        counts: counts(0, 1),
      },
      {
        kind: 'call',
        file: 'a.ts',
        line: 10,
        key: 'a.ts#send@60',
        symbol: 'send',
        at: 60,
        what: 'Sends the pictures',
        counts: counts(0, 1),
      },
    ],
  } as any as Process;
  const { prompt, lines } = storyTask(found);
  assert.match(prompt, /calls setOf \(no words; the developers' note: "Memoised set, by id"\)/);
  assert.match(prompt, /calls send: Sends the pictures/);
  assert.match(prompt, /makePoster \(the developers' note: The set of every part the memo knows\)/);
  assert.doesNotMatch(prompt.split('The process:')[1] as string, /run time/);
  const read = (asks: unknown[], title = 'draws the pictures of one set.') =>
    parseStory(
      JSON.stringify({
        title,
        story: [{ text: 'It draws.', steps: [1] }],
        names: [
          { step: 3, words: 'Keeps each picture once' },
          { step: 4, words: 'Posts it' },
        ],
        asks,
        rules: [{ step: 2, label: 'Tries up to 3 times', about: '' }],
      }),
      lines,
    );
  const kept = read([
    {
      step: 1,
      label: 'Asks AI to Plan the pictures of one set',
      about: 'It reads the style notes. Its plan decides what gets drawn.',
    },
    { step: 2, label: 'not an AI call', about: '' },
  ]);
  assert.deepEqual(kept?.rules, { '|5': { label: 'Tries up to 3 times' } });
  assert.equal(kept?.title, 'Draws the pictures of one set');
  assert.deepEqual(kept?.names, { 'a.ts#setOf@40': 'Keeps each picture once' }, 'the map’s own words stay');
  assert.deepEqual(kept?.asks, {
    '|5': {
      label: 'plan the pictures of one set',
      about: 'It reads the style notes. Its plan decides what gets drawn.',
    },
  });
  assert.equal(read([{ step: 1, label: 'call run_plan(x)', about: '' }])?.asks, undefined, 'code is no explanation');
  assert.equal(read([], 'runs plan_set(x)')?.title, undefined);
  assert.equal(read([], 'Parses the payload')?.title, undefined, 'nor are words only a programmer knows');
  assert.equal(read([{ step: 1, label: 'write the lineage of one set', about: '' }])?.asks, undefined);
});

test('every explanation is asked for in the same friendly voice', async () => {
  const { FRIENDLY } = await import('../src/stages/friendly.ts');
  const { meaningTask } = await import('../src/stages/answer.ts');
  const { runStoryTask } = await import('../src/stages/run-story.ts');
  const { summaryTask } = await import('../src/stages/ai-summaries.ts');
  const { plainTask } = await import('../src/stages/plain-pseudocode.ts');
  const prompts = [
    storyTask(process).prompt,
    meaningTask({ symbol: 'plan', output: 'text', instructions: 'Plan it.' }).prompt,
    runStoryTask({ stops: [] } as any, { models: [], output: 'text', told: [], pasted: [] }).prompt,
    summaryTask({ symbol: 'plan', output: 'text', models: [], pieceList: [] }).prompt,
    plainTask({ symbol: 'plan', text: 'a', start: 1, end: 1 } as any).prompt,
  ];
  for (const prompt of prompts) assert.ok(prompt.includes(FRIENDLY));
  assert.match(FRIENDLY, /solo founder[\s\S]*which keywords[\s\S]*never guess/);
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
