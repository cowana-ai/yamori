// ~/.yamori/config.json: known keys checked, unknown keys kept, private files, atomic writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanGlobalConfig, readGlobalConfig, writeGlobalConfig } from '../src/config/global-config.ts';
import { cacheDir, configFile, homeDir, VERSION } from '../src/paths.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-config-'));

test('known keys are checked and unknown keys are kept', () => {
  assert.deepEqual(
    cleanGlobalConfig({
      provider: 'gemini',
      model: 'opus',
      effort: 'turbo',
      providerPaths: { claude: '/opt/claude', codex: 'relative/codex', cursor: 42, other: '/x' },
      sendSource: 'always',
      autoUpdate: 'yes',
      telemetry: false,
    }),
    { model: 'opus', providerPaths: { claude: '/opt/claude' }, telemetry: false },
  );
  assert.deepEqual(cleanGlobalConfig([1, 2]), {});
  assert.deepEqual(
    cleanGlobalConfig({ localAgent: { model: 'qwen3.5-4b', enabled: false, endpoint: 'https://example.test' } }),
    { localAgent: { model: 'qwen3.5-4b', enabled: false } },
  );
  assert.deepEqual(cleanGlobalConfig({ localAgent: { model: '../elsewhere', enabled: 'yes' } }), {});
  assert.deepEqual(cleanGlobalConfig({ provider: 'cursor', effort: 'high', sendSource: 'never', autoUpdate: true }), {
    provider: 'cursor',
    effort: 'high',
    sendSource: 'never',
    autoUpdate: true,
  });
  // The CLI's update notice: on unless false; anything else is dropped.
  assert.deepEqual(cleanGlobalConfig({ updateCheck: false }), { updateCheck: false });
  assert.deepEqual(cleanGlobalConfig({ updateCheck: 'no' }), {});
});

test('a missing or broken file reads as {}; writes merge, remove undefined keys and leave no temp file', () => {
  const dir = temp();
  try {
    const file = path.join(dir, 'home', 'config.json');
    assert.deepEqual(readGlobalConfig(file), {});
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json');
    assert.deepEqual(readGlobalConfig(file), {});
    writeGlobalConfig({ provider: 'claude', model: 'sonnet', custom: 1 }, file);
    writeGlobalConfig({ model: undefined, effort: 'low' }, file);
    assert.deepEqual(readGlobalConfig(file), { provider: 'claude', custom: 1, effort: 'low' });
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['config.json']);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      fs.rmSync(path.dirname(file), { recursive: true });
      writeGlobalConfig({ provider: 'codex' }, file);
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('~/.yamori moves with YAMORI_HOME; core reports its own version', () => {
  const before = process.env.YAMORI_HOME;
  try {
    process.env.YAMORI_HOME = '/tmp/yamori-home-test';
    assert.equal(homeDir(), '/tmp/yamori-home-test');
    assert.equal(cacheDir(), path.join('/tmp/yamori-home-test', 'cache'));
    assert.equal(configFile(), path.join('/tmp/yamori-home-test', 'config.json'));
  } finally {
    if (before === undefined) delete process.env.YAMORI_HOME;
    else process.env.YAMORI_HOME = before;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.equal(VERSION, manifest.version);
});
