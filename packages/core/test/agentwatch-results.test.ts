// What the code shows about a session (agentwatch/detect/results.ts), on real throwaway git
// repos: names it renamed that lines still use (candidates for a model to confirm), and a
// merge conflict settled by keeping one side, which dropped the other side's lines.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { type Git, leftoverCandidates, renamesOf, resultsOf } from '../src/agentwatch/detect/results.ts';
import { sessionView } from '../src/agentwatch/detect/view.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
function repo(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-results-'));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: root, env: ENV, encoding: 'utf8' });
  run('init', '-q', '-b', 'main');
  write(root, files);
  run('add', '-A');
  run('commit', '-qm', 'start');
  const git: Git = async (args) => run(...args);
  return { root, run, git };
}
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
let seq = 0;
const event = (over: Partial<AgentEvent>): AgentEvent => ({
  id: `s:${++seq}`,
  sessionId: 's',
  seq,
  ts: Date.now(),
  agent: 'claude',
  kind: 'note',
  logRef: { file: 's.jsonl', line: seq },
  ...over,
});

test('leftover: a renamed file and key still named in other lines; unrelated files with the same name are not', async () => {
  const { root, run, git } = repo({
    'docs/pricing.md': '# Prices\n',
    'src/invoices.py': 'DOCS = {\n    "pricing": "pricing.md",\n}\n',
    'src/load.py': 'path = root / "pricing.md"\n',
    'src/customers.py': 'CUSTOMERS = "assets/customers/pricing.md"\nSTORY = "checkout-pricing.md"\n',
  });
  run('mv', 'docs/pricing.md', 'docs/price-list.md');
  write(root, { 'src/invoices.py': 'DOCS = {\n    "pricing": "price-list.md",\n}\n' });
  const events = [
    event({ kind: 'prompt', text: 'Rename pricing.md to price-list.md everywhere.' }),
    event({ kind: 'run', cmd: 'git mv docs/pricing.md docs/price-list.md', exit: 0 }),
    event({
      kind: 'edit',
      file: 'src/invoices.py',
      hunks: [
        {
          oldStart: 2,
          oldLines: 1,
          newStart: 2,
          newLines: 1,
          removed: ['    "pricing": "pricing.md",'],
          added: ['    "pricing": "price-list.md",'],
        },
      ],
    }),
  ];
  const view = sessionView('s', events);
  // The move and the same rename in a line count once.
  assert.deepEqual(
    renamesOf(view).map((rename) => [rename.from, rename.to]),
    [['pricing.md', 'price-list.md']],
  );
  const [sentence, ...rest] = await resultsOf(view, git);
  assert.ok(sentence && !rest.length);
  assert.equal(sentence.kind, 'leftover');
  assert.deepEqual(sentence.rename, { from: 'pricing.md', to: 'price-list.md', with: [] });
  // Candidates: a key made of the old name's words next to the new name, then the old name on its own.
  assert.deepEqual(
    sentence.candidates?.map((line) => `${line.file}:${line.line}`),
    ['src/invoices.py:2', 'src/load.py:1'],
  );
  assert.equal(sentence.code, undefined, 'nothing is confirmed until a model reads the lines');
  assert.deepEqual(
    sentence.log.map((line) => line.what),
    ['You asked', 'Ran git mv docs/pricing.md docs/price-list.md'],
  );
  // Another file that still has the old name: a bare mention may mean it, so only the key is kept.
  write(root, { 'assets/customers/pricing.md': '# Customers\n' });
  assert.deepEqual(
    (await leftoverCandidates(git, renamesOf(view)[0] as never)).map((line) => `${line.file}:${line.line}`),
    ['src/invoices.py:2'],
  );
  fs.rmSync(path.join(root, 'assets'), { recursive: true });
  // A checkout without the rename (another branch) says nothing.
  run('mv', 'docs/price-list.md', 'docs/pricing.md');
  write(root, { 'src/invoices.py': 'DOCS = {\n    "pricing": "pricing.md",\n}\n' });
  assert.deepEqual(await leftoverCandidates(git, renamesOf(view)[0] as never), []);
});

test('dropped: a conflict settled with --ours loses lines main added; re-adding them by hand is quiet', async () => {
  const { root, run, git } = repo({ 'src/invoices.py': 'def plan(invoice):\n    return invoice\n' });
  run('switch', '-qc', 'feat');
  write(root, {
    'src/invoices.py': 'def plan(invoice):\n    discounts = pick_discounts(invoice)\n    return invoice\n',
  });
  run('commit', '-qam', 'angles');
  run('switch', '-q', 'main');
  write(root, { 'src/invoices.py': 'def plan(invoice):\n    lines = tax_lines(invoice)\n    return invoice\n' });
  run('commit', '-qam', 'queries');
  run('switch', '-q', 'feat');
  const at = Date.now();
  assert.throws(() => run('merge', '-q', 'main'));
  run('checkout', '--ours', 'src/invoices.py');
  run('commit', '-qam', "Merge branch 'main' into feat");
  const events = [
    event({ kind: 'prompt', text: 'Merge main into this branch and fix the conflicts.', ts: at }),
    event({ kind: 'run', cmd: 'git checkout --ours src/invoices.py && git add -A', exit: 0, ts: at + 1 }),
  ];
  const [sentence, ...rest] = await resultsOf(sessionView('s', events), git);
  assert.ok(sentence && !rest.length);
  assert.equal(sentence.kind, 'dropped');
  assert.equal(sentence.file, 'src/invoices.py');
  assert.equal(
    sentence.text,
    'When Claude Code settled the merge conflict in invoices.py, it kept feat\'s version of the file. 1 line main added is not in it now, such as "lines = tax_lines(invoice)".',
  );
  assert.deepEqual(sentence.code, [{ file: 'src/invoices.py', line: 2, text: 'lines = tax_lines(invoice)' }]);
  assert.match(sentence.reply, /These lines main added are not in the file now:\n- lines = tax_lines\(invoice\)/);
  // The same merge with main's line typed back in: nothing is missing, nothing is said.
  run('reset', '-q', '--hard', 'HEAD~1');
  assert.throws(() => run('merge', '-q', 'main'));
  run('checkout', '--ours', 'src/invoices.py');
  write(root, {
    'src/invoices.py':
      'def plan(invoice):\n    discounts = pick_discounts(invoice)\n    lines = tax_lines(invoice)\n    return invoice\n',
  });
  run('commit', '-qam', "Merge branch 'main' into feat");
  assert.deepEqual(await resultsOf(sessionView('s', events), git), []);
});
