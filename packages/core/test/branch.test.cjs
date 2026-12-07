'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const project = require('../src/project/graph.cjs');
const { listRefs, branchChanges, currentBranch, prChoices, NOT_COMMITTED } = require('../src/stages/branch.ts');

const gitOk = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skip = !gitOk && 'git is not installed';

function repo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-branch-')));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=Dev One', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'app.py'), ['class Shop:', '    def total(self, items):', '        return sum(items)', '', '    def tax(self, amount):', '        return amount * 0.2', '', 'def main():', '    return Shop().total([1, 2])', ''].join('\n'));
  git('add', '.'); git('commit', '-qm', 'Start the shop');
  return { root, git, cleanup: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

test('a branch against main: its commits, new and edited functions with the commits behind them; a class edited only in its methods is not itself marked', { skip }, async () => {
  const { root, git, cleanup } = repo();
  try {
    git('checkout', '-qb', 'feature/discount');
    const app = fs.readFileSync(path.join(root, 'app.py'), 'utf8').replace('        return amount * 0.2', '        return round(amount * 0.2, 2)');
    fs.writeFileSync(path.join(root, 'app.py'), `${app}\ndef discount(total, percent):\n    return total * (1 - percent / 100)\n`);
    git('add', '.'); git('commit', '-qm', 'Round tax and add a discount', '-m', 'Tax is rounded to cents; discount takes a percent.');
    fs.writeFileSync(path.join(root, 'coupons.py'), 'def apply(code):\n    return code.upper()\n');
    git('add', '.'); git('commit', '-qm', 'Add coupons');
    fs.mkdirSync(path.join(root, '.yamori', 'notes'), { recursive: true }); fs.writeFileSync(path.join(root, '.yamori', 'notes', 'x.md'), 'note');
    git('checkout', '-q', 'main');
    const indexer = new project.Indexer();
    const changes = await branchChanges(root, { ref: 'feature/discount', base: 'main', indexer, current: await currentBranch(root) });
    assert.equal(changes.working, false, 'not checked out: read from the branch');
    assert.deepEqual(changes.commits.map(commit => commit.subject), ['Add coupons', 'Round tax and add a discount']);
    assert.match(changes.commits[1].body, /rounded to cents/);
    const file = name => changes.files.find(item => item.path === name);
    assert.deepEqual(changes.files.map(item => item.path).sort(), ['app.py', 'coupons.py'], "Yamori's own folder is not the project's code");
    const defs = Object.fromEntries(file('app.py').defs.map(def => [def.name, def]));
    assert.equal(defs.discount.state, 'new'); assert.equal(defs.tax.state, 'changed');
    assert.equal(defs.Shop, undefined, 'the class changed only inside a method');
    assert.equal(defs.total, undefined, 'an untouched method is not marked');
    const short = subject => changes.commits.find(commit => commit.subject === subject).short;
    assert.deepEqual(defs.tax.commits, [short('Round tax and add a discount')]);
    assert.equal(file('coupons.py').status, 'A');
    assert.deepEqual(file('coupons.py').defs.map(def => [def.name, def.state, def.commits[0]]), [['apply', 'new', short('Add coupons')]]);
    // Checked out: what is not committed yet counts too.
    git('checkout', '-q', 'feature/discount');
    fs.appendFileSync(path.join(root, 'coupons.py'), '\ndef expire(code):\n    return None\n');
    const live = await branchChanges(root, { ref: 'feature/discount', base: 'main', indexer, current: await currentBranch(root) });
    assert.equal(live.working, true);
    const expire = live.files.find(item => item.path === 'coupons.py').defs.find(def => def.name === 'expire');
    assert.deepEqual([expire.state, expire.commits], ['new', [NOT_COMMITTED]]);
    // The menu: branches, the one checked out, and the base.
    const refs = await listRefs(root);
    assert.equal(refs.current, 'feature/discount'); assert.equal(refs.base, 'main');
    assert.deepEqual(refs.refs.filter(ref => ref.kind === 'local').map(ref => ref.name).sort(), ['feature/discount', 'main']);
    // Each with its tip and the commits it has that the base lacks (and the other way round).
    const of = (list, name) => list.refs.find(ref => ref.name === name);
    assert.match(of(refs, 'feature/discount').sha, /^[0-9a-f]{40}$/);
    assert.deepEqual([of(refs, 'feature/discount').ahead, of(refs, 'feature/discount').behind], [2, 0]);
    assert.deepEqual([of(refs, 'main').ahead, of(refs, 'main').behind], [0, 0]);
    const against = await listRefs(root, { against: 'feature/discount' });
    assert.equal(against.against, 'feature/discount');
    assert.deepEqual([of(against, 'main').ahead, of(against, 'main').behind], [0, 2], 'counted against the base you chose');
    assert.equal((await listRefs(root, { against: '--all' })).against, undefined, 'not a branch name: the default base');
    // The base moves on: the comparison says by how much.
    assert.equal(changes.behind, 0);
    git('checkout', '-q', '--', 'coupons.py');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(root, 'notes.py'), 'def note():\n    return 1\n');
    git('add', '.'); git('commit', '-qm', 'A note on main');
    assert.equal((await branchChanges(root, { ref: 'feature/discount', base: 'main', indexer, current: await currentBranch(root) })).behind, 1);
    await assert.rejects(branchChanges(root, { ref: '--output=x', base: 'main', indexer }), /Pick a branch/);
  } finally { cleanup(); }
});

test('pull requests carry the branch they merge into: a stacked one its parent (the remote copy first, as GitHub compares), one not fetched says so', () => {
  const names = new Set(['feat/search', 'feat/filters', 'origin/feat/filters', 'origin/main', 'main', 'origin/feat/export']);
  const [stacked, plain, gone, remoteOnly] = prChoices([
    { number: 21, title: 'Search', headRefName: 'feat/search', baseRefName: 'feat/filters', author: { login: 'dev' } },
    { number: 20, title: 'Filters', headRefName: 'feat/filters', baseRefName: 'main' },
    { number: 9, title: 'Gone', headRefName: 'feat/export', baseRefName: 'feat/deleted' },
    { number: 4, title: 'Not here', headRefName: 'feat/elsewhere', baseRefName: 'main' }], names);
  assert.deepEqual([stacked.name, stacked.kind, stacked.pr.base, stacked.pr.baseName, stacked.pr.author], ['feat/search', 'pr', 'origin/feat/filters', 'feat/filters', 'dev']);
  assert.equal(plain.pr.base, 'origin/main');
  assert.deepEqual([gone.name, gone.pr.base, gone.pr.baseName], ['origin/feat/export', undefined, 'feat/deleted'], 'its base is not here: the map says so and uses the default');
  assert.equal(remoteOnly.pr.fetched, false);
  assert.deepEqual(prChoices(null, names), []);
});
