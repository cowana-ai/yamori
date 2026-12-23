// The agents on this computer (agentwatch/inventory.ts): what is connected, read from each
// agent's own files; usage where the agent says it; and their sessions in a folder (link.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  agentFiles,
  agentInventory,
  agentUsage,
  codexUsage,
  connections,
  parseAgyUsage,
} from '../src/agentwatch/inventory.ts';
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

test("usage: Codex's from its newest session log (a reset since then reads 0%), Antigravity's from `agy usage`", async () => {
  const dir = home();
  try {
    const resets = Date.parse('2026-12-05T14:15:00Z') / 1000;
    const limits = {
      timestamp: '2026-12-05T10:00:00Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: { used_percent: 41.6, window_minutes: 300, resets_at: resets },
          secondary: { used_percent: 12, window_minutes: 10080, resets_at: resets + 5 * 86400 },
        },
      },
    };
    put(path.join(dir, '.codex', 'sessions', '2026', '11', '30', 'rollout-old.jsonl'), `${JSON.stringify(limits)}\n`);
    put(
      path.join(dir, '.codex', 'sessions', '2026', '12', '05', 'rollout-new.jsonl'),
      `{"type":"session_meta"}\n${JSON.stringify(limits)}\n{"type":"event_msg","payload":{"type":"agent_message"}}\n`,
    );
    const before = codexUsage({ home: dir, env, now: Date.parse('2026-12-05T12:00:00Z') });
    assert.deepEqual(before?.windows, [
      { label: '5-hour', used: 42, resetsAt: resets * 1000 },
      { label: 'weekly', used: 12, resetsAt: (resets + 5 * 86400) * 1000 },
    ]);
    assert.equal(before?.from, 'log');
    const after = codexUsage({ home: dir, env, now: Date.parse('2026-12-06T12:00:00Z') });
    assert.deepEqual(after?.windows, [
      { label: '5-hour', used: 0, reset: true },
      { label: 'weekly', used: 12, resetsAt: (resets + 5 * 86400) * 1000 },
    ]);
    assert.equal(codexUsage({ home: home(), env }), undefined, 'no logs: no number');

    const now = Date.parse('2026-12-23T10:00:00Z');
    assert.deepEqual(
      parseAgyUsage('Gemini Models\tWeekly Limit Remaining\t67%\t2026-12-29T10:57:57Z\n', now)?.windows,
      [{ label: 'weekly', used: 33, resetsAt: Date.parse('2026-12-29T10:57:57Z') }],
    );
    assert.equal(parseAgyUsage('Not signed in.\n', now), undefined);
    let asked = 0;
    const run = async (program: string, args: string[]) => {
      asked++;
      assert.deepEqual([program, args], ['/bin/agy', ['usage']]);
      return 'Gemini Models\tWeekly Limit Remaining\t40%\t2026-12-29T10:57:57Z\n';
    };
    const first = await agentUsage('antigravity', { cli: '/bin/agy', run, now, home: dir });
    assert.equal(first?.windows[0]?.used, 60);
    await agentUsage('antigravity', { cli: '/bin/agy', run, now: now + 60_000, home: dir });
    assert.equal(asked, 1, 'kept for 10 minutes');
    await agentUsage('antigravity', { cli: '/bin/agy', run, now: now + 60_000, home: dir, fresh: true });
    assert.equal(asked, 2, 'Refresh asks again');
    assert.equal(await agentUsage('claude', { home: dir }), undefined, 'Claude Code says it only in its own screen');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the list: every agent, with its state, what is connected, whose sessions are read and who writes the words', async () => {
  const dir = home();
  try {
    put(path.join(dir, '.codex', 'config.toml'), '[mcp_servers.yamori]\n');
    const asked: string[] = [];
    const list = await agentInventory({
      home: dir,
      env,
      states: { claude: 'ready', codex: 'ready', grok: 'signedOut', antigravity: 'ready', cursor: 'missing' },
      reads: ['claude', 'codex'],
      ai: 'codex',
      usage: async (id) => {
        asked.push(id);
        return id === 'antigravity' ? { windows: [{ label: 'weekly', used: 33 }], asOf: 1, from: 'cli' } : undefined;
      },
    });
    assert.deepEqual(
      list.map((one) => [one.id, one.state, one.tools, one.hooks, one.reads, one.ai, one.usage?.windows[0]?.used]),
      [
        ['claude', 'ready', false, false, true, false, undefined],
        ['codex', 'ready', true, false, true, true, undefined],
        ['grok', 'signedOut', false, false, false, false, undefined],
        ['antigravity', 'ready', false, false, false, false, 33],
        ['cursor', 'missing', false, null, null, false, undefined],
      ],
    );
    assert.ok(!asked.includes('cursor'), 'not on this computer: no usage asked');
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

test("Claude Code's usage: Show usage puts Yamori's relay in front of your status line, which still runs; Stop puts it back exactly", async () => {
  const { claudeRelay, claudeUsage, relayFiles, relayOn } = await import('../src/agentwatch/claude-relay.ts');
  const { execFileSync } = await import('node:child_process');
  const dir = home();
  try {
    const yamori = path.join(dir, '.yamori'),
      settings = path.join(dir, '.claude', 'settings.json');
    const places = { yamori, settings };
    const yours = { type: 'command', command: 'cat >/dev/null; printf "yours"', padding: 2 };
    put(settings, `${JSON.stringify({ model: 'opus', statusLine: yours }, null, 2)}\n`);
    assert.equal(relayOn(places), false);
    assert.deepEqual(claudeRelay(places), ['Claude Code: usage shown; your status line runs as before']);
    assert.equal(relayOn(places), true);
    const now = JSON.parse(fs.readFileSync(settings, 'utf8'));
    assert.equal(now.model, 'opus', 'the rest of the settings stay');
    assert.equal(now.statusLine.padding, 2);
    assert.match(now.statusLine.command, /^\/bin\/sh '.*yamori-claude-statusline\.sh'$/);
    assert.deepEqual(claudeRelay(places), ['Claude Code: usage already shown'], 'never in front of itself');

    // Claude Code runs it: your status line prints as before, and the limits are kept.
    const files = relayFiles(places);
    const resets = Math.floor(Date.parse('2026-12-23T15:00:00Z') / 1000);
    const input = JSON.stringify({
      session_id: 's',
      rate_limits: {
        five_hour: { used_percentage: 23.4, resets_at: resets },
        seven_day: { used_percentage: 61, resets_at: resets + 86400 * 3 },
      },
    });
    assert.equal(execFileSync('/bin/sh', [files.script], { input, encoding: 'utf8' }), 'yours');
    execFileSync('/bin/sh', [files.script], { input: JSON.stringify({ session_id: 's' }), encoding: 'utf8' });
    const at = Date.parse('2026-12-23T12:00:00Z');
    assert.deepEqual(
      claudeUsage({ ...places, now: at })?.windows,
      [
        { label: '5-hour', used: 23, resetsAt: resets * 1000 },
        { label: 'weekly', used: 61, resetsAt: (resets + 86400 * 3) * 1000 },
      ],
      'an input without limits leaves the last ones',
    );
    assert.equal(claudeUsage({ ...places, now: at })?.from, 'statusline');
    assert.deepEqual(claudeUsage({ ...places, now: (resets + 60) * 1000 })?.windows[0], {
      label: '5-hour',
      used: 0,
      reset: true,
    });

    assert.deepEqual(claudeRelay({ ...places, remove: true }), [
      'Claude Code: status line put back; usage no longer shown',
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { model: 'opus', statusLine: yours });
    assert.equal(fs.existsSync(files.script), false);
    assert.equal(claudeUsage(places), undefined);

    // No status line before: Stop leaves none; a settings file Yamori can't read is not touched.
    put(settings, '{}\n');
    claudeRelay(places);
    assert.equal(
      execFileSync('/bin/sh', [files.script], { input, encoding: 'utf8' }),
      '',
      'nothing of its own is printed',
    );
    claudeRelay({ ...places, remove: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), {});
    put(settings, '{ not json');
    assert.throws(() => claudeRelay(places));
    assert.equal(fs.readFileSync(settings, 'utf8'), '{ not json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Grok's usage: only when its log says a limit was used up, with its numbers, for as long as the window lasts", async () => {
  const { grokLimit } = await import('../src/agentwatch/inventory.ts');
  const dir = home();
  try {
    const where = { home: dir, env };
    assert.equal(grokLimit(where), undefined, 'no log: nothing');
    const hit = {
      ts: '2026-12-22T13:10:28.351Z',
      msg: 'shell.turn.inference_failed',
      ctx: `{'kind': 'rate_limited', 'message': "API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 607753/600000."}`,
    };
    put(
      path.join(dir, '.grok', 'logs', 'unified.jsonl'),
      `${JSON.stringify({ ts: '2026-12-22T13:00:00Z', msg: 'shell.turn.inference_done' })}\n${JSON.stringify(hit)}\n`,
    );
    const at = Date.parse(hit.ts);
    assert.deepEqual(grokLimit({ ...where, now: at + 3600_000 }), {
      windows: [
        {
          label: '24-hour',
          used: 100,
          hitAt: at,
          resetsAt: at + 24 * 3600_000,
          tokens: { used: 607753, limit: 600000 },
          model: 'grok-4.7',
        },
      ],
      asOf: at,
      from: 'log',
    });
    assert.equal(grokLimit({ ...where, now: at + 25 * 3600_000 }), undefined, 'after the window: nothing to say');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Connect from the browser map: hooks run Yamori's CLI beside it, or npx; never the map's own host script", async () => {
  const { hookLaunch } = await import('../src/cli/hook-install.ts');
  const dir = home();
  try {
    const cli = path.join(dir, 'dist', 'bin.js');
    put(cli, '// yamori');
    assert.equal(
      hookLaunch(cli, undefined).command,
      `${process.execPath.includes(' ') ? `'${process.execPath}'` : process.execPath} ${fs.realpathSync(cli)} hook`,
    );
    assert.equal(hookLaunch('', undefined).command, 'npx -y yamori hook', 'no CLI here: npx');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
