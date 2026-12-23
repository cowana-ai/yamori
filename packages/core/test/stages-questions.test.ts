// Yamori asks' store and a change's facts (stages/questions.ts, stages/diff.ts): read from the code
// before and after, with no model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { available } from '../src/stages/db.ts';
import { describeChange } from '../src/stages/diff.ts';
import { changeFacts, changeWords, Questions } from '../src/stages/questions.ts';
import { TouchedStore } from '../src/stages/staleness.ts';

const skip = !available() && 'node:sqlite is not available in this runtime';

test('Yamori reads what kind of change it is before any check', () => {
  const before = 'def generate(idx, top_k=None):\n    # crop\n    flops = top_k * 2\n    return idx';
  assert.equal(describeChange(before, before.replace('# crop', '# crop the logits')).kind, 'comments');
  assert.deepEqual(describeChange(before, before.replace('flops = ', 'total = ')), {
    kind: 'internal-rename',
    renames: [['flops', 'total']],
    returns: [[], []],
  });
  assert.equal(describeChange(before, before.replaceAll('top_k', 'k')).kind, 'param-rename');
  assert.equal(describeChange(before, before.replace('* 2', '* 3')).kind, 'other');
  const call = 'def pick(logits):\n    probs = F.softmax(logits)\n    return probs';
  assert.equal(describeChange(call, call.replace('F.softmax', 'F.log_softmax')).kind, 'other', 'a different call');
  assert.equal(
    describeChange(call, call.replace('F.softmax', 'torch.softmax')).kind,
    'other',
    'a module is not a local name',
  );
  assert.equal(describeChange(call, call.replaceAll('probs', 'p')).kind, 'internal-rename');
});

test('what changed, as facts from the code: what it takes, returns and raises, and the names it now uses or no longer uses', () => {
  const before = [
    'def inputs(topic, settings, label):',
    '    """Read the inputs: the price list (settings.prices_path) and the plan."""',
    '    settings = settings.copy()',
    '    prices = read(settings.prices_path, "price list").strip()',
    '    if not prices:',
    '        raise StepError(f"price list is blank: {settings.prices_path}")',
    '    plan = read(topic / "plan.md", "plan")',
    '    return Inputs(prices, plan)',
  ].join('\n');
  const after = [
    'def inputs(topic, settings, label, strict=False):',
    '    """Read the inputs: the shared price list and the plan."""',
    '    try:',
    '        prices = load_prices()',
    '    except PriceError as e:',
    '        raise StepError(str(e)) from e',
    '    plan = read(topic / "plan.md", "plan")',
    '    return Inputs(prices, plan, strict)',
  ].join('\n');
  const facts = changeFacts('inputs()', 'steps.py', before, after, [
    'a.py#run',
    'b.py#revise',
    'c.py#x',
    'd.py#y',
    'e.py#z',
  ]);
  assert.deepEqual(facts.takes, { gone: [], came: ['strict'] });
  assert.deepEqual(facts.returns, {
    before: ['return Inputs(prices, plan)'],
    after: ['return Inputs(prices, plan, strict)'],
  });
  assert.deepEqual(facts.raises, {
    before: ['raise StepError(f"price list is blank: {settings.prices_path}")'],
    after: ['raise StepError(str(e)) from e'],
  });
  assert.deepEqual(
    facts.uses,
    { gone: ['settings.prices_path'], came: ['load_prices', 'PriceError'] },
    "an input's setting counts; words in strings, locals and builtins do not",
  );
  assert.equal(facts.callers.length, 4);
  assert.ok(facts.diff.every((line) => /^[-+] /.test(line)) && facts.diff.length <= 14);
  assert.equal(
    changeWords(facts),
    'now takes strict; what it returns changed; the errors it raises changed; now uses load_prices, PriceError; no longer uses settings.prices_path',
  );
  // A method called on an input is not a fact; an attribute read from it is.
  assert.equal(
    changeFacts('f()', 'x.py', 'def f(name):\n    return name.lower()', 'def f(name):\n    return name.upper()').uses,
    undefined,
  );
  assert.equal(changeWords(undefined), '');
});

test('a question keeps its facts and origin; an older store gets the column, and its older kinds are not shown', {
  skip,
}, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ask-detail-')));
  const store = new TouchedStore(root);
  try {
    // An older store: the table without the detail column, with a question of a kind no longer asked.
    store.db.exec(
      'CREATE TABLE watch_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL, text TEXT NOT NULL, facts TEXT NOT NULL, place TEXT NOT NULL, status TEXT NOT NULL, phrased INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)',
    );
    store.db
      .prepare(
        "INSERT INTO watch_questions (kind, key, text, facts, place, status, phrased, at) VALUES ('shared-change', 'old', 'An old question?', '', '{}', 'open', 0, 1)",
      )
      .run();
    const questions = new Questions(store.db);
    assert.deepEqual(questions.open(), [], 'an older kind is kept in the file but not shown');
    const detail = {
      change: changeFacts('plan()', 'plan.py', 'def plan(a):\n    return a', 'def plan(a, b):\n    return a + b', [
        'run.py#go',
      ]),
      origin: { commit: 'abc1234def', subject: 'Plan in two passes', author: 'Dana Reyes', mine: false, at: 5 },
    };
    const id = questions.add({
      kind: 'behaviour',
      key: 'behaviour:abc1234def',
      names: [],
      facts: '',
      template: 'This changes how Planning works.',
      place: { part: 'planning' },
      detail,
    }) as number;
    assert.deepEqual(questions.get(id)?.detail, detail);
    assert.deepEqual(
      questions.open().map((row) => row.id),
      [id],
    );
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('at most 3 open, newest first; dismissed questions stay away a week; answers are kept', { skip }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ask-')));
  const store = new TouchedStore(root);
  try {
    const questions = new Questions(store.db);
    const finding = (n: number) => ({
      kind: 'behaviour' as const,
      key: `behaviour:${n}`,
      names: [],
      facts: '',
      template: `Commit ${n} changes how it works.`,
      place: {},
    });
    const ids = [1, 2, 3, 4].map((n) => questions.add(finding(n), 1000 + n));
    assert.equal(questions.open().length, 3);
    assert.deepEqual(
      questions.open().map((row) => row.id),
      [ids[3], ids[2], ids[1]],
      'newest first; the oldest stepped back',
    );
    assert.equal(questions.add(finding(4), 2000), undefined, 'already open');
    questions.settle(ids[3] as number, 'dismiss', 3000);
    assert.equal(questions.add(finding(4), 4000), undefined, 'dismissed this week');
    assert.ok(questions.add(finding(4), 3000 + 8 * 24 * 3600_000), 'asked again after a week');
    questions.settle(ids[1] as number, 'ask', 5000);
    questions.settle(ids[1] as number, 'yes', 5000);
    assert.equal(questions.get(ids[1] as number)?.status, 'asked');
    assert.ok(questions.withdraw('behaviour:3'));
    assert.equal(questions.withdraw('behaviour:3'), false);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
