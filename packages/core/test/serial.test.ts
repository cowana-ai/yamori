import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serial } from '../src/stages/serial.ts';

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('serial: one job at a time, in the order asked; a failed job does not stop the next', async () => {
  const queue = serial();
  let running = 0,
    most = 0;
  const order: string[] = [];
  const job = (name: string, ms: number, fail = false) =>
    queue(async () => {
      running++;
      most = Math.max(most, running);
      order.push('start ' + name);
      await tick(ms);
      running--;
      order.push('end ' + name);
      if (fail) throw new Error(name + ' failed');
      return name;
    });
  const a = job('a', 20),
    b = job('b', 5, true),
    c = job('c', 1);
  assert.equal(queue.size(), 3);
  assert.equal(await a, 'a');
  await assert.rejects(b, /b failed/);
  assert.equal(await c, 'c');
  assert.equal(most, 1, 'never two at once');
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  assert.equal(queue.size(), 0);
});
