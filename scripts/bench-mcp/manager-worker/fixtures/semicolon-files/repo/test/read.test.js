import assert from 'node:assert/strict';
import test from 'node:test';
import { readContacts } from '../src/contacts.js';
import { readLedger } from '../src/ledger.js';

test('contacts by column name', () => {
  assert.deepEqual(readContacts('name,email\nIda,ida@example.com'), [{ name: 'Ida', email: 'ida@example.com' }]);
});

test('a ledger line', () => {
  assert.deepEqual(readLedger('2026-01-02,40,rent'), [{ date: '2026-01-02', amount: 40, note: 'rent' }]);
});
