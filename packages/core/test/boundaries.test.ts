// Core stays editor-neutral, and the helpers the stage webview inlines with
// Function.prototype.toString stay self-contained.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { lineDiff, stepSearch } from '../src/shared/text.ts';
import { flowWords } from '../src/stages/layers.ts';

const SRC = path.join(import.meta.dirname, '..', 'src');

function files(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}

test('packages/core never imports vscode', () => {
  const offenders = files(SRC)
    .filter((file) => /\.(ts|js|mjs|cjs)$/.test(file))
    .filter((file) =>
      /(from\s+['"]vscode['"]|require\(\s*['"]vscode['"]\s*\)|import\(\s*['"]vscode['"]\s*\))/.test(
        fs.readFileSync(file, 'utf8'),
      ),
    )
    .map((file) => path.relative(SRC, file));
  assert.deepEqual(offenders, []);
});

test('functions the stage webview inlines run with nothing else in scope', () => {
  const fresh = (fn: (...args: never[]) => unknown) => vm.runInNewContext(`(${fn.toString()})`, {});
  // Values from the fresh context have its own Object prototype, so compare as JSON.
  const same = (a: unknown, b: unknown) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  same(fresh(lineDiff)('a\nb', 'a\nc'), lineDiff('a\nb', 'a\nc'));
  const finder = fresh(stepSearch)();
  same(finder.queryWords('Selecting winners'), stepSearch().queryWords('Selecting winners'));
  assert.equal(typeof fresh(flowWords)().sentence, typeof flowWords().sentence);
});

test('Agent Watch has no network code: no net modules, no fetch, XMLHttpRequest or WebSocket', () => {
  const dir = path.join(SRC, 'agentwatch');
  const NET = /(?:from\s+|require\(\s*|import\(\s*)['"](?:node:)?(?:http|https|net|dns|tls|dgram|http2)['"]/;
  const CALLS = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/;
  const offenders = files(dir)
    .filter((file) => /\.(ts|js|mjs|cjs)$/.test(file))
    .filter((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return NET.test(text) || CALLS.test(text);
    })
    .map((file) => path.relative(SRC, file));
  assert.ok(files(dir).length > 5, 'the folder was scanned');
  assert.deepEqual(offenders, []);
  // The check itself catches each form.
  for (const sample of [
    "import http from 'node:http';",
    "require('https')",
    "import('node:net')",
    'await fetch(url)',
    'new WebSocket(u)',
  ])
    assert.ok(NET.test(sample) || CALLS.test(sample), sample);
});
