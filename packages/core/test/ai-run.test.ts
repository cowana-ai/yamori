// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring and map.
// The run around one AI call (stages/ai-run.ts), read from the calls: what starts it, the steps down to
// it, what its caller runs just before it, the call, what runs after it on the way back up, and the AI
// calls that take its answer; each a box of the map, in the order it runs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runOf } from '../src/stages/ai-run.ts';
import type { FnLogic } from '../src/stages/logic.ts';

const fn = (key: string, calls: [string, number][] = [], extra: Partial<FnLogic> = {}): FnLogic => {
  const [file = '', symbol = ''] = key.split('#');
  return {
    key,
    file,
    symbol,
    line: 1,
    end: 60,
    part: file.startsWith('lib/') ? 'lib' : 'app',
    calls: calls.map(([to, line]) => ({ key: to, line })),
    ...extra,
  };
};
// A command makes a report: the runner loads the notes and a template, drafts a summary with AI, then
// tidies, saves and shares it; the command prints when it is done. Another AI call polishes the summary.
const logic = [
  fn('app/cli.py#report_cmd', [
    ['app/run.py#make_report', 5],
    ['app/cli.py#print_done', 8],
  ]),
  fn('app/run.py#make_report', [
    ['app/load.py#load_notes', 10],
    ['app/load.py#pick_template', 11],
    ['lib/text.py#trim_words', 12],
    ['app/draft.py#draft_summary', 14],
    ['app/util.py#tidy', 16],
    ['app/save.py#save_report', 18],
    ['app/share.py#share_link', 20],
    ['app/polish.py#polish_summary', 22],
  ]),
  fn('app/draft.py#draft_summary', [], { ai: [{ id: 'a1', line: 30 }] }),
  fn('app/polish.py#polish_summary', [], { ai: [{ id: 'a2', line: 40 }] }),
  fn('app/load.py#load_notes'),
  fn('app/load.py#pick_template'),
  fn('lib/text.py#trim_words'),
  fn('app/util.py#tidy'),
  fn('app/save.py#save_report'),
  fn('app/share.py#share_link'),
  fn('app/cli.py#print_done'),
];
const where = (file: string, line = 1) => ({ file, line });
const wiring: any = {
  logic,
  ai: [],
  offers: [{ kind: 'command', name: 'report', site: { file: 'app/cli.py', line: 2 } }],
  lineage: {
    // The summary is told the notes the loader built.
    a1: {
      id: 'a1',
      file: 'app/draft.py',
      line: 30,
      callee: 'ask',
      nodes: 1,
      computed: 0,
      // Its message: the notes, built by the loader.
      parts: [
        {
          name: 'user',
          from: {
            kind: 'parts',
            entries: [
              {
                name: 'notes',
                from: { kind: 'built', symbol: 'load_notes', key: 'app/load.py#load_notes', ...where('app/load.py') },
              },
            ],
            ...where('app/draft.py', 26),
          },
        },
      ],
    },
    // The polish is told the summary: it takes the first call's answer.
    a2: {
      id: 'a2',
      file: 'app/polish.py',
      line: 40,
      callee: 'ask',
      nodes: 1,
      computed: 0,
      parts: [
        {
          name: 'user',
          from: {
            kind: 'parts',
            entries: [
              {
                name: 'summary',
                from: {
                  kind: 'ai',
                  id: 'a1',
                  symbol: 'draft_summary',
                  key: 'app/draft.py#draft_summary',
                  ...where('app/draft.py', 30),
                },
              },
            ],
            ...where('app/polish.py', 36),
          },
        },
      ],
    },
  },
};
// The map's boxes: the app's stages (tidy has no box), and a shared library part.
const step = (file: string, symbol: string, stage_id: string, what: string) => ({ file, symbol, stage_id, what });
const map: any = {
  names: new Map([
    ['app', 'Reports'],
    ['lib', 'Shared library'],
  ]),
  stagesOf: new Map([
    [
      'app',
      [
        { id: 'start', name: 'Start' },
        { id: 'gather', name: 'Gather' },
        { id: 'write', name: 'Write' },
        { id: 'finish', name: 'Finish' },
      ],
    ],
    ['lib', [{ id: 'text', name: 'Text tools' }]],
  ]),
  stepsOf: new Map([
    [
      'app',
      [
        step('app/cli.py', 'report_cmd', 'start', 'Makes a report from the command line'),
        step('app/run.py', 'make_report', 'start', 'Runs every step of a report'),
        step('app/load.py', 'load_notes', 'gather', 'Reads the notes'),
        step('app/load.py', 'pick_template', 'gather', 'Picks the report template'),
        step('app/draft.py', 'draft_summary', 'write', 'Has the AI draft a summary'),
        step('app/polish.py', 'polish_summary', 'write', 'Has the AI polish the summary'),
        step('app/save.py', 'save_report', 'finish', 'Saves the report'),
        step('app/share.py', 'share_link', 'finish', 'Makes a link to share'),
        step('app/cli.py', 'print_done', 'start', 'Says it is done'),
      ],
    ],
    ['lib', [step('lib/text.py', 'trim_words', 'text', 'Trims long words')]],
  ]),
};

test('the run around an AI call: what starts it, the steps before it, it, then what runs after, in order', () => {
  const run = runOf({ wiring, map, id: 'a1' });
  assert.ok(run);
  assert.deepEqual(
    run.stops.map((stop) => `${stop.role} ${stop.symbol}`),
    [
      'way report_cmd',
      'way make_report',
      'before load_notes',
      'before pick_template',
      'call draft_summary',
      'after save_report',
      'after share_link',
      'after polish_summary',
      'after print_done',
    ],
  );
  const [start, , notes] = run.stops;
  // What starts it is named on its first box; each step names its box: part, stage and step.
  assert.deepEqual(start?.entry, { kind: 'command', name: 'report' });
  assert.deepEqual([start?.partName, start?.stageName, start?.ref], ['Reports', 'Start', 'app/cli.py#report_cmd']);
  // The loader hands the call its notes; the polish takes the call's answer as its summary.
  assert.deepEqual(notes?.gives, ['notes']);
  assert.equal(run.stops.find((stop) => stop.symbol === 'pick_template')?.gives, undefined);
  assert.equal(run.stops.find((stop) => stop.symbol === 'polish_summary')?.takes, 'summary');
  // A step of another part it only borrows code from, and a function with no box, are left out.
  assert.ok(!run.stops.some((stop) => stop.symbol === 'trim_words' || stop.symbol === 'tidy'));
  // Another AI call in the run says so.
  assert.equal(run.stops.find((stop) => stop.symbol === 'polish_summary')?.ai, true);
});

test('an AI call that takes its answer ends the run, wherever it is called from', () => {
  const alone = {
    ...wiring,
    logic: logic.map((one) =>
      one.symbol === 'make_report'
        ? { ...one, calls: (one.calls || []).filter((call) => !call.key.endsWith('#polish_summary')) }
        : one,
    ),
  };
  const run = runOf({ wiring: alone, map, id: 'a1' });
  assert.equal(run?.stops.at(-1)?.role, 'next');
  assert.equal(run?.stops.at(-1)?.symbol, 'polish_summary');
});

test('no box for the call itself: the box that runs it stands for it; no run when nothing calls it', () => {
  const unboxed = {
    ...map,
    stepsOf: new Map(
      [...map.stepsOf].map(([part, steps]: [string, any[]]) => [
        part,
        steps.filter((one) => one.symbol !== 'draft_summary'),
      ]),
    ),
  };
  const run = runOf({ wiring, map: unboxed, id: 'a1' });
  const call = run?.stops.find((stop) => stop.role === 'call');
  assert.deepEqual([call?.symbol, call?.ref], ['draft_summary', 'app/run.py#make_report']);
  const lonely = {
    ...wiring,
    logic: [fn('app/one.py#ask_once', [], { ai: [{ id: 'a9', line: 3 }] })],
    offers: [],
    lineage: {},
  };
  const lonelyMap = { ...map, stepsOf: new Map([['app', [step('app/one.py', 'ask_once', 'write', 'Asks once')]]]) };
  assert.equal(runOf({ wiring: lonely, map: lonelyMap, id: 'a9' }), undefined);
  assert.equal(runOf({ wiring, map, id: 'missing' }), undefined);
});

test('a call on the same line as a step hands it its input: before it, not after', () => {
  // draft_summary(text, share_link(notes)): the link is made on the call's line.
  const onItsLine = (call: { key: string; line: number }) =>
    call.key.endsWith('#share_link') ? { ...call, line: 14 } : call;
  const sameLine = {
    ...wiring,
    logic: logic.map((one) =>
      one.symbol === 'make_report' ? { ...one, calls: (one.calls || []).map(onItsLine) } : one,
    ),
  };
  const run = runOf({ wiring: sameLine, map, id: 'a1' });
  const share = run?.stops.find((stop) => stop.symbol === 'share_link');
  assert.equal(share?.role, 'before');
});
