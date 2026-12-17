// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring.
// Where logic sits on the map (stages/logic-index.ts): each part, stage and step counts the AI
// calls, ML models and decisions of its functions and of what they call; one step's marks come
// line by line, with what each function it calls holds. No model is asked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { aiId } from '../src/stages/ai-index.ts';
import { logicFor, logicIndex } from '../src/stages/logic-index.ts';
import { flowMap, noSqlite } from './helpers/flow-map.ts';

const skip = noSqlite;

// The picture service: a tool that plans the set (an AI call, a table, and a helper that
// chooses) and draws each picture (an AI call that retries), at the same time.
function withLogic() {
  const { db, wiring } = flowMap();
  const plan = aiId(wiring.ai[0].site),
    draw = aiId(wiring.ai[1].site);
  const rule = (kind: string, line: number, text: string) => ({ kind, line, end: line, text });
  wiring.logic = [
    {
      key: 'art/tools.ts#makeSetTool@1',
      file: 'art/tools.ts',
      symbol: 'makeSetTool',
      line: 1,
      end: 9,
      part: 'art',
      rules: [rule('parallel', 3, 'Runs drawOne for each of parts at the same time')],
      calls: [
        { key: 'art/handler.ts#planSet@11', line: 4 },
        { key: 'art/handler.ts#drawOne@21', line: 5 },
      ],
    },
    {
      key: 'art/handler.ts#planSet@11',
      file: 'art/handler.ts',
      symbol: 'planSet',
      line: 11,
      end: 19,
      part: 'art',
      ai: [{ id: plan, line: 14 }],
      rules: [rule('table', 12, 'Picks by kind: chart → chart-prompt · otherwise photo-prompt')],
      calls: [{ key: 'art/prompts.ts#pickStyle@1', line: 13 }],
    },
    {
      key: 'art/prompts.ts#pickStyle@1',
      file: 'art/prompts.ts',
      symbol: 'pickStyle',
      line: 1,
      end: 8,
      part: 'art',
      rules: [rule('choice', 2, 'When brand is "dark": "night" · otherwise "day"')],
    },
    {
      key: 'art/handler.ts#drawOne@21',
      file: 'art/handler.ts',
      symbol: 'drawOne',
      line: 21,
      end: 29,
      part: 'art',
      ai: [{ id: draw, line: 25 }],
      rules: [rule('retry', 26, 'Tries again when it fails, up to 3 (withRetry)')],
    },
  ];
  return { db, wiring, plan, draw };
}

test('each part, stage and step counts its AI calls, ML models and decisions, with what its functions reach', {
  skip,
}, () => {
  const { db, wiring, plan, draw } = withLogic();
  const index = logicIndex(db, wiring);
  // The tool reaches both AI calls and every decision on the way; its own: the parallel run.
  assert.deepEqual(index.steps['art/tools.ts#makeSetTool'], {
    ai: 2,
    ml: 0,
    rules: 4,
    models: ['gpt-5.2', 'gpt-image-1'],
    aiIds: [plan, draw],
    own: { ai: 0, ml: 0, rules: 1 },
  });
  assert.deepEqual(index.steps['art/handler.ts#planSet'], {
    ai: 1,
    ml: 0,
    rules: 2,
    models: ['gpt-5.2'],
    aiIds: [plan],
    own: { ai: 1, ml: 0, rules: 1, models: ['gpt-5.2'] },
  });
  assert.deepEqual(index.stages['art/make'], {
    ai: 2,
    ml: 0,
    rules: 4,
    models: ['gpt-5.2', 'gpt-image-1'],
    aiIds: [plan, draw],
  });
  assert.deepEqual(index.parts.art, {
    ai: 2,
    ml: 0,
    rules: 4,
    models: ['gpt-5.2', 'gpt-image-1'],
    aiIds: [plan, draw],
  });
  // Nothing found in the other parts: no entry, so the map marks nothing there.
  assert.equal(index.parts.web, undefined);
  assert.deepEqual(index.total, { ai: 2, ml: 0, rules: 4, models: ['gpt-5.2', 'gpt-image-1'] });
  // An old wiring with no logic: nothing, never an error.
  assert.deepEqual(logicIndex(db, { ...wiring, logic: undefined }).parts, {});
});

test('a step line by line: its AI call, its decisions, and each call to a function with logic behind it', {
  skip,
}, () => {
  const { wiring, plan } = withLogic();
  const tool = logicFor(wiring, 'art/tools.ts', 'makeSetTool');
  assert.deepEqual(
    tool.marks.map((mark: any) => [mark.kind, mark.line, mark.text]),
    [
      ['rule', 3, 'Runs drawOne for each of parts at the same time'],
      ['call', 4, 'planSet: asks gpt-5.2, 2 decisions'],
      ['call', 5, 'drawOne: asks gpt-image-1, 1 decision'],
    ],
  );
  assert.deepEqual(Object.keys(tool.names), ['planSet', 'drawOne']);
  assert.equal(tool.names.planSet?.counts.ai, 1);
  const planSet = logicFor(wiring, 'art/handler.ts', 'planSet');
  assert.deepEqual(
    planSet.marks.map((mark: any) => [mark.kind, mark.line, mark.text]),
    [
      ['rule', 12, 'Picks by kind: chart → chart-prompt · otherwise photo-prompt'],
      ['call', 13, 'pickStyle: 1 decision'],
      ['ai', 14, 'Asks gpt-5.2'],
    ],
  );
  assert.equal((planSet.marks.find((mark: any) => mark.kind === 'ai') as any).id, plan);
  // A function the map does not know: no marks.
  assert.deepEqual(logicFor(wiring, 'art/none.ts', 'nothing'), { marks: [], names: {} });
});
