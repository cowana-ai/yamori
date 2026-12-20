// The map's trust stamps with no local agent (stages/staleness.ts): a mapped file seen with
// another digest than the map's is stamped; seen as the map has it, the stamp settles. And which
// functions really changed between two versions of a file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { available } from '../src/stages/db.ts';
import { digestOf, symbolChanges, TouchedStore } from '../src/stages/staleness.ts';

const require = createRequire(import.meta.url);
const project = require('../src/project/graph.cjs');
const skip = !available() && 'node:sqlite is not available in this runtime';

test('TouchedStore.see: stamped when the map has another digest, kept when nothing moved, settled when the file is as mapped again', {
  skip,
}, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-touched-')));
  const store = new TouchedStore(root);
  try {
    assert.equal(store.see('a.py', 'new', []), false, 'an unmapped file is never stamped');
    assert.equal(store.see('a.py', 'new', ['old'], 1000), true);
    assert.deepEqual({ ...store.touched('a.py') }, { hash: 'new', at: 1000 });
    assert.equal(store.see('a.py', 'new', ['old'], 2000), false, 'the same version: the stamp keeps its time');
    assert.equal(store.see('a.py', 'newer', ['old'], 3000), true);
    assert.equal(store.touched('a.py')?.at, 3000);
    // The map read this version: the stamp already has its digest, so it no longer says behind.
    assert.equal(store.see('a.py', 'newer', ['newer'], 4000), false);
    // The file went back to what the map has: the stamp takes that digest, keeping when it changed.
    assert.equal(store.see('a.py', 'old', ['old'], 5000), true);
    assert.deepEqual({ ...store.touched('a.py') }, { hash: 'old', at: 3000 });
    assert.equal(store.see('a.py', 'old', ['old'], 6000), false);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('digestOf reads the file as the map does; a missing file is "removed"', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-digest-')));
  fs.writeFileSync(path.join(root, 'a.py'), 'def a():\n    return 1\n');
  assert.match(digestOf(root, 'a.py'), /^[0-9a-f]{64}$/);
  assert.equal(digestOf(root, 'gone.py'), 'removed');
});

test('symbolChanges: a function whose code changed, not one whose blank lines or trailing spaces did', async () => {
  const before = 'def a():\n    return 1\n\n\ndef b():\n    return 2\n';
  const after = 'def a():\n    return 1   \n\n\n\ndef b():\n    return 3\n';
  const changed = await symbolChanges('m.py', before, after, new project.Indexer());
  assert.deepEqual([...changed.keys()], ['b']);
});
