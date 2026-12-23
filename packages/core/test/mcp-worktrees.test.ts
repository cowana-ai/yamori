// biome-ignore-all lint/suspicious/noExplicitAny: tool answers, checked against their zod schemas.
// task_brief and review_worktree (mcp/tools): a manager's brief and what came of it, on a
// temp repo with two linked worktrees. No model is called and no source file is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { openYamori } from '../src/index.ts';
import { BUDGETS, compact, tokens } from '../src/mcp/budgets.ts';
import { parseArgs } from '../src/mcp/tool.ts';
import { reviewWorktree } from '../src/mcp/tools/review-worktree.ts';
import { taskBrief } from '../src/mcp/tools/task-brief.ts';
import { readHandoffs } from '../src/project/worktrees.ts';
import { closeStageDb, dbPath, openStageDb } from '../src/stages/db.ts';
import { PRICE, saveSession, sh, type WorktreeRepo, worktreeRepo, write } from './helpers/worktree-repo.ts';

createRequire(import.meta.url)('./helpers/user-dir.cjs');
const HOUR = 3600_000;

// A tool as an agent in `root` calls it: arguments checked, the answer checked against its
// schema and budget.
async function ask(repo: WorktreeRepo, root: string, tool: any, args: object, client = 'Grok'): Promise<any> {
  const yamori = await openYamori({ root, source: 'mcp', home: path.join(repo.base, 'home') });
  try {
    await yamori.project.scan();
    const context = { yamori, root, client: () => client, now: () => new Date() };
    const text = compact(await tool.run(context, parseArgs(tool.input, args)));
    const budget = tool === taskBrief ? BUDGETS.taskBrief : BUDGETS.reviewWorktree;
    assert.ok(tokens(text) <= budget, `${tool.name} answered ${tokens(text)} tokens`);
    const value = JSON.parse(text);
    tool.output.parse(value);
    return value;
  } finally {
    await yamori.close();
  }
}

test('task_brief: where the task is on the map, its stage, earlier sessions, and who else changes it; logged', async () => {
  const repo = worktreeRepo();
  try {
    saveSession(repo.root, {
      id: 'old',
      cwd: repo.root,
      at: Date.now() - 48 * HOUR,
      events: [
        { kind: 'prompt', text: 'Round the discount' },
        { kind: 'edit', file: 'src/price.ts', hunks: [] },
        { kind: 'run', cmd: 'npm test', exit: 1, isTest: true },
      ],
    });
    const brief = await ask(repo, repo.root, taskBrief, {
      task: 'change withDiscount for students',
      worktree: 'students',
    });
    assert.equal(brief.worktree, 'students (feat/students)');
    assert.deepEqual(brief.scope.stages, ['Shop › Work out the price']);
    assert.ok(brief.scope.files.includes('src/price.ts'));
    assert.match(brief.code[0], /^src\/price\.ts:8-11 · withDiscount · Shop › Work out the price/);
    assert.equal(brief.stages[0].id, 'pricing');
    assert.match(brief.stages[0].steps.join('\n'), /withDiscount: Takes 10% off a full year/);
    assert.deepEqual(
      brief.past.map((one: any) => [one.agent, one.asked, one.failed]),
      [['Claude Code', 'Round the discount', ['npm test (exit 1)']]],
    );
    assert.deepEqual(brief.alsoChanging, ['shop-cheaper (feat/cheaper): src/price.ts']);
    // The code in scope and the other worktree's change come with it, whole.
    assert.equal(
      brief.source.find((one: any) => one.file === 'src/price.ts').code,
      fs.readFileSync(path.join(repo.students, 'src', 'price.ts'), 'utf8').trimEnd(),
      'as the worker has it',
    );
    assert.equal(brief.theirChanges[0].worktree, 'shop-cheaper (feat/cheaper)');
    assert.match(brief.theirChanges[0].diff, /^@@ .* @@\n[\s\S]*\+ {2}if \(months >= 12\) return amount \* 0\.8;/);
    const [logged] = readHandoffs(repo.students);
    assert.deepEqual(
      [logged?.kind, logged?.id, logged?.by, logged?.from, logged?.worktree, logged?.path],
      ['task_brief', brief.id, 'Grok', 'shop', 'students', repo.students],
    );
    assert.deepEqual(logged?.stages, ['shop/pricing']);
  } finally {
    repo.done();
  }
});

test('task_brief: a plain sentence still finds the code; the scope is called a guess, and nobody left it', async () => {
  const repo = worktreeRepo();
  try {
    const brief = await ask(repo, repo.root, taskBrief, {
      task: 'Customers who study at a university should get 15 percent off whatever months they buy: withDiscount() decides it',
      worktree: 'students',
    });
    assert.ok(brief.scope.files.includes('src/price.ts'), brief.scope.files.join());
    assert.match(brief.scopeIs, /^Found from the words of the task, not given/);
    assert.ok(brief.source.some((one: any) => one.file === 'src/price.ts'));
    assert.equal(readHandoffs(repo.students)[0]?.guessed, true);
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'students' });
    assert.equal(review.outsideBrief, undefined, 'a guessed scope is not one to leave');
  } finally {
    repo.done();
  }
});

test('task_brief: named files are the whole scope, in any form of path; a worktree that is not there yet is kept by name', async () => {
  const repo = worktreeRepo();
  try {
    const files = [path.join(repo.cheaper, 'src', 'mail.ts'), './test'];
    const brief = await ask(repo, repo.students, taskBrief, { task: 'Mail in French', worktree: 'feat/french', files });
    assert.deepEqual(brief.scope.files, ['src/mail.ts', 'test/']);
    assert.equal(brief.worktree, 'feat/french');
    assert.deepEqual(readHandoffs(repo.root)[0]?.stages, []);
    const french = path.join(repo.base, 'shop-french');
    sh(repo.root, 'worktree', 'add', '-q', '-b', 'feat/french', french);
    write(french, 'src/mail.ts', 'export const sendReceipt = 1;\n');
    write(french, 'src/plans.ts', 'export const loadPlan = 1;\n');
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'shop-french' });
    assert.equal(review.brief.id, brief.id, 'found again by its branch');
    assert.deepEqual(review.outsideBrief, ['src/plans.ts']);
    await assert.rejects(ask(repo, repo.root, taskBrief, { task: 'x', files: ['/etc/hosts'] }), /outside this repo/);
  } finally {
    repo.done();
  }
});

test('review_worktree: functions by stage, drift from the brief, overlaps, and what its sessions show', async () => {
  const repo = worktreeRepo();
  try {
    await ask(repo, repo.root, taskBrief, { task: 'Student price', worktree: 'students', files: ['src/price.ts'] });
    saveSession(repo.root, {
      id: 'work',
      cwd: repo.students,
      at: Date.now() - HOUR,
      events: [
        { kind: 'prompt', text: 'Student price' },
        { kind: 'run', cmd: 'npm test', exit: 0, isTest: true },
        { kind: 'run', cmd: 'npx tsc --noEmit', exit: 2, outputTail: 'error TS2322' },
        { kind: 'edit', file: 'src/price.ts', hunks: [] },
      ],
    });
    const before = sh(repo.students, 'status', '--porcelain');
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'students' });
    assert.equal(sh(repo.students, 'status', '--porcelain'), before, 'nothing in the worktree changes');
    assert.deepEqual(
      [review.worktree, review.base, review.commits, review.uncommitted],
      ['students (feat/students)', 'main', 0, 2],
    );
    assert.match(review.brief.task, /Student price/);
    assert.deepEqual(review.changed, [
      'src/price.ts:8-11 withDiscount (changed) · Shop › Work out the price · Takes 10% off a full year',
      'src/students.ts:1-3 isStudent (new)',
    ]);
    assert.deepEqual(review.outsideBrief, ['src/students.ts']);
    assert.deepEqual(review.overlaps, ['src/price.ts · also shop-cheaper (feat/cheaper)']);
    // Git's own answer on merging, which no checkout can see from inside.
    assert.deepEqual(review.merging, ['does not merge with shop-cheaper (feat/cheaper): src/price.ts']);
    assert.equal(review.plan, undefined, 'its agent keeps no task list');
    assert.deepEqual(
      review.diff.map((one: any) => one.file),
      ['src/price.ts', 'src/students.ts'],
    );
    assert.match(review.diff[1].diff, /^\+export function isStudent/, 'a file git does not track yet, whole');
    const [session] = review.sessions;
    assert.equal(session.agent, 'Claude Code');
    assert.equal(session.tests, 'last run passed: npm test; edited after it');
    assert.deepEqual(session.failed, ['npx tsc --noEmit (exit 2)']);
    const last = readHandoffs(repo.root).at(-1);
    assert.deepEqual(
      [last?.kind, last?.found, last?.brief],
      ['review_worktree', { changed: 2, overlaps: 1, drift: 1 }, review.brief.id],
    );
  } finally {
    repo.done();
  }
});

test('review_worktree: from inside a worktree it is that one; committed work, no brief, no session, and unknown names say so', async () => {
  const repo = worktreeRepo();
  try {
    const review = await ask(repo, repo.cheaper, reviewWorktree, {}, 'Claude Code');
    assert.deepEqual([review.worktree, review.commits, review.uncommitted], ['shop-cheaper (feat/cheaper)', 1, 0]);
    assert.equal(review.brief, undefined);
    assert.equal(review.outsideBrief, undefined);
    assert.equal(review.note, 'No task_brief on record for this worktree. No agent session on record for it.');
    await assert.rejects(ask(repo, repo.root, reviewWorktree, { worktree: 'nope' }), /No single worktree "nope"/);
    await assert.rejects(
      ask(repo, repo.root, reviewWorktree, { worktree: 'students', base: '--help' }),
      /base is a branch/,
    );
    await assert.rejects(
      ask(repo, repo.root, reviewWorktree, { worktree: 'students', base: 'nowhere' }),
      /No commit in common/,
    );
  } finally {
    repo.done();
  }
});

test('recorded stage changes come as summaries only, for the stages it touches', async () => {
  const repo = worktreeRepo();
  try {
    const db: any = openStageDb(dbPath(repo.root), { source: 'cli' });
    const add = (stage: string, summary: string) =>
      db.db
        .prepare(
          "INSERT INTO changes (workflow_id, stage_id, at, summary, status) VALUES ('shop', ?, ?, ?, 'approved')",
        )
        .run(stage, new Date().toISOString(), summary);
    add('pricing', 'A full year now costs 10% less');
    add('receipt', 'Receipts name the plan');
    closeStageDb(dbPath(repo.root));
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'students' });
    assert.deepEqual(review.recorded, ['Shop › Work out the price: A full year now costs 10% less']);
  } finally {
    repo.done();
  }
});

test('both stay within 1,500 tokens on a big change, saying how much is left out', async () => {
  const repo = worktreeRepo();
  try {
    for (let n = 0; n < 90; n++) {
      const text = Array.from(
        { length: 4 },
        (_, k) => `export function handler${n}_${k}(input) {\n  return input + ${k};\n}\n`,
      ).join('');
      write(repo.students, `src/generated/part-${n}/handlers.ts`, text);
      write(repo.cheaper, `src/generated/part-${n}/handlers.ts`, `${text}// other\n`);
    }
    write(repo.students, 'src/price.ts', PRICE.replace('0.9', '0.5'));
    await ask(repo, repo.root, taskBrief, { task: 'Only the price', worktree: 'students', files: ['src/price.ts'] });
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'students' });
    assert.match(review.changed[0], /withDiscount/, 'what is on the map comes first');
    assert.match(review.changed.at(-1), /^\+\d+ more$/);
    assert.equal(review.diff, undefined, 'a diff that does not fit whole is left out');
    assert.match(review.overlaps.at(-1), /^\+\d+ more$/);
    assert.match(review.outsideBrief.at(-1), /^\+\d+ more$/);
    const brief = await ask(repo, repo.root, taskBrief, {
      task: 'Generated handlers',
      files: ['src/generated/', 'src/price.ts', 'src/mail.ts'],
    });
    assert.match(brief.alsoChanging.join('\n'), /shop-cheaper .*\+\d+ more/);
  } finally {
    repo.done();
  }
});

test('no map and no sessions: the git facts alone', async () => {
  const repo = worktreeRepo();
  try {
    closeStageDb(dbPath(repo.root));
    fs.rmSync(path.join(repo.root, '.yamori'), { recursive: true, force: true });
    const brief = await ask(repo, repo.root, taskBrief, { task: 'withDiscount' });
    assert.ok(brief.scope.files.includes('src/price.ts'));
    assert.equal(brief.scope.stages, undefined);
    const review = await ask(repo, repo.root, reviewWorktree, { worktree: 'students' });
    assert.match(review.changed[0], /^src\/price\.ts:8-11 withDiscount \(changed\)$/);
  } finally {
    repo.done();
  }
});
