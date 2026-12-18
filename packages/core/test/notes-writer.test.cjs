'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { available, openStageDb, closeStageDb } = require('../src/stages/db.ts');
const { claimNotes, newNotesLease, releaseNotes, writtenElsewhere, NOTES_LEASE_MS } = require('../src/stages/notes-writer.ts');
const { Vault } = require('../src/stages/vault.ts');

const skip = !available() && 'node:sqlite is not available in this runtime';

test('one notes writer per folder: others are told it is taken until it is given back, runs out or its process is gone', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-notes-lease-')), file = path.join(dir, 'yamori.db');
  const db = openStageDb(file), notes = path.join(dir, 'notes'), other = path.join(dir, 'vault');
  try {
    const first = newNotesLease(), second = newNotesLease(), now = Date.now();
    assert.equal(claimNotes(db, notes, first, { now }), 'held');
    assert.equal(claimNotes(db, notes, first, { now: now + 1000 }), 'held', 'the holder renews it');
    assert.equal(claimNotes(db, notes, second, { now: now + 2000 }), 'taken');
    assert.equal(writtenElsewhere(db, notes, second, now + 2000), true);
    assert.equal(writtenElsewhere(db, notes, first, now + 2000), false);
    assert.equal(claimNotes(db, other, second, { now }), 'held', 'another notes folder has its own writer');
    // A holder that stopped beating loses it.
    assert.equal(claimNotes(db, notes, second, { now: now + 1000 + NOTES_LEASE_MS + 1 }), 'held');
    assert.equal(claimNotes(db, notes, first, { now: now + 1000 + NOTES_LEASE_MS + 2 }), 'taken', 'and does not get it back by beating again');
    // An explicit Update notes takes it at once.
    assert.equal(claimNotes(db, notes, first, { force: true, now: now + NOTES_LEASE_MS + 3000 }), 'held');
    // Only the holder gives it back.
    releaseNotes(db, notes, second);
    assert.equal(claimNotes(db, notes, second, { now: now + NOTES_LEASE_MS + 4000 }), 'taken');
    releaseNotes(db, notes, first);
    assert.equal(claimNotes(db, notes, second, { now: now + NOTES_LEASE_MS + 4000 }), 'held');
    // A holder whose process is gone (it quit without giving it back) loses it at once.
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    db.setMeta('notes_writer:' + notes, JSON.stringify({ id: 'quit', pid: gone, at: Date.now() }));
    assert.equal(claimNotes(db, notes, first), 'held');
    assert.equal(db.rev(), 0, 'the lease is not map data: open maps are not told to ask again');
  } finally { closeStageDb(file); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('the notes watcher tells a person\'s edit from Yamori\'s own writes, from this process or another', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-notes-edit-'));
  try {
    const mine = new Vault({ root }), theirs = new Vault({ root }), file = path.join(mine.dir, 'Part', 'Step.md');
    const front = { type: 'step', part: 'Part', workflow: 'part', stage_id: 'step', name: 'Step' };
    mine.write(file, front, '# Step\n\nReads the inbox.');
    mine.remember();
    assert.deepEqual(mine.edited([file]), [], 'its own write');
    // Another Yamori writes its own version of the managed section, with a new `updated:`.
    theirs.write(file, front, '# Step\n\nReads the inbox.\n\n- [[Code/inbox.py|inbox.py]]');
    assert.match(fs.readFileSync(file, 'utf8'), /inbox\.py/);
    assert.deepEqual(mine.edited([file]), [], 'another Yamori\'s write');
    // A person's text, a person's rename.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '- Keep replies short.\n');
    assert.deepEqual(mine.edited([file]), [file], 'free text');
    assert.deepEqual(mine.edited([file]), [], 'counted once');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('name: Step\n', 'name: Read mail\n'));
    assert.deepEqual(mine.edited([file]), [file], 'a rename in front matter');
    // A new note Yamori wrote elsewhere has no text of a person's; one a person made does.
    const fresh = path.join(mine.dir, 'Part', 'Next.md'), own = path.join(mine.dir, 'Ideas.md');
    theirs.write(fresh, { ...front, stage_id: 'next', name: 'Next' }, '# Next');
    fs.writeFileSync(own, '# Ideas\n\nCache the scores.\n');
    assert.deepEqual(mine.edited([fresh, own, path.join(mine.dir, 'notes.txt')]), [own]);
    // A note that went away, and archived notes, are not edits.
    fs.rmSync(fresh);
    fs.mkdirSync(path.join(mine.dir, '_archive'), { recursive: true });
    fs.writeFileSync(path.join(mine.dir, '_archive', 'Old.md'), 'Old text\n');
    assert.deepEqual(mine.edited([fresh, path.join(mine.dir, '_archive', 'Old.md')]), []);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
