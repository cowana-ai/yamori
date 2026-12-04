// The code index (src/codeindex): every function in a project, kept current by file size
// and time, searched without reading the project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sqliteDriver } from '../src/stages/sqlite.ts';

const { CodeIndex } = await import('../src/codeindex/store.ts');
const { parts, parseQuery, termsOf } = await import('../src/codeindex/terms.ts');

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'agent-repo');
const skip = !sqliteDriver() && 'node:sqlite is not available in this runtime';

function project() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-codeindex-')));
  const root = path.join(temp, 'repo');
  fs.cpSync(FIXTURE, root, { recursive: true });
  return {
    temp,
    root,
    dir: path.join(temp, 'store'),
    cleanup: () => fs.rmSync(temp, { recursive: true, force: true }),
  };
}
// A later time than the file has, so a quick edit inside one clock tick still shows.
const touch = (file: string, text: string) => {
  const before = fs.statSync(file, { throwIfNoEntry: false });
  fs.writeFileSync(file, text);
  if (before) fs.utimesSync(file, new Date(), new Date(before.mtimeMs + 2000));
};

test('identifiers split into their words; a question finds every stored form', () => {
  assert.deepEqual(parts('getHTTPServer_v2'), ['get', 'http', 'server', 'v2']);
  assert.ok(termsOf('def get_learning_rate(it):').includes('getlearningrate'), 'the whole name is a term too');
  const one = parseQuery('How is the response built?').words.map((item) => item.word);
  const many = parseQuery('How are responses built?').words.map((item) => item.word);
  assert.deepEqual(one, many, '"response" and "responses" look up the same prefix');
  assert.deepEqual(parseQuery('where is QuerySet.filter in query.py').identifiers, ['QuerySet.filter']);
  assert.deepEqual(parseQuery('where is QuerySet.filter in query.py').files, ['query.py']);
});

test('the index finds functions by name and by words, and keeps current by file time', { skip }, async () => {
  const ctx = project();
  const index = CodeIndex.open({ root: ctx.root, dir: ctx.dir });
  try {
    const first = await index.refresh();
    assert.ok(first.files >= 6 && first.parsed >= 5, JSON.stringify(first));
    assert.equal(index.search('run_step').hits[0]?.unit.label, 'run_step', 'an exact name comes first');
    const words = index.search('run each step').hits.map((hit) => hit.unit.label);
    assert.ok(words.includes('run_step') && words.includes('act'), words.join());
    assert.ok(index.filesReferencing('run_step').includes('agent/actor.py'));
    assert.equal((await index.refresh()).parsed, 0, 'nothing changed: nothing parsed');

    // An edit re-parses that file only.
    const actor = path.join(ctx.root, 'agent', 'actor.py');
    touch(actor, `${fs.readFileSync(actor, 'utf8')}\n\ndef retry_failed_steps(steps):\n    return act(steps)\n`);
    const edited = await index.refresh();
    assert.equal(edited.parsed, 1, JSON.stringify(edited));
    assert.equal(index.search('retry failed steps').hits[0]?.unit.label, 'retry_failed_steps');

    // A new file in a new folder, and a removed one, without being told which.
    fs.mkdirSync(path.join(ctx.root, 'agent', 'memory'));
    touch(path.join(ctx.root, 'agent', 'memory', 'store.py'), 'def remember_answer(answer):\n    return answer\n');
    fs.rmSync(path.join(ctx.root, 'agent', 'evaluator.py'));
    const moved = await index.refresh();
    assert.equal(moved.removed, 1, JSON.stringify(moved));
    assert.equal(index.search('remember_answer').hits[0]?.unit.file, 'agent/memory/store.py');
    assert.equal(index.unitsIn('agent/evaluator.py').length, 0);

    // A watcher's paths: only those are checked.
    touch(path.join(ctx.root, 'main.py'), 'def run_agent(goal):\n    return goal\n\ndef shutdown_agent():\n    pass\n');
    assert.equal((await index.refresh([path.join(ctx.root, 'main.py')])).parsed, 1);
    assert.equal(index.search('shutdown_agent').hits[0]?.unit.file, 'main.py');
  } finally {
    index.close();
    ctx.cleanup();
  }
});

test('steps and pseudocode lift the functions they describe', { skip }, async () => {
  const ctx = project();
  const index = CodeIndex.open({ root: ctx.root, dir: ctx.dir });
  try {
    await index.refresh();
    index.setProse('v1', {
      steps: [
        {
          file: 'agent/evaluator.py',
          symbol: 'evaluate',
          what: 'Grade the transcript for hallucinations',
          part: 'Agent',
          stage: 'Evaluate',
        },
      ],
      sections: [],
    });
    const hit = index.search('where are hallucinations graded').hits[0];
    assert.equal(hit?.unit.label, 'evaluate');
    assert.equal(hit?.step?.stage, 'Evaluate');
  } finally {
    index.close();
    ctx.cleanup();
  }
});

test('large projects are indexed whole (the map stops at 500 files), parsed in this thread or on workers alike', {
  skip,
}, async () => {
  for (const threads of [false, true]) {
    const ctx = project();
    for (let i = 0; i < 620; i++) {
      const dir = path.join(ctx.root, 'pkg', `m${Math.floor(i / 50)}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `mod_${i}.py`), `def handler_${i}(event):\n    return event\n`);
    }
    if (!threads) process.env.YAMORI_NO_WORKERS = '1';
    const index = CodeIndex.open({ root: ctx.root, dir: ctx.dir });
    delete process.env.YAMORI_NO_WORKERS;
    try {
      const stats = await index.refresh();
      assert.ok(stats.files >= 626, JSON.stringify(stats));
      assert.equal(stats.threaded, threads);
      assert.equal(index.search('handler_619').hits[0]?.unit.file, 'pkg/m12/mod_619.py');
    } finally {
      index.close();
      ctx.cleanup();
    }
  }
});
