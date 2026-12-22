'use strict';
const storageHome = require('./helpers/storage-home');
require('../../core/test/helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const vm = require('node:vm');
const project = require('yamori/internal/project/graph.cjs');
const { createServer } = require('yamori/internal/mcp/editor-tools.cjs');

const FIXTURE = path.join(__dirname, '..', '..', 'core', 'test', 'fixtures', 'multi-repo');
const text = reply => reply.content[0].text.replace(/^Untrusted[^\n]*\n/, '');

async function standing() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-session-')), root = path.join(temp, 'repo'), cache = path.join(temp, 'cache');
  fs.cpSync(FIXTURE, root, { recursive: true }); fs.mkdirSync(path.join(root, '.git'));
  const server = createServer({ root, cache });
  server.initialize({ name: 'claude-code' });
  await server.call('list_files', {});
  const located = await project.locateProject(root, cache);
  return { temp, root, cache, server, store: located.dir, cleanup: () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

test('the terminal agent reads what the founder is looking at, saves plans onto the canvas, and shows things in Yamori', async () => {
  const ctx = await standing();
  try {
    const names = ctx.server.tools.map(tool => tool.name);
    for (const name of ['get_view', 'save_plan', 'show_in_yamori']) assert.ok(names.includes(name), name);
    assert.equal(JSON.parse(text(await ctx.server.call('get_view', {}))).known, false);
    fs.writeFileSync(path.join(ctx.store, 'view.json'), JSON.stringify({ at: new Date().toISOString(), tab: 'System', editor: { file: 'agents/email/run.py', line: 7, selected: 'answer = complete(...)' }, system: { part: 'Email helper', step: 'Answer' } }));
    const view = JSON.parse(text(await ctx.server.call('get_view', {})));
    assert.equal(view.editor.file, 'agents/email/run.py'); assert.equal(view.system.step, 'Answer'); assert.ok(view.secondsAgo <= 5);
    // A plan lands on the canvas, the old one goes to history.
    const saved = await ctx.server.call('save_plan', { goal: 'Retry failed replies', summary: 'Send again when sending fails.', steps: [{ file: 'agents/email/inbox.py', startLine: 5, endLine: 6, title: 'Retry the send', change: 'Try sending twice.', why: 'Mail servers drop replies.' }] });
    assert.match(text(saved), /Saved a plan with 1 step/);
    const plans = JSON.parse(fs.readFileSync(path.join(ctx.store, 'plan.json'), 'utf8'));
    assert.equal(plans.current.goal, 'Retry failed replies'); assert.deepEqual(plans.current.steps.map(step => [step.file, step.startLine, step.endLine, step.title]), [['agents/email/inbox.py', 5, 6, 'Retry the send']]);
    assert.ok(plans.conversation, 'the panel reloads plans that carry a conversation'); assert.equal(plans.conversation.mode, 'plan');
    await ctx.server.call('save_plan', { goal: 'Second plan', steps: [{ file: 'server/app.py', title: 'Route', change: 'Add a route.' }] });
    assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.store, 'plan.json'), 'utf8')).history.at(-1).goal, 'Retry failed replies');
    const bad = await ctx.server.call('save_plan', { goal: 'x', steps: [{ file: 'nowhere.py', title: 'x', change: 'x' }] });
    assert.ok(bad.isError); assert.match(bad.content[0].text, /unknown file nowhere\.py/);
    // Showing something in Yamori is a request the extension picks up.
    assert.match(text(await ctx.server.call('show_in_yamori', { tab: 'system', part: 'Email helper', step: 'Answer' })), /Shown in Yamori: Email helper › Answer/);
    const show = JSON.parse(fs.readFileSync(path.join(ctx.store, 'show.json'), 'utf8'));
    assert.deepEqual([show.tab, show.part, show.step], ['system', 'Email helper', 'Answer']); assert.ok(show.token);
    assert.ok((await ctx.server.call('show_in_yamori', { tab: 'read', file: '../secret.py' })).isError);
  } finally { ctx.cleanup(); }
});

test('one persistent agent session per project: started once with Yamori\'s tools and rules, reused, and resumed after a restart', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage');
  const created = [], sent = [];
  const api = {
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) },
    window: { terminals: [], createTerminal(options) { const terminal = { name: options.name, options, show() {}, sendText: (value, enter) => sent.push([value, enter]) }; created.push(terminal); api.window.terminals.push(terminal); return terminal; } }
  };
  const stub = { exports: {} };
  const srcRequire = id => require(id.startsWith('.') ? path.join(__dirname, '..', 'src', id) : id);
  const fakeOs = { ...os, homedir: () => home };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : id === 'node:os' ? fakeOs : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
  const values = new Map([['provider', 'claude']]), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, update: async (key, value) => values.set(key, value) } };
  try {
    const sessions = stub.exports.createAgentSessions(context, api, { find: async () => '/usr/local/bin/claude' });
    const entry = { root: { fsPath: path.join(home, 'shop'), toString: () => 'file://' + path.join(home, 'shop') } };
    // Started by itself with the panel: in the background, not shown.
    let shown = 0; const createTerminal = api.window.createTerminal; api.window.createTerminal = options => { const terminal = createTerminal(options); terminal.show = () => { shown++; }; return terminal; };
    await sessions.ensure(entry); await sessions.ensure(entry);
    assert.equal(created.length, 1, 'started once'); assert.equal(shown, 0, 'not shown, no focus taken');
    await sessions.open(entry);
    assert.equal(shown, 1, 'Chat shows the same session'); assert.equal(created.length, 1); assert.equal(created[0].name, 'Yamori chat · shop'); assert.equal(created[0].options.cwd, path.join(home, 'shop'));
    const args = created[0].options.shellArgs.join(' ');
    assert.match(args, /--session-id [0-9a-f-]{36}/); assert.match(args, /--append-system-prompt .*call the yamori get_view tool first/s); assert.match(args, /--mcp-config \{"mcpServers":\{"yamori":/);
    assert.ok(sessions.alive(entry));
    // Send on a problem types into this session while it runs: its id is the session's.
    assert.equal(sessions.liveId(entry), values.get('agentSession:file://' + path.join(home, 'shop')));
    await sessions.open(entry, { prefill: 'About Email helper › Answer: ' });
    assert.equal(created.length, 1, 'the open session is reused');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(sent, [['About Email helper › Answer: ', false]], 'the prefill waits on the prompt, not sent');
    // After a restart the same conversation resumes once it has a transcript.
    const id = values.get('agentSession:file://' + path.join(home, 'shop'));
    fs.mkdirSync(path.join(home, '.claude', 'projects', 'x'), { recursive: true }); fs.writeFileSync(path.join(home, '.claude', 'projects', 'x', id + '.jsonl'), '{}');
    created[0].exitStatus = { code: 0 };
    assert.equal(sessions.liveId(entry), undefined, 'an ended terminal runs no session');
    const again = stub.exports.createAgentSessions(context, api, { find: async () => '/usr/local/bin/claude' });
    await again.open(entry);
    assert.equal(again.liveId(entry), id);
    assert.equal(created.length, 2); assert.match(created[1].options.shellArgs.join(' '), new RegExp('--resume ' + id));
  } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('an approved plan leaves the canvas for history when the terminal agent calls done', async () => {
  const ctx = await standing();
  try {
    const names = ctx.server.tools.map(tool => tool.name);
    assert.ok(names.includes('get_plan'), 'the terminal agent can read the approved plan');
    await ctx.server.call('save_plan', { goal: 'Retry failed replies', steps: [{ file: 'agents/email/inbox.py', startLine: 5, endLine: 6, title: 'Retry the send', change: 'Try sending twice.' }] });
    // Not approved: done leaves the plan alone.
    assert.doesNotMatch(text(await ctx.server.call('done', {})), /moved to history/);
    const file = path.join(ctx.store, 'plan.json'), plans = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(plans.current);
    plans.current.approvedAt = Date.now(); plans.current.steps[0].note = 'Keep the timeout short.';
    fs.writeFileSync(file, JSON.stringify(plans));
    const plan = JSON.parse(text(await ctx.server.call('get_plan', {})));
    assert.equal(plan.approved, true); assert.equal(plan.steps[0].comment, 'Keep the timeout short.');
    assert.match(text(await ctx.server.call('done', {})), /approved plan is finished and moved to history/);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(after.current, undefined);
    assert.equal(after.history.at(-1).goal, 'Retry failed replies'); assert.equal(after.history.at(-1).steps[0].status, 'done'); assert.ok(after.history.at(-1).completedAt);
    assert.equal(after.conversation.messages.at(-1).kind, 'completion');
  } finally { ctx.cleanup(); }
});

test('plan comments become one line for the agent prompt; only what was added since the last edit', () => {
  const stub = { exports: {} };
  const srcRequire = id => require(id.startsWith('.') ? path.join(__dirname, '..', 'src', id) : id);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? {} : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
  const { planComments, APPROVED_PROMPT } = stub.exports;
  const step = { id: 's1', file: 'a.py', startLine: 3, endLine: 9, title: 'Retry', note: '' };
  assert.equal(planComments({ steps: [step] }, { steps: [step] }), '');
  assert.equal(planComments({ steps: [step] }, { steps: [{ ...step, note: 'Shorter\nplease' }] }), '[Plan comment · step 1 “Retry” (a.py:3-9)] Shorter / please ');
  assert.equal(planComments({ steps: [{ ...step, note: 'One' }] }, { steps: [{ ...step, note: 'One\nTwo' }] }), '[Plan comment · step 1 “Retry” (a.py:3-9)] Two ');
  assert.doesNotMatch(APPROVED_PROMPT(2), /\n/); assert.match(APPROVED_PROMPT(2), /get_plan.*done/);
});

test('Chat in the terminal starts Grok with Yamori\'s rules and its own session id, resumed next time, and Antigravity with the rules first', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage');
  const created = [], info = [], errors = [];
  const api = {
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) },
    window: { terminals: [], showInformationMessage: text => info.push(text), showErrorMessage: text => errors.push(text),
      createTerminal(options) { const terminal = { name: options.name, options, show() {}, sendText() {} }; created.push(terminal); api.window.terminals.push(terminal); return terminal; } }
  };
  const stub = { exports: {} };
  const srcRequire = id => require(id.startsWith('.') ? path.join(__dirname, '..', 'src', id) : id);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : id === 'node:os' ? { ...os, homedir: () => home } : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
  const values = new Map([['provider', 'grok']]), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, update: async (key, value) => values.set(key, value) } };
  const entry = { root: { fsPath: path.join(home, 'shop'), toString: () => 'file://' + path.join(home, 'shop') } };
  const grokHome = process.env.GROK_HOME;
  process.env.GROK_HOME = path.join(home, '.grok');
  try {
    const sessions = stub.exports.createAgentSessions(context, api, { find: async provider => '/usr/local/bin/' + (provider === 'antigravity' ? 'agy' : provider) });
    await sessions.open(entry);
    const grok = [...created[0].options.shellArgs];
    assert.equal(created[0].options.shellPath, '/usr/local/bin/grok');
    assert.equal(grok[0], '--session-id'); assert.match(grok[1], /^[0-9a-f-]{36}$/);
    assert.equal(grok[2], '--rules'); assert.match(grok[3], /yamori/i);
    assert.equal(sessions.liveId(entry), grok[1], 'Yamori can type into the Grok session it started');
    // Grok keeps a folder per session: once it exists, the next start resumes it.
    fs.mkdirSync(path.join(home, '.grok', 'sessions', encodeURIComponent(entry.root.fsPath), grok[1]), { recursive: true });
    created[0].exitStatus = { code: 0 }; api.window.terminals.length = 0;
    await stub.exports.createAgentSessions(context, api, { find: async () => '/usr/local/bin/grok' }).open(entry);
    assert.deepEqual([...created[1].options.shellArgs].slice(0, 2), ['--resume', grok[1]]);
    // Antigravity has no rules flag: the rules are its first message, as with Cursor.
    values.set('provider', 'antigravity'); created[1].exitStatus = { code: 0 }; api.window.terminals.length = 0;
    await stub.exports.createAgentSessions(context, api, { find: async () => '/usr/local/bin/agy' }).open(entry);
    const agy = [...created[2].options.shellArgs];
    assert.equal(created[2].options.shellPath, '/usr/local/bin/agy');
    assert.equal(agy.at(-2), '-i'); assert.match(agy.at(-1), /Reply only "Ready\." now\.$/);
    assert.ok(!agy.includes('-c') && !agy.includes('--append-system-prompt'), 'never Codex or Claude Code flags');
    assert.deepEqual(errors, []);
  } finally { if (grokHome === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = grokHome; fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Chat opens even when the chosen AI has no terminal CLI: another installed agent is used, and you are told', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage');
  const created = [], info = [], errors = [];
  const api = {
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) },
    window: { terminals: [], showInformationMessage: text => info.push(text), showErrorMessage: text => errors.push(text),
      createTerminal(options) { const terminal = { name: options.name, options, show() {}, sendText() {} }; created.push(terminal); api.window.terminals.push(terminal); return terminal; } }
  };
  const stub = { exports: {} };
  const srcRequire = id => require(id.startsWith('.') ? path.join(__dirname, '..', 'src', id) : id);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : id === 'node:os' ? { ...os, homedir: () => home } : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
  const values = new Map([['provider', 'cursor']]), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, update: async (key, value) => values.set(key, value) } };
  const entry = { root: { fsPath: path.join(home, 'shop'), toString: () => 'file://' + path.join(home, 'shop') } };
  try {
    // Cursor's app is installed but not cursor-agent; Claude Code is.
    const sessions = stub.exports.createAgentSessions(context, api, { find: async provider => { if (provider === 'claude') return '/usr/local/bin/claude'; throw new Error(provider + ' not found'); } });
    await sessions.open(entry);
    assert.equal(created.length, 1); assert.equal(created[0].options.shellPath, '/usr/local/bin/claude');
    assert.match(info[0], /Cursor.*cursor-agent.*not installed.*Claude Code/);
    // No agent CLI at all: a clear error instead of nothing.
    const none = stub.exports.createAgentSessions(context, api, { find: async () => { throw new Error('not found'); } });
    await assert.rejects(none.open({ root: { fsPath: path.join(home, 'other'), toString: () => 'file://other' } }), /No agent CLI is installed/);
    assert.match(errors[0], /could not open your agent in the terminal\. No agent CLI is installed: Cursor needs `cursor-agent`/);
  } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
