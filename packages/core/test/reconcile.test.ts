// biome-ignore-all lint/suspicious/noExplicitAny: map rows are untyped.
// Keeping the map true to the code with no model call (stages/reconcile.ts, stages/mark.ts):
// lines follow, moved functions follow, gone files leave, new callees join, comment-only
// changes don't wait for a model, and an agent's edit reaches the map through its hook.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const { fileChanged, codeOf } = await import('../src/stages/generate.ts');
const { reconcileMap, triageStale } = await import('../src/stages/reconcile.ts');
const { markFiles } = await import('../src/stages/mark.ts');
const { editedFiles } = await import('../src/cli/hook.ts');
const { cacheDir } = await import('../src/paths.ts');
const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const write = (ctx: any, rel: string, text: string) => {
  const file = path.join(ctx.root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const scan = (ctx: any) => project.scanFolder(ctx.root, undefined, new project.Indexer());
const reader = (ctx: any) => (file: string) => {
  try {
    return fs.readFileSync(path.join(ctx.root, file), 'utf8');
  } catch {
    return undefined;
  }
};
const options = (ctx: any, graph: any, extra: any = {}) => ({
  db: ctx.db,
  graph,
  readText: reader(ctx),
  exists: (file: string) => fs.existsSync(path.join(ctx.root, file)),
  ...extra,
});
const stepOf = (ctx: any, symbol: string) => ctx.db.steps('run-agent').find((step: any) => step.symbol === symbol);
const ACTOR =
  'from agent.tools import call_tool\n\n\ndef act(steps):\n    return [run_step(step) for step in steps]\n\n\ndef run_step(step):\n    return call_tool("search", step)\n';

test('steps follow their functions: new lines in the file, and a move to another file', { skip }, async () => {
  const ctx = await mapped();
  try {
    write(ctx, 'agent/actor.py', `# a header\n# more\n\n${ACTOR}`);
    let graph = await scan(ctx);
    let result = await reconcileMap(options(ctx, graph));
    assert.ok(result.lines >= 2, JSON.stringify(result));
    assert.equal(stepOf(ctx, 'run_step').line_start, 11);

    // run_step moves to its own file, unchanged: the step follows, the stage stays current.
    write(
      ctx,
      'agent/actor.py',
      'from agent.tools import call_tool\nfrom agent.steps import run_step\n\n\ndef act(steps):\n    return [run_step(step) for step in steps]\n',
    );
    write(
      ctx,
      'agent/steps.py',
      'from agent.tools import call_tool\n\n\ndef run_step(step):\n    return call_tool("search", step)\n',
    );
    graph = await scan(ctx);
    result = await reconcileMap(options(ctx, graph));
    assert.deepEqual(
      result.moved.map((item) => [item.from, item.to, item.changed]),
      [['agent/actor.py', 'agent/steps.py', false]],
    );
    assert.equal(stepOf(ctx, 'run_step').file, 'agent/steps.py');
    assert.ok(
      ctx.db.files('run-agent').some((row: any) => row.path === 'agent/steps.py'),
      'the new file joins the workflow',
    );
    assert.equal(ctx.db.stage('run-agent', 'act').stale, false);

    // A file the map lists that is gone and unused leaves the list.
    ctx.db.setFileHash('run-agent', 'agent/old_helpers.py', 'x');
    result = await reconcileMap(options(ctx, graph));
    assert.equal(result.dropped, 1);
    assert.ok(!ctx.db.files('run-agent').some((row: any) => row.path === 'agent/old_helpers.py'));
  } finally {
    ctx.cleanup();
  }
});

test('a function a step newly calls joins its stage with a draft from its docstring; one that existed when the map was made never does', {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    // First look: record what is reachable (here nothing new).
    await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => true }));
    write(
      ctx,
      'agent/actor.py',
      ACTOR.replace('return call_tool("search", step)', 'record_attempt(step)\n    return call_tool("search", step)') +
        '\n\ndef record_attempt(step):\n    """Write each attempt to the audit log, with its time."""\n    line = f"{step}"\n    return line\n\n\ndef old_helper(step):\n    value = step\n    return value\n',
    );
    const graph = await scan(ctx);
    const result = await reconcileMap(
      options(ctx, graph, { existedAtBase: async (_w: string, _f: string, symbol: string) => symbol === 'old_helper' }),
    );
    assert.deepEqual(
      result.added.map((item) => [item.symbol, item.calledBy, item.stage]),
      [['record_attempt', 'run_step', 'act']],
    );
    const steps = ctx.db.steps('run-agent', 'act');
    const at = steps.findIndex((step: any) => step.symbol === 'record_attempt');
    assert.equal(steps[at - 1].symbol, 'run_step', 'right after the step that calls it');
    assert.equal(steps[at].what, 'Write each attempt to the audit log, with its time');
    assert.equal(steps[at].depth, 1);
    assert.equal(ctx.db.stage('run-agent', 'act').stale, false, 'no model call needed');
    // Run again: nothing more.
    const again = await reconcileMap(options(ctx, graph, { existedAtBase: async () => false }));
    assert.equal(again.added.length, 0);
  } finally {
    ctx.cleanup();
  }
});

test('a change that is only comments or a renamed local name is current again with no model call; a real change stays marked', {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    const mark = async () => {
      const graph = await scan(ctx);
      const text = fs.readFileSync(path.join(ctx.root, 'agent/actor.py'), 'utf8');
      fileChanged(
        ctx.db,
        'agent/actor.py',
        graph.files['agent/actor.py'].hash,
        codeOf(graph.files['agent/actor.py'], text),
      );
      return graph;
    };
    write(
      ctx,
      'agent/actor.py',
      ACTOR.replace(
        'return [run_step(step) for step in steps]',
        'return [run_step(item) for item in steps]  # one result per step',
      ),
    );
    let graph = await mark();
    assert.equal(ctx.db.stage('run-agent', 'act').stale, true, 'the save marks it');
    assert.deepEqual(triageStale({ db: ctx.db, graph, readText: reader(ctx) }).cleared, [
      { workflow: 'run-agent', stage: 'act' },
    ]);
    assert.equal(ctx.db.stage('run-agent', 'act').stale, false);

    write(
      ctx,
      'agent/actor.py',
      ACTOR.replace('return [run_step(step) for step in steps]', 'return [run_step(step) for step in steps if step]'),
    );
    graph = await mark();
    assert.equal(ctx.db.stage('run-agent', 'act').stale, true);
    assert.deepEqual(triageStale({ db: ctx.db, graph, readText: reader(ctx) }).cleared, []);
    assert.equal(ctx.db.stage('run-agent', 'act').stale, true, 'a real change waits for the update');
  } finally {
    ctx.cleanup();
  }
});

test("an agent's edit reaches the map through its hook, with the editor closed", { skip }, async () => {
  const ctx = await mapped();
  try {
    assert.deepEqual(editedFiles({ tool_input: { file_path: '/x/agent/actor.py' } }), ['/x/agent/actor.py']);
    assert.deepEqual(
      editedFiles({
        tool_input: {
          input: '*** Begin Patch\n*** Update File: agent/actor.py\n@@\n*** Add File: agent/new.py\n*** End Patch',
        },
      }),
      ['agent/actor.py', 'agent/new.py'],
    );
    // The map's graph in the project's store, as the editor or `yamori stages` leaves it.
    const store = await project.storeDirFor(cacheDir(), ctx.root);
    await project.updateStoreFile(store, 'graph', () => ctx.graph);
    write(ctx, 'agent/actor.py', ACTOR.replace('return call_tool("search", step)', 'return call_tool("lookup", step)'));
    const done = await markFiles(ctx.root, ['agent/actor.py']);
    assert.equal(done.marked, 1, JSON.stringify(done));
    assert.equal(ctx.db.stage('run-agent', 'act').stale, true);

    // Through `yamori hook`: it queues the file and a worker marks it in the background.
    ctx.db.updateStage('run-agent', 'act', { stale: false });
    const evaluator = fs.readFileSync(path.join(ctx.root, 'agent/evaluator.py'), 'utf8');
    fs.writeFileSync(
      path.join(ctx.root, 'agent/evaluator.py'),
      evaluator.replace(/def evaluate\(([^)]*)\):\n/, 'def evaluate($1):\n    if not results:\n        return None\n'),
    );
    assert.notEqual(fs.readFileSync(path.join(ctx.root, 'agent/evaluator.py'), 'utf8'), evaluator);
    const run = spawnSync(process.execPath, [BIN, 'hook'], {
      input: JSON.stringify({
        hook_event_name: 'PostToolUse',
        cwd: ctx.root,
        tool_name: 'Edit',
        tool_input: { file_path: path.join(ctx.root, 'agent/evaluator.py') },
        tool_response: {},
      }),
      encoding: 'utf8',
      // The same Yamori home as this process (the test helper's), where the graph is.
      env: { ...process.env },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '', 'nothing for the agent to read');
    for (let i = 0; i < 100 && fs.existsSync(path.join(ctx.root, '.yamori', 'marks.lock')); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    for (let i = 0; i < 50 && !ctx.db.stage('run-agent', 'evaluate')?.stale; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(ctx.db.stage('run-agent', 'evaluate').stale, true, 'the worker marked the stage whose file changed');
  } finally {
    ctx.cleanup();
  }
});

test("a new command beside mapped ones (decorated, registered rather than called) joins its neighbour's stage", {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => true }));
    write(
      ctx,
      'agent/actor.py',
      `${ACTOR}\n\n@app.command("retry")\ndef retry_cmd(steps):\n    """Run the failed steps again."""\n    return act(steps)\n\n\ndef helper_not_registered(steps):\n    value = steps\n    return value\n`,
    );
    const result = await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => false }));
    assert.deepEqual(
      result.added.map((item) => [item.symbol, item.stage]),
      [['retry_cmd', 'act']],
    );
    const step = ctx.db.steps('run-agent', 'act').find((row: any) => row.symbol === 'retry_cmd');
    assert.equal(step.what, 'Run the failed steps again');
    assert.equal(
      step.depth,
      ctx.db.steps('run-agent', 'act').find((row: any) => row.symbol === 'run_step').depth,
      'beside its neighbour, not under it',
    );
  } finally {
    ctx.cleanup();
  }
});

test('a function a step hands to another call (a pool, a thread, map) joins its stage; a value of the same name does not', {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => true }));
    write(
      ctx,
      'agent/actor.py',
      [
        'from concurrent.futures import ThreadPoolExecutor',
        'from threading import Thread',
        'from agent.tools import call_tool',
        'from agent.scoring import grade_result',
        '',
        '',
        'def act(steps, retries=2):',
        '    summary = len(steps)',
        '    with ThreadPoolExecutor() as pool:',
        '        futures = [pool.submit(run_step, step) for step in steps]',
        '    Thread(target=save_trace, args=(steps,)).start()',
        '    print_all(summary, retries)',
        '    return [future.result() for future in futures], list(map(grade_result, steps))',
        '',
        '',
        'def run_step(step):',
        '    return call_tool("search", step)',
        '',
        '',
        'def save_trace(steps):',
        '    """Write the steps to the trace file."""',
        '    text = str(steps)',
        '    return text',
        '',
        '',
        'def summary(steps):',
        '    total = len(steps)',
        '    return total',
        '',
        '',
        'def print_all(*values):',
        '    for value in values:',
        '        print(value)',
        '',
      ].join('\n'),
    );
    // Two functions of one name: the import says which one is handed over.
    write(
      ctx,
      'agent/scoring.py',
      'def grade_result(step):\n    """Give each result a grade from one to five."""\n    grade = 5\n    return grade\n',
    );
    write(ctx, 'agent/old_scoring.py', 'def grade_result(step):\n    grade = 1\n    return grade\n');
    const result = await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => false }));
    const added = result.added.map((item) => [item.symbol, item.file, item.calledBy, item.stage]).sort();
    assert.deepEqual(added, [
      ['grade_result', 'agent/scoring.py', 'act', 'act'],
      ['print_all', 'agent/actor.py', 'act', 'act'],
      ['save_trace', 'agent/actor.py', 'act', 'act'],
    ]);
    assert.ok(
      !ctx.db.steps('run-agent').some((step: any) => step.symbol === 'summary'),
      'summary is a number here, not the function',
    );
  } finally {
    ctx.cleanup();
  }
});

test('an AI call a step reaches always gets a box: one that existed when the map was made, through private helpers, past the limits', {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    await reconcileMap(options(ctx, await scan(ctx), { existedAtBase: async () => true }));
    const judges = Array.from({ length: 7 }, (_, index) => `judge_${'abcdefg'[index]}`);
    write(
      ctx,
      'agent/judges.py',
      [
        ...judges.flatMap((name) => [
          `def ${name}(steps):`,
          `    verdict = ask_model("${name}", steps)`,
          '    return verdict',
          '',
          '',
        ]),
        'def ask_model(kind, steps):',
        '    answer = {"kind": kind, "steps": steps}',
        '    return answer',
        '',
        '',
        'def count_votes(verdicts):',
        '    count = len(verdicts)',
        '    return count',
        '',
      ].join('\n'),
    );
    write(
      ctx,
      'agent/actor.py',
      [
        'from concurrent.futures import ThreadPoolExecutor',
        'from agent.tools import call_tool',
        `from agent.judges import ${judges.join(', ')}, count_votes`,
        '',
        '',
        'def act(steps):',
        '    def judge_inline(step):',
        '        return call_tool("judge", step)',
        '    verdicts = _gather(steps)',
        '    return [run_step(step) for step in steps], verdicts, judge_inline(steps[0])',
        '',
        '',
        'def _gather(steps):',
        '    with ThreadPoolExecutor() as pool:',
        `        first = pool.submit(${judges[0]}, steps)`,
        `    rest = [${judges
          .slice(1, 3)
          .map((name) => `${name}(steps)`)
          .join(', ')}]`,
        '    return _more(steps) + rest + [first.result(), count_votes(rest)]',
        '',
        '',
        'def _more(steps):',
        `    return [${judges
          .slice(3)
          .map((name) => `${name}(steps)`)
          .join(', ')}]`,
        '',
        '',
        'def run_step(step):',
        '    return call_tool("search", step)',
        '',
      ].join('\n'),
    );
    const graph = await scan(ctx);
    const aiCalls = new Set([...judges.map((name) => `agent/judges.py#${name}`), 'agent/actor.py#judge_inline']);
    // Every function existed when the map was made: only AI calls join.
    const result = await reconcileMap(options(ctx, graph, { existedAtBase: async () => true, aiCalls }));
    assert.deepEqual(
      result.added.map((item) => item.symbol).sort(),
      judges,
      'all seven, past the limit of six per stage',
    );
    assert.ok(
      result.added.every((item) => item.calledBy === 'act' && item.stage === 'act'),
      JSON.stringify(result.added),
    );
    const steps = ctx.db.steps('run-agent', 'act');
    assert.ok(
      !steps.some((step: any) =>
        ['count_votes', 'ask_model', '_gather', '_more', 'judge_inline'].includes(step.symbol),
      ),
      'helpers stay inside; the closure stays in its box',
    );
    assert.equal(steps.find((step: any) => step.symbol === judges[0]).depth, 1, 'under the box that reaches it');
    const again = await reconcileMap(options(ctx, graph, { existedAtBase: async () => true, aiCalls }));
    assert.equal(again.added.length, 0, 'each once');
  } finally {
    ctx.cleanup();
  }
});
