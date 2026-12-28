// biome-ignore-all lint/suspicious/noExplicitAny: graph records and fixture shapes.
// The logic in each function, read from the code with no model (stages/logic.ts): AI calls, ML
// models, and the decisions a function takes by itself (a choice, a table, a limit, a check, a
// retry, work run in parallel), joined by the calls between functions. Plain guards, markup and
// helpers that only read about retries are not decisions. The fixture names no real project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, newWiringMemo, type Wiring } from '../src/stages/wiring.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'logic');
const indexer = new project.Indexer();

async function wire(name: string): Promise<{ wiring: Wiring; cleanup: () => void }> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-logic-')));
  const root = path.join(temp, name);
  fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, indexer);
  const wiring = await computeWiring({
    root,
    graph,
    parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
    indexer,
    listFiles: () => listProjectFiles(root, { skip: ['node_modules', '.git'] }),
  });
  return { wiring, cleanup: () => fs.rmSync(temp, { recursive: true, force: true }) };
}
const fn = (wiring: Wiring, symbol: string) => (wiring.logic || []).find((item) => item.symbol === symbol) as any;
const rules = (wiring: Wiring, symbol: string) =>
  (fn(wiring, symbol)?.rules || []).map((rule: any) => `${rule.kind}: ${rule.text}`);

test('decisions read as words: a table, a retry with its rounds, a check with its message, a choice, a limit, work in parallel', async () => {
  const { wiring, cleanup } = await wire('pipeline');
  try {
    assert.deepEqual(rules(wiring, 'draft_part'), [
      'table: Picks by section: INTRO → intro-notes · OUTRO → outro-notes · otherwise main-notes',
      'retry: Asks again to fix an answer that fails its check, up to 3 rounds (complete_with_repair)',
      'check: Rejects when result is nothing: "Planning failed; nothing was written"',
    ]);
    assert.deepEqual(rules(wiring, 'validate'), ['check: Requires strip of reply: "Return a nonblank plan"']);
    assert.deepEqual(rules(wiring, 'pick_checker'), [
      'choice: Chooses by section: "INTRO" → returns check intro · "OUTRO" → returns check outro · otherwise → returns check block',
    ]);
    assert.deepEqual(rules(wiring, 'trim'), [
      'limit: When words is over max words: returns `text[:MAX_WORDS]` · otherwise returns text',
    ]);
    assert.deepEqual(rules(wiring, 'draft_all'), ['parallel: Runs one for each of sections at the same time']);
    assert.deepEqual(rules(wiring, 'complete_with_repair'), ['retry: Tries again up to rounds plus 1 times']);
    assert.equal(fn(wiring, 'draft_part').doc, 'Plan one section with the planner model.');
    // TypeScript: a table, a choice of two values, work in parallel, a check that throws.
    assert.deepEqual(rules(wiring, 'verdictLabel'), ['table: Picks by verdict: pass → passed · fail → failed']);
    assert.deepEqual(rules(wiring, 'stageWriter'), ['choice: When stage is "visuals": "artist" · otherwise "writer"']);
    assert.deepEqual(rules(wiring, 'loadAll'), ['parallel: Runs fetchOne at the same time']);
    assert.deepEqual(rules(wiring, 'budget'), [
      'check: Rejects when words is over 300: "The section runs over its budget"',
    ]);
  } finally {
    cleanup();
  }
});

test('not decisions: None, emptiness, type and file guards, a length against 0, markup, a helper that reads a retry header', async () => {
  const { wiring, cleanup } = await wire('pipeline');
  try {
    for (const symbol of ['guarded', 'size', 'Badge', 'parse_retry_header', 'ask_model', 'fetchOne'])
      assert.deepEqual(rules(wiring, symbol), [], symbol);
  } finally {
    cleanup();
  }
});

test('calls join functions (inner functions and functions passed along included); each knows the AI, ML and decisions it reaches', async () => {
  const { wiring, cleanup } = await wire('pipeline');
  try {
    // The AI call is where the program asks through its model helper (as in wiring.ts), at
    // the line that sends it.
    const plan = fn(wiring, 'draft_part');
    assert.equal(plan.ai.length, 1);
    assert.match(
      fs.readFileSync(path.join(FIXTURES, 'pipeline', 'planner.py'), 'utf8').split('\n')[plan.ai[0].line - 1] as string,
      /complete_with_repair\(/,
    );
    const names = (symbol: string) =>
      (fn(wiring, symbol).calls || []).map(
        (call: any) => call.key.split('#')[1].split('@')[0] + (call.inner ? ' (inner)' : ''),
      );
    assert.deepEqual(names('draft_all'), ['one (inner)']);
    assert.deepEqual(names('one'), ['draft_part']);
    assert.deepEqual(names('draft_part'), ['validate (inner)', 'complete_with_repair']);
    // A function handed to another as an argument, imported from another file, is called too.
    assert.ok(names('check_tool').includes('pick_checker'));
    // Two calls deep: draft_all → one → draft_part; and the decisions on the way.
    assert.deepEqual(fn(wiring, 'draft_all').reach.ai, [plan.ai[0].id]);
    assert.ok(fn(wiring, 'draft_all').reach.rules >= 4);
    assert.equal(plan.reach?.ai.length ?? 0, 0, 'its own AI call is not something it reaches');
    // ML: built, trained and saved in train; loaded and asked in flag.
    assert.deepEqual(
      fn(wiring, 'train')
        .ml.map((item: any) => item.what)
        .sort(),
      ['built', 'trained', 'weights'],
    );
    assert.deepEqual(
      fn(wiring, 'flag')
        .ml.map((item: any) => item.what)
        .sort(),
      ['used', 'weights'],
    );
    // Kept: functions with logic or reaching some; the others are left out.
    assert.equal(fn(wiring, 'check_intro'), undefined);
  } finally {
    cleanup();
  }
});

test('a run after an edit reuses each unchanged file and gives exactly what a fresh run gives; a deleted file leaves the memo', async () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-memo-')));
  const root = path.join(temp, 'pipeline');
  fs.cpSync(path.join(FIXTURES, 'pipeline'), root, { recursive: true });
  try {
    const listFiles = () => listProjectFiles(root, { skip: ['node_modules', '.git'] });
    const run = async (memo?: ReturnType<typeof newWiringMemo>) => {
      const graph = await project.scanFolder(root, undefined, indexer);
      const wiring = await computeWiring({
        root,
        graph,
        parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
        indexer,
        listFiles,
        ...(memo ? { memo } : {}),
      });
      return JSON.stringify({ ...wiring, hash: undefined });
    };
    const memo = newWiringMemo();
    assert.equal(await run(memo), await run(), 'the first run with a memo is a plain run');
    const kept = memo.files.get('planner.py');
    assert.ok(kept?.facts && kept.logic, 'each file keeps its own results');
    // An edit to one file: that file is read again, the others are reused, and nothing differs from a fresh run.
    fs.appendFileSync(
      path.join(root, 'score.py'),
      '\n\ndef too_long(text):\n    if len(text) > 4000:\n        raise ValueError("Text too long to score")\n    return text\n',
    );
    const after = await run(memo);
    assert.equal(memo.files.get('planner.py'), kept, 'an unchanged file is reused as it was');
    assert.equal(after, await run(), 'the same as a fresh run');
    assert.ok(
      JSON.parse(after).logic.some(
        (fn: any) =>
          fn.symbol === 'too_long' && fn.rules?.some((rule: any) => /Text too long to score/.test(rule.text)),
      ),
    );
    fs.rmSync(path.join(root, 'score.py'));
    await run(memo);
    assert.equal(memo.files.has('score.py'), false, 'a deleted file leaves the memo');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('a rule knows the value behind a name in capitals when its own file says it once, plainly', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-known-')));
  try {
    fs.writeFileSync(
      path.join(root, 'cut.js'),
      `const MAX_TEXT = 4000;
const LIMITS = { depth: 4 };
let MAX_TWICE = 3;
const MAX_COUNTED = compute();
export function cut(text, level, tries, score) {
  if (level > LIMITS.depth) return 'deep';
  if (tries > MAX_TWICE) return 'tired';
  if (score > MAX_COUNTED) return 'high';
  return 'fine';
}
export function size(text) {
  return text.length > MAX_TEXT ? 'long' : 'short';
}
MAX_TWICE = 5;
`,
    );
    const graph = await project.scanFolder(root, undefined, indexer);
    const wiring = await computeWiring({
      root,
      graph,
      parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
      indexer,
      listFiles: () => listProjectFiles(root, { skip: ['.git'] }),
    });
    const known = (symbol: string) => (fn(wiring, symbol)?.rules || []).map((rule: any) => rule.known);
    assert.deepEqual(known('size'), [[{ name: 'MAX_TEXT', value: '4000' }]]);
    // One given another value later, and one worked out while it runs, are left out.
    assert.deepEqual(known('cut'), [[{ name: 'LIMITS.depth', value: '4' }]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
