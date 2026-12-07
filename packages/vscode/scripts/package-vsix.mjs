// Builds the VSIX from a staged copy of the extension.
//
// npm workspaces need unique package names, and the core package will be
// `yamori` on npm, so the extension is `yamori-vscode` in this repo. Its
// Marketplace ID must stay `cowana-ai.yamori` or every install is orphaned.
// So we copy what the manifest's `files` lists into `.vsix-stage/`, write a
// package.json there named `yamori`, and run vsce from that folder.
//
// Each `files` entry is taken from packages/vscode/ when it exists there,
// otherwise from the repo root (README, LICENSE, HISTORY, examples). CHANGELOG.md is
// always the root one: packages/vscode/CHANGELOG.md is changesets' own record.
// main() bundles dist/ first (esbuild.mjs); stage() copies what is there.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../esbuild.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_DIR = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
export const MARKETPLACE_NAME = 'yamori';
const BASE_CONTENT_URL = 'https://github.com/cowana-ai/yamori/blob/main';
const BASE_IMAGES_URL = 'https://raw.githubusercontent.com/cowana-ai/yamori/main';
// The pinned vsce from devDependencies (not `npx --yes`, which takes whatever is latest).
export const VSCE = fileURLToPath(import.meta.resolve('@vscode/vsce/vsce'));

// Taken from the repo root even when packages/vscode has a file of that name.
const FROM_ROOT = new Set(['CHANGELOG.md']);

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

// Copies the extension into `stageDir` and returns the staged manifest.
export async function stage(stageDir = path.join(REPO_ROOT, '.vsix-stage')) {
  const manifest = JSON.parse(await fs.readFile(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
  await fs.rm(stageDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });
  for (const entry of manifest.files || []) {
    const rel = entry.replace(/\/+$/, '');
    const fromPackage = path.join(PACKAGE_DIR, rel);
    const source = !FROM_ROOT.has(rel) && (await exists(fromPackage)) ? fromPackage : path.join(REPO_ROOT, rel);
    if (!(await exists(source)))
      throw new Error(
        `package-vsix: "${entry}" from package.json files was not found in packages/vscode or the repo root`,
      );
    const target = path.join(stageDir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.cp(source, target, { recursive: true });
  }
  // `private` keeps the workspace package off npm; the Marketplace manifest doesn't need it.
  const { private: _private, ...published } = manifest;
  const staged = { ...published, name: MARKETPLACE_NAME };
  await fs.writeFile(path.join(stageDir, 'package.json'), JSON.stringify(staged, null, 2) + '\n');
  return { stageDir, manifest: staged };
}

async function main() {
  const args = process.argv.slice(2);
  await build();
  const { stageDir, manifest } = await stage();
  const out = path.join(REPO_ROOT, `${MARKETPLACE_NAME}-${manifest.version}.vsix`);
  const vsce = [
    VSCE,
    'package',
    '--no-dependencies',
    '--baseContentUrl',
    BASE_CONTENT_URL,
    '--baseImagesUrl',
    BASE_IMAGES_URL,
    '--out',
    out,
    ...args,
  ];
  const result = spawnSync(process.execPath, vsce, { cwd: stageDir, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(
    `package-vsix: ${path.relative(REPO_ROOT, out)} (${manifest.publisher}.${manifest.name} ${manifest.version})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
