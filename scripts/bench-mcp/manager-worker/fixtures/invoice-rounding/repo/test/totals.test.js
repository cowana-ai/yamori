import assert from 'node:assert/strict';
import test from 'node:test';
import { invoiceTotal } from '../src/totals.js';

test('a total with tax', () => {
  assert.equal(invoiceTotal([{ amount: 1000, rate: 20 }]), 1200);
});
