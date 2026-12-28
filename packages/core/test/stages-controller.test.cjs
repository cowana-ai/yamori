'use strict';
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { removeTemp } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { createStages } = require('../src/stages/controller.ts');
const { timing } = require('../src/stages/scheduler.ts');
const { execFileSync } = require('node:child_process');
const { budget } = require('./helpers/timing.cjs');

const skip = !available() && 'node:sqlite is not available in this runtime';
const gitMissing = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return false; } catch { return 'git is not installed'; } })();
const FIXTURE = path.join(__dirname, 'fixtures', 'multi-repo');

// A stand-in AI that answers each Yamori prompt the way a model would.
function fakeModel() {
  const calls = [];
  const candidate = (prompt, file, fn) => new RegExp('"id":"(c\\d+)","file":"' + file.replace(/\//g, '\\/') + '","function":"' + fn + '"').exec(prompt)?.[1];
  const answer = prompt => {
    if (/system mapper/.test(prompt)) return { summary: 'Two AI helpers answer email and score leads; a web server starts them.', parts: [
      { name: 'Web server', summary: 'Starts the helpers when a request comes in.', entry: candidate(prompt, 'server/app.py', 'main') },
      { name: 'Email helper', summary: 'Reads unread email and answers it.', entry: candidate(prompt, 'agents/email/run.py', 'triage_loop') },
      { name: 'Lead scoring', summary: 'Scores sales leads and saves the scores.', entry: candidate(prompt, 'agents/sales/pipeline.py', 'score_leads') }],
      links: [{ from: 'Web server', to: 'Email helper', label: 'starts' }, { from: 'Web server', to: 'Lead scoring', label: 'starts' }] };
    if (/Code behind one stage changed/.test(prompt)) return { name: 'Answer', gist: 'Writes and sends replies, twice if needed.', input: 'unread email', output: 'sent replies', steps: [{ file: 'agents/email/run.py', symbol: 'triage_loop', what: 'Answers each unread email' }], behaviorChanged: true, summary: 'Replies are now sent twice when the first try fails.' };
    if (/Yamori's router/.test(prompt)) return { targets: ['email-helper/answer'], explanation: 'Retrying belongs where replies are sent, in the Email helper.' };
    if (/steer writer/.test(prompt)) return { summary: 'Replies are retried once.', edits: [{ file: 'agents/email/inbox.py', startLine: 6, endLine: 6, replacement: '    print(message, answer) or print(message, answer)', why: 'Retry once.' }] };
    // Step writers describe each function they are given, as the planner's stages say.
    if (/Yamori's step writer/.test(prompt)) {
      const known = new Map([...stagesFor('server'), ...stagesFor('sales'), ...stagesFor('email')].flatMap(stage => stage.steps).map(step => [step.file + '#' + step.symbol, step]));
      return { steps: [...prompt.matchAll(/^### (\S+) \(([^:]+):\d+\)$/gm)].map(([, symbol, file]) => ({ file, symbol, what: known.get(file + '#' + symbol)?.what || 'Does ' + symbol, details: known.get(file + '#' + symbol)?.details || [] })) };
    }
    if (/stage mapper|Yamori's mapper|Yamori's planner/.test(prompt)) {
      const entry = (/WORKFLOW ENTRY: (\{.*\})/.exec(prompt) || /CALL TREE \(from (.*)\):/.exec(prompt))[1];
      return { stages: stagesFor(/email/.test(entry) ? 'email' : /sales/.test(entry) ? 'sales' : 'server') };
    }
    // Processes (stages/processes.ts): the stages by their S ids in the digest.
    if (/Name the processes a person uses this project for/.test(prompt)) {
      const id = name => new RegExp('^(S\\d+) ' + name, 'm').exec(prompt)?.[1];
      return { processes: [{ name: 'Answer email', story: 'The web server starts the email helper, which asks AI for each reply.', words: ['email', 'reply', 'inbox'], stops: [id('Web server · Pick helper'), id('Email helper · Answer')], inputs: [], outputs: [] }] };
    }
    if (/Write a short account for that person/.test(prompt)) return { story: 'The email helper answers each unread email [1].' };
    if (/You read what one AI call in a program is told/.test(prompt)) return { points: [{ text: 'It answers each email politely, in two sentences.', lines: [1] }, { text: 'A point about no line.', lines: [999] }] };
    // A step's pseudocode in short: a point on the function's first line, one on no line of it.
    if (/Write pseudocode in plain words for one function of a program/.test(prompt)) {
      const first = Number(/^(\d+): /m.exec(prompt.split('The function: ')[1] || '')?.[1]);
      return { lines: [{ text: 'RETURN what it made', depth: 0, start: first, end: first }, { text: 'About no line of it', depth: 0, start: 99999, end: 99999 }] };
    }
    if (/You read the outline of one process in a program/.test(prompt)) return { story: [{ text: 'It answers each unread email and keeps the last reply.', steps: [1, 2] }, { text: 'About no line.', steps: [999] }], names: [{ step: 1, words: 'not a function to name' }] };
    throw new Error('Unexpected prompt: ' + prompt.slice(0, 80));
  };
  function stagesFor(kind) {
    {
      if (kind === 'email') return [
        { id: 'read', name: 'Read inbox', gist: 'Gets unread email.', input: 'mailbox', output: 'unread email', steps: [{ file: 'agents/email/inbox.py', symbol: 'fetch_unread', what: 'Gets the unread email' }] },
        { id: 'answer', name: 'Answer', gist: 'Writes and sends replies.', input: 'unread email', output: 'sent replies', steps: [{ file: 'agents/email/run.py', symbol: 'triage_loop', what: 'Answers each unread email', details: [{ kind: 'ai', text: 'Asks the AI once per email' }, { kind: 'fallback', text: 'Replies even when the AI answer is empty' }] }, { file: 'agents/email/inbox.py', symbol: 'reply', what: 'Sends the reply' }] },
        { id: 'write', name: 'Write text', gist: 'Asks AI for the words.', input: 'prompt', output: 'text', steps: [{ file: 'shared/llm.py', symbol: 'complete', what: 'Asks the AI to write' }] }];
      if (kind === 'sales') return [
        { id: 'load', name: 'Load leads', gist: 'Reads leads.', input: 'CRM', output: 'leads', steps: [{ file: 'agents/sales/crm.py', symbol: 'load_leads', what: 'Reads the leads' }] },
        { id: 'score', name: 'Score', gist: 'Scores each lead.', input: 'leads', output: 'scores', steps: [{ file: 'agents/sales/pipeline.py', symbol: 'score_leads', what: 'Scores each lead' }] },
        { id: 'save', name: 'Save scores', gist: 'Stores scores.', input: 'scores', output: 'saved', steps: [{ file: 'agents/sales/crm.py', symbol: 'save_score', what: 'Saves a score' }] }];
      return [
        { id: 'receive', name: 'Receive request', gist: 'Takes a web request.', input: 'request', output: 'path', steps: [{ file: 'server/app.py', symbol: 'main', what: 'Starts the server' }] },
        { id: 'route', name: 'Pick helper', gist: 'Starts the right helper.', input: 'path', output: 'helper run', steps: [{ file: 'server/app.py', symbol: 'handle_request', what: 'Picks the helper for the path' }] },
        { id: 'respond', name: 'Respond', gist: 'Returns the result.', input: 'helper run', output: 'response', steps: [{ file: 'agents/email/run.py', symbol: 'triage_loop', what: 'Runs the email helper' }] }];
    }
  }

  const live = { now: 0, most: 0 }, fail = { writers: 0 };
  const requestStructured = async ({ prompt }) => { if (fail.writers > 0 && /Yamori's step writer/.test(prompt)) { fail.writers--; throw new Error('daily budget reached'); } calls.push(prompt); live.now++; live.most = Math.max(live.most, live.now); await new Promise(resolve => setTimeout(resolve, 2)); live.now--; return { raw: JSON.stringify(answer(prompt)), usage: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0 }, actualModel: /steer writer/.test(prompt) ? 'main-model' : 'cheap-model' }; };
  return { calls, requestStructured, live, fail };
}

async function setup({ obsidianConfig = '/nonexistent/obsidian.json', answers = {}, root: existing } = {}) {
  const root = existing || fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-system-'));
  if (!existing) fs.cpSync(FIXTURE, root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const notes = { files: Object.fromEntries(Object.entries(graph.files).map(([rel, file]) => [rel, { hash: file.hash, purpose: 'Purpose of ' + rel, role: 'core', terms: [] }])) };
  const entry = { root: { fsPath: root, toString: () => 'file://' + root }, graph, notes, explanations: {} };
  // The earlier full-state panel unless a test turns the layered or bins map on (the bins
  // map is on by default; these tests are about the views before it).
  const model = fakeModel(), posted = [], settings = { 'map.layered': false, 'map.bins': false };
  const map = {
    entryFor: async () => entry, entryForFile: async () => entry, rootFor: () => root,
    relative: (_entry, uri) => path.relative(root, uri.fsPath).split(path.sep).join('/'),
    ensureGraph: async value => value,
    rescanFiles: async (value, files) => { value.graph = await project.includeSourceFiles(root, value.graph, files, new project.Indexer()); return value; },
    readSource: async (_entry, rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
    reveal: async () => {}, openFlow: async () => {}, gitHead: async () => 'abc123', showStages: async () => {},
    fileUri: (_entry, rel) => ({ scheme: 'file', fsPath: path.join(root, ...rel.split('/')) }),
    isDirty: () => false, openProposed: async () => {},
    writeSource: async (_entry, rel, text) => fs.writeFileSync(path.join(root, rel), text),
    connection: async tier => ({ provider: 'claude', model: tier === 'main' ? 'main-model' : 'cheap-model' }),
    requestStructured: model.requestStructured,
    views: [], sessions: [],
    noteView(_entry, patch) { this.views.push(patch); },
    openAgentSession(_entry, options) { this.sessions.push(options); },
    agentSessionAlive: () => false, chatInTerminal: () => true
  };
  const api = {
    ViewColumn: { Beside: -2 }, ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: () => ({ update: async (key, value) => { settings[key] = value; } }), openTextDocument: async uri => uri },
    env: { openExternal: async uri => { posted.push({ external: String(uri) }); return true; } },
    Uri: { parse: text => text, file: file => ({ fsPath: file }) },
    window: { showQuickPick: async items => (await items)[0], showInformationMessage: async () => answers.info, showWarningMessage: async () => answers.warning, showInputBox: async () => answers.input, showTextDocument: async () => {} }
  };
  const values = new Map(), context = { globalState: { get: key => values.get(key), update: async (key, value) => values.set(key, value) } };
  // The editor's side, as the VS Code adapters (adapters/ui.js, adapters/host.js) build it from api.
  const ui = {
    input: options => api.window.showInputBox(options),
    pick: (items, options) => api.window.showQuickPick(items, options),
    confirm: (message, action) => api.window.showInformationMessage(message, { modal: true }, action),
    openFile: async (file, { preview = true, column } = {}) => { await api.window.showTextDocument(await api.workspace.openTextDocument({ fsPath: file }), { preview, viewColumn: column ?? -2 }); },
    openExternal: async url => api.env?.openExternal ? api.env.openExternal(url) : false,
    revealInOS: async dir => { await api.commands?.executeCommand?.('revealFileInOS', { fsPath: dir }); },
    openSettings: async query => { await api.commands?.executeCommand?.('workbench.action.openSettings', query); }
  };
  const trust = { isTrusted: () => api.workspace.isTrusted !== false };
  const screen = createStages({ ui, trust, map, setting: (name, fallback) => settings[name] ?? fallback, gitOperationInProgress: async () => false, obsidianConfig });
  const host = { postMessage: message => { posted.push(message); return Promise.resolve(true); } };
  screen.attach(entry, host);
  const send = message => screen.message(entry, message);
  const last = () => posted.filter(message => message.type === 'stages').at(-1).state;
  const item = screen.projectFor(entry);
  const settle = async () => { while (item.estimating) await new Promise(resolve => setTimeout(resolve, 5)); };
  return { api, root, entry, screen, posted, send, last, settle, settings, item, map, live: model.live, fail: model.fail, calls: model.calls, close() { screen.dispose(); closeStageDb(dbPath(root)); }, cleanup() { this.close(); removeTemp(root); } };
}

test('one click maps the whole system: every part, its steps in plain words, and how the parts connect', { skip }, async () => {
  const ctx = await setup();
  try {
    ctx.screen.state(ctx.item); await ctx.settle();
    const before = ctx.screen.state(ctx.item);
    assert.equal(before.system, undefined);
    assert.ok(before.estimate.tokens > 0); assert.equal(before.estimate.calls, 5, 'one call for the parts, one per folder that may hold a part');
    assert.equal(ctx.calls.length, 0, 'the estimate needs no AI');
    assert.equal(fs.existsSync(path.join(ctx.root, '.yamori', 'notes')), false, 'nothing is written before mapping');
    // What the page hears each AI call works on, at the moment the call runs.
    const seen = [], ask = ctx.map.requestStructured;
    ctx.map.requestStructured = async options => { seen.push([...(ctx.item.mapping?.jobs || [])]); return ask(options); };
    await ctx.send({ type: 'buildSystem' });
    ctx.map.requestStructured = ask;
    assert.equal(ctx.calls.filter(prompt => /system mapper/.test(prompt)).length, 1, 'one call finds the parts');
    const jobs = seen.flat();
    const finding = jobs.find(job => job.kind === 'find');
    assert.ok(finding && finding.files.includes('server/app.py'), 'finding the parts reads the files where parts may start');
    const planning = jobs.find(job => job.kind === 'plan' && job.partName === 'Email helper');
    assert.ok(planning?.part && planning.files.some(file => file.startsWith('agents/email/')), "a planner works on its part and that part's files");
    const writing = jobs.find(job => job.kind === 'steps' && job.stageName === 'Answer');
    assert.ok(writing?.stage && writing.files.includes('agents/email/run.py'), 'a step writer works on its stage and the files it describes');
    assert.ok(seen.every(list => list.length <= 4), 'never more calls at work than the four slots');
    assert.equal(ctx.calls.filter(prompt => /Yamori's planner/.test(prompt)).length, 3, 'one planner per part, reading the call tree and docs only');
    assert.equal(ctx.calls.filter(prompt => /Yamori's step writer/.test(prompt)).length, 9, 'one step writer per stage, in parallel');
    const mapped = ctx.calls.length;
    assert.ok(ctx.live.most > 1 && ctx.live.most <= 4, 'parts and step writers run in parallel, at most 4 AI calls at once (saw ' + ctx.live.most + ')');
    const state = ctx.last();
    // While it mapped, the page heard how far it was (and some files for its geckos to find).
    const progress = ctx.posted.filter(message => message.type === 'stages' && message.state.mapping).map(message => message.state.mapping);
    assert.equal(progress[0].phase, 'finding');
    assert.deepEqual(progress.filter(item => item.phase === 'parts').map(item => item.done + '/' + item.total), ['0/3', '1/3', '2/3', '3/3']);
    assert.equal(state.mapping, undefined, 'done: no progress left');
    assert.deepEqual(state.system.parts.map(part => part.name), ['Web server', 'Email helper', 'Lead scoring']);
    assert.match(state.system.summary, /web server starts them/);
    const email = state.system.parts.find(part => part.name === 'Email helper');
    assert.deepEqual(email.stages.map(stage => stage.name), ['Read inbox', 'Answer', 'Write text']);
    assert.deepEqual(email.usedBy, [{ from: 'web-server', label: 'starts' }]);
    assert.deepEqual(email.entry, { file: 'agents/email/run.py', symbol: 'triage_loop' });
    // A step in plain words; code only on request.
    await ctx.send({ type: 'openStage', part: 'email-helper', id: 'answer' });
    const card = ctx.last().card;
    assert.deepEqual(card.steps.map(step => step.what), ['Answers each unread email', 'Sends the reply']);
    assert.deepEqual(card.steps[0].details, [{ kind: 'ai', text: 'Asks the AI once per email' }, { kind: 'fallback', text: 'Replies even when the AI answer is empty' }]);
    assert.deepEqual(state.system.parts.find(part => part.id === 'email-helper').behaviors, { ai: 1, fallback: 1 }, 'part boxes count key behaviors');
    // The deep map read the part's call tree and code, not only file notes.
    const planner = ctx.calls.find(prompt => /CALL TREE \(from "triage_loop"/.test(prompt));
    assert.match(planner, /- triage_loop \(agents\/email\/run\.py:5\)\n {2}- fetch_unread \(agents\/email\/inbox\.py:1\)/);
    assert.doesNotMatch(planner, /def triage_loop/, 'the planner reads no code');
    const writer = ctx.calls.find(prompt => /Yamori's step writer/.test(prompt) && /### triage_loop/.test(prompt));
    assert.match(writer, /### triage_loop \(agents\/email\/run\.py:5\)\ndef triage_loop\(\):/);
    assert.doesNotMatch(writer, /def score_leads/, 'a writer reads only its own stage\'s code');
    assert.equal(ctx.calls.length, mapped, 'opening a step calls no AI');
    // Readable notes: a system note, a note per part, a note per step.
    const notes = path.join(ctx.root, '.yamori', 'notes');
    const systemNote = fs.readFileSync(path.join(notes, 'System.md'), 'utf8');
    assert.match(systemNote, /# How .* works/); assert.match(systemNote, /\[\[Web server\/Web server\|Web server\]\] starts \[\[Email helper\/Email helper\|Email helper\]\]/);
    const stepNote = fs.readFileSync(path.join(notes, 'Email helper', 'Answer.md'), 'utf8');
    assert.match(stepNote, /Step 2 of 3 in \[\[Email helper\/Email helper\|Email helper\]\]/);
    assert.match(stepNote, /\*\*How:\*\*\n1\. Answers each unread email\n {4}- \*\*AI:\*\* Asks the AI once per email\n {4}- \*\*Fallback:\*\* Replies even when the AI answer is empty\n2\. Sends the reply/);
    assert.match(stepNote, /# Answer\n\nStep 2 of 3/, 'sections keep their blank lines');
    assert.match(stepNote, /> \[!note\]- Where this is in the code/);
    // Mapping again with the same files: no AI.
    await ctx.send({ type: 'buildSystem' });
    assert.equal(ctx.calls.length, mapped);
    // Mapping again on purpose: the parts and plans are redone, but every function's description is reused.
    await ctx.send({ type: 'buildSystem', force: true });
    const again = ctx.calls.slice(mapped);
    assert.equal(again.filter(prompt => /Yamori's step writer/.test(prompt)).length, 0, 'unchanged functions need no step writer');
    assert.equal(again.length, 4);
    assert.deepEqual(ctx.last().system.parts.find(part => part.id === 'email-helper').stages.map(stage => stage.name), ['Read inbox', 'Answer', 'Write text']);
  } finally { ctx.cleanup(); }
});

test('a save updates only the parts it touches; their changes are history, with nothing to review', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 150 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    // A real change to a mapped step (replies sent twice), not just a new function.
    const run = path.join(ctx.root, 'agents', 'email', 'run.py');
    fs.writeFileSync(run, fs.readFileSync(run, 'utf8').replace('        reply(message, answer)\n', '        reply(message, answer)\n        reply(message, answer)\n'));
    await ctx.screen.saved({ scheme: 'file', fsPath: run });
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    assert.equal(ctx.calls.filter(prompt => /Code behind one stage changed/.test(prompt)).length, 0, 'marked at once; the model waits for quiet');
    assert.equal(ctx.screen.state(ctx.item).changes.background.waiting, true);
    await until(() => ctx.calls.filter(prompt => /Code behind one stage changed/.test(prompt)).length >= 2, 'both parts updated'); await ctx.item.auto.running;
    const refreshes = ctx.calls.filter(prompt => /Code behind one stage changed/.test(prompt));
    assert.equal(refreshes.length, 2, 'the email step and the server step that runs it, nothing else');
    const state = ctx.screen.state(ctx.item);
    assert.equal(state.queue, undefined, 'no review queue: nothing waits');
    assert.ok(state.system.parts.every(part => !part.pending), 'no pending counts');
    const recorded = ['email-helper', 'web-server'].flatMap(id => ctx.item.db.changes(id));
    assert.ok(recorded.length >= 2 && recorded.every(change => change.status === 'approved'), 'both parts\' changes are history');
    const log = fs.readdirSync(path.join(ctx.root, '.yamori', 'notes', 'Changes'));
    assert.match(fs.readFileSync(path.join(ctx.root, '.yamori', 'notes', 'Changes', log[0]), 'utf8'), /Replies are now sent twice when the first try fails\.\n/);
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('steering from the top: find where a request goes, preview it, apply, undo, or give it to the agent', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'addSystemNote', text: 'Never send the same email twice to a customer.' });
    await ctx.send({ type: 'route', intent: 'retry failed replies' });
    let state = ctx.last();
    assert.deepEqual(state.route.targets.map(target => target.partName + ' › ' + target.stageName), ['Email helper › Answer']);
    assert.match(state.route.explanation, /Email helper/);
    assert.match(ctx.calls.at(-1), /Never send the same email twice/, 'system notes reach the router');
    await ctx.send({ type: 'steerPreview', intent: 'retry failed replies', targets: [{ part: 'email-helper', stage: 'answer' }] });
    state = ctx.last();
    assert.equal(state.steer.phase, 'preview'); assert.equal(state.steer.files[0].file, 'agents/email/inbox.py');
    assert.match(ctx.calls.at(-1), /Never send the same email twice/, 'system notes are constraints on the change');
    const file = path.join(ctx.root, 'agents', 'email', 'inbox.py'), original = fs.readFileSync(file, 'utf8');
    await ctx.send({ type: 'steerApply' });
    assert.match(fs.readFileSync(file, 'utf8'), /or print/);
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    await ctx.send({ type: 'steerUndo' });
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    const count = ctx.calls.length;
    await ctx.send({ type: 'handToAgent', intent: 'log every failed reply', targets: [{ part: 'email-helper', stage: 'answer' }] });
    assert.equal(ctx.calls.length, count, 'handing over calls no AI');
    await ctx.send({ type: 'openStage', part: 'email-helper', id: 'answer' });
    assert.match(ctx.last().card.notes, /You: To do: log every failed reply/);
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('the bins shell previews an exact step and guards the preview id before applying', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'openStage', part: 'email-helper', id: 'answer' });
    const reply = ctx.last().card.steps.find(step => step.symbol === 'reply');
    assert.ok(reply);
    ctx.settings['map.bins'] = true;
    const shell = () => ctx.posted.filter(message => message.type === 'map/shell').at(-1).state;
    const target = { part: 'email-helper', stage: 'answer', position: reply.position, symbol: 'reply' };
    await ctx.send({ type: 'steerPreview', intent: 'retry failed replies', targets: [target] });
    assert.match(ctx.calls.at(-1), /"symbol":"reply"/);
    assert.doesNotMatch(ctx.calls.at(-1), /"symbol":"triage_loop"/);
    assert.equal(shell().steer.phase, 'preview');
    const { id } = shell().steer;
    assert.ok(id);
    const file = path.join(ctx.root, 'agents/email/inbox.py'), original = fs.readFileSync(file, 'utf8');
    await ctx.send({ type: 'steerApply', id: 'stale' });
    assert.match(shell().error, /change has expired/);
    ctx.map.canApplySteer = false;
    await ctx.send({ type: 'steerApply', id });
    assert.equal(shell().canApplySteer, false);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    ctx.map.canApplySteer = true;
    await ctx.send({ type: 'steerApply', id });
    assert.match(fs.readFileSync(file, 'utf8'), /or print/);
    await ctx.send({ type: 'steerUndo', id });
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  } finally { ctx.cleanup(); }
});

test('an open Obsidian vault is suggested, notes move only when the founder confirms, and nothing is deleted', { skip }, async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-obsidian-'));
  fs.mkdirSync(path.join(vault, '.obsidian'));
  const config = path.join(vault, 'obsidian.json');
  fs.writeFileSync(config, JSON.stringify({ vaults: { gone: { path: path.join(vault, 'gone'), ts: 9 }, mine: { path: vault, ts: 5, open: true } } }));
  // Without Obsidian, notes start in the project.
  const first = await setup({ obsidianConfig: path.join(vault, 'missing.json') });
  await first.send({ type: 'buildSystem' });
  await first.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Keep replies short.' });
  assert.equal(first.last().vault.obsidian, false);
  const local = path.join(first.root, '.yamori', 'notes');
  assert.ok(fs.existsSync(path.join(local, 'Email helper', 'Answer.md')));
  first.close();
  // Obsidian has a vault open: it is only suggested; nothing moves.
  const again = await setup({ obsidianConfig: config, root: first.root });
  try {
    let state = again.screen.state(again.item);
    assert.equal(state.vault.obsidian, false); assert.equal(state.vaultSuggestion, vault);
    assert.ok(fs.existsSync(path.join(local, 'Email helper', 'Answer.md')), 'not moved by itself');
    // The founder chooses the vault: still nothing copied or deleted until they confirm the move.
    await again.send({ type: 'useVault' });
    state = again.last();
    assert.equal(state.vault.obsidian, true); assert.match(state.vault.where, new RegExp(path.basename(vault) + ' › Yamori › '));
    assert.deepEqual(state.vaultMove, { from: local, to: path.join(vault, 'Yamori', path.basename(again.root)) });
    assert.ok(fs.existsSync(path.join(local, 'Email helper', 'Answer.md')));
    await again.send({ type: 'moveNotes' });
    assert.equal(again.last().error, '', 'moveNotes: ' + again.last().error);
    const moved = path.join(vault, 'Yamori', path.basename(again.root), 'Email helper', 'Answer.md');
    assert.match(fs.readFileSync(moved, 'utf8'), /Keep replies short\./);
    assert.equal(fs.existsSync(local), false);
    const renamed = fs.readdirSync(path.join(again.root, '.yamori')).find(name => name.startsWith('notes.moved-'));
    assert.ok(renamed && fs.existsSync(path.join(again.root, '.yamori', renamed, 'Email helper', 'Answer.md')), 'the old folder is renamed, not deleted');
    assert.equal(again.last().vaultMove, undefined);
    await again.send({ type: 'openNote', part: 'email-helper', stage: 'answer' });
    assert.match(again.posted.find(message => message.external).external, /^obsidian:\/\/open\?path=/);
  } finally { again.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('keepNotes leaves the old notes where they are and writes the new folder at once', { skip }, async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-obsidian-'));
  fs.mkdirSync(path.join(vault, '.obsidian'));
  const config = path.join(vault, 'obsidian.json');
  fs.writeFileSync(config, JSON.stringify({ vaults: { mine: { path: vault, ts: 5, open: true } } }));
  const first = await setup({ obsidianConfig: path.join(vault, 'missing.json') });
  await first.send({ type: 'buildSystem' });
  const local = path.join(first.root, '.yamori', 'notes'), note = path.join('Email helper', 'Answer.md');
  const before = fs.readFileSync(path.join(local, note), 'utf8');
  first.close();
  const again = await setup({ obsidianConfig: config, root: first.root });
  try {
    await again.send({ type: 'useVault' });
    const target = path.join(vault, 'Yamori', path.basename(again.root));
    assert.deepEqual(again.last().vaultMove, { from: local, to: target });
    assert.equal(fs.existsSync(path.join(target, note)), false, 'nothing written while the founder decides');
    await again.send({ type: 'keepNotes' });
    assert.equal(again.last().vaultMove, undefined);
    assert.ok(fs.existsSync(path.join(target, note)), 'the new folder is written right away, not at the next save');
    assert.equal(fs.readFileSync(path.join(local, note), 'utf8'), before, 'the old notes are left as they were');
    assert.match(again.last().notice, /^Notes go to .* from now on; .* is left as it was\.$/);
  } finally { again.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('changing the vault path does not move or delete notes until the founder confirms; moveNotes keeps both versions', { skip }, async () => {
  const ctx = await setup();
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-vault-'));
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Project copy.' });
    const local = path.join(ctx.root, '.yamori', 'notes'), target = path.join(vault, 'Yamori', path.basename(ctx.root));
    // The vault already has its own, different Answer note.
    fs.mkdirSync(path.join(target, 'Email helper'), { recursive: true });
    fs.writeFileSync(path.join(target, 'Email helper', 'Answer.md'), 'Vault copy.\n');
    ctx.settings['obsidian.vaultPath'] = vault;
    ctx.screen.settingsChanged();
    assert.deepEqual(ctx.item.vaultMove, { from: local, to: target });
    assert.ok(fs.existsSync(path.join(local, 'Email helper', 'Answer.md')), 'nothing moved yet');
    assert.equal(fs.readFileSync(path.join(target, 'Email helper', 'Answer.md'), 'utf8'), 'Vault copy.\n');
    const result = ctx.screen.moveNotes(ctx.item);
    assert.ok(result.kept >= 1);
    assert.equal(fs.readFileSync(path.join(target, 'Email helper', 'Answer.md'), 'utf8'), 'Vault copy.\n', 'never overwritten');
    assert.match(fs.readFileSync(path.join(target, 'Email helper', 'Answer (from project notes).md'), 'utf8'), /Project copy\./, 'the other version is kept side by side');
    assert.equal(fs.existsSync(local), false);
    assert.ok(fs.readdirSync(path.join(ctx.root, '.yamori')).some(name => name.startsWith('notes.moved-')), 'renamed, not deleted');
  } finally { ctx.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('moveNotes picks a numbered backup name and archive folder instead of failing with EEXIST', { skip }, async () => {
  const ctx = await setup();
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-vault-'));
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Latest project copy.' });
    const local = path.join(ctx.root, '.yamori', 'notes'), target = path.join(vault, 'Yamori', path.basename(ctx.root));
    const today = new Date().toISOString().slice(0, 10);
    fs.mkdirSync(path.join(target, 'Email helper'), { recursive: true });
    fs.writeFileSync(path.join(target, 'Email helper', 'Answer.md'), 'Vault copy.\n');
    fs.writeFileSync(path.join(target, 'Email helper', 'Answer (from project notes).md'), 'Earlier project copy.\n');
    fs.mkdirSync(path.join(ctx.root, '.yamori', 'notes.moved-' + today), { recursive: true });
    ctx.settings['obsidian.vaultPath'] = vault;
    ctx.screen.settingsChanged();
    const result = ctx.screen.moveNotes(ctx.item);
    assert.ok(result.kept >= 1);
    assert.equal(fs.readFileSync(path.join(target, 'Email helper', 'Answer (from project notes).md'), 'utf8'), 'Earlier project copy.\n');
    assert.match(fs.readFileSync(path.join(target, 'Email helper', 'Answer (from project notes 2).md'), 'utf8'), /Latest project copy\./);
    assert.equal(fs.existsSync(local), false);
    assert.ok(fs.existsSync(path.join(ctx.root, '.yamori', 'notes.moved-' + today + '-2')));
  } finally { ctx.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('a linked worktree keeps its notes to itself: no folder in the vault, no question, nothing for git', { skip: skip || gitMissing }, async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-linked-')));
  const main = path.join(base, 'shop'), linked = path.join(base, 'feature-x'), vault = path.join(base, 'vault'), shared = path.join(vault, 'Yamori', 'shop');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Mina', '-c', 'user.email=mina@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  fs.cpSync(FIXTURE, main, { recursive: true });
  git(main, 'init', '-q', '-b', 'main'); git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', 'Start');
  git(main, 'worktree', 'add', '-q', '-b', 'feature-x', linked);
  let owner, tree;
  try {
    // The main checkout writes the vault's folder.
    owner = await setup({ root: main });
    owner.settings['obsidian.vaultPath'] = vault;
    owner.screen.settingsChanged();
    await owner.send({ type: 'buildSystem' });
    assert.equal(owner.last().vault.dir, shared);
    const before = fs.readdirSync(shared, { recursive: true }).map(String).sort();
    assert.ok(before.includes('System.md'));

    // The worktree starts with notes of its own, then learns of the vault: it stays where it is.
    tree = await setup({ root: linked });
    await tree.send({ type: 'buildSystem' });
    tree.settings['obsidian.vaultPath'] = vault;
    tree.screen.settingsChanged();
    await tree.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Only on this branch.' });
    const local = path.join(linked, '.yamori', 'notes'), state = tree.last();
    assert.equal(state.vaultMove, undefined, 'never asked to move notes');
    assert.equal(state.vaultSuggestion, undefined);
    assert.deepEqual([state.vault.obsidian, state.vault.dir, state.vault.shared, state.vault.where], [false, local, shared, '.yamori/notes in this worktree']);
    assert.match(fs.readFileSync(path.join(local, 'Email helper', 'Answer.md'), 'utf8'), /Only on this branch\./);
    assert.deepEqual(fs.readdirSync(path.join(vault, 'Yamori')), ['shop'], 'no folder beside the shared one');
    assert.deepEqual(fs.readdirSync(shared, { recursive: true }).map(String).sort(), before, 'and the shared one is as the main checkout left it');
    tree.close();

    // Opened again with the vault set from the start, and no notes yet: they ignore themselves.
    fs.rmSync(local, { recursive: true });
    tree = await setup({ root: linked });
    tree.settings['obsidian.vaultPath'] = vault;
    tree.screen.settingsChanged();
    await tree.send({ type: 'syncNotes' });
    assert.equal(tree.last().vaultMove, undefined);
    assert.ok(fs.existsSync(path.join(local, 'System.md')));
    assert.doesNotMatch(git(linked, 'status', '--porcelain', '-uall'), /\.yamori\/notes/);
  } finally { tree?.close(); owner?.close(); removeTemp(base); }
});

test("moveNotes joins two logs of one day, those from before the markers too, and keeps what a person wrote in them", { skip }, async () => {
  const ctx = await setup();
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-vault-'));
  try {
    await ctx.send({ type: 'buildSystem' });
    const local = path.join(ctx.root, '.yamori', 'notes'), target = path.join(vault, 'Yamori', path.basename(ctx.root)), rel = path.join('Changes', '2026-12-27.md');
    const old = (...lines) => ['---', 'type: changes', 'date: 2026-12-27', '---', '# What changed on 2026-12-27', '', ...lines, ''].join('\n');
    fs.mkdirSync(path.join(target, 'Changes'), { recursive: true }); fs.mkdirSync(path.join(local, 'Changes'), { recursive: true });
    fs.writeFileSync(path.join(target, rel), old('- 09:00 · Shop: Prices are rounded.', '- 12:00 · Shop: In both.', '', 'Ask Sam about this day.'));
    fs.writeFileSync(path.join(local, rel), old('- 10:30 · Mail: Receipts are sent twice.', '  - Why: The first may fail.', '- 12:00 · Shop: In both.'));
    ctx.settings['obsidian.vaultPath'] = vault;
    ctx.screen.settingsChanged();
    await ctx.send({ type: 'moveNotes' });
    assert.equal(ctx.last().error, '');
    assert.deepEqual(fs.readdirSync(path.join(target, 'Changes')), ['2026-12-27.md'], 'one log for the day');
    assert.equal(fs.readFileSync(path.join(target, rel), 'utf8'), ['---', 'type: changes', 'date: 2026-12-27', '---', '<!-- yamori:start -->', '# What changed on 2026-12-27', '', '- 09:00 · Shop: Prices are rounded.', '- 10:30 · Mail: Receipts are sent twice.', '  - Why: The first may fail.', '- 12:00 · Shop: In both.', '<!-- yamori:end -->', '', 'Ask Sam about this day.', ''].join('\n'));
    assert.match(ctx.last().notice, /1 day’s log was joined with the one there/);
  } finally { ctx.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("moveNotes copies only what a person wrote: Yamori's own notes are rewritten in place, not kept twice", { skip }, async () => {
  const ctx = await setup();
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-vault-'));
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Project copy.' });
    const local = path.join(ctx.root, '.yamori', 'notes'), target = path.join(vault, 'Yamori', path.basename(ctx.root));
    const generated = '---\nname: Old\n---\n<!-- yamori:start -->\nan older map\n<!-- yamori:end -->\n\n## Your notes\n\n';
    // The new folder already has older notes Yamori wrote, with nothing of the person's in them.
    fs.mkdirSync(path.join(target, 'Email helper'), { recursive: true });
    fs.writeFileSync(path.join(target, 'Email helper', 'Answer.md'), generated);
    fs.writeFileSync(path.join(target, 'System.md'), generated);
    ctx.settings['obsidian.vaultPath'] = vault;
    ctx.screen.settingsChanged();
    assert.deepEqual(ctx.item.vaultMove, { from: local, to: target });
    await ctx.send({ type: 'moveNotes' });
    assert.equal(ctx.last().error, '', 'moveNotes: ' + ctx.last().error);
    const all = fs.readdirSync(target, { recursive: true }).map(String);
    assert.deepEqual(all.filter((name) => name.includes('(from ')), [], 'no note kept twice');
    assert.match(fs.readFileSync(path.join(target, 'Email helper', 'Answer.md'), 'utf8'), /Project copy\./, "the person's text takes the place of a copy with only Yamori's");
    const system = fs.readFileSync(path.join(target, 'System.md'), 'utf8');
    assert.doesNotMatch(system, /an older map/, "Yamori's own note is rewritten in place");
    assert.match(system, /<!-- yamori:start -->/);
    assert.match(ctx.last().notice, /updated there in place/);
    assert.ok(fs.readdirSync(path.join(ctx.root, '.yamori')).some((name) => name.startsWith('notes.moved-')), 'renamed, not deleted');
  } finally { ctx.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('opening another vault in Obsidian (obsidian.json changes) does not change the notes folder, and state() never copies or deletes', { skip }, async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-obsidian-'));
  fs.mkdirSync(path.join(vault, '.obsidian'));
  const config = path.join(vault, 'obsidian.json');
  fs.writeFileSync(config, JSON.stringify({ vaults: {} }));
  const ctx = await setup({ obsidianConfig: config });
  const calls = [], originals = { cpSync: fs.cpSync, rmSync: fs.rmSync, renameSync: fs.renameSync };
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'addNote', part: 'email-helper', stage: 'answer', text: 'Stay here.' });
    const before = ctx.item.vault.dir;
    fs.writeFileSync(config, JSON.stringify({ vaults: { other: { path: vault, ts: 9, open: true } } }));
    for (const name of Object.keys(originals)) fs[name] = (...args) => { calls.push(name); return originals[name](...args); };
    ctx.screen.post(ctx.item); ctx.screen.state(ctx.item); ctx.screen.post(ctx.item);
    assert.equal(ctx.item.vault.dir, before);
    assert.deepEqual(calls, [], 'a refresh never copies, deletes or renames notes');
  } finally { Object.assign(fs, originals); ctx.cleanup(); fs.rmSync(vault, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('renaming a step keeps the name through a new map', { skip }, async () => {
  const ctx = await setup({ answers: { input: 'Reply' } });
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'rename', part: 'email-helper', stage: 'answer' });
    await ctx.send({ type: 'buildSystem', force: true });
    const email = ctx.last().system.parts.find(part => part.id === 'email-helper');
    assert.deepEqual(email.stages.map(stage => stage.name), ['Read inbox', 'Reply', 'Write text']);
    assert.ok(email.stages[1].pinned);
  } finally { ctx.cleanup(); }
});

test('the map shows shared code, a part opens to its files and how they use each other, and a file shows where it is used', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const mapped = ctx.calls.length;
    let state = ctx.last();
    assert.deepEqual(state.system.shared.map(box => [box.folder, box.usedBy.sort()]), [['shared', ['email-helper', 'lead-scoring', 'web-server']]]);
    await ctx.send({ type: 'openPart', id: 'email-helper' });
    state = ctx.last();
    const files = state.partDetail.files.map(file => file.file).sort();
    assert.deepEqual(files, ['agents/email/inbox.py', 'agents/email/run.py', 'shared/llm.py']);
    assert.ok(state.partDetail.files.find(file => file.file === 'agents/email/run.py').entry);
    assert.deepEqual(state.partDetail.files.find(file => file.file === 'agents/email/inbox.py').steps.sort(), ['answer', 'read']);
    assert.ok(state.partDetail.edges.some(edge => edge.from === 'agents/email/run.py' && edge.to === 'agents/email/inbox.py' && edge.names.includes('fetch_unread')));
    await ctx.send({ type: 'openFile', file: 'agents/email/inbox.py' });
    state = ctx.last();
    assert.deepEqual(state.file.where.map(entry => entry.partName + ' › ' + entry.stageName).sort(), ['Email helper › Answer', 'Email helper › Read inbox']);
    assert.ok(state.file.usedBy.some(entry => entry.file === 'agents/email/run.py'));
    assert.match(state.file.purpose, /Purpose of agents\/email\/inbox\.py/);
    await ctx.send({ type: 'openShared', id: 'code:shared' });
    state = ctx.last();
    assert.deepEqual(state.shared.fileList.map(file => file.file), ['shared/llm.py']);
    assert.equal(state.part, undefined, 'opening shared code closes the part');
    assert.equal(ctx.calls.length, mapped, 'browsing the map calls no AI');
  } finally { ctx.cleanup(); }
});

test('changes start from any box: a part narrows the search, a file goes straight to a preview, and every request is noted by itself', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    await ctx.send({ type: 'route', intent: 'retry failed replies', scope: { part: 'email-helper' } });
    const routing = ctx.calls.at(-1);
    assert.match(routing, /email-helper\/answer/); assert.doesNotMatch(routing, /lead-scoring\//, 'only the selected part is searched');
    await ctx.send({ type: 'steerPreview', intent: 'retry failed replies', targets: [{ file: 'agents/email/inbox.py' }] });
    assert.match(ctx.calls.at(-1), /SOURCE "agents\/email\/inbox\.py"/, 'a file target sends that file\'s functions');
    assert.equal(ctx.last().steer.phase, 'preview');
    await ctx.send({ type: 'steerApply' });
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    const notes = path.join(ctx.root, '.yamori', 'notes');
    const log = fs.readFileSync(path.join(notes, 'Changes', fs.readdirSync(path.join(notes, 'Changes'))[0]), 'utf8');
    assert.match(log, /You asked: “retry failed replies” in agents\/email\/inbox\.py\. \*\*Applied\.\*\*\n {2}- Files: agents\/email\/inbox\.py/);
    await ctx.send({ type: 'handToAgent', intent: 'log every failed reply', targets: [{ part: 'email-helper' }] });
    const step = fs.readFileSync(path.join(notes, 'Email helper', 'Answer.md'), 'utf8');
    assert.match(step, /## History\n\n- .*You asked: “log every failed reply” \(given to your agent\)/);
    assert.match(fs.readFileSync(path.join(notes, 'System.md'), 'utf8'), /## Lately\n\n- .*You asked: “log every failed reply” \(given to your agent\)/);
    assert.match(fs.readFileSync(path.join(notes, 'System.md'), 'utf8'), /```mermaid\nflowchart LR\n/);
    assert.ok(fs.existsSync(path.join(notes, 'Code', 'agents', 'email', 'inbox.py.md')));
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('a file shows its cached pseudocode, Update always says what it did, and notes can be updated on demand', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const hash = ctx.entry.graph.files['agents/email/inbox.py'].hash;
    ctx.entry.explanations['agents/email/inbox.py'] = { logic: { hash, title: 'Inbox', summary: 'Reads and answers mail.', sections: [{ title: 'Get unread mail', startLine: 1, endLine: 2, pseudocode: 'Return the unread messages' }, { title: 'Send a reply', startLine: 5, endLine: 6, pseudocode: 'Print the message and its answer' }] } };
    await ctx.send({ type: 'openPart', id: 'email-helper' });
    await ctx.send({ type: 'openFile', file: 'agents/email/inbox.py' });
    const pseudo = ctx.last().file.pseudocode;
    assert.equal(pseudo.current, true); assert.equal(pseudo.summary, 'Reads and answers mail.');
    assert.deepEqual(pseudo.sections.map(section => [section.title, section.startLine]), [['Get unread mail', 1], ['Send a reply', 5]]);
    const calls = ctx.calls.length;
    await ctx.send({ type: 'refresh' });
    assert.match(ctx.last().notice, /Everything is up to date: no code changed since the last update\. Notes updated \(\d+ notes\)\./);
    await ctx.send({ type: 'syncNotes' });
    const state = ctx.last();
    assert.match(state.notice, /^Notes updated: \d+ notes in .*\.yamori[\\/]notes\.$/);
    assert.ok(state.vault.lastSync.notes > 5); assert.equal(state.vault.lastSync.error, '');
    assert.equal(ctx.calls.length, calls, 'neither calls AI');
  } finally { ctx.cleanup(); }
});

test('the agent session sees what is selected, can bring a step into view, and dragged boxes keep their place', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const mapped = ctx.calls.length;
    assert.equal(ctx.last().terminalChat, true);
    await ctx.send({ type: 'openPart', id: 'email-helper' });
    await ctx.send({ type: 'openStage', part: 'email-helper', id: 'answer' });
    const seen = ctx.map.views.at(-1).system;
    assert.equal(seen.part, 'Email helper'); assert.equal(seen.step, 'Answer'); assert.deepEqual(seen.stepFiles.sort(), ['agents/email/inbox.py', 'agents/email/run.py']);
    await ctx.send({ type: 'openFile', file: 'agents/email/inbox.py' });
    assert.equal(ctx.map.views.at(-1).system.file, 'agents/email/inbox.py');
    await ctx.send({ type: 'openPart', id: '' });
    assert.deepEqual(ctx.map.views.at(-1).system, { overview: true });
    // The agent asks to show a step by name.
    await ctx.screen.reveal(ctx.entry, { part: 'lead scoring', step: 'Score' });
    let state = ctx.last();
    assert.equal(state.part, 'lead-scoring'); assert.equal(state.card.id, 'score');
    // Ask in terminal opens the session with the step on the prompt.
    await ctx.send({ type: 'agentSession', prefill: 'About Lead scoring › Score: ' });
    assert.deepEqual(ctx.map.sessions.at(-1), { prefill: 'About Lead scoring › Score: ' });
    // A dragged box keeps its place, until the layout is reset.
    await ctx.send({ type: 'layout', key: 'system', id: 'email-helper', x: 512.4, y: -40 });
    state = ctx.last();
    assert.deepEqual(state.layouts.system, { 'email-helper': { x: 512, y: -40 } });
    await ctx.send({ type: 'layout', key: 'system', reset: true });
    assert.deepEqual(ctx.last().layouts, {});
    assert.equal(ctx.calls.length, mapped, 'none of this calls AI');
  } finally { ctx.cleanup(); }
});

test('notes bring themselves up to date when Yamori opens, with nothing to press', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const system = path.join(ctx.root, '.yamori', 'notes', 'System.md');
    fs.rmSync(system);
    ctx.screen.attach(ctx.entry, { postMessage: () => Promise.resolve(true) });
    assert.ok(fs.existsSync(system), 'opening the panel rewrote the notes');
    assert.ok(ctx.screen.state(ctx.item).vault.lastSync.notes > 5);
  } finally { ctx.cleanup(); }
});

test('a part opens on how it works, old maps say so, and one click maps a part again', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    assert.ok(ctx.last().system.parts.every(part => !part.outdated));
    await ctx.send({ type: 'openPart', id: 'email-helper' });
    const flow = ctx.last().partFlow;
    assert.deepEqual(flow.map(stage => stage.name), ['Read inbox', 'Answer', 'Write text']);
    assert.deepEqual(flow[1].steps.map(step => step.symbol), ['triage_loop', 'reply']);
    // Which step calls which, for tracing a path on the diagram (built without AI).
    const calls = ctx.last().partCalls;
    // Files know how many functions each step runs from them, to sit under the busiest step.
    const inbox = ctx.last().partDetail.files.find(entry => entry.file === 'agents/email/inbox.py');
    assert.deepEqual(inbox.counts, { [flow[0].id]: 1, [flow[1].id]: 1 });
    assert.deepEqual(calls['agents/email/run.py#triage_loop'].sort(), ['agents/email/inbox.py#fetch_unread', 'agents/email/inbox.py#reply', 'shared/llm.py#complete']);
    // A map made by an older mapper is flagged, and remapping it brings it up to date.
    const db = ctx.screen.dbFor(ctx.item);
    db.setMeta('workflow:email-helper:version', '3|cheap-model');
    assert.equal(ctx.screen.state(ctx.item).system.parts.find(part => part.id === 'email-helper').outdated, true);
    const before = ctx.calls.length;
    await ctx.send({ type: 'remapPart', id: 'email-helper' });
    assert.equal(ctx.last().system.parts.find(part => part.id === 'email-helper').outdated, false);
    assert.match(ctx.last().notice, /Mapped again/);
    assert.equal(ctx.calls.slice(before).filter(prompt => /Yamori's step writer/.test(prompt)).length, 0, 'unchanged functions reuse their descriptions');
  } finally { ctx.cleanup(); }
});

test('a part already being mapped again is not started twice, and mapping says where it is', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const before = ctx.calls.length, busyLines = [];
    const watch = setInterval(() => { const text = ctx.screen.state(ctx.item).busy; if (text && busyLines.at(-1) !== text) busyLines.push(text); }, 1);
    const first = ctx.send({ type: 'remapPart', id: 'email-helper' }), second = ctx.send({ type: 'remapPart', id: 'email-helper' });
    await Promise.all([first, second]);
    clearInterval(watch);
    const plans = ctx.calls.slice(before).filter(prompt => /Yamori's planner/.test(prompt));
    assert.equal(plans.length, 1, 'one remap, not two');
    assert.ok(busyLines.some(line => /Mapping .* again|Planning the stages|Describing the steps/.test(line)), busyLines.join(' | '));
  } finally { ctx.cleanup(); }
});

test('when step writers are refused, the gap is shown and can be filled without re-planning', { skip }, async () => {
  const ctx = await setup();
  try {
    ctx.fail.writers = 2;
    await ctx.send({ type: 'buildSystem' });
    let state = ctx.last();
    const gaps = state.system.parts.reduce((sum, part) => sum + part.undescribed, 0);
    assert.ok(gaps > 0, 'steps left without a description are counted');
    assert.match(state.notice, /not described/);
    const before = ctx.calls.length;
    await ctx.send({ type: 'describeParts' });
    state = ctx.last();
    assert.equal(state.system.parts.reduce((sum, part) => sum + part.undescribed, 0), 0);
    assert.match(state.notice, /^Described \d+ steps\.$/);
    assert.equal(ctx.calls.slice(before).filter(prompt => /Yamori's planner|system mapper/.test(prompt)).length, 0, 'no re-planning');
  } finally { ctx.cleanup(); }
});

test('Your System says when the map no longer matches the code: edits in progress, then steps to update', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['stages.autoUpdate'] = false;
    assert.equal(ctx.screen.state(ctx.item).system.parts.some(part => part.stale), false);
    // An edit from outside the editor (the terminal agent) arrives the same way as a save.
    const run = path.join(ctx.root, 'agents', 'email', 'run.py');
    fs.writeFileSync(run, fs.readFileSync(run, 'utf8').replace('        reply(message, answer)\n', '        reply(message, answer)\n        reply(message, answer)\n'));
    await ctx.screen.saved({ scheme: 'file', fsPath: run });
    assert.deepEqual([ctx.last().changes.pending, ctx.last().changes.auto], [1, false], 'the view hears about the edit at once');
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    const state = ctx.screen.state(ctx.item);
    assert.equal(state.changes.pending, 0);
    assert.ok(state.system.parts.find(part => part.name === 'Email helper').stale > 0, 'the changed steps are marked out of date');
    assert.equal(ctx.calls.filter(prompt => /Code behind one stage changed/.test(prompt)).length, 0, 'with auto update off nothing is re-read until you press Update');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('migration moves the provider to user config, drops cliPath, clears DB keys', { skip }, () => {
  const { StageDb } = require('../src/stages/db.ts');
  const { readProjectConfig, writeProjectConfig, projectConfigPath } = require('../src/config/user-config.ts');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-migrate-')), root = path.join(temp, 'shop');
  try {
    const file = path.join(root, '.yamori', 'yamori.db');
    let db = new StageDb(file);
    db.setMeta('connection:cheap', JSON.stringify({ provider: 'codex', model: 'gpt-5-mini', effort: 'low', cliPath: '/tmp/evil' }));
    db.setMeta('vault_root', '/tmp/elsewhere');
    db.setMeta('schema_version', '2'); db.close();
    db = new StageDb(file);
    assert.deepEqual(readProjectConfig(root), { connection: { provider: 'codex', model: 'gpt-5-mini', effort: 'low' } }, 'provider kept, cliPath and a foreign folder dropped');
    assert.equal(db.meta('connection:cheap'), undefined); assert.equal(db.meta('vault_root'), undefined);
    assert.equal(db.meta('schema_version'), String(require('../src/stages/db.ts').SCHEMA_VERSION));
    assert.ok(!fs.readFileSync(projectConfigPath(root), 'utf8').includes('/tmp/evil'));
    db.close();
    // The user's own settings win over anything a database brings later.
    writeProjectConfig(root, { connection: { provider: 'claude', model: 'sonnet' } });
    db = new StageDb(file); db.setMeta('connection:cheap', JSON.stringify({ provider: 'cursor', model: 'x' })); db.close();
    db = new StageDb(file);
    assert.equal(readProjectConfig(root).connection.provider, 'claude');
    assert.equal(db.meta('connection:cheap'), undefined, 'removed on every open, even when present again');
    db.close();
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Steer respects workspace trust: preview, apply and undo refuse, write nothing and make no model call', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const targets = [{ part: 'email-helper', stage: 'answer' }];
    // A preview and an apply while trusted, so there is something to apply and undo.
    await ctx.send({ type: 'steerPreview', intent: 'retry failed replies', targets });
    assert.equal(ctx.last().steer.phase, 'preview');
    const writes = []; const writeSource = ctx.map.writeSource; ctx.map.writeSource = async (...args) => { writes.push(args[1]); return writeSource(...args); };
    ctx.api.workspace.isTrusted = false;
    const calls = ctx.calls.length;
    assert.equal(ctx.screen.state(ctx.item).trusted, false, 'the panel is told, to disable Apply');
    await ctx.send({ type: 'steerApply' });
    assert.match(ctx.last().error, /Trust this workspace to apply changes/); assert.deepEqual(writes, []);
    await ctx.send({ type: 'steerUndo' });
    assert.match(ctx.last().error, /Trust this workspace to apply changes/); assert.deepEqual(writes, []);
    await ctx.send({ type: 'steerPreview', intent: 'log failures', targets });
    assert.match(ctx.last().error, /Trust this workspace to preview changes/);
    assert.equal(ctx.calls.length, calls, 'no model call');
    // Giving it to the agent only writes a note: still allowed.
    await ctx.send({ type: 'handToAgent', intent: 'log failures', targets });
    assert.equal(ctx.last().error, '');
  } finally { ctx.cleanup(); }
});

test('Obsidian renames survive every sync: while the editor was closed, and right after a rename before the watcher fires', { skip }, async () => {
  const first = await setup();
  await first.send({ type: 'buildSystem' });
  const note = path.join(first.root, '.yamori', 'notes', 'Email helper', 'Answer.md');
  const rename = (from, to) => fs.writeFileSync(note, fs.readFileSync(note, 'utf8').replace('name: ' + from + '\n', 'name: ' + to + '\n'));
  // Right after a rename, before the watcher: a sync keeps the new name and applies it.
  rename('Answer', 'Reply fast');
  first.screen.sync(first.item);
  let stage = first.item.db.stage('email-helper', 'answer');
  assert.equal(stage.name, 'Reply fast'); assert.ok(stage.pinned, 'a rename is a pinned override');
  assert.match(fs.readFileSync(note, 'utf8'), /\nname: Reply fast\n/);
  first.close();
  // While the editor was closed: attaching applies it before writing anything.
  rename('Reply fast', 'Send replies');
  const again = await setup({ root: first.root });
  try {
    stage = again.item.db.stage('email-helper', 'answer');
    assert.equal(stage.name, 'Send replies'); assert.ok(stage.pinned);
    assert.match(fs.readFileSync(note, 'utf8'), /\nname: Send replies\n/, 'the note keeps the new name');
  } finally { again.cleanup(); }
});

test('two Yamoris on one project that work out different notes settle: one writes, the other only reads, and a rename typed in a note still applies', { skip, timeout: 60000 }, async () => {
  const a = await setup();
  let b;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (check, ms = 5000) => { const start = Date.now(); while (!check() && Date.now() - start < ms) await wait(20); return check(); };
  // Until both are done reading classes for the notes (a sync follows), then a little longer.
  const quiet = async () => { await until(() => !a.item.notesLayersBusy && !b?.item.notesLayersBusy, 20000); await wait(800); };
  const dir = path.join(a.root, '.yamori', 'notes'), read = file => fs.readFileSync(file, 'utf8');
  const notes = () => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).filter(name => name.endsWith('.md') && !name.startsWith('_archive')).map(name => [name, read(path.join(dir, name))]));
  // Every note written in a window, seen from outside both Yamoris.
  const writes = async ms => { const seen = [], watch = fs.watch(dir, { recursive: true }, (_event, name) => { if (String(name).endsWith('.md')) seen.push(String(name)); }); await wait(ms); watch.close(); return seen; };
  try {
    await a.send({ type: 'buildSystem' });
    // A second Yamori on the project (another map, the editor) reads one file differently.
    b = await setup({ root: a.root });
    b.entry.notes.files['agents/email/run.py'].purpose = 'Another reading of agents/email/run.py';
    await quiet();
    const code = path.join(dir, 'Code', 'agents', 'email', 'run.py.md');
    b.screen.sync(b.item);
    assert.equal(a.item.notesWriter, true); assert.equal(b.item.notesWriter, false, 'the second one only reads');
    assert.match(read(code), /Purpose of agents\/email\/run\.py/);
    // Update notes there makes it the writer; the first does not write its version back.
    await b.send({ type: 'syncNotes' });
    assert.equal(b.item.notesWriter, true);
    assert.match(read(code), /Another reading of agents\/email\/run\.py/);
    a.screen.sync(a.item);
    assert.equal(a.item.notesWriter, false);
    await quiet();
    let before = notes();
    assert.deepEqual(await writes(2500), [], 'nothing rewrites the notes while nobody edits them');
    assert.deepEqual(notes(), before);
    assert.match(read(code), /Another reading of agents\/email\/run\.py/);
    // A rename typed in a note applies, and the writer puts the new name in the other notes.
    const note = path.join(dir, 'Email helper', 'Answer.md'), part = path.join(dir, 'Email helper', 'Email helper.md');
    fs.writeFileSync(note, read(note).replace('name: Answer\n', 'name: Reply fast\n'));
    // Recursive folder watching can be slow to report on some systems: wait for it.
    assert.ok(await until(() => a.item.db.stage('email-helper', 'answer').name === 'Reply fast' && /\|Reply fast\]\]/.test(read(part)), 20000), 'the rename reached the map and the part note');
    assert.ok(a.item.db.stage('email-helper', 'answer').pinned, 'a rename is a pinned override');
    await quiet();
    before = notes();
    assert.deepEqual(await writes(2500), [], 'and settles again');
    assert.deepEqual(notes(), before);
  } finally { b?.screen.dispose(); a.cleanup(); }
});

test('a stage is marked stale even when its batch is aborted mid-rescan', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['stages.autoUpdate'] = false;
    // The rescan is slow; a second save lands while it runs and aborts it.
    const rescan = ctx.map.rescanFiles; let first = true;
    ctx.map.rescanFiles = async (entry, files) => { const result = await rescan(entry, files); if (first) { first = false; ctx.item.scheduler.saved('agents/email/run.py'); } return result; };
    const inbox = path.join(ctx.root, 'agents', 'email', 'inbox.py');
    fs.writeFileSync(inbox, fs.readFileSync(inbox, 'utf8').replace('return ["hi"]', 'return ["hi", "there"]'));
    await ctx.screen.saved({ scheme: 'file', fsPath: path.join(ctx.root, 'agents', 'email', 'inbox.py') });
    await new Promise(resolve => setTimeout(resolve, 40)); await ctx.item.scheduler.running;
    const email = ctx.screen.state(ctx.item).system.parts.find(part => part.name === 'Email helper');
    assert.ok(email.stale > 0, 'the change in the aborted batch is marked at once');
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    assert.deepEqual(ctx.item.scheduler.pending, [], 'and the re-queued files were processed');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});
test('layered map (yamori.map.layered): opening the panel is the shell and the System layer, under 24 KB; each layer comes on request', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    const opened = ctx.posted.filter(message => message.type);
    assert.deepEqual(opened.map(message => message.type), ['map/shell', 'map/system'], 'two messages, no full state');
    const size = Buffer.byteLength(JSON.stringify(opened));
    assert.ok(size < 24 * 1024, 'opening posts ' + size + ' bytes');
    const shell = opened[0].state;
    assert.equal(shell.layered, true); assert.equal(shell.mapped, true);
    for (const heavy of ['partFlow', 'partCalls', 'partLayers', 'partData', 'queue', 'system', 'layouts']) assert.ok(!(heavy in shell), 'the shell has no ' + heavy);
    const system = opened[1];
    assert.ok(system.parts.length > 0 && system.stages.length > 0 && Number.isInteger(system.rev));
    // A stage's steps, tagged with the request they answer.
    ctx.posted.length = 0;
    const stage = system.stages[0];
    await ctx.send({ type: 'map/stage', req: 7, part: system.part, stage: stage.id });
    const reply = ctx.posted.find(message => message.type === 'map/stage');
    assert.equal(reply.req, 7); assert.equal(reply.stage, stage.id); assert.equal(reply.steps.length, stage.steps);
    assert.ok(reply.steps.every(step => step.file && 'line_start' in step && Array.isArray(step.kinds)));
    // A write moves the revision: the next shell is followed by map/invalidate.
    ctx.posted.length = 0;
    await ctx.send({ type: 'pin', part: system.part, stage: stage.id });
    assert.ok(ctx.posted.some(message => message.type === 'map/invalidate' && message.rev > system.rev), JSON.stringify(ctx.posted.map(message => message.type)));
    // With the flag off the panel gets the full state again.
    ctx.settings['map.layered'] = false;
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.ok(ctx.posted.some(message => message.type === 'stages' && message.state.system));
  } finally { ctx.cleanup(); }
});

test('bins map (yamori.map.bins, default on): the shell says so only when it is on; it speaks map/* with no model calls', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const calls = ctx.calls.length;
    // Not set at all: on, as in the browser map.
    delete ctx.settings['map.bins'];
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.equal(ctx.posted.find(message => message.type === 'map/shell').state.bins, true, 'on by default');
    // Off with the layered map on: no bins flag in the shell.
    ctx.settings['map.layered'] = true; ctx.settings['map.bins'] = false;
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.equal(ctx.posted.find(message => message.type === 'map/shell').state.bins, undefined);
    // On: the shell says so, and the map/* transport is on even with map.layered off.
    ctx.settings['map.layered'] = false; ctx.settings['map.bins'] = true;
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.deepEqual(ctx.posted.filter(message => message.type).map(message => message.type), ['map/shell', 'map/system']);
    assert.equal(ctx.posted[0].state.bins, true);
    // Dragged places go to .yamori (layouts.bins) and come back in the shell; Reset map layout clears them.
    await ctx.send({ type: 'layout', key: 'bins', id: 'system>job:x', x: 1234, y: 5678 });
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.deepEqual(ctx.posted[0].state.binsLayout, { 'system>job:x': { x: 1234, y: 5678 } });
    ctx.screen.resetMapLayout(ctx.entry);
    assert.ok(ctx.posted.some(message => message.type === 'map/layoutReset'));
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.deepEqual(ctx.posted[0].state.binsLayout, {});
    // A setting change posts every open panel again.
    ctx.settings['map.bins'] = false; ctx.settings['map.layered'] = true;
    ctx.posted.length = 0;
    ctx.screen.repost();
    assert.equal(ctx.posted.find(message => message.type === 'map/shell').state.bins, undefined);
    // Describe: progress and "saved" reach the panel, for the bins map's file bin (bins only).
    ctx.posted.length = 0;
    ctx.screen.explained(ctx.entry, 'agents/email/run.py');
    assert.equal(ctx.posted.length, 0, 'nothing new for the layered map');
    ctx.settings['map.bins'] = true;
    ctx.screen.describing(ctx.entry, 'agents/email/run.py', { phase: 'writing', words: 12 });
    ctx.screen.explained(ctx.entry, 'agents/email/run.py');
    assert.deepEqual(ctx.posted.map(message => [message.type, message.file, message.phase, message.words]), [['map/describe', 'agents/email/run.py', 'writing', 12], ['map/explained', 'agents/email/run.py', undefined, undefined]]);
    assert.equal(ctx.calls.length, calls, 'no model calls');
  } finally { ctx.cleanup(); }
});

test('Describe on the map writes and caches just the selected function', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const part = 'email-helper', stage = 'answer';
    const caller = ctx.item.db.steps(part, stage).find(step => step.symbol === 'triage_loop');
    const selection = { part, stage, position: caller.position };
    const file = caller.file, writes = [], tiers = [];
    const real = ctx.map.connection;
    const dir = path.join(ctx.root, '.pseudocode-test');
    const { saveWalkthrough } = require('../src/stages/walkthrough.ts');
    ctx.map.connection = tier => { tiers.push(tier); return real(tier); };
    ctx.map.saveWalkthrough = async (entry, rel, value) => {
      assert.equal(rel, file);
      entry.explanations = await saveWalkthrough(dir, rel, value);
    };
    let invalidQuick = false;
    ctx.map.requestStructured = async opts => {
      writes.push(opts.prompt);
      const badLink = invalidQuick && tiers.at(-1) === 'cheap';
      return { raw: JSON.stringify({ purpose: 'Answers unread email.', inputs: '', returns: '', effects: 'Sends replies.',
        steps: [{ text: 'Fetch unread email and reply to each message.', start: 6, end: badLink ? 11 : 8 }] }) };
    };
    const click = { type: 'map/describeStep', ...selection };
    await Promise.all([ctx.send(click), ctx.send(click)]);
    assert.equal(writes.length, 1, 'two simultaneous clicks join the same function');
    assert.deepEqual(tiers, ['cheap']);
    assert.match(writes[0], /5: def triage_loop/);
    assert.doesNotMatch(writes[0], /from agents.email|if __name__/);
    assert.equal(ctx.posted.findLast(value => value.type === 'map/explained').symbol, caller.symbol);
    await ctx.send({ type: 'map/step', req: 44, ...selection });
    const current = ctx.posted.findLast(value => value.type === 'map/step');
    assert.ok(current.current);
    assert.equal(current.sections.length, 1);
    assert.match(current.sections[0].pseudocode, /Answers unread email\./);
    assert.deepEqual(current.sections[0].lineMap[0], { pseudocodeLine: 3, startLine: 6, endLine: 8 });
    await ctx.send(click);
    fs.appendFileSync(path.join(ctx.root, file), '\n# Comment outside the selected function\n');
    await ctx.send(click);
    assert.equal(writes.length, 1, 'an unchanged function needs no provider even if the file changed');
    assert.equal(ctx.entry.explanations[file].logic, undefined, 'the cache does not claim it explained the whole file');

    const sourcePath = path.join(ctx.root, file);
    fs.writeFileSync(sourcePath, fs.readFileSync(sourcePath, 'utf8').replace('reply(message, answer)', 'reply(message, answer.strip())'));
    invalidQuick = true;
    await ctx.send(click);
    assert.deepEqual(tiers, ['cheap', 'cheap', 'main'], 'an out-of-range link gets one retry with the main model');
    assert.match(writes.at(-1), /answer\.strip\(\)/);
    const item = ctx.entry.explanations[file].walkthroughs[0];
    assert.equal(item.lineMap[0].endLine, 8, 'the rejected link is never stored');
  } finally { ctx.cleanup(); }
});

test('pseudocode source opens the saved line mapping with context and rejects outdated links', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const calls = ctx.calls.length, part = 'email-helper', stage = 'answer';
    const step = ctx.item.db.steps(part, stage).find(row => row.symbol === 'triage_loop');
    const file = path.join(ctx.root, step.file), position = step.position;
    ctx.entry.explanations[step.file] = { logic: { hash: ctx.entry.graph.files[step.file].hash,
      sections: [{ title: 'triage_loop', startLine: 5, endLine: 8, pseudocode: 'PURPOSE: Answer each message.\n- Read and answer the mail.',
        lineMap: [{ pseudocodeLine: 2, startLine: 6, endLine: 8 }] }] } };
    const request = { type: 'map/source', req: 49, part, stage, position, section: 0, pseudocodeLine: 2, sectionStart: 5, sectionEnd: 8 };
    const last = () => ctx.posted.findLast(message => message.type === 'map/source');
    await ctx.send(request);
    assert.deepEqual([last().req, last().status, last().file, last().line, last().end, last().exact], [49, 'found', step.file, 6, 8, true]);
    assert.deepEqual(last().lines.map(line => [line.number, line.matched]), [[4, false], [5, false], [6, true], [7, true], [8, true], [9, false], [10, false]]);
    assert.match(last().lines.find(line => line.number === 8).text, /reply\(message, answer\)/);

    await ctx.send({ ...request, full: true });
    assert.deepEqual([last().full, last().blockStart, last().blockEnd], [true, 5, 8]);
    assert.deepEqual(last().lines.map(line => line.number), [5, 6, 7, 8]);

    let opened;
    ctx.map.reveal = async (_entry, rel, line, opts) => { opened = { rel, line, ...opts }; };
    await ctx.send({ ...request, type: 'map/sourceEditor' });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/sourceEditor').status, 'opened');
    assert.deepEqual(opened, { rel: step.file, line: 6, endLine: 8, preserveFocus: false });

    await ctx.send({ ...request, pseudocodeLine: 1 });
    assert.deepEqual([last().line, last().end, last().exact], [5, 8, false]);
    assert.ok(last().lines.every(line => !line.matched));
    await ctx.send({ ...request, sectionStart: 1 });
    assert.equal(last().status, 'changed');

    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('reply(message, answer)', 'reply(message, answer.strip())'));
    await ctx.send(request);
    assert.equal(last().status, 'outdated', 'check the live source before returning a saved line link');
    assert.equal(last().lines, undefined);
    assert.equal(ctx.calls.length, calls);
  } finally { ctx.cleanup(); }
});

test('pseudocode function details resolve from the current mapped step without an AI call', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const calls = ctx.calls.length;
    const part = 'email-helper', stage = 'answer';
    const caller = ctx.item.db.steps(part, stage).find(step => step.symbol === 'triage_loop');
    const selection = { part, stage, position: caller.position };
    const targetFile = 'agents/email/inbox.py';
    ctx.entry.explanations[targetFile] = { logic: { hash: ctx.entry.graph.files[targetFile].hash,
      sections: [{ title: 'reply', startLine: 5, endLine: 6, pseudocode: 'PURPOSE: Sends the reply.\n- Output the message and answer' }] } };
    await ctx.send({ type: 'map/step', req: 33, ...selection });
    assert.ok(ctx.posted.findLast(message => message.type === 'map/step').references.includes('reply'));
    await ctx.send({ type: 'map/symbol', req: 34, ...selection, name: 'reply' });
    const answer = ctx.posted.findLast(message => message.type === 'map/symbol');
    assert.deepEqual([answer.req, answer.status, answer.file, answer.line, answer.summary], [34, 'found', targetFile, 5, 'Sends the reply']);
    assert.match(answer.pseudocode, /Output the message and answer/);
    await ctx.send({ type: 'map/symbol', req: 35, ...selection, name: 'not_a_project_function' });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/symbol').status, 'unresolved');
    assert.equal(ctx.calls.length, calls);
  } finally { ctx.cleanup(); }
});

test('no change review in any map mode: decide, decideAll and markReviewed are not handled, so nothing is rejected or given a reason', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const db = ctx.item.db, part = 'email-helper';
    const a1 = db.addChange({ workflow_id: part, stage_id: 'answer', summary: 'Retry once', by: 'agent' });
    const before = db.workflow(part).reviewed_at;
    await ctx.send({ type: 'decide', id: a1, status: 'rejected', why: 'Too risky' });
    await ctx.send({ type: 'decideAll', part, status: 'rejected', why: 'No' });
    await ctx.send({ type: 'markReviewed' });
    const row = db.change(a1);
    assert.notEqual(row.status, 'rejected', 'nothing is ever rejected');
    assert.ok(!row.why, 'no reason is kept');
    assert.equal(db.workflow(part).reviewed_at, before, 'nothing marks the part reviewed');
    assert.equal(ctx.screen.state(ctx.item).queue, undefined, 'the state has no review queue');
  } finally { ctx.cleanup(); }
});

test('describeStep from the map: your words replace the step\'s description and survive the next map update', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const db = ctx.item.db, part = db.workflows()[0].id, stage = db.stages(part)[0].id, step = db.steps(part, stage)[0];
    await ctx.send({ type: 'describeStep', part, stage, file: step.file, symbol: step.symbol, what: '  Starts the run   and reads the brief.  ' });
    const now = () => db.steps(part, stage).find(row => row.file === step.file && row.symbol === step.symbol).what;
    assert.equal(now(), 'Starts the run and reads the brief.');
    db.setSteps(part, stage, db.steps(part, stage).map(row => ({ ...row, what: 'model words' })));
    assert.equal(now(), 'Starts the run and reads the brief.', 'kept through an update');
    assert.equal(db.stepTexts(part)[step.file + '#' + step.symbol].by, 'founder');
  } finally { ctx.cleanup(); }
});

test('map/health: per part, coverage of its code (measured locally) and how current its map is, with no model call', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const calls = ctx.calls.length;
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/health', req: 9 });
    const reply = ctx.posted.find(message => message.type === 'map/health');
    assert.equal(reply.req, 9);
    assert.ok(reply.parts.length >= 1);
    for (const part of reply.parts) {
      assert.ok(Number.isInteger(part.score) && part.score >= 0 && part.score <= 100, JSON.stringify(part));
      assert.ok(part.coverage && Number.isInteger(part.coverage.percent), 'coverage measured for ' + part.id);
      assert.deepEqual(Object.keys(part.scores), ['code', 'fresh', 'pseudocode', 'found', 'described']);
    }
    assert.equal(ctx.calls.length, calls, 'no model call');
    // Measured once: the parts list carries it for the job cards.
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/parts', req: 10 });
    const parts = ctx.posted.find(message => message.type === 'map/parts');
    assert.ok(parts.parts.every(part => Number.isInteger(part.coverage)));
  } finally { ctx.cleanup(); }
});

test('no review queue: changes an older Yamori left waiting are settled when the map opens, kept as history', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const db = ctx.item.db, part = 'email-helper', file = Object.keys(ctx.entry.graph.files).find(rel => rel.endsWith('.py'));
    const add = summary => db.addChange({ workflow_id: part, stage_id: 'answer', summary, head_sha: 'old1111', detail: { files: [file], steps: [] }, by: 'agent' });
    const one = add('Retry once'), two = add('Log replies');
    ctx.map.gitHead = async () => 'new2222';
    await ctx.send({ type: 'ready' });
    for (const id of [one, two]) {
      assert.equal(db.change(id).status, 'approved', 'settled: nothing waits for you');
      assert.equal(db.change(id).why, null, 'no reason made up for it');
    }
    assert.equal(db.pendingCount(part), 0);
    assert.equal(db.workflow(part).base_sha, 'new2222', 'the next change is read from here');
    assert.equal(db.workflow(part).reviewed_at, null, 'when you last looked does not move (agents\' what_changed counts from it)');
    const log = fs.readdirSync(path.join(ctx.root, '.yamori', 'notes', 'Changes'));
    const text = fs.readFileSync(path.join(ctx.root, '.yamori', 'notes', 'Changes', log[0]), 'utf8');
    assert.match(text, /: Retry once\n/, 'the change log keeps what changed');
    assert.doesNotMatch(text, /Approved/, 'with no decision on it');
  } finally { ctx.cleanup(); }
});
test('bins map: the current plan is placed on the map (map/plan), the shell signs it, and Open in Plan reaches the panel', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const step = ctx.item.db.steps('email-helper', 'answer').find(row => row.file === 'agents/email/run.py');
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.equal(ctx.posted[0].state.planSig, '', 'no plan, no signature');
    ctx.entry.plans = { current: { id: 'p1', goal: 'Retry replies', updatedAt: 1, steps: [
      { id: 's1', file: step.file, startLine: step.line_start, endLine: step.line_start, title: 'Retry once', change: 'Send twice when the first fails.', why: 'Flaky mail.', status: 'todo' },
      { id: 's2', file: 'agents/email/new_helper.py', startLine: 1, endLine: 5, title: 'A new file', newFile: true }] } };
    ctx.posted.length = 0;
    ctx.screen.planChanged(ctx.entry);
    const shell = ctx.posted.find(message => message.type === 'map/shell');
    assert.ok(shell && shell.state.planSig, 'the moved plan posts the shell with its signature');
    ctx.posted.length = 0;
    ctx.screen.planChanged(ctx.entry);
    assert.equal(ctx.posted.length, 0, 'the same plan posts nothing');
    await ctx.send({ type: 'map/plan', req: 5 });
    const reply = ctx.posted.find(message => message.type === 'map/plan');
    assert.equal(reply.req, 5); assert.equal(reply.plan.goal, 'Retry replies');
    assert.ok(reply.plan.steps[0].places.some(place => place.part === 'email-helper' && place.stage === 'answer' && place.position === step.position), 'a step lands on the mapped step its lines overlap');
    assert.deepEqual(reply.plan.steps[1].places, [], 'a new file has no place yet');
    assert.equal(reply.plan.stepsBy, undefined, 'a plan saved with save_plan says nothing about who listed it');
    // An agent's plan: who listed its steps, and what it changes off the map (project/plan-steps.ts).
    ctx.entry.plans.current = { ...ctx.entry.plans.current, origin: 'native', native: { agent: 'claude', hash: 'h1', at: 1, steps: 'model' }, unmapped: ['prompts/answer.md: Say why'] };
    await ctx.send({ type: 'map/plan', req: 51 });
    const native = ctx.posted.find(message => message.type === 'map/plan' && message.req === 51).plan;
    assert.equal(native.stepsBy, 'model'); assert.deepEqual(native.unmapped, ['prompts/answer.md: Say why']);
    delete ctx.entry.plans.current.origin; delete ctx.entry.plans.current.native; delete ctx.entry.plans.current.unmapped;
    // A note and Generate pseudocode go to the panel's own plan code; both move the signature.
    const calls = [];
    ctx.map.planNote = async (_entry, id, note) => { calls.push(['note', id, note]); ctx.entry.plans.current.steps[0].note = note; };
    ctx.map.planDetail = async (_entry, id) => { calls.push(['detail', id]); ctx.entry.plans.current.steps[0].after = 'L1 - Retry'; };
    await ctx.send({ type: 'planNote', step: 's1', note: 'Only on timeouts.' });
    await ctx.send({ type: 'planDetail', step: 's1' });
    assert.deepEqual(calls, [['note', 's1', 'Only on timeouts.'], ['detail', 's1']]);
    ctx.posted.length = 0;
    ctx.screen.planChanged(ctx.entry);
    assert.ok(ctx.posted.some(message => message.type === 'map/shell'), 'a note or new pseudocode moves the plan\'s signature');
    await ctx.send({ type: 'map/plan', req: 6 });
    const withNote = ctx.posted.find(message => message.type === 'map/plan' && message.req === 6).plan.steps[0];
    assert.equal(withNote.note, 'Only on timeouts.'); assert.equal(withNote.after, 'L1 - Retry');
    ctx.entry.planBusy = { stage: 'detail', text: 'Writing pseudocode for “Retry once”…' };
    await ctx.send({ type: 'map/plan', req: 7 });
    assert.match(ctx.posted.find(message => message.type === 'map/plan' && message.req === 7).busy.text, /Writing pseudocode/);
    ctx.entry.planBusy = undefined;
    // Approve & implement goes to the host's agent terminal, where there is one.
    const canApprove = () => { ctx.posted.length = 0; ctx.screen.repost(); return ctx.posted.find(message => message.type === 'map/shell')?.state.canApprovePlan; };
    assert.equal(canApprove(), false);
    ctx.map.planApprove = async (_entry, planId) => { calls.push(['approve', planId]); };
    assert.equal(canApprove(), true);
    await ctx.send({ type: 'planApprove', plan: ctx.entry.plans.current.id });
    assert.deepEqual(calls.at(-1), ['approve', ctx.entry.plans.current.id]);
    // Delete plan, from the map's plan view, goes to the panel's own plan code.
    const id = ctx.entry.plans.current.id;
    ctx.map.planDelete = async (_entry, planId) => { calls.push(['delete', planId]); };
    await ctx.send({ type: 'planDelete', plan: id });
    await ctx.send({ type: 'planDelete' });
    assert.deepEqual(calls.at(-1), ['delete', id]);
    assert.equal(calls.filter(call => call[0] === 'delete').length, 1, 'no plan id: nothing');
    ctx.settings['map.bins'] = false;
    ctx.posted.length = 0;
    ctx.entry.plans.current.updatedAt = 2;
    ctx.screen.planChanged(ctx.entry);
    assert.equal(ctx.posted.length, 0, 'bins off: the layered map hears nothing new');
  } finally { ctx.cleanup(); }
});

test('graphRead: an open map shown from what was saved marks what changed while it was closed, once the project is read again', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const file = 'agents/sales/crm.py', full = path.join(ctx.root, file), text = fs.readFileSync(full, 'utf8');
    const stale = () => { const db = ctx.screen.dbFor(ctx.item); return db.workflows().flatMap(part => db.staleStages(part.id)).length; };
    assert.equal(stale(), 0);
    fs.writeFileSync(full, text.replace(/(def save_score[^\n]*\n)/, '$1    print("saving")\n'));
    // Opened with the saved graph: the edit is not known yet.
    await ctx.screen.show(ctx.entry);
    assert.equal(stale(), 0);
    ctx.entry.graph = await project.scanFolder(ctx.root, ctx.entry.graph, new project.Indexer());
    ctx.posted.length = 0;
    await ctx.screen.graphRead(ctx.entry);
    assert.ok(stale() > 0, 'the step is marked');
    assert.ok(ctx.posted.length > 0, 'and the page hears it');
  } finally { ctx.cleanup(); }
});

test('openAt: the map opens at the step that holds a file\'s line, once its page is up; a file off the map says so', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const went = () => ctx.posted.filter(message => message.type === 'map/go');
    const line = fs.readFileSync(path.join(ctx.root, 'agents/sales/crm.py'), 'utf8').split('\n').findIndex(text => /def save_score/.test(text)) + 1;
    ctx.posted.length = 0;
    await ctx.screen.openAt(ctx.entry, { file: 'agents/sales/crm.py', line });
    assert.equal(went().length, 0, 'the page is still loading');
    await ctx.send({ type: 'ready' });
    assert.equal(went().length, 1);
    const place = went()[0];
    assert.match(place.keys[0], /^job:/); assert.match(place.keys[1], /^stage:/);
    assert.equal(place.keys.at(-1), 'step:agents/sales/crm.py#save_score'); assert.equal(place.title, 'save_score');
    // Open already: at once. A line outside every step lights the file's steps.
    await ctx.screen.openAt(ctx.entry, { file: 'agents/sales/crm.py', line: 9999 });
    assert.equal(went().length, 2);
    assert.ok(went()[1].flash.length && went()[1].flash.every(key => key.startsWith('step:agents/sales/crm.py#')));
    await ctx.screen.openAt(ctx.entry, { file: 'nowhere.py', line: 1 });
    assert.equal(went()[2].missing, true);
    // A plan asked for while the page loads wins over a place.
    ctx.screen.attach(ctx.entry, { postMessage: message => ctx.posted.push(message) });
    await ctx.screen.openAt(ctx.entry, { file: 'agents/sales/crm.py', line });
    ctx.screen.showPlan(ctx.entry);
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    assert.equal(ctx.posted.filter(message => message.type === 'map/showPlan').length, 1); assert.equal(went().length, 0);
  } finally { ctx.cleanup(); }
});

test('learning survives reopening a project without invalidating any map layers', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const db = ctx.item.db, rev = db.rev(), part = 'email-helper', stage = 'answer';
    const { file, symbol, position } = db.steps(part, stage)[0];
    const place = { type: 'map/learning', part, stage, file, symbol, position, path: ['job:' + part, 'stage:' + stage, 'step:' + file + '#' + symbol] };
    await ctx.send({ ...place, action: 'visit' });
    assert.equal(ctx.posted.at(-1).trail.visits[0].understood, false);
    await ctx.send({ ...place, action: 'mark', understood: true });
    await ctx.send({ ...place, action: 'visit' });
    await ctx.send({ type: 'map/parts' });
    // (Yamori's gecko may post its work on the processes after the parts.)
    const parts = ctx.posted.findLast(message => message.type === 'map/parts');
    assert.equal(parts.trail.visits.length, 1);
    assert.equal(parts.trail.visits[0].understood, true);
    assert.equal(db.rev(), rev);
    const second = await setup({ root: ctx.entry.root.fsPath });
    try {
      second.settings['map.bins'] = true;
      await second.send({ type: 'map/parts' });
      assert.equal(second.posted.findLast(message => message.type === 'map/parts').trail.visits[0].symbol, symbol);
      await second.send({ type: 'map/learning', action: 'clear' });
      assert.deepEqual(second.posted.at(-1).trail.visits, []);
    } finally { second.cleanup(); }
  } finally { ctx.cleanup(); }
});

test('layered map: the editor position becomes map/here once per change, locate is remembered, and a step chip peeks without focus', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const step = ctx.item.db.steps('email-helper', 'answer')[0];
    ctx.posted.length = 0;
    ctx.screen.editorMoved(ctx.entry, { file: step.file, line: step.line_start });
    ctx.screen.editorMoved(ctx.entry, { file: step.file, line: step.line_start });
    const heres = ctx.posted.filter(message => message.type === 'map/here');
    assert.equal(heres.length, 1, 'the same place is not posted twice');
    assert.deepEqual([heres[0].part, heres[0].stage, heres[0].step], ['email-helper', 'answer', step.position]);
    await ctx.send({ type: 'map/locate', part: 'email-helper', stage: 'answer' });
    assert.equal(ctx.item.open, 'answer');
    assert.equal(ctx.map.views.at(-1).system.step, ctx.item.db.stage('email-helper', 'answer').name, 'get_view sees the open stage');
    const reveals = []; ctx.map.reveal = async (...args) => { reveals.push(args); };
    await ctx.send({ type: 'jump', file: step.file, line: step.line_start, endLine: step.line_end, preserveFocus: true });
    assert.deepEqual(reveals[0].slice(1), [step.file, step.line_start, { preserveFocus: true, endLine: step.line_end }]);
  } finally { ctx.cleanup(); }
});

test('layered map: a cold call tree never delays the System layer; edges wait for it', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    ctx.item.callLinks = {};
    const read = ctx.map.readSource; let slow = true;
    ctx.map.readSource = async (...args) => { if (slow) await new Promise(resolve => setTimeout(resolve, 150)); return read(...args); };
    ctx.posted.length = 0;
    const started = Date.now();
    await ctx.send({ type: 'ready' });
    const system = ctx.posted.find(message => message.type === 'map/system');
    assert.ok(system, 'the System layer is posted'); assert.ok(Date.now() - started < 120, 'not after the call tree: ' + (Date.now() - started) + ' ms');
    // Edges are answered once the call tree is there.
    await ctx.send({ type: 'map/edges', req: 3, part: system.part, stage: system.stages[0].id });
    const edges = ctx.posted.find(message => message.type === 'map/edges');
    assert.equal(edges.req, 3); assert.ok(Array.isArray(edges.in) && Array.isArray(edges.out));
    slow = false;
  } finally { ctx.cleanup(); }
});

test('a step answers at once while its part\'s calls are still read, and once more with them; steps of one file share one parse', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    Object.assign(ctx.settings, { 'map.layered': true, 'map.bins': true });
    const part = 'email-helper', rows = ctx.item.db.steps(part), at = row => ({ type: 'map/step', part, stage: row.stage_id, position: row.position });
    const row = rows.find(one => one.file.endsWith('.py') && one.line_start && rows.some(other => other !== one && other.file === one.file && other.line_start)), next = rows.find(one => one !== row && one.file === row.file && one.line_start);
    const answers = req => ctx.posted.filter(message => message.type === 'map/step' && message.req === req);
    ctx.item.callLinks = {}; ctx.item.stepLogic = undefined;
    const read = ctx.map.readSource; let reads = 0;
    ctx.map.readSource = async (...args) => { reads++; await new Promise(resolve => setTimeout(resolve, 60)); return read(...args); };
    await Promise.all([ctx.send({ ...at(row), req: 1 }), ctx.send({ ...at(next), req: 2 })]);
    assert.deepEqual([answers(1).length, answers(2).length], [1, 1], 'not after the calls');
    assert.equal(answers(1)[0].symbol, row.symbol);
    for (let wait = 0; wait < 100 && !(answers(1).length === 2 && answers(2).length === 2); wait++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual([answers(1).length, answers(2).length], [2, 2], 'and again with them');
    assert.equal(reads, new Set(ctx.item.callLinks[part].tree.nodes.map(node => node.file)).size || reads, 'one reading of the calls serves both');
    // Known by now: one answer, nothing parsed.
    const parses = ctx.item.stepTrees.parses, files = new Set(rows.map(one => one.file));
    assert.ok(parses <= files.size, parses + ' parses for ' + files.size + ' files');
    await ctx.send({ ...at(row), req: 3 }); await ctx.send({ ...at(next), req: 4, ahead: true });
    assert.deepEqual([answers(3).length, answers(4).length, ctx.item.stepTrees.parses], [1, 1, parses]);
    const same = ({ req, ...rest }) => rest;
    assert.deepEqual(same(answers(3)[0]), same(answers(1)[1]));
    // The file changed: read again.
    const file = path.join(ctx.root, row.file);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\n# later\n');
    await ctx.send({ ...at(row), req: 5 });
    assert.equal(ctx.item.stepTrees.parses, parses + 1);
  } finally { ctx.cleanup(); }
});

test('the map view (Expand all, zoom, open frames) is saved per part in .yamori and comes back with the System layer', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const part = 'email-helper';
    await ctx.send({ type: 'mapView', part, value: { v: 1, expanded: true, oneRow: false, k: 0.812345678, x: 12.4, y: -30, open: ['a', 7, 'b'], extra: 'dropped' } });
    assert.deepEqual(JSON.parse(ctx.item.db.meta('map_view:' + part)), { v: 1, expanded: true, oneRow: false, k: 0.8123, x: 12.4, y: -30, open: ['a', 'b'] });
    await ctx.send({ type: 'mapView', part: 'nope', value: { v: 1 } });
    assert.equal(ctx.item.db.meta('map_view:nope'), undefined, 'unknown parts are ignored');
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/system', req: 9, part });
    assert.equal(ctx.posted.find(message => message.type === 'map/system').mapView.expanded, true);
  } finally { ctx.cleanup(); }
});

test('map search and calls: every part is searched with the webview ranking; call links for paths', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const db = ctx.item.db, part = 'email-helper', step = db.steps(part)[0];
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/search', req: 4, q: step.symbol.replace(/_/g, ' '), scope: 'all' });
    const found = ctx.posted.find(message => message.type === 'map/search');
    assert.equal(found.req, 4); assert.equal(found.rev, db.rev());
    assert.ok(found.hits.some(hit => hit.part === part && hit.symbol === step.symbol), 'the step is found');
    assert.ok(found.hits.every(hit => hit.partName && hit.stageName && Number.isInteger(hit.position)));
    await ctx.send({ type: 'map/calls', req: 5, part });
    const calls = ctx.posted.find(message => message.type === 'map/calls');
    assert.equal(calls.part, part); assert.equal(typeof calls.calls, 'object');
    await ctx.send({ type: 'map/assets', req: 6, part });
    const assets = ctx.posted.find(message => message.type === 'map/assets');
    assert.equal(assets.part, part); assert.ok(Array.isArray(assets.assets));
    await ctx.send({ type: 'map/parts', req: 7 });
    const parts = ctx.posted.find(message => message.type === 'map/parts');
    assert.ok(parts.parts.some(item => item.id === part && item.stages.length > 0 && item.name), 'every workflow with its stages');
    assert.ok(Array.isArray(parts.links) && Array.isArray(parts.codeLinks) && Array.isArray(parts.shared));
    await ctx.send({ type: 'map/layers', req: 9, part });
    const layers = ctx.posted.find(message => message.type === 'map/layers');
    assert.equal(layers.part, part); assert.equal(typeof layers.layers, 'object', 'what each class is made of (may be empty)');
  } finally { ctx.cleanup(); }
});

test('What changed (layered map): changes on 3 stages light only those, to read, with nothing to approve', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const db = ctx.item.db, part = 'email-helper', stagesOfPart = db.stages(part);
    assert.ok(stagesOfPart.length >= 3);
    const ids = stagesOfPart.slice(0, 3).map(stage => db.addChange({ workflow_id: part, stage_id: stage.id, summary: stage.name + ' now retries.', detail: { files: [db.steps(part, stage.id)[0].file], steps: [{ file: db.steps(part, stage.id)[0].file, symbol: db.steps(part, stage.id)[0].symbol, before: 'send once', after: 'send twice' }] } }));
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/changes', req: 1, part });
    const changes = ctx.posted.find(message => message.type === 'map/changes');
    assert.deepEqual([...new Set(changes.items.map(item => item.stage_id))].sort(), stagesOfPart.slice(0, 3).map(stage => stage.id).sort(), 'only the changed stages');
    assert.ok(changes.items.every(item => !item.partial && item.steps[0].after === 'send twice'), 'diffs for the first three');
    assert.equal(ctx.screen.state(ctx.item).pending, undefined, 'the full state has no shell counter');
    // Read only: no decision controls reach the controller.
    await ctx.send({ type: 'decide', part, id: ids[0], status: 'rejected', why: 'Retries hide real errors.' });
    assert.notEqual(db.change(ids[0]).status, 'rejected');
  } finally { ctx.cleanup(); }
});

test('map canvas layouts: a dragged frame survives a reload, old diagram boxes get a one-time notice, and Reset map layout clears the part', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const part = ctx.item.db.workflows()[0].id;
    // An old diagram's saved boxes.
    await ctx.send({ type: 'layout', key: 'pflow:' + part, id: 'n:a:0', x: 5, y: 5 });
    await ctx.send({ type: 'layout', key: 'map:' + part + ':overview', all: { ['stage:' + ctx.item.db.stages(part)[0].id]: { x: 400, y: 30.4 }, bogus: { x: 'no' } } });
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/system', req: 2, part });
    let system = ctx.posted.find(message => message.type === 'map/system');
    assert.deepEqual(system.layouts, { ['map:' + part + ':overview']: { ['stage:' + ctx.item.db.stages(part)[0].id]: { x: 400, y: 30 } } }, 'the drop is kept, rounded; junk is dropped; only this part\'s map keys travel');
    assert.equal(system.oldLayouts, true);
    await ctx.send({ type: 'mapLayoutNotice' });
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/system', req: 3, part });
    system = ctx.posted.find(message => message.type === 'map/system');
    assert.equal(system.oldLayouts, false, 'shown once'); assert.ok(!Object.keys(JSON.parse(ctx.item.db.meta('layouts'))).some(key => key.startsWith('pflow:')));
    ctx.item.workflowId = part;
    ctx.posted.length = 0;
    ctx.screen.resetMapLayout(ctx.entry);
    assert.deepEqual(ctx.posted.find(message => message.type === 'map/layoutReset'), { type: 'map/layoutReset', part });
    assert.ok(!Object.keys(JSON.parse(ctx.item.db.meta('layouts'))).some(key => key.startsWith('map:' + part + ':')));
  } finally { ctx.cleanup(); }
});

test('a note added from another process shows up in the open map within 2 seconds, without a reload', { skip, timeout: 60000 }, async () => {
  const ctx = await setup();
  const { openYamori } = require('../src/index.ts');
  let subscription, yamori;
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    ctx.posted.length = 0;
    await ctx.send({ type: 'ready' });
    const system = ctx.posted.filter(message => message.type === 'map/system').at(-1);
    const stage = system.stages[0];
    // The extension follows each open project's events and posts the panel again.
    yamori = await openYamori({ root: ctx.root, source: 'extension' });
    subscription = yamori.events.subscribe(event => ctx.screen.external(ctx.entry, event));
    ctx.posted.length = 0;
    const script = `const { openYamori } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'index.ts'))});
      openYamori({ root: ${JSON.stringify(ctx.root)}, source: 'mcp' }).then(y => {
        y.notes.add(${JSON.stringify(stage.id)}, 'Keep the cache under 64 MB.', { workflow: ${JSON.stringify(system.part)}, author: 'Codex' });
        console.log('added');
      }).catch(error => { console.error(error.stack); process.exit(1); });`;
    await new Promise((resolve, reject) => {
      const run = require('node:child_process').spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      run.stderr.on('data', chunk => { err += chunk; });
      run.on('close', status => status === 0 ? resolve() : reject(new Error(err.slice(0, 800))));
    });
    const landed = Date.now();
    while (!ctx.posted.some(message => message.type === 'map/invalidate') && Date.now() - landed < 5000) await new Promise(resolve => setTimeout(resolve, 20));
    const waited = Date.now() - landed;
    assert.ok(ctx.posted.some(message => message.type === 'map/invalidate' && message.rev > system.rev), 'the panel is told to ask again');
    assert.ok(waited < 2000, `the open map heard the note after ${waited} ms`);
    ctx.posted.length = 0;
    await ctx.send({ type: 'map/stage', req: 9, part: system.part, stage: stage.id });
    const reply = ctx.posted.find(message => message.type === 'map/stage');
    assert.match(reply.notes, /Keep the cache under 64 MB/);
  } finally { subscription?.dispose(); await yamori?.close(); ctx.cleanup(); }
});

test('background updates wait for quiet, a new save postpones them, they stop at the hourly cap, and say why', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 120, autoCallsPerHour: 1 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const file = path.join(ctx.root, 'agents', 'email', 'run.py'), uri = { scheme: 'file', fsPath: file };
    const refreshes = () => ctx.calls.filter(prompt => /Code behind one stage changed/.test(prompt)).length;
    const background = () => ctx.screen.state(ctx.item).changes.background;
    // A comment inside the function is not a code change: nothing to update.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('    for message', '    # one by one\n    for message'));
    await ctx.screen.saved(uri);
    await new Promise(resolve => setTimeout(resolve, 40)); await ctx.item.scheduler.running;
    assert.equal(background().waiting, false, 'a comment marks nothing');
    // A real change waits for quiet; a new save restarts the wait.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Reply to: "', '"Answer: "'));
    await ctx.screen.saved(uri);
    await new Promise(resolve => setTimeout(resolve, 80)); await ctx.item.scheduler.running;
    assert.equal(background().waiting, true);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Answer: "', '"Please answer: "'));
    await ctx.screen.saved(uri);
    await new Promise(resolve => setTimeout(resolve, 80)); await ctx.item.scheduler.running;
    assert.equal(refreshes(), 0, 'still being edited: no model call yet');
    await until(() => refreshes() >= 1, 'the background update ran'); await ctx.item.auto.running;
    const first = refreshes();
    assert.ok(first >= 1, 'quiet: updated in the background');
    assert.equal(ctx.screen.state(ctx.item).notice || '', '', 'a background run says nothing');
    // Over the hourly cap: marked, not updated, and the map knows why.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Please answer: "', '"Reply now: "'));
    await ctx.screen.saved(uri);
    await until(() => background().blocked === 'budget', 'the hourly cap is reached');
    assert.equal(refreshes(), first);
    assert.equal(background().blocked, 'budget');
    ctx.settings['stages.autoUpdate'] = false;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Reply now: "', '"Reply: "'));
    await ctx.screen.saved(uri);
    await until(() => background().blocked === 'off', 'background updates are off');
    assert.equal(background().blocked, 'off');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('a map update sends only the changed lines of a changed step, not the whole function', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const file = path.join(ctx.root, 'agents', 'email', 'run.py');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Reply to: "', '"Answer: "'));
    await ctx.screen.saved({ scheme: 'file', fsPath: file });
    await until(() => ctx.calls.some(item => /Code behind one stage changed/.test(item)), 'the map was updated'); await ctx.item.auto.running;
    const prompt = ctx.calls.find(item => /Code behind one stage changed/.test(item));
    assert.ok(prompt, 'the map was updated');
    const changed = JSON.parse(/CHANGED FILES \(sorted by path\): (.*)\n/.exec(prompt)[1]);
    const after = changed[0].steps.find(step => step.symbol === 'triage_loop').after;
    assert.equal(after.split('\n')[0], 'CHANGED LINES (- before, + now):');
    assert.deepEqual(after.split('\n').slice(1).map(line => line.replace(/\s+/g, ' ')), ['- answer = complete("Reply to: " + message)', '+ answer = complete("Answer: " + message)']);
    assert.doesNotMatch(prompt, /SOURCE EXCERPT/, 'no source excerpt for a step with a recorded baseline');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('a stage whose own code did not change is not re-marked when Update runs', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 20 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['stages.autoUpdate'] = false;
    // One file, two stages: reply() (Answer) really changes; fetch_unread() (Fetch mail) only gets a comment.
    const file = path.join(ctx.root, 'agents', 'email', 'inbox.py');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('print(message, answer)', 'print(message, answer, flush=True)').replace('    return ["hi"]', '    # the newest first\n    return ["hi"]'));
    await ctx.screen.saved({ scheme: 'file', fsPath: file });
    await new Promise(resolve => setTimeout(resolve, 60)); await ctx.item.scheduler.running;
    const before = ctx.calls.length;
    await ctx.send({ type: 'refresh' });
    const sent = ctx.calls.slice(before);
    assert.equal(sent.filter(prompt => /Several stages of one part changed/.test(prompt)).length, 0, 'Fetch mail was not re-marked and batched in');
    assert.equal(sent.filter(prompt => /Code behind one stage changed/.test(prompt)).length, 1, 'one call, for Answer');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('map/branches lists the branch checked out, and the map hears when you check out another (map/head), with no model call', { skip: skip || gitMissing }, async () => {
  const ctx = await setup();
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=Dev', '-c', 'commit.gpgsign=false', ...args], { cwd: ctx.root, encoding: 'utf8' });
    git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'Start');
    git('branch', 'feature/a');
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const calls = ctx.calls.length;
    await ctx.send({ type: 'map/branches', req: 3 });
    const list = ctx.posted.find(message => message.type === 'map/branches');
    assert.equal(list.current, 'main'); assert.equal(list.base, 'main');
    assert.deepEqual(list.refs.map(ref => ref.name).sort(), ['feature/a', 'main']);
    await new Promise(resolve => setTimeout(resolve, 100));
    git('checkout', '-q', 'feature/a');
    await until(() => ctx.posted.some(message => message.type === 'map/head' && message.branch === 'feature/a'), 'map/head after git checkout', budget(5000));
    assert.equal(ctx.calls.length, calls, 'no model call');
  } finally { ctx.cleanup(); }
});

// Waits for a condition (slow CI machines), failing after a few seconds.
async function until(check, label, ms = 5000) {
  for (const start = Date.now(); !(await check()); ) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting: ' + label);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('changed pseudocode is updated in the background: changed blocks only, quick model, open files first, within the daily cap', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 400 });
  const engine = require('../src/engine/engine.cjs');
  const realGenerate = engine.generate, written = [];
  engine.generate = async opts => {
    written.push({ model: opts.model, stale: opts.sourceRefresh.staleBlocks });
    const { previous, staleBlocks } = opts.sourceRefresh;
    return { ...previous, sections: previous.sections.map((section, index) => staleBlocks.includes(index) ? { ...section, pseudocode: 'Rewritten: ' + section.title } : section) };
  };
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    const saves = [];
    ctx.map.saveExplanation = async (entry, rel, view) => { saves.push(rel); entry.explanations = { ...entry.explanations, [rel]: { logic: { ...view, hash: 'new' } } }; };
    ctx.map.isOpen = (_entry, rel) => rel === 'agents/email/inbox.py';
    const file = rel => path.join(ctx.root, ...rel.split('/'));
    const stamp = (rel, sections) => { const text = fs.readFileSync(file(rel), 'utf8'); ctx.entry.explanations[rel] = { logic: { title: rel, summary: '', hash: require('../src/engine/engine.cjs').hash(text), sections: project.stampSections(text, sections) } }; };
    stamp('agents/email/run.py', [{ title: 'triage_loop', startLine: 5, endLine: 8, pseudocode: 'For each unread message: reply' }]);
    stamp('agents/email/inbox.py', [{ title: 'fetch_unread', startLine: 1, endLine: 2, pseudocode: 'Return the unread mail' }, { title: 'reply', startLine: 5, endLine: 6, pseudocode: 'Print the reply' }]);
    fs.writeFileSync(file('agents/email/run.py'), fs.readFileSync(file('agents/email/run.py'), 'utf8').replace('"Reply to: "', '"Answer: "'));
    fs.writeFileSync(file('agents/email/inbox.py'), fs.readFileSync(file('agents/email/inbox.py'), 'utf8').replace('print(message, answer)', 'print(message, answer, flush=True)'));
    await ctx.screen.saved({ scheme: 'file', fsPath: file('agents/email/run.py') });
    await ctx.screen.saved({ scheme: 'file', fsPath: file('agents/email/inbox.py') });
    await until(() => ctx.screen.state(ctx.item).changes.background.files.length === 2, 'both files queued');
    assert.deepEqual(ctx.screen.state(ctx.item).changes.background.files.sort(), ['agents/email/inbox.py', 'agents/email/run.py'], 'queued, not written yet');
    assert.equal(written.length, 0);
    await until(() => saves.length === 2 && !ctx.screen.state(ctx.item).changes.background.waiting, 'both files written'); await ctx.item.auto.running;
    assert.deepEqual(saves, ['agents/email/inbox.py', 'agents/email/run.py'], 'the open file first');
    assert.deepEqual(written.map(call => [call.model, call.stale]), [['cheap-model', [1]], ['cheap-model', [0]]], 'only reply() and triage_loop(), on the quick model');
    assert.equal(ctx.entry.explanations['agents/email/inbox.py'].logic.sections[0].pseudocode, 'Return the unread mail', 'fetch_unread kept');
    // The daily cap: one more change, no room left today.
    ctx.settings.aiCallsPerDay = 1;
    stamp('agents/email/run.py', [{ title: 'triage_loop', startLine: 5, endLine: 8, pseudocode: 'For each unread message: reply' }]);
    fs.writeFileSync(file('agents/email/run.py'), fs.readFileSync(file('agents/email/run.py'), 'utf8').replace('"Answer: "', '"Reply now: "'));
    await ctx.screen.saved({ scheme: 'file', fsPath: file('agents/email/run.py') });
    await until(() => ctx.screen.state(ctx.item).changes.background.blocked === 'budget', 'the daily cap is reached');
    const background = ctx.screen.state(ctx.item).changes.background;
    assert.deepEqual([background.blocked, background.limit], ['budget', 'day']);
    assert.equal(written.length, 2, 'nothing more today');
  } finally { engine.generate = realGenerate; Object.assign(timing, saved); ctx.cleanup(); }
});

test('background pseudocode: one failing file does not stop the others and gets one more try; the daily count survives a reload', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 400 });
  const engine = require('../src/engine/engine.cjs');
  const realGenerate = engine.generate, tried = [];
  engine.generate = async opts => {
    tried.push(opts.source.relPath);
    if (opts.source.relPath === 'agents/email/run.py') throw new Error('The CLI timed out.');
    const { previous, staleBlocks } = opts.sourceRefresh;
    return { ...previous, sections: previous.sections.map((section, index) => staleBlocks.includes(index) ? { ...section, pseudocode: 'Rewritten' } : section) };
  };
  const ctx = await setup();
  let again, closed = false;
  try {
    await ctx.send({ type: 'buildSystem' });
    const saves = [];
    ctx.map.saveExplanation = async (entry, rel, view) => { saves.push(rel); entry.explanations = { ...entry.explanations, [rel]: { logic: { ...view, hash: 'new' } } }; };
    ctx.map.isOpen = (_entry, rel) => rel === 'agents/email/run.py';
    const file = rel => path.join(ctx.root, ...rel.split('/'));
    const stamp = (rel, sections) => { const text = fs.readFileSync(file(rel), 'utf8'); ctx.entry.explanations[rel] = { logic: { title: rel, summary: '', hash: engine.hash(text), sections: project.stampSections(text, sections) } }; };
    stamp('agents/email/run.py', [{ title: 'triage_loop', startLine: 5, endLine: 8, pseudocode: 'For each unread message: reply' }]);
    stamp('agents/email/inbox.py', [{ title: 'fetch_unread', startLine: 1, endLine: 2, pseudocode: 'Return the unread mail' }, { title: 'reply', startLine: 5, endLine: 6, pseudocode: 'Print the reply' }]);
    fs.writeFileSync(file('agents/email/run.py'), fs.readFileSync(file('agents/email/run.py'), 'utf8').replace('"Reply to: "', '"Answer: "'));
    fs.writeFileSync(file('agents/email/inbox.py'), fs.readFileSync(file('agents/email/inbox.py'), 'utf8').replace('print(message, answer)', 'print(message, answer, flush=True)'));
    await ctx.screen.saved({ scheme: 'file', fsPath: file('agents/email/run.py') });
    await ctx.screen.saved({ scheme: 'file', fsPath: file('agents/email/inbox.py') });
    await until(() => saves.length === 1 && ctx.screen.state(ctx.item).changes.background.files.length === 1, 'the first run is done'); await ctx.item.auto.running?.catch(() => {});
    assert.deepEqual(saves, ['agents/email/inbox.py'], 'run.py (first: it is open) failed; inbox.py was still written');
    const background = ctx.screen.state(ctx.item).changes.background;
    assert.deepEqual(background.files, ['agents/email/run.py'], 'one more try later');
    assert.match(background.error, /run\.py: The CLI timed out/);
    await until(() => tried.filter(rel => rel === 'agents/email/run.py').length === 4 && !ctx.screen.state(ctx.item).changes.background.files.length, 'the retry is done'); await ctx.item.auto.running?.catch(() => {});
    assert.equal(tried.filter(rel => rel === 'agents/email/run.py').length, 4, 'tried twice (each: the quick model, then the main model), then left for Describe');
    assert.deepEqual(ctx.screen.state(ctx.item).changes.background.files, []);
    // The calls a failed try made are logged and spent from the budget.
    assert.equal(ctx.item.db.calls().filter(call => /^agents\/email\/run\.py · failed after 2 calls$/.test(call.note || '')).length, 2);
    // A reload (a new controller on the same project) still knows today's count.
    const today = ctx.screen.state(ctx.item).changes.background.today;
    assert.ok(today > 0);
    ctx.close(); closed = true;
    again = await setup({ root: ctx.root });
    assert.equal(again.screen.state(again.item).changes.background.today, today, 'the count was kept');
  } finally { engine.generate = realGenerate; Object.assign(timing, saved); if (!closed) ctx.close(); again?.close(); fs.rmSync(ctx.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('decision highlights come from the map\'s AI CLI, one call at a time: invented citations are rejected and the same evidence is reused', { skip }, async () => {
  const ctx = await setup();
  let hits = 0;
  const ask = ctx.map.requestStructured;
  ctx.map.requestStructured = async options => {
    if (!/Edit the existing decisions/.test(options.prompt)) return ask(options);
    const candidates = JSON.parse(options.prompt.split('\n\n').at(-1));
    const row = candidates.find(c => c.facts.some(([, fact]) => fact.includes('Replies even when')));
    hits++;
    const pick = { title: 'An empty answer', explanation: 'The app still sends a reply if the answer is empty.', citations: hits === 1 ? ['unknown source'] : [row.facts[0][0]] };
    return { raw: JSON.stringify({ picks: [pick, pick] }), usage: { input: 10, output: 10 } };
  };
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.layered'] = true;
    const request = { type: 'map/pathHighlights', part: 'email-helper', stage: 'answer', rev: ctx.item.db.rev() };
    await ctx.send(request);
    assert.ok(ctx.posted.at(-1).error, 'rejects invented evidence keys');
    await ctx.send(request);
    const result = ctx.posted.at(-1);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.picks.map(p => p.title), ['An empty answer']);
    await ctx.send(request);
    assert.deepEqual(ctx.posted.at(-1).picks, result.picks, 'the same evidence: from the cache');
    assert.equal(hits, 2);
    // Not in an untrusted folder.
    ctx.api.workspace.isTrusted = false;
    ctx.item.db.setMeta('pathHighlights:' + JSON.stringify(['email-helper', 'answer']), null);
    await ctx.send(request);
    assert.match(ctx.posted.at(-1).error, /trust/i);
    assert.equal(hits, 2);
  } finally {
    ctx.cleanup();
  }
});

test('map/asset reads one project file for the reader, refuses others, and opens it on request; parts carry the wiring', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    fs.mkdirSync(path.join(ctx.root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(ctx.root, 'docs', 'guide.md'), '# Guide\n\nRead me.\n');
    fs.writeFileSync(path.join(ctx.root, 'docs', 'logo.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const last = () => ctx.posted.findLast(message => message.type === 'map/asset');
    await ctx.send({ type: 'map/asset', req: 61, file: 'docs/guide.md' });
    assert.deepEqual([last().req, last().status, last().text, last().truncated], [61, 'found', '# Guide\n\nRead me.\n', false]);
    await ctx.send({ type: 'map/asset', req: 62, file: 'docs/logo.bin' });
    assert.equal(last().status, 'binary', 'not text: the editor opens it');
    // Notes on a change are prose for people; what else starts with a dot is said to be hidden, never read.
    for (const [file, text] of [['.changeset/new.md', 'What is new.\n'], ['.changeset/config.json', '{}'], ['.changeset/.env.md', 'KEY=1'], ['.env', 'KEY=1'], ['.yamori/a.md', 'x'], ['docs/.changeset/a.md', 'x'], ['.changeset/deep/a.md', 'x']]) {
      fs.mkdirSync(path.dirname(path.join(ctx.root, file)), { recursive: true });
      fs.writeFileSync(path.join(ctx.root, file), text);
    }
    fs.symlinkSync('../.env', path.join(ctx.root, '.changeset', 'link.md'));
    await ctx.send({ type: 'map/asset', req: 63, file: '.changeset/new.md' });
    assert.deepEqual([last().req, last().status, last().text], [63, 'found', 'What is new.\n']);
    for (const [status, file] of [['missing', '../outside.md'], ['missing', '.changeset/../../outside.md'], ['missing', 'docs/missing.md'], ['missing', '.changeset/missing.md'],
      ...['.git/config', '.env', '.yamori/a.md', 'node_modules/x/README.md', '.changeset/config.json', '.changeset/.env.md', '.changeset/deep/a.md', 'docs/.changeset/a.md', '.changeset/link.md'].map(file => ['hidden', file])]) {
      await ctx.send({ type: 'map/asset', req: 64, file });
      assert.deepEqual([last().file, last().status, last().text], [file, status, undefined], file);
    }
    let opened;
    ctx.map.openReferenceAsset = async (_entry, file) => { opened = file; };
    await ctx.send({ type: 'map/asset', req: 67, file: 'docs/guide.md', open: true });
    assert.deepEqual([last().status, opened], ['opened', 'docs/guide.md']);
    // The person's own editor may show a hidden one, never git's own files or one outside the project.
    await ctx.send({ type: 'map/asset', req: 67, file: '.env', open: true });
    assert.deepEqual([last().status, last().text, opened], ['opened', undefined, '.env']);
    for (const file of ['.git/config', '../outside.md']) {
      await ctx.send({ type: 'map/asset', req: 67, file, open: true });
      assert.ok(['hidden', 'missing'].includes(last().status) && opened === '.env', file);
    }
    // The parts layer carries the static links, and the wiring is kept for the next request.
    await ctx.send({ type: 'map/parts', req: 68 });
    const parts = ctx.posted.findLast(message => message.type === 'map/parts');
    assert.ok(Array.isArray(parts.wired));
    assert.ok(JSON.parse(ctx.item.db.meta('wiring')).hash, 'kept in the map\'s meta');
  } finally { ctx.cleanup(); }
});

test('map/flow answers a search with a path across parts, or nothing when nothing matches', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const part = ctx.item.db.workflows()[0].id;
    const step = ctx.item.db.steps(part).find(row => row.what) || ctx.item.db.steps(part)[0];
    const q = String(step.what || step.symbol).split(/\s+/).slice(0, 3).join(' ');
    await ctx.send({ type: 'map/flow', req: 71, q });
    const last = () => ctx.posted.findLast(message => message.type === 'map/flow');
    assert.equal(last().req, 71);
    assert.equal(last().q, q);
    assert.ok(last().flow?.hops?.some(hop => hop.role === 'here' && hop.part === part), JSON.stringify(last().flow?.hops));
    await ctx.send({ type: 'map/flow', req: 72, q: 'zebra quartz' });
    assert.deepEqual([last().req, last().flow], [72, undefined]);
  } finally { ctx.cleanup(); }
});

test('map/models lists every AI call by part from the saved wiring, with the model setting it reads; no model is asked', { skip }, async () => {
  // The fixture's shared helper, pointed at a model API: the agents calling it ask a model.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-models-'));
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.writeFileSync(path.join(root, 'shared', 'prompts.py'), 'SYSTEM_PROMPT = """You answer one email for a small team. Be polite and brief: two sentences at most.\nNever promise a refund. Never share another customer details. Sign with the team name, never your own. When the email is angry, thank them first and say what happens next."""\n');
  fs.writeFileSync(path.join(root, 'shared', 'llm.py'), 'import httpx\n\nfrom shared.prompts import SYSTEM_PROMPT\n\n\ndef complete(prompt):\n    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": settings.llm.model, "messages": [{"role": "system", "content": SYSTEM_PROMPT}, prompt]}).json()\n');
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ llm: { model: 'openai/gpt-5.2' } }));
  const ctx = await setup({ root });
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const calls = ctx.calls.length;
    await ctx.send({ type: 'map/models', req: 91 });
    const reply = ctx.posted.findLast(message => message.type === 'map/models');
    assert.equal(reply.req, 91);
    assert.equal(ctx.calls.length, calls, 'no model asked');
    assert.deepEqual(reply.ml, []);
    const parts = new Set(ctx.item.db.workflows().map(workflow => workflow.name));
    assert.ok(reply.ai.length >= 2, JSON.stringify(reply.ai.map(entry => entry.symbol)));
    for (const entry of reply.ai) {
      assert.ok(parts.has(entry.partName) || entry.partName === 'Shared code', entry.partName);
      assert.equal(typeof entry.id, 'string');
    }
    assert.ok(reply.ai.some(entry => /agents\/(email|sales)\//.test(entry.file)), 'the agents that call the helper');
    // Asked again with the copy the page holds: unchanged, only its tag comes back.
    assert.equal(typeof reply.tag, 'string');
    await ctx.send({ type: 'map/models', req: 94, have: reply.tag });
    assert.deepEqual(ctx.posted.findLast(message => message.type === 'map/models'), { type: 'map/models', req: 94, rev: reply.rev, tag: reply.tag, same: true });
    await ctx.send({ type: 'map/models', req: 95, have: 'an older copy' });
    assert.deepEqual(ctx.posted.findLast(message => message.type === 'map/models').ai, reply.ai, 'another copy held: the whole list');
    // A call's card: what it sends as text, read from the file now; a model id not found says so.
    const email = reply.ai.find(entry => entry.file.startsWith('agents/email/'));
    await ctx.send({ type: 'map/aiCall', req: 92, id: email.id });
    const card = ctx.posted.findLast(message => message.type === 'map/aiCall');
    assert.equal(card.req, 92);
    assert.equal(card.card.id, email.id);
    assert.ok(Array.isArray(card.card.pieceList) && Array.isArray(card.card.lastPrompts));
    assert.match(card.card.pieceList.map(piece => piece.text).join('\n'), /You answer one email for a small team\./, 'the helper\'s prompt, as text');
    await ctx.send({ type: 'map/mlModel', req: 93, id: 'nope' });
    assert.deepEqual(ctx.posted.findLast(message => message.type === 'map/mlModel'), { type: 'map/mlModel', req: 93, id: 'nope', rev: ctx.item.db.rev(), missing: true });
    assert.equal(ctx.calls.length, calls, 'still no model asked');
    // Its summary: asked once of the cheap model, only real lines kept; then sent with the card.
    await ctx.send({ type: 'map/aiSummary', req: 94, id: email.id });
    const summary = ctx.posted.findLast(message => message.type === 'map/aiSummary');
    assert.deepEqual([summary.req, summary.status, summary.points.map(point => point.text)], [94, 'written', ['It answers each email politely, in two sentences.']]);
    assert.equal(ctx.calls.filter(prompt => /You read what one AI call/.test(prompt)).length, 1);
    await ctx.send({ type: 'map/aiSummary', req: 95, id: email.id });
    assert.equal(ctx.calls.filter(prompt => /You read what one AI call/.test(prompt)).length, 1, 'the same instructions are not asked twice');
    await ctx.send({ type: 'map/aiCall', req: 96, id: email.id });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/aiCall').card.summary[0].text, 'It answers each email politely, in two sentences.');
    // Not in an untrusted folder; a call that is not there has nothing to sum up.
    const sales = reply.ai.find(entry => entry.file.startsWith('agents/sales/'));
    ctx.api.workspace.isTrusted = false;
    await ctx.send({ type: 'map/aiSummary', req: 97, id: sales.id });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/aiSummary').status, 'untrusted');
    await ctx.send({ type: 'map/aiSummary', req: 98, id: 'nope' });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/aiSummary').status, 'none');
    // Wording calls go one at a time: two summaries asked at once start one AI CLI, then the other.
    ctx.api.workspace.isTrusted = true;
    ctx.live.most = 0;
    const asking = ctx.calls.length;
    await Promise.all([ctx.send({ type: 'map/aiSummary', req: 198, id: sales.id }), ctx.send({ type: 'map/aiSummary', req: 199, id: sales.id })]);
    assert.equal(ctx.calls.length - asking, 2, 'both asked (neither was cached yet)');
    assert.equal(ctx.live.most, 1, 'never two wording calls at once');
    // A step's pseudocode in short: asked once of the cheap model from its own lines, only points on
    // them kept; not asked in an untrusted folder.
    ctx.api.workspace.isTrusted = true;
    const part = ctx.item.db.workflows()[0].id, stage = ctx.item.db.stages(part)[0].id, step = ctx.item.db.steps(part, stage)[0];
    await ctx.send({ type: 'map/plain', req: 99, part, stage, position: step.position });
    const plain = ctx.posted.findLast(message => message.type === 'map/plain');
    assert.deepEqual([plain.req, plain.status, plain.lines.map(line => [line.depth, line.text])], [99, 'written', [[0, 'RETURN what it made']]]);
    assert.ok(plain.code.lines.length && plain.code.start === plain.lines[0].from, 'the function\'s code comes with it');
    await ctx.send({ type: 'map/plain', req: 100, part, stage, position: step.position });
    assert.equal(ctx.calls.filter(prompt => /Write pseudocode in plain words/.test(prompt)).length, 1, 'the same code is not asked about twice');
    await ctx.send({ type: 'map/plain', req: 101, part, stage, position: 9999 });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/plain').status, 'missing');
    // Where it sits, from the calls alone: no model asked.
    const asked = ctx.calls.length;
    await ctx.send({ type: 'map/where', req: 102, part, stage, position: step.position });
    const sits = ctx.posted.findLast(message => message.type === 'map/where');
    assert.equal(sits.status, 'found');
    assert.ok(Array.isArray(sits.where.entries) && Array.isArray(sits.where.paths) && Array.isArray(sits.where.callers));
    assert.equal(ctx.calls.length, asked, 'no model asked');
    await ctx.send({ type: 'map/where', req: 103, part, stage, position: 9999 });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/where').status, 'missing');
  } finally { ctx.cleanup(); }
});

test('the wiring keeps up with changing code: the last copy answers at once, a new one is made in the background, and the page is told when it lands', { skip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-keepup-'));
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.writeFileSync(path.join(root, 'shared', 'llm.py'), 'import httpx\n\n\ndef complete(prompt):\n    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": "openai/gpt-5.2", "messages": [prompt]}).json()\n');
  const ctx = await setup({ root });
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const models = () => ctx.posted.findLast(message => message.type === 'map/models');
    const files = () => models().ai.map(entry => entry.file).sort();
    const calls = ctx.calls.length;
    await ctx.send({ type: 'map/models', req: 61 });
    assert.deepEqual(files(), ['agents/email/run.py', 'agents/sales/pipeline.py'], 'the first copy is waited for');
    // The lead scorer stops asking AI (as a save's rescan would tell the map).
    fs.writeFileSync(path.join(root, 'agents', 'sales', 'pipeline.py'), 'from agents.sales.crm import load_leads, save_score\n\n\ndef score_leads():\n    for lead in load_leads():\n        save_score(lead, len(lead))\n');
    ctx.entry.graph.files['agents/sales/pipeline.py'].hash = 'edited';
    const told = () => ctx.posted.filter(message => message.type === 'map/wiring').length;
    const before = told();
    await ctx.send({ type: 'map/models', req: 62 });
    assert.equal(models().req, 62);
    assert.deepEqual(files(), ['agents/email/run.py', 'agents/sales/pipeline.py'], 'the last copy answers at once while the new one is made');
    await until(() => told() > before, 'the page is told when the new copy lands');
    await ctx.send({ type: 'map/models', req: 63 });
    assert.deepEqual(files(), ['agents/email/run.py'], 'then the new copy answers');
    assert.equal(ctx.calls.length, calls, 'no model asked');
  } finally { ctx.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('map/process follows an AI call through the code with no model; its account is asked once, then comes with it, never when untrusted', { skip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-process-'));
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.writeFileSync(path.join(root, 'shared', 'llm.py'), 'import httpx\n\n\ndef complete(prompt):\n    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": "openai/gpt-5.2", "messages": [prompt]}).json()\n');
  const checks = word => `        if len(${word}) > 2000:\n            raise ValueError("Too long to answer")\n`;
  fs.writeFileSync(path.join(root, 'agents', 'email', 'run.py'), 'from shared.llm import complete\nfrom agents.email.inbox import fetch_unread, reply\n\n\ndef triage_loop():\n    for message in fetch_unread():\n' + checks('message') + '        answer = complete("Reply to: " + message)\n        if not answer:\n            raise ValueError("No answer came back")\n        reply(message, answer)\n\n\nif __name__ == "__main__":\n    triage_loop()\n');
  fs.writeFileSync(path.join(root, 'agents', 'sales', 'pipeline.py'), 'from shared.llm import complete\nfrom agents.sales.crm import load_leads, save_score\n\n\ndef score_leads():\n    for lead in load_leads():\n' + checks('lead') + '        score = complete("Score: " + lead)\n        if not score:\n            raise ValueError("No score came back")\n        save_score(lead, score)\n\n\nif __name__ == "__main__":\n    score_leads()\n');
  const ctx = await setup({ root });
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    await ctx.send({ type: 'map/models', req: 81 });
    const models = ctx.posted.findLast(message => message.type === 'map/models');
    const email = models.ai.find(entry => entry.file === 'agents/email/run.py');
    const sales = models.ai.find(entry => entry.file === 'agents/sales/pipeline.py');
    assert.ok(email && sales, JSON.stringify(models.ai.map(entry => entry.file)));
    const asked = () => ctx.calls.filter(prompt => /You read the outline of one process/.test(prompt)).length;
    const calls = ctx.calls.length;
    await ctx.send({ type: 'map/process', req: 82, id: email.id });
    const found = ctx.posted.findLast(message => message.type === 'map/process');
    assert.equal(found.req, 82);
    assert.equal(found.process.symbol, 'triage_loop');
    assert.deepEqual(found.process.steps.map(step => step.kind), ['rule', 'ai', 'rule'], 'its check, its AI call, the check on the answer, in order');
    assert.match(found.process.steps[0].text, /Too long to answer/);
    assert.equal(found.story, undefined);
    assert.equal(ctx.calls.length, calls, 'no model asked to follow it');
    // Its account: asked once of the cheap model, sentences about no line dropped; then it comes with the process.
    await ctx.send({ type: 'map/processStory', req: 83, id: email.id });
    const story = ctx.posted.findLast(message => message.type === 'map/processStory');
    assert.equal(story.status, 'written');
    assert.deepEqual(story.story.story.map(sentence => sentence.text), ['It answers each unread email and keeps the last reply.']);
    assert.deepEqual(story.story.names, {}, 'words only for the functions it was asked to name');
    await ctx.send({ type: 'map/processStory', req: 84, id: email.id });
    assert.equal(asked(), 1, 'the same process is not asked twice');
    await ctx.send({ type: 'map/process', req: 85, id: email.id });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/process').story.story[0].text, 'It answers each unread email and keeps the last reply.');
    // Not in an untrusted folder; nothing to follow, nothing to tell.
    ctx.api.workspace.isTrusted = false;
    await ctx.send({ type: 'map/processStory', req: 86, id: sales.id });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/processStory').status, 'untrusted');
    assert.equal(asked(), 1);
    await ctx.send({ type: 'map/processStory', req: 87, id: 'nope' });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/processStory').status, 'none');
    await ctx.send({ type: 'map/process', req: 88, id: 'nope' });
    assert.equal(ctx.posted.findLast(message => message.type === 'map/process').missing, true);
  } finally { ctx.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('processes are named once in the background; a search lists them; an account is asked once, never when untrusted', { skip }, async () => {
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const last = type => ctx.posted.findLast(message => message.type === type);
    await ctx.send({ type: 'map/parts', req: 80 });
    for (let wait = 0; wait < 200 && !ctx.item.processes?.list; wait++) await new Promise(resolve => setTimeout(resolve, 10));
    const named = ctx.calls.filter(prompt => /Name the processes/.test(prompt)).length;
    assert.equal(named, 1, 'one call names the processes');
    await ctx.send({ type: 'map/flow', req: 81, q: 'email replies' });
    const found = last('map/flow').processes;
    assert.deepEqual(found?.map(item => [item.name, item.stops]), [['Answer email', 2]]);
    await ctx.send({ type: 'map/flow', req: 82, q: 'email replies', process: found[0].id });
    const drawn = last('map/flow').flow;
    assert.deepEqual([drawn.process.name, drawn.story, drawn.hops.map(hop => hop.stageName)], ['Answer email', 'The web server starts the email helper, which asks AI for each reply.', ['Pick helper', 'Answer']]);
    await ctx.send({ type: 'map/parts', req: 83 });
    assert.equal(ctx.calls.filter(prompt => /Name the processes/.test(prompt)).length, 1, 'the same map is not named again');
    // A path's account: asked when opened, kept, and given with the path next time.
    await ctx.send({ type: 'map/flowStory', req: 84, q: 'answer unread email' });
    assert.deepEqual([last('map/flowStory').req, last('map/flowStory').status, last('map/flowStory').story], [84, 'written', 'The email helper answers each unread email [1].']);
    await ctx.send({ type: 'map/flowStory', req: 85, q: 'answer unread email' });
    assert.equal(ctx.calls.filter(prompt => /Write a short account/.test(prompt)).length, 1, 'asked once');
    await ctx.send({ type: 'map/flow', req: 86, q: 'answer unread email' });
    assert.equal(last('map/flow').flow.story, 'The email helper answers each unread email [1].');
    // Not trusted: no model call, said so.
    ctx.api.workspace.isTrusted = false;
    await ctx.send({ type: 'map/flowStory', req: 87, q: 'read inbox' });
    assert.deepEqual([last('map/flowStory').status, last('map/flowStory').story], ['untrusted', undefined]);
    assert.equal(ctx.calls.filter(prompt => /Write a short account/.test(prompt)).length, 1);
  } finally { ctx.cleanup(); }
});

test('trust marks with no model: a save stamps the changed mapped file; once the map reads that version the mark settles', { skip }, async () => {
  const saved = { ...timing };
  Object.assign(timing, { delay: 10, idle: 30, autoQuiet: 60_000 });
  const ctx = await setup();
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const shell = () => ctx.posted.filter(message => message.type === 'map/shell').at(-1)?.state;
    const file = 'agents/email/run.py', full = path.join(ctx.root, ...file.split('/'));
    const original = fs.readFileSync(full, 'utf8');
    fs.writeFileSync(full, original.replace('        reply(message, answer)\n', '        reply(message, answer)\n        reply(message, answer)\n'));
    await ctx.screen.saved({ scheme: 'file', fsPath: full });
    await until(() => shell()?.trust?.files?.[file], 'the changed file is stamped');
    assert.ok(Object.values(shell().trust.stages).some(stage => stage.trust !== 'fresh' && stage.changedAt), 'its stage says when it changed');
    // The file back as the map read it: the mark settles on the next save.
    fs.writeFileSync(full, original);
    await ctx.screen.saved({ scheme: 'file', fsPath: full });
    await until(() => shell()?.trust && !shell().trust.files[file], 'settled once the file is as mapped again');
  } finally { Object.assign(timing, saved); ctx.cleanup(); }
});

test('an AI call a box hands to a pool gets a box of its own once the map has found it, with no model', { skip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-boxai-'));
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.writeFileSync(path.join(root, 'shared', 'llm.py'), 'import httpx\n\n\ndef complete(prompt):\n    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": "openai/gpt-5.2", "messages": [prompt]}).json()\n');
  const ctx = await setup({ root });
  try {
    await ctx.send({ type: 'buildSystem' });
    ctx.settings['map.bins'] = true;
    const db = ctx.item.db;
    const boxes = symbol => db.workflows().flatMap(part => db.steps(part.id).filter(step => step.symbol === symbol).map(step => ({ part: part.id, ...step })));
    // After the map was made: the email loop hands each message to a new AI call, in a pool.
    fs.writeFileSync(path.join(root, 'agents', 'email', 'drafts.py'), 'from shared.llm import complete\n\n\ndef draft_answer(message):\n    """Ask the model for a polite reply."""\n    prompt = "Reply politely to: " + message\n    return complete(prompt)\n');
    fs.writeFileSync(path.join(root, 'agents', 'email', 'run.py'), 'from concurrent.futures import ThreadPoolExecutor\nfrom agents.email.drafts import draft_answer\nfrom agents.email.inbox import fetch_unread, reply\n\n\ndef triage_loop():\n    with ThreadPoolExecutor() as pool:\n        for message in fetch_unread():\n            reply(message, pool.submit(draft_answer, message).result())\n');
    ctx.entry.graph = await project.scanFolder(root, undefined, new project.Indexer());
    assert.equal(boxes('draft_answer').length, 0);
    const calls = ctx.calls.length;
    await ctx.send({ type: 'map/models', req: 71 });
    await until(() => boxes('draft_answer').length, 'the new AI call gets a box');
    const [box] = boxes('draft_answer');
    assert.equal(boxes('draft_answer').length, 1, 'one box');
    assert.ok(db.steps(box.part, box.stage_id).some(step => step.symbol === 'triage_loop'), 'in the stage of the box that hands it over');
    assert.equal(box.parent, 'agents/email/run.py#triage_loop');
    assert.equal(box.what, 'Ask the model for a polite reply');
    assert.equal(ctx.calls.length, calls, 'no model asked');
  } finally { ctx.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
});
