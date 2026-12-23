import assert from 'node:assert/strict';
import test from 'node:test';
import { checkout } from '../src/checkout.js';

const pay = (order) => checkout({ plan: 'basic', email: 'a@example.com', ...order }).amount;

test('a student pays 15% less for a month', () => assert.equal(pay({ months: 1, student: true }), 934));
test('a student’s year is 15% off, not 15% and 10%', () => assert.equal(pay({ months: 12, student: true }), 11210));
test('everyone else pays what they did', () => {
  assert.equal(pay({ months: 1 }), 1099);
  assert.equal(pay({ months: 12, student: false }), 11869);
});
test('the receipt says the amount charged', () => {
  assert.match(checkout({ plan: 'basic', months: 1, email: 'a@example.com', student: true }).mail.body, /\$9\.34/);
});
