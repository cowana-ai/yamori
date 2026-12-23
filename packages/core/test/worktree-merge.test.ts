// Whether worktrees' work fits together (project/worktree-merge.ts): git's own answer for each pair
// that changes a file in common and for each against the branch it left, work not committed
// included, with nothing written to the repository.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { mergeFacts } from '../src/project/worktree-merge.ts';
import { worktreeReport } from '../src/project/worktrees.ts';
import { PRICE, sh, worktreeRepo, write } from './helpers/worktree-repo.ts';

const filesIn = (folder: string): string[] =>
  fs
    .readdirSync(folder, { withFileTypes: true })
    .flatMap((one) => (one.isDirectory() ? filesIn(path.join(folder, one.name)) : [path.join(folder, one.name)]));
// Everything git keeps for the repository and its worktrees: objects, refs, each index, each HEAD.
const stateOf = (root: string) => {
  const hash = crypto.createHash('sha256');
  for (const file of filesIn(path.join(root, '.git')).sort()) hash.update(`${file}\n`).update(fs.readFileSync(file));
  return hash.digest('hex');
};
const facts = async (root: string) => {
  const report = await worktreeReport(root);
  return mergeFacts(
    root,
    report.worktrees.filter((one) => one.active),
    report.overlaps,
  );
};

test('two worktrees that rewrite the same lines do not merge; git is asked without a write to the repository', async () => {
  const repo = worktreeRepo();
  try {
    const before = [stateOf(repo.root), sh(repo.students, 'status', '--porcelain'), sh(repo.root, 'for-each-ref')];
    const found = await facts(repo.root);
    assert.deepEqual(found?.pairs, [
      { worktrees: ['shop-cheaper', 'students'], clean: false, files: ['src/price.ts'] },
    ]);
    assert.deepEqual(
      found?.lands.map((one) => [one.worktree, one.base, one.behind, one.clean]),
      [
        ['shop-cheaper', 'main', 0, true],
        ['students', 'main', 0, true],
      ],
    );
    assert.deepEqual(
      [stateOf(repo.root), sh(repo.students, 'status', '--porcelain'), sh(repo.root, 'for-each-ref')],
      before,
      'nothing in the repository changed',
    );
    assert.equal(await facts(repo.root), found, 'the same work is not asked about twice');
  } finally {
    repo.done();
  }
});

test('work in different lines merges; a branch that moved on is counted, and said when it no longer merges', async () => {
  const repo = worktreeRepo();
  try {
    // The students' change moves away from the yearly line: both still change the file, and they merge.
    write(
      repo.students,
      'src/price.ts',
      PRICE.replace(
        "import { loadPlan } from './plans';",
        "import { loadPlan } from './plans';\nimport { isStudent } from './students';",
      ),
    );
    const apart = await facts(repo.root);
    assert.deepEqual(apart?.pairs, [{ worktrees: ['shop-cheaper', 'students'], clean: true, files: [] }]);
    // main moves on in another file: both are one commit behind and still merge.
    write(
      repo.root,
      'src/mail.ts',
      `export function sendReceipt(to, amount) {\n  return { to, body: 'Paid: ' + amount };\n}\n`,
    );
    sh(repo.root, 'commit', '-q', '-am', 'A shorter receipt');
    assert.deepEqual(
      (await facts(repo.root))?.lands.map((one) => [one.worktree, one.behind, one.clean, one.files]),
      [
        ['shop-cheaper', 1, true, []],
        ['students', 1, true, []],
      ],
    );
    // main changes the yearly line itself: the worktree that changed it too no longer merges there.
    write(repo.root, 'src/price.ts', PRICE.replace('0.9', '0.85'));
    sh(repo.root, 'commit', '-q', '-am', 'Yearly is 15% off');
    assert.deepEqual(
      (await facts(repo.root))?.lands.map((one) => [one.worktree, one.behind, one.clean, one.files]),
      [
        ['shop-cheaper', 2, false, ['src/price.ts']],
        ['students', 2, true, []],
      ],
    );
  } finally {
    repo.done();
  }
});
