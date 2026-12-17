// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring.
// A whole process (stages/process.ts): what starts it, then each read, rule, AI call (with what
// it is told), call into more and write, in the order of the code, each function opened once.
// Read from the code and the project's files; no model is asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { aiId } from '../src/stages/ai-index.ts';
import { processFor } from '../src/stages/process.ts';
import { flowMap, noSqlite } from './helpers/flow-map.ts';

const skip = noSqlite;

// The picture service: a tool plans the set (a table, a helper that chooses, an AI call told by a
// prompt file and a style file) and draws each picture (an AI call that retries, then a write).
function pictures() {
  const { db, wiring } = flowMap();
  const plan = aiId(wiring.ai[0].site),
    draw = aiId(wiring.ai[1].site);
  wiring.ai[0].pieces = [{ file: 'art/prompts/plan.md', role: 'file', line: 1, end: 3, slots: ['topic'] }];
  wiring.ai[0].inputs = ['art/style.md'];
  wiring.ai[0].json = true;
  const rule = (kind: string, line: number, text: string, cases?: any[]) => ({
    kind,
    line,
    end: line,
    text,
    ...(cases ? { cases } : {}),
  });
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
        { key: 'art/handler.ts#planSet@11', line: 7 },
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
      rules: [
        rule('table', 12, 'Picks by kind: chart → chart-prompt · otherwise photo-prompt', [
          { when: 'chart', outcome: 'chart-prompt' },
          { when: 'otherwise', outcome: 'photo-prompt' },
        ]),
      ],
      reads: [{ pattern: 'art/style.md', line: 12 }],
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
      writes: [{ pattern: 'runs/*/picture.png', line: 27 }],
    },
  ];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-process-'));
  const write = (file: string, text: string, at?: number) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
    if (at) fs.utimesSync(path.join(root, file), at, at);
  };
  write(
    'art/prompts/plan.md',
    '# Plan\nPlan one picture about {topic}.\n\nKeep it short.\nOne idea per picture.\nNo text in the picture.\n',
  );
  write('art/style.md', 'Flat colours.\n');
  write('runs/a/picture.png', 'old', 1_700_000_000);
  write('runs/b/picture.png', 'new', 1_800_000_000);
  const files = ['art/prompts/plan.md', 'art/style.md', 'runs/a/picture.png', 'runs/b/picture.png'];
  const input = {
    db,
    wiring,
    root,
    files: () => files,
    readText: (file: string) => {
      try {
        return fs.readFileSync(path.join(root, file), 'utf8');
      } catch {
        return undefined;
      }
    },
  };
  return { input, plan, draw, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const shape = (steps: any[]): any[] =>
  steps.map((step) =>
    step.kind === 'call'
      ? [step.line, 'call', step.symbol, step.seen ? 'seen' : shape(step.steps || [])]
      : [step.line, step.kind, step.text || step.pattern],
  );

test('a process from start to end: each read, rule, AI call, call into more and write in the order of the code', {
  skip,
}, () => {
  const { input, plan, done } = pictures();
  try {
    const found = processFor(input, { file: 'art/tools.ts', symbol: 'makeSetTool' }) as any;
    assert.equal(found.what, 'Starts drawing the set', "in the map's words");
    assert.deepEqual([found.partName, found.stageName], ['Picture service', 'Make the pictures']);
    assert.deepEqual(found.counts, { ai: 2, ml: 0, rules: 4, models: ['gpt-5.2', 'gpt-image-1'] });
    assert.deepEqual(
      shape(found.steps),
      [
        [3, 'rule', 'Runs drawOne for each of parts at the same time'],
        [
          4,
          'call',
          'planSet',
          [
            [12, 'read', 'art/style.md'],
            [12, 'rule', 'Picks by kind: chart → chart-prompt · otherwise photo-prompt'],
            [13, 'call', 'pickStyle', [[2, 'rule', 'When brand is "dark": "night" · otherwise "day"']]],
            [14, 'ai', 'Asks gpt-5.2 for JSON'],
          ],
        ],
        [
          5,
          'call',
          'drawOne',
          [
            [25, 'ai', 'Asks gpt-image-1 for a picture'],
            [26, 'rule', 'Tries again when it fails, up to 3 (withRetry)'],
            [27, 'write', 'runs/*/picture.png'],
          ],
        ],
        [7, 'call', 'planSet', 'seen'],
      ],
      'each function opens once',
    );
    const call = found.steps[1];
    assert.equal(call.what, 'Plans a prompt for each part');
    assert.deepEqual(call.counts, { ai: 1, ml: 0, rules: 2, models: ['gpt-5.2'] });
    // The AI call: its model, what it answers with, and the first lines it is told.
    const ai = call.steps.find((step: any) => step.kind === 'ai');
    assert.equal(ai.id, plan);
    assert.deepEqual(
      ai.models.map((model: any) => [model.value, model.key]),
      [['openai/gpt-5.2', 'planner.model']],
    );
    assert.equal(ai.json, true);
    assert.equal(ai.does, 'An AI model writes one prompt per part.');
    assert.deepEqual(
      ai.prompts.map((piece: any) => [piece.file, piece.role, piece.lines, piece.first]),
      [
        [
          'art/prompts/plan.md',
          'file',
          5,
          '# Plan\nPlan one picture about ⟨topic⟩.\nKeep it short.\nOne idea per picture.',
        ],
      ],
    );
    assert.deepEqual(ai.inputs, ['art/style.md']);
    // What it writes, with the newest file a run left.
    const written = found.steps[2].steps.at(-1);
    assert.equal(written.latest.file, 'runs/b/picture.png');
    const read = call.steps[0];
    assert.equal(read.latest.file, 'art/style.md');
    // Where it starts: the other programs whose calls land on it.
    assert.deepEqual(
      found.programs.map((item: any) => item.partName + ': ' + item.label),
      ['Command-line tool: calls tool make_set'],
    );
    assert.ok(found.size >= 12 && !found.cut);
  } finally {
    done();
  }
});

test("a process can start from an AI call or a function's key; who calls it is listed upward", { skip }, () => {
  const { input, draw, done } = pictures();
  try {
    const fromCall = processFor(input, { id: draw }) as any;
    assert.equal(fromCall.symbol, 'drawOne');
    assert.deepEqual(
      fromCall.callers.map((caller: any) => [caller.depth, caller.symbol, caller.what]),
      [[1, 'makeSetTool', 'Starts drawing the set']],
    );
    assert.deepEqual(
      shape(fromCall.steps).map((step: any) => step[1]),
      ['ai', 'rule', 'write'],
    );
    const byKey = processFor(input, { key: 'art/prompts.ts#pickStyle@1' }) as any;
    assert.deepEqual(
      byKey.callers.map((caller: any) => [caller.depth, caller.symbol]),
      [
        [1, 'planSet'],
        [2, 'makeSetTool'],
      ],
    );
    // Nothing known there, or no logic saved yet: nothing, never an error.
    assert.equal(processFor(input, { key: 'art/none.ts#nothing@1' }), undefined);
    assert.equal(processFor({ ...input, wiring: { ...input.wiring, logic: undefined } }, { id: draw }), undefined);
  } finally {
    done();
  }
});
