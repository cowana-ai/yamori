// File texts kept between reads: read again only after the file changed on disk, even when an
// edit keeps its size and its modification time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTextCache } from '../src/stages/text-cache.ts';

test('a kept text is read again after any change: same size, modification time set back, file replaced, deleted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-text-cache-'));
  try {
    const file = path.join(root, 'notes.md');
    fs.writeFileSync(file, 'one');
    const texts = createTextCache();
    assert.equal(texts.read(root, 'notes.md'), 'one');
    assert.equal(texts.read(root, 'notes.md'), 'one');
    assert.equal(texts.size, 1);

    // Same size, and its modification time set back as a copy that keeps times would: the change
    // time still moves.
    const { atime, mtime } = fs.statSync(file);
    fs.writeFileSync(file, 'two');
    fs.utimesSync(file, atime, mtime);
    assert.equal(texts.read(root, 'notes.md'), 'two');

    // Replaced by another file of the same size and times.
    const other = path.join(root, 'other.md');
    fs.writeFileSync(other, 'six');
    fs.utimesSync(other, atime, mtime);
    fs.renameSync(other, file);
    assert.equal(texts.read(root, 'notes.md'), 'six');

    fs.rmSync(file);
    assert.equal(texts.read(root, 'notes.md'), undefined);
    assert.equal(texts.size, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('past its limit the cache starts over and still reads right', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-text-cache-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/a.py'), 'a = 1\n');
    fs.writeFileSync(path.join(root, 'src/b.py'), 'b = 22\n');
    const texts = createTextCache(10);
    assert.equal(texts.read(root, 'src/a.py'), 'a = 1\n');
    assert.equal(texts.read(root, 'src/b.py'), 'b = 22\n');
    assert.equal(texts.size, 1, 'the first text went when the second passed the limit');
    assert.equal(texts.read(root, 'src/a.py'), 'a = 1\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
