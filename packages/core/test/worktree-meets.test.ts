// Where two features meet and whether that is bad (stages/worktree-meets.ts): many small pairs, the real
// git, no model. What counts, in the order of the requirement: git's own answer, the two readings, a
// use in other files, a use that no longer works, an old result still expected, both updated, the tests
// of the two together, and what is no meeting at all.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fsWatcher } from '../src/host/watcher.ts';
import project from '../src/project/graph.cjs';
import { MeetsDesk } from '../src/stages/meets-desk.ts';
import { taleOf } from '../src/stages/meets-words.ts';
import { reads } from '../src/stages/step-code.ts';
import type { Meet, PairMeets } from '../src/stages/worktree-meets.ts';
import { PAIRS } from './helpers/pair-list.ts';
import { pair } from './helpers/pairs.ts';
import { sh } from './helpers/worktree-repo.ts';

const short = ({ meets, clean }: PairMeets) =>
  meets[0] ? [meets[0].how, meets[0].state, meets[0].why, clean ? '' : '!git'].filter(Boolean).join(' ') : 'none';

// The words of a meeting, with each file as a part of the map called by its place in the pair.
const placeOf = (meet: Meet) => (name: string) =>
  meet.ends?.[name] ? (name === (meet.by ?? 'a') ? 'Prices' : 'Checkout') : undefined;
const NEVER =
  /do(?:es)? not fit|pieces? of work|meets? here|now gives \d|still reads dollars|Whether that is bad|undefined|NaN|null|\w\.(?:[jt]sx?|py|go|rs|java)\b|[a-z][A-Z]|\w_\w|[`{}<>]|\bfeat\//;
// Whatever the code of the two: said for a person, with a result only when one is known.
function plainly(meet: Meet, clash = false) {
  const tale = taleOf(meet, { place: placeOf(meet), clash });
  const sides = Object.values(tale.sides ?? {});
  const said = [
    tale.first,
    tale.why,
    tale.take,
    tale.link?.words,
    tale.link?.value,
    ...(tale.lines ?? []).flatMap((one) => [one.text, one.lead]),
    ...sides.flatMap((one) => [one.now, one.was]),
  ];
  for (const text of said) if (text !== undefined) assert.doesNotMatch(text, NEVER);
  assert.match(tale.first, /^[A-Z“].*\.$/);
  if (meet.state === 'bad') {
    assert.ok(tale.why, 'why is said too');
    assert.doesNotMatch(tale.first, /cannot tell/);
  } else if (meet.how === 'git') {
    assert.match(tale.first, /^Git cannot join the work of two jobs\. /);
    assert.match(tale.take ?? '', /not found a wrong result.*not found that the two are safe/);
  } else {
    assert.equal(tale.link?.value, undefined, 'no result is made up');
    assert.ok(sides.every((one) => !one.wrong));
    assert.match(tale.first, meet.state === 'fine' ? /^Two jobs fit together\. / : /cannot tell whether /);
    assert.doesNotMatch(`${tale.first} ${tale.why}`, /is wrong|would (?!make a result wrong)/);
    // What a person can take from it: nothing was found, and nothing was cleared.
    if (meet.state === 'unknown') {
      assert.ok(tale.why, 'what each side does, or that this is not known');
      assert.match(
        tale.take ?? '',
        clash
          ? /not found a wrong result.*not found that the two are safe together\.$/
          : /not found a wrong result.*not found that the two are safe.*nothing here to approve/,
      );
    } else
      assert.equal(
        tale.take,
        clash ? 'What the two do fits. Only joining their code is left.' : 'There is nothing to sort out here.',
      );
  }
  return tale;
}

describe('two features: whether they meet, and whether that is bad', { concurrency: 6 }, () => {
  for (const { name, want, files, a, b, ...options } of PAIRS)
    test(`${name}: ${want}`, async () => {
      const two = pair(files, a, b, options);
      try {
        const before =
          sh(two.root, 'for-each-ref') + sh(two.a, 'status', '--porcelain') + sh(two.b, 'status', '--porcelain');
        const found = await two.look();
        assert.equal(short(found), want);
        for (const meet of found.meets) plainly(meet, !found.clean);
        assert.equal(found.clashes.length > 0, !found.clean, 'what git could not combine, and only then');
        // Git says the same when it is asked to merge them for real.
        if (!options.saved) {
          let clean = true;
          sh(two.root, 'checkout', '-q', '-b', 'try', 'feat/a');
          try {
            sh(two.root, 'merge', '-q', '--no-edit', 'feat/b');
          } catch {
            clean = false;
            sh(two.root, 'merge', '--abort');
          }
          assert.equal(found.clean, clean);
          sh(two.root, 'checkout', '-q', 'main');
          sh(two.root, 'branch', '-D', '-q', 'try');
        }
        assert.equal(
          sh(two.root, 'for-each-ref') + sh(two.a, 'status', '--porcelain') + sh(two.b, 'status', '--porcelain'),
          before,
          'nothing of the person’s is touched',
        );
      } finally {
        two.done();
      }
    });
});

const SHIP = `export function shipping(sum) {\n  if (sum >= 50) return 0;\n  return 5;\n}\n`;
const HINT = `import { shipping } from './ship.js';\nexport function hint(sum) {\n  if (sum < 50) return 'Add ' + (50 - sum) + ' more';\n  return shipping(sum);\n}\n`;

test('a change that has landed leaves the meeting: merged, squashed, or taken in by the other', async () => {
  for (const land of ['merge', 'squash', 'rebase'] as const) {
    const two = pair(
      { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
      { 'ship.js': SHIP.replace('50', '80') },
      { 'cart.js': HINT },
    );
    try {
      assert.equal(short(await two.look()), 'use bad rule', land);
      if (land === 'merge') sh(two.root, 'merge', '-q', '--no-ff', '--no-edit', 'feat/a');
      if (land === 'squash') {
        sh(two.root, 'merge', '-q', '--squash', 'feat/a');
        sh(two.root, 'commit', '-q', '-m', 'Free delivery from 80');
      }
      if (land === 'rebase') sh(two.b, 'rebase', '-q', 'feat/a');
      assert.equal(short(await two.look()), 'none', land);
    } finally {
      two.done();
    }
  }
});

test('a clash is known by the very lines git could not join, and by nothing else in the file', async () => {
  const text = (top: string, off: string) =>
    `// ${top}\nexport const one = 1;\nexport const two = 2;\nexport const three = 3;\nexport const off = ${off};\n`;
  const two = pair(
    { 'price.js': text('Prices', '1') },
    { 'price.js': text('Prices', '2') },
    { 'price.js': text('Prices', '3') },
  );
  const mark = async () => (await two.look()).clashes.map((one) => [one.file, one.how, one.mark].join(' ')).join();
  try {
    const first = await mark();
    assert.match(first, /^price\.js lines [0-9a-f]{12}$/);
    two.edit('a', { 'price.js': text('All the prices', '2') });
    assert.equal(await mark(), first, 'another line of that file');
    two.edit('b', { 'other.js': 'export const other = 1;\n' });
    assert.equal(await mark(), first, 'another file');
    two.edit('b', { 'price.js': text('Prices', '4') }, false);
    const saved = await mark();
    assert.notEqual(saved, first, 'those lines, only saved');
    two.edit('b', { 'price.js': text('Prices', '2') });
    assert.equal(await mark(), '', 'git can join them now');
  } finally {
    two.done();
  }
});

test('the values a rule had and has are told, and whose change it is', async () => {
  const two = pair(
    { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
    { 'cart.js': HINT },
    { 'ship.js': SHIP.replace('50', '80') },
  );
  try {
    const [meet] = (await two.look()).meets;
    assert.deepEqual([meet?.by, meet?.user, meet?.was, meet?.now], ['b', 'a', '50', '80']);
    assert.deepEqual(
      meet?.at,
      { part: 'ship', stage: 'one', symbol: 'shipping', file: 'ship.js' },
      'it is where the changed step is',
    );
    assert.deepEqual(meet?.steps.b, [{ file: 'ship.js', symbol: 'shipping', values: [{ was: '50', now: '80' }] }]);
  } finally {
    two.done();
  }
});

// --- what the gecko says -----------------------------------------------------------------------------------
test('a result that is known is worked out from the code of the two, whatever they are about', async () => {
  const cases: [string, Record<string, string>, Record<string, string>, Record<string, string>, unknown][] = [
    [
      'prices',
      {
        'price.js': `export function basketTotal(items) {\n  return items.reduce((sum, one) => sum + one.price * one.count, 0);\n}\n`,
        'checkout.js': 'export const x = 1;\n',
      },
      {
        'price.js': `// In cents.\nexport function basketTotal(items) {\n  return items.reduce((sum, one) => sum + one.price * one.count, 0) * 100;\n}\n`,
      },
      {
        'checkout.js': `import { basketTotal } from './price.js';\nexport function printReceipt(order) {\n  const total = basketTotal(order.items);\n  return 'Total: $' + total.toFixed(2);\n}\n`,
      },
      {
        first: 'The receipt is wrong. A $5 order would print as $500.',
        why: 'Prices now counts cents, so $5 becomes 500. Checkout still prints that number as dollars, so the receipt says $500.',
        sides: {
          a: { now: 'A $5 basket now comes out as 500', was: 'It used to come out as $5' },
          b: { now: 'Receipt says $500', was: 'The customer paid $5', wrong: true },
        },
        take: 'This would happen if the two jobs were put together as they are now.',
        link: { from: 'a', to: 'b', value: '500', words: 'handed to Checkout' },
      },
    ],
    [
      'trips',
      {
        'route.js': `export function tripTime(stops) {\n  return stops.reduce((sum, one) => sum + one.minutes, 0);\n}\n`,
        'driver.js': 'export const x = 1;\n',
      },
      {
        'route.js': `// In seconds.\nexport function tripTime(stops) {\n  return stops.reduce((sum, one) => sum + one.minutes, 0) * 60;\n}\n`,
      },
      {
        'driver.js': `import { tripTime } from './route.js';\nexport function driverMessage(trip) {\n  return 'Arrives in ' + tripTime(trip.stops) + ' minutes';\n}\n`,
      },
      { first: 'The driver message is wrong. It would say 300 minutes where it should say 5 minutes.' },
    ],
  ];
  await Promise.all(
    cases.map(async ([name, files, a, b, want]) => {
      const two = pair(files, a, b);
      try {
        const [meet] = (await two.look()).meets;
        assert.ok(meet, name);
        assert.deepEqual(Object.keys(meet.ends ?? {}).sort(), ['a', 'b'], 'both sides have a place');
        const tale = plainly(meet);
        assert.deepEqual(name === 'trips' ? { first: tale.first } : tale, want, name);
      } finally {
        two.done();
      }
    }),
  );
});

test('every reason is said in words, with no name from the code; a side with no place on the map is not named', () => {
  const union = fs
    .readFileSync(new URL('../src/stages/step-fit.ts', import.meta.url), 'utf8')
    .match(/export type Why =([\s\S]*?);/)?.[1];
  const whys = [...(union ?? '').matchAll(/'(\w+)'/g)].map((one) => one[1] as string).concat('tests');
  assert.ok(whys.length > 15);
  const at = { part: 'x', stage: 'one', symbol: 'loadPlan', file: 'src/old-price.json' };
  for (const why of whys) {
    const meet = {
      how: 'use',
      state: 'bad',
      why,
      by: 'a',
      user: 'b',
      was: 'src/old-price.json',
      now: 'loadPlan',
      times: 100,
      at,
      ends: { a: at, b: at },
      steps: { a: [{ file: 'a.js', symbol: 'loadPlan' }], b: [{ file: 'b.js', symbol: 'tidy_up' }] },
    } as unknown as Meet;
    assert.ok(plainly(meet).link, why);
    const nowhere = plainly({ ...meet, ends: {} });
    assert.match(nowhere.first, / The map cannot show where\.$/, why);
    assert.equal(nowhere.link, undefined, why);
    // Both in one place, and one side only: said as two pieces of work, never a part with itself.
    for (const place of [
      () => 'Prices',
      (name: string) => (name === 'a' ? 'Prices' : undefined),
      (name: string) => (name === 'b' ? 'Prices' : undefined),
    ]) {
      for (const state of ['bad', 'unknown', 'fine'] as const) {
        const told = taleOf({ ...meet, state }, { place });
        assert.equal(told.link, undefined, why);
        for (const text of [told.first, told.why ?? '']) {
          assert.doesNotMatch(
            text,
            state === 'bad' ? /\. the other|undefined/ : /Prices[^.]*Prices|undefined/,
            `${why} ${state}: ${text}`,
          );
          assert.match(text, /^(?:[A-Z“].*)?$/);
        }
      }
    }
  }
});

// --- the tests of the two together --------------------------------------------------------------------
const NODE = `import test from 'node:test';\nimport assert from 'node:assert';\n`;
const SEATS = {
  'package.json': '{"type":"module","scripts":{"test":"node --test"}}\n',
  'seat.js': `export function free(room) {\n  return room.seats - room.taken;\n}\n`,
  'book.js': 'export const x = 1;\n',
};
const BOOK = `import { free } from './seat.js';\nexport function book(room, n) {\n  if (free(room) < n) return 'full';\n  return 'booked';\n}\n`;
const asks = (what: string) =>
  `${NODE}import { book } from '../book.js';\ntest('book', () => assert.equal(book({ seats: 5, taken: 3 }, 2), ${what}));\n`;
test('the tests of the two together: a failure is bad only when each passes alone, and passing is no proof', async () => {
  const held = `export function free(room) {\n  return room.seats - room.taken - room.held.length;\n}\n`;
  const never = `export function free(room) {\n  return Math.max(0, room.seats - room.taken);\n}\n`;
  const cases: [string, Record<string, string>, Record<string, string>, string][] = [
    [
      'fails together',
      { 'seat.js': held },
      { 'book.js': BOOK, 'test/book.test.js': asks(`'booked'`) },
      'use bad tests',
    ],
    [
      'passes together',
      { 'seat.js': never },
      { 'book.js': BOOK, 'test/book.test.js': asks(`'booked'`) },
      'use unknown',
    ],
    [
      'fails alone too',
      { 'seat.js': held },
      { 'book.js': BOOK, 'test/book.test.js': asks(`'something else'`) },
      'use unknown',
    ],
  ];
  await Promise.all(
    cases.map(async ([name, a, b, want]) => {
      const two = pair(SEATS, a, b);
      try {
        const before = [two.root, two.a, two.b].map((dir) => fs.readdirSync(dir).join());
        assert.equal(short(await two.look()), 'use unknown', `${name}: the code alone cannot tell`);
        assert.equal(short(await two.tested()), want, name);
        assert.deepEqual(
          [two.root, two.a, two.b].map((dir) => fs.readdirSync(dir).join()),
          before,
          'they run in a copy',
        );
      } finally {
        two.done();
      }
    }),
  );
});

// --- kept, and looked at again ---------------------------------------------------------------------------
const desk = (two: ReturnType<typeof pair>, changed: () => void = () => undefined) => {
  const indexer = new (project as unknown as { Indexer: new () => unknown }).Indexer();
  return new MeetsDesk({
    root: two.root,
    indexer: () => indexer,
    view: (_file, text) => text,
    watcher: fsWatcher,
    trusted: () => false,
    changed,
  });
};
const step = { file: 'ship.js', symbol: 'shipping', stage_id: 'one', what: 'Free delivery from 50' };
const map = {
  rev: () => 1,
  workflows: () => [{ id: 'delivery', name: 'Delivery' }],
  stages: () => [{ id: 'one', name: 'Costs' }],
  steps: () => [step],
};
const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 30));
  return check();
};
test('a second look with nothing changed reads no file again; a save, a commit and a merge each ask for another', async () => {
  const two = pair(
    { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
    { 'ship.js': SHIP.replace('50', '80') },
    { 'cart.js': HINT },
  );
  let told = 0;
  const kept = desk(two, () => {
    told++;
  });
  try {
    const first = await kept.look(map, ['a', 'b']);
    assert.deepEqual(
      [first.pairs[0]?.meets[0]?.state, first.pairs[0]?.meets[0]?.what],
      ['bad', 'Free delivery from 50'],
    );
    const count = reads.count;
    const again = await kept.look(map, ['a', 'b']);
    assert.equal(again.tag, first.tag);
    assert.equal(reads.count, count, 'no file is read again');
    const change = async (what: string, make: () => void) => {
      const before = told;
      make();
      assert.ok(await until(() => told > before), `${what} is noticed`);
    };
    // Its author goes by 80 now, not committed yet.
    await change('a save', () => fs.writeFileSync(path.join(two.b, 'cart.js'), HINT.replaceAll('50', '80')));
    assert.equal((await kept.look(map, ['a', 'b'])).pairs[0]?.meets[0]?.state, 'fine');
    assert.ok(reads.count - count <= 2, 'only the changed file is read, as it is and as the two together have it');
    await change('a commit', () => two.edit('b', { 'cart.js': HINT }));
    assert.equal((await kept.look(map, ['a', 'b'])).pairs[0]?.meets[0]?.state, 'bad');
    await change('a merge', () => void sh(two.root, 'merge', '-q', '--no-ff', '--no-edit', 'feat/a'));
    assert.deepEqual((await kept.look(map, ['a', 'b'])).pairs[0]?.meets, [], 'it has landed');
  } finally {
    kept.dispose();
    two.done();
  }
});

test('a step is told by what the map or its author says of that very step, never by the step around it or another change', async () => {
  const shop = (free: number, keep: number, lines = '') =>
    `// Runs the whole shop.\nexport function shop() {\n  // Forgets old carts.\n  function forget(carts) {\n    return carts.slice(0, ${keep});\n  }\n  // Works out what sending costs.\n  function sending(sum) {\n    return sum >= ${free} ? 0 : 5;\n  }\n${lines}  return { forget, sending };\n}\n`;
  const line = `  function line(sum) {\n    return { sum, cost: sending(sum) };\n  }\n`;
  const two = pair({ 'shop.js': shop(50, 12) }, { 'shop.js': shop(80, 24) }, { 'shop.js': shop(50, 12, line) });
  const rows = [{ file: 'shop.js', symbol: 'shop', stage_id: 'one', what: 'Opens the doors in the morning' }];
  const kept = desk(two);
  try {
    const { pairs } = await kept.look({ ...map, steps: () => rows }, ['a', 'b']);
    const meet = pairs[0]?.meets.find((one) => one.how === 'use');
    assert.ok(meet);
    assert.match(
      meet.tale.first,
      /^One job is changing how Delivery works out what sending costs\. Another job uses that/,
    );
    // What else the first job changed, and what the step around it does, is not in it.
    assert.match(meet.tale.why ?? '', /used to go by 50, and now goes by 80/);
    assert.doesNotMatch(JSON.stringify(meet.tale), /24|12|carts|doors|whole shop/);
  } finally {
    kept.dispose();
    two.done();
  }
});

test('what is sent to an agent about a meeting: where both are and the steps of that meeting, found by its words', async () => {
  const two = pair(
    { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
    { 'ship.js': SHIP.replace('50', '80') },
    { 'cart.js': HINT },
  );
  const kept = desk(two);
  try {
    const { pairs } = await kept.look(map, ['a', 'b']);
    const first = pairs[0]?.meets[0]?.tale.first ?? '';
    const about = kept.about(map as never, ['b', 'a'], first);
    assert.deepEqual(
      about?.features.map((one) => [one.name, fs.realpathSync(one.path)]),
      [
        ['b', fs.realpathSync(two.b)],
        ['a', fs.realpathSync(two.a)],
      ],
      'the one it is sent from first',
    );
    assert.ok(about?.steps?.some((one) => one.name === 'a' && one.file === 'ship.js' && one.symbol === 'shipping'));
    assert.ok(about?.steps?.some((one) => one.name === 'b' && one.file === 'cart.js'));
    assert.equal(about?.clash, undefined, 'git can join these');
    assert.equal(kept.about(map as never, ['a', 'b'], 'Something said before.'), undefined, 'it has changed meanwhile');
    assert.equal(kept.about(map as never, ['a', 'c'], first), undefined);
  } finally {
    kept.dispose();
    two.done();
  }
});

test('a save in the same second as the commit, of the same size, is seen a second later', async () => {
  const two = pair(
    { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
    { 'ship.js': SHIP.replace('50', '80') },
    { 'cart.js': HINT },
  );
  try {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    await wait(1020 - (Date.now() % 1000));
    fs.writeFileSync(path.join(two.b, 'cart.js'), HINT);
    sh(two.b, 'add', 'cart.js');
    fs.writeFileSync(path.join(two.b, 'cart.js'), HINT.replaceAll('50', '80'));
    await wait(1100);
    assert.equal(short(await two.look()).split(' ')[1], 'fine');
  } finally {
    two.done();
  }
});

test('nothing is left in the temp folder, and no git object in the repository', async () => {
  const two = pair(
    { 'ship.js': SHIP, 'cart.js': 'export const x = 1;\n' },
    { 'ship.js': SHIP.replace('50', '80') },
    { 'cart.js': HINT },
    { saved: true },
  );
  try {
    const count = () => execFileSync('git', ['count-objects'], { cwd: two.root, encoding: 'utf8' });
    const before = count();
    assert.equal(short(await two.look()), 'use bad rule');
    assert.equal(count(), before);
  } finally {
    two.done();
  }
});
