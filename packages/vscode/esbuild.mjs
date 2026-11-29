// Bundles the extension into dist/ for the VSIX:
//   dist/extension.js   the extension (CommonJS, `vscode` external)
//   dist/mcp.js         Yamori's knowledge server, started by agents
//   dist/vendor/        webview libraries and the tree-sitter runtime + grammars
//   dist/prompts/       Markdown prompts and JSON tool descriptions
//   dist/runner/        trace.py (runs a test, only behind workspace trust)
// src/paths.js finds these files; esbuild defines YAMORI_BUNDLE so it knows.
//
// npm run build            build once
// npm run build -- --watch rebuild on change (for a development host)

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));

// Build-only dependencies are required inside `require.main === module` blocks
// (src/ai/schemas.js, src/project/graph.js) that never run in the bundle.
const EXTERNAL = ['vscode', 'ajv', 'ajv/*', 'esbuild', '@vscode/tree-sitter-wasm', '@vscode/tree-sitter-wasm/*'];

function options(outdir) {
  return {
    absWorkingDir: PACKAGE_DIR,
    entryPoints: { extension: 'src/extension.js', mcp: 'scripts/mcp-entry.cjs' },
    outdir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: EXTERNAL,
    define: { YAMORI_BUNDLE: 'true' },
    // Readable stack traces, and webview scripts built with Function.prototype.toString.
    minify: false,
    keepNames: false,
    metafile: true,
    logLevel: 'warning',
  };
}

async function copyAssets(outdir) {
  await fs.cp(path.join(PACKAGE_DIR, 'vendor'), path.join(outdir, 'vendor'), { recursive: true });
  await fs.cp(path.join(PACKAGE_DIR, 'src', 'prompts'), path.join(outdir, 'prompts'), {
    recursive: true,
    filter: (source) => !source.endsWith('.js'),
  });
  await fs.mkdir(path.join(outdir, 'runner'), { recursive: true });
  await fs.copyFile(path.join(PACKAGE_DIR, 'src', 'runner', 'trace.py'), path.join(outdir, 'runner', 'trace.py'));
}

// Builds into `outdir` (default packages/vscode/dist) and returns esbuild's metafile.
export async function build({ outdir = path.join(PACKAGE_DIR, 'dist') } = {}) {
  await fs.rm(outdir, { recursive: true, force: true });
  const result = await esbuild.build(options(outdir));
  await copyAssets(outdir);
  return result.metafile;
}

async function watch() {
  const outdir = path.join(PACKAGE_DIR, 'dist');
  await fs.rm(outdir, { recursive: true, force: true });
  await copyAssets(outdir);
  const context = await esbuild.context(options(outdir));
  await context.watch();
  console.error('esbuild: watching src/ (assets are copied once; restart after changing prompts or vendor/)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const run = process.argv.includes('--watch') ? watch() : build();
  run.catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
