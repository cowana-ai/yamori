// The install links in the READMEs register the right server, and docs/mcp.md matches the
// tool definitions (core spec §14).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const CURSOR = { command: 'npx', args: ['-y', 'yamori', 'mcp', '--root', '${workspaceFolder}'] };

test('the Add to Cursor links install `npx -y yamori mcp` for the open folder', () => {
  for (const file of ['README.md', 'packages/core/README.md']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const links = [...text.matchAll(/https:\/\/cursor\.com\/install-mcp\?([^)"\s]+)/g)];
    assert.ok(links.length, `${file} has an Add to Cursor link`);
    for (const [, query] of links) {
      const params = new URLSearchParams(query);
      assert.equal(params.get('name'), 'yamori');
      assert.deepEqual(JSON.parse(Buffer.from(params.get('config') ?? '', 'base64').toString('utf8')), CURSOR);
    }
    assert.match(text, /claude mcp add --scope user yamori -- npx -y yamori mcp/);
    assert.match(text, /codex mcp add yamori -- npx -y yamori mcp/);
  }
});

test('docs/mcp.md is generated from the current tools', () => {
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, 'packages', 'core', 'scripts', 'gen-tool-docs.mjs'), '--check'],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
});
