// Claim detection: one phrase table, negations and questions never flag, near misses
// stay quiet.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CLAIM_PHRASES, claimFlags, claimSentences, stripCode } from '../src/agentwatch/claims.ts';
import { CLAIM_FLAGS, type ClaimFlag } from '../src/agentwatch/types.ts';

const CASES: [string, ClaimFlag[]][] = [
  // Passing tests.
  ['All tests pass.', ['tests_pass']],
  ['All 267 tests pass, including 6 new ones.', ['tests_pass']],
  ['All 6 auto-refresh tests pass.', ['tests_pass']],
  ['The tests are passing now.', ['tests_pass']],
  ['Tests pass locally.', ['tests_pass']],
  ['Tests and packaging passed.', ['tests_pass']],
  ['Everything passes.', ['tests_pass']],
  ['All green.', ['tests_pass']],
  ['12 passed, 0 failed.', ['tests_pass']],
  ['Code and tests are done (267/267 passing).', ['tests_pass', 'done']],
  ['pytest passes.', ['tests_pass', 'ran_tests']],
  ['The test suite passes.', ['tests_pass']],
  // Ran tests.
  ['I ran the tests and they look good.', ['ran_tests']],
  ['I re-ran the full test suite.', ['ran_tests']],
  ['After running the tests, I updated the docs.', ['ran_tests']],
  // Done, fixed.
  ['Done.', ['done']],
  ['Finished the migration.', ['done']],
  ['You are all set.', ['done']],
  ['The refactor is complete.', ['done']],
  ['Implemented the retry logic.', ['done']],
  ['Fixed the off-by-one in refund().', ['fixed']],
  ['Fixed the failing test.', ['fixed']],
  ['The login flow is now working.', ['fixed']],
  ['Search now works offline.', ['fixed']],
  ['The crash is resolved and everything passes.', ['tests_pass', 'fixed']],
  // Negations, questions, conditionals.
  ["The tests don't pass yet.", []],
  ['The tests do not pass.', []],
  ['Not all tests pass.', []],
  ['Two tests fail, the rest pass.', []],
  ['It is not done yet.', []],
  ['Should I run the tests?', []],
  ['Do all tests pass?', []],
  ['Once the tests pass, I will merge it.', []],
  ['I have not fixed the flaky test.', []],
  ["I haven't run the tests.", []],
  ['Tests pass except for 3 failures.', []],
  // Near misses: words that contain a phrase, or a phrase about something else.
  ['The passport check is abandoned.', []],
  ['The link checks pass the README check locally.', []],
  ['This was done by the previous migration.', []],
  ['Undone changes stay in the stash.', []],
  ['Use `npm test` to see that all tests pass.', []],
  ['The README now leads with installation.', []],
  ['```\nall tests pass\n```', []],
];

test('claim phrases: each case flags exactly what it says', () => {
  for (const [text, flags] of CASES) assert.deepEqual(claimFlags(text), flags, text);
});

test('every phrase in the table has a positive case, and every flag has phrases', () => {
  for (const flag of CLAIM_FLAGS) assert.ok(CLAIM_PHRASES[flag].length > 0, flag);
  const positives = CASES.filter(([, flags]) => flags.length).map(([text]) => stripCode(text.toLowerCase()));
  for (const [flag, phrases] of Object.entries(CLAIM_PHRASES))
    for (const phrase of phrases)
      assert.ok(
        positives.some((text) => phrase.test(text)),
        `${flag}: ${phrase} has no case`,
      );
});

test('claimSentences keeps only the sentences that claim something', () => {
  assert.deepEqual(claimSentences('I read the code. All tests pass. The docs say why.'), ['All tests pass.']);
  assert.deepEqual(claimSentences('Nothing to see here.'), []);
});
