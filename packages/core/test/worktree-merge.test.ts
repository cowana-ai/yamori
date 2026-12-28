// Whether worktrees' work fits together (project/worktree-merge.ts): git's own answer for each pair
// that changes a file in common and for each against the branch it left, work not committed
// included, with nothing written to the repository.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { mergeFacts, mergeTree } from '../src/project/worktree-merge.ts';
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
      { worktrees: ['shop-cheaper', 'students'], clean: false, files: ['src/price.ts'], how: 'lines' },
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
    assert.deepEqual(
      (await facts(repo.root))?.lands.map((one) => one.how),
      ['lines', undefined],
      'why it does not',
    );
  } finally {
    repo.done();
  }
});

test('two that share a part of the map but no file are asked about when named, once whatever the order', async () => {
  const repo = worktreeRepo();
  try {
    write(repo.students, 'src/price.ts', PRICE);
    write(repo.students, 'src/mail.ts', `export function sendReceipt(to, amount) {\n  return { to, amount };\n}\n`);
    const report = await worktreeReport(repo.root);
    const active = report.worktrees.filter((one) => one.active);
    assert.deepEqual(report.overlaps, [], 'no file in common');
    assert.deepEqual((await mergeFacts(repo.root, active, []))?.pairs, []);
    const named = await mergeFacts(
      repo.root,
      active,
      [],
      [
        ['shop-cheaper', 'students'],
        ['students', 'shop-cheaper'],
        ['students', 'gone'],
      ],
    );
    assert.deepEqual(named?.pairs, [{ worktrees: ['shop-cheaper', 'students'], clean: true, files: [] }]);
  } finally {
    repo.done();
  }
});

test('with more pairs than git is asked about, those of the worktrees given first are kept', async () => {
  const repo = worktreeRepo();
  try {
    const head = sh(repo.root, 'rev-parse', 'HEAD').trim();
    const trees = Array.from({ length: 11 }, (_, at) => ({ name: `f${at}`, path: repo.root, head, files: [] }));
    const names = trees.map((tree) => tree.name).reverse();
    const found = await mergeFacts(repo.root, trees, [{ file: 'src/price.ts', worktrees: names, stages: [] }]);
    assert.equal(found?.pairs.length, 45);
    assert.ok(!found?.pairs.some((pair) => pair.worktrees.includes('f10')), 'the last one is left out, not the first');
  } finally {
    repo.done();
  }
});

test('why git could not combine a file: the same lines, removed by one, or no lines at all', async () => {
  const repo = worktreeRepo();
  const { root } = repo;
  try {
    const put = (files: Record<string, string | Buffer | null>, branch: string) => {
      sh(root, 'checkout', '-q', ...(branch === 'main' ? ['main'] : ['-b', branch, 'main']));
      for (const [file, text] of Object.entries(files))
        if (text === null) fs.rmSync(path.join(root, file));
        else fs.writeFileSync(path.join(root, file), text);
      sh(root, 'add', '-A');
      sh(root, 'commit', '-q', '-m', branch);
    };
    put({ same: 'a\nb\nc\n', left: 'x\n', pic: Buffer.from([0, 1]), apart: '1\n2\n3\n4\n5\n6\n' }, 'main');
    put({ same: 'a\nB\nc\n', left: 'x\ny\n', pic: Buffer.from([0, 2]), apart: '0\n2\n3\n4\n5\n6\n' }, 'one');
    put({ same: 'a\nZ\nc\n', left: null, pic: Buffer.from([0, 3]), apart: '1\n2\n3\n4\n5\n7\n' }, 'two');
    const found = await mergeTree(root, 'one', 'two', {});
    assert.equal(found?.clean, false);
    assert.deepEqual(Object.fromEntries((found?.clashes ?? []).map((one) => [one.file, one.how])), {
      same: 'lines',
      left: 'gone',
      pic: 'other',
    });
    const alone = await mergeTree(root, 'one', 'main', {});
    assert.deepEqual([alone?.clean, alone?.clashes], [true, []]);
  } finally {
    repo.done();
  }
});
