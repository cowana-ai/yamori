// The Node host and core's logger.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeGlobalConfig } from '../src/config/global-config.ts';
import { createLogger, LOG_FILE_BYTES } from '../src/host/logger.ts';
import { createNodeHost } from '../src/host/node-host.ts';
import { fsWatcher, NOTHING } from '../src/host/watcher.ts';

test('the logger writes at or above its level, redacts keys, and rotates its file', () => {
  const lines: string[] = [];
  const log = createLogger({ level: 'info', write: (line) => lines.push(line) });
  log.debug('hidden');
  log.info('token sk-abcdef123456 used', { n: 1 });
  log.error('failed', new Error('boom'));
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', / info token \[redacted\] used \{"n":1\}\n$/);
  assert.match(lines[1] ?? '', / error failed boom\n$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-log-'));
  try {
    const file = path.join(dir, 'logs', 'yamori.log');
    const toFile = createLogger({ level: 'warn', file, write: () => {} });
    fs.writeFileSync(file, 'x'.repeat(LOG_FILE_BYTES));
    toFile.warn('after rotation');
    assert.match(fs.readFileSync(file, 'utf8'), /after rotation/);
    assert.equal(fs.statSync(`${file}.1`).size, LOG_FILE_BYTES);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('the Node host reads ~/.yamori/config.json, trusts the folder it runs in and has no secrets store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-host-'));
  try {
    const configFile = path.join(dir, 'config.json');
    writeGlobalConfig({ provider: 'codex' }, configFile);
    const host = createNodeHost({ configFile, log: { write: () => {} } });
    assert.equal(host.settings.get('provider'), 'codex');
    assert.equal(host.trust.isTrusted(), true);
    assert.ok(host.secrets);
    await assert.rejects(
      host.secrets.get('x'),
      (error: Error & { code?: string }) => error.code === 'secrets_unavailable',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('the fs watcher reports changed files, honours ignore and debounce, and throws for a missing folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-watch-'));
  try {
    assert.throws(() => fsWatcher.watch(path.join(dir, 'missing'), { ignore: NOTHING }, () => {}));
    const seen: string[][] = [];
    const handle = fsWatcher.watch(dir, { ignore: /skip/, debounceMs: 50 }, (paths) => seen.push(paths));
    // The OS watch can take a moment to start under load: write until it reports.
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(dir, 'skip.md'), '1');
    for (let i = 0; i < 40 && !seen.flat().some((file) => file.endsWith('note.md')); i++) {
      fs.writeFileSync(path.join(dir, 'note.md'), String(i));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    handle.dispose();
    assert.ok(seen.flat().some((file) => file.endsWith('note.md')));
    assert.ok(!seen.flat().some((file) => file.endsWith('skip.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
