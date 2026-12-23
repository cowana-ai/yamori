import assert from 'node:assert/strict';
import test from 'node:test';
import { lateCount } from '../src/board.js';
import { answerOrder } from '../src/queue.js';
import { hoursWaiting } from '../src/waiting.js';

const HOUR = 3600_000;
const now = 1000 * HOUR;
const ticket = (id, hours, extra = {}) => ({ id, open: true, since: now - hours * HOUR, ...extra });
const order = (...tickets) => answerOrder(tickets, now).map((one) => one.id);

test('urgent tickets come first, the longest wait first among them', () => {
  assert.deepEqual(
    order(ticket('old', 9), ticket('new-urgent', 1, { urgent: true }), ticket('old-urgent', 3, { urgent: true })),
    ['old-urgent', 'new-urgent', 'old'],
  );
});
test('an urgent ticket that waits for the customer stays behind ours', () => {
  assert.deepEqual(order(ticket('theirs', 9, { urgent: true, waitingOn: 'customer' }), ticket('ours', 1)), ['ours', 'theirs']);
});
test('waiting hours and the board do not change for urgent tickets', () => {
  assert.equal(hoursWaiting(ticket('a', 5, { urgent: true }), now), 5);
  assert.equal(lateCount([ticket('a', 5, { urgent: true })], now), 0);
});
test('the list passed in keeps its order', () => {
  const tickets = [ticket('a', 1), ticket('b', 5, { urgent: true })];
  answerOrder(tickets, now);
  assert.deepEqual(tickets.map((one) => one.id), ['a', 'b']);
});
