// biome-ignore-all lint/suspicious/noExplicitAny: a made-up repo, its rows and records known here.
// biome-ignore-all lint/style/noNonNullAssertion: a made-up repo, its rows and records known here.
// The worktree layer (project/worktrees.ts): records, the shared map, what each worktree
// changes, sessions by folder, and overlaps. A temp repo with two linked
// worktrees; Windows-style paths by string, so they run everywhere.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { AgentWatch } from '../src/agentwatch/service.ts';
import { AgentStore } from '../src/agentwatch/store.ts';
import { pastSessionsAnswer } from '../src/mcp/past-sessions.ts';
import { ownsSharedNotes, projectName } from '../src/project/git-folders.ts';
import {
  cutFrom,
  findWorktree,
  gitFolders,
  listWorktrees,
  mainCheckout,
  mapRoot,
  overlapsOf,
  parseWorktrees,
  type SessionRow,
  worktreeChanges,
  worktreeOf,
  worktreeReport,
} from '../src/project/worktrees.ts';
import { dbPath } from '../src/stages/db.ts';
import { allowedNotesDir, vaultRoot } from '../src/stages/vault.ts';
import { PRICE, saveSession, sh, worktreeRepo, write } from './helpers/worktree-repo.ts';

const session = (id: string, cwd: string, lastEventAt = 1): SessionRow => ({
  id,
  agent: 'claude',
  cwd,
  title: id,
  startedAt: 0,
  lastEventAt,
});

test('porcelain records: path, head, branch, detached, locked; bare and pruned ones are not checkouts', () => {
  const a = 'a'.repeat(40);
  const list = parseWorktrees(
    [
      `worktree C:/work/shop\nHEAD ${a}\nbranch refs/heads/main\n`,
      `worktree C:/work/one/shop\nHEAD ${a}\nbranch refs/heads/feat/x/y\nlocked on a disk\n`,
      `worktree D:/tmp/look\r\nHEAD ${a}\r\ndetached\r\n`,
      `worktree D:/tmp/gone\nHEAD ${a}\nbranch refs/heads/old\nprunable gitdir file points to non-existent location\n`,
    ].join('\n'),
  );
  assert.deepEqual(
    list.map((one) => [one.name, one.branch, one.detached, one.main, !!one.locked, !!one.prunable]),
    [
      ['work/shop', 'main', false, true, false, false],
      ['one/shop', 'feat/x/y', false, false, true, false],
      ['look', undefined, true, false, false, false],
      ['gone', 'old', false, false, false, true],
    ],
    'two folders of the same name say the folder above',
  );
  const bare = parseWorktrees(
    `worktree /srv/shop.git\nbare\n\nworktree /srv/shop\nHEAD ${a}\nbranch refs/heads/main\n`,
  );
  assert.deepEqual(
    bare.map((one) => [one.path, one.main]),
    [['/srv/shop', false]],
  );
});

test('Windows paths: sessions find their worktree whatever the case and slashes, the longest folder first', () => {
  const list = [
    { path: 'C:/Users/Mina/shop', name: 'shop', branch: 'main' },
    { path: 'C:/Users/Mina/shop/.claude/worktrees/students', name: 'students', branch: 'feat/students' },
    { path: 'C:/Users/Mina/shop-cheaper', name: 'shop-cheaper', branch: 'feat/cheaper' },
  ];
  const home = 'C:\\Users\\Mina';
  const of = (cwd: string) => worktreeOf(list, cwd, home)?.name;
  assert.equal(of('c:\\users\\mina\\shop\\src'), 'shop');
  assert.equal(of('C:\\Users\\Mina\\shop\\.claude\\worktrees\\students\\src'), 'students');
  assert.equal(of('~\\shop-cheaper'), 'shop-cheaper', 'a stored cwd has the home folder as ~');
  assert.equal(of('C:\\Users\\Mina\\shop-cheaper-2'), undefined, 'a longer name is another folder');
  assert.equal(of('D:\\shop'), undefined);
  assert.equal(of(''), undefined);
  assert.equal(findWorktree(list, 'c:\\users\\mina\\shop-cheaper\\')?.name, 'shop-cheaper');
  assert.equal(findWorktree(list, 'feat/students')?.name, 'students');
  assert.equal(findWorktree(list, 'students')?.name, 'students');
  assert.equal(findWorktree(list, 'nope'), undefined);
});

test('notes in a vault: every worktree has the one folder of its repository, and only one checkout writes it', () => {
  const repo = worktreeRepo();
  try {
    const vaultPath = path.join(repo.base, 'vault');
    const shared = path.join(vaultPath, 'Yamori', 'shop');
    for (const root of [repo.root, repo.cheaper, repo.students])
      assert.equal(vaultRoot({ vaultPath, root }), shared, root);
    assert.equal(projectName(path.join(repo.cheaper, 'src')), 'src', 'a project in a subfolder is that subfolder');
    fs.mkdirSync(shared, { recursive: true });
    assert.deepEqual(
      [repo.root, repo.cheaper, repo.students].map((root) => [ownsSharedNotes(root), allowedNotesDir(shared, root)]),
      [
        [true, true],
        [false, false],
        [false, false],
      ],
    );
    // Without a vault, notes are in the checkout itself.
    assert.equal(vaultRoot({ root: repo.cheaper }), path.join(repo.cheaper, '.yamori', 'notes'));

    // A bare repository has no main checkout: the worktree on its default branch writes.
    for (const [bare, name] of [
      ['store.git', 'store'],
      ['depot/.bare', 'depot'],
    ] as const) {
      const at = path.join(repo.base, bare);
      sh(repo.base, 'clone', '-q', '--bare', repo.root, at);
      const main = path.join(repo.base, `${name}-main`);
      const other = path.join(repo.base, `${name}-other`);
      sh(at, 'worktree', 'add', '-q', main, 'main');
      sh(at, 'worktree', 'add', '-q', '-b', 'feat/other', other);
      assert.deepEqual([main, other].map(projectName), [name, name]);
      assert.deepEqual([main, other].map(ownsSharedNotes), [true, false]);
    }

    // Not in git: the folder's own name, as before.
    const plain = path.join(repo.base, 'plain');
    fs.mkdirSync(plain);
    assert.equal(vaultRoot({ vaultPath, root: plain }), path.join(vaultPath, 'Yamori', 'plain'));
    assert.equal(ownsSharedNotes(plain), true);
  } finally {
    repo.done();
  }
});

test('a linked worktree: its git folders, the main checkout, and the main map and sessions', () => {
  const repo = worktreeRepo();
  try {
    const at = gitFolders(path.join(repo.students, 'src'));
    assert.equal(at?.top, repo.students);
    assert.equal(at?.linked, true);
    assert.equal(at?.common, path.join(repo.root, '.git'));
    assert.equal(mainCheckout(repo.students), repo.root);
    assert.equal(mainCheckout(path.join(repo.cheaper, 'src')), path.join(repo.root, 'src'));
    assert.equal(mainCheckout(repo.root), repo.root);
    assert.equal(mapRoot(repo.cheaper), repo.root);
    assert.equal(mapRoot(repo.root), repo.root);
    assert.equal(
      mapRoot(path.join(repo.cheaper, 'src')),
      path.join(repo.cheaper, 'src'),
      'no map there: left as it is',
    );
    saveSession(repo.root, {
      id: 's1',
      cwd: repo.cheaper,
      at: Date.UTC(2026, 11, 1),
      events: [
        { kind: 'prompt', text: 'Make yearly plans cheaper' },
        { kind: 'edit', file: 'src/price.ts', hunks: [] },
      ],
    });
    assert.match(pastSessionsAnswer(repo.students, { file: 'src/price.ts' }), /Make yearly plans cheaper/);
    assert.equal(fs.existsSync(dbPath(repo.students)), false, 'nothing is made in the worktree');
  } finally {
    repo.done();
  }
});

test('what each changes: its commits since it was cut, what is not committed, and new files', async () => {
  const repo = worktreeRepo();
  try {
    const list = await listWorktrees(repo.students);
    assert.deepEqual(
      list.map((one) => [one.name, one.branch, one.main]),
      [
        ['shop', 'main', true],
        ['shop-cheaper', 'feat/cheaper', false],
        ['students', 'feat/students', false],
      ],
    );
    const cheaper = await worktreeChanges(list[1]!, ['main']);
    assert.deepEqual(
      [cheaper.base, cheaper.ahead, cheaper.files],
      ['main', 1, [{ path: 'src/price.ts', status: 'M' }]],
    );
    const students = await worktreeChanges(list[2]!, ['main']);
    assert.deepEqual(students.files, [
      { path: 'src/price.ts', status: 'M', uncommitted: true },
      { path: 'src/students.ts', status: 'A', uncommitted: true },
    ]);
    // The main checkout does not count the worktree kept inside it as its own files.
    assert.deepEqual((await worktreeChanges(list[0]!, ['main'])).files, []);

    // A branch cut from another branch shows its own work only.
    const second = path.join(repo.base, 'shop-second');
    sh(repo.cheaper, 'worktree', 'add', '-q', '-b', 'feat/second', second, 'feat/cheaper');
    write(second, 'src/mail.ts', 'export const nothing = 1;\n');
    assert.equal(cutFrom(second, 'feat/second'), 'feat/cheaper');
    const report = await worktreeReport(repo.root);
    const own = report.worktrees.find((one) => one.name === 'shop-second');
    assert.deepEqual([own?.base, own?.files.map((file) => file.path)], ['feat/cheaper', ['src/mail.ts']]);
  } finally {
    repo.done();
  }
});

test('the report: stages, sessions and overlaps', async () => {
  const repo = worktreeRepo();
  try {
    const now = Date.now();
    const stages = new Map([['src/price.ts', [{ part: 'shop', stage: 'pricing' }]]]);
    const report = await worktreeReport(repo.cheaper, {
      stages,
      now,
      sessions: [
        session('old', repo.students, 1),
        session('new', path.join(repo.students, 'src'), now),
        session('main', repo.root, 5),
      ],
    });
    assert.equal(report.main, repo.root);
    const by = Object.fromEntries(report.worktrees.map((one) => [one.name, one]));
    assert.deepEqual(
      by.students?.sessions.map((one) => one.id),
      ['new', 'old'],
    );
    assert.deepEqual(
      by.shop?.sessions.map((one) => one.id),
      ['main'],
    );
    assert.deepEqual(by.students?.stages, [{ part: 'shop', stage: 'pricing' }]);
    assert.deepEqual([by.students?.active, by['shop-cheaper']?.active, by.shop?.active], [true, true, false]);
    assert.deepEqual(report.overlaps, [
      { file: 'src/price.ts', worktrees: ['shop-cheaper', 'students'], stages: [{ part: 'shop', stage: 'pricing' }] },
    ]);
  } finally {
    repo.done();
  }
});

test('no overlap where a branch already has the other’s commits, until one changes the file again', async () => {
  const repo = worktreeRepo();
  try {
    const later = path.join(repo.base, 'shop-later');
    sh(repo.cheaper, 'worktree', 'add', '-q', '-b', 'feat/later', later, 'feat/cheaper');
    write(later, 'src/price.ts', PRICE.replace('0.9', '0.7'));
    const states = async () => {
      const list = (await listWorktrees(repo.root)).filter((one) => /cheaper|later/.test(one.name));
      return Promise.all(list.map(async (one) => ({ ...one, ...(await worktreeChanges(one, ['main'])) })));
    };
    assert.deepEqual(await overlapsOf(await states()), []);
    write(repo.cheaper, 'src/price.ts', PRICE.replace('0.9', '0.85'));
    assert.deepEqual(
      (await overlapsOf(await states())).map((one) => one.file),
      ['src/price.ts'],
    );
  } finally {
    repo.done();
  }
});

test('a worktree made while watching: its sessions are read, its files repo-relative', async () => {
  const repo = worktreeRepo();
  const claudeHome = path.join(repo.base, 'claude');
  const store = new AgentStore(repo.root, path.join(repo.base, 'agents.db'));
  const watch = new AgentWatch({
    root: repo.root,
    agents: ['claude'],
    dirs: { claudeHome, codexHome: path.join(repo.base, 'codex') } as any,
    store,
    watcher: { watch: () => ({ dispose() {} }) },
    pollMs: 60_000,
  });
  try {
    await watch.start();
    const made = path.join(repo.base, 'shop-new');
    sh(repo.root, 'worktree', 'add', '-q', '-b', 'feat/new', made);
    const project = path.join(claudeHome, 'projects', made.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(project, { recursive: true });
    const base = { sessionId: 'n1', cwd: made, timestamp: new Date().toISOString() };
    const input = { file_path: path.join(made, 'src', 'new.ts'), content: 'x\n' };
    fs.writeFileSync(
      path.join(project, 'n1.jsonl'),
      `${[
        { type: 'user', ...base, message: { role: 'user', content: 'Add a file' } },
        {
          type: 'assistant',
          ...base,
          message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Write', input }] },
        },
        {
          type: 'user',
          ...base,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
          toolUseResult: { type: 'create', filePath: input.file_path, content: 'x\n', structuredPatch: [] },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n')}\n`,
    );
    await watch.poll();
    const found = watch.sessions().find((one) => one.id === 'n1');
    assert.ok(found, 'the new worktree’s session is on record');
    assert.deepEqual(
      watch
        .events('n1')
        .filter((one) => one.kind === 'edit')
        .map((one) => one.file),
      ['src/new.ts'],
    );
  } finally {
    watch.stop();
    store.close();
    repo.done();
  }
});
