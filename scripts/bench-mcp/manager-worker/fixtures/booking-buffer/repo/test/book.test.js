import assert from 'node:assert/strict';
import test from 'node:test';
import { book } from '../src/book.js';

test('a free room is booked', () => {
  assert.equal(book([], { start: 540, end: 600 }).booked, true);
});

test('a taken room is not', () => {
  assert.equal(book([{ start: 540, end: 600 }], { start: 570, end: 630 }).booked, false);
});
