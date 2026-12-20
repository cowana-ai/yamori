// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped stores.
// Questions the local agent asks while it watches: Yamori finds what is worth a look
// (changes, stale notes, the plan), the local agent checks it with tools, and only a
// likely problem that cites a real line is asked. Lite asks nothing. At most 3 open,
// deduped, dismissed kinds go quiet.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeChange } from '../src/watch/diff.ts';
import { acceptQuestion, acceptVerdict, changeFacts, changeWords, Questions } from '../src/watch/questions.ts';
import { watchSettings } from '../src/watch/service.ts';
import { WatchStore } from '../src/watch/store.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, dbPath } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const lite = { detect: async () => ({ kind: 'lite' as const, reason: 'no model' }) };
const model = {
  detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'scripted' }),
  probe: {
    platform: 'linux' as const,
    onAC: async () => true,
    cpu: async () => 0.1,
    loadavg: () => [0],
    cores: () => 8,
    freemem: () => 16e9,
  },
};
const FINE = '{"verdict":"fine","question":null,"reason":null,"evidence":null}';
const problem = (question: string, path: string, line: number, reason = 'It now skips empty steps.') =>
  JSON.stringify({ verdict: 'problem', question, reason, evidence: { path, line } });
async function setup(runtime: any, verdict = FINE, note = '{"op":"unchanged","note":null}') {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const checks: string[] = [];
  const chat = async (request: any) => {
    if (!request.schema?.properties?.verdict) return { content: note, toolCalls: [] };
    checks.push(request.messages.at(-1).content);
    return { content: verdict, toolCalls: [] };
  };
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    queue: { chat: () => chat },
  });
  await watcher.start({ watch: false, drafts: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { ctx, store, watcher, checks };
}
const editAct = (root: string) => {
  const file = path.join(root, 'agent/actor.py');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('for step in steps]', 'for step in steps if step]'));
};

test('lite asks nothing: no model, no check, no question', { skip }, async () => {
  const { ctx, watcher } = await setup(lite);
  try {
    editAct(ctx.root);
    await watcher.changed(['agent/actor.py']);
    assert.deepEqual(watcher.questions.open(), []);
    assert.equal(watcher.queue.size, 0, 'no model work');
    assert.equal(
      openStageDb(dbPath(ctx.root)).stage('run-agent', 'act')?.stale,
      true,
      'the stage is still marked stale',
    );
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test("a saved change is no longer checked or asked about by the local agent (a commit's behaviour is, by the map)", {
  skip,
}, async () => {
  const { ctx, watcher, checks } = await setup(
    model,
    problem('act() now skips empty steps. Does run_agent() pass empty steps to act()?', 'main.py', 8),
  );
  try {
    editAct(ctx.root);
    await watcher.changed(['agent/actor.py']);
    await watcher.queue.idle();
    assert.equal(checks.length, 0, 'no check');
    assert.deepEqual(watcher.questions.open(), [], 'no question');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});
test('a plan step that changes a function used outside the plan is checked; a gap is asked on the step', {
  skip,
}, async () => {
  const { ctx, store, watcher, checks } = await setup(
    model,
    problem(
      'The plan changes act(), but run_agent() calls it on main.py line 8. Should the plan cover run_agent() too?',
      'main.py',
      8,
      'run_agent() passes all steps to act().',
    ),
  );
  try {
    fs.writeFileSync(
      path.join(store, 'plan.json'),
      JSON.stringify({
        current: {
          id: 'p1',
          steps: [
            {
              id: 's1',
              title: 'Run only real steps',
              change: 'Skip empty steps in act().',
              file: 'agent/actor.py',
              startLine: 4,
              endLine: 5,
              status: 'todo',
            },
          ],
        },
      }),
    );
    assert.equal(watcher.planChanged(), 1, 'one check queued');
    await watcher.queue.idle();
    assert.match(
      checks[0] ?? '',
      /The plan step: Run only real steps\nWhat it will change: Skip empty steps in act\(\)\./,
    );
    assert.match(checks[0] ?? '', /Called from outside the plan:\nmain\.py:8:/);
    const [question] = watcher.questions.open();
    assert.equal(question?.kind, 'plan-gap');
    assert.equal(question?.place.planStep, 's1');
    assert.equal(watcher.planChanged(), 0, 'checked once');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a note the model found out of date is left marked stale; no question about it', { skip }, async () => {
  const { ctx, watcher } = await setup(model, FINE, '{"op":"stale","note":null}');
  try {
    editAct(ctx.root);
    await watcher.changed(['agent/actor.py']);
    await watcher.queue.idle();
    assert.deepEqual(watcher.questions.open(), []);
    assert.equal(openStageDb(dbPath(ctx.root)).stage('run-agent', 'act')?.stale, true);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a verdict is a problem only with a question that names it and a cited line that shares its words', () => {
  const lines: Record<string, string[]> = { 'main.py': ['', '', '', '', '', '', '', '    results = act(steps)'] };
  const read = (file: string, line: number) => lines[file]?.[line - 1];
  const finding = { names: ['act()'] };
  const verdict = (value: unknown) => acceptVerdict(JSON.parse(String(value)), finding, read).verdict;
  assert.equal(verdict(problem('Does run_agent() still get results from act()?', 'main.py', 8)), 'problem');
  assert.equal(verdict(problem('Does run_agent() still get results from act()?', './main.py', 8)), 'problem');
  assert.equal(verdict(problem('Does run_agent() still work?', 'main.py', 8)), 'unsure', 'must name act()');
  assert.equal(verdict(problem('Does act() still work?', 'main.py', 3)), 'unsure', 'a blank line is no evidence');
  assert.equal(verdict(problem('Does act() still work?', 'other.py', 8)), 'unsure', 'no such file');
  assert.equal(verdict(FINE), 'fine');
  assert.throws(() => acceptQuestion({ question: 'act() changed.' }, { names: ['act()'] }), /question mark/);
});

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

test("a problem is asked in the model's own words only: too long or with no reason, it is not asked (no template in its place)", () => {
  const read = (file: string, line: number) =>
    file === 'sample.py' && line === 87 ? 'y = model.generate(x, top_k=top_k)' : undefined;
  const long = `In the new version of generate(), the parameter top_k is replaced with k. ${'Does the caller still pass it the old way and should it be updated? '.repeat(2)}`;
  const finding = { names: ['generate()'], hint: { gone: ['top_k'], returns: false } };
  const answer = (question: string, reason: string) =>
    acceptVerdict({ verdict: 'problem', question, reason, evidence: { path: 'sample.py', line: 87 } }, finding, read);
  assert.deepEqual(answer(long, 'sample.py passes top_k, which generate() no longer takes.'), { verdict: 'unsure' });
  assert.deepEqual(
    answer('Should sample.py stop passing top_k to generate()?', 'top_k'),
    { verdict: 'unsure' },
    'no reason',
  );
  const asked = answer(
    'Should sample.py stop passing top_k to generate()?',
    'sample.py passes top_k, which generate() no longer takes.',
  );
  assert.equal(asked.verdict, 'problem');
  assert.equal(asked.question, 'Should sample.py stop passing top_k to generate()?');
  assert.equal(asked.reason, 'sample.py passes top_k, which generate() no longer takes.');
  // A little more room than before for one plain question (up to 36 words).
  const plain =
    'Does sample.py still pass top_k to generate() the old way, when generate() now takes k instead and would fail on top_k?';
  assert.equal(answer(plain, 'sample.py passes top_k, which generate() no longer takes.').question, plain);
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

test('a question keeps its facts, origin and concern; an older store gets the column', { skip }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ask-detail-')));
  const store = new WatchStore(root);
  try {
    // An older store: the table without the detail column.
    store.db.exec('DROP TABLE IF EXISTS watch_questions');
    store.db.exec(
      'CREATE TABLE watch_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL, text TEXT NOT NULL, facts TEXT NOT NULL, place TEXT NOT NULL, status TEXT NOT NULL, phrased INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)',
    );
    store.db
      .prepare(
        "INSERT INTO watch_questions (kind, key, text, facts, place, status, phrased, at) VALUES ('shared-change', 'old', 'An old question?', '', '{}', 'open', 0, 1)",
      )
      .run();
    const questions = new Questions(store.db);
    assert.equal(questions.open()[0]?.detail, undefined, 'an old question has no detail');
    const detail = {
      change: changeFacts('plan()', 'plan.py', 'def plan(a):\n    return a', 'def plan(a, b):\n    return a + b', [
        'run.py#go',
      ]),
      origin: { commit: 'abc1234def', subject: 'Plan in two passes', author: 'Dana Reyes', mine: false, at: 5 },
      concern: {
        question: 'Does go() pass b to plan()?',
        reason: 'go() calls plan(a) without b, which plan() now needs.',
        evidence: { path: 'run.py', line: 3 },
      },
    };
    const id = questions.add({
      kind: 'shared-change',
      key: 'k1',
      names: ['plan()'],
      facts: 'f',
      template: 'Does go() pass b to plan()?',
      place: { file: 'run.py', line: 3 },
      detail,
    }) as number;
    assert.deepEqual(questions.get(id)?.detail, detail);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('questions an older Yamori asked about a changed function in code terms are withdrawn; others stay', {
  skip,
}, async () => {
  const { ctx, watcher } = await setup(lite);
  try {
    const place = { part: 'run-agent', stage: 'act', file: 'main.py', line: 8 };
    watcher.questions.add({
      kind: 'shared-change',
      key: 'change:agent/actor.py#act:a',
      names: ['act()'],
      facts: 'x (main.py:8)',
      template: 'act() changed in a way main.py line 8 may not expect. Is that intended?',
      place,
    });
    watcher.questions.add({
      kind: 'plan-gap',
      key: 'gap:1',
      names: ['act()'],
      facts: 'y',
      template: 'The plan changes act(), but run_agent() also uses it. Should the plan cover it too?',
      place,
    });
    assert.equal(await watcher.retireChangeQuestions(), 1);
    assert.deepEqual(
      watcher.questions.open().map((row) => row.kind),
      ['plan-gap'],
    );
    assert.equal(await watcher.retireChangeQuestions(), 0, 'once');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});
test('at most 3 open; dismissed questions stay away a week; a kind dismissed twice goes quiet', { skip }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ask-')));
  const store = new WatchStore(root);
  try {
    const questions = new Questions(store.db);
    const finding = (n: number) => ({
      kind: 'plan-gap' as const,
      key: `gap:${n}`,
      names: [`fn${n}()`],
      facts: `Step ${n}.`,
      template: `Should the plan cover fn${n}() too?`,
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
    questions.settle(ids[3]!, 'dismiss', 3000);
    assert.equal(questions.add(finding(4), 4000), undefined, 'dismissed this week');
    questions.settle(ids[2]!, 'dismiss', 3000);
    assert.equal(questions.quiet('plan-gap'), true, 'two dismissals, no use: quiet');
    assert.equal(questions.quiet('behaviour'), false, "a commit's behaviour never goes quiet");
    assert.equal(questions.add(finding(9), 5000), undefined);
    questions.settle(ids[1]!, 'ask', 5000);
    questions.settle(ids[1]!, 'yes', 5000);
    assert.equal(questions.get(ids[1]!)?.status, 'asked');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
