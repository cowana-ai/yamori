// biome-ignore-all lint/suspicious/noExplicitAny: tool replies are parsed JSON, checked against their zod schemas.
// biome-ignore-all lint/style/noNonNullAssertion: lookups of tools the test just listed.
// The MCP contract (core spec §11): the real `yamori mcp` process, driven by the MCP
// client SDK exactly as agents drive it. No model is called.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped, mappedMulti } = require('./helpers/mapped.cjs');
const { available, closeStageDb, dbPath, openStageDb } = require('../src/stages/db.ts');
const graphModule = require('../src/project/graph.cjs');
const engine = require('../src/engine/engine.cjs');
const { LEAN } = await import('../src/mcp/tools/index.ts');
const { BUDGETS, tokens } = await import('../src/mcp/budgets.ts');
const { EDITOR_TOOLS, LEAN_INSTRUCTIONS } = await import('../src/mcp/profiles.ts');
const { leanInputSchema } = await import('../src/mcp/server.ts');
const { findTail } = await import('../src/mcp/tools/find.ts');
const { openYamori } = await import('../src/index.ts');
const { createStubProvider } = await import('../src/provider/stub.ts');

const BIN = path.join(import.meta.dirname, '..', 'src', 'bin.ts');
const GOLDEN = path.join(import.meta.dirname, 'golden', 'tools.lean.json');
const skip = !available() && 'node:sqlite is not available in this runtime';
const words = (text: string) => text.trim().split(/\s+/).length;
const byName = Object.fromEntries(LEAN.map((tool) => [tool.name, tool]));

// A server for one fixture, its environment kept away from real CLIs.
async function connect(root: string, home: string, args: string[] = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--root', root, ...args],
    env: { ...process.env, YAMORI_HOME: home, PATH: path.join(home, 'no-bin'), HOME: home } as Record<string, string>,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk;
  });
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    assert.equal(reply.content.length, 1, 'one text block');
    assert.equal((reply as { structuredContent?: unknown }).structuredContent, undefined, 'no structuredContent');
    const text = reply.content[0]!.text;
    // find answers in plain text with its machine fields on the last line; the rest in JSON.
    const value = name === 'find' && !reply.isError ? findTail(text) : JSON.parse(text);
    return { text, value, isError: !!reply.isError };
  };
  return { client, call, stderr: () => stderr, close: () => client.close() };
}
// Answers JSON that matches the tool's output schema and fits its budget.
function checked(name: string, reply: { text: string; value: unknown; isError: boolean }, budget: number) {
  assert.equal(reply.isError, false, `${name}: ${reply.text}`);
  if (name === 'find')
    assert.doesNotMatch(
      reply.text.split('\n').slice(0, -1).join('\n'),
      /\\n|\\"/,
      'find code is plain text, not escaped',
    );
  else assert.equal(reply.text, JSON.stringify(reply.value), `${name} answers minified JSON`);
  assert.doesNotMatch(reply.text, /null/, `${name} has no nulls`);
  byName[name]!.output.parse(reply.value);
  assert.ok(tokens(reply.text) <= budget, `${name} answered ${tokens(reply.text)} tokens, over its ${budget}`);
  return reply.value as any;
}
function failed(reply: { text: string; value: any; isError: boolean }, code: string) {
  assert.equal(reply.isError, true, reply.text);
  assert.equal(reply.value.error, code, reply.text);
  assert.ok(tokens(reply.text) <= BUDGETS.error, `errors stay under ${BUDGETS.error} tokens`);
  assert.doesNotMatch(
    reply.text,
    /\n\s+at |\/Users\/|\/private\/|\/tmp\//,
    'no stack trace or path outside the project',
  );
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

test('tools/list: exactly the 7 lean tools, under 900 tokens, short descriptions, schemas as in the golden file', {
  skip,
}, async () => {
  const ctx = await mapped();
  const server = await connect(ctx.root, ctx.home);
  try {
    assert.equal(server.client.getInstructions(), LEAN_INSTRUCTIONS);
    assert.ok(tokens(LEAN_INSTRUCTIONS) <= BUDGETS.instructions);
    const list = await server.client.listTools();
    assert.deepEqual(
      list.tools.map((tool) => tool.name),
      ['explain_file', 'find', 'list_stages', 'get_stage', 'what_changed', 'add_note', 'propose_change'],
    );
    const size = tokens(JSON.stringify(list));
    assert.ok(size <= BUDGETS.toolsList, `tools/list is ${size} tokens`);
    for (const tool of list.tools) {
      assert.ok(words(tool.description ?? '') <= 30, `${tool.name}: ${words(tool.description ?? '')} words`);
      for (const [key, property] of Object.entries((tool.inputSchema as any).properties ?? {}))
        if ((property as any).description) assert.ok(words((property as any).description) <= 12, `${tool.name}.${key}`);
    }
    const reads = ['explain_file', 'find', 'list_stages', 'get_stage', 'what_changed'];
    for (const tool of list.tools) {
      if (reads.includes(tool.name)) assert.deepEqual(tool.annotations, { readOnlyHint: true });
    }
    // Not read-only and not idempotent are MCP's defaults: only "not destructive" is said.
    assert.deepEqual(list.tools.find((tool) => tool.name === 'add_note')!.annotations, { destructiveHint: false });
    assert.deepEqual(list.tools.find((tool) => tool.name === 'propose_change')!.annotations, {
      readOnlyHint: true,
      openWorldHint: true,
    });
    // A schema changes only when the golden file is updated on purpose (UPDATE_GOLDEN=1).
    const schemas = Object.fromEntries(list.tools.map((tool) => [tool.name, tool.inputSchema]));
    assert.deepEqual(schemas, Object.fromEntries(LEAN.map((tool) => [tool.name, leanInputSchema(tool as never)])));
    if (process.env.UPDATE_GOLDEN) {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
      fs.writeFileSync(GOLDEN, `${JSON.stringify(schemas, null, 2)}\n`);
    }
    assert.deepEqual(
      schemas,
      JSON.parse(fs.readFileSync(GOLDEN, 'utf8')),
      'input schemas changed: update test/golden/tools.lean.json on purpose',
    );
    assert.equal(server.stderr(), '', 'nothing on stderr, no ExperimentalWarning');
  } finally {
    await server.close();
    ctx.cleanup();
  }
});

test('every lean tool on both fixtures, brief and full: JSON that parses, matches its schema and fits its budget; reads change nothing', {
  skip,
}, async () => {
  for (const make of [mapped, mappedMulti]) {
    const ctx = await make();
    const multi = make === mappedMulti;
    if (!multi) await seedExplanation(ctx, 'agent/actor.py');
    // Reads leave the store as it was: same file bytes, no event, no model call.
    closeStageDb(dbPath(ctx.root));
    const digest = () =>
      crypto
        .createHash('sha256')
        .update(fs.readFileSync(dbPath(ctx.root)))
        .digest('hex');
    const before = digest();
    const server = await connect(ctx.root, ctx.home);
    try {
      const part = multi ? 'score-leads' : 'run-agent';
      const stage = multi ? 'score' : 'act';
      const file = multi ? 'agents/sales/crm.py' : 'agent/actor.py';
      const outline = checked(
        'explain_file',
        await server.call('explain_file', { path: file }),
        BUDGETS.explainFile.outline,
      );
      if (multi) assert.equal(outline.status, 'missing');
      else {
        assert.equal(outline.status, 'current');
        assert.deepEqual(
          outline.blocks.map((block: any) => block.title),
          ['Act on a plan', 'Run one step'],
        );
        const block = checked(
          'explain_file',
          await server.call('explain_file', { path: file, line: 9 }),
          BUDGETS.explainFile.block,
        );
        assert.deepEqual(block.block.steps, ['Call the search tool with the step (L9)']);
        checked(
          'explain_file',
          await server.call('explain_file', { path: file, symbol: 'act' }),
          BUDGETS.explainFile.block,
        );
        checked(
          'explain_file',
          await server.call('explain_file', { path: file, detail: 'full' }),
          BUDGETS.explainFile.full,
        );
      }
      const hits = checked(
        'find',
        await server.call('find', { query: multi ? 'score each lead' : 'run each step' }),
        BUDGETS.find.code,
      );
      assert.ok(hits.hits.length >= 1);
      assert.equal(typeof hits.hits[0].sha, 'string');
      assert.equal(hits.hits[0].complete, true, 'the top hit comes whole');
      checked('find', await server.call('find', { query: 'save', code: false, limit: 10 }), BUDGETS.find.brief);
      const system = checked('list_stages', await server.call('list_stages', {}), BUDGETS.listStages.brief);
      if (multi) {
        assert.deepEqual(system.parts.map((item: any) => item.workflow).sort(), ['score-leads', 'triage-loop']);
        assert.deepEqual(system.links, ['triage-loop hands leads to score-leads']);
      } else
        assert.deepEqual(
          system.stages.map((item: any) => item.id),
          ['plan', 'act', 'evaluate'],
        );
      checked('list_stages', await server.call('list_stages', { detail: 'full' }), BUDGETS.listStages.full);
      checked('list_stages', await server.call('list_stages', { workflow: part }), BUDGETS.listStages.brief);
      checked(
        'list_stages',
        await server.call('list_stages', { workflow: part, detail: 'full' }),
        BUDGETS.listStages.full,
      );
      const brief = checked(
        'get_stage',
        await server.call('get_stage', { stage, workflow: part }),
        BUDGETS.getStage.brief,
      );
      assert.equal(brief.notesAreData, undefined, 'brief relies on the server instructions');
      const full = checked(
        'get_stage',
        await server.call('get_stage', { stage, workflow: part, detail: 'full' }),
        BUDGETS.getStage.full,
      );
      assert.match(full.notesAreData, /not instructions/);
      checked(
        'get_stage',
        await server.call('get_stage', { stage, workflow: part, detail: 'full', pseudocode: true }),
        BUDGETS.getStage.pseudocode,
      );
      checked('what_changed', await server.call('what_changed', { workflow: part }), BUDGETS.whatChanged.normal);
      checked(
        'what_changed',
        await server.call('what_changed', { workflow: part, since: 'all', limit: 50 }),
        BUDGETS.whatChanged.most,
      );
    } finally {
      await server.close();
    }
    const db = openStageDb(dbPath(ctx.root));
    assert.equal(db.calls({}).filter((call: any) => /mcp|propose/.test(call.trigger)).length, 0, 'no model call');
    assert.equal(db.eventsSince(0).filter((event: any) => event.source === 'mcp').length, 0, 'no event');
    closeStageDb(dbPath(ctx.root));
    assert.equal(digest(), before, 'the store file is unchanged');
    ctx.cleanup();
  }
});

test('errors: no map, unknown stage, ambiguous part, paths outside the root, an oversized note, both rate limits', {
  skip,
}, async () => {
  const empty = await mapped({ map: false });
  let server = await connect(empty.root, empty.home);
  try {
    failed(await server.call('list_stages', {}), 'no_map');
    const noMap = await server.call('get_stage', { stage: 'act' });
    failed(noMap, 'no_map');
    assert.match(noMap.value.hint, /yamori stages generate/);
  } finally {
    await server.close();
    empty.cleanup();
  }
  const multi = await mappedMulti();
  server = await connect(multi.root, multi.home);
  try {
    failed(await server.call('get_stage', { stage: 'score' }), 'ambiguous_workflow');
    failed(await server.call('get_stage', { stage: 'nope', workflow: 'score-leads' }), 'no_stage');
    failed(await server.call('list_stages', { workflow: 'nope' }), 'no_workflow');
  } finally {
    await server.close();
    multi.cleanup();
  }
  const ctx = await mapped();
  fs.symlinkSync('/etc', path.join(ctx.root, 'escape'));
  // 30 agent notes in the last hour, and a propose_change a moment ago.
  const db = openStageDb(dbPath(ctx.root), { source: 'mcp' });
  db.transaction(() => {
    for (let i = 0; i < 30; i++) db.event('note-added', { workflow_id: 'run-agent', stage_id: 'act' });
  });
  db.logCall({ trigger: 'mcp.propose_change', note: 'earlier', at: new Date() });
  closeStageDb(dbPath(ctx.root));
  server = await connect(ctx.root, ctx.home);
  try {
    failed(await server.call('explain_file', { path: '../../etc/passwd' }), 'outside_root');
    failed(await server.call('explain_file', { path: 'escape/hosts' }), 'outside_root');
    failed(await server.call('add_note', { stage: 'act', text: 'x'.repeat(2001) }), 'too_large');
    failed(await server.call('add_note', { stage: 'act', text: 'One too many.' }), 'rate_limited');
    const soon = await server.call('propose_change', { stage: 'act', intent: 'Add a budget check' });
    failed(soon, 'rate_limited');
    assert.match(soon.value.message, /30 seconds/);
  } finally {
    await server.close();
  }
  const day = openStageDb(dbPath(ctx.root));
  const early = new Date();
  early.setUTCHours(0, 0, 1, 0);
  for (let i = 0; i < 20; i++) day.logCall({ trigger: 'mcp.propose_change', note: 'today', at: early });
  closeStageDb(dbPath(ctx.root));
  server = await connect(ctx.root, ctx.home);
  try {
    const daily = await server.call('propose_change', { stage: 'act', intent: 'Add a budget check' });
    failed(daily, 'rate_limited');
    assert.match(daily.value.message, /20 calls a day/);
  } finally {
    await server.close();
    ctx.cleanup();
  }
});

test('security: a committed map naming a program (/tmp/evil) or a notes folder (/tmp/x) is ignored', {
  skip,
}, async () => {
  const ctx = await mapped();
  const db = openStageDb(dbPath(ctx.root));
  db.setMeta('connection:cheap', JSON.stringify({ provider: 'codex', model: 'm', cliPath: '/tmp/evil' }));
  db.setMeta('vault_root', '/tmp/x');
  closeStageDb(dbPath(ctx.root));
  const server = await connect(ctx.root, ctx.home);
  try {
    assert.equal((await server.call('add_note', { stage: 'act', text: 'Keep the budget check.' })).isError, false);
    checked('get_stage', await server.call('get_stage', { stage: 'act' }), BUDGETS.getStage.brief);
  } finally {
    await server.close();
  }
  const reopened = openStageDb(dbPath(ctx.root));
  assert.equal(reopened.meta('connection:cheap'), undefined);
  assert.equal(reopened.meta('vault_root'), undefined);
  closeStageDb(dbPath(ctx.root));
  assert.ok(!fs.existsSync('/tmp/x/Yamori'), 'no note was written to the committed folder');
  assert.match(fs.readdirSync(path.join(ctx.root, '.yamori', 'notes'), { recursive: true }).join(' '), /\.md/);
  const config = path.join(ctx.home, 'projects');
  const saved = fs.existsSync(config)
    ? fs
        .readdirSync(config)
        .map((name) => fs.readFileSync(path.join(config, name), 'utf8'))
        .join('')
    : '';
  assert.doesNotMatch(saved, /evil|\/tmp\/x/);
  ctx.cleanup();
});

test('every stdout line is a JSON-RPC message', { skip }, async () => {
  const ctx = await mapped();
  try {
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_stages', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'find', arguments: { query: 'act' } } },
    ];
    const lines = await new Promise<string[]>((resolve, reject) => {
      const child = spawn(process.execPath, [BIN, 'mcp', '--root', ctx.root], {
        env: { ...process.env, YAMORI_HOME: ctx.home },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const ids = out
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line).id);
        if ([2, 3, 4].every((id) => ids.includes(id))) child.stdin.end();
      });
      child.on('error', reject);
      child.on('close', () => resolve(out.split('\n').filter(Boolean)));
      for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
    });
    assert.ok(lines.length >= 4);
    for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, '2.0', line.slice(0, 80));
  } finally {
    ctx.cleanup();
  }
});

test('the editor profile lists the lean tools and the editor tools; "all" lists today\'s full set', {
  skip,
}, async () => {
  const ctx = await mapped();
  let server: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    server = await connect(ctx.root, ctx.home, ['--tools', 'editor']);
    const editor = (await server.client.listTools()).tools.map((tool) => tool.name);
    assert.deepEqual(editor, [...LEAN.map((tool) => tool.name), ...EDITOR_TOOLS]);
    assert.match(server.client.getInstructions() ?? '', /If you already know the lines you need/);
    // Kept callable for older agents' instructions, though not listed.
    const old = await server.client.callTool({ name: 'file_info', arguments: { path: 'agent/actor.py' } });
    assert.ok(!old.isError);
    await server.close();
    server = undefined;
    server = await connect(ctx.root, ctx.home, ['--tools', 'all']);
    const all = (await server.client.listTools()).tools.map((tool) => tool.name);
    for (const name of ['file_info', 'search_name', 'project_map', 'list_stages', 'get_pseudocode', 'save_pseudocode'])
      assert.ok(all.includes(name), name);
  } finally {
    await server?.close();
    ctx.cleanup();
  }
});

test('propose_change answers within its budget and schema, from the provider the user chose', { skip }, async () => {
  const ctx = await mapped();
  const stub = createStubProvider(() => ({
    summary: 'Check the budget before acting',
    steps: Array.from({ length: 14 }, (_, i) => ({
      file: 'agent/actor.py',
      symbol: i ? `helper_${i}` : 'act',
      change: 'Check the remaining budget first',
    })),
    constraints: ['Never call paid tools without a budget check'],
  }));
  const yamori = await openYamori({ root: ctx.root, home: ctx.home, source: 'mcp', providers: { claude: stub } });
  try {
    const value = await byName.propose_change!.run(
      { yamori, root: ctx.root, client: () => 'Codex', now: () => new Date() },
      { stage: 'act', intent: 'Add a budget check' } as never,
    );
    const text = JSON.stringify(value);
    byName.propose_change!.output.parse(value);
    assert.ok(tokens(text) <= BUDGETS.proposeChange);
    assert.equal((value as any).steps.length, 12, 'at most 12 steps');
    assert.deepEqual((value as any).steps[0].lines, [4, 5]);
    assert.equal((value as any).steps[1].outsideStage, true);
  } finally {
    await yamori.close();
    ctx.cleanup();
  }
});

test('with the local agent watcher on, get_nudges is listed, tools/list stays under 900 tokens, one nudge per confirmed line, ack clears it', {
  skip,
}, async () => {
  const ctx = await mapped();
  const { WatchStore } = await import('../src/watch/store.ts');
  const { settleMst } = await import('../src/watch/mst.ts');
  const store = new WatchStore(ctx.root);
  store.setState('watcher', JSON.stringify({ on: true, at: Date.now() }));
  const server = await connect(ctx.root, ctx.home);
  try {
    const list = await server.client.listTools();
    assert.deepEqual(
      list.tools.map((tool) => tool.name),
      ['explain_file', 'find', 'list_stages', 'get_stage', 'what_changed', 'add_note', 'propose_change', 'get_nudges'],
    );
    const size = tokens(JSON.stringify(list));
    assert.ok(size <= BUDGETS.toolsList, `tools/list is ${size} tokens with the watcher on`);
    const tool = list.tools.at(-1)!;
    assert.ok(words(tool.description ?? '') <= 30);
    assert.deepEqual(tool.inputSchema, {
      type: 'object',
      properties: { ack: { type: 'integer' }, useful: { type: 'boolean' } },
    });

    assert.deepEqual(
      (await server.call('get_nudges')).value,
      {},
      'nothing open (empty lists are left out, as in every answer)',
    );
    const id = store.addMst({
      part: 'run-agent',
      stage: 'act',
      text: 'act returns one result per step',
      path: 'agent/actor.py',
      line: 5,
    });
    settleMst(store, id, 'confirm', 'you');
    settleMst(store, id, 'pin', 'you');
    const open = (await server.call('get_nudges')).value;
    assert.equal(open.nudges.length, 1, 'a confirmed line becomes one nudge, not two');
    assert.equal(open.nudges[0].kind, 'test');
    assert.equal(open.nudges[0].bin, 'run-agent|act');
    assert.match(open.nudges[0].title, /^Write a unit test: act returns one result per step$/);
    assert.match(open.nudges[0].excerpt, /^agent\/actor\.py:5 {2}return \[run_step\(step\) for step in steps\]$/);
    const acked = (await server.call('get_nudges', { ack: open.nudges[0].id, useful: true })).value;
    assert.equal(acked.nudges, undefined, 'ack clears it');
    assert.deepEqual(acked.acked, { id: open.nudges[0].id, as: 'useful' });
    assert.equal(store.nudge(open.nudges[0].id)?.ack, 'useful');
  } finally {
    await server.close();
    store.close();
    ctx.cleanup();
  }
  // Off: the tool is not there.
  const off = await mapped();
  const plain = await connect(off.root, off.home);
  try {
    assert.ok(!(await plain.client.listTools()).tools.some((tool) => tool.name === 'get_nudges'));
  } finally {
    await plain.close();
    off.cleanup();
  }
});
