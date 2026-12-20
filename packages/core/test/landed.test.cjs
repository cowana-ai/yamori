'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { createRun } = require('../src/stages/budget.ts');
const stages = require('../src/stages/generate.ts');
const mapApi = require('../src/stages/map-api.ts');
const review = require('../src/stages/review.ts');
const { readLog, commitsWords, commitsTouching, settleChanges } = require('../src/stages/landed.ts');

const gitOk = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skip = !available() && 'node:sqlite is not available in this runtime';
const FIXTURE = path.join(__dirname, 'fixtures', 'agent-repo');
const STAGES = { stages: [
  { id: 'plan', name: 'Plan', gist: 'Turn the goal into steps.', input: 'user goal', output: 'steps', steps: [{ file: 'agent/planner.py', symbol: 'plan' }] },
  { id: 'act', name: 'Act', gist: 'Run each step.', input: 'steps', output: 'results', steps: [{ file: 'agent/actor.py', symbol: 'act' }, { file: 'agent/actor.py', symbol: 'run_step' }] }] };

async function mapped() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-landed-')), root = path.join(temp, 'repo');
  fs.cpSync(FIXTURE, root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const db = openStageDb(dbPath(root));
  await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: 'main.py', entrySymbol: 'run_agent', request: async () => ({ raw: JSON.stringify(STAGES), usage: { input: 1, output: 1 } }), run: createRun(db), provider: 'claude', model: 'm' });
  return { root, db, graph, cleanup() { closeStageDb(dbPath(root)); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } };
}

test('who made the commits, and the pull requests named in merges or squashed subjects', () => {
  const commits = readLog('Dana Reyes\tAdd retries\nSam Ortiz\tFix the parser (#14)\nDana Reyes\tTidy\n', 'Merge pull request #12 from someone/branch\n', 'aaa', 'bbb');
  assert.equal(commits.count, 3);
  assert.deepEqual(commits.authors, [{ name: 'Dana Reyes', count: 2 }, { name: 'Sam Ortiz', count: 1 }]);
  assert.deepEqual(commits.merges, ['#12', '#14']);
  assert.equal(commitsWords(commits), 'Came in with 3 commits by Dana Reyes 2, Sam Ortiz 1 · #12, #14.');
  assert.equal(commitsWords(readLog('Dana Reyes\tOne\n', '', 'a', 'b')), 'Came in with 1 commit by Dana Reyes.');
  const many = readLog(['A\tx', 'B\tx', 'C\tx', 'D\tx', 'E\tx'].join('\n'), '', 'a', 'b');
  assert.equal(commitsWords(many), 'Came in with 5 commits by A 1, B 1, C 1 and 2 more.');
  assert.equal(commitsWords(undefined), 'Came in with commits.');
});

test('commits that touched some files between two commits, with a merged branch', { skip: !gitOk && 'git is not installed' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-landed-git-')));
  const git = (name, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=' + name, '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('Dev One', 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'a.py'), 'one\n'); fs.writeFileSync(path.join(root, 'b.py'), 'one\n');
    git('Dev One', 'add', '.'); git('Dev One', 'commit', '-q', '-m', 'start');
    const base = git('Dev One', 'rev-parse', 'HEAD');
    git('Dev One', 'checkout', '-q', '-b', 'topic');
    fs.writeFileSync(path.join(root, 'a.py'), 'two\n'); git('Dev Two', 'commit', '-q', '-am', 'Change a');
    fs.writeFileSync(path.join(root, 'b.py'), 'two\n'); git('Dev Two', 'commit', '-q', '-am', 'Change b');
    git('Dev One', 'checkout', '-q', 'main');
    git('Dev One', 'merge', '-q', '--no-ff', 'topic', '-m', 'Merge pull request #7 from dev/topic');
    const head = git('Dev One', 'rev-parse', 'HEAD');
    const commits = await commitsTouching(root, base, head, ['a.py']);
    assert.equal(commits.count, 1, 'only the commit that touched a.py');
    assert.deepEqual(commits.authors, [{ name: 'Dev Two', count: 1 }]);
    assert.deepEqual(commits.merges, ['#7'], 'the merge that brought a.py in');
    assert.equal((await commitsTouching(root, head, head, ['a.py'])).count, 0, 'nothing between a commit and itself');
    assert.equal(await commitsTouching(root, 'not-a-commit', head, ['a.py']), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('settling: committed code that came in with commits lands; edits committed later are approved; uncommitted ones stay', { skip }, async () => {
  const ctx = await mapped();
  try {
    const { db } = ctx, part = 'run-agent', file = 'agent/planner.py', other = 'agent/actor.py';
    const add = (summary, extra = {}) => db.addChange({ workflow_id: part, stage_id: 'plan', summary, base_sha: 'base000', head_sha: 'head111', detail: { files: [file], steps: [{ file, symbol: 'plan', before: 'old', after: 'new' }] }, ...extra });
    const pulled = add('Plans in two passes');
    const later = add('Retries a step', { head_sha: 'mid0000' });
    const dirty = add('Logs each step', { stage_id: 'act', detail: { files: [other], steps: [] } });
    const noBase = add('No baseline', { base_sha: null });
    const elsewhere = add('Another branch', { head_sha: 'other99' });
    const disk = { [file]: 'def plan():\n  return 2\n', [other]: 'edited, not committed' };
    const at = { head111: { [file]: 'def plan():\r\n  return 2\r\n', [other]: 'committed' }, mid0000: { [file]: 'def plan():\n  return 1\n' } };
    const asked = [];
    const result = await settleChanges({ db, head: 'head111',
      readNow: async rel => disk[rel], readAt: async (sha, rel) => at[sha]?.[rel],
      isAncestor: async (older, newer) => older === 'mid0000' && newer === 'head111',
      commitsOf: async (from, to, files) => { asked.push([from, to, files]); return readLog('Dana Reyes\tPlan in passes\n', '', from, to); } });
    assert.deepEqual(result.landed.map(item => item.change.id), [pulled], 'committed when recorded, line endings aside');
    assert.equal(result.landed[0].commits.authors[0].name, 'Dana Reyes');
    assert.deepEqual(asked[0], ['base000', 'head111', [file]]);
    assert.deepEqual(result.committed.map(change => change.id), [later], 'recorded before a commit that changed it again');
    const pendingNow = [dirty, noBase, elsewhere];
    for (const id of pendingNow) assert.ok(!result.landed.some(item => item.change.id === id) && !result.committed.some(change => change.id === id), 'stays pending: ' + db.change(id).summary);

    // Landing: out of the queue with who made it, counted apart, listed apart.
    const landed = review.land(db, pulled, result.landed[0].commits, { headSha: 'head111', why: commitsWords(result.landed[0].commits) });
    assert.equal(landed.status, 'landed');
    assert.equal(landed.why, 'Came in with 1 commit by Dana Reyes.');
    assert.equal(landed.detail.commits.count, 1);
    assert.equal(db.landedCount(part), 1);
    assert.equal(db.pendingCount(part), 4);
    const sys = mapApi.systemPayload(db, part);
    assert.equal(sys.parts[0].landed, 1);
    assert.equal(sys.stages.find(stage => stage.id === 'plan').landed, 1);
    assert.equal(sys.stages.find(stage => stage.id === 'plan').pending, 3, 'landed is not pending');
    const changes = mapApi.changesPayload(db, ctx.graph, part);
    assert.ok(!changes.items.some(item => item.id === pulled), 'not among the changes to decide');
    assert.deepEqual(changes.landed.map(item => [item.id, item.landed, item.why, item.commits.count]), [[pulled, true, 'Came in with 1 commit by Dana Reyes.', 1]]);
    assert.equal(review.land(db, pulled, result.landed[0].commits), undefined, 'only a pending change lands');

    // Seen: gone from the list; with nothing pending or landed, the part counts as reviewed.
    assert.equal(review.markSeen(db, part, 'act'), 0, 'another stage: nothing to mark');
    assert.equal(review.markSeen(db, part), 1);
    assert.equal(db.change(pulled).status, 'seen');
    assert.ok(db.change(pulled).decided_at);
    assert.equal(db.landedCount(part), 0);
    assert.equal(db.workflow(part).reviewed_at, null, 'still pending changes: not reviewed');
    assert.equal(review.whatChanged(db, part, { sinceReview: false }).changes.find(change => change.id === pulled).status, 'seen');
  } finally { ctx.cleanup(); }
});

test('landing the last pending change moves the part\'s baseline; marking it seen marks the part reviewed', { skip }, async () => {
  const ctx = await mapped();
  try {
    const { db } = ctx, part = 'run-agent', file = 'agent/planner.py';
    const id = db.addChange({ workflow_id: part, stage_id: 'plan', summary: 'Plans in two passes', base_sha: 'base000', head_sha: 'head111', detail: { files: [file], steps: [{ file, symbol: 'plan', before: 'old', after: 'new words' }] } });
    review.land(db, id, readLog('Dana Reyes\tx\n', '', 'base000', 'head111'), { headSha: 'head111' });
    assert.equal(db.workflow(part).base_sha, 'head111', 'the next change is read from here');
    assert.equal(db.snapshot(part, file, 'plan'), 'new words', 'the next comparison starts from its new words');
    assert.equal(review.markSeen(db), 1, 'every part');
    assert.ok(db.workflow(part).reviewed_at, 'nothing pending or landed: reviewed');
  } finally { ctx.cleanup(); }
});
