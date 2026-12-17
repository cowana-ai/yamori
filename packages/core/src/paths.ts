// Where core keeps things: per-user state (~/.yamori, or $YAMORI_HOME) and its own
// assets (the tree-sitter runtime and grammars). The only module that looks at
// import.meta.url, so bundling core into CommonJS or a binary changes one place.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Set by a bundler (the VS Code extension's esbuild.mjs): the assets folder, relative
// to the bundle file. Undefined when core runs from source or from its npm build.
declare const YAMORI_BUNDLE_ASSETS: string | undefined;

// Core's own version. A test keeps it equal to package.json.
export const VERSION = '0.3.9';

let assets: string | undefined;
let client: string | undefined;
let home: string | undefined;
let binary: string | undefined;

// A host can point core at its own assets folder, and name the client version core
// reports to provider CLIs (the extension reports its own version, as it always has).
// The single-file binary (binary.mjs) also names itself, so `yamori install` registers
// that file with agents instead of npx.
export function configure(options: {
  assetsDir?: string;
  clientVersion?: string;
  home?: string;
  binary?: string;
}): void {
  if (options.home !== undefined) home = options.home;
  if (options.binary !== undefined) binary = options.binary;
  if (options.assetsDir !== undefined) assets = options.assetsDir;
  if (options.clientVersion !== undefined) client = options.clientVersion;
}

// ~/.yamori, or $YAMORI_HOME (or openYamori's `home`). YAMORI_USER_DIR (the earlier name,
// used by tests) also works.
export function homeDir(): string {
  return home || process.env.YAMORI_HOME || process.env.YAMORI_USER_DIR || path.join(os.homedir(), '.yamori');
}
export const cacheDir = (): string => path.join(homeDir(), 'cache');
export const configFile = (): string => path.join(homeDir(), 'config.json');
export const logDir = (): string => path.join(homeDir(), 'logs');

function defaultAssets(): string {
  if (typeof YAMORI_BUNDLE_ASSETS === 'string') return path.join(__dirname, YAMORI_BUNDLE_ASSETS);
  return fileURLToPath(new URL('../assets/', import.meta.url));
}
export function assetsDir(...parts: string[]): string {
  return path.join(assets ?? defaultAssets(), ...parts);
}

// `yamori serve`, `yamori open` and an agent session's map show the VS Code panel's own
// map page through its launcher: in the npm build, dist/map-host.mjs (bundled by
// scripts/build-map-host.mjs, next to this file's chunk); from the Yamori source checkout,
// packages/vscode/scripts/map-host.mjs. Undefined when core is bundled into the extension
// or built as the single-file binary.
export function mapHostScript(): string | undefined {
  if (typeof YAMORI_BUNDLE_ASSETS === 'string' || binary) return undefined;
  for (const rel of ['./map-host.mjs', '../../vscode/scripts/map-host.mjs']) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

// Node's arguments to start the launcher: the checkout's loads core's TypeScript source, so
// Node strips the types (on by default from Node 23.6; asked for on older 22.x); the npm
// build's is plain JavaScript.
export function mapHostArgs(script: string): string[] {
  const source = !script.endsWith(`${path.sep}dist${path.sep}map-host.mjs`);
  const strips = (process.features as { typescript?: unknown }).typescript;
  return source && !strips ? ['--experimental-strip-types', script] : [script];
}

// Core's own package folder (the npm build's, or packages/core in the checkout) and the
// version its package.json says now. An update under a running server changes these files,
// not VERSION. Undefined when core is bundled into the extension or the single-file binary.
export function installedPackage(): { dir: string; version?: string } | undefined {
  if (typeof YAMORI_BUNDLE_ASSETS === 'string' || binary) return undefined;
  const dir = fileURLToPath(new URL('../', import.meta.url));
  let version: string | undefined;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (manifest?.name === 'yamori' && typeof manifest.version === 'string') version = manifest.version;
  } catch {
    // Gone or half-written mid-update: no version to name.
  }
  return { dir: path.resolve(dir), version };
}

// The binary's own path when core runs as the single-file binary, else undefined.
export function binaryPath(): string | undefined {
  return binary;
}

export function clientVersion(): string {
  return client ?? VERSION;
}
