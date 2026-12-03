// Bundles the extension into dist/ for the VSIX:
//   dist/extension.js   the extension (CommonJS, `vscode` external)
//   dist/yamori.mjs     core's `yamori` command (ESM): the MCP server agents start
//   dist/vendor/        webview libraries (CodeMirror, KaTeX, the terminal)
//   dist/assets/        core's tree-sitter runtime and grammars
//   dist/runner/        trace.py (runs a test, only behind workspace trust)
// Core (`yamori`) is bundled from its TypeScript source, prompts included.
// src/paths.js finds these files; esbuild defines YAMORI_BUNDLE so it knows.
//
// npm run build            build once
// npm run build -- --watch rebuild on change (for a development host)

import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));

// Core's prompts module is generated from its Markdown (packages/core/scripts/gen-prompts.mjs).
function generatePrompts() {
  const result = spawnSync(process.execPath, [path.join(PACKAGE_DIR, '..', 'core', 'scripts', 'gen-prompts.mjs')], {
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('gen-prompts failed');
}

// Build-only dependencies are required inside `require.main === module` blocks
// (src/ai/schemas.js, src/project/graph.js) that never run in the bundle.
// yamori/internal/bin is only resolved when the extension runs from source (paths.js).
const EXTERNAL = [
  'vscode',
  'ajv',
  'ajv/*',
  'esbuild',
  '@vscode/tree-sitter-wasm',
  '@vscode/tree-sitter-wasm/*',
  'yamori/internal/bin',
];

function options(outdir) {
  return {
    absWorkingDir: PACKAGE_DIR,
    entryPoints: { extension: 'src/extension.js' },
    outdir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: EXTERNAL,
    // Resolve core to its TypeScript source rather than its npm build.
    conditions: ['source'],
    // YAMORI_BUNDLE: the extension's paths.js; YAMORI_BUNDLE_ASSETS: core's paths.ts.
    define: { YAMORI_BUNDLE: 'true', YAMORI_BUNDLE_ASSETS: '"assets"' },
    // Readable stack traces, and webview scripts built with Function.prototype.toString.
    minify: false,
    keepNames: false,
    metafile: true,
    logLevel: 'warning',
    // core's paths.ts reads import.meta.url only when YAMORI_BUNDLE_ASSETS is unset;
    // here it is defined, so that branch is dead (`if (true) return …`).
    logOverride: { 'empty-import-meta': 'silent' },
  };
}

// dist/yamori.mjs: the MCP SDK is ESM, so core's command is bundled as ESM. Its CommonJS
// parts (the engine, the graph and the tree-sitter runtime they load) get a real require.
function cliOptions(outdir) {
  return {
    ...options(outdir),
    // parse-worker: the code index's parsing thread, found next to yamori.mjs.
    entryPoints: {
      yamori: path.join(PACKAGE_DIR, '..', 'core', 'src', 'bin.ts'),
      'parse-worker': path.join(PACKAGE_DIR, '..', 'core', 'src', 'codeindex', 'parse-worker.ts'),
    },
    outExtension: { '.js': '.mjs' },
    format: 'esm',
    external: ['ajv', 'ajv/*', 'esbuild', '@vscode/tree-sitter-wasm', '@vscode/tree-sitter-wasm/*'],
    define: { YAMORI_BUNDLE_ASSETS: '"assets"' },
    banner: {
      js: [
        "import { createRequire as __yamoriRequire } from 'node:module';",
        "import { fileURLToPath as __yamoriPath } from 'node:url';",
        "import { dirname as __yamoriDirname } from 'node:path';",
        'const require = __yamoriRequire(import.meta.url);',
        'const __filename = __yamoriPath(import.meta.url);',
        'const __dirname = __yamoriDirname(__filename);',
      ].join(' '),
    },
    logOverride: {},
  };
}

async function copyAssets(outdir) {
  await fs.cp(path.join(PACKAGE_DIR, 'vendor'), path.join(outdir, 'vendor'), { recursive: true });
  await fs.cp(
    path.join(PACKAGE_DIR, '..', 'core', 'assets', 'tree-sitter'),
    path.join(outdir, 'assets', 'tree-sitter'),
    {
      recursive: true,
    },
  );
  await fs.mkdir(path.join(outdir, 'runner'), { recursive: true });
  await fs.copyFile(path.join(PACKAGE_DIR, 'src', 'runner', 'trace.py'), path.join(outdir, 'runner', 'trace.py'));
}

// Builds into `outdir` (default packages/vscode/dist) and returns esbuild's metafile.
export async function build({ outdir = path.join(PACKAGE_DIR, 'dist') } = {}) {
  generatePrompts();
  await fs.rm(outdir, { recursive: true, force: true });
  const result = await esbuild.build(options(outdir));
  const cli = await esbuild.build(cliOptions(outdir));
  await copyAssets(outdir);
  return {
    inputs: { ...result.metafile.inputs, ...cli.metafile.inputs },
    outputs: { ...result.metafile.outputs, ...cli.metafile.outputs },
  };
}

async function watch() {
  generatePrompts();
  const outdir = path.join(PACKAGE_DIR, 'dist');
  await fs.rm(outdir, { recursive: true, force: true });
  await copyAssets(outdir);
  const context = await esbuild.context(options(outdir));
  await context.watch();
  const cli = await esbuild.context(cliOptions(outdir));
  await cli.watch();
  console.error('esbuild: watching src/ (assets are copied once; restart after changing vendor/ or the core prompts)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const run = process.argv.includes('--watch') ? watch() : build();
  run.catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
