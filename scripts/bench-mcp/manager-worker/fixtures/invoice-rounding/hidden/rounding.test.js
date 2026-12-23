import assert from 'node:assert/strict';
import test from 'node:test';
import { exportRows } from '../src/export.js';
import { invoiceTotal } from '../src/totals.js';

const line = { amount: 333, rate: 10 };

test('tax is rounded once for the invoice', () => {
  assert.equal(invoiceTotal([line, line, line, line]), 1465);
});
test('one line comes to what it did', () => assert.equal(invoiceTotal([line]), 366));
test('the accountant’s rows stay in whole cents', () => {
  assert.deepEqual(exportRows([line, { amount: 1000, rate: 20 }]), ['333;33', '1000;200']);
});
