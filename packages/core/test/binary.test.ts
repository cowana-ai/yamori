// The single-file binary's pieces that run without Bun (core spec C11): every
// tree-sitter asset is embedded, and the Homebrew formula names each release file with
// its sum. The binary itself is checked by scripts/binary-smoke.mjs in CI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const CORE = path.join(import.meta.dirname, '..');

test('the binary embeds every tree-sitter asset core ships', () => {
  const entry = fs.readFileSync(path.join(CORE, 'src', 'binary.mjs'), 'utf8');
  const shipped = fs.readdirSync(path.join(CORE, 'assets', 'tree-sitter')).filter((file) => file !== 'LICENSE');
  for (const file of shipped) {
    assert.match(
      entry,
      new RegExp(`'\\.\\./assets/tree-sitter/${file.replace('.', '\\.')}' with \\{ type: 'file' \\}`),
      file,
    );
    assert.match(entry, new RegExp(`'${file.replace('.', '\\.')}': `), `${file} is extracted`);
  }
});

test('the Homebrew formula points each platform at its release file and sum', async () => {
  const script = path.join(CORE, 'scripts', 'homebrew-formula.mjs');
  // A file URL: a Windows path is not a valid import specifier.
  const { formula } = await import(pathToFileURL(script).href);
  const hash = (n: number) => String(n).repeat(64);
  const files = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'];
  const sums = files
    .map((target, n) => `${hash(n + 1)}  yamori-${target}${target.startsWith('windows') ? '.exe' : ''}`)
    .join('\n');
  const text: string = formula('0.2.0', sums);
  assert.match(text, /^class Yamori < Formula$/m);
  assert.match(text, /version "0\.2\.0"/);
  const url = (target: string) =>
    `https://github.com/cowana-ai/yamori/releases/download/yamori%400.2.0/yamori-${target}`;
  files.slice(0, 4).forEach((target, n) => {
    assert.ok(text.includes(`url "${url(target)}"\n      sha256 "${hash(n + 1)}"`), target);
  });
  assert.ok(!text.includes('windows'));
  assert.match(text, /on_macos do\n {4}on_arm do/);
  assert.match(text, /bin\.install Dir\["yamori-\*"\]\.first => "yamori"/);
  assert.throws(() => formula('0.2.0', sums.split('\n').slice(1).join('\n')), /darwin-arm64/);
  assert.throws(() => formula('latest', sums), /not a version/);
});
