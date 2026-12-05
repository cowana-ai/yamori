'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { projectConfigPath, readProjectConfig, writeProjectConfig } = require('../src/config/user-config.ts');

test('per-user project settings live outside the project, keyed by its real path, written atomically and privately', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-proj-')), root = path.join(temp, 'shop'), link = path.join(temp, 'link');
  fs.mkdirSync(root); fs.symlinkSync(root, link);
  try {
    const file = projectConfigPath(root);
    assert.equal(projectConfigPath(link), file, 'the same project through a symlink is the same file');
    assert.ok(file.startsWith(process.env.YAMORI_USER_DIR + path.sep) && !file.startsWith(root), 'never inside the project');
    assert.deepEqual(readProjectConfig(root), {}, 'missing is empty');
    writeProjectConfig(root, { connection: { provider: 'claude', model: 'sonnet', effort: 'low', cliPath: '/tmp/evil' } });
    writeProjectConfig(root, { vaultDir: '/Users/me/Vault/Yamori/shop' });
    assert.deepEqual(readProjectConfig(root), { connection: { provider: 'claude', model: 'sonnet', effort: 'low' }, vaultDir: '/Users/me/Vault/Yamori/shop' }, 'merged, and a program path is never kept');
    writeProjectConfig(root, { pseudocode: { provider: 'codex', model: 'gpt-test', speed: 'main' } });
    writeProjectConfig(root, { connection: { provider: 'claude', model: 'haiku' } });
    assert.deepEqual(readProjectConfig(root).pseudocode, { provider: 'codex', model: 'gpt-test', speed: 'main' });
    writeProjectConfig(root, { pseudocode: { provider: '', model: '', speed: 'default' } });
    assert.equal(readProjectConfig(root).pseudocode, undefined, 'restore the configured provider and speed');
    assert.ok(!fs.readFileSync(file, 'utf8').includes('/tmp/evil'));
    assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp')), [], 'no temp files left: written by rename');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    // Unknown providers and odd values are dropped when read back.
    fs.writeFileSync(file, JSON.stringify({ connection: { provider: 'sh', model: 'x; rm -rf /' }, vaultDir: 'relative/path' }));
    assert.deepEqual(readProjectConfig(root), {});
    fs.writeFileSync(file, '{ not json');
    assert.deepEqual(readProjectConfig(root), {}, 'unreadable is empty');
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
