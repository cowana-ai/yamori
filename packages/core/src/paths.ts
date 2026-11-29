// Where core keeps things: per-user state (~/.yamori, or $YAMORI_HOME) and its own
// assets (the tree-sitter runtime and grammars). The only module that looks at
// import.meta.url, so bundling core into CommonJS or a binary changes one place.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Set by a bundler (the VS Code extension's esbuild.mjs): the assets folder, relative
// to the bundle file. Undefined when core runs from source or from its npm build.
declare const YAMORI_BUNDLE_ASSETS: string | undefined;

// Core's own version. A test keeps it equal to package.json.
export const VERSION = '0.1.0';

let assets: string | undefined;
let client: string | undefined;
let home: string | undefined;

// A host can point core at its own assets folder, and name the client version core
// reports to provider CLIs (the extension reports its own version, as it always has).
export function configure(options: { assetsDir?: string; clientVersion?: string; home?: string }): void {
  if (options.home !== undefined) home = options.home;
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

export function clientVersion(): string {
  return client ?? VERSION;
}
