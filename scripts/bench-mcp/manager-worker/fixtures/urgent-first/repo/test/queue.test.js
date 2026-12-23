import assert from 'node:assert/strict';
import test from 'node:test';
import { lateCount } from '../src/board.js';
import { answerOrder } from '../src/queue.js';

const HOUR = 3600_000;
const now = 1000 * HOUR;
const ticket = (id, hours, extra = {}) => ({ id, open: true, since: now - hours * HOUR, ...extra });

test('the ticket waiting longest comes first', () => {
  assert.deepEqual(answerOrder([ticket('a', 1), ticket('b', 5)], now).map((one) => one.id), ['b', 'a']);
});

test('the board counts tickets over a day old', () => {
  assert.equal(lateCount([ticket('a', 30), ticket('b', 5, { urgent: true })], now), 1);
});
