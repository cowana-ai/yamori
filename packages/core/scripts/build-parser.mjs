// Copies the tree-sitter runtime and the bundled grammars from the pinned
// development dependency into assets/tree-sitter/. Run `npm run build:parser`
// after updating @vscode/tree-sitter-wasm, and commit assets/tree-sitter/.

import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import graph from '../src/project/graph.cjs';

const require = createRequire(import.meta.url);
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'tree-sitter');
const source = path.join(path.dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
await fs.mkdir(OUT, { recursive: true });
// The runtime is CommonJS; .cjs keeps it so inside this ESM package.
const names = ['tree-sitter.js', 'tree-sitter.wasm', ...graph.GRAMMARS.map((name) => `tree-sitter-${name}.wasm`)];
const target = (name) => (name === 'tree-sitter.js' ? 'tree-sitter.cjs' : name);
for (const name of names) await fs.copyFile(path.join(source, name), path.join(OUT, target(name)));
const license = await fs.readFile(path.join(source, '..', 'LICENSE'), 'utf8');
const manifest = JSON.parse(await fs.readFile(path.join(source, '..', 'package.json'), 'utf8'));
await fs.writeFile(
  path.join(OUT, 'LICENSE'),
  `Tree-sitter runtime and grammars from ${manifest.name} ${manifest.version} (MIT).\nGrammar sources: tree-sitter-python, tree-sitter-javascript, tree-sitter-typescript, tree-sitter-go, tree-sitter-java and tree-sitter-rust, each MIT licensed.\n\n${license}`,
);
process.stdout.write(`Copied ${names.length} files to assets/tree-sitter/\n`);
