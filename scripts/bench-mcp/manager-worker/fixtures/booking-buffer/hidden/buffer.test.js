import assert from 'node:assert/strict';
import test from 'node:test';
import { book } from '../src/book.js';

const taken = [{ start: 600, end: 660 }];

test('15 minutes stay free after a booking', () => {
  assert.equal(book(taken, { start: 674, end: 700 }).booked, false);
  assert.equal(book(taken, { start: 675, end: 700 }).booked, true);
});
test('and before one', () => {
  assert.equal(book(taken, { start: 540, end: 586 }).booked, false);
  assert.equal(book(taken, { start: 540, end: 585 }).booked, true);
});
test('the confirmation mail reads as it did', () => {
  assert.equal(book([], { start: 540, end: 600 }).mail, 'Your room is booked from 09:00 to 10:00.');
});
