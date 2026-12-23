// The agents on this computer (agentwatch/inventory.ts): what is connected, read from each
// agent's own files; and their sessions in a folder (link.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { agentFiles, agentInventory, connections } from '../src/agentwatch/inventory.ts';
import { agentLink } from '../src/agentwatch/link.ts';

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-agents-'));
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const env = {} as NodeJS.ProcessEnv;
const HOOK = 'node /opt/yamori/yamori.cjs hook';

test("connected: Yamori's server and hooks are read from each agent's own files, nothing run", () => {
  const dir = home();
  try {
    const where = { home: dir, env };
    for (const id of ['claude', 'codex', 'grok', 'antigravity', 'cursor'] as const)
      assert.deepEqual(connections(id, where), { tools: false, hooks: id === 'cursor' ? null : false }, id);
    put(
      path.join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { yamori: { command: 'yamori', args: ['mcp'] } } }),
    );
    put(
      path.join(dir, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: { PostToolUse: [{ matcher: 'Grep|Read', hooks: [{ type: 'command', command: HOOK }] }] },
      }),
    );
    put(path.join(dir, '.codex', 'config.toml'), 'model = "x"\n\n[mcp_servers.yamori]\ncommand = "yamori"\n');
    // A hook of someone else's, in a folder whose name has Yamori in it, is not Yamori's.
    put(
      path.join(dir, '.codex', 'hooks.json'),
      JSON.stringify({
        hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: '/Users/a/Desktop/Yamori/notify.sh' }] }] },
      }),
    );
    put(path.join(dir, '.grok', 'config.toml'), '[mcp_servers."yamori"]\ncommand = "npx"\n');
    put(
      path.join(dir, '.grok', 'hooks', 'yamori.json'),
      JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'grep', hooks: [{ type: 'command', command: HOOK }] }] } }),
    );
    put(path.join(dir, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { other: {} } }));
    put(path.join(dir, '.gemini', 'config', 'hooks.json'), JSON.stringify({ orca: {}, yamori: { PostToolUse: [] } }));
    put(path.join(dir, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { yamori: {} } }));
    assert.deepEqual(connections('claude', where), { tools: true, hooks: true });
    assert.deepEqual(connections('codex', where), { tools: true, hooks: false });
    assert.deepEqual(connections('grok', where), { tools: true, hooks: true });
    assert.deepEqual(connections('antigravity', where), { tools: false, hooks: true });
    assert.deepEqual(connections('cursor', where), { tools: true, hooks: null });
    // Claude Code's local scope: the server under the project's own entry.
    put(path.join(dir, '.claude.json'), JSON.stringify({ projects: { '/work/app': { mcpServers: { yamori: {} } } } }));
    assert.equal(connections('claude', where).tools, true);
    assert.deepEqual(agentFiles('grok', where), {
      tools: path.join(dir, '.grok', 'config.toml'),
      hooks: path.join(dir, '.grok', 'hooks', 'yamori.json'),
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the list: every agent, with its state, what is connected, whose sessions are read and who writes the words', () => {
  const dir = home();
  try {
    put(path.join(dir, '.codex', 'config.toml'), '[mcp_servers.yamori]\n');
    const list = agentInventory({
      home: dir,
      env,
      states: { claude: 'ready', codex: 'ready', grok: 'signedOut', antigravity: 'ready', cursor: 'missing' },
      reads: ['claude', 'codex'],
      ai: 'codex',
    });
    assert.deepEqual(
      list.map((one) => [one.id, one.state, one.tools, one.hooks, one.reads, one.ai]),
      [
        ['claude', 'ready', false, false, true, false],
        ['codex', 'ready', true, false, true, true],
        ['grok', 'signedOut', false, false, false, false],
        ['antigravity', 'ready', false, false, false, false],
        ['cursor', 'missing', false, null, null, false],
      ],
    );
    assert.ok(
      list.every((one) => !('usage' in one)),
      'no usage numbers',
    );
    assert.deepEqual(list[1]?.files, [path.join(dir, '.codex', 'config.toml'), path.join(dir, '.codex', 'hooks.json')]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an agent's sessions in this folder, newest first, from its logs (map/agentSessions)", async () => {
  const posted: { type: string; payload: unknown }[] = [];
  const session = (id: string, agent: string, lastEventAt: number, state = 'done') => ({
    id,
    agent,
    title: `Session ${id}`,
    startedAt: lastEventAt - 1,
    lastEventAt,
    state,
    edits: 2,
    eventCount: 9,
    logPath: '/x',
    cwd: '/p',
  });
  const link = agentLink({
    root: '/p',
    entry: () => ({ root: { fsPath: '/p' } }),
    watch: {
      sessions: () => [
        session('a', 'codex', 10),
        session('b', 'claude', 50, 'live'),
        session('c', 'codex', 30, 'live'),
      ],
      events: () => [],
      sentences: () => [],
    } as unknown as Parameters<typeof agentLink>[0]['watch'],
    map: { agents: () => {}, sessionsPost: (_entry, type, payload) => posted.push({ type, payload }) },
  });
  await link.request({ type: 'map/agentSessions', req: 4, agent: 'codex' });
  assert.deepEqual(posted.at(-1), {
    type: 'agentSessions',
    payload: {
      req: 4,
      agent: 'codex',
      total: 2,
      reading: true,
      sessions: [
        { id: 'c', title: 'Session c', startedAt: 29, lastEventAt: 30, state: 'live', edits: 2 },
        { id: 'a', title: 'Session a', startedAt: 9, lastEventAt: 10, state: 'done', edits: 2 },
      ],
    },
  });
});

test("Connect from the browser map: hooks run Yamori's CLI beside it, or npx; never the map's own host script", async () => {
  const { hookLaunch } = await import('../src/cli/hook-install.ts');
  const dir = home();
  try {
    const cli = path.join(dir, 'dist', 'bin.js');
    put(cli, '// yamori');
    // Quoted for a shell where it needs it: a space, or a Windows path's backslashes.
    const quoted = (file: string) => (/[\s\\~]/.test(file) ? `'${file}'` : file);
    assert.equal(
      hookLaunch(cli, undefined).command,
      `${quoted(process.execPath)} ${quoted(fs.realpathSync(cli))} hook`,
    );
    assert.equal(hookLaunch('', undefined).command, 'npx -y yamori hook', 'no CLI here: npx');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
