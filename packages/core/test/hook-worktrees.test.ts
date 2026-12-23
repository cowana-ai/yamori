// `yamori hook` in a repo with parallel worktrees (cli/hook-worktrees.ts): who else changes the
// file an agent reads or edits, what left the brief, and what every worktree does, each said once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { appendHandoff } from '../src/project/worktrees.ts';
import { PRICE, sh, type WorktreeRepo, worktreeRepo, write } from './helpers/worktree-repo.ts';

createRequire(import.meta.url)('./helpers/user-dir.cjs');
const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');

function agent(repo: WorktreeRepo, cwd: string, session: string) {
  return (tool: string, input: object, response: unknown = 'ok'): string => {
    const run = spawnSync(process.execPath, [BIN, 'hook'], {
      input: JSON.stringify({
        hook_event_name: 'PostToolUse',
        session_id: session,
        cwd,
        tool_name: tool,
        tool_input: input,
        tool_response: response,
      }),
      encoding: 'utf8',
      cwd,
      env: { ...process.env, YAMORI_HOME: path.join(repo.base, 'home') },
    });
    assert.equal(run.status, 0);
    assert.equal(run.stderr.replace(/^.*(ExperimentalWarning|--trace-warnings).*$/gm, '').trim(), '');
    return run.stdout.trim() ? String(JSON.parse(run.stdout).hookSpecificOutput.additionalContext) : '';
  };
}

test('a read of a file another worktree changes says who and how, once; an edit outside the brief says the scope', () => {
  const repo = worktreeRepo();
  try {
    appendHandoff(repo.root, {
      kind: 'task_brief',
      id: 'b-1',
      at: Date.now(),
      worktree: 'students',
      path: repo.students,
      task: 'Student price',
      files: ['src/price.ts'],
      stages: [],
    });
    const worker = agent(repo, repo.students, 'worker');
    const price = path.join(repo.students, 'src', 'price.ts');
    const read = worker('Read', { file_path: price });
    assert.match(
      read,
      /src\/price\.ts is also being changed in 1 other worktree, not in this checkout: shop-cheaper \(feat\/cheaper\)\./,
    );
    assert.match(read, /\+ {2}if \(months >= 12\) return amount \* 0\.8;/, 'their change itself');
    assert.doesNotMatch(worker('Read', { file_path: price }), /other worktree/, 'said once');
    const main = worker('Read', { file_path: path.join(repo.root, 'src', 'price.ts') });
    assert.match(main, /changed in 2 other worktrees/, 'the same file in the main checkout');
    assert.doesNotMatch(main, /amount \* 0\.8;/, 'a change already shown is only named');
    // Its own edit there does not merge with theirs: git's answer, said once.
    assert.match(
      worker('Edit', { file_path: price }),
      /^Yamori, on the other worktrees of this repo:\nGit cannot merge this change to src\/price\.ts with shop-cheaper \(feat\/cheaper\) as it stands: both rewrite the same lines\.$/,
    );
    assert.equal(worker('Edit', { file_path: price }), '', 'in the brief, and all of it said already');
    const mail = { file_path: path.join(repo.students, 'src', 'mail.ts') };
    assert.match(
      worker('Edit', mail),
      /src\/mail\.ts is outside this worktree's brief \(files in scope: src\/price\.ts\)/,
    );
    assert.equal(worker('Edit', mail), '');
    assert.equal(
      worker('Write', { file_path: path.join(repo.students, 'test', 'mail.test.ts') }),
      '',
      'tests are not drift',
    );
  } finally {
    repo.done();
  }
});

test('git worktree list says what each worktree changes; a merged change and a repo with one checkout say nothing', () => {
  const repo = worktreeRepo();
  try {
    const manager = agent(repo, repo.root, 'manager');
    const list = manager('Bash', { command: 'git worktree list && git status --short' });
    assert.match(
      list,
      /- students \(feat\/students\): 0 commits, 2 uncommitted; changes src\/price\.ts, src\/students\.ts/,
    );
    assert.match(list, /- shop-cheaper \(feat\/cheaper\): 1 commit; changes src\/price\.ts/);
    assert.match(list, /Changed in more than one: src\/price\.ts \(/);
    assert.equal(manager('Bash', { command: 'git worktree list' }), '', 'once a session');
    assert.equal(manager('Bash', { command: 'git status' }), '');
    assert.ok(list.length < 1700);

    // The other branch's commit is in this one: nothing to say about it.
    sh(repo.root, 'worktree', 'remove', '--force', repo.students);
    sh(repo.root, 'merge', '-q', 'feat/cheaper');
    fs.rmSync(path.join(repo.base, 'home', 'cache', 'hook-worktrees'), { recursive: true, force: true });
    const later = agent(repo, repo.root, 'later')('Read', { file_path: path.join(repo.root, 'src', 'price.ts') });
    assert.doesNotMatch(later, /other worktree/);

    sh(repo.root, 'worktree', 'remove', '--force', repo.cheaper);
    write(repo.root, 'src/new.ts', 'export const x = 1;\n');
    const alone = agent(repo, repo.root, 'alone');
    assert.equal(alone('Bash', { command: 'git worktree list' }), '');
    assert.equal(alone('Edit', { file_path: path.join(repo.root, 'src', 'new.ts') }), '');
  } finally {
    repo.done();
  }
});

test('with many worktrees the facts are read in the background: silent at first, then answered', async () => {
  const repo = worktreeRepo();
  try {
    for (let n = 0; n < 9; n++)
      sh(repo.root, 'worktree', 'add', '-q', '-b', `feat/idle-${n}`, path.join(repo.base, `idle-${n}`));
    const input = { file_path: path.join(repo.root, 'src', 'price.ts') };
    const first = agent(repo, repo.root, 'many')('Read', input);
    assert.doesNotMatch(first, /other worktree/, 'the agent does not wait');
    const folder = path.join(repo.base, 'home', 'cache', 'hook-worktrees');
    for (let tries = 0; tries < 200 && !fs.readdirSync(folder).some((name) => name.endsWith('.json')); tries++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(agent(repo, repo.root, 'many')('Read', input), /also being changed in 2 other worktrees/);
  } finally {
    repo.done();
  }
});

test('an edit that still merges with the other worktree says nothing of merging, until one no longer does', () => {
  const repo = worktreeRepo();
  try {
    const price = path.join(repo.students, 'src', 'price.ts');
    // Away from the line the other worktree changes: both change the file, and git can merge them.
    fs.writeFileSync(
      price,
      PRICE.replace(
        "import { loadPlan } from './plans';",
        "import { loadPlan } from './plans';\nimport { isStudent } from './students';",
      ),
    );
    const worker = agent(repo, repo.students, 'careful');
    const first = worker('Edit', { file_path: price });
    assert.match(first, /src\/price\.ts is also being changed in 1 other worktree/);
    assert.doesNotMatch(first, /cannot merge/);
    assert.equal(worker('Edit', { file_path: price }), '', 'still merges: nothing more to say');
    // Now it rewrites the same line as the other.
    fs.writeFileSync(price, PRICE.replace('0.9', '0.75'));
    assert.match(
      worker('Edit', { file_path: price }),
      /Git cannot merge this change to src\/price\.ts with shop-cheaper/,
    );
    assert.equal(worker('Edit', { file_path: price }), '', 'said once');
  } finally {
    repo.done();
  }
});
