// The single-file `yamori` binary (core spec C11): `bun build --compile` of this file
// (scripts/build-binary.mjs). The tree-sitter runtime and grammars are embedded in the
// binary; on start they are written once to ~/.yamori/runtime/<version>/tree-sitter,
// since the parser loads them from disk. Then it runs the same command line as bin.ts.
// Plain JavaScript: the `with { type: 'file' }` imports are Bun's, not TypeScript's.
import fs from 'node:fs';
import path from 'node:path';
import runtimeJs from '../assets/tree-sitter/tree-sitter.cjs' with { type: 'file' };
import runtimeWasm from '../assets/tree-sitter/tree-sitter.wasm' with { type: 'file' };
import grammarGo from '../assets/tree-sitter/tree-sitter-go.wasm' with { type: 'file' };
import grammarJava from '../assets/tree-sitter/tree-sitter-java.wasm' with { type: 'file' };
import grammarJavascript from '../assets/tree-sitter/tree-sitter-javascript.wasm' with { type: 'file' };
import grammarPython from '../assets/tree-sitter/tree-sitter-python.wasm' with { type: 'file' };
import grammarRust from '../assets/tree-sitter/tree-sitter-rust.wasm' with { type: 'file' };
import grammarTsx from '../assets/tree-sitter/tree-sitter-tsx.wasm' with { type: 'file' };
import { configure, homeDir, VERSION } from './paths.ts';

const EMBEDDED = {
  'tree-sitter.cjs': runtimeJs,
  'tree-sitter.wasm': runtimeWasm,
  'tree-sitter-go.wasm': grammarGo,
  'tree-sitter-java.wasm': grammarJava,
  'tree-sitter-javascript.wasm': grammarJavascript,
  'tree-sitter-python.wasm': grammarPython,
  'tree-sitter-rust.wasm': grammarRust,
  'tree-sitter-tsx.wasm': grammarTsx,
};

// Writes each asset that is missing or differs. A temp file and a rename, so two servers
// starting at once never see half a file.
function extract(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, embedded] of Object.entries(EMBEDDED)) {
    const target = path.join(dir, name);
    const bytes = fs.readFileSync(embedded);
    if (fs.statSync(target, { throwIfNoEntry: false })?.size === bytes.length && bytes.equals(fs.readFileSync(target)))
      continue;
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, target);
  }
}

// The path agents should start: the one on PATH that leads to this file, so a Homebrew
// upgrade (which moves the real file to a new Cellar folder) keeps registrations working.
function stablePath() {
  const self = process.execPath;
  let real;
  try {
    real = fs.realpathSync(self);
  } catch {
    return self;
  }
  const names = process.platform === 'win32' ? ['yamori.exe'] : ['yamori'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (dir && fs.realpathSync(candidate) === real) return candidate;
      } catch {
        /* Not here. */
      }
    }
  }
  return self;
}

const runtime = path.join(homeDir(), 'runtime', VERSION);
try {
  extract(path.join(runtime, 'tree-sitter'));
} catch (error) {
  process.stderr.write(`yamori: could not unpack the parser to ${runtime}: ${error?.message || error}\n`);
  process.exit(1);
}
configure({ assetsDir: runtime, binary: stablePath() });
const cli = await import('./main.ts');
await cli.run(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exit(1);
});
