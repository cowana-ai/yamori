// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring.
// The "AI & models" list (stages/ai-index.ts): every AI call and ML model from the wiring the map
// saved, by part and stage in the map's order, with the map's words for each and stable ids.
import assert from 'node:assert/strict';
import test from 'node:test';
import { aiId, aiIndex } from '../src/stages/ai-index.ts';
import { flowMap, noSqlite } from './helpers/flow-map.ts';

const skip = noSqlite;

test('every AI call by part and stage, with the map’s words, its model and what it is told; models not inside another', {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  wiring.ai[0].pieces = [{ file: 'art/plan_prompt.ts', line: 1, end: 9, role: 'system', slots: [] }];
  wiring.ai[0].json = true;
  wiring.ai.push({
    site: { file: 'server/notes.py', line: 40, symbol: 'helper', part: 'server' },
    via: 'sdk',
    calls: ['model API'],
    models: [],
    prompts: [],
    output: 'text',
  });
  wiring.ml = [
    {
      id: 'm1',
      name: 'Net',
      kind: 'class',
      framework: 'PyTorch',
      base: 'nn.Module',
      site: { file: 'art/model.py', line: 5, symbol: 'Net', part: 'art' },
      parts: ['Block'],
      built: [],
      weights: [{ site: { file: 'art/train.py', line: 9, part: 'art' }, mode: 'write', file: 'ckpt.pt' }],
      trained: [{ site: { file: 'art/train.py', line: 7, part: 'art' }, data: ['train.bin'] }],
      used: [],
    },
    {
      id: 'm2',
      name: 'Block',
      kind: 'class',
      framework: 'PyTorch',
      base: 'nn.Module',
      site: { file: 'art/model.py', line: 1, symbol: 'Block', part: 'art' },
      inside: 'Net',
      built: [],
      weights: [],
      trained: [],
      used: [],
    },
  ];
  wiring.saved = [{ pattern: '*.prompt.md', part: 'art', writers: [], example: 'runs/a/01-plan.prompt.md' }];
  const index = aiIndex(db, wiring);
  // In the order the map lists its parts, then its stages; a function no step holds still listed.
  const partOrder = db.workflows().map((workflow: any) => workflow.name);
  const listed = index.ai.map((entry) => [entry.partName, entry.stageName ?? '(not on the map)', entry.symbol]);
  assert.deepEqual(
    listed.map(([part]) => part),
    [...listed.map(([part]) => part)].sort((a, b) => partOrder.indexOf(a) - partOrder.indexOf(b)),
  );
  assert.deepEqual(
    listed.sort((a, b) => partOrder.indexOf(a[0]) - partOrder.indexOf(b[0])),
    [
      ['Picture service', 'Make the pictures', 'planSet'],
      ['Picture service', 'Make the pictures', 'drawOne'],
      ['Reviewer', 'Judge the parts', 'judge_script'],
      ['Reviewer', 'Judge the parts', 'judge_image'],
      ['Server', '(not on the map)', 'helper'],
    ].sort((a, b) => partOrder.indexOf(a[0] as string) - partOrder.indexOf(b[0] as string)),
  );
  const plan = index.ai.find((entry) => entry.symbol === 'planSet') as any;
  assert.equal(plan.does, 'Plans a prompt for each part');
  assert.equal(plan.json, true);
  assert.equal(plan.pieces, 1);
  assert.deepEqual(plan.models, [{ value: 'openai/gpt-5.2', key: 'planner.model', file: 'art/config.json', line: 2 }]);
  assert.deepEqual(plan.prompts, ['art/plan_prompt.ts']);
  assert.equal(plan.id, aiId(wiring.ai[0].site), 'an id that stays while the function does');
  assert.equal((index.ai.find((entry) => entry.symbol === 'drawOne') as any).output, 'image');
  assert.equal(
    (index.ai.find((entry) => entry.symbol === 'judge_image') as any).likely,
    true,
    'a model matched by name only',
  );
  assert.deepEqual(
    index.ml.map((entry) => entry.name),
    ['Net'],
    'a part of a model is not listed on its own',
  );
  assert.deepEqual(index.ml[0]?.weights, [{ mode: 'write', file: 'ckpt.pt', at: { file: 'art/train.py', line: 9 } }]);
  assert.deepEqual(index.saved, [
    { part: 'art', partName: 'Picture service', pattern: '*.prompt.md', example: 'runs/a/01-plan.prompt.md' },
  ]);
  assert.deepEqual(aiIndex(db, undefined), { ai: [], ml: [], saved: [] }, 'no wiring yet: nothing');
});
