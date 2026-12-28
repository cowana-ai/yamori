'use strict';
// The rules of risk and the landing order (views/bins-landing.js), on their own: every word comes from what is
// known of a feature, and nothing is called small or ready before it was looked at.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBinsLanding } = require('../src/views/bins-landing');

const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
const join = names => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0] || '');
const landing = createBinsLanding({ agentIcon: () => undefined, h: () => undefined, join, plural });
const feature = (over = {}) => ({ name: 'a', label: 'a', state: 'done', files: ['src/tone.js'], loaded: true, checking: false, troubles: [], parts: 1, ...over });
const meets = (kind, other = 'b') => [{ kind, other, label: other }];

test('risk: High, Medium and Low, each for a reason that is known; Unknown while something is not read', () => {
  const risk = over => { const { level, why } = landing.riskOf(feature(over)); return [level, ...why.map(one => one.words)].join(': '); };
  assert.equal(risk({}), 'low: Self-contained code change');
  assert.equal(risk({ troubles: meets('clash') }), 'high: Git clash with b');
  assert.equal(risk({ troubles: [...meets('clash', 'b'), ...meets('clash', 'c'), ...meets('clash', 'd'), ...meets('clash', 'e')] }), 'high: Git clash with b, c and 2 others');
  assert.equal(risk({ base: 'main' }), 'high: Git clash with main');
  assert.equal(risk({ troubles: meets('bad') }), 'high: Wrong result with b');
  assert.equal(risk({ tests: { state: 'failed' } }), 'high: Its last test run failed');
  assert.equal(risk({ files: ['db/migrations/004_add.sql'] }), 'high: Changes the database');
  assert.equal(risk({ troubles: meets('open') }), 'medium: Meets b');
  assert.equal(risk({ parts: 3 }), 'medium: Changes 3 parts');
  assert.equal(risk({ files: ['src/api/list.ts'] }), 'medium: Changes a shared API');
  assert.equal(risk({ files: ['src/store/index.ts'] }), 'medium: Changes shared state');
  assert.equal(risk({ loaded: false }), 'unknown: Still reading what it changes');
  assert.equal(risk({ checking: true }), 'unknown: Still comparing it with the other features');
  assert.equal(risk({ parts: 0 }), 'unknown: The map does not show what it changes yet');
  // What is known to be serious does not wait for the rest.
  assert.equal(risk({ loaded: false, troubles: meets('clash') }), 'high: Git clash with b');
});

test('risk: the area of the project is told from where the files are, never their names; tests and notes count for nothing', () => {
  const areas = (...files) => { const { risky, shared, plain } = landing.areasOf(files); return [...risky, ...shared, ...plain].join(); };
  assert.equal(areas('src/billing/total.ts'), 'Payments & billing');
  assert.equal(areas('src/userAuth.ts'), 'Sign-in & security');
  assert.equal(areas('.github/workflows/ci.yml'), 'Release & deploy');
  assert.equal(areas('prisma/schema.prisma'), 'Database');
  assert.equal(areas('web/page.css'), 'UI & styling');
  // Words that only look like it.
  assert.equal(areas('src/author.ts', 'src/json-schema.ts', 'src/capital.ts', 'src/checkout-branch.ts'), '');
  assert.equal(areas('test/billing.test.ts', 'docs/deploy.md', 'package-lock.json'), '');
});

test('risk: every reason says what it means and what an agent is asked; what to do next only where it is said nowhere else; what is not known asks for nothing', () => {
  const why = over => landing.riskOf(feature(over)).why;
  const cases = [{ troubles: meets('clash') }, { troubles: [...meets('clash'), ...meets('clash', 'c')] }, { base: 'main' }, { troubles: meets('bad') }, { tests: { state: 'failed' } }, { troubles: meets('open') }, { parts: 3 },
    ...['db/migrations/1.sql', 'src/billing/a.ts', 'src/auth/a.ts', '.github/workflows/ci.yml', 'src/api/a.ts', 'src/store/a.ts'].map(file => ({ files: [file] }))];
  for (const over of cases) for (const one of why(over)) {
    assert.match(one.means, /^[A-Z0-9].*\.$/, one.words);
    if (one.next) assert.match(one.next, /^[a-z].*\.$/, one.words);
    assert.match(one.ask, /^[A-Z].*\.$/, one.words);
    assert.doesNotMatch([one.words, one.means, one.next, one.ask].join(' '), /\.sql|\.ts|src\/|undefined/);
    // Nobody is sent to find an agent.
    assert.doesNotMatch(one.means + (one.next || ''), /agent/);
  }
  // What was said of the two already stands for the general words; of several, only what is so of them all.
  assert.equal(why({ troubles: [{ ...meets('clash')[0], means: 'a and b changed the same lines.' }] })[0].means, 'a and b changed the same lines.');
  assert.equal(why({ troubles: [{ ...meets('clash')[0], means: 'Only of b.' }, ...meets('clash', 'c')] })[0].means, 'Git can’t merge it with any of these by itself.');
  assert.equal(why({ base: 'main', baseMeans: 'main and a changed the same lines.' })[0].means, 'main and a changed the same lines.');
  for (const over of [{}, { loaded: false }, { checking: true }, { parts: 0 }]) assert.deepEqual([Object.keys(why(over)[0]), landing.riskNote(feature(over))], [['words'], undefined], 'nothing to do, nothing to send');
});

test('what to look at before it is joined: what is seen elsewhere on the card is not said again, and nothing is said when there is nothing', () => {
  const h = (tag, about, ...kids) => ({ tag, kids: kids.flat(Infinity).filter(Boolean) }), say = node => (typeof node === 'string' ? node : node.kids.map(say).join(' '));
  const own = createBinsLanding({ agentIcon: () => undefined, h, join, plural }), checks = (over, told) => own.checks(feature(over), told).map(say).join();
  assert.equal(checks({}), '');
  assert.equal(checks({ troubles: [...meets('clash'), ...meets('open', 'c')], parts: 4, loaded: true }), '', 'the clash has a fold of its own, and the parts are lit');
  assert.match(checks({ tests: { state: 'failed', failed: 1 }, files: ['src/billing/a.ts'] }), /^Its last test run failed\. 1 test did not pass\. Find out why before it is joined\. Changes payments & billing\./);
  assert.match(checks({ base: 'main', baseMeans: 'Both changed the same lines.' }), /^Git clash with main\. Both changed the same lines\. The two have to be put together/);
  assert.equal(checks({ base: 'main' }, true), '');
});

test('risk: the message for an agent has every reason, and says how far it may go', () => {
  const fix = landing.riskNote(feature({ base: 'main', files: ['src/billing/a.ts'] })), look = landing.riskNote(feature({ files: ['src/billing/a.ts'] }));
  assert.equal(fix.fix, true);
  assert.match(fix.note, /^Please sort this out before a is merged\.\n\n- Git clash with main\. .*\n  Bring the newest main into a .*\n- Changes payments & billing\. .*\n  Try a payment/);
  assert.match(fix.note, /Work only in a, .* Do not merge or push\./);
  assert.equal(look.fix, false);
  assert.match(look.note, /^Please check this before a is merged\..*Only look: do not change anything until I agree\. Do not merge or push\./s);
});

test('a failed test run: only what is on record, with how many when the log said', () => {
  const failed = over => { const one = feature(over); return landing.failedOf(one) && landing.riskOf(one).why[0].means; };
  assert.equal(failed({}), false);
  assert.equal(failed({ tests: { state: 'passed', passed: 1 } }), false);
  assert.equal(failed({ state: 'failed', tests: { state: 'passed' } }), false, 'the run on record counts');
  assert.equal(failed({ tests: { state: 'failed', failed: 2, passed: 10 } }), '2 of 12 tests did not pass.');
  assert.equal(failed({ tests: { state: 'failed', failed: 1 } }), '1 test did not pass.');
  assert.equal(failed({ tests: { state: 'failed', stale: true } }), 'Something its tests check does not work as expected. It was changed after that.');
  assert.equal(failed({ state: 'failed' }), 'Something its tests check does not work as expected.');
});

test('the landing order: by group, then how much each meets, then by name; the same facts give the same order', () => {
  const list = [
    feature({ name: 'z', label: 'z' }), feature({ name: 'b', label: 'b' }), feature({ name: 'new', label: 'new', checking: true }),
    feature({ name: 'busy', label: 'busy', state: 'working', tests: { state: 'failed' } }), feature({ name: 'open', label: 'open', troubles: meets('open', 'busy') }), feature({ name: 'guess', label: 'guess', assumed: 2 }),
    feature({ name: 'x', label: 'x', troubles: meets('clash', 'y') }), feature({ name: 'y', label: 'y', troubles: [...meets('clash', 'x'), ...meets('open', 'open')] }), feature({ name: 'red', label: 'red', state: 'failed', base: 'main' }),
  ];
  const told = rows => rows.map(({ at, one, group, why }) => [at, one.name, group, why].join(' | '));
  const want = [
    '1 | b | ready | No clashes or open meetings', '2 | z | ready | No clashes or open meetings', '3 | new | check | Not compared with every other feature yet',
    '4 | busy | review | Still working', '5 | guess | review | Its agent decided 2 things on its own', '6 | open | review | Meets busy',
    '7 | red | blocked | Git clash with main · Tests failed', '8 | x | blocked | Git clash with y', '9 | y | blocked | Git clash with x — land x first',
  ];
  assert.deepEqual(told(landing.orderOf(list)), want);
  assert.deepEqual(told(landing.orderOf([...list].reverse())), want);
  assert.deepEqual(landing.counts(list).map(one => one.words), ['2 ready', '1 checking', '3 review', '3 blocked']);
  assert.deepEqual(landing.counts([feature()]).map(one => one.words), ['1 ready'], 'only what there is');
});
