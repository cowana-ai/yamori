// Yamori history M5 (src/history/capture.ts gc and fast mode, src/history/hook.ts), on
// throwaway Ledgerly repos only: retention keeps 14 days whole, then the versions'
// boundaries, deletes at 30 days unless pinned, and prunes only the shadow repo; fast mode
// writes refs/yamori/ and objects into .git and nothing else; Claude Code's history hooks
// capture only folders with a history and own their sessions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hookInstall } from '../src/cli/hook-install.ts';
import { History } from '../src/history/capture.ts';
import { historyHook } from '../src/history/hook.ts';
import { HistoryObserver } from '../src/history/observer.ts';
import { withHistoryHooks } from '../src/mcp/hooks-config.ts';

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
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-retention-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
const gitDir = (dir: string, ...args: string[]) =>
  execFileSync('git', ['--git-dir', dir, ...args], { env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim();
const exists = (dir: string, object: string) => {
  try {
    execFileSync('git', ['--git-dir', dir, 'cat-file', '-e', object], { env: ENV, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
function repo() {
  const dir = temp(),
    root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  write(root, {
    'src/billing/plans.ts': "export const YEARLY = ['pro', 'team'];\n",
    'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 30;\n',
    'README.md': '# Ledgerly\n',
  });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'start');
  return { dir, root, home: path.join(dir, 'home') };
}
// The user's repo as a capture may not change it (fast mode adds refs/yamori/ and objects).
function fingerprint(root: string) {
  const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return {
    head: git(root, 'rev-parse', 'HEAD').trim(),
    branch: git(root, 'symbolic-ref', 'HEAD').trim(),
    index: sha(path.join(root, '.git', 'index')),
    status: execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
      cwd: root,
      env: { ...ENV, GIT_OPTIONAL_LOCKS: '0' },
      encoding: 'utf8',
    }),
    refs: git(root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/')
      .split('\n')
      .filter((line) => line && !line.startsWith('refs/yamori/'))
      .join('\n'),
    stash: fs.existsSync(path.join(root, '.git', 'refs', 'stash')),
    config: sha(path.join(root, '.git', 'config')),
    hooks: fs
      .readdirSync(path.join(root, '.git', 'hooks'))
      .sort()
      .join(','),
  };
}

test('retention: 14 days whole, then boundaries, gone at 30 unless pinned; only the shadow is pruned', async () => {
  const { root, home } = repo();
  let now = NOW - 40 * DAY;
  const history = new History(root, { home, now: () => now });
  const at = async (days: number, files: Record<string, string>, session = 'old') => {
    now = NOW - days * DAY;
    write(root, files);
    return history.snapshot({ agent: 'claude', session });
  };
  // A session 40 days old: all of it goes.
  const gone0 = await at(40, {}, 'ancient');
  const gone1 = await at(39, { 'src/billing/plans.ts': "export const YEARLY = ['pro'];\n" }, 'ancient');
  // A session 20 days old: before, three turns, and the last; turn 2 ends a version.
  const before = await at(21, {});
  const t1 = await at(20.9, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 14;\n' });
  const t2 = await at(20.8, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 7;\n' });
  const t3 = await at(20.7, { 'README.md': '# Ledgerly\n\nInvoices.\n' });
  const t4 = await at(20.6, { 'README.md': '# Ledgerly\n\nInvoices and refunds.\n' });
  // A pinned snapshot 35 days old in a third session (accepted), and a fresh session.
  const pinned0 = await at(36, {}, 'kept');
  const pinned1 = await at(35, { 'src/billing/refund.ts': 'export const REFUND_DAYS = 14;\n' }, 'kept');
  await history.accept({ agent: 'claude', session: 'kept', commit: pinned1.commit });
  const fresh0 = await at(2, {}, 'fresh');
  const fresh1 = await at(
    1,
    { 'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n" },
    'fresh',
  );
  const userObjects = git(root, 'count-objects', '-v');
  const userBefore = fingerprint(root);
  // A blob only the dropped turn 1 had.
  const onlyT1 = gitDir(history.shadow, 'rev-parse', `${t1.commit}:src/auth/session.ts`);

  now = NOW;
  const seen: string[][] = [];
  const result = await history.gc({
    boundaries: async (chain) => {
      seen.push(chain.map((snapshot) => snapshot.commit));
      return chain[0]?.session === 'old' ? [before.commit, t2.commit] : undefined;
    },
  });
  // Only the 20-day session needed its boundaries (the others are all young, old or pinned).
  assert.equal(seen.length, 1);
  // Kept: before, turn 2 and the last (old), the pinned one, two fresh. Re-chained: turn 2,
  // the last, and the pinned one (its parent went).
  assert.deepEqual(result, { kept: 6, dropped: 5, rewritten: 3, pruned: true });
  const journal = history.journal();
  const bySession = (session: string) => journal.filter((snapshot) => snapshot.session === session);
  assert.equal(bySession('ancient').length, 0);
  assert.throws(() => gitDir(history.shadow, 'rev-parse', '--verify', 'refs/yamori/s/claude-ancient/head'));
  // Before, turn 2 (a boundary) and the last stay; turns 1 and 3 go.
  const old = bySession('old');
  assert.deepEqual(
    old.map((snapshot) => snapshot.turn),
    [before.turn, t2.turn, t4.turn],
  );
  assert.deepEqual(
    old.map((snapshot) => snapshot.tree),
    [before.tree, t2.tree, t4.tree],
  );
  // Re-chained: turn 2's parent is the before, the last's is turn 2; dates are kept.
  assert.equal(old[0]?.commit, before.commit);
  assert.notEqual(old[1]?.commit, t2.commit);
  assert.equal(gitDir(history.shadow, 'rev-parse', `${old[1]?.commit}^`), before.commit);
  assert.equal(gitDir(history.shadow, 'rev-parse', `${old[2]?.commit}^`), old[1]?.commit);
  assert.equal(old[1]?.ts, t2.ts - (t2.ts % 1000));
  assert.equal(gitDir(history.shadow, 'rev-parse', 'refs/yamori/s/claude-old/head'), old[2]?.commit);
  assert.match(
    gitDir(history.shadow, 'log', '-1', '--format=%B', old[1]?.commit as string),
    new RegExp(`Yamori-Turn: ${t2.turn}\n`),
  );
  // The pinned one (35 days) stays with its accepted ref; its unpinned parent goes, so it moved.
  const kept = bySession('kept');
  assert.deepEqual(
    kept.map((snapshot) => snapshot.tree),
    [pinned1.tree],
  );
  assert.equal(gitDir(history.shadow, 'rev-parse', 'refs/yamori/accepted/claude-kept'), kept[0]?.commit);
  assert.equal(gitDir(history.shadow, 'rev-parse', `refs/yamori/pins/${kept[0]?.commit}`), kept[0]?.commit);
  assert.throws(() => gitDir(history.shadow, 'rev-parse', '--verify', `refs/yamori/pins/${pinned1.commit}`));
  assert.deepEqual(
    (await history.chain('claude', 'kept')).map((snapshot) => snapshot.commit),
    [kept[0]?.commit],
  );
  // Fresh sessions are untouched.
  assert.deepEqual(
    bySession('fresh').map((snapshot) => snapshot.commit),
    [fresh0.commit, fresh1.commit],
  );
  // Pruned: the dropped commits and the blob only they had are gone from the shadow.
  for (const commit of [gone0.commit, gone1.commit, t1.commit, t3.commit, pinned0.commit])
    assert.ok(!exists(history.shadow, commit), commit);
  assert.ok(!exists(history.shadow, onlyT1));
  gitDir(history.shadow, 'fsck', '--no-dangling');
  // Diffs still work, and the next snapshot of a session after gc too.
  assert.match(await history.diff(old[0]?.commit as string, old[2]?.commit as string), /Invoices and refunds/);
  const next = await history.snapshot({ agent: 'claude', session: 'old' });
  assert.equal(gitDir(history.shadow, 'rev-parse', `${next.commit}^`), old[2]?.commit);
  // The user's repo: not a byte of git state changed, no gc ran there.
  assert.deepEqual(fingerprint(root), userBefore);
  assert.equal(git(root, 'count-objects', '-v'), userObjects);
  // A new History reads the same (the journal was rebuilt from refs).
  const again = new History(root, { home });
  await again.open();
  assert.equal(again.journal().length, history.journal().length);
});

test('retention without a map keeps every snapshot whose tree changed, and runs at most once a day', async () => {
  const { root, home } = repo();
  let now = NOW - 20 * DAY;
  const history = new History(root, { home, now: () => now });
  await history.snapshot({ agent: 'codex', session: 'x1', turn: 0 });
  const same = await history.snapshot({ agent: 'codex', session: 'x1' });
  write(root, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 1;\n' });
  const changed = await history.snapshot({ agent: 'codex', session: 'x1' });
  await history.snapshot({ agent: 'codex', session: 'x1' });
  now = NOW;
  const first = await history.maybeGc();
  assert.equal(first?.dropped, 1);
  assert.ok(!history.journal().some((snapshot) => snapshot.tree === same.tree && snapshot.turn === same.turn));
  assert.ok(history.journal().some((snapshot) => snapshot.tree === changed.tree && snapshot.turn === changed.turn));
  now = NOW + 3_600_000;
  assert.equal(await history.maybeGc(), undefined);
  now = NOW + DAY + 1;
  assert.deepEqual(await history.maybeGc(), { kept: 3, dropped: 0, rewritten: 0, pruned: false });
});

test("fast mode: refs/yamori/ in the project's .git, its index copied, no user hook fires, nothing else changes", async () => {
  const { root, home, dir } = repo();
  // A reference-transaction hook and a post-commit hook that would leave a mark.
  const mark = path.join(dir, 'hook-ran');
  for (const name of ['reference-transaction', 'post-commit', 'post-index-change']) {
    const hook = path.join(root, '.git', 'hooks', name);
    fs.writeFileSync(hook, `#!/bin/sh\necho ${name} >> '${mark}'\n`);
    fs.chmodSync(hook, 0o755);
  }
  // A dirty tree with a staged change.
  write(root, { 'src/billing/plans.ts': "export const YEARLY = ['pro', 'team', 'starter'];\n" });
  git(root, 'add', 'src/billing/plans.ts');
  write(root, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 7;\n', 'notes.txt': 'todo\n' });
  fs.rmSync(mark, { force: true });
  const user = fingerprint(root);
  const history = new History(root, { home, mode: 'fast' });
  assert.equal(history.mode, 'fast');
  const a = await history.snapshot({ agent: 'claude', session: 'f1', turn: 0 });
  // HEAD, branch, index bytes, status, other refs, stash, config and hooks: as they were.
  assert.deepEqual(fingerprint(root), user);
  write(root, { 'src/billing/refund.ts': 'export const REFUND_DAYS = 14;\n' });
  const touched = fingerprint(root);
  const b = await history.snapshot({ agent: 'claude', session: 'f1' });
  assert.deepEqual(fingerprint(root), touched);
  assert.ok(!fs.existsSync(mark), 'no hook of the project ran');
  assert.ok(!fs.existsSync(history.shadow), 'no shadow repo in fast mode');
  // The snapshots are refs/yamori/ refs in the project's own .git, never refs/heads.
  const refs = git(root, 'for-each-ref', '--format=%(refname)', 'refs/yamori/').trim().split('\n');
  assert.deepEqual(refs.sort(), [
    'refs/yamori/s/claude-f1/0',
    'refs/yamori/s/claude-f1/1',
    'refs/yamori/s/claude-f1/head',
  ]);
  assert.equal(git(root, 'rev-parse', 'refs/yamori/s/claude-f1/head').trim(), b.commit);
  assert.equal(git(root, 'show', `${b.commit}:src/billing/refund.ts`), 'export const REFUND_DAYS = 14;\n');
  // The working tree's state, not the index's: the staged and the unstaged change are both in.
  assert.match(git(root, 'show', `${a.commit}:src/auth/session.ts`), /= 7;/);
  assert.match(git(root, 'show', `${a.commit}:src/billing/plans.ts`), /starter/);
  assert.ok(!fs.existsSync(path.join(root, '.git', 'logs', 'refs', 'yamori')), 'no reflog for refs/yamori/');
  // The session index lives outside .git.
  assert.ok(fs.existsSync(path.join(home, 'history', `${history.id}.fast`, 'index-f1')));
  // The mode is remembered for the project: a History made without one (a hook) uses it.
  const plain = new History(root, { home });
  assert.equal(plain.mode, 'fast');
  await plain.open();
  assert.deepEqual(
    plain.journal().map((snapshot) => snapshot.commit),
    [a.commit, b.commit],
  );
  const usage = await plain.usage();
  assert.equal(usage.mode, 'fast');
  assert.equal(usage.shared, true);
  assert.equal(usage.snapshots, 2);
  // Redo uses the local snapshot (no fetch, no refs/yamori/tmp/).
  const copy = await history.redo({ commit: a.commit, slug: 'claude-f1-redo' });
  assert.equal(git(copy.path, 'rev-parse', 'HEAD').trim(), a.commit);
  assert.equal(git(root, 'for-each-ref', 'refs/yamori/tmp/').trim(), '');
  // Retention in fast mode drops refs but never runs gc in the project.
  let now = NOW;
  const aged = new History(root, { home, now: () => now });
  await aged.open();
  now = Date.now() + 31 * DAY;
  const result = await aged.gc();
  assert.equal(result.pruned, false);
  assert.ok(exists(path.join(root, '.git'), b.commit), 'objects stay for git’s own gc');
  // a is pinned (Redo's source) and stays; b goes.
  assert.deepEqual(
    aged.journal().map((snapshot) => snapshot.tree),
    [a.tree],
  );
  // Delete removes refs/yamori/ snapshots, pins and journals; the Redo copy's worktree stays.
  await aged.remove();
  assert.equal(git(root, 'for-each-ref', 'refs/yamori/s/', 'refs/yamori/pins/').trim(), '');
  assert.ok(!fs.existsSync(aged.journalFile));
  assert.ok(!fs.existsSync(mark), 'no hook of the project ran');
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), user.head);
});

test('fast mode needs a main checkout: a subfolder or a folder without git uses the shadow repo', async () => {
  const { root, home, dir } = repo();
  const sub = path.join(root, 'src');
  const inside = new History(sub, { home, mode: 'fast' });
  assert.equal(inside.mode, 'shadow');
  assert.match(inside.modeNote ?? '', /top folder of a git repository's main checkout/);
  const plain = path.join(dir, 'notes');
  fs.mkdirSync(plain);
  write(plain, { 'todo.md': '- refunds\n' });
  const none = new History(plain, { home, mode: 'fast' });
  assert.equal(none.mode, 'shadow');
  const snap = await none.snapshot({ agent: 'claude', session: 'n1' });
  assert.equal(gitDir(none.shadow, 'show', `${snap.commit}:todo.md`), '- refunds');
  assert.equal((await none.usage()).note, none.modeNote);
});

test('a second process sees the first one’s snapshots without reopening', async () => {
  const { root, home } = repo();
  const one = new History(root, { home });
  const two = new History(root, { home });
  await one.snapshot({ agent: 'claude', session: 'c1', turn: 0 });
  await two.open();
  write(root, { 'README.md': '# Ledgerly\n\nPlans.\n' });
  const made = await one.snapshot({ agent: 'claude', session: 'c1' });
  assert.equal((await two.chain('claude', 'c1')).at(-1)?.commit, made.commit);
});

const hookInput = (root: string, session: string, extra: Record<string, unknown>) => ({
  session_id: session,
  transcript_path: '',
  cwd: root,
  ...extra,
});

test('history hooks: nothing without a history; then a true "before", one snapshot per change, and the tailer steps aside', async () => {
  const { root, home } = repo();
  const env = { HOME: home };
  // No history for this folder yet: the hook does nothing.
  assert.deepEqual(await historyHook(hookInput(root, 's1', { hook_event_name: 'Stop' }), { home, env }), {
    skipped: 'no-history',
  });
  assert.ok(!fs.existsSync(path.join(home, 'history')));
  // The map's agent view started a history (another session's snapshot).
  const history = new History(root, { home });
  await history.snapshot({ agent: 'codex', session: 'x0', turn: 0 });
  // Not a capture: a read.
  assert.deepEqual(
    await historyHook(hookInput(root, 's1', { hook_event_name: 'PostToolUse', tool_name: 'Read' }), { home, env }),
    { skipped: 'not-a-capture' },
  );
  // The first edit: Claude Code sends the original text, so the "before" is the true one.
  const original = fs.readFileSync(path.join(root, 'src/auth/session.ts'), 'utf8');
  write(root, { 'src/auth/session.ts': 'export const SESSION_TTL_DAYS = 7;\n' });
  const first = await historyHook(
    hookInput(root, 's1', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(root, 'src/auth/session.ts') },
      tool_response: { filePath: path.join(root, 'src/auth/session.ts'), originalFile: original },
    }),
    { home, env },
  );
  assert.deepEqual(first.refs, ['refs/yamori/s/claude-s1/0', 'refs/yamori/s/claude-s1/1']);
  const chain = await history.chain('claude', 's1');
  assert.equal(await history.read(chain[0]?.commit as string, 'src/auth/session.ts'), original);
  assert.match((await history.read(chain[1]?.commit as string, 'src/auth/session.ts')) ?? '', /= 7;/);
  assert.equal(chain[1]?.source, 'hook');
  // A new file by Write: absent from its "before" in another session.
  write(root, { 'src/billing/refund.ts': 'export const REFUND_DAYS = 14;\n' });
  const created = await historyHook(
    hookInput(root, 's2', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Write',
      tool_input: { file_path: 'src/billing/refund.ts' },
      tool_response: { type: 'create', originalFile: null },
    }),
    { home, env },
  );
  const s2 = await history.chain('claude', 's2');
  assert.equal(created.refs?.length, 2);
  assert.equal(await history.read(s2[0]?.commit as string, 'src/billing/refund.ts'), undefined);
  assert.match((await history.read(s2[1]?.commit as string, 'src/billing/refund.ts')) ?? '', /REFUND_DAYS/);
  // s1's turn ends: the tree changed since its last snapshot (s2's file), so one snapshot;
  // a second Stop with nothing new makes none; a change by Bash makes one.
  assert.deepEqual((await historyHook(hookInput(root, 's1', { hook_event_name: 'Stop' }), { home, env })).refs, [
    'refs/yamori/s/claude-s1/2',
  ]);
  assert.deepEqual((await historyHook(hookInput(root, 's1', { hook_event_name: 'Stop' }), { home, env })).refs, []);
  write(root, { 'README.md': '# Ledgerly\n\nRefunds.\n' });
  assert.deepEqual(
    (
      await historyHook(
        hookInput(root, 's1', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'sed -i' } }),
        { home, env },
      )
    ).refs,
    ['refs/yamori/s/claude-s1/3'],
  );
  // The log tailer's snapshots of a hooked session are skipped (same namespace, no repeats).
  const observer = new HistoryObserver(history, { debounceMs: 5 });
  const event = (kind: string, line: number) =>
    ({ kind, ts: Date.now(), seq: line, id: `e${line}`, sessionId: 's1', logRef: { file: 'log', line } }) as never;
  observer.observe({ sessionId: 's1', agent: 'claude', logPath: 'log', events: [event('prompt', 1)], backfill: false });
  observer.observe({ sessionId: 's1', agent: 'claude', logPath: 'log', events: [event('edit', 2)], backfill: false });
  write(root, { 'README.md': '# Ledgerly\n\nRefunds and plans.\n' });
  await observer.settle();
  assert.equal((await history.chain('claude', 's1')).length, 4);
});

test('history hooks install on their own: a plain install never adds them; --history adds PostToolUse and Stop', () => {
  // The hooks run this copy of yamori (process.argv[1]), as an installed CLI or the extension's
  // yamori.mjs would; a stand-in under a yamori folder, wherever the checkout is.
  const was = process.argv[1];
  const script = path.join(temp(), 'yamori', 'bin.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  process.argv[1] = script;
  try {
    const home = temp();
    const settings = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'say done' }] };
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [mine] } }));
    hookInstall('claude', { home });
    const plain = JSON.parse(fs.readFileSync(settings, 'utf8'));
    assert.ok(!JSON.stringify(plain).includes('hook history'), 'off unless installed');
    hookInstall('claude', { home, history: true });
    const on = JSON.parse(fs.readFileSync(settings, 'utf8'));
    const post = on.hooks.PostToolUse.find((entry: { hooks: { command: string }[] }) =>
      entry.hooks[0]?.command.endsWith(' hook history'),
    );
    assert.equal(post.matcher, 'Edit|Write|MultiEdit|NotebookEdit|Bash');
    assert.equal(on.hooks.Stop.length, 2);
    assert.deepEqual(on.hooks.Stop[0], mine);
    // The grep/read hooks are still there, and a plain install leaves the history ones alone.
    assert.ok(
      on.hooks.PostToolUse.some((entry: { hooks: { command: string }[] }) => entry.hooks[0]?.command.endsWith(' hook')),
    );
    hookInstall('claude', { home });
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.Stop.length, 2);
    // --remove with --history takes out only those.
    hookInstall('claude', { home, history: true, remove: true });
    const off = JSON.parse(fs.readFileSync(settings, 'utf8'));
    assert.deepEqual(off.hooks.Stop, [mine]);
    assert.ok(!JSON.stringify(off).includes('hook history'));
    assert.ok(off.hooks.PostToolUse.length === 1);
    // Installing twice changes nothing.
    assert.deepEqual(
      withHistoryHooks(withHistoryHooks({}, 'yamori hook history'), 'yamori hook history'),
      withHistoryHooks({}, 'yamori hook history'),
    );
  } finally {
    process.argv[1] = was ?? '';
  }
});
