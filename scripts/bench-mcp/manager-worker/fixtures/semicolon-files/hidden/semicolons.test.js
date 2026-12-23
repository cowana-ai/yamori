import assert from 'node:assert/strict';
import test from 'node:test';
import { readContacts } from '../src/contacts.js';
import { readLedger } from '../src/ledger.js';

test('a contact file with semicolons', () => {
  assert.deepEqual(readContacts('name;email\nIda;ida@example.com'), [{ name: 'Ida', email: 'ida@example.com' }]);
});
test('a comma inside a value stays there when semicolons separate', () => {
  assert.deepEqual(readContacts('name;city\nIda;Bergen, Norway'), [{ name: 'Ida', city: 'Bergen, Norway' }]);
});
test('files with commas read as before', () => {
  assert.deepEqual(readContacts('name,note\nIda,likes tea; no milk'), [{ name: 'Ida', note: 'likes tea; no milk' }]);
});
test('semicolons in a ledger note stay in the note', () => {
  assert.equal(readLedger('2026-01-02,40,paid late; reminded twice')[0].note, 'paid late; reminded twice');
});
