// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped stores.
// Questions the local agent asks while it watches: Yamori finds what is worth a look
// (changes, stale notes, the plan), the local agent checks it with tools, and only a
// likely problem that cites a real line is asked. Lite asks nothing. At most 3 open,
// deduped, dismissed kinds go quiet.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeChange } from '../src/watch/diff.ts';
import { acceptQuestion, acceptVerdict, changeContext, Questions, sharedChange } from '../src/watch/questions.ts';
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

test('a change the check finds a problem with is asked, citing the line; the check saw the code and its callers', {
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
    assert.equal(checks.length, 1);
    assert.match(checks[0] ?? '', /act\(\) in agent\/actor\.py changed/);
    assert.match(checks[0] ?? '', /for step in steps if step\]/, 'the new code');
    assert.match(
      checks[0] ?? '',
      /main\.py:8:\s+results = act\(steps\)\nmain\.py:9:\s+return evaluate/,
      'where it is called, and what follows',
    );
    assert.match(checks[0] ?? '', /Fact: what it returns changed/);
    const [question] = watcher.questions.open();
    assert.equal(question?.kind, 'shared-change');
    assert.equal(question?.text, 'act() now skips empty steps. Does run_agent() pass empty steps to act()?');
    assert.deepEqual(question?.place, { part: 'run-agent', stage: 'act', file: 'main.py', line: 8 });
    assert.match(question?.facts ?? '', /skips empty steps\. \(main\.py:8\)/);
    await watcher.changed(['agent/actor.py']);
    await watcher.queue.idle();
    assert.equal(checks.length, 1, 'the same change is checked once');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('fine, unsure, or a problem without a real line: nothing is asked, and it is not checked again', {
  skip,
}, async () => {
  for (const verdict of [
    FINE,
    '{"verdict":"unsure","question":null,"reason":null,"evidence":null}',
    problem('Does act() still work for run_agent()?', 'main.py', 99),
    problem('Does act() still work for run_agent()?', 'main.py', 12, 'Something might break.'),
    problem('Is everything still fine?', 'main.py', 8),
  ]) {
    const { ctx, watcher, checks } = await setup(model, verdict);
    try {
      editAct(ctx.root);
      await watcher.changed(['agent/actor.py']);
      await watcher.queue.idle();
      assert.equal(checks.length, 1, verdict);
      assert.deepEqual(watcher.questions.open(), [], verdict);
      await watcher.changed(['agent/actor.py']);
      await watcher.queue.idle();
      assert.equal(checks.length, 1, `${verdict}: remembered`);
    } finally {
      watcher.stop();
      ctx.cleanup();
    }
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
  const context = changeContext(
    'generate()',
    before,
    before.replaceAll('top_k', 'k').replace('return idx', 'return idx[-1]'),
    ['sample.py:87: y = model.generate(x, top_k=top_k)'],
  );
  assert.match(
    context,
    /Fact: generate\(\) no longer takes top_k \(it takes k instead\)\. A call that passes top_k=… by name now fails\./,
  );
  assert.match(context, /Fact: what it returns changed: return idx → return idx\[-1\]\. A caller that uses the result/);
  assert.match(
    context,
    /- def generate\(idx, top_k=None\):\n\+ def generate\(idx, k=None\):\n-\s+flops = top_k \* 2\n-\s+return idx\n\+\s+flops = k \* 2/,
  );
  assert.doesNotMatch(context, /# crop/, 'unchanged lines are left out');
});

test('a comment-only change is not checked at all', { skip }, async () => {
  const { ctx, watcher, checks } = await setup(model);
  try {
    const file = path.join(ctx.root, 'agent/actor.py');
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('def act(steps):\n', 'def act(steps):\n    # run each step\n'),
    );
    await watcher.changed(['agent/actor.py']);
    await watcher.queue.idle();
    assert.equal(checks.length, 0);
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a real problem with a long question is asked with a short one from what Yamori read, at the line', () => {
  const read = (file: string, line: number) =>
    file === 'sample.py' && line === 87 ? 'y = model.generate(x, top_k=top_k)' : undefined;
  const long = `In the new version of generate(), the parameter top_k is replaced with k. ${'Does the caller still pass it the old way and should it be updated? '.repeat(2)}`;
  const result = acceptVerdict(
    {
      verdict: 'problem',
      question: long,
      reason: 'sample.py passes top_k, which generate() no longer takes.',
      evidence: { path: 'sample.py', line: 87 },
    },
    { names: ['generate()'], hint: { gone: ['top_k'], returns: false } },
    read,
  );
  assert.equal(result.verdict, 'problem');
  assert.equal(
    result.question,
    'generate() no longer takes top_k, but sample.py line 87 still passes it. Should that call change too?',
  );
  const returns = acceptVerdict(
    {
      verdict: 'problem',
      question: long,
      reason: 'sample.py prints all of y.',
      evidence: { path: 'sample.py', line: 87 },
    },
    { names: ['generate()'], hint: { gone: [], returns: true } },
    read,
  );
  assert.equal(
    returns.question,
    'generate() now returns something different, and sample.py line 87 uses it. Is that intended?',
  );
});

test('at most 3 open; dismissed questions stay away a week; a kind dismissed twice goes quiet', { skip }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-ask-')));
  const store = new WatchStore(root);
  try {
    const questions = new Questions(store.db);
    assert.equal(
      sharedChange({
        file: 'model.py',
        symbol: 'configure_optimizers',
        hash: 'h',
        stages: ['Build the model', 'Build the model'],
        callers: ['train.py#model init'],
        place: {},
      })?.template,
      'configure_optimizers() just changed. Do Build the model and "model init" in train.py still work the way you expect?',
      'stage names once; a script section is not a function',
    );
    const finding = (n: number) =>
      sharedChange({ file: `f${n}.py`, symbol: `fn${n}`, hash: 'h', stages: ['A', 'B'], callers: [], place: {} })!;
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
    assert.equal(questions.quiet('shared-change'), true, 'two dismissals, no use: quiet');
    assert.equal(questions.add(finding(9), 5000), undefined);
    questions.settle(ids[1]!, 'ask', 5000);
    questions.settle(ids[1]!, 'yes', 5000);
    assert.equal(questions.get(ids[1]!)?.status, 'asked');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
