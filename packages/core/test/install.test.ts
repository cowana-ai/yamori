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
      hooks: [{ type: 'command', command, timeout: 30 }],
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

test("Grok through its CLI, with its hook file; Antigravity in its MCP config and hooks.json, next to the user's own", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-install-'));
  try {
    // Antigravity installed (its editor's folder), with the empty MCP config it makes and another tool's hooks.
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '');
    const theirs = { 'other-tool': { Stop: [{ type: 'command', command: 'notify' }] } };
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify(theirs));
    const plan = installPlan(
      { command: 'npx', args: ['-y', 'yamori', 'mcp'], env: { A: '1' } },
      { grok: '/bin/grok', home },
    );
    assert.deepEqual(plan.grok?.add, ['mcp', 'add', '-e', 'A=1', 'yamori', '--', 'npx', '-y', 'yamori', 'mcp']);
    assert.deepEqual(plan.grok?.remove, ['mcp', 'remove', 'yamori']);
    const runs: string[][] = [];
    const run = async (cli: string, args: string[]) => void runs.push([path.basename(cli), ...args]);
    const results = await applyInstall(plan, { run, only: ['grok', 'antigravity'], hooks: { command: 'yamori hook' } });
    assert.deepEqual(results, [
      'Grok: connected',
      'Grok: hooks added',
      'Antigravity: connected',
      'Antigravity: hooks added',
    ]);
    assert.deepEqual(
      runs.map((row) => row.slice(0, 3)),
      [
        ['grok', 'mcp', 'remove'],
        ['grok', 'mcp', 'add'],
      ],
    );
    // Grok: its own hook file, matching Grok's tool names.
    const grokHooks = JSON.parse(fs.readFileSync(path.join(home, '.grok', 'hooks', 'yamori.json'), 'utf8'));
    assert.deepEqual(grokHooks.hooks.PostToolUse, [
      {
        matcher: 'grep|read_file|run_terminal_command|search_replace|hashline_edit|write',
        hooks: [{ type: 'command', command: 'yamori hook', timeout: 30 }],
      },
    ]);
    // Antigravity: the server in its config; a named hook entry beside the other tool's.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')), {
      mcpServers: { yamori: { command: 'npx', args: ['-y', 'yamori', 'mcp'], env: { A: '1' } } },
    });
    const agHooks = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'));
    assert.deepEqual(agHooks['other-tool'], theirs['other-tool']);
    assert.equal(agHooks.yamori.PostToolUse[0].hooks[0].command, 'yamori hook');
    assert.match(agHooks.yamori.PostToolUse[0].matcher, /^grep_search\|read_file\|view_file\|run_command\|edit_file/);
    assert.deepEqual(agHooks.yamori.PreInvocation, [{ type: 'command', command: 'yamori hook', timeout: 10 }]);
    // Disconnecting takes out only Yamori's.
    const removed = await applyInstall(plan, { run, only: ['grok', 'antigravity'], remove: true });
    assert.deepEqual(removed, [
      'Grok: disconnected',
      'Grok: hooks removed',
      'Antigravity: disconnected',
      'Antigravity: hooks removed',
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8')), theirs);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')), {
      mcpServers: {},
    });
    // Neither installed: nothing said, nothing written.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-install-'));
    assert.deepEqual(
      await applyInstall(installPlan({ command: 'x', args: [] }, { home: empty }), {
        run,
        only: ['grok', 'antigravity'],
      }),
      ['Grok: not installed'],
    );
    assert.equal(fs.existsSync(path.join(empty, '.gemini')), false);
    fs.rmSync(empty, { recursive: true, force: true });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
