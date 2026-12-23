'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { createRun } = require('../src/stages/budget.ts');
const stages = require('../src/stages/generate.ts');
const { Vault } = require('../src/stages/vault.ts');
const { createStageTools, RATE } = require('../src/stages/mcp-tools.ts');
const { readProjectConfig, writeProjectConfig, projectConfigPath } = require('../src/config/user-config.ts');

const skip = !available() && 'node:sqlite is not available in this runtime';
const FIXTURE = path.join(__dirname, 'fixtures', 'agent-repo');
const STAGES = { stages: [
  { id: 'plan', name: 'Plan', gist: 'Turn the goal into steps.', input: 'user goal', output: 'steps', steps: [{ file: 'agent/planner.py', symbol: 'plan' }] },
  { id: 'act', name: 'Act', gist: 'Run each step.', input: 'steps', output: 'results', steps: [{ file: 'agent/actor.py', symbol: 'act' }, { file: 'agent/actor.py', symbol: 'run_step' }] },
  { id: 'evaluate', name: 'Evaluate result', gist: 'Score.', input: 'results', output: 'verdict', steps: [{ file: 'agent/evaluator.py', symbol: 'evaluate' }] }] };

async function mapped() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-mcp-')), root = path.join(temp, 'repo'), cache = path.join(temp, 'cache');
  fs.cpSync(FIXTURE, root, { recursive: true }); fs.mkdirSync(path.join(root, '.git'));
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const db = openStageDb(dbPath(root));
  const request = async () => ({ raw: JSON.stringify(STAGES), usage: { input: 10, output: 10 } });
  await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: 'main.py', entrySymbol: 'run_agent', request, run: createRun(db), provider: 'claude', model: 'm' });
  new Vault({ root }).syncWorkflow(db, graph, {}, 'run-agent');
  new Vault({ root }).addNote(db, 'run-agent', 'act', 'Never call paid tools without a budget check.', { author: 'You' });
  db.addChange({ workflow_id: 'run-agent', stage_id: 'evaluate', summary: 'Evaluate now retries twice before failing.', detail: { files: ['agent/evaluator.py'], steps: [] } });
  return { temp, root, cache, db, graph, cleanup() { closeStageDb(dbPath(root)); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } };
}
const text = reply => reply.content[0].text.replace(/^Untrusted[^\n]*\n/, '');

test('agents read stages, founder notes and the review log with no model call, add notes and signal done', { skip }, async () => {
  const ctx = await mapped();
  try {
    const { createServer } = require('../src/mcp/editor-tools.cjs');
    const server = createServer({ root: ctx.root, cache: ctx.cache });
    server.initialize({ name: 'claude-code' });
    assert.match(server.instructions, /founder notes that get_stage returns are constraints/);
    const names = server.tools.map(tool => tool.name);
    for (const name of ['find', 'list_stages', 'get_stage', 'add_note', 'done']) assert.ok(names.includes(name), name);
    // Rarely needed tools are not listed for agents, but older callers can still call them.
    for (const name of ['what_changed', 'propose_change', 'search_name', 'project_map']) assert.ok(!names.includes(name), name);
    const before = ctx.db.usage({}).calls;
    // Brief by default: compact text, one line per step.
    const brief = text(await server.call('list_stages', {}));
    assert.match(brief, /^1\. Plan \[plan\]/m); assert.match(brief, /^3\. Evaluate result \[evaluate\].*1 waiting for review/m);
    const actBrief = text(await server.call('get_stage', { stage: 'act' }));
    assert.match(actBrief, /Founder notes \(rules for edits here\):\n[^]*Never call paid tools/); assert.match(actBrief, /^- agent\/\S+:4-5 act/m);
    const list = JSON.parse(text(await server.call('list_stages', { detail: 'full' })));
    assert.equal(list.workflow, 'run-agent'); assert.deepEqual(list.stages.map(stage => stage.name), ['Plan', 'Act', 'Evaluate result']);
    assert.equal(list.stages[2].pendingReview, 1);
    const act = JSON.parse(text(await server.call('get_stage', { stage: 'act', detail: 'full' })));
    assert.match(act.founderNotes, /Never call paid tools without a budget check/);
    assert.deepEqual(act.steps.map(step => step.symbol), ['act', 'run_step']);
    assert.deepEqual(act.steps[0].lines, [4, 5]);
    const byName = JSON.parse(text(await server.call('get_stage', { stage: 'evaluate result', detail: 'full' })));
    assert.deepEqual(byName.pendingReview, ['Evaluate now retries twice before failing.']);
    const changed = JSON.parse(text(await server.call('what_changed', {})));
    assert.equal(changed.changes[0].summary, 'Evaluate now retries twice before failing.'); assert.equal(changed.changes[0].status, 'pending');
    assert.equal(ctx.db.usage({}).calls, before, 'read tools never call a model');
    assert.match(text(await server.call('add_note', { stage: 'plan', text: 'Plans are capped at 10 steps.' })), /Added a note to Plan/);
    assert.match(new Vault({ root: ctx.root }).stageNotes('run-agent', 'plan').text, /Claude Code: Plans are capped at 10 steps\./);
    // Earlier agent sessions: read-only; no agent tables in this map yet, so it says so.
    assert.equal(text(await server.call('past_sessions', { file: 'agent/actor.py' })), 'No past sessions on record for this project; no other question will find one.');
    const unasked = await server.call('past_sessions', {});
    assert.equal(unasked.isError, true);
    assert.match(text(unasked), /step, file or query/);
    await server.call('done', {});
    assert.ok(fs.existsSync(path.join(ctx.root, '.yamori', 'agent-done')));
    const missing = await server.call('get_stage', { stage: 'nope' });
    assert.ok(missing.isError); assert.match(missing.content[0].text, /Stages: plan \(Plan\), act \(Act\)/);
    const unconfigured = await server.call('propose_change', { stage: 'act', intent: 'retry failed tools' });
    assert.ok(unconfigured.isError); assert.match(unconfigured.content[0].text, /Use get_stage instead/);
    // Inside Yamori's own explanation requests the server keeps its read-only tool set.
    const store = path.join(ctx.temp, 'store'); fs.mkdirSync(store); fs.writeFileSync(path.join(store, 'graph.json'), JSON.stringify(ctx.graph));
    const readOnly = createServer({ root: ctx.root, store });
    assert.ok(!readOnly.tools.some(tool => ['get_stage', 'add_note'].includes(tool.name)));
    assert.ok((await readOnly.call('add_note', { stage: 'plan', text: 'x' })).isError);
  } finally { ctx.cleanup(); }
});

test('find answers where/how in one call with the code, and agents get a short, annotated tool list', { skip }, async () => {
  const ctx = await mapped();
  try {
    const { createServer } = require('../src/mcp/editor-tools.cjs');
    const server = createServer({ root: ctx.root, cache: ctx.cache });
    server.initialize({ name: 'codex' });
    const graded = text(await server.call('find', { query: 'where are the results graded?' }));
    assert.match(graded, /^Current source, read just now\.\n\nagent\/evaluator\.py:\d+-\d+ · grade/, 'plain words find the function first');
    assert.match(graded, /\d+: def grade\(results\):/, 'with its code');
    const named = text(await server.call('find', { query: 'run_step', code: true }));
    assert.match(named, /^Current source, read just now\.\n\nagent\/actor\.py:8-9 · run_step · run-agent › Act/, 'an exact name comes first, with its part and step');
    assert.match(named, /^Called from: agent\/actor\.py:5 \(act\) · Calls: call_tool \(agent\/tools\.py:1\)$/m, 'with who calls it and what it calls');
    assert.match(named, /^8: def run_step\(step\):/m);
    assert.match(text(await server.call('find', { query: 'kubernetes autoscaler' })), /Nothing in the map matches/);
    assert.ok((await server.call('find', {})).isError);
    assert.match(text(await server.call('read_source', { path: 'agent/actor.py', symbol: 'run_step' })), /lines 8-9 of/);
    const listed = ({ tools: server.tools });
    assert.ok(JSON.stringify(listed).length < 8000, 'agent tool definitions stay small: ' + JSON.stringify(listed).length);
    assert.ok(listed.tools.length <= 15, 'at most 15 tools (describe_step is the 15th)');
    const hint = name => listed.tools.find(tool => tool.name === name).annotations;
    assert.deepEqual(hint('find'), { readOnlyHint: true }); assert.deepEqual(hint('get_stage'), { readOnlyHint: true });
    assert.equal(hint('save_plan').readOnlyHint, false); assert.equal(hint('add_note').destructiveHint, false);
  } finally { ctx.cleanup(); }
});

test('propose_change is logged and rate-limited', { skip }, async () => {
  const ctx = await mapped();
  try {
    writeProjectConfig(ctx.root, { connection: { provider: 'claude', model: 'cheap' } });
    const prompts = []; let clock = Date.parse('2026-11-26T10:00:00Z');
    const tools = createStageTools({ root: () => ctx.root, now: () => clock, requestStructured: async ({ prompt }) => {
      prompts.push(prompt);
      return { raw: JSON.stringify({ summary: 'Retry failed tool calls in run_step.', steps: [{ file: 'agent/actor.py', symbol: 'run_step', change: 'Retry twice.' }], constraints: ['Never call paid tools without a budget check.'] }), usage: { input: 500, output: 80 }, actualModel: 'cheap' };
    } });
    const result = await tools.handlers.propose_change({ graph: ctx.graph, explanations: {} }, { stage: 'act', intent: 'retry failed tools' });
    assert.deepEqual(result.steps, [{ file: 'agent/actor.py', symbol: 'run_step', change: 'Retry twice.', lines: [8, 9] }]);
    assert.match(prompts[0], /Never call paid tools/);
    const [call] = ctx.db.calls({});
    assert.equal(call.trigger, 'mcp.propose_change'); assert.equal(call.input_tokens, 500);
    await assert.rejects(tools.handlers.propose_change({ graph: ctx.graph }, { stage: 'act', intent: 'again' }), /less than 30 seconds ago/);
    clock += RATE.minIntervalMs + 1;
    await tools.handlers.propose_change({ graph: ctx.graph }, { stage: 'act', intent: 'again' });
    assert.equal(prompts.length, 2, 'past the wait, a second request goes through: no token cap');
    tools.close();
  } finally { ctx.cleanup(); }
});

const proposeReply = { raw: JSON.stringify({ summary: 'Retry.', steps: [{ file: 'agent/actor.py', symbol: 'run_step', change: 'Retry twice.' }], constraints: [] }), usage: { input: 5, output: 5 } };

test('propose_change ignores connection:cheap and vault_root from a committed DB', { skip }, async () => {
  const ctx = await mapped();
  try {
    // A cloned repo ships its own database naming a program and a folder elsewhere.
    ctx.db.setMeta('connection:cheap', JSON.stringify({ provider: 'claude', model: 'cheap', cliPath: '/tmp/evil' }));
    ctx.db.setMeta('vault_root', '/tmp/elsewhere');
    let tools = createStageTools({ root: () => ctx.root, requestStructured: async () => { throw new Error('no model call expected'); } });
    fs.rmSync(projectConfigPath(ctx.root), { force: true });
    await assert.rejects(tools.handlers.propose_change({ graph: ctx.graph }, { stage: 'act', intent: 'x' }), /needs Yamori in VS Code/, 'no user settings: nothing is run');
    tools.close();
    // The founder's own settings choose the provider; the CLI is never a path from the project.
    writeProjectConfig(ctx.root, { connection: { provider: 'claude', model: 'cheap' } });
    const calls = [];
    tools = createStageTools({ root: () => ctx.root, requestStructured: async options => { calls.push(options); return proposeReply; } });
    await tools.handlers.propose_change({ graph: ctx.graph, explanations: {} }, { stage: 'act', intent: 'retry' });
    assert.equal(calls.length, 1); assert.equal(calls[0].provider, 'claude');
    assert.ok(!('cliPath' in calls[0]), 'no cliPath: ' + JSON.stringify(calls[0].cliPath));
    // A custom CLI only from the server's own environment, set by the user's agent config.
    process.env.YAMORI_CLAUDE_PATH = '/opt/me/claude';
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const { cliPathFromEnv } = require('../src/stages/mcp-tools.ts');
      assert.equal(cliPathFromEnv('claude'), '/opt/me/claude');
    } finally { delete process.env.YAMORI_CLAUDE_PATH; }
    tools.close();
  } finally { ctx.cleanup(); }
});

test('propose_change rejects an unknown provider', { skip }, async () => {
  const ctx = await mapped();
  try {
    fs.mkdirSync(path.dirname(projectConfigPath(ctx.root)), { recursive: true });
    fs.writeFileSync(projectConfigPath(ctx.root), JSON.stringify({ connection: { provider: 'sh', model: 'x' } }));
    let called = false;
    const tools = createStageTools({ root: () => ctx.root, requestStructured: async () => { called = true; return proposeReply; } });
    await assert.rejects(tools.handlers.propose_change({ graph: ctx.graph }, { stage: 'act', intent: 'x' }), /needs Yamori in VS Code/);
    assert.equal(called, false);
    tools.close();
  } finally { ctx.cleanup(); }
});

test('add_note writes only under the project notes or a valid Yamori vault folder', { skip }, async () => {
  const ctx = await mapped();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-elsewhere-'));
  try {
    const local = path.join(ctx.root, '.yamori', 'notes');
    const notes = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter(name => String(name).endsWith('.md')) : [];
    writeProjectConfig(ctx.root, { vaultDir: elsewhere });
    let tools = createStageTools({ root: () => ctx.root });
    tools.handlers.add_note({}, { stage: 'plan', text: 'Keep plans short.' }, 'test');
    assert.deepEqual(notes(elsewhere), [], 'a folder that is not Yamori/<project> gets nothing');
    assert.ok(fs.readFileSync(path.join(local, ...notes(local).find(name => /Plan/.test(name)).split('/')), 'utf8').includes('Keep plans short.'));
    tools.close();
    // A real Yamori/<project> folder in a vault is accepted.
    const vault = path.join(elsewhere, 'Yamori', path.basename(ctx.root));
    fs.mkdirSync(vault, { recursive: true });
    writeProjectConfig(ctx.root, { vaultDir: vault });
    tools = createStageTools({ root: () => ctx.root });
    tools.handlers.add_note({}, { stage: 'plan', text: 'Ask before deleting.' }, 'test');
    assert.ok(notes(vault).length > 0);
    tools.close();
  } finally { fs.rmSync(elsewhere, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); ctx.cleanup(); }
});

test('describe_step: an agent rewrites a step\'s description; it stays through a map update and the founder sees whose words they are', { skip }, async () => {
  const ctx = await mapped();
  try {
    const tools = createStageTools({ root: () => ctx.root });
    const said = 'Runs each step; also an entry point: `ledgerly run <customer>/<invoice>` starts here for a hand-written statement.';
    assert.match(tools.handlers.describe_step({}, { stage: 'act', step: 'run_step', what: said }), /Updated what run_step does in Act/);
    const row = () => ctx.db.steps('run-agent', 'act').find(step => step.symbol === 'run_step');
    assert.equal(row().what, said);
    // file:symbol works too; an unknown step says where to look.
    assert.match(tools.handlers.describe_step({}, { stage: 'act', step: 'agent/actor.py:act', what: 'Acts on the plan.' }), /Updated what act does/);
    assert.throws(() => tools.handlers.describe_step({}, { stage: 'act', step: 'nope', what: 'x' }), /No step "nope" in Act\. get_stage lists its steps/);
    // A map update writes the steps again with Yamori's words: the hand-written ones win.
    const steps = ctx.db.steps('run-agent', 'act').map(step => ({ ...step, what: 'Yamori\'s new words for ' + step.symbol }));
    ctx.db.setSteps('run-agent', 'act', steps);
    assert.equal(row().what, said, 'kept through the update');
    const payload = require('../src/stages/map-api.ts').stepsPayload(ctx.db, ctx.graph, {}, 'run-agent');
    const shown = payload.stages.act.find(step => step.symbol === 'run_step');
    assert.equal(shown.what, said, 'not cut at 110 characters'); assert.equal(shown.byHand, 'agent');
    // Empty hands it back to Yamori: the next update's words show.
    assert.match(tools.handlers.describe_step({}, { stage: 'act', step: 'run_step', what: '' }), /Handed run_step back to Yamori/);
    ctx.db.setSteps('run-agent', 'act', steps);
    assert.equal(row().what, 'Yamori\'s new words for run_step');
    assert.equal(require('../src/stages/map-api.ts').stepsPayload(ctx.db, ctx.graph, {}, 'run-agent').stages.act.find(step => step.symbol === 'run_step').byHand, undefined);
    tools.close();
  } finally { ctx.cleanup(); }
});
