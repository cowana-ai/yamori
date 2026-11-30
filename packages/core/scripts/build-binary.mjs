// The single-file `yamori` binaries (core spec C11): `bun build --compile` of
// src/binary.mjs for each target, with the tree-sitter runtime and grammars embedded.
// Run from packages/core: `npm run build:binary` (every target) or
// `npm run build:binary -- darwin-arm64 linux-x64` (some). Needs Bun: $BUN, else `bun`
// on PATH. Writes dist-bin/yamori-<target>[.exe] and dist-bin/SHA256SUMS.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'windows-x64'];

const CORE = path.join(import.meta.dirname, '..');
const OUT = path.join(CORE, 'dist-bin');
const bun = process.env.BUN || 'bun';
const windows = process.platform === 'win32';

const asked = process.argv.slice(2);
const unknown = asked.filter((target) => !TARGETS.includes(target));
if (unknown.length) {
  console.error(`build-binary: unknown target ${unknown.join(', ')}; use ${TARGETS.join(', ')}`);
  process.exit(2);
}
const targets = asked.length ? asked : TARGETS;

// The prompts and tool docs are generated files the binary imports.
execFileSync(windows ? 'npm.cmd' : 'npm', ['run', 'gen'], { cwd: CORE, stdio: 'inherit', shell: windows });
fs.mkdirSync(OUT, { recursive: true });

// x64 uses Bun's baseline build: the default one needs AVX2, which some VMs and older
// CPUs lack (it crashed under emulation without it).
const bunTarget = (target) => `bun-${target}${target.endsWith('-x64') ? '-baseline' : ''}`;

// Earlier entries stay, so building one target at a time keeps every sum.
const sumsFile = path.join(OUT, 'SHA256SUMS');
const sums = new Map(
  (fs.existsSync(sumsFile) ? fs.readFileSync(sumsFile, 'utf8') : '')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([hash, file]) => hash && file && fs.existsSync(path.join(OUT, file)))
    .map(([hash, file]) => [file, hash]),
);
for (const target of targets) {
  const file = `yamori-${target}${target.startsWith('windows') ? '.exe' : ''}`;
  const outfile = path.join(OUT, file);
  console.log(`build-binary: ${file}`);
  execFileSync(
    bun,
    ['build', '--compile', '--minify', `--target=${bunTarget(target)}`, 'src/binary.mjs', '--outfile', outfile],
    { cwd: CORE, stdio: 'inherit', shell: windows },
  );
  const hash = crypto.createHash('sha256').update(fs.readFileSync(outfile)).digest('hex');
  sums.set(file, hash);
  console.log(`build-binary: ${file} ${(fs.statSync(outfile).size / 1e6).toFixed(1)} MB`);
}
const lines = [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([file, hash]) => `${hash}  ${file}`);
fs.writeFileSync(sumsFile, `${lines.join('\n')}\n`);
