import assert from 'node:assert/strict';
import test from 'node:test';
import { checkout } from '../src/checkout.js';

test('a month costs the plan’s price', () => {
  assert.equal(checkout({ plan: 'basic', months: 1, email: 'a@example.com' }).amount, 1099);
});

test('a year is 10% off', () => {
  assert.equal(checkout({ plan: 'basic', months: 12, email: 'a@example.com' }).amount, 11869);
});
