// Registering `yamori mcp` with Claude Code, Codex and Cursor (shared by the extension's
// "Connect agents" and `yamori mcp install`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyInstall, installPlan, stripHooks, stripRulesBlock } from '../src/mcp/install.ts';

test('the npx form: each CLI replaces its yamori entry, Cursor is edited in place, other servers stay', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-install-'));
  try {
    fs.mkdirSync(path.join(home, '.cursor'));
    fs.writeFileSync(
      path.join(home, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'x' }, yamori: { command: 'old' } }, theme: 'dark' }),
    );
    const plan = installPlan(
      { command: 'npx', args: ['-y', 'yamori', 'mcp'] },
      { claude: '/bin/claude', codex: '/bin/codex', home },
    );
    assert.deepEqual(plan.claude?.add, ['mcp', 'add', '--scope', 'user', 'yamori', '--', 'npx', '-y', 'yamori', 'mcp']);
    assert.deepEqual(plan.codex?.add, ['mcp', 'add', 'yamori', '--', 'npx', '-y', 'yamori', 'mcp']);
    const runs: string[][] = [];
    const results = await applyInstall(plan, {
      run: async (cli, args) => void runs.push([path.basename(cli), ...args]),
    });
    assert.deepEqual(results, ['Claude Code: connected', 'Codex: connected', 'Cursor: connected']);
    assert.deepEqual(
      runs.map((row) => row.slice(0, 3)),
      [
        ['claude', 'mcp', 'remove'],
        ['claude', 'mcp', 'add'],
        ['codex', 'mcp', 'remove'],
        ['codex', 'mcp', 'add'],
      ],
      'removed, then added: never twice',
    );
    const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(cursor, {
      mcpServers: { other: { command: 'x' }, yamori: { command: 'npx', args: ['-y', 'yamori', 'mcp'] } },
      theme: 'dark',
    });
    assert.deepEqual(await applyInstall(plan, { run: async () => {}, remove: true, only: ['cursor'] }), [
      'Cursor: disconnected',
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers, {
      other: { command: 'x' },
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('what earlier versions wrote is cleaned up; nothing else of the user is touched', () => {
  assert.equal(
    stripRulesBlock('# Mine\n\n<!-- yamori:start v1 -->\nrules\n<!-- yamori:end -->\n\nMore.\n'),
    '# Mine\n\nMore.\n',
  );
  const settings = {
    hooks: { SessionStart: [{ hooks: [{ command: '"/s/bin/yamori-mcp.js" --brief' }, { command: 'mine' }] }] },
    theme: 'x',
  };
  assert.deepEqual(stripHooks(settings, 'yamori-mcp.js'), {
    hooks: { SessionStart: [{ hooks: [{ command: 'mine' }] }] },
    theme: 'x',
  });
});
