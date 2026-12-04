'use strict';
// Function cards with too many checks, or one bad block, no longer fail a whole file
// (agent optimization spec, item 5).
const test = require('node:test');
const assert = require('node:assert/strict');
const { expandCardSection, onCardWarning, parseCard } = require('../src/engine/cards.ts');
const { parseResult, retryFailedBlocks } = require('../src/engine/engine.cjs');

const card = (checks) => ({
  p: 'Find a user.', i: 'email', r: 'User or null', x: '',
  s: ['2-3 If email is empty', '3     Return null', '13 Query the user index'],
  c: checks,
});
const check = (n) => `+${n} Case ${n} -> handled`;
const source = { name: 'users.py', language: 'python', startLine: 1, text: 'code\n'.repeat(40) };

test('a card with more checks than the limit keeps the first three, and logs it', () => {
  const warnings = [];
  onCardWarning((message) => warnings.push(message));
  try {
    const long = expandCardSection({ title: 'lookup', startLine: 1, endLine: 20, card: card([2, 3, 4, 5, 13].map(check)) });
    assert.equal(parseCard(long.pseudocode).rows.filter((row) => row.kind === 'card-handled').length, 3);
    // A block under 12 lines gets no checks at all.
    const short = expandCardSection({ title: 'tiny', startLine: 1, endLine: 5, card: { ...card(['+2 One -> handled']), s: ['2-3 If email is empty'] } });
    assert.doesNotMatch(short.pseudocode, /EDGE CASES/);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /Dropped 2 check\(s\) from "lookup": at most 3/);
    assert.match(warnings[1], /"tiny": blocks under 12 lines get none/);
  } finally {
    onCardWarning(() => {});
  }
});

test('one invalid block is left out, not the file, when generation asks for it', () => {
  const good = { title: 'lookup', startLine: 1, endLine: 20, card: card([check(2)]) };
  const bad = { title: 'broken', startLine: 21, endLine: 30, card: { ...card([]), s: ['2-99 Out of range'] } };
  const raw = JSON.stringify({ title: 'Users', summary: 'Find a user.', sections: [good, bad] });
  // Without the option (a refresh of exact blocks, a cached answer) it still fails.
  assert.throws(() => parseResult(raw, source, { dropInvalidLinks: true }), /invalid compact function card/);
  const parsed = parseResult(raw, source, { dropInvalidLinks: true, validateCards: true, dropInvalidBlocks: true });
  assert.deepEqual(parsed.sections.map((s) => s.title), ['lookup']);
  assert.equal(parsed.failedBlocks.length, 1);
  assert.deepEqual([parsed.failedBlocks[0].startLine, parsed.failedBlocks[0].endLine], [21, 30]);
  // If every block is invalid, the first error is reported as before.
  const allBad = JSON.stringify({ title: 'Users', summary: 'S', sections: [bad] });
  assert.throws(() => parseResult(allBad, source, { dropInvalidBlocks: true }), /invalid compact function card/);
});

test('a dropped block is written again on its own, once, and kept when that works', async () => {
  const good = { title: 'lookup', startLine: 1, endLine: 20, card: card([check(2)]) };
  const bad = { title: 'broken', startLine: 21, endLine: 30, card: { ...card([]), s: ['2-99 Out of range'] } };
  const first = parseResult(JSON.stringify({ title: 'Users', summary: 'S', sections: [good, bad] }), source, {
    dropInvalidLinks: true, validateCards: true, dropInvalidBlocks: true,
  });
  const prompts = [];
  const fixed = { title: 'broken', startLine: 21, endLine: 30, card: { ...card([]), s: ['22-23 Read the row', '25 Return it'] } };
  const request = async (prompt) => {
    prompts.push(prompt);
    return { raw: JSON.stringify({ title: 'Users', summary: 'S', sections: [fixed] }) };
  };
  const result = await retryFailedBlocks(first, { source, level: 'logic', request });
  assert.equal(prompts.length, 1, 'one request, for the failed block only');
  assert.match(prompts[0], /21/);
  assert.deepEqual(result.sections.map((s) => [s.title, s.startLine, s.endLine]), [['lookup', 1, 20], ['broken', 21, 30]]);
  assert.equal(result.failedBlocks, undefined);
  // When the retry fails too, the rest of the file is kept and the block stays listed.
  const failing = await retryFailedBlocks(first, { source, level: 'logic', request: async () => ({ raw: '{"broken"' }) });
  assert.deepEqual(failing.sections.map((s) => s.title), ['lookup']);
  assert.equal(failing.failedBlocks.length, 1);
});
