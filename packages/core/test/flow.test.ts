// biome-ignore-all lint/suspicious/noExplicitAny: a small map and a hand-made wiring.
// What a search runs along, across parts (stages/flow.ts): the stage it is about, the parts
// that set it off, related parts, and at each stop the AI calls and files. No model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { flowFor } from '../src/stages/flow.ts';
import { flowMap as map, noSqlite as skip } from './helpers/flow-map.ts';

test('a search finds the stage other parts call into that asks a picture model, and the path that leads there', {
  skip,
}, () => {
  const { db, wiring } = map();
  try {
    const flow = flowFor('how are images made', { db, wiring }) as any;
    assert.deepEqual(flow.words, ['imag'], 'how, are and made ask how, not what');
    // Not the long sketch stage full of picture words: the one the tool lands in, with the image model.
    assert.deepEqual(
      flow.hops.map((hop: any) => [hop.role, hop.part, hop.stage]),
      [
        ['start', 'web', 'ask'],
        ['on the way', 'server', 'run'],
        ['on the way', 'cli', 'loop'],
        ['here', 'art', 'make'],
        ['related', 'review', 'judge'],
      ],
    );
    assert.equal(
      flow.hops[1].via.label,
      'requests POST /api/visuals',
      'the route that lands in the stage that runs the tool',
    );
    assert.equal(flow.hops[3].via.label, 'calls tool make_set');
    // Where AI is asked and how: the step, its note, the model and where it is set, the prompt.
    const here = flow.hops[3];
    assert.deepEqual(
      here.ai.map((item: any) => [
        item.symbol,
        item.output,
        item.models.map((model: any) => model.value + ' ' + model.key),
        item.prompts,
      ]),
      [
        ['drawOne', 'image', ['openai/gpt-image-1 art.model'], []],
        ['planSet', 'text', ['openai/gpt-5.2 planner.model'], ['art/plan_prompt.ts']],
      ],
      'the picture call first: it fits the query',
    );
    assert.deepEqual(here.reads.sort(), ['structure.md', 'style/rubric.yaml', 'style/visuals.md']);
    // The reviewer reads the same files: related, at the stage whose AI fits (judge_image first).
    const review = flow.hops[4];
    assert.deepEqual(review.shares.sort(), ['style/rubric.yaml', 'style/visuals.md']);
    assert.deepEqual(
      review.ai.map((item: any) => [item.symbol, item.likely]),
      [
        ['judge_image', true],
        ['judge_script', true],
      ],
    );
    assert.equal(flow.ai, 4);
    assert.ok(
      flow.alternatives.some((alt: any) => alt.stage === 'sketch'),
      'the sketch stage is offered as another match',
    );
  } finally {
    db.close();
  }
});

test('a chosen stage replaces the best match; a stage nothing calls stays the stop in focus', { skip }, () => {
  const { db, wiring } = map();
  try {
    const flow = flowFor('image', { db, wiring, focus: { part: 'art', stage: 'sketch' } }) as any;
    assert.deepEqual(
      flow.hops.map((hop: any) => [hop.role, hop.stage]),
      [['here', 'sketch']],
      'nothing calls the sketch stage: it is still "here"',
    );
    assert.equal(flowFor('the how where', { db, wiring }), undefined, 'only words that ask how');
    assert.equal(flowFor('zebra', { db, wiring }), undefined, 'nothing matches');
  } finally {
    db.close();
  }
});
