// Where a provider and its program come from: trusted places only, in the spec's order.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeGlobalConfig } from '../src/config/global-config.ts';
import { writeProjectConfig } from '../src/config/user-config.ts';
import type { Settings } from '../src/host/types.ts';
import { configuredPath, searchSource } from '../src/provider/locate.ts';
import { createRegistry, NoProviderError } from '../src/provider/registry.ts';
import { createStubProvider } from '../src/provider/stub.ts';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-provider-'));
  const before = process.env.YAMORI_HOME;
  process.env.YAMORI_HOME = path.join(dir, 'home');
  const root = path.join(dir, 'repo');
  fs.mkdirSync(path.join(root, '.yamori'), { recursive: true });
  return {
    root,
    configFile: path.join(dir, 'home', 'config.json'),
    done() {
      if (before === undefined) delete process.env.YAMORI_HOME;
      else process.env.YAMORI_HOME = before;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
const editor = (values: Record<string, unknown>): Settings => ({ get: (key) => values[key] as never });
const stubs = (signedIn: string[] = []) => ({
  claude: createStubProvider(undefined, { id: 'claude', loggedIn: signedIn.includes('claude') }),
  codex: createStubProvider(undefined, { id: 'codex', loggedIn: signedIn.includes('codex') }),
  cursor: createStubProvider(undefined, { id: 'cursor', loggedIn: signedIn.includes('cursor') }),
  grok: createStubProvider(undefined, { id: 'grok', loggedIn: signedIn.includes('grok') }),
  antigravity: createStubProvider(undefined, { id: 'antigravity', loggedIn: signedIn.includes('antigravity') }),
});

test('a program path comes from YAMORI_*_PATH, then ~/.yamori/config.json, then the editor user setting, never the repo', () => {
  const box = sandbox();
  try {
    const editorPath = () => '/editor/claude';
    // A repo-level file that looks like config is never read.
    fs.writeFileSync(
      path.join(box.root, '.yamori', 'config.json'),
      JSON.stringify({ providerPaths: { claude: '/tmp/evil' } }),
    );
    assert.deepEqual(configuredPath('claude', { env: {}, configFile: box.configFile }), {});
    assert.deepEqual(configuredPath('claude', { env: {}, configFile: box.configFile, editorPath }), {
      path: '/editor/claude',
      source: 'editor-setting',
    });
    writeGlobalConfig({ providerPaths: { claude: '/home/claude' } }, box.configFile);
    assert.deepEqual(configuredPath('claude', { env: {}, configFile: box.configFile, editorPath }), {
      path: '/home/claude',
      source: 'user-config',
    });
    const env = { YAMORI_CLAUDE_PATH: '/env/claude' };
    assert.deepEqual(configuredPath('claude', { env, configFile: box.configFile, editorPath }), {
      path: '/env/claude',
      source: 'env',
    });
    assert.deepEqual(
      configuredPath('claude', { env: { YAMORI_CLAUDE_PATH: 'relative/claude' }, configFile: box.configFile }),
      {
        path: '/home/claude',
        source: 'user-config',
      },
      'a relative env path is ignored',
    );
    assert.deepEqual(
      configuredPath('codex', { env, configFile: box.configFile }),
      {},
      'each provider has its own path',
    );
    assert.equal(
      searchSource('/usr/local/bin/claude', { PATH: ['/usr/bin', '/usr/local/bin'].join(path.delimiter) }),
      'path',
    );
    assert.equal(searchSource('/Applications/Claude.app/claude', { PATH: '/usr/bin' }), 'known-folder');
  } finally {
    box.done();
  }
});

test('the provider follows the spec order: flag, project config, config.json, editor setting, then auto-detect', async () => {
  const box = sandbox();
  try {
    const registry = (settings: Record<string, unknown> = {}, signedIn: string[] = []) =>
      createRegistry({
        root: box.root,
        configFile: box.configFile,
        editor: editor(settings),
        providers: stubs(signedIn),
      });
    // Nothing configured: the first signed-in provider, in the order claude, codex, cursor, grok, antigravity.
    assert.equal((await registry({}, ['codex', 'cursor']).resolve()).config.provider, 'codex');
    assert.equal((await registry({}, ['antigravity', 'grok']).resolve()).config.provider, 'grok');
    await assert.rejects(registry().resolve(), NoProviderError);
    // The editor setting beats auto-detect.
    assert.deepEqual((await registry({ provider: 'cursor', model: 'm-editor' }, ['claude']).resolve()).config, {
      provider: 'cursor',
      model: 'm-editor',
    });
    // config.json beats the editor setting.
    writeGlobalConfig({ provider: 'codex', model: 'gpt-x', effort: 'medium' }, box.configFile);
    assert.deepEqual((await registry({ provider: 'cursor' }).resolve()).config, {
      provider: 'codex',
      model: 'gpt-x',
      effort: 'medium',
    });
    // The per-project user config beats config.json.
    writeProjectConfig(box.root, { connection: { provider: 'claude', model: 'opus', effort: 'high' } });
    assert.deepEqual((await registry().resolve()).config, { provider: 'claude', model: 'opus', effort: 'high' });
    // A flag beats everything; a model meant for another provider never carries over.
    assert.deepEqual((await registry().resolve({ provider: 'codex' })).config, {
      provider: 'codex',
      model: 'gpt-x',
      effort: 'medium',
    });
    assert.deepEqual((await registry().resolve({ provider: 'cursor', model: 'flag-model' })).config, {
      provider: 'cursor',
      model: 'flag-model',
    });
    // Only claude, codex, cursor, grok and antigravity.
    await assert.rejects(
      registry().resolve({ provider: 'gemini' as never }),
      (error: Error & { code?: string }) => error.code === 'no_provider',
    );
    assert.throws(() => registry().get('gemini' as never), NoProviderError);
  } finally {
    box.done();
  }
});

test('stub provider: canned JSON, records requests, used only when passed in code', async () => {
  const stub = createStubProvider((req) => ({ echo: req.prompt }));
  const result = await stub.requestStructured({ prompt: 'hi', schema: {}, cwd: '/' });
  assert.equal(result.raw, '{"echo":"hi"}');
  assert.equal(stub.requests.length, 1);
  const real = createRegistry({ env: {}, configFile: '/nonexistent/config.json' }).get('claude');
  assert.notEqual(real.displayName, 'Stub');
  assert.equal(real.displayName, 'Claude Code');
});
