'use strict';
// After an upgrade, an existing user's explanations are still there: the old editor
// cache is copied (never moved) into ~/.yamori/cache once, and stays readable.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { hash } = require('../src/engine/engine.cjs');
const { LocalCache } = require('../src/storage/cache.cjs');
const { migrateCache, clearCache, MIGRATED_FILE } = require('../src/storage/migrate.ts');

const opts = { provider: 'codex', level: 'logic', model: '', effort: 'low', refinementSteps: 0 };
const text = 'def a():\n    return 1\n\ndef b():\n    return 2\n';
const source = { uri: 'file:///proj/a.py', name: 'a.py', language: 'python', text, fullText: text, fullHash: hash(text), startLine: 1, endLine: 6, selected: false, workspace: '/proj', relPath: 'a.py' };
const value = { title: 'Two functions', summary: 'Returns two numbers.', sections: [
  { title: 'First', startLine: 1, endLine: 2, pseudocode: 'Return 1.', lineMap: [{ pseudocodeLine: 1, startLine: 2, endLine: 2 }] },
  { title: 'Second', startLine: 4, endLine: 5, pseudocode: 'Return 2.', lineMap: [{ pseudocodeLine: 1, startLine: 5, endLine: 5 }] }
] };

async function temp() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-migrate-'));
  return { old: path.join(dir, 'globalStorage', 'cowana-ai.yamori', 'cache'), shared: path.join(dir, 'home', 'cache'), cleanup: () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

test('an existing explanation is still an exact hit after the cache moves to ~/.yamori/cache, and the old copy stays', async () => {
  const { old, shared, cleanup } = await temp();
  try {
    await new LocalCache(old).save(source, opts, value, hash('before-upgrade'));
    assert.deepEqual(await migrateCache(old, shared), { migrated: true, from: old });
    const hit = await new LocalCache(shared).exact(source, opts);
    assert.ok(hit, 'the explanation is found in the shared cache with no model call');
    assert.equal(hit.value.sections[0].pseudocode, 'Return 1.');
    assert.ok(await new LocalCache(old).exact(source, opts), 'copied, not moved: the old cache still reads');
    const marker = JSON.parse(await fs.readFile(path.join(shared, MIGRATED_FILE), 'utf8'));
    assert.equal(marker.from, old);
  } finally { await cleanup(); }
});

test('the migration runs once: a second editor, a filled cache, an empty old cache and the same folder all skip it', async () => {
  const { old, shared, cleanup } = await temp();
  try {
    assert.deepEqual(await migrateCache(old, shared), { migrated: false, reason: 'nothing' }, 'no old cache');
    await new LocalCache(old).save(source, opts, value, hash('first'));
    assert.deepEqual(await migrateCache(old, old), { migrated: false, reason: 'nothing' }, 'same folder');
    await fs.mkdir(shared, { recursive: true });
    await fs.writeFile(path.join(shared, 'from-the-cli.json'), '{}');
    assert.deepEqual(await migrateCache(old, shared), { migrated: false, reason: 'filled' }, 'a cache the CLI already filled is left alone');
    assert.deepEqual(await fs.readdir(shared), ['from-the-cli.json']);
    await fs.rm(shared, { recursive: true });
    assert.equal((await migrateCache(old, shared)).migrated, true);
    assert.deepEqual(await migrateCache(old, shared), { migrated: false, reason: 'done' }, 'the next editor finds it done');
    assert.equal((await fs.readdir(path.dirname(shared))).filter(name => name.includes('.migrating-')).length, 0, 'no staging folder left behind');
  } finally { await cleanup(); }
});

test('clearing the cache keeps the marker, so the old editor cache is never copied back', async () => {
  const { old, shared, cleanup } = await temp();
  try {
    await new LocalCache(old).save(source, opts, value, hash('first'));
    await migrateCache(old, shared);
    await clearCache(shared);
    assert.deepEqual(await fs.readdir(shared), [MIGRATED_FILE]);
    assert.deepEqual(await migrateCache(old, shared), { migrated: false, reason: 'done' });
    assert.equal(await new LocalCache(shared).exact(source, opts), undefined, 'cleared stays cleared');
  } finally { await cleanup(); }
});
