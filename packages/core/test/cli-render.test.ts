// Snapshots of the CLI's text output, plain and colored, at 80 columns (golden files in
// test/golden/cli/; UPDATE_GOLDEN=1 rewrites them on purpose).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { renderChanges, renderExplanation, renderPart, renderStage, renderSystem } from '../src/cli/render.ts';
import { createStyle, hasColor, strip, visible } from '../src/cli/style.ts';
import type { Explanation, StageView, SystemView, WorkflowView } from '../src/types.ts';

const GOLDEN = path.join(import.meta.dirname, 'golden', 'cli');
const workflow = (id: string, name: string, entryFile: string, summary?: string) => ({
  id,
  name,
  entryFile,
  ...(summary ? { summary } : {}),
});

const system: SystemView = {
  summary:
    'A small toolkit for training and running GPT-style language models, from tiny character-level demos up to GPT-2 scale.',
  parts: [
    {
      workflow: workflow('training-runner', 'Training runner', 'train.py'),
      stageNames: ['Prepare the run', 'Build the model', 'Prepare the optimizer', 'Train the model', 'Check progress'],
    },
    {
      workflow: workflow('text-generator', 'Text generator', 'sample.py'),
      stageNames: ['Load the model', 'Write new text'],
    },
    {
      workflow: workflow('char-prep', 'Character data prep', 'data/shakespeare_char/prepare.py'),
      stageNames: ['Get the text'],
    },
  ],
  links: [
    { from: 'training-runner', to: 'text-generator', label: 'hands the trained model to' },
    { from: 'char-prep', to: 'training-runner', label: 'feeds training data to' },
    { from: 'char-prep', to: 'text-generator', label: 'shares the letter mapping with' },
  ],
};
const part: WorkflowView = {
  workflow: {
    ...workflow('training-runner', 'Training runner', 'train.py'),
    entrySymbol: 'main',
    summary: 'Trains a GPT model on your prepared data.',
  },
  stages: [
    {
      id: 'prepare-run',
      name: 'Prepare the run',
      gist: 'Sets up the output folder, device and random seed, then reads the prepared data to count the distinct tokens.',
    },
    {
      id: 'train-loop',
      name: 'Train the model',
      gist: 'Picks a batch, measures the error and nudges the weights.',
      needsUpdate: true,
      pending: 2,
    },
  ],
};
const stage: StageView = {
  workflowId: 'training-runner',
  id: 'train-loop',
  name: 'Train the model',
  gist: 'Picks a batch, measures the error and nudges the weights.',
  in: 'batches',
  out: 'a trained model',
  notes: 'Never change the learning-rate schedule without a run to compare.',
  steps: [
    { file: 'train.py', symbol: 'get_batch', lines: [116, 131], does: 'Grabs a random batch of text chunks.' },
    { file: 'train.py', symbol: 'get_lr', lines: [231, 242], does: 'Sets the learning rate.', missing: true },
  ],
  pendingSummaries: ['Training now stops early when validation loss stops improving.'],
};
const explanation: Explanation = {
  file: 'model.py',
  status: 'current',
  language: 'python',
  tokens: { pseudocode: 120, source: 300 },
  more: 0,
  blocks: [
    {
      n: 1,
      title: 'GPT.generate',
      lines: [305, 330],
      steps: [
        'PURPOSE: Extend token sequences one sampled token at a time.',
        'STEPS:',
        '- Repeat max_new_tokens times (L312)',
        '    - If idx is longer than block_size, keep only its last block_size tokens before running the model (L313-314)',
        '        # It returns scores for the last position only.',
        'EDGE CASES:',
        '✓ Sequence grows beyond block_size -> only the latest tokens are fed in (L314)',
        '⚠ temperature = 0 -> division by zero (L318)',
      ],
    },
  ],
};
const changes = {
  workflowId: 'training-runner',
  since: '2026-11-20T10:00:00.000Z',
  more: 1,
  changes: [
    {
      id: 7,
      workflowId: 'training-runner',
      stageId: 'train-loop',
      at: '2026-11-29T12:00:00.000Z',
      summary: 'Training now stops early when validation loss stops improving for three evaluations.',
      status: 'pending' as const,
      by: 'agent' as const,
    },
    {
      id: 12,
      workflowId: 'training-runner',
      stageId: 'prepare-run',
      at: '2026-11-28T09:30:00.000Z',
      summary: 'Uses the GPU when one is available.',
      status: 'approved' as const,
    },
  ],
};

const views: Record<string, (color: boolean) => string> = {
  system: (color) => renderSystem(system, 'nanoGPT', createStyle({ color, columns: 80 })),
  part: (color) => renderPart(part, createStyle({ color, columns: 80 }), true),
  stage: (color) => renderStage(stage, createStyle({ color, columns: 80 })),
  explain: (color) => renderExplanation(explanation, 'full', createStyle({ color, columns: 80 })),
  changes: (color) => renderChanges(changes, createStyle({ color, columns: 80 })),
};

for (const [name, render] of Object.entries(views))
  test(`yamori ${name} output matches its snapshots, plain and colored`, () => {
    for (const [kind, color] of [
      ['plain', false],
      ['color', true],
    ] as const) {
      const text = `${render(color)}\n`;
      const file = path.join(GOLDEN, `${name}.${kind}.txt`);
      if (process.env.UPDATE_GOLDEN) {
        fs.mkdirSync(GOLDEN, { recursive: true });
        fs.writeFileSync(file, text);
      }
      assert.equal(text, fs.readFileSync(file, 'utf8'), `${name}.${kind}.txt changed (UPDATE_GOLDEN=1 to accept)`);
      if (kind === 'plain') assert.equal(hasColor(text), false, 'plain output has no escape codes');
      else assert.equal(hasColor(text), true, 'colored output has escape codes');
      // Nothing runs past the width (the plain text is what the eye measures).
      for (const line of text.split('\n'))
        assert.ok(visible(line) <= 80, `${name}.${kind}: "${line}" is ${visible(line)} wide`);
    }
    // Color changes only the escape codes, never the words or the layout.
    assert.equal(strip(render(true)), render(false));
  });

test('the wrap width follows the terminal, within 40 to 100 columns', () => {
  assert.equal(createStyle({ color: false, columns: 60 }).width, 60);
  assert.equal(createStyle({ color: false, columns: 200 }).width, 100);
  assert.equal(createStyle({ color: false, columns: 20 }).width, 40);
  assert.equal(createStyle({ color: false }).width, 80);
  const narrow = renderSystem(system, 'nanoGPT', createStyle({ color: false, columns: 50 }));
  for (const line of narrow.split('\n')) assert.ok(line.length <= 50, line);
  // Too narrow for link columns: each source on its own line, its links under it.
  assert.match(narrow, /\n {2}Character data prep\n {4}──feeds training data──▶ {2}Training runner\n/);
});
