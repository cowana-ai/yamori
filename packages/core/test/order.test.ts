// In what order the code runs a part's stages or a stage's steps (stages/logic-index.ts lanesOf):
// lanes that start where the work starts and follow the calls in line order. Read from the code.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FnLogic } from '../src/stages/logic.ts';
import { lanesOf } from '../src/stages/logic-index.ts';

const fn = (key: string, calls: [string, number][] = []): FnLogic => {
  const [file = '', symbol = ''] = key.split('#');
  return {
    key,
    file,
    symbol,
    line: 1,
    end: 40,
    ...(calls.length ? { calls: calls.map(([to, line]) => ({ key: to, line })) } : {}),
  };
};
const index = (...list: FnLogic[]) => new Map(list.map((one) => [one.key, one]));
const box = (id: string, fns: string[], from: { kind: string; name: string }[] = []) => ({
  id,
  fns,
  starts: from.length ? fns.slice(0, 1) : [],
  from,
});

test('a lane starts at the tool and runs the boxes in the order of its calls, nested calls after the box that makes them', () => {
  const fns = index(
    // The tool's function calls gather at line 10, a helper of no box at 12 (which drafts), save at 30.
    fn('app/tools.py#write', [
      ['app/read.py#gather', 10],
      ['app/util.py#prepare', 12],
      ['app/save.py#save', 30],
    ]),
    fn('app/util.py#prepare', [['app/draft.py#draft', 3]]),
    // Drafting checks its draft: the check runs inside it, before saving.
    fn('app/draft.py#draft', [['app/check.py#check', 8]]),
    fn('app/read.py#gather'),
    fn('app/check.py#check'),
    fn('app/save.py#save'),
  );
  const lanes = lanesOf(
    [
      box('start', ['app/tools.py#write'], [{ kind: 'tool', name: 'write' }]),
      box('read', ['app/read.py#gather']),
      box('draft', ['app/draft.py#draft']),
      box('check', ['app/check.py#check']),
      box('save', ['app/save.py#save']),
    ],
    fns,
  );
  assert.deepEqual(lanes, [
    { items: ['start', 'read', 'draft', 'check', 'save'], from: [{ kind: 'tool', name: 'write' }] },
  ]);
});

test('another tool is its own lane, naming the boxes of the first lane it uses rather than repeating them', () => {
  const fns = index(
    fn('app/tools.py#write', [
      ['app/read.py#gather', 10],
      ['app/save.py#save', 30],
    ]),
    fn('app/tools.py#fix', [['app/save.py#save', 5]]),
    fn('app/read.py#gather'),
    fn('app/save.py#save'),
  );
  const lanes = lanesOf(
    [
      box('start', ['app/tools.py#write'], [{ kind: 'tool', name: 'write' }]),
      box('read', ['app/read.py#gather']),
      box('save', ['app/save.py#save']),
      box('fix', ['app/tools.py#fix'], [{ kind: 'command', name: 'fix' }]),
    ],
    fns,
  );
  assert.deepEqual(lanes, [
    { items: ['start', 'read', 'save'], from: [{ kind: 'tool', name: 'write' }] },
    { items: ['fix'], from: [{ kind: 'command', name: 'fix' }], uses: ['save'] },
  ]);
});

test('a helper three boxes share (parse a file) does not make its box the next one when reached from inside a flow', () => {
  const fns = index(
    fn('app/tools.py#write', [
      ['app/read.py#gather', 10],
      ['app/save.py#save', 30],
    ]),
    fn('app/read.py#gather', [['app/parse.py#parse', 3]]),
    fn('app/save.py#save', [['app/parse.py#parse', 3]]),
    fn('app/other.py#report', [['app/parse.py#parse', 3]]),
    fn('app/parse.py#parse'),
  );
  const lanes = lanesOf(
    [
      box('start', ['app/tools.py#write'], [{ kind: 'tool', name: 'write' }]),
      box('read', ['app/read.py#gather']),
      box('parse', ['app/parse.py#parse']),
      box('save', ['app/save.py#save']),
      box('report', ['app/other.py#report']),
    ],
    fns,
  );
  assert.deepEqual(lanes?.[0], { items: ['start', 'read', 'save'], from: [{ kind: 'tool', name: 'write' }] });
  assert.deepEqual(
    lanes?.slice(1).map((lane) => lane.items),
    [['parse'], ['report']],
    'the shared helper and what nothing starts are on their own',
  );
  assert.ok(lanes?.slice(1).every((lane) => lane.alone));
});

test('with no tool or command, a lane starts at the box no other box calls; nothing to order gives no lanes', () => {
  const fns = index(
    fn('a.py#run', [['b.py#step', 4]]),
    fn('b.py#step', [['c.py#last', 2]]),
    fn('c.py#last'),
    fn('d.py#apart'),
    fn('e.py#apart2'),
  );
  assert.deepEqual(lanesOf([box('b', ['b.py#step']), box('a', ['a.py#run']), box('c', ['c.py#last'])], fns), [
    { items: ['a', 'b', 'c'] },
  ]);
  assert.equal(
    lanesOf([box('d', ['d.py#apart']), box('e', ['e.py#apart2'])], fns),
    undefined,
    'boxes that do not call each other keep the grid',
  );
  assert.equal(lanesOf([box('a', ['a.py#run'])], fns), undefined);
});
