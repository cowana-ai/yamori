// The rules' file layer (src/rules/files.ts) on a temp Ledgerly repo: AGENTS.md at the root
// (created with only the block when absent), the CLAUDE.md import when the first rule is
// added, side data outside the repo (~/.yamori/rules/<repo-id>.json), undo, tombstones, and
// no write in Restricted Mode or to a read-only file. Nothing is staged or committed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { END, START } from '../src/rules/block.ts';
import { AgentRules } from '../src/rules/files.ts';

function repo(files: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-rules-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), 'export const YEARLY = [];\n');
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  let trusted = true;
  let clock = Date.parse('2026-12-06T10:00:00Z');
  const rules = new AgentRules(root, { home: path.join(dir, 'home'), trusted: () => trusted, now: () => clock++ });
  const read = (file: string) =>
    fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : undefined;
  const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  return {
    dir,
    root,
    rules,
    read,
    status,
    distrust: () => {
      trusted = false;
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('3, 10: the first rule creates AGENTS.md with only the block and adds the import to an existing CLAUDE.md once; side data stays outside the repo; nothing is staged', () => {
  const w = repo({ 'CLAUDE.md': '# Ledgerly\n\nUse the Ledgerly style guide.\n' });
  try {
    const first = w.rules.add('Ask before adding a package.', 'repo', {
      source: 'click',
      sessionId: 'c1',
      message: 'Do not add moment.js.',
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(
      w.read('AGENTS.md'),
      [START, '## Rules for agents', '', `- Ask before adding a package. <!--y:${first.rule?.id}-->`, END, ''].join(
        '\n',
      ),
    );
    assert.equal(w.read('CLAUDE.md'), '# Ledgerly\n\nUse the Ledgerly style guide.\n\n@AGENTS.md\n');
    assert.deepEqual(
      first.files?.map((file) => file.path),
      ['AGENTS.md', 'CLAUDE.md'],
    );
    assert.match(first.diff ?? '', /\+\+\+ b\/AGENTS\.md[\s\S]*\+\+\+ b\/CLAUDE\.md/);
    // The second rule: the import is there already.
    const second = w.rules.add('Use pytest, not unittest.', 'repo', { source: 'click' });
    assert.deepEqual(
      second.files?.map((file) => file.path),
      ['AGENTS.md'],
    );
    assert.equal(w.read('CLAUDE.md')?.match(/@AGENTS\.md/g)?.length, 1);
    // Side data: outside the repo, by id, with where it came from.
    const side = w.rules.side();
    assert.deepEqual(side.rules[first.rule?.id as string]?.source, {
      sessionId: 'c1',
      message: 'Do not add moment.js.',
    });
    assert.ok(!fs.existsSync(path.join(w.root, '.yamori', 'rules')));
    assert.ok(fs.existsSync(path.join(w.dir, 'home', 'rules')));
    // The person stages and commits; Yamori never does.
    assert.match(w.status(), /^\?\? AGENTS\.md$/m);
    assert.match(w.status(), /^\?\? CLAUDE\.md$/m);
  } finally {
    w.cleanup();
  }
  // No CLAUDE.md: none is made; one holding only the import is offered.
  const bare = repo();
  try {
    const added = bare.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    assert.equal(bare.read('CLAUDE.md'), undefined);
    assert.deepEqual(added.claude, { action: 'offer', text: '@AGENTS.md\n' });
  } finally {
    bare.cleanup();
  }
});

test('5: undo puts back the exact bytes of every file it wrote (a created file goes away); after a hand edit it refuses', () => {
  const w = repo({ 'AGENTS.md': '# Ledgerly\n\nAgents: be brief.', 'CLAUDE.md': '# Ledgerly\n' });
  try {
    const added = w.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    assert.equal(w.rules.undo(added.undo as never).ok, true);
    assert.equal(w.read('AGENTS.md'), '# Ledgerly\n\nAgents: be brief.');
    assert.equal(w.read('CLAUDE.md'), '# Ledgerly\n');
    const again = w.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    fs.appendFileSync(path.join(w.root, 'AGENTS.md'), '\nMy own note.\n');
    const refused = w.rules.undo(again.undo as never);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'changed');
    assert.match(refused.message ?? '', /changed since/);
    assert.match(w.read('AGENTS.md') ?? '', /My own note\./, 'your edit is kept');
  } finally {
    w.cleanup();
  }
  const fresh = repo();
  try {
    const added = fresh.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    assert.equal(fresh.rules.undo(added.undo as never).ok, true);
    assert.equal(fresh.read('AGENTS.md'), undefined, 'created, then gone again');
  } finally {
    fresh.cleanup();
  }
});

test('8: a rule you delete by hand is a tombstone: a suggestion does not bring it back; your click does', () => {
  const w = repo();
  try {
    w.rules.add('Keep amounts in cents.', 'repo', { source: 'click' });
    w.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    const text = w.read('AGENTS.md') as string;
    fs.writeFileSync(
      path.join(w.root, 'AGENTS.md'),
      text.replace(/- Keep amounts in cents\. <!--y:[0-9a-f]{4}-->\n/, '').replace('Ask before', 'Always ask before'),
    );
    const now = w.rules.read();
    assert.deepEqual(
      now.rules.map((rule) => rule.text),
      ['Always ask before adding a package.'],
      'a hand edit shows after a fresh read',
    );
    assert.deepEqual(
      w.rules.side().tombstones.map((stone) => stone.text),
      ['Keep amounts in cents.'],
    );
    const suggested = w.rules.add('Keep amounts in cents.', 'repo', { source: 'suggestion' });
    assert.equal(suggested.ok, false);
    assert.equal(suggested.reason, 'tombstoned');
    assert.equal(w.rules.add('Keep amounts in cents.', 'repo', { source: 'click' }).ok, true);
    assert.deepEqual(w.rules.side().tombstones, [], 'your click lifts it');
  } finally {
    w.cleanup();
  }
});

test('11: Restricted Mode or a read-only file: nothing is written, and the result says why', () => {
  const w = repo({ 'AGENTS.md': '# Ledgerly\n' });
  try {
    w.distrust();
    const restricted = w.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    assert.deepEqual([restricted.ok, restricted.reason], [false, 'restricted']);
    assert.match(restricted.message ?? '', /Restricted Mode/);
    assert.equal(w.read('AGENTS.md'), '# Ledgerly\n');
    // The rules can still be read (and a preview shown) in Restricted Mode.
    assert.equal(w.rules.read().ok, true);
  } finally {
    w.cleanup();
  }
  const locked = repo({ 'AGENTS.md': '# Ledgerly\n' });
  try {
    fs.chmodSync(path.join(locked.root, 'AGENTS.md'), 0o444);
    const result = locked.rules.add('Ask before adding a package.', 'repo', { source: 'click' });
    assert.deepEqual([result.ok, result.reason], [false, 'read-only']);
    assert.match(result.message ?? '', /read-only/);
    assert.equal(locked.read('AGENTS.md'), '# Ledgerly\n');
  } finally {
    fs.chmodSync(path.join(locked.root, 'AGENTS.md'), 0o644);
    locked.cleanup();
  }
});

test('the preview is the exact diff a write would make, and writes nothing', () => {
  const w = repo({ 'CLAUDE.md': '# Ledgerly\n' });
  try {
    const preview = w.rules.preview('Ask before adding a package.', { folder: 'src/billing/' });
    assert.equal(w.read('AGENTS.md'), undefined);
    const written = w.rules.add('Ask before adding a package.', { folder: 'src/billing/' }, { source: 'click' });
    assert.equal(preview.diff, written.diff, 'what you saw is what was written');
    assert.match(preview.diff ?? '', /### When working in src\/billing\//);
  } finally {
    w.cleanup();
  }
});
