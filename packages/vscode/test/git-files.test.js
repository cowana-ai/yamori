// What the map asks git for (src/project/git-files.js), against a real repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readBlob, isAncestor } = require('../src/project/git-files');

test('a file at a commit, and whether one commit is behind another; a ref that is not one is never passed to git', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-git-files-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  git('init', '-q');
  await fs.writeFile(path.join(root, 'a.py'), 'x = 1\n');
  await fs.writeFile(path.join(root, 'logo.bin'), Buffer.from([0, 1, 2]));
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD');
  await fs.writeFile(path.join(root, 'a.py'), 'x = 2\n');
  git('commit', '-q', '-am', 'two');
  const second = git('rev-parse', 'HEAD');

  assert.equal(await readBlob(root, first, 'a.py'), 'x = 1\n');
  assert.equal(await readBlob(root, second, 'a.py'), 'x = 2\n');
  assert.equal(await readBlob(root, first, 'gone.py'), undefined);
  await assert.rejects(readBlob(root, first, 'logo.bin'), /Only regular UTF-8 text files/);

  assert.equal(await isAncestor(root, first, second), true);
  assert.equal(await isAncestor(root, second, first), false);
  assert.equal(await isAncestor(root, '--all', second), false);
  assert.equal(await isAncestor(root, undefined, second), false);
});
