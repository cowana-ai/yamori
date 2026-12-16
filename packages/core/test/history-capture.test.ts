// Yamori history's capture engine (src/history/capture.ts), on throwaway repos only (example
// data: a Ledgerly-like project). The user's repo must be byte-for-byte untouched by any
// number of snapshots; a crash between commit-tree and update-ref must leave nothing broken.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { History, refPart, repoId, ZERO } from '../src/history/capture.ts';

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
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-history-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
function write(root: string, files: Record<string, string | Buffer>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
function ledgerly(root: string) {
  write(root, {
    'src/billing/plans.ts':
      "export const YEARLY = ['pro', 'team'];\nexport function price(plan: string) {\n  return plan === 'team' ? 49 : 19;\n}\n",
    'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 30;\n',
    'README.md': '# Ledgerly\n',
    '.gitignore': 'node_modules/\n',
  });
}
function repo() {
  const dir = temp(),
    root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  ledgerly(root);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'start');
  return { dir, root, home: path.join(dir, 'home') };
}
// Everything about the user's repo that a capture must not change.
function fingerprint(root: string) {
  const gitDir = path.resolve(root, git(root, 'rev-parse', '--git-dir').trim());
  const common = path.resolve(root, git(root, 'rev-parse', '--git-common-dir').trim());
  const index = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(gitDir, 'index')))
    .digest('hex');
  const mtimes: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else mtimes.push(`${path.relative(root, full).split(path.sep).join('/')} ${fs.lstatSync(full).mtimeMs}`);
    }
  };
  walk(root);
  const status = execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
    cwd: root,
    env: { ...ENV, GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
  });
  const refs = execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)'], {
    cwd: root,
    env: ENV,
    encoding: 'utf8',
  });
  let branch = 'detached';
  try {
    branch = execFileSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: root, env: ENV, encoding: 'utf8' }).trim();
  } catch {
    /* Detached HEAD. */
  }
  const listing = fs.readdirSync(common).sort().join(',');
  return { head: git(root, 'rev-parse', 'HEAD').trim(), index, status, branch, refs, mtimes, listing };
}

test("(a) the user's HEAD, index bytes, status, branch, file times and refs are identical after 20 snapshots", async () => {
  const { root, home, dir } = repo();
  // A dirty tree, a staged change, untracked files and an ignored node_modules.
  write(root, {
    'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 7;\n',
    'src/refunds/refund.ts': 'export const refund = 0;\n',
  });
  write(root, { 'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n" });
  git(root, 'add', 'src/billing/plans.ts');
  write(root, {
    'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n// wip\n",
    'node_modules/left-pad/index.js': 'module.exports = 1;\n',
    'notes.txt': 'todo\n',
  });
  // A linked worktree on a detached HEAD.
  const wt = path.join(dir, 'ledgerly-wt');
  git(root, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
  write(wt, { 'src/invoices/invoice.ts': 'export const footer = "Thank you for your business";\n' });
  for (const project of [root, wt]) {
    const before = fingerprint(project),
      main = fingerprint(root);
    const history = new History(project, { home });
    for (let n = 0; n < 20; n++) {
      if (n % 5 === 4) write(project, { 'src/refunds/refund.ts': `export const refund = ${n};\n` });
      await history.snapshot({ agent: 'claude', session: 'c1', turn: n === 0 ? 0 : undefined });
    }
    // The edits above are the agent's, not Yamori's: put the one file back before comparing.
    const after = fingerprint(project);
    assert.equal(after.head, before.head, 'HEAD');
    assert.equal(after.index, before.index, '.git/index bytes');
    assert.equal(after.branch, before.branch, 'branch');
    assert.equal(after.refs, before.refs, "the user's refs");
    assert.equal(after.listing, before.listing, 'nothing new in .git');
    assert.deepEqual(
      after.mtimes.filter((line) => !line.startsWith('src/refunds/')),
      before.mtimes.filter((line) => !line.startsWith('src/refunds/')),
      'file times',
    );
    assert.equal(
      after.status
        .split('\n')
        .filter((line) => !line.includes('src/refunds/'))
        .join('\n'),
      before.status
        .split('\n')
        .filter((line) => !line.includes('src/refunds/'))
        .join('\n'),
      'status',
    );
    if (project === wt) assert.deepEqual(fingerprint(root), main, 'the main checkout too');
    assert.equal(history.journal().length, 20);
    const shadowRefs = execFileSync(
      'git',
      ['--git-dir', history.shadow, 'for-each-ref', '--format=%(refname)', 'refs/yamori/'],
      { env: ENV, encoding: 'utf8' },
    )
      .trim()
      .split('\n');
    assert.equal(shadowRefs.length, 21, '20 turns and the head');
  }
  // The snapshot holds the dirty tree as it is: the unstaged edit, the untracked file; not node_modules.
  const history = new History(root, { home });
  await history.open();
  const last = history
    .journal()
    .filter((entry) => !entry.ref.includes('wt'))
    .at(-1);
  const files = execFileSync('git', ['--git-dir', history.shadow, 'ls-tree', '-r', '--name-only', last!.commit], {
    env: ENV,
    encoding: 'utf8',
  });
  assert.match(files, /^notes\.txt$/m);
  assert.doesNotMatch(files, /node_modules/);
  assert.equal(
    execFileSync('git', ['--git-dir', history.shadow, 'show', `${last!.commit}:src/billing/plans.ts`], {
      env: ENV,
      encoding: 'utf8',
    }),
    "export const YEARLY = ['pro', 'team', 'starter'];\n// wip\n",
  );
});

test('(b) edits made outside any edit tool (a shell command) are captured', async () => {
  const { root, home } = repo();
  const history = new History(root, { home });
  const before = await history.snapshot({ agent: 'codex', session: 'x1', turn: 0 });
  execFileSync(
    'sh',
    ['-c', "sed -i.bak 's/30/7/' src/auth/session.ts && rm src/auth/session.ts.bak && printf 'x' > src/new.ts"],
    { cwd: root },
  );
  const after = await history.snapshot({ agent: 'codex', session: 'x1' });
  assert.equal(after.turn, 1);
  assert.equal(after.parent, before.commit);
  const diff = await history.diff(before.commit, after.commit, ['--name-status']);
  assert.deepEqual(diff.trim().split('\n').sort(), ['A\tsrc/new.ts', 'M\tsrc/auth/session.ts']);
});

test('(c) a crash between commit-tree and update-ref leaves no corruption; the journal rebuilds on restart', async () => {
  const { root, home } = repo();
  const history = new History(root, { home });
  await history.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  write(root, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 7;\n' });
  const script = path.join(path.dirname(root), 'crash.mts');
  fs.writeFileSync(
    script,
    `import { History } from ${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../src/history/capture.ts')).href)};\nawait new History(${JSON.stringify(root)}, { home: ${JSON.stringify(home)}, crashAt: 'after-commit-tree' }).snapshot({ agent: 'claude', session: 'c1' });\n`,
  );
  const child = spawn(process.execPath, [script], { stdio: 'ignore' });
  const [code, signal] = await new Promise<[number | null, string | null]>((resolve) =>
    child.on('exit', (exitCode, sig) => resolve([exitCode, sig])),
  );
  // Killed: by SIGKILL on Unix; Windows has no signals and ends it with a failing code.
  if (process.platform === 'win32') assert.notEqual(code, 0);
  else assert.equal(signal, 'SIGKILL');
  assert.ok(fs.existsSync(history.lockFile), 'the killed process left its lock');
  // Lose the journal too: it must come back from the refs.
  fs.writeFileSync(history.journalFile, '{"ref":"refs/yamori/s/claude-c1/9","commit":"deadbeef"}\nnot json\n');
  const again = new History(root, { home });
  await again.open();
  assert.ok(!fs.existsSync(again.lockFile), 'the stale lock is gone');
  assert.deepEqual(
    again.journal().map((entry) => [entry.ref, entry.turn, entry.agent]),
    [['refs/yamori/s/claude-c1/0', 0, 'claude']],
  );
  execFileSync('git', ['--git-dir', again.shadow, 'fsck', '--no-dangling'], { env: ENV });
  const next = await again.snapshot({ agent: 'claude', session: 'c1' });
  assert.equal(next.ref, 'refs/yamori/s/claude-c1/1');
  assert.equal(fs.readFileSync(again.journalFile, 'utf8').trim().split('\n').length, 2);
});

test('(d) two sessions snapshotting at once never collide, and a ref is never moved once made', async () => {
  const { root, home } = repo();
  const one = new History(root, { home }),
    two = new History(root, { home });
  await Promise.all([
    ...Array.from({ length: 6 }, (_, n) => one.snapshot({ agent: 'claude', session: 'c1', turn: n })),
    ...Array.from({ length: 6 }, (_, n) => two.snapshot({ agent: 'codex', session: 'x1', turn: n })),
  ]);
  const refs = execFileSync('git', ['--git-dir', one.shadow, 'for-each-ref', '--format=%(refname)', 'refs/yamori/s/'], {
    env: ENV,
    encoding: 'utf8',
  })
    .trim()
    .split('\n');
  assert.equal(refs.filter((ref) => !ref.endsWith('/head')).length, 12);
  // The same turn again: the existing ref stays, the snapshot takes the next number.
  const first = execFileSync('git', ['--git-dir', one.shadow, 'rev-parse', 'refs/yamori/s/claude-c1/2'], {
    env: ENV,
    encoding: 'utf8',
  }).trim();
  const replay = await one.snapshot({ agent: 'claude', session: 'c1', turn: 2 });
  assert.equal(replay.ref, 'refs/yamori/s/claude-c1/6');
  assert.equal(
    execFileSync('git', ['--git-dir', one.shadow, 'rev-parse', 'refs/yamori/s/claude-c1/2'], {
      env: ENV,
      encoding: 'utf8',
    }).trim(),
    first,
  );
  assert.throws(() =>
    execFileSync('git', ['--git-dir', one.shadow, 'update-ref', 'refs/yamori/s/claude-c1/2', replay.commit, ZERO], {
      env: ENV,
      stdio: 'pipe',
    }),
  );
  assert.equal(refPart('7f3a~agent-a4e9:1'), '7f3a-agent-a4e9-1');
});

test('(d2) a map started again while a long session goes on: its first snapshot is the next turn, not turn 0 again', async () => {
  // A restarted map sees the session for the first time and asks for its "before" (turn 0).
  // That probed 0, 1, 2 … and gave up after 50 turns that exist: "cannot lock ref … /49".
  const { root, home } = repo();
  const first = new History(root, { home });
  const zero = await first.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  // Earlier maps saved this session's turns 1 to 60.
  const earlier = Array.from({ length: 60 }, (_, n) =>
    JSON.stringify({ ...zero, ref: `refs/yamori/s/claude-c1/${n + 1}`, turn: n + 1, ts: zero.ts + n + 1 }),
  );
  fs.appendFileSync(first.journalFile, `${earlier.join('\n')}\n`);
  // Their refs exist too (a new History keeps only journal entries its refs back).
  execFileSync('git', ['--git-dir', first.shadow, 'update-ref', '--stdin'], {
    env: ENV,
    input: Array.from({ length: 60 }, (_, n) => `create refs/yamori/s/claude-c1/${n + 1} ${zero.commit}\n`).join(''),
  });
  const again = new History(root, { home });
  write(root, { 'notes.md': 'changed while no map ran\n' });
  const shot = await again.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  assert.deepEqual([shot.ref, shot.turn], ['refs/yamori/s/claude-c1/61', 61]);
  // A session seen for the first time still gets its "before".
  const fresh = await again.snapshot({ agent: 'claude', session: 'c2', turn: 0 });
  assert.deepEqual([fresh.ref, fresh.turn], ['refs/yamori/s/claude-c2/0', 0]);
});

test('(e) a folder that is not a git repo works', async () => {
  const dir = temp(),
    root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  ledgerly(root);
  const history = new History(root, { home: path.join(dir, 'home') });
  const before = await history.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  assert.equal(before.base, undefined);
  write(root, { 'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n" });
  const after = await history.snapshot({ agent: 'claude', session: 'c1' });
  assert.equal((await history.diff(before.commit, after.commit, ['--name-only'])).trim(), 'src/billing/plans.ts');
  assert.ok(!fs.existsSync(path.join(root, '.git')), 'no .git appears in the folder');
  assert.match(repoId(root), /^ledgerly-[0-9a-f]{16}$/);
});

test('(f) large files and secrets the project does not track are skipped and listed', async () => {
  const { root, home } = repo();
  write(root, { '.env.example': 'STRIPE_KEY=\n' });
  git(root, 'add', '.env.example');
  git(root, 'commit', '-qm', 'example env');
  write(root, {
    '.env': 'STRIPE_KEY=sk_test_x\n',
    'certs/server.pem': 'pem\n',
    'certs/server.key': 'key\n',
    id_ed25519: 'private\n',
    'assets/video.mp4': Buffer.alloc(6 * 1024 * 1024, 1),
    'assets/logo.svg': '<svg/>\n',
  });
  const history = new History(root, { home });
  const snap = await history.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  assert.deepEqual(snap.skipped, ['.env', 'assets/video.mp4', 'certs/server.key', 'certs/server.pem', 'id_ed25519']);
  const files = execFileSync('git', ['--git-dir', history.shadow, 'ls-tree', '-r', '--name-only', snap.commit], {
    env: ENV,
    encoding: 'utf8',
  });
  assert.match(files, /^\.env\.example$/m, 'a tracked .env* file is kept');
  assert.match(files, /^assets\/logo\.svg$/m);
  for (const secret of ['.env', 'certs/server.pem', 'certs/server.key', 'id_ed25519', 'assets/video.mp4'])
    assert.ok(!files.split('\n').includes(secret), secret);
  const body = execFileSync('git', ['--git-dir', history.shadow, 'log', '-1', '--format=%B', snap.commit], {
    env: ENV,
    encoding: 'utf8',
  });
  assert.match(
    body,
    /^Skipped: \[".env","assets\/video\.mp4","certs\/server\.key","certs\/server\.pem","id_ed25519"\]$/m,
  );
  for (const key of [
    'Yamori-Session: c1',
    'Yamori-Turn: 0',
    'Agent: claude',
    `Base: ${git(root, 'rev-parse', 'HEAD').trim()}`,
  ])
    assert.ok(body.includes(key), key);
  // A file that grows past the limit after it was captured leaves the snapshot too.
  write(root, { 'assets/logo.svg': Buffer.alloc(6 * 1024 * 1024, 2) });
  const next = await history.snapshot({
    agent: 'claude',
    session: 'c1',
    prompt: 'p1',
    log: { path: 'c1.jsonl', from: 4, to: 9 },
  });
  assert.ok(next.skipped.includes('assets/logo.svg'));
  assert.ok(
    !execFileSync('git', ['--git-dir', history.shadow, 'ls-tree', '-r', '--name-only', next.commit], {
      env: ENV,
      encoding: 'utf8',
    })
      .split('\n')
      .includes('assets/logo.svg'),
  );
  assert.equal(next.log, 'c1.jsonl:4-9');
});

test('(g) the same tree gives the same tree oid, in any shadow repo', async () => {
  const { root, home, dir } = repo();
  const a = await new History(root, { home }).snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  const b = await new History(root, { home: path.join(dir, 'other-home') }).snapshot({
    agent: 'codex',
    session: 'x9',
    turn: 0,
  });
  const c = await new History(root, { home }).snapshot({ agent: 'claude', session: 'c1' });
  assert.equal(a.tree, b.tree);
  assert.equal(a.tree, c.tree);
  // And it is the tree git itself would write for that content.
  assert.equal(a.tree, git(root, 'rev-parse', 'HEAD^{tree}').trim());
});
