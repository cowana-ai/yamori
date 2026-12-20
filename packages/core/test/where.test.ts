// Where a function sits in the program (stages/where.ts), read from the calls: what starts it, the
// shortest ways down to it, its callers with the line where each uses it, and whether that feeds an AI.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FnLogic } from '../src/stages/logic.ts';
import { whereItSits, whereWords } from '../src/stages/where.ts';

const fn = (key: string, calls: [string, number][] = [], extra: Partial<FnLogic> = {}): FnLogic => {
  const [file = '', symbol = ''] = key.split('#');
  return {
    key,
    file,
    symbol,
    line: 1,
    end: 60,
    ...(calls.length ? { calls: calls.map(([to, line]) => ({ key: to, line })) } : {}),
    ...extra,
  };
};
const fns = new Map(
  [
    fn('app/tools.py#write_tool', [['app/run.py#run_all', 4]]),
    fn('app/run.py#run_all', [['app/draft.py#draft_part', 12]]),
    fn('app/cli.py#fix_cmd', [['app/fix.py#fix', 3]]),
    fn('app/fix.py#fix', [['app/draft.py#draft_part', 9]]),
    // It uses the brief on line 20 and asks a model on line 24: the brief feeds that call.
    fn('app/draft.py#draft_part', [['app/brief.py#brief', 20]], { ai: [{ id: 'a1', line: 24 }] }),
    fn('app/brief.py#brief'),
  ].map((one) => [one.key, one]),
);
const input = {
  home: fns.get('app/brief.py#brief') as FnLogic,
  fns,
  callsOf: (key: string) => fns.get(key)?.calls || [],
  entries: new Map([
    ['app/tools.py#write_tool', [{ kind: 'tool', name: 'write' }]],
    ['app/cli.py#fix_cmd', [{ kind: 'command', name: 'fix' }]],
  ]),
  does: (one: FnLogic) => ({ draft_part: 'Drafts one part', run_all: 'Writes every part' })[one.symbol],
  lineOf: (file: string, line: number) =>
    file === 'app/draft.py' && line === 20 ? '    messages = build(part, brief(part))' : undefined,
  modelsOf: (id: string) => (id === 'a1' ? ['model-x'] : []),
};

test('what starts it, the shortest ways down to it, and its caller with the line that uses it', () => {
  const where = whereItSits(input);
  assert.deepEqual(where.entries.map((entry) => `${entry.kind} ${entry.name}`).sort(), ['command fix', 'tool write']);
  assert.deepEqual(
    where.paths.map((way) => way.map((node) => node.symbol)),
    [
      ['write_tool', 'run_all', 'draft_part'],
      ['fix_cmd', 'fix', 'draft_part'],
    ].sort((a, b) => a.length - b.length || 0),
  );
  assert.deepEqual(where.callers, [
    {
      key: 'app/draft.py#draft_part',
      symbol: 'draft_part',
      file: 'app/draft.py',
      line: 1,
      does: 'Drafts one part',
      at: 20,
      code: 'messages = build(part, brief(part))',
      feeds: { symbol: 'draft_part', models: ['model-x'] },
    },
  ]);
});

test('as lines a model reads: each way from what starts it, and what its result becomes', () => {
  const words = whereWords(whereItSits(input), 'brief');
  assert.ok(
    words.paths.includes(
      'tool write → write_tool → run_all (Writes every part) → draft_part (Drafts one part) → brief',
    ),
  );
  assert.deepEqual(words.feeds, [
    'draft_part uses it on line 20: messages = build(part, brief(part)); there it builds what draft_part sends to model-x',
  ]);
});

test('a function nothing starts has no ways to it; a caller that asks no model after it does not feed one', () => {
  const alone = new Map([fn('a.py#helper', [['a.py#leaf', 5]]), fn('a.py#leaf')].map((one) => [one.key, one]));
  const where = whereItSits({
    ...input,
    home: alone.get('a.py#leaf') as FnLogic,
    fns: alone,
    callsOf: (key: string) => alone.get(key)?.calls || [],
    entries: new Map(),
  });
  assert.deepEqual([where.entries, where.paths], [[], []]);
  assert.equal(where.callers[0]?.feeds, undefined);
});
