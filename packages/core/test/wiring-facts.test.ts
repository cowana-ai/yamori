// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring and stubbed views.
// What agents read about how parts call each other (stages/wiring-facts.ts): only from the
// wiring the map saved, per part and per stage (callers, calls, files with the other parts
// using them, AI calls with model and setting), and how list_stages and get_stage on both
// servers (the lean one and the editor's) show it within their budgets.
import './helpers/user-dir.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BUDGETS, compact, less, tokens } from '../src/mcp/budgets.ts';
import { getStage } from '../src/mcp/tools/get-stage.ts';
import { listStages } from '../src/mcp/tools/list-stages.ts';
import { aiId } from '../src/stages/ai-index.ts';
import { closeStageDb, dbPath } from '../src/stages/db.ts';
import { createStageTools } from '../src/stages/mcp-tools.ts';
import { WIRING_VERSION } from '../src/stages/wiring.ts';
import {
  aiLine,
  capped,
  logicLine,
  logicSum,
  partWiring,
  savedWiring,
  stageWiring,
  systemLinks,
} from '../src/stages/wiring-facts.ts';
import { flowMap, noSqlite } from './helpers/flow-map.ts';

const skip = noSqlite;
const PART_LINKS = [
  {
    from: 'web',
    to: 'server',
    kinds: ['route'],
    names: ['POST /api/visuals'],
    count: 2,
    confidence: 'exact',
    label: 'requests POST /api/visuals, GET /api/settings',
  },
  {
    from: 'cli',
    to: 'art',
    kinds: ['tool'],
    names: ['make_set'],
    count: 1,
    confidence: 'exact',
    label: 'calls tool make_set',
  },
  {
    from: 'review',
    to: 'art',
    kinds: ['import'],
    names: [],
    count: 1,
    confidence: 'ambiguous',
    label: 'uses code from',
  },
  // A part no longer on the map: never told.
  { from: 'cli', to: 'gone', kinds: ['tool'], names: ['x'], count: 1, confidence: 'exact', label: 'calls tool x' },
];
const saved = (db: any, wiring: any) =>
  db.setMeta('wiring', JSON.stringify({ ...wiring, version: WIRING_VERSION, hash: 'h', partLinks: PART_LINKS }));

test('facts come only from a wiring the map saved with this version', { skip }, () => {
  const { db, wiring } = flowMap();
  assert.equal(savedWiring(db), undefined, 'nothing saved: no facts');
  db.setMeta('wiring', JSON.stringify({ ...wiring, version: WIRING_VERSION - 1, hash: 'h' }));
  assert.equal(savedWiring(db), undefined, 'an older wiring is not read');
  db.setMeta('wiring', '{not json');
  assert.equal(savedWiring(db), undefined);
  saved(db, wiring);
  assert.equal(savedWiring(db)?.hash, 'h');
  assert.equal(stageWiring(db, undefined, 'art', 'make'), undefined);
  assert.equal(partWiring(db, undefined, 'art'), undefined);
  assert.deepEqual(systemLinks(db, undefined), []);
});

test('a stage: who calls into it, what it calls, its files with the other parts using them, its AI calls', {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  saved(db, wiring);
  const facts = savedWiring(db);
  const make = stageWiring(db, facts, 'art', 'make');
  assert.deepEqual(make?.calledBy, ['Command-line tool › Run the stage loop: calls tool make_set']);
  assert.deepEqual(make?.calls, []);
  assert.deepEqual(make?.reads, [
    'style/visuals.md (also Reviewer)',
    'style/rubric.yaml (also Reviewer)',
    'structure.md',
  ]);
  assert.deepEqual(
    make?.ai.map((call) => [call.symbol, call.output, call.models.map((model) => `${model.value}@${model.key}`)]),
    [
      ['planSet', 'text', ['openai/gpt-5.2@planner.model']],
      ['drawOne', 'image', ['openai/gpt-image-1@art.model']],
    ],
  );
  const [plan, draw] = make?.ai || [];
  assert.equal(
    aiLine(plan as any),
    'planSet (art/handler.ts:11): text from openai/gpt-5.2 (setting planner.model, art/config.json:2); prompt art/plan_prompt.ts',
  );
  assert.equal(
    aiLine(plan as any, { brief: true }),
    'planSet: text from openai/gpt-5.2 (setting planner.model, config.json:2); prompt plan_prompt.ts',
  );
  assert.equal(
    aiLine(draw as any, { brief: true }),
    'drawOne: a picture from openai/gpt-image-1 (setting art.model, config.json:2)',
  );
  // A model written at the call has no setting.
  assert.equal(
    aiLine(
      { ...(draw as any), models: [{ value: 'openai/gpt-image-1-mini', key: '', file: 'art/draw.ts', line: 9 }] },
      { brief: true },
    ),
    'drawOne: a picture from openai/gpt-image-1-mini (written in the code, draw.ts:9)',
  );
  // The files pasted into its message, as its card says.
  assert.equal(
    aiLine(
      { ...(plan as any), inputs: ['checks/questions.yaml', 'readers/profile.md', 'notes/tone.md'] },
      { brief: true },
    ),
    'planSet: text from openai/gpt-5.2 (setting planner.model, config.json:2); prompt plan_prompt.ts; pasted in questions.yaml, profile.md +1',
  );
  // A model matched only by its setting's name says so.
  const judge = stageWiring(db, facts, 'review', 'judge');
  assert.match(
    aiLine(judge?.ai.find((call) => call.symbol === 'judge_image') as any),
    /m-image .*, likely \(matched by setting name\)/,
  );
  // With no model in the code, the map's own note says what the step asks.
  const notes = stageWiring(db, facts, 'server', 'notes');
  assert.equal(
    aiLine(notes?.ai[0] as any, { brief: true }),
    'edit: Has the AI rewrite a note (model chosen at run time)',
  );
  assert.deepEqual(notes?.calledBy, ['Web app › Settings: requests GET /api/settings']);
  // A call into a place no stage covers names only the part.
  assert.deepEqual(stageWiring(db, facts, 'server', 'run')?.calls, ['Command-line tool: runs cli']);
  assert.equal(stageWiring(db, facts, 'art', 'sketch'), undefined, 'nothing in or out: no facts');
});

test('a part and the system: callers and calls by part; links seen in the code, parts on the map only', {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  saved(db, wiring);
  const facts = savedWiring(db);
  assert.deepEqual(partWiring(db, facts, 'cli'), {
    calledBy: ['Server: runs cli'],
    calls: ['Picture service: calls tool make_set', 'Reviewer: calls tool review'],
  });
  assert.equal(partWiring(db, facts, 'nobody'), undefined);
  assert.deepEqual(systemLinks(db, facts), [
    { from: 'cli', to: 'art', label: 'calls tool make_set' },
    { from: 'web', to: 'server', label: 'requests POST /api/visuals, GET /api/settings' },
    { from: 'review', to: 'art', label: 'uses code from (maybe)' },
  ]);
});

test('lists are cut with a count of the rest, never below what is kept', () => {
  assert.deepEqual(capped(['a', 'b', 'c'], 2), ['a', 'b', '+1 more']);
  assert.deepEqual(capped(['a'], 2), ['a']);
  const list = ['a', 'b', 'c', '+4 more'];
  assert.equal(less(list, 2), true);
  assert.deepEqual(list, ['a', 'b', '+5 more']);
  assert.equal(less(list, 2), false, 'two left');
  const plain = ['a', 'b', 'c'];
  assert.equal(less(plain, 1), true);
  assert.deepEqual(plain, ['a', 'b', '+1 more']);
});

// The lean server's answers from stubbed views: long wiring is cut before steps, and a big
// system keeps every part.
const lean = (views: { list?: any; get?: any; workflows?: any[] }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-facts-'));
  const yamori: any = {
    stages: { workflows: () => views.workflows || [], list: () => views.list, get: () => views.get },
  };
  return { yamori, root, client: () => 'test', now: () => new Date() } as any;
};

test("lean get_stage: the stage's wiring in brief lines, cut before its steps, within budget", () => {
  const long = (n: number, text: string) =>
    Array.from({ length: n }, (_, i) => `${text} number ${i} with some more words to fill the line`);
  const call = (i: number) => ({
    symbol: `call${i}`,
    file: `deep/folder/file${i}.ts`,
    line: i,
    output: 'text',
    models: [{ value: 'vendor/model-x', key: 'a.b.model', file: 'deep/folder/config.json', line: 3 }],
    prompts: ['deep/folder/prompts/p.md'],
  });
  const view = {
    workflowId: 'w',
    id: 's',
    name: 'Stage',
    gist: 'g',
    notes: '',
    pendingSummaries: [],
    steps: Array.from({ length: 12 }, (_, i) => ({
      file: `src/f${i}.ts`,
      symbol: `fn${i}`,
      lines: [1, 9],
      does: 'Does a thing that takes a few words to say here.',
    })),
    wiring: {
      calledBy: long(6, 'Caller › stage: calls tool'),
      calls: long(3, 'Callee: runs'),
      reads: long(8, 'some/file.md (also Other)'),
      writes: [],
      ai: Array.from({ length: 6 }, (_, i) => call(i)),
    },
  };
  const answer: any = getStage.run(lean({ get: view }), { stage: 's' });
  assert.ok(tokens(compact(answer)) <= BUDGETS.getStage.brief);
  assert.equal(answer.wiring.ai[0], 'call0: text from vendor/model-x (setting a.b.model, config.json:3); prompt p.md');
  assert.ok(
    answer.wiring.calledBy.length <= 5 && answer.wiring.calledBy.at(-1).startsWith('+'),
    'at most four callers and a count',
  );
  assert.ok(answer.steps.length >= 6, `steps kept: ${answer.steps.length}`);
  for (const list of Object.values(answer.wiring) as string[][])
    if (list.length > 3) assert.fail('lists are cut to two before a step goes');
  const full: any = getStage.run(lean({ get: view }), { stage: 's', detail: 'full' });
  assert.equal(
    full.wiring.ai[0],
    'call0 (deep/folder/file0.ts:0): text from vendor/model-x (setting a.b.model, deep/folder/config.json:3); prompt deep/folder/prompts/p.md',
  );
  const plain: any = getStage.run(lean({ get: { ...view, wiring: undefined } }), { stage: 's' });
  assert.equal(plain.wiring, undefined, 'no saved wiring: the answer is as before');
});

test('lean list_stages: links seen in the code read "A → B: …"; a dozen parts all stay, by stage counts', () => {
  const parts = Array.from({ length: 12 }, (_, i) => ({
    workflow: { id: `part-${i}`, name: `Part number ${i}` },
    stageNames: ['Read the input', 'Check it', 'Write the output', 'Report', 'Clean up'],
  }));
  const links = [
    ...parts.slice(1).map((item, i) => ({
      from: 'part-0',
      to: item.workflow.id,
      label: `calls tool tool_${i}, other_${i} +2`,
      found: true as const,
    })),
    { from: 'part-1', to: 'part-2', label: 'hands leads to' },
  ];
  const system = {
    summary: 'A system of a dozen parts that hand work along from one to the next, told in a sentence or two.',
    parts,
    links,
  };
  const answer: any = listStages.run(lean({ list: system, workflows: parts.map((item) => item.workflow) }), {});
  assert.ok(tokens(compact(answer)) <= BUDGETS.listStages.brief, `${tokens(compact(answer))} tokens`);
  assert.equal(answer.parts.length, 12, 'every part stays');
  assert.equal(answer.more, 0);
  assert.equal(answer.links[0], 'Part number 0 → Part number 1: calls tool tool_0, other_0 +2');
  assert.match(answer.links.at(-1), /^\+\d+ more$/);
  // A model's link reads as before.
  const one: any = listStages.run(
    lean({
      list: { parts: parts.slice(0, 3), links: [links.at(-1)] },
      workflows: parts.slice(0, 3).map((item) => item.workflow),
    }),
    {},
  );
  assert.deepEqual(one.links, ['Part number 1 hands leads to Part number 2']);
  // One part: who calls it and what it calls.
  const part = {
    workflow: { id: 'part-0', name: 'Part number 0' },
    stages: [{ id: 's', name: 'S' }],
    wiring: { calledBy: ['Other: runs part-0'], calls: ['Part number 1: calls tool a'] },
  };
  const view: any = listStages.run(lean({ list: part, workflows: [part.workflow] }), { workflow: 'part-0' });
  assert.deepEqual(view.wiring, { calledBy: ['Other: runs part-0'], calls: ['Part number 1: calls tool a'] });
});

test("the editor's server tells the same facts: brief lines and full lists", { skip }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-facts-'));
  fs.mkdirSync(path.dirname(dbPath(root)), { recursive: true });
  const { db, wiring } = flowMap(dbPath(root));
  saved(db, wiring);
  db.close();
  const tools = createStageTools({ root: () => root });
  try {
    const data = { graph: { files: {} } };
    const brief = tools.handlers.get_stage(data, { workflow: 'art', stage: 'make' }) as string;
    assert.match(
      brief,
      /\nCalled by \(from the code\):\n- Command-line tool › Run the stage loop: calls tool make_set\n/,
    );
    assert.match(brief, /\nReads:\n- style\/visuals\.md \(also Reviewer\)\n/);
    assert.match(
      brief,
      /\nAI calls:\n- planSet: text from openai\/gpt-5\.2 \(setting planner\.model, config\.json:2\); prompt plan_prompt\.ts\n- drawOne: a picture from openai\/gpt-image-1/,
    );
    const full: any = tools.handlers.get_stage(data, { workflow: 'art', stage: 'make', detail: 'full' });
    assert.equal(
      full.wiring.ai[0],
      'planSet (art/handler.ts:11): text from openai/gpt-5.2 (setting planner.model, art/config.json:2); prompt art/plan_prompt.ts',
    );
    const part = tools.handlers.list_stages(data, { workflow: 'cli' }) as string;
    assert.match(
      part,
      /\nCalled by \(from the code\):\n- Server: runs cli\nCalls \(from the code\):\n- Picture service: calls tool make_set\n- Reviewer: calls tool review\n/,
    );
    const system = tools.handlers.list_stages(data, {}) as string;
    assert.match(
      system,
      /\nLinks:\n- Command-line tool → Picture service: calls tool make_set\n- Web app → Server: requests POST \/api\/visuals, GET \/api\/settings\n/,
    );
    const systemFull: any = tools.handlers.list_stages(data, { detail: 'full' });
    assert.ok(systemFull.links.includes('Reviewer → Picture service: uses code from (maybe)'));
    assert.equal(
      (tools.handlers.get_stage(data, { workflow: 'art', stage: 'sketch' }) as string).includes('Called by'),
      false,
    );
  } finally {
    tools.close();
    closeStageDb(dbPath(root));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a stage's logic for agents: each step's AI calls, rules and calls into more; brief counts them in a line, full lists them, within budget", {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  const plan = aiId(wiring.ai[0].site),
    draw = aiId(wiring.ai[1].site);
  const rule = (kind: string, line: number, text: string) => ({ kind, line, end: line, text });
  const fn = (file: string, symbol: string, line: number, end: number, extra: any) => ({
    key: `${file}#${symbol}@${line}`,
    file,
    symbol,
    line,
    end,
    part: 'art',
    ...extra,
  });
  wiring.logic = [
    fn('art/tools.ts', 'makeSetTool', 1, 9, {
      rules: [rule('parallel', 3, 'Runs drawOne for each of parts at the same time')],
      calls: [
        { key: 'art/handler.ts#planSet@11', line: 4 },
        { key: 'art/handler.ts#drawOne@21', line: 5 },
      ],
    }),
    fn('art/handler.ts', 'planSet', 11, 19, {
      ai: [{ id: plan, line: 14 }],
      rules: [rule('table', 12, 'Picks by kind: chart → chart-prompt · otherwise photo-prompt')],
      calls: [{ key: 'art/prompts.ts#pickStyle@1', line: 13 }],
    }),
    fn('art/prompts.ts', 'pickStyle', 1, 8, {
      rules: [rule('choice', 2, 'When tone is "dark": "night" · otherwise "day"')],
    }),
    fn('art/handler.ts', 'drawOne', 21, 29, {
      ai: [{ id: draw, line: 25 }],
      rules: [rule('retry', 26, 'Tries again when it fails, up to 3 (withRetry)')],
    }),
  ];
  const make: any = stageWiring(db, wiring, 'art', 'make');
  assert.deepEqual(
    make.logic.map((step: any) => [
      step.symbol,
      step.marks.map((mark: any) => `${mark.kind}${mark.ai ? '+ai' : ''}: ${mark.text}`),
    ]),
    [
      [
        'makeSetTool',
        [
          'rule: parallel: Runs drawOne for each of parts at the same time',
          'call+ai: planSet: asks gpt-5.2, 2 decisions',
          'call+ai: drawOne: asks gpt-image-1, 1 decision',
        ],
      ],
      [
        'planSet',
        [
          'rule: table: Picks by kind: chart → chart-prompt · otherwise photo-prompt',
          'call: pickStyle: 1 decision',
          'ai+ai: Asks gpt-5.2',
        ],
      ],
      [
        'drawOne',
        ['ai+ai: Asks gpt-image-1 for a picture', 'rule: retry: Tries again when it fails, up to 3 (withRetry)'],
      ],
    ],
  );
  assert.deepEqual(make.logicCounts, { ai: 2, ml: 0, rules: 4, models: ['gpt-5.2', 'gpt-image-1'] });
  // AI calls and the calls on the way to one first; brief keeps three and leaves out calls into rules only.
  assert.equal(
    logicLine(make.logic[1]),
    'planSet: Asks gpt-5.2; table: Picks by kind: chart → chart-prompt · otherwise photo-prompt; pickStyle: 1 decision',
  );
  assert.equal(
    logicLine(make.logic[1], { brief: true }),
    'planSet: Asks gpt-5.2; table: Picks by kind: chart → chart-prompt · otherwise photo-prompt',
  );
  assert.equal(
    logicSum(make.logicCounts),
    '2 AI calls (gpt-5.2, gpt-image-1), 4 rules in its code and what it calls; detail full lists them by step',
  );
  // The lean server: one line of counts in brief, the steps' lines in full.
  const view = {
    workflowId: 'art',
    id: 'make',
    name: 'Make the pictures',
    gist: 'g',
    notes: '',
    pendingSummaries: [],
    steps: [{ file: 'art/tools.ts', symbol: 'makeSetTool', lines: [1, 9], does: 'Starts drawing the set' }],
    wiring: make,
  };
  const brief: any = getStage.run(lean({ get: view }), { stage: 'make' });
  assert.deepEqual(brief.wiring.logic, [
    '2 AI calls (gpt-5.2, gpt-image-1), 4 rules in its code and what it calls; detail full lists them by step',
  ]);
  assert.ok(tokens(compact(brief)) <= BUDGETS.getStage.brief);
  const full: any = getStage.run(lean({ get: view }), { stage: 'make', detail: 'full' });
  assert.equal(full.wiring.logic.length, 3);
  assert.match(
    full.wiring.logic[0],
    /^makeSetTool: planSet: asks gpt-5\.2, 2 decisions; drawOne: asks gpt-image-1, 1 decision; parallel: /,
  );
});
