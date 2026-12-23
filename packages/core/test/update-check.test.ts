// "Yamori 0.3.0 is out" (cli/update-check.ts): at most one registry request a day, the notice
// at most once a day per version, with the command that updates this copy; never for scripts,
// CI, --json or --quiet, a source checkout or npx, or when turned off. A scripted registry and
// a temp cache only: no request leaves the machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newer, startUpdateCheck, updateCommand } from '../src/cli/update-check.ts';

const DAY = 24 * 3600_000;
const temp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-update-')), 'update-check.json');

test('newer: only a higher released version', () => {
  assert.equal(newer('0.3.0', '0.2.0'), true);
  assert.equal(newer('0.2.10', '0.2.9'), true);
  assert.equal(newer('1.0.0', '0.9.9'), true);
  assert.equal(newer('0.2.0', '0.2.0'), false);
  assert.equal(newer('0.1.9', '0.2.0'), false);
  assert.equal(newer('0.3.0-beta.1', '0.2.0'), false, 'a pre-release is not offered');
  assert.equal(newer('nonsense', '0.2.0'), false);
});

test('the command that updates this copy: npm, Homebrew, the binary; none for a source checkout or npx', () => {
  assert.equal(updateCommand('/usr/local/lib/node_modules/yamori/dist/bin.js', undefined), 'npm i -g yamori@latest');
  // npm's global folder under Homebrew's Node.
  assert.equal(updateCommand('/opt/homebrew/lib/node_modules/yamori/dist/bin.js', undefined), 'npm i -g yamori@latest');
  assert.equal(updateCommand(undefined, '/opt/homebrew/Cellar/yamori/0.2.0/bin/yamori'), 'brew upgrade yamori');
  assert.match(
    updateCommand(undefined, '/Users/dev/bin/yamori') ?? '',
    /github\.com\/cowana-ai\/yamori\/releases\/latest/,
  );
  assert.equal(updateCommand('/Users/dev/.npm/_npx/abc/node_modules/yamori/dist/bin.js', undefined), undefined);
  assert.equal(updateCommand('/Users/dev/yamori/packages/core/src/bin.ts', undefined), undefined);
});

test('one request a day, the notice once a day per version, and none when it is up to date', async () => {
  const file = temp();
  let asks = 0;
  const check = (now: number, latest = '0.3.0') =>
    startUpdateCheck({
      argv: ['explain', 'src/refunds.py'],
      env: {},
      isTTY: true,
      now,
      current: '0.2.0',
      command: 'npm i -g yamori@latest',
      file,
      configUpdateCheck: undefined,
      fetchLatest: async () => {
        asks++;
        return latest;
      },
    });
  const t = Date.parse('2026-12-08T09:00:00Z');
  assert.equal(await check(t)?.(1000), 'Yamori 0.3.0 is out (you have 0.2.0). To update: npm i -g yamori@latest');
  assert.equal(asks, 1);
  assert.equal(await check(t + 3600_000)?.(1000), undefined, 'said today already');
  assert.equal(asks, 1, 'asked once today');
  assert.equal(
    await check(t + DAY + 1000)?.(1000),
    'Yamori 0.3.0 is out (you have 0.2.0). To update: npm i -g yamori@latest',
  );
  assert.equal(asks, 2, 'asked again the next day');
  assert.equal(await check(t + 2 * DAY + 2000, '0.2.0')?.(1000), undefined, 'up to date: nothing');
});

test('offline: no notice, and not asked again until tomorrow', async () => {
  const file = temp();
  let asks = 0;
  const options = {
    argv: ['stages'],
    env: {},
    isTTY: true,
    current: '0.2.0',
    command: 'npm i -g yamori@latest',
    file,
    configUpdateCheck: undefined,
    fetchLatest: async () => {
      asks++;
      throw new Error('offline');
    },
  };
  const t = Date.now();
  assert.equal(await startUpdateCheck({ ...options, now: t })?.(1000), undefined);
  assert.equal(await startUpdateCheck({ ...options, now: t + 60_000 })?.(1000), undefined);
  assert.equal(asks, 1);
});

test('never for scripts, CI, --json or --quiet, a copy that cannot update itself, or when turned off', () => {
  const base = {
    argv: ['stages'],
    env: {},
    isTTY: true,
    command: 'npm i -g yamori@latest',
    file: temp(),
    configUpdateCheck: undefined,
    fetchLatest: async () => '9.9.9',
  };
  assert.equal(startUpdateCheck({ ...base, isTTY: false }), undefined, 'not a terminal');
  assert.equal(startUpdateCheck({ ...base, env: { CI: 'true' } }), undefined, 'CI');
  assert.equal(startUpdateCheck({ ...base, env: { YAMORI_NO_UPDATE_CHECK: '1' } }), undefined, 'turned off');
  assert.equal(startUpdateCheck({ ...base, argv: ['stages', '--json'] }), undefined, '--json');
  assert.equal(startUpdateCheck({ ...base, argv: ['stages', '--quiet'] }), undefined, '--quiet');
  assert.equal(startUpdateCheck({ ...base, configUpdateCheck: false }), undefined, 'updateCheck false');
  assert.equal(startUpdateCheck({ ...base, command: undefined }), undefined, 'a source checkout or npx');
  assert.ok(startUpdateCheck(base), 'otherwise it runs');
});
