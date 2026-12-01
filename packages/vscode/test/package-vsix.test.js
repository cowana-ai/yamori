const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('the staged VSIX manifest keeps the Marketplace ID cowana-ai.yamori and ships every listed file', async () => {
  const { stage, PACKAGE_DIR } = await import('../scripts/package-vsix.mjs');
  const { build } = await import('../esbuild.mjs');
  await build();
  const repoManifest = require('../package.json');
  assert.equal(repoManifest.name, 'yamori-vscode', 'the workspace name stays unique next to the core package');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-vsix-'));
  try {
    const { manifest } = await stage(dir);
    const written = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    for (const staged of [manifest, written]) {
      assert.equal(staged.name, 'yamori');
      assert.equal(staged.publisher, 'cowana-ai');
      assert.equal(staged.version, repoManifest.version);
      assert.equal(staged.main, repoManifest.main);
    }
    // Only the name changes (and `private`, which keeps the workspace package off npm, is
    // dropped); everything VS Code reads stays as in the repo manifest.
    const { private: _private, ...published } = repoManifest;
    assert.equal(repoManifest.private, true, 'the extension is never published to npm');
    assert.equal(written.private, undefined);
    assert.deepEqual({ ...written, name: repoManifest.name }, published);
    for (const file of [
      'dist/extension.js',
      'dist/yamori.mjs',
      'dist/assets/tree-sitter/tree-sitter.cjs',
      'dist/runner/trace.py',
      'media/yamori.png',
      'media/yamori-icons.woff',
      'examples/demo.py',
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
      'HISTORY.md',
    ]) {
      await fs.access(path.join(dir, file));
    }
    await fs.access(path.join(dir, repoManifest.main));
    assert.equal(path.basename(PACKAGE_DIR), 'vscode');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
