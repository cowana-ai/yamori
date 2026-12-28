// Clicks before background work (stages/turns.ts), and one parse for all the steps of a file (stages/step-trees.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { StepTrees } from '../src/stages/step-trees.ts';
import { answering, pause, turn } from '../src/stages/turns.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const busy = (ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until);
};

test('while a click is answered, background work waits; then it goes on', async () => {
  const said: string[] = [];
  const click = answering(async () => {
    await sleep(60);
    said.push('click');
  });
  const work = turn().then(() => said.push('background'));
  await Promise.all([click, work]);
  assert.deepEqual(said, ['click', 'background']);
});

test('background work is late, never stuck: a click that waits for it does not wait forever', async () => {
  const began = Date.now();
  await answering(() => turn());
  assert.ok(Date.now() - began < 4000);
});

test('work a click waits for lets others in, and never waits for the click', async () => {
  let others = false;
  await answering(async () => {
    busy(20);
    setImmediate(() => {
      others = true;
    });
    const began = Date.now();
    await pause();
    assert.ok(Date.now() - began < 1000);
  });
  assert.equal(others, true);
});

test('a file is parsed once for its steps, again when its text changed, and only a few are kept', () => {
  const trees = new StepTrees<string>(),
    gone: string[] = [];
  const parse = (name: string) => () => ({
    rootNode: name,
    delete: () => {
      gone.push(name);
    },
  });
  assert.equal(trees.root('a.js', 'one', parse('a1')), 'a1');
  assert.equal(
    trees.root('a.js', 'one', () => assert.fail('parsed again')),
    'a1',
  );
  assert.equal(trees.root('a.js', 'two', parse('a2')), 'a2');
  assert.deepEqual([trees.parses, gone], [2, ['a1']]);
  for (const name of ['b', 'c', 'd']) trees.root(name, name, parse(name));
  // The one looked at last stays; the oldest look goes.
  trees.root('a.js', 'two', () => assert.fail('parsed again'));
  trees.root('e', 'e', parse('e'));
  assert.deepEqual(gone, ['a1', 'b']);
  trees.clear();
  assert.deepEqual(gone.sort(), ['a1', 'a2', 'b', 'c', 'd', 'e']);
});
