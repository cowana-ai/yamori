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

test('connecting adds the grep and read hooks next to the user’s own; disconnecting or turning them off takes them out', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-install-hooks-'));
  try {
    fs.mkdirSync(path.join(home, '.claude'));
    const mine = { matcher: 'Edit', hooks: [{ type: 'command', command: 'prettier --write' }] };
    // A hook an early version wrote (marked by its launcher) goes; the user's stays.
    const early = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node /x/yamori-mcp.js --hook' }] };
    fs.writeFileSync(
      path.join(home, '.claude', 'settings.json'),
      JSON.stringify({ model: 'opus', hooks: { PostToolUse: [mine, early] } }),
    );
    const plan = installPlan(
      { command: 'npx', args: ['-y', 'yamori', 'mcp'] },
      { claude: '/bin/claude', codex: '/bin/codex', home },
    );
    const run = async () => {};
    const command = '"/Applications/Code Helper" "/storage/bin/yamori-hook.js"';
    assert.deepEqual(await applyInstall(plan, { run, hooks: { command }, only: ['claude', 'codex'] }), [
      'Claude Code: connected',
      'Claude Code: hooks added',
      'Codex: connected',
      'Codex: hooks added',
    ]);
    const claude = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.equal(claude.model, 'opus');
    assert.deepEqual(claude.hooks.PostToolUse[0], mine);
    assert.deepEqual(claude.hooks.PostToolUse[1], {
      matcher: 'Grep|Read|Bash|Edit|Write|MultiEdit|NotebookEdit',
      hooks: [{ type: 'command', command: `${command} --agent claude`, timeout: 30 }],
    });
    assert.equal(claude.hooks.PostToolUse.length, 2, 'the early hook is gone');
    const codex = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'));
    assert.equal(codex.hooks.PostToolUse[0].matcher, '^(Bash|apply_patch|Edit|Write)$');

    // Connecting again changes nothing (no second entry).
    assert.deepEqual(await applyInstall(plan, { run, hooks: { command }, only: ['claude'] }), [
      'Claude Code: connected',
    ]);
    // Turned off: taken out on the next connect.
    assert.deepEqual(await applyInstall(plan, { run, hooks: false, only: ['codex'] }), [
      'Codex: connected',
      'Codex: hooks removed',
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8')), {});
    // Disconnect: out, the user's own stay.
    await applyInstall(plan, { run, remove: true, only: ['claude'] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks, {
      PostToolUse: [mine],
    });
    // A settings file that isn't JSON is left alone and said so.
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{ not json');
    const [, note] = await applyInstall(plan, { run, hooks: { command }, only: ['claude'] });
    assert.match(String(note), /Claude Code: hooks not changed \(.*not valid JSON/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
