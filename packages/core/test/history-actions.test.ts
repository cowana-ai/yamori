// Yamori history's Accept, Reject (and its undo) and Redo from here (src/history/capture.ts),
// on throwaway Ledgerly repos: Accept and Redo leave the user's tree, index, HEAD, branch and
// refs as they were; Reject puts back only the session's paths, skips one the user changed
// after the agent, and can be undone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { History } from '../src/history/capture.ts';

const ENV = (() => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
})();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
const read = (root: string, file: string) =>
  fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : undefined;
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const START = {
  'src/billing/plans.ts': "export const YEARLY = ['pro', 'team'];\n",
  'src/checkout/checkout.ts': "export const period = 'monthly';\n",
  'src/refunds/refund.ts': 'export const months = 1;\n',
  '.gitignore': '.env\n',
};
function world({ gitRepo = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-actions-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  write(root, START);
  if (gitRepo) {
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'start');
  }
  return { dir, root, home: path.join(dir, 'home') };
}
function fingerprint(root: string) {
  const index = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(root, '.git', 'index')))
    .digest('hex');
  const mtimes: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else mtimes.push(`${path.relative(root, full)} ${fs.lstatSync(full).mtimeMs}`);
    }
  };
  walk(root);
  return {
    head: git(root, 'rev-parse', 'HEAD').trim(),
    branch: git(root, 'symbolic-ref', '-q', 'HEAD').trim(),
    index,
    status: execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
      cwd: root,
      env: { ...ENV, GIT_OPTIONAL_LOCKS: '0' },
      encoding: 'utf8',
    }),
    refs: git(root, 'for-each-ref', '--format=%(refname) %(objectname)')
      .split('\n')
      .filter((line) => !line.startsWith('refs/yamori/'))
      .join('\n'),
    mtimes,
  };
}

// A session: before, then the agent changes pricing and checkout, adds a file and deletes one.
async function session(root: string, home: string) {
  const history = new History(root, { home });
  const before = await history.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  write(root, {
    'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n",
    'src/checkout/checkout.ts': "export const period = 'yearly';\n",
    'src/billing/yearly.ts': 'export const DISCOUNT = 0.2;\n',
  });
  fs.rmSync(path.join(root, 'src/refunds/refund.ts'));
  const after = await history.snapshot({ agent: 'claude', session: 'c1' });
  return { history, before, after };
}

test("Accept pins the snapshot as the new review baseline; the user's tree, index, HEAD, branch and refs stay as they were", async () => {
  const { root, home } = world();
  const { history, before, after } = await session(root, home);
  const was = fingerprint(root);
  await history.accept({ agent: 'claude', session: 'c1', commit: after.commit });
  assert.deepEqual(fingerprint(root), was);
  assert.equal(
    execFileSync('git', ['--git-dir', history.shadow, 'rev-parse', 'refs/yamori/accepted/claude-c1'], {
      env: ENV,
      encoding: 'utf8',
    }).trim(),
    after.commit,
  );
  assert.equal(
    execFileSync('git', ['--git-dir', history.shadow, 'rev-parse', `refs/yamori/pins/${after.commit}`], {
      env: ENV,
      encoding: 'utf8',
    }).trim(),
    after.commit,
  );
  // The review now starts at the accepted snapshot.
  assert.deepEqual(
    (await history.chain('claude', 'c1')).map((s) => s.commit),
    [after.commit],
  );
  write(root, { 'src/billing/plans.ts': "export const YEARLY = ['pro'];\n" });
  const later = await history.snapshot({ agent: 'claude', session: 'c1' });
  assert.deepEqual(
    (await history.chain('claude', 'c1')).map((s) => s.commit),
    [after.commit, later.commit],
  );
  assert.ok(!(await history.chain('claude', 'c1')).some((s) => s.commit === before.commit));
  await assert.rejects(history.accept({ agent: 'claude', session: 'c1', commit: 'f'.repeat(40) }));
});

test("Reject puts back only the session's paths in the working tree, skips one changed after the agent, and can be undone", async () => {
  const { root, home } = world();
  const { history } = await session(root, home);
  // After the agent's last snapshot, the person edits checkout and an unrelated file.
  write(root, { 'src/checkout/checkout.ts': "export const period = 'quarterly';\n", 'notes.txt': 'mine\n' });
  const indexBefore = fs.readFileSync(path.join(root, '.git', 'index'));
  const head = git(root, 'rev-parse', 'HEAD');
  const result = await history.reject({ agent: 'claude', session: 'c1' });
  assert.deepEqual(result.restored.sort(), ['src/billing/plans.ts', 'src/billing/yearly.ts', 'src/refunds/refund.ts']);
  assert.deepEqual(result.skipped, ['src/checkout/checkout.ts']);
  assert.equal(read(root, 'src/billing/plans.ts'), START['src/billing/plans.ts']);
  assert.equal(read(root, 'src/refunds/refund.ts'), START['src/refunds/refund.ts'], 'a deleted file comes back');
  assert.equal(read(root, 'src/billing/yearly.ts'), undefined, 'an added file goes');
  assert.equal(
    read(root, 'src/checkout/checkout.ts'),
    "export const period = 'quarterly';\n",
    "the person's later edit is kept",
  );
  assert.equal(read(root, 'notes.txt'), 'mine\n');
  assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), indexBefore, 'the index is never touched');
  assert.equal(git(root, 'rev-parse', 'HEAD'), head);
  assert.match(result.undo, /^[0-9a-f]{40}$/);
  assert.equal(
    execFileSync('git', ['--git-dir', history.shadow, 'rev-parse', 'refs/yamori/rejected/claude-c1'], {
      env: ENV,
      encoding: 'utf8',
    }).trim(),
    result.undo,
  );
  // Undo: back to how it was just before the reject.
  write(root, { 'src/refunds/refund.ts': 'export const months = 2;\n' });
  const undone = await history.undoReject(result);
  assert.deepEqual(undone.skipped, ['src/refunds/refund.ts'], 'changed again since the reject: kept');
  assert.equal(read(root, 'src/billing/plans.ts'), "export const YEARLY = ['pro', 'team', 'starter'];\n");
  assert.equal(read(root, 'src/billing/yearly.ts'), 'export const DISCOUNT = 0.2;\n');
  assert.equal(read(root, 'src/refunds/refund.ts'), 'export const months = 2;\n');
  assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), indexBefore);
});

test("Redo from here: a detached copy at the snapshot with .worktreeinclude files; the user's tree is untouched; a non-git folder works too", async () => {
  const { root, home, dir } = world();
  write(root, { '.env': 'STRIPE_KEY=sk_test_x\n', '.worktreeinclude': '.env\n' });
  const { history, before } = await session(root, home);
  const was = fingerprint(root);
  const copy = await history.redo({ commit: before.commit, slug: 'claude-before' });
  // The copy is checked out as the user's git checks files out (on Windows, with CRLF).
  const text = (folder: string, file: string) => read(folder, file)?.replace(/\r\n/g, '\n');
  assert.deepEqual(fingerprint(root), was, "HEAD, index, status, branch, file times and the user's refs");
  assert.equal(copy.path, path.join(home, 'worktrees', history.id, 'claude-before'));
  assert.equal(text(copy.path, 'src/billing/plans.ts'), START['src/billing/plans.ts'], 'the copy is the snapshot');
  assert.equal(text(copy.path, 'src/refunds/refund.ts'), START['src/refunds/refund.ts']);
  assert.deepEqual(copy.copied, ['.env']);
  assert.equal(read(copy.path, '.env'), 'STRIPE_KEY=sk_test_x\n');
  assert.equal(git(copy.path, 'rev-parse', 'HEAD').trim(), before.commit, 'detached at the snapshot');
  assert.throws(() => git(copy.path, 'symbolic-ref', '-q', 'HEAD'));
  assert.match(git(root, 'for-each-ref', '--format=%(refname)', 'refs/yamori/'), /^refs\/yamori\/tmp\/claude-before$/m);
  // git lists Windows paths with forward slashes, and may spell the temp folder out in full
  // (RUNNER~1): the copy's place under Yamori's home is what is compared.
  const slashes = (text: string) => text.replaceAll('\\', '/');
  assert.ok(slashes(git(root, 'worktree', 'list')).includes(slashes(path.relative(home, copy.path))));
  await assert.rejects(history.redo({ commit: before.commit, slug: 'claude-before' }), /already/);
  // Outside git: the shadow repo holds the copy.
  const plain = world({ gitRepo: false });
  const other = await session(plain.root, plain.home);
  const loose = await other.history.redo({ commit: other.after.commit, slug: 'claude-final' });
  assert.equal(text(loose.path, 'src/billing/yearly.ts'), 'export const DISCOUNT = 0.2;\n');
  assert.ok(!fs.existsSync(path.join(plain.root, '.git')));
  assert.ok(dir);
});

test("the map's history requests: versions from the baseline; Reject, its undo, Redo and Accept answer with the view and a plain notice", async () => {
  const { historyRequest, shellQuote } = await import('../src/history/requests.ts');
  const { root, home } = world();
  const { history, before, after } = await session(root, home);
  const map = {
    steps: () => [],
    symbols: async () => [],
    dependents: () => [],
    partsOf: () => [],
    partName: (p: string) => p,
    stageName: (_p: string, s: string) => s,
  };
  const host = {
    history,
    sessions: () => [{ id: 'c1', agent: 'claude', title: 'Add a yearly plan' }],
    events: () => [],
    map: () => map,
  };
  const ask = (type: string, extra: object = {}) => historyRequest({ type, sessionId: 'c1', ...extra }, host);
  assert.equal(
    await historyRequest({ type: 'agentView/copy', sessionId: 'c1' }, host),
    undefined,
    'not a history request',
  );
  assert.deepEqual(
    (await ask('agentView/versions'))?.versions?.map((v) => v.commit),
    [before.commit],
    'no mapped step changed: only Before',
  );
  const rejected = await ask('agentView/reject');
  assert.equal(
    rejected?.notice,
    'Put back plans.ts, yearly.ts, checkout.ts and 1 more as they were before Claude Code changed them.',
  );
  assert.deepEqual(rejected?.rejected, { restored: 4, skipped: [] });
  assert.equal(read(root, 'src/billing/plans.ts'), START['src/billing/plans.ts']);
  const undone = await ask('agentView/undoReject');
  assert.equal(undone?.notice, 'plans.ts, yearly.ts, checkout.ts and 1 more are back as Claude Code left them.');
  assert.equal(undone?.rejected, undefined);
  assert.equal(read(root, 'src/billing/plans.ts'), "export const YEARLY = ['pro', 'team', 'starter'];\n");
  const redo = await ask('agentView/redo', { commit: before.commit, reply: "Redo this. Don't add Starter." });
  assert.match(
    redo?.notice ?? '',
    /^A copy at [0-9a-f]{7} is in .+worktrees.+\. Your folder is untouched\. In a terminal there, run: claude 'Redo this\. Don'\\''t add Starter\.' {2}This copy shares git hooks/,
  );
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  const accepted = await ask('agentView/historyAccept');
  assert.match(
    accepted?.notice ?? '',
    /^You accepted Claude Code's work as of [0-9a-f]{7}\. Changes after it will show here\.$/,
  );
  assert.deepEqual(
    (await history.chain('claude', 'c1')).map((s) => s.commit),
    [after.commit],
  );
  assert.equal(accepted?.accepted, after.commit.slice(0, 7));
  // One file put back: "it", not "they".
  fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), "export const YEARLY = ['pro'];\n");
  await history.snapshot({ agent: 'claude', session: 'c1' });
  assert.equal((await ask('agentView/reject'))?.notice, 'Put back plans.ts as it was before Claude Code changed it.');
  assert.equal(
    (await historyRequest({ type: 'agentView/versions', sessionId: 'nobody' }, host))?.error,
    'Yamori history has no snapshots of this session.',
  );
});
