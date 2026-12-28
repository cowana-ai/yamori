// biome-ignore-all lint/suspicious/noExplicitAny: command output is parsed JSON, checked against its zod schema.
// The `yamori` command line (core spec §6 and §11): each command's --json output matches
// its schema, exit codes are right, and costly commands with no terminal and no --yes
// exit 5 having called nothing. Provider CLIs are fakes that record being run.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped, mappedMulti } = require('./helpers/mapped.cjs');
const { available } = require('../src/stages/db.ts');
const graphModule = require('../src/project/graph.cjs');
const engine = require('../src/engine/engine.cjs');
const { explainFile } = await import('../src/mcp/tools/explain-file.ts');
const { listStages } = await import('../src/mcp/tools/list-stages.ts');
const { getStage } = await import('../src/mcp/tools/get-stage.ts');
const { whatChanged } = await import('../src/mcp/tools/what-changed.ts');
const { DoctorOutput } = await import('../src/cli/doctor.ts');
const { ConfigGetOutput, ConfigPathOutput } = await import('../src/cli/config.ts');
const { InstallOutput, launch: agentLaunch, npxLaunch } = await import('../src/cli/install.ts');
const { ErrorOutput } = await import('../src/cli/io.ts');
const { parseEntry } = await import('../src/cli/stages.ts');
const { hasColor, strip } = await import('../src/cli/style.ts');
const { VERSION } = await import('../src/paths.ts');

const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';
const posix = process.platform !== 'win32';
const stderrs: string[] = [];

// A home with fake provider CLIs that append their arguments to `ran`.
function fakeHome(home: string) {
  const bin = path.join(home, 'fake-bin');
  fs.mkdirSync(bin, { recursive: true });
  const ran = path.join(home, 'ran.log');
  const fake = (name: string) => {
    const file = path.join(bin, name);
    fs.writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> '${ran}'\necho '1.0.0'\n`, { mode: 0o755 });
    return file;
  };
  return { bin, ran, claude: fake('claude'), codex: fake('codex'), ranLog: () => fs.readFileSync(ran, 'utf8') };
}

function cli(home: string, args: string[], extraEnv: Record<string, string | undefined> = {}) {
  const fakes = fakeHome(home);
  const env: Record<string, string | undefined> = {
    ...process.env,
    YAMORI_HOME: home,
    YAMORI_USER_DIR: undefined,
    HOME: home,
    USERPROFILE: home,
    PATH: fakes.bin,
    YAMORI_CLAUDE_PATH: fakes.claude,
    YAMORI_CODEX_PATH: fakes.codex,
    YAMORI_CURSOR_PATH: path.join(home, 'no-cursor'),
    YAMORI_GROK_PATH: path.join(home, 'no-grok'),
    YAMORI_ANTIGRAVITY_PATH: path.join(home, 'no-antigravity'),
    NO_COLOR: undefined,
    ...extraEnv,
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const result = spawnSync(process.execPath, [BIN, ...args], {
    env: env as NodeJS.ProcessEnv,
    input: '',
    encoding: 'utf8',
  });
  stderrs.push(result.stderr);
  const json = () => JSON.parse(result.stdout);
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, json, fakes };
}

function seedExplanation(ctx: { root: string; home: string }, rel: string) {
  const text = fs.readFileSync(path.join(ctx.root, rel), 'utf8');
  return graphModule.storeDirFor(path.join(ctx.home, 'cache'), ctx.root).then((store: string) =>
    graphModule.updateStoreFile(store, 'explanations', (all: any) => ({
      ...all,
      [rel]: {
        logic: {
          title: 'Actor',
          summary: 'Acts on a plan.',
          hash: engine.hash(text),
          sections: [
            {
              title: 'Act on a plan',
              startLine: 1,
              endLine: 5,
              pseudocode: 'For each step in the plan:\n    run it and keep the result',
              lineMap: [{ pseudocodeLine: 1, startLine: 4, endLine: 5 }],
            },
            {
              title: 'Run one step',
              startLine: 8,
              endLine: 9,
              pseudocode: 'Call the search tool with the step',
              lineMap: [{ pseudocodeLine: 1, startLine: 9, endLine: 9 }],
            },
          ],
        },
      },
    })),
  );
}

test('usage: --version, --help, no command, unknown commands and bad flags', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-cli-'));
  try {
    const version = cli(home, ['--version']);
    assert.equal(version.code, 0);
    assert.equal(version.stdout.trim(), VERSION);
    const help = cli(home, ['--help']);
    assert.equal(help.code, 0);
    for (const command of ['explain', 'stages', 'changes', 'serve', 'mcp', 'config', 'doctor'])
      assert.match(help.stdout, new RegExp(command));
    assert.equal(cli(home, []).code, 2);
    assert.equal(cli(home, ['bogus']).code, 2);
    assert.equal(cli(home, ['explain']).code, 2, 'missing <file>');
    assert.equal(cli(home, ['explain', 'a.py', '--provider', 'gpt']).code, 2);
    assert.equal(cli(home, ['changes', '--limit', '0']).code, 2);
    assert.equal(cli(home, ['explain', 'a.py', '--root', path.join(home, 'missing')]).code, 2);
    assert.equal(cli(home, ['stages', 'generate']).code, 2, '--entry is required');
    assert.equal(cli(home, ['serve', '--theme', 'pink']).code, 2);
    assert.equal(cli(home, ['serve', '--port', '0']).code, 2);
    // The map reads this folder's agent logs unless told not to.
    for (const command of ['serve', 'open'])
      assert.match(
        cli(home, [command, '--help']).stdout,
        /--no-agents\s+don't read your agents' logs for this folder/i,
      );
    assert.deepEqual(parseEntry('src/main.py:run_agent'), { file: 'src/main.py', symbol: 'run_agent' });
    assert.deepEqual(parseEntry('main.py'), { file: 'main.py' });
    assert.deepEqual(parseEntry('C:\\repo\\main.py'), { file: 'C:\\repo\\main.py' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('explain: cached pseudocode as text and as explain_file JSON; no generation without consent', {
  skip,
}, async () => {
  const ctx = await mapped();
  try {
    await seedExplanation(ctx, 'agent/actor.py');
    const run = (...args: string[]) => cli(ctx.home, ['--root', ctx.root, ...args]);

    const text = run('explain', 'agent/actor.py');
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /^agent\/actor\.py · python/);
    assert.match(text.stdout, /\n1\. Act on a plan {2}L1–5\n {3}For each step in the plan: {2}L4–5\n/);
    assert.match(text.stdout, /2\. Run one step {2}L8–9\n {3}Call the search tool with the step {2}L9/);
    assert.ok(!text.stdout.includes('\u001b['), 'no color when piped');

    const full = run('explain', 'agent/actor.py', '--json').json();
    explainFile.output.parse(full);
    assert.equal(full.blocks.length, 2);
    assert.deepEqual(full.blocks[0].steps, ['For each step in the plan: (L4-5)', '    run it and keep the result']);
    const outline = run('explain', 'agent/actor.py', '--outline', '--json').json();
    assert.equal(outline.blocks[0].steps, undefined);
    const line = run('explain', 'agent/actor.py', '--line', '9', '--json').json();
    explainFile.output.parse(line);
    assert.equal(line.block.title, 'Run one step');
    const symbol = run('explain', 'agent/actor.py', '--symbol', 'act', '--json').json();
    assert.equal(symbol.block.title, 'Act on a plan');
    assert.equal(run('explain', 'agent/actor.py', '--outline', '--full').code, 2);

    // No pseudocode: --no-generate is exit 3; without a terminal or --yes, exit 5 with
    // no provider run at all.
    const none = run('explain', 'main.py', '--no-generate', '--json');
    assert.equal(none.code, 3);
    assert.equal(ErrorOutput.parse(none.json()).error, 'not_found');
    const declined = run('explain', 'main.py');
    assert.equal(declined.code, 5, declined.stderr);
    assert.match(declined.stderr, /--yes/);
    assert.equal(fs.existsSync(declined.fakes.ran), false, 'no provider CLI was run');
    // With --yes but no provider anywhere: exit 4, still no model call.
    const missing = path.join(ctx.home, 'nowhere');
    const noProvider = cli(ctx.home, ['--root', ctx.root, 'explain', 'main.py', '--yes', '--json'], {
      YAMORI_CLAUDE_PATH: missing,
      YAMORI_CODEX_PATH: missing,
      YAMORI_CURSOR_PATH: missing,
      YAMORI_GROK_PATH: missing,
      YAMORI_ANTIGRAVITY_PATH: missing,
    });
    assert.equal(noProvider.code, 4, noProvider.stdout + noProvider.stderr);
    assert.equal(ErrorOutput.parse(noProvider.json()).error, 'no_provider');
    assert.equal(fs.existsSync(noProvider.fakes.ran), false);
    const outside = run('explain', '../../etc/passwd', '--json');
    assert.equal(outside.code, 1);
    assert.equal(outside.json().error, 'outside_root');
  } finally {
    ctx.cleanup();
  }
});

test('stages and changes: list_stages, get_stage and what_changed shapes; exit 3 with no map', { skip }, async () => {
  const ctx = await mapped();
  try {
    const run = (...args: string[]) => cli(ctx.home, ['--root', ctx.root, ...args]);
    const list = run('stages', '--json');
    assert.equal(list.code, 0, list.stderr);
    const part = listStages.output.parse(list.json()) as any;
    assert.deepEqual(
      part.stages.map((stage: any) => stage.id),
      ['plan', 'act', 'evaluate'],
    );
    listStages.output.parse(run('stages', 'run-agent', '--full', '--json').json());
    const stage = getStage.output.parse(run('stages', '--stage', 'act', '--json').json()) as any;
    assert.equal(stage.name, 'Act');
    assert.match(stage.notes, /budget check/);
    getStage.output.parse(run('stages', '--stage', 'act', '--pseudocode', '--json').json());
    const text = run('stages', '--stage', 'act');
    assert.match(text.stdout, /── Founder notes · rules for edits here ─+\n\n.*\n.*Never call paid tools/);
    assert.match(run('stages').stdout, /\n {2}3 {2}Evaluate result {2}evaluate {2}1 pending\n {5}Score\.\n/);
    assert.equal(run('stages', 'nope', '--json').json().error, 'no_workflow');
    assert.equal(run('stages', '--stage', 'nope').code, 1);
    assert.equal(run('stages', '--pseudocode').code, 2);

    const changes = whatChanged.output.parse(run('changes', '--json').json()) as any;
    assert.equal(changes.changes[0].stage, 'evaluate');
    whatChanged.output.parse(run('changes', '--all', '--limit', '1', '--json').json());
    assert.match(
      run('changes').stdout,
      /#1 {2}\d{4}-\d\d-\d\d {2}evaluate {2}pending · by agent\n {6}Evaluate now retries/,
    );

    // Mapping is costly: no terminal and no --yes is exit 5, nothing run.
    const generate = run('stages', 'generate', '--entry', 'main.py:run_agent');
    assert.equal(generate.code, 5);
    assert.equal(fs.existsSync(generate.fakes.ran), false);
  } finally {
    ctx.cleanup();
  }
  const multi = await mappedMulti();
  try {
    const system = listStages.output.parse(cli(multi.home, ['--root', multi.root, 'stages', '--json']).json()) as any;
    assert.equal(system.parts.length, 2);
    assert.deepEqual(system.links, ['triage-loop hands leads to score-leads']);
  } finally {
    multi.cleanup();
  }
  const bare = await mapped({ map: false });
  try {
    const none = cli(bare.home, ['--root', bare.root, 'stages', '--json']);
    assert.equal(none.code, 3);
    assert.equal(none.json().error, 'no_map');
    assert.equal(cli(bare.home, ['--root', bare.root, 'changes']).code, 3);
    assert.equal(fs.existsSync(path.join(bare.root, '.yamori')), false, 'reading creates nothing in the project');
  } finally {
    bare.cleanup();
  }
});

test('config: path, set, get; bad values are refused; the file is 0600', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-cli-'));
  try {
    const file = ConfigPathOutput.parse(cli(home, ['config', 'path', '--json']).json()).path;
    assert.equal(file, path.join(home, 'config.json'));
    assert.equal(cli(home, ['config', 'get']).stdout, 'No settings yet: Yamori uses its defaults.\n');
    assert.equal(cli(home, ['config', 'set', 'provider', 'codex']).code, 0);
    assert.equal(cli(home, ['config', 'set', 'model', 'gpt-5.5']).code, 0);
    assert.equal(cli(home, ['config', 'set', 'autoUpdate', 'false']).code, 0);
    assert.equal(cli(home, ['config', 'set', 'teamName', 'acme']).code, 0, 'unknown keys are kept');
    const absolute = path.join(home, 'bin', 'claude');
    assert.equal(cli(home, ['config', 'set', 'providerPaths.claude', absolute]).code, 0);
    assert.equal(cli(home, ['config', 'set', 'provider', 'gpt']).code, 2);
    assert.equal(cli(home, ['config', 'set', 'effort', 'huge']).code, 2);
    assert.equal(cli(home, ['config', 'set', 'providerPaths.claude', 'relative/claude']).code, 2);
    assert.equal(cli(home, ['config', 'set', 'autoUpdate', 'maybe']).code, 2);
    assert.equal(cli(home, ['config', 'set', 'updateCheck', 'maybe']).code, 2, 'updateCheck is true or false');
    const all = ConfigGetOutput.parse(cli(home, ['config', 'get', '--json']).json());
    assert.deepEqual(all.value, {
      provider: 'codex',
      model: 'gpt-5.5',
      autoUpdate: false,
      teamName: 'acme',
      providerPaths: { claude: absolute },
    });
    assert.equal(cli(home, ['config', 'get', 'providerPaths.claude']).stdout.trim(), absolute);
    // Every setting on its own line, nested ones by their dotted key.
    const listed = cli(home, ['config', 'get']).stdout;
    assert.match(listed, /^provider {15}codex$/m);
    assert.match(
      listed,
      new RegExp(`^providerPaths\\.claude {3}${absolute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'),
    );
    assert.match(cli(home, ['config', 'set', 'provider', 'claude']).stderr, /^✓ Set provider to claude\.$/m);
    assert.equal(cli(home, ['config', 'set', 'model']).code, 0, 'no value removes it');
    assert.equal(cli(home, ['config', 'get', 'model']).code, 1);
    if (posix) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('doctor: the report matches its schema and finds the map', { skip }, async () => {
  const ctx = await mapped();
  try {
    const report = cli(ctx.home, ['--root', ctx.root, 'doctor', '--json']);
    assert.equal(report.code, 0, report.stderr);
    const value = DoctorOutput.parse(report.json());
    assert.equal(value.node.ok, true);
    assert.equal(value.sqlite.ok, true);
    assert.equal(value.sqlite.wal, true);
    assert.deepEqual(value.runtime, { name: 'node', version: process.versions.node });
    assert.deepEqual(
      value.providers.map((item) => item.id),
      ['claude', 'codex', 'cursor', 'grok', 'antigravity'],
    );
    assert.equal(value.providers[2]?.found, false);
    assert.deepEqual(value.project, { root: ctx.root, map: true, parts: 1 });
    const text = cli(ctx.home, ['--root', ctx.root, 'doctor']).stdout;
    assert.match(text, /✓ SQLite\s+\S+, WAL/);
    assert.match(text, /^ {2}✓ repo\s+1 part mapped$/m);
    // An AI CLI you don't have is not a warning; signed out ones are.
    assert.match(text, /· Cursor\s+not installed/);
    assert.match(text, /! Ready, with 2 warnings\./);
  } finally {
    ctx.cleanup();
  }
});

test('mcp install: prints, registers and removes through the agent CLIs and Cursor config', { skip: !posix }, () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-cli-')));
  try {
    const launch = npxLaunch('darwin');
    assert.deepEqual(launch, { command: 'npx', args: ['-y', 'yamori', 'mcp'] });
    assert.deepEqual(npxLaunch('win32'), { command: 'cmd', args: ['/c', 'npx', '-y', 'yamori', 'mcp'] });
    // The single-file binary registers itself: agents need no Node to start it.
    assert.deepEqual(agentLaunch('/usr/local/bin/yamori'), { command: '/usr/local/bin/yamori', args: ['mcp'] });
    assert.deepEqual(agentLaunch(undefined), npxLaunch());

    const printed = InstallOutput.parse(cli(home, ['mcp', 'install', 'claude', '--print', '--json']).json());
    assert.deepEqual(printed.command?.slice(1), [
      'mcp',
      'add',
      '--scope',
      'user',
      'yamori',
      '--',
      'npx',
      '-y',
      'yamori',
      'mcp',
    ]);
    assert.equal(fs.existsSync(path.join(home, 'ran.log')), false, '--print runs nothing');
    assert.match(cli(home, ['mcp', 'install', 'codex', '--print']).stdout, /codex mcp add yamori -- npx -y yamori mcp/);
    assert.equal(cli(home, ['mcp', 'install', 'codex', '--scope', 'project']).code, 2);
    assert.equal(cli(home, ['mcp', 'install', 'windsurf']).code, 2);

    const claude = cli(home, ['mcp', 'install', 'claude', '--scope', 'project']);
    assert.equal(claude.code, 0, claude.stdout + claude.stderr);
    assert.match(claude.stdout, /✓ Claude Code connected/);
    assert.deepEqual(claude.fakes.ranLog().trim().split('\n'), [
      'claude mcp remove --scope project yamori',
      'claude mcp add --scope project yamori -- npx -y yamori mcp',
    ]);
    const missing = cli(home, ['mcp', 'install', 'codex'], { YAMORI_CODEX_PATH: path.join(home, 'nowhere') });
    assert.equal(missing.code, 4);

    // Cursor: only when ~/.cursor exists; other servers in mcp.json are kept.
    assert.equal(cli(home, ['mcp', 'install', 'cursor']).code, 4);
    fs.mkdirSync(path.join(home, '.cursor'));
    fs.writeFileSync(
      path.join(home, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'x' } } }),
    );
    assert.equal(cli(home, ['mcp', 'install', 'cursor']).code, 0);
    const config = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(config.mcpServers, { other: { command: 'x' }, yamori: launch });
    const removed = InstallOutput.parse(cli(home, ['mcp', 'install', 'cursor', '--remove', '--json']).json());
    assert.equal(removed.changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers, {
      other: { command: 'x' },
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('yamori --root <dir> mcp serves the lean tools through the command line', { skip }, async () => {
  const ctx = await mapped();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, '--root', ctx.root, 'mcp'],
    env: { ...process.env, YAMORI_HOME: ctx.home, PATH: path.join(ctx.home, 'no-bin'), HOME: ctx.home } as Record<
      string,
      string
    >,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 8);
    const reply = (await client.callTool({ name: 'list_stages', arguments: {} })) as any;
    assert.equal(JSON.parse(reply.content[0].text).workflow, 'run-agent');
  } finally {
    await client.close();
    ctx.cleanup();
  }
});

test('yamori serve shows the map page on this machine, and only to that page', { skip }, async () => {
  // A port fetch will open: not one of its refused ports (5060, 5061, 6000, 6665-6669, …).
  const ctx = await mapped();
  // A feature in a worktree of its own, and an Orca that takes its time to answer about it.
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: ctx.root,
      stdio: 'ignore',
    });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start', '--allow-empty');
  git('worktree', 'add', '-q', '-b', 'refunds', path.join(ctx.home, 'refunds'));
  fs.mkdirSync(ctx.home, { recursive: true });
  const slow = path.join(ctx.home, 'slow-orca.mjs');
  fs.writeFileSync(slow, `#!${process.execPath}\nsetTimeout(() => console.log("{}"), 6000);\n`, { mode: 0o755 });
  const child = spawn(
    process.execPath,
    [BIN, '--root', ctx.root, 'serve', '--port', String(41000 + (process.pid % 900))],
    {
      env: {
        ...process.env,
        YAMORI_HOME: ctx.home,
        HOME: ctx.home,
        USERPROFILE: ctx.home,
        APPDATA: ctx.home,
        PATH: '/usr/bin:/bin',
        YAMORI_ORCA_PATH: slow,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    out += chunk;
  });
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no address in: ${out}`)), 60_000);
      const check = () => {
        const found = /http:\/\/localhost:\d+\//.exec(out);
        if (found) {
          clearTimeout(timer);
          resolve(found[0]);
        }
      };
      child.stdout.on('data', check);
      child.on('exit', () => reject(new Error(`stopped: ${out}`)));
    });
    assert.match(out, new RegExp(`Yamori map for ${path.basename(ctx.root)}`));
    const page = await fetch(url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /id="stages-view"/);
    const token = /const __t = "([^"]+)"/.exec(html)?.[1];
    assert.ok(token, 'the page carries its key');
    // Another page in your browser cannot drive the map or listen to it.
    assert.equal((await fetch(new URL('/msg', url), { method: 'POST', body: '{}' })).status, 403);
    assert.equal((await fetch(new URL('/events', url))).status, 403);
    assert.equal(
      (await fetch(new URL('/msg', url), { method: 'POST', headers: { 'x-yamori': token }, body: '{"type":"ready"}' }))
        .status,
      204,
    );
    // What is asked is received at once, however long the answer takes: a browser has few connections to
    // spare, and the next click needs one.
    const began = Date.now();
    await fetch(new URL('/msg', url), {
      method: 'POST',
      headers: { 'x-yamori': token },
      body: '{"type":"map/worktreeAgents","req":1,"names":["refunds"]}',
    });
    assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms`);
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode === null ? child.once('exit', resolve) : resolve(undefined)));
    ctx.cleanup();
  }
});

test('color: only on a terminal or with FORCE_COLOR; never with NO_COLOR, --no-color or --json', { skip }, async () => {
  const ctx = await mapped();
  try {
    const run = (args: string[], env: Record<string, string | undefined> = {}) =>
      cli(ctx.home, ['--root', ctx.root, ...args], env);
    assert.equal(hasColor(run(['stages']).stdout), false, 'piped: plain');
    const forced = run(['stages'], { FORCE_COLOR: '1' }).stdout;
    assert.equal(hasColor(forced), true, 'FORCE_COLOR colors piped output');
    assert.equal(strip(forced), run(['stages']).stdout, 'same words and layout');
    assert.equal(hasColor(run(['stages'], { FORCE_COLOR: '1', NO_COLOR: '1' }).stdout), false);
    assert.equal(hasColor(run(['stages', '--no-color'], { FORCE_COLOR: '1' }).stdout), false);
    const json = run(['stages', '--json'], { FORCE_COLOR: '1' }).stdout;
    assert.equal(hasColor(json), false);
    listStages.output.parse(JSON.parse(json));
  } finally {
    ctx.cleanup();
  }
});

test('no command prints ExperimentalWarning', () => {
  assert.ok(stderrs.length > 10);
  for (const text of stderrs) assert.doesNotMatch(text, /ExperimentalWarning/);
});
