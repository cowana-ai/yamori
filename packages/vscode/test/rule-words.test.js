'use strict';
// A rule of the code in a few plain words (views/rule-words.js): real decisions keep their outcomes, technical
// checks are left out, and no code reaches the words.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuleWords } = require('../src/views/rule-words');

const { checkedWords, guardLine, knownWords, ruleWords } = createRuleWords();
const rule = (kind, text, ...cases) => ({ rule: kind, text, ...(cases.length ? { cases: cases.map(([when, outcome]) => ({ when, outcome })) } : {}) });
const told = one => { const words = ruleWords(one); return words && [words.label, ...words.branches.map(({ when, outcome }) => when + ' → ' + outcome), ...(words.more ? ['+' + words.more] : [])].join(' | '); };

test('a decision: what it depends on, and each outcome whole', () => {
  assert.equal(told(rule('choice', 'Chooses between 2 ways', ['plan is "free"', '"short"'], ['otherwise', '"long"'])), 'Depends on plan | free → short | otherwise → long');
  assert.equal(told(rule('limit', 'When age is under 18: "minor"', ['age is under 18', 'returns "minor"'])), 'Depends on age | under 18 → minor');
  assert.equal(told(rule('limit', 'x', ['score is at least 0.8', '"pass"'], ['otherwise', 'stops with "Too low"'])), 'Depends on score | 0.8 or more → pass | otherwise → stops with an error');
  assert.equal(told(rule('limit', 'x', ['attempts is over 3', 'calls sendReminder'])), 'Depends on attempts | over 3 → send reminder');
  assert.equal(told(rule('table', 'Picks by part: INTRO → intro-notes', ['INTRO', 'intro-notes'], ['BODY', '{ a: 1 }'])), 'Picks by part | INTRO → intro-notes | +1');
  assert.equal(told(rule('choice', 'x', ['is spam of message', '"bin"'], ['otherwise', '"inbox"'])), 'Depends on message | is spam → bin | otherwise → inbox');
  assert.equal(told(rule('parallel', 'Runs draw for each of pages at the same time')), 'Does all pages at once');
  assert.equal(told(rule('parallel', 'Runs catch, resolve at the same time')), 'Does several things at once');
});

test('a technical check says nothing: a length, an empty value, a type, a path, a loop collecting things, code', () => {
  for (const [when, outcome] of [['list length is under 3', 'calls push'], ['users size is at least 2', 'calls add'], ['dirname of file is "."', 'empty'], ['not folder or folder is "(root)"', '"a word"'], ['value is nothing', '"none here"'], ['x is over 4', '"far"'],
    ["`typeof text === 'string' && text.length <= MAX`", '"kept"'], ['not best or end is under best', 'sets best to `{ name }`'], ['level is over 3', 'calls push'], ['level is over 3', 'other level']]) assert.equal(told(rule('limit', 'When ' + when + ': ' + outcome, [when, outcome])), undefined, when + ' → ' + outcome);
  assert.equal(told(rule('table', 'Picks by `node.type`: a → b', ['aa', 'bb'])), undefined);
  assert.equal(told(rule('table', 'Picks by plan: free → free', ['free', 'free'])), undefined, 'the same word on both sides decides nothing to see');
  assert.equal(told(rule('check', 'Requires windows: "--stream"')), undefined);
});

test('a check on an answer never says "when" twice, and never the condition as it is in the code', () => {
  const line = one => { const { lead, quote } = guardLine(one); return lead + (quote ?? ''); };
  assert.equal(line(rule('check', 'Rejects when budget is at most 0: "No time left [value]"')), 'Stops with an error: No time left …');
  assert.equal(line(rule('limit', "When `typeof text === 'string' && text.length <= MAX_TEXT`: text · otherwise nothing", ["`typeof text === 'string'`", 'text'])), 'Checks a limit before going on');
  assert.equal(line(rule('limit', 'When line length is over 80: "[value]…"', ['line length is over 80', '"[value]…"'])), 'Checks how long the line is (the limit is 80)', 'a text it gives back is no error');
  assert.equal(line(rule('limit', 'When score is under 5: "poor"', ['score is under 5', '"poor"'])), 'Depends on score: under 5 → poor');
});

test('a small check says what it counts and against which number, when its own words show it', () => {
  const seen = (when, known) => checkedWords({ rule: 'limit', text: 'When ' + when + ': calls push', ...(known ? { known } : {}) });
  assert.deepEqual(seen('steps length is over max steps', [{ name: 'MAX_STEPS', value: '12' }]), { what: 'how many steps there are', line: '12' });
  assert.deepEqual(seen('body length is over 20000'), { what: 'how long the body is', line: '20,000' });
  assert.deepEqual(seen('hits length is at least limit'), { what: 'how many hits there are' }, 'the number is not in the code there: not made up');
  assert.deepEqual(seen('depth is under 4'), { what: 'the depth', line: '4' });
  for (const code of ['missing length is over 6', 'found length is at least 2', 'min is at most 3', '`(a.length <= s.width)`', 'used plus line length is over budget']) assert.equal(seen(code), undefined, code);
  assert.equal(checkedWords({ rule: 'check', text: 'Requires not head: "-p"' }), undefined);
});

test('the values behind names, as they are in the file', () => {
  assert.deepEqual(knownWords({ known: [{ name: 'MAX_TEXT', value: '4000' }, { name: 'LIMITS.dayRate', value: '20' }, { name: 'MODE', value: 'fast' }] }), ['max text 4,000', 'day rate 20', 'mode fast']);
  assert.deepEqual(knownWords({}), []);
});
