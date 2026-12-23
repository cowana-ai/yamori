// A function that only hands the work to one bigger function of the program (stages/logic-index.ts):
// a tool or a command around the function that does the work. Read from the code, no names.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FnLogic } from '../src/stages/logic.ts';
import { wrappedOf } from '../src/stages/logic-index.ts';

const fn = (key: string, extra: Partial<FnLogic> & { lines: number }): FnLogic => {
  const [file = '', symbol = ''] = key.split('#');
  const { lines, ...rest } = extra;
  return { key, file, symbol, line: 1, end: lines, ...rest };
};
const work = fn('app/write.py#write_all', {
  lines: 80,
  rules: Array.from({ length: 6 }, (_, at) => ({
    kind: 'check' as const,
    line: 5 + at,
    end: 5 + at,
    text: 'Rejects when …',
  })),
  reach: { ai: ['a1'], ml: [], rules: 12 },
});
const small = fn('app/log.py#note', { lines: 4 });
const index = (...list: FnLogic[]) => new Map(list.map((one) => [one.key, one]));

test('a tool that hands back what the workhorse gives it wraps it', () => {
  const tool = fn('app/tools.py#write_tool', {
    lines: 9,
    calls: [
      { key: work.key, line: 6 },
      { key: small.key, line: 4 },
    ],
    returns: ['shape', 'write_all'],
  });
  assert.equal(wrappedOf(tool, index(tool, work, small))?.key, work.key);
});

test('a command that runs it and prints, returning nothing, wraps it too', () => {
  const command = fn('app/cli.py#run', { lines: 6, calls: [{ key: work.key, line: 3 }], returns: [] });
  assert.equal(wrappedOf(command, index(command, work))?.key, work.key);
});

test('not a wrapper: a check that decides on the result, two callees of a size, its own AI call, another language, unknown returns', () => {
  const guard = fn('app/approval.py#refuse', {
    lines: 4,
    calls: [{ key: work.key, line: 2 }],
    returns: [],
    rules: [{ kind: 'check', line: 2, end: 3, text: 'Rejects when approved' }],
  });
  assert.equal(wrappedOf(guard, index(guard, work)), undefined, 'it decides on the result');
  const other = fn('app/plan.py#plan_all', { lines: 70, reach: { ai: ['a2'], ml: [], rules: 10 } });
  const both = fn('app/run.py#both', {
    lines: 8,
    calls: [
      { key: work.key, line: 3 },
      { key: other.key, line: 4 },
    ],
    returns: ['write_all'],
  });
  assert.equal(wrappedOf(both, index(both, work, other)), undefined, 'no one callee outweighs the rest');
  const asks = fn('app/run.py#asks', {
    lines: 8,
    calls: [{ key: work.key, line: 3 }],
    returns: ['write_all'],
    ai: [{ id: 'x', line: 5 }],
  });
  assert.equal(wrappedOf(asks, index(asks, work)), undefined, 'it asks a model itself');
  const web = fn('web/Panel.tsx#write_all', { lines: 90 });
  const py = fn('app/view.py#show', { lines: 5, calls: [{ key: web.key, line: 2 }], returns: ['write_all'] });
  assert.equal(wrappedOf(py, index(py, web)), undefined, 'a name shared with another language');
  const unread = fn('app/run.py#unread', { lines: 5, calls: [{ key: work.key, line: 2 }] });
  assert.equal(wrappedOf(unread, index(unread, work)), undefined, 'what it returns is not known');
});

test('a tool that hands the work to a runner and returns what the runner gives wraps the work', () => {
  const runner = fn('app/run.py#run_job', { lines: 4 });
  const tool = fn('app/tools.py#write_tool', {
    lines: 20,
    calls: [
      { key: runner.key, line: 18 },
      { key: work.key, line: 18 },
    ],
    returns: ['run_job'],
  });
  assert.equal(wrappedOf(tool, index(tool, work, runner))?.key, work.key);
  // Handed over on another line than the one it returns: it does something with the result.
  const other = fn('app/tools.py#write_and_shape', {
    lines: 20,
    calls: [
      { key: work.key, line: 12 },
      { key: runner.key, line: 18 },
    ],
    returns: ['run_job'],
  });
  assert.equal(wrappedOf(other, index(other, work, runner)), undefined);
});
