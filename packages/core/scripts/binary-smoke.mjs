// The single-file binary as users get it (core spec C11): `node scripts/binary-smoke.mjs
// <binary>`. Node seeds a copy of the agent-repo fixture with a stage map (no model call);
// then the binary runs with no Node on PATH: `doctor` (Bun, SQLite in WAL, the map),
// `stages`, and an MCP handshake whose `find` parses the fixture with the embedded
// tree-sitter. Finally the store must still be in WAL after the binary wrote to it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
const binary = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !fs.existsSync(binary)) {
  console.error('usage: node scripts/binary-smoke.mjs <path to the yamori binary>');
  process.exit(2);
}

const { mapped } = require('../test/helpers/mapped.cjs');
const ctx = await mapped();
// Written after the seed, so only the binary's own tree-sitter can have parsed it.
fs.writeFileSync(
  path.join(ctx.root, 'agent', 'probe.py'),
  'def binary_probe(items):\n    return [item for item in items if item]\n',
);

// No Node anywhere on PATH: only the folders of the system's own tools.
const windows = process.platform === 'win32';
const nodeFree = (process.env.PATH ?? '')
  .split(path.delimiter)
  .filter((dir) => dir && !fs.existsSync(path.join(dir, windows ? 'node.exe' : 'node')))
  .join(path.delimiter);
const env = {
  ...(windows
    ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', TEMP: ctx.temp, TMP: ctx.temp }
    : { TMPDIR: ctx.temp }),
  PATH: nodeFree,
  HOME: ctx.home,
  USERPROFILE: ctx.home,
  YAMORI_HOME: ctx.home,
};
const run = (...args) => {
  const result = spawnSync(binary, ['--root', ctx.root, ...args], { env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(
    result.status,
    0,
    `yamori ${args.join(' ')} exited ${result.status}\n${result.stderr}${result.error ?? ''}`,
  );
  return result.stdout;
};

try {
  const doctor = JSON.parse(run('doctor', '--json'));
  assert.equal(doctor.ok, true, 'doctor is ok');
  assert.equal(doctor.runtime.name, 'bun', 'the binary runs on its own Bun');
  assert.equal(fs.realpathSync(doctor.runtime.binary), fs.realpathSync(binary));
  assert.equal(doctor.sqlite.wal, true, `SQLite ${doctor.sqlite.version} keeps WAL`);
  assert.deepEqual(doctor.project, { root: ctx.root, map: true, parts: 1 });
  console.log(`doctor: Bun ${doctor.runtime.version}, SQLite ${doctor.sqlite.version} with WAL`);

  // Reached through a link on PATH (as Homebrew installs it), the binary registers the
  // link, which survives upgrades, not the file it points to.
  if (!windows) {
    const linked = path.join(ctx.temp, 'bin');
    fs.mkdirSync(linked);
    fs.symlinkSync(binary, path.join(linked, 'yamori'));
    const result = spawnSync(path.join(linked, 'yamori'), ['doctor', '--json'], {
      env: { ...env, PATH: `${linked}${path.delimiter}${env.PATH}` },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).runtime.binary, path.join(linked, 'yamori'));
  }

  const stages = JSON.parse(run('stages', '--json'));
  assert.deepEqual(
    stages.stages.map((stage) => stage.id),
    ['plan', 'act', 'evaluate'],
  );
  console.log(`stages: ${stages.stages.map((stage) => stage.name).join(' → ')}`);

  const transport = new StdioClientTransport({
    command: binary,
    args: ['--root', ctx.root, 'mcp'],
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'binary-smoke', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(
      tools.some((tool) => tool.name === 'find'),
      'find is served',
    );
    const list = await client.callTool({ name: 'list_stages', arguments: {} });
    assert.equal(JSON.parse(list.content[0].text).workflow, 'run-agent');
    const found = await client.callTool({ name: 'find', arguments: { query: 'binary_probe' } });
    assert.ok(!found.isError, `find failed: ${found.content?.[0]?.text}`);
    assert.match(found.content[0].text, /agent\/probe\.py/, 'find parsed the new file with tree-sitter');
    console.log(`mcp: ${tools.length} tools; list_stages and find answered`);
  } finally {
    await client.close();
  }

  // The binary's own SQLite wrote the store; it must still be in WAL.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const { dbPath } = require('../src/stages/db.ts');
  const check = new DatabaseSync(dbPath(ctx.root), { readOnly: true });
  assert.equal(check.prepare('PRAGMA journal_mode;').get().journal_mode, 'wal');
  check.close();
  assert.ok(fs.existsSync(path.join(ctx.home, 'runtime')), 'the parser was unpacked into YAMORI_HOME');
  console.log('binary-smoke: ok');
} finally {
  ctx.cleanup();
}
