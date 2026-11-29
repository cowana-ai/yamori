// @ts-check
'use strict';
// Where the extension's own files are, in one place. Run from source (tests, a
// development host), this file is src/paths.js: prompts and the test runner sit
// beside it, vendor/ one level up. In the VSIX, esbuild.mjs bundles the code into
// dist/ and copies dist/prompts, dist/runner and dist/vendor next to it. esbuild
// defines YAMORI_BUNDLE as true there, and only there (see globals.d.ts).
const fs = require('node:fs');
const path = require('node:path');

const bundled = typeof YAMORI_BUNDLE !== 'undefined' && YAMORI_BUNDLE === true;
// src/paths.js and dist/extension.js both sit one level below the package.
const HERE = __dirname;
const PACKAGE_DIR = path.join(HERE, '..');

/** @param {...string} parts */
const vendor = (...parts) => path.join(bundled ? HERE : PACKAGE_DIR, 'vendor', ...parts);
/** @param {...string} parts */
const prompts = (...parts) => path.join(HERE, 'prompts', ...parts);
/** @param {...string} parts */
const runner = (...parts) => path.join(HERE, 'runner', ...parts);
// The knowledge server agents start, relative to the package folder.
const MCP_SERVER = bundled ? 'dist/mcp.js' : 'src/project/mcp.js';

let version;
// package.json ships in every VSIX; the reported client version follows it.
function packageVersion() {
  if (version === undefined) {
    try {
      version = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')).version || 'unknown';
    } catch {
      version = 'unknown';
    }
  }
  return version;
}

module.exports = {
  bundled,
  PACKAGE_DIR,
  vendor,
  prompts,
  runner,
  MCP_SERVER,
  mcpServer: () => path.join(PACKAGE_DIR, ...MCP_SERVER.split('/')),
  packageVersion,
};
