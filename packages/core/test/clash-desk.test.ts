// A clash is told once to the manager of the two jobs, and its plan comes back (stages/clash-desk.ts).
// The manager here is made up; what is kept is on a real disk, as several Yamoris share it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Managers, Sent } from '../src/agentwatch/orca-manager.ts';
import { isTransportPrompt, requestOf } from '../src/project/transport.ts';
import { ClashDesk, clashId, planIn, pokeOf, type SeenClash } from '../src/stages/clash-desk.ts';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-clash-'));
process.env.YAMORI_HOME = HOME;
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const clash = (mark = 'm1', over: Partial<SeenClash> = {}): SeenClash => ({
  names: ['summer', 'winter'],
  paths: ['/w/summer', '/w/winter'],
  parts: ['Prices'],
  files: [{ file: 'src/price.js', how: 'lines', mark }],
  ...over,
});
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(what);
};
const rest = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let repos = 0;
function world(over: { there?: boolean; sent?: (again?: string) => Sent; trusted?: boolean; settleMs?: number } = {}) {
  const repo = `/repo/${++repos}`,
    told: { id: string; text: string; again?: string }[] = [],
    said: string[] = [];
  const at = { there: over.there !== false, over: false as boolean | undefined, now: 1_000_000, changed: 0 };
  const managers: Managers = {
    of: async () => (at.there ? { id: 'boss' } : undefined),
    tell: async (id, text, again) => {
      told.push({ id, text, ...(again ? { again } : {}) });
      return over.sent?.(again) ?? { told: true, request: 'q1' };
    },
    heard: async () => said,
    over: async () => at.over,
  };
  const desk = () =>
    new ClashDesk(repo, {
      managers,
      trusted: () => over.trusted !== false,
      changed: () => {
        at.changed++;
      },
      settleMs: over.settleMs ?? 0,
      lookMs: 5,
      now: () => at.now,
    });
  return { told, said, at, desk };
}
const PLAN = (id: string, keeps = 'Both: a tenth off from 150, a fifth off from 300.') =>
  `Here is what I think.\n\nPLAN ${id}\n**What each job changed:** Summer gives a tenth off from 150 in \`src/price.js\`. Winter gives a fifth off from 300.\n**What the plan keeps:** ${keeps}\n**What you need to decide:** Whether both discounts may run at once.\nEND ${id}\n\nTell me what you think.`;

test('told once: the same clash seen again, by another page or another Yamori, is not told again', async () => {
  const w = world(),
    one = w.desk(),
    other = w.desk(),
    id = clashId(clash());
  assert.equal(one.next(clash()), undefined, 'not known yet');
  one.see([clash()]);
  other.see([clash()]);
  await until(
    () => one.next(clash())?.state === 'planning' && other.next(clash())?.state === 'planning',
    'both know it is being planned',
  );
  for (let i = 0; i < 5; i++) {
    one.see([clash()]);
    await rest(10);
  }
  one.see([]);
  one.see([clash()]);
  // The two named the other way round are the same two.
  other.see([clash('m1', { names: ['winter', 'summer'], paths: ['/w/winter', '/w/summer'] })]);
  one.dispose();
  other.dispose();
  const later = w.desk();
  later.see([clash()]);
  await until(() => later.next(clash())?.state === 'planning', 'after a restart too');
  assert.equal(w.told.length, 1);
  assert.equal(w.told[0]?.id, 'boss');
  assert.ok(w.told[0]?.text.includes(id));
  later.dispose();
});

test('other lines are another clash, told once more, and not while the last one is minutes old', async () => {
  const w = world(),
    desk = w.desk();
  desk.see([clash()]);
  await until(() => desk.next(clash())?.state === 'planning', 'told');
  desk.see([clash('m2')]);
  await until(() => desk.next(clash('m2'))?.state === 'telling', 'waits');
  await rest();
  assert.equal(w.told.length, 1);
  desk.dispose();
  w.at.now += 11 * 60_000;
  const after = w.desk();
  after.see([clash('m2')]);
  await until(() => after.next(clash('m2'))?.state === 'planning', 'told of the new lines');
  assert.equal(w.told.length, 2);
  after.dispose();
});

test('lines an agent is still changing are not told of, and one git can join meanwhile never is', async () => {
  const w = world({ settleMs: 60_000 }),
    desk = w.desk();
  for (const mark of ['a', 'b', 'c']) {
    desk.see([clash(mark)]);
    await until(() => desk.next(clash(mark))?.state === 'telling', 'about to');
  }
  desk.see([]);
  await rest();
  assert.deepEqual([w.told.length, desk.next(clash('c'))], [0, undefined]);
  desk.dispose();
});

test('no manager, or a folder that is not trusted: nobody is told, and the choice is the person’s', async () => {
  for (const over of [{ there: false }, { trusted: false }]) {
    const w = world(over),
      desk = w.desk();
    desk.see([clash()]);
    await until(() => desk.next(clash())?.state === 'you', 'yours');
    assert.equal(w.told.length, 0);
    desk.dispose();
  }
});

test('a refused message leaves the choice with the person; a lost one is asked after, and never sent anew', async () => {
  const refused = world({ sent: () => ({ told: false }) }),
    desk = refused.desk();
  desk.see([clash()]);
  await until(() => desk.next(clash())?.state === 'you', 'refused');
  desk.dispose();
  const lost = world({
      sent: (again) => (again ? { told: true, request: again } : { told: false, lost: true, unsure: 'q7' }),
    }),
    two = lost.desk();
  two.see([clash()]);
  await until(() => two.next(clash())?.state === 'planning', 'it had arrived');
  assert.deepEqual(
    lost.told.map((one) => one.again),
    [undefined, 'q7'],
  );
  two.dispose();
  const gone = world({ sent: () => ({ told: false, lost: true }) }),
    three = gone.desk();
  three.see([clash()]);
  await until(() => gone.told.length === 1, 'sent');
  three.dispose();
  gone.at.now += 60 * 60_000;
  const later = gone.desk();
  later.see([clash()]);
  await until(() => later.next(clash())?.state === 'none', 'nothing is known of it');
  assert.equal(gone.told.length, 1);
  later.dispose();
});

test('the plan comes back in its words, with no file named, and a newer one takes its place', async () => {
  const w = world(),
    desk = w.desk(),
    id = clashId(clash());
  desk.see([clash()]);
  await until(() => desk.next(clash())?.state === 'planning', 'told');
  const before = w.at.changed;
  w.said.push(PLAN(id));
  await until(() => desk.next(clash())?.state === 'plan', 'the plan');
  assert.deepEqual(desk.next(clash())?.plan, {
    changed: 'Summer gives a tenth off from 150 in a file. Winter gives a fifth off from 300.',
    keeps: 'Both: a tenth off from 150, a fifth off from 300.',
    decide: 'Whether both discounts may run at once.',
  });
  assert.ok(w.at.changed > before, 'whoever shows it is told');
  w.said.push(PLAN(id, 'Only the summer one.'));
  await until(() => desk.next(clash())?.plan?.keeps === 'Only the summer one.', 'the newer');
  // Its chat went on for long: the plan stays.
  w.said.length = 0;
  w.at.over = true;
  await rest();
  assert.equal(desk.next(clash())?.plan?.keeps, 'Only the summer one.');
  assert.equal(w.told.length, 1);
  desk.dispose();
});

test('a manager that brings no plan: said plainly, none is made up, and a late one still counts', async () => {
  const w = world(),
    desk = w.desk(),
    id = clashId(clash());
  desk.see([clash()]);
  await until(() => desk.next(clash())?.state === 'planning', 'told');
  w.at.over = true;
  w.said.push('I am busy with something else.');
  await until(() => desk.next(clash())?.state === 'none', 'its turn is over');
  assert.deepEqual(desk.next(clash()), { state: 'none' });
  w.said.push(`PLAN ${id}\nCANNOT PLAN: The two want opposite things in src/price.js.\nEND ${id}`);
  await until(() => !!desk.next(clash())?.why, 'why');
  assert.deepEqual(desk.next(clash()), { state: 'none', why: 'The two want opposite things in a file.' });
  w.said.push(PLAN(id));
  await until(() => desk.next(clash())?.state === 'plan', 'after all');
  desk.dispose();
});

test('the message says what the manager needs, and is never taken for the person’s words', () => {
  const said = pokeOf(clash(), 'clash-1');
  for (const part of [
    'summer and winter',
    'the same lines',
    'git cannot join those lines by itself',
    'in Prices',
    'does not mean a result is wrong',
    '/w/summer',
    '/w/winter',
    'src/price.js',
    'in ordinary words',
    'talk to the person',
    'Nothing is to be joined until the person agrees',
    'PLAN clash-1',
    'What you need to decide',
  ])
    assert.ok(said.includes(part), part);
  assert.deepEqual([isTransportPrompt(said), requestOf(said)], [true, undefined]);
  const logged = `<timestamp>Sunday</timestamp>\n<user_query>\n${said}\n</user_query>`;
  assert.deepEqual([isTransportPrompt(logged), requestOf(logged)], [true, undefined]);
  assert.equal(isTransportPrompt(`Why did you say “${said.slice(0, 60)}”?`), false, 'a person who quotes it');
  assert.match(pokeOf(clash('m', { parts: [], off: true }), 'x'), /The map cannot show where\./);
  assert.match(pokeOf(clash('m', { off: true }), 'x'), /in Prices, and in places the map cannot show\./);
  assert.match(
    pokeOf(clash('m', { files: [{ file: 'a.js', how: 'gone', gone: 'summer', mark: 'm' }] }), 'x'),
    /changed the same thing.*a\.js: summer removed it, winter changed it/s,
  );
  // Its own shape, repeated with nothing filled in, is no plan; nor is one for another clash.
  assert.equal(planIn([said, PLAN('clash-2')], 'clash-1'), undefined);
  assert.deepEqual(planIn(['PLAN clash-1\nKeep both, ask first.\nEND clash-1'], 'clash-1'), {
    plan: { text: 'Keep both, ask first.' },
  });
  const key =
    planIn([PLAN('clash-1', `Use sk-ant-api03-${'A'.repeat(40)} and next.js.`)], 'clash-1')?.plan?.keeps ?? '';
  assert.doesNotMatch(key, /sk-ant-api03-A/);
  assert.match(key, /next\.js/);
});
