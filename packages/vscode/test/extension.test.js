'use strict';
// A fake CLI written as a Node script: on Windows it needs a .cjs name, which Yamori runs
// with Node (engine cliLaunch), as it would a real CLI's .cmd shim.
const cliName = name => name + (process.platform === 'win32' ? '.cjs' : '');
const storageHome = require('./helpers/storage-home');
const { budget } = require('./helpers/timing');
require('../../core/test/helpers/user-dir.cjs');
// Sandboxed extension code resolves its own requires from src/, as it does when installed.
const srcRequire = require('node:module').createRequire(require('node:path').join(__dirname, '..', 'src', 'extension.js'));
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { LEVELS, SCHEMA, cacheKey, promptFor, parseResult, generate, runProcess, schemaFor, lowerView, partialView, streamCodex, editPrompt, revisionPrompt, listModels, listEfforts, findCLI, cliLaunch } = require('yamori/internal/engine/engine.cjs');
// Tests never start a real CLI: choosing the quick-job model is stubbed for the
// extension; the real chooser is tested against a fixture Codex below.
const realFastModel = require('yamori/internal/engine/engine.cjs').fastModel;
// Tests never ask the real CLIs whether they are signed in; a test can set
// testStatus[provider] to simulate a missing or signed-out AI.
const realProviderStatus = require('yamori/internal/engine/engine.cjs').providerStatus, testStatus = {};
require('yamori/internal/engine/engine.cjs').providerStatus = async provider => testStatus[provider] || { provider, installed: true, signedIn: true, ready: true, source: 'Command line', account: 'reader@example.com · pro plan', path: '/usr/local/bin/' + provider };
require('yamori/internal/engine/engine.cjs').fastModel = async provider => provider === 'claude' ? { model: 'haiku', effort: 'low' } : { model: 'fast-test', effort: 'low' };
const source = { uri: 'file:///example.py', name: 'example.py', language: 'python', startLine: 10, text: 'x = 1\nprint(x)' };
const valid = { title: 'Print a number', summary: 'Sets and prints a number.', sections: [{ title: 'Print', startLine: 10, endLine: 11, pseudocode: 'Set x to 1\nPrint x' }] };
const statusItem = () => ({ show() { this.visible = true; }, hide() { this.visible = false; }, dispose() { this.disposed = true; } });

test('all levels use original selection line numbers and distinct instructions', () => {
  for (const level of Object.keys(LEVELS)) {
    const prompt = promptFor(source, level);
    assert.match(prompt, /10: x = 1\n11: print\(x\)/);
    assert.ok(prompt.includes(LEVELS[level].instruction));
    assert.match(prompt, /untrusted data/);
  }
  assert.throws(() => promptFor(source, 'bogus'));
});
test('cache invalidates for source, location, level, provider and model changes', () => {
  const key = cacheKey(source, 'logic', 'codex');
  for (const changed of [{ ...source, text: 'x = 2' }, { ...source, startLine: 20 }, { ...source, uri: 'file:///other.py' }]) assert.notEqual(cacheKey(changed, 'logic', 'codex'), key);
  assert.notEqual(cacheKey(source, 'overview', 'codex'), key);
  assert.notEqual(cacheKey(source, 'logic', 'claude'), key);
  assert.notEqual(cacheKey(source, 'logic', 'claude', 'a'), cacheKey(source, 'logic', 'claude', 'b'));
  assert.equal(cacheKey({ ...source }, 'logic', 'codex'), key);
});
test('accepts structured output and fenced JSON', () => {
  assert.deepEqual(parseResult(JSON.stringify(valid), source), valid);
  assert.deepEqual(parseResult('```json\n' + JSON.stringify(valid) + '\n```', source), valid);
});
test('rejects truncated JSON, empty output and invented source ranges', () => {
  for (const raw of ['{', '{}', '{"sections":[]}']) assert.throws(() => parseResult(raw, source));
  for (const section of [{ startLine: 1 }, { endLine: 500 }, { startLine: 11, endLine: 10 }, { pseudocode: '' }, { endLine: 10.5 }]) {
    assert.throws(() => parseResult(JSON.stringify({ ...valid, sections: [{ ...valid.sections[0], ...section }] }), source));
  }
});
test('process input travels over stdin without shell interpretation', async () => {
  const input = '$(touch /tmp/should-not-exist); `echo unsafe`';
  const output = await runProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], input);
  assert.equal(output, input);
});

function windowsFixture(files = {}) {
  const paths = require('node:path').win32, entries = new Map(Object.entries(files).map(([key, value]) => [paths.normalize(key).toLowerCase(), value]));
  const get = key => { const value = entries.get(paths.normalize(key).toLowerCase()); if (value === undefined) throw new Error('ENOENT'); return value; };
  return { platform: 'win32', home: 'C:\\Users\\A Person', env: { Path: '"C:\\Tool Folder";C:\\Other', APPDATA: 'C:\\Users\\A Person\\AppData\\Roaming' }, fs: {
    stat: async key => ({ isFile: () => get(key) !== 'directory' }), access: async key => { get(key); }, readFile: async key => get(key)
  } };
}
test('Windows discovery handles native installs, quoted PATH folders and configured executables', async () => {
  const native = 'C:\\Users\\A Person\\.local\\bin\\claude.exe';
  assert.equal(await findCLI('claude', '', windowsFixture({ [native]: '' })), native);
  assert.equal(await findCLI('claude', '', windowsFixture({ 'C:\\Tool Folder\\claude.exe': '' })), 'C:\\Tool Folder\\claude.exe');
  assert.equal(await findCLI('claude', '"D:\\Custom Folder\\claude.exe"', windowsFixture({ 'D:\\Custom Folder\\claude.exe': '' })), 'D:\\Custom Folder\\claude.exe');
  await assert.rejects(findCLI('claude', '', windowsFixture({ [native]: 'directory' })), /Use Set up AI to install it/);
});
test('Windows npm launchers resolve only expected package entry points without a shell', async () => {
  const root = 'C:\\Users\\A Person\\AppData\\Roaming\\npm';
  for (const provider of ['claude', 'codex']) {
    const pkg = provider === 'claude' ? '@anthropic-ai\\claude-code' : '@openai\\codex';
    const packageName = pkg.replace('\\', '/'), entry = root + '\\node_modules\\' + pkg + '\\cli.js';
    for (const ext of ['cmd', 'ps1', 'bat']) {
      const files = { [root + '\\' + provider + '.' + ext]: '', [root + '\\node_modules\\' + pkg + '\\package.json']: JSON.stringify({ name: packageName, bin: { [provider]: 'cli.js' } }), [entry]: '' };
      assert.equal(await findCLI(provider, '', windowsFixture(files)), entry);
      files[root + '\\node_modules\\' + pkg + '\\package.json'] = JSON.stringify({ name: packageName, bin: '../../outside.js' });
      await assert.rejects(findCLI(provider, '', windowsFixture(files)), /could not resolve/);
      files[root + '\\node_modules\\' + pkg + '\\package.json'] = JSON.stringify({ name: 'foreign-package', bin: 'cli.js' });
      await assert.rejects(findCLI(provider, '', windowsFixture(files)), /could not resolve/);
    }
  }
});
test('npm JavaScript CLI runs with literal arguments and stdin through the Node runtime', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-js-launch-'));
  try {
    const binary = path.join(dir, 'cli with spaces.js'), args = ['--model', 'a & b | c', '{"x":"$HOME `echo hi`"}'];
    await fs.writeFile(binary, 'let text="";process.stdin.on("data",c=>text+=c);process.stdin.on("end",()=>console.log(JSON.stringify({args:process.argv.slice(2),text,node:process.env.ELECTRON_RUN_AS_NODE})));');
    const launch = cliLaunch(binary, args, { TEST: 'keep' });
    assert.equal(launch.command, process.execPath); assert.equal(launch.env.TEST, 'keep');
    const output = JSON.parse(await runProcess(binary, args, 'literal $(echo source)'));
    assert.deepEqual(output, { args, text: 'literal $(echo source)', node: '1' });
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
test('Claude safe mode preserves auth setup, uses default effort, and parses a final event without newline', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-claude-safe-'));
  try {
    for (const safe of [true, false]) {
      const binary = path.join(dir, safe ? 'modern.js' : 'legacy.js');
      await fs.writeFile(binary, 'const a=process.argv.slice(2);if(a.includes("--help")){console.log(' + JSON.stringify(safe ? '--safe-mode' : '--setting-sources') + ');process.exit(0)};' +
        'if(a.includes("--safe-mode")!==' + safe + '||a.includes("--setting-sources")===' + safe + '||a.includes("--effort")||a[a.indexOf("--tools")+1]!=="")process.exit(3);' +
        'process.stdin.resume();process.stdin.on("end",()=>{console.log(JSON.stringify({type:"system",subtype:"init",model:"test"}));process.stdout.write(' + JSON.stringify(JSON.stringify({ type: 'result', structured_output: { ...valid, views: { overview: valid } } })) + ')});');
      const result = await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, onProgress() {} });
      assert.equal(result.title, valid.title); assert.equal(result.requestedEffort, null);
    }
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
test('setup terminals: sign-in runs the CLI itself, installs are visible and wait on failure', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), terminals = [];
  const api = { workspace: { getConfiguration: () => ({ get: () => '' }) }, Uri: { parse: value => value },
    window: { createTerminal(options) { const t = { options, show() { t.visible = true; }, dispose() {} }; terminals.push(t); return t; } } };
  const stub = { exports: {} };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process });
  const { setupTerminal } = stub.exports, context = { subscriptions: [] }, native = 'C:\\Users\\A Person\\.local\\bin\\claude.exe';
  setupTerminal(context, api, 'claude', 'signIn', native, windowsFixture());
  assert.equal(terminals[0].options.shellPath, native); assert.deepEqual([...terminals[0].options.shellArgs], ['auth', 'login']); assert.equal(terminals[0].visible, true);
  setupTerminal(context, api, 'codex', 'signIn', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex', { platform: 'darwin', home: '/u', env: {} });
  assert.deepEqual([...terminals[1].options.shellArgs], ['login']); assert.equal(terminals[1].options.name, 'Yamori · ChatGPT sign-in');
  setupTerminal(context, api, 'claude', 'install', undefined, windowsFixture());
  const win = terminals.at(-1); assert.equal(win.options.shellPath, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.match(win.options.shellArgs.at(-1), /irm https:\/\/claude.ai\/install.ps1 \| iex/); assert.match(win.options.shellArgs.at(-1), /& \$claudeExe auth login/);
  setupTerminal(context, api, 'claude', 'install', undefined, { platform: 'darwin', home: '/missing', env: {} });
  assert.equal(terminals.at(-1).options.shellPath, '/bin/bash'); assert.match(terminals.at(-1).options.shellArgs.at(-1), /"\$HOME\/\.local\/bin\/claude" auth login/);
  assert.match(terminals.at(-1).options.shellArgs.at(-1), /\|\| \{ echo; echo "Yamori: setup did not finish/, 'a failed install stays open');
  setupTerminal(context, api, 'codex', 'install', undefined, { platform: 'darwin', home: '/u', env: { SHELL: '/bin/zsh' } });
  const codex = terminals.at(-1).options; assert.equal(codex.shellPath, '/bin/zsh'); assert.deepEqual([...codex.shellArgs].slice(0, 1), ['-ilc']);
  assert.match(codex.shellArgs[1], /npm install -g @openai\/codex; elif command -v brew .*brew install --cask codex/); assert.match(codex.shellArgs[1], /&& hash -r && codex login/);
  assert.equal(setupTerminal(context, api, 'codex', 'install', undefined, { platform: 'darwin', home: '/u', env: { SHELL: '/usr/bin/fish' } }).options.shellPath, '/bin/bash', 'unknown shells use bash');
  // Grok: xAI's own installer, then its sign-in; both Grok and Antigravity sign in with `login`.
  const grok = setupTerminal(context, api, 'grok', 'install', undefined, { platform: 'darwin', home: '/u', env: {} }).options;
  assert.equal(grok.name, 'Yamori · Install Grok CLI'); assert.match(grok.shellArgs.at(-1), /curl -fsSL https:\/\/x\.ai\/cli\/install\.sh \| \/bin\/bash && "\$HOME\/\.grok\/bin\/grok" login/);
  assert.match(setupTerminal(context, api, 'grok', 'install', undefined, windowsFixture()).options.shellArgs.at(-1), /irm https:\/\/x\.ai\/cli\/install\.ps1 \| iex; .*& \$grokExe login/);
  assert.deepEqual([...setupTerminal(context, api, 'antigravity', 'signIn', '/u/.local/bin/agy', { platform: 'darwin', home: '/u', env: {} }).options.shellArgs], ['login']);
  const agy = setupTerminal(context, api, 'antigravity', 'install', undefined, { platform: 'darwin', home: '/u', env: { SHELL: '/bin/zsh' } }).options;
  assert.equal(agy.shellPath, '/bin/zsh'); assert.match(agy.shellArgs[1], /brew install --cask antigravity-cli && hash -r && agy login; else echo "Yamori: .*antigravity\.google\/product\/antigravity-cli"; false; fi/);
  assert.equal(context.subscriptions.length, terminals.length);
});
test('Claude Desktop’s own Claude Code is found, newest first, and status checks read sign-in without a model request', async () => {
  const { readStatus, cliSource, isSetupProblem } = require('yamori/internal/engine/engine.cjs');
  const home = '/Users/a', base = home + '/Library/Application Support/Claude/claude-code';
  const tree = { [base]: ['2.1.9', '2.1.325', 'notes.txt'], [base + '/2.1.325']: ['485fdac4332e'], [base + '/2.1.325/485fdac4332e']: ['claude.app', '.verified'], [base + '/2.1.325/485fdac4332e/claude.app']: ['Contents'],
    [base + '/2.1.325/485fdac4332e/claude.app/Contents']: ['MacOS'], [base + '/2.1.325/485fdac4332e/claude.app/Contents/MacOS']: ['claude'], [base + '/2.1.9']: ['claude'] };
  const newest = base + '/2.1.325/485fdac4332e/claude.app/Contents/MacOS/claude', older = base + '/2.1.9/claude';
  const files = new Set([newest, older]);
  const io = { readdir: async dir => { if (!tree[dir]) throw new Error('ENOENT'); return tree[dir].map(name => ({ name, isDirectory: () => !!tree[dir + '/' + name] || name === 'notes.txt' ? !!tree[dir + '/' + name] : false })); },
    stat: async file => { if (!files.has(file)) throw new Error('ENOENT'); return { isFile: () => true }; }, access: async () => {} };
  const system = { platform: 'darwin', home, env: { PATH: '/usr/bin' }, fs: io };
  assert.equal(await findCLI('claude', '', system), newest, 'the newest Claude Desktop version wins');
  files.delete(newest); assert.equal(await findCLI('claude', '', system), older);
  files.add('/usr/bin/claude'); assert.equal(await findCLI('claude', '', system), '/usr/bin/claude', 'a command-line install comes first');
  await assert.rejects(findCLI('codex', '', system), /Use Set up AI to install it \(or install the ChatGPT desktop app\)/);
  assert.equal(cliSource(newest), 'Claude Desktop'); assert.equal(cliSource('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'), 'ChatGPT app'); assert.equal(cliSource('/usr/bin/claude'), 'Command line');
  const signedIn = readStatus('claude', { code: 0, out: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'reader@example.com', subscriptionType: 'max' }) });
  assert.deepEqual(JSON.parse(JSON.stringify(signedIn)), { signedIn: true, account: 'reader@example.com · max plan' });
  assert.equal(readStatus('claude', { code: 1, out: JSON.stringify({ loggedIn: false }) }).signedIn, false);
  assert.equal(readStatus('claude', { code: 0, out: '{"loggedIn":true,"apiProvider":"bedrock"}' }).account, 'via bedrock');
  assert.equal(readStatus('claude', { code: 1, out: "error: unknown command 'auth'" }).signedIn, null, 'an older CLI is never blocked');
  assert.deepEqual(JSON.parse(JSON.stringify(readStatus('codex', { code: 0, out: 'Logged in using ChatGPT\n' }))), { signedIn: true, account: 'ChatGPT account' });
  assert.equal(readStatus('codex', { code: 0, out: 'Logged in using an API key - sk-***' }).account, 'API key');
  assert.deepEqual(JSON.parse(JSON.stringify(readStatus('codex', { code: 1, out: 'Not logged in' }))), { signedIn: false, problem: 'Not signed in' });
  assert.equal(readStatus('codex', { timedOut: true, out: '' }).signedIn, null);
  for (const message of ['Codex is not signed in.', 'Claude Code was not found on this computer. Use Set up AI…', 'Codex failed (1). 401 Unauthorized', 'Your login has expired']) assert.ok(isSetupProblem(message), message);
  for (const message of ['The model returned invalid JSON.', 'The provider took too long. Retry or choose another provider.']) assert.ok(!isSetupProblem(message), message);
  // The real status check on fixture CLIs: installed + signed in, signed out, missing.
  const fsp = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yamori-status-'));
  try {
    const cli = (name, body) => { const file = path.join(dir, name); return fsp.writeFile(file, body).then(() => file); };
    const claudeIn = await cli('claude-in.js', 'console.log(JSON.stringify({loggedIn:true,email:"reader@example.com",subscriptionType:"pro"}))');
    const codexOut = await cli('codex-out.js', 'if(process.argv.slice(2).join(" ")==="login status"){console.error("Not logged in");process.exit(1)}');
    const a = await realProviderStatus('claude', claudeIn, { fresh: true });
    assert.deepEqual([a.installed, a.signedIn, a.ready, a.account, a.source], [true, true, true, 'reader@example.com · pro plan', 'Command line']);
    const b = await realProviderStatus('codex', codexOut, { fresh: true });
    assert.deepEqual([b.installed, b.signedIn, b.ready, b.problem], [true, false, false, 'Not signed in']);
    const c = await realProviderStatus('codex', '', { fresh: true, system: { platform: 'linux', home: dir, env: { PATH: dir }, fs: { stat: async () => { throw new Error('ENOENT'); }, access: async () => {} } } });
    assert.deepEqual([c.installed, c.ready, c.problem], [false, false, 'Not installed']);
  } finally { await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
// Its install command uses Homebrew; on Windows the card opens its page instead.
const ANTIGRAVITY_ACTION = process.platform === 'win32' ? 'Get Antigravity CLI' : 'Install Antigravity CLI';
test('Setup: one card per AI, one click continues, and its last button opens the map', async () => {
  const h = await editorHarness({ prefetchNext: false, autoNotes: false });
  try {
    const setupView = (...args) => JSON.parse(JSON.stringify(h.exports.setupView(...args)));
    // Cards: most ready first, exactly one primary action each, plain text.
    const missing = { claude: { installed: false, signedIn: false, ready: false, problem: 'Not installed' }, codex: { installed: true, signedIn: false, ready: false, problem: 'Not signed in', source: 'ChatGPT app' } };
    let view = setupView(missing, {});
    assert.deepEqual(view.cards.map(card => card.id), ['codex', 'claude', 'cursor', 'grok', 'antigravity']);
    assert.deepEqual(view.cards.map(card => card.action.label), ['Sign in with ChatGPT', 'Install Claude Code', 'Install Cursor CLI', 'Install Grok CLI', ANTIGRAVITY_ACTION]);
    assert.equal(setupView(missing, { platform: 'win32' }).cards.find(card => card.id === 'antigravity').action.label, 'Get Antigravity CLI', 'Windows: no Homebrew, the page instead');
    assert.equal(setupView({ ...missing, grok: { installed: true, signedIn: false, ready: false, problem: 'Not signed in' } }, {}).cards.find(card => card.id === 'grok').action.label, 'Sign in to Grok');
    assert.equal(view.cards[2].product, 'Cursor CLI · uses your Cursor plan');
    assert.equal(setupView({ ...missing, cursor: { installed: true, signedIn: false, ready: false, problem: 'Not signed in' } }, {}).cards.find(card => card.id === 'cursor').action.label, 'Sign in to Cursor');
    assert.deepEqual(view.cards[0].lines.map(line => line.text), ['Codex installed · from ChatGPT app', 'Not signed in']);
    view = setupView({ claude: { installed: true, signedIn: true, ready: true, account: 'reader@example.com · max plan', source: 'Claude Desktop' }, codex: missing.codex }, { chosen: 'codex', pending: { label: 'explain plan.py' } });
    assert.equal(view.cards[0].action.label, 'Use Claude'); assert.equal(view.cards[0].badge, 'Ready'); assert.equal(view.cards[0].lines[0].text, 'Claude Code installed · from Claude Desktop');
    assert.match(view.notice, /ChatGPT isn’t ready \(Not signed in\)\. Claude is ready to use instead\./); assert.equal(view.next, 'explain plan.py');
    assert.match(setupView({ claude: missing.claude, codex: { installed: false, ready: false }, cursor: { installed: false, ready: false }, grok: { installed: false, ready: false }, antigravity: { installed: false, ready: false } }).notice, /None of them is on this computer yet/);
    assert.match(setupView({ claude: missing.claude, codex: missing.codex, cursor: { installed: true, signedIn: true, ready: true } }, { chosen: 'codex' }).notice, /ChatGPT isn’t ready \(Not signed in\)\. Cursor is ready to use instead\./);
    // Signing in to ChatGPT opens its terminal.
    const state = new Map(); h.context.globalState.get = (k, f) => state.get(k) ?? f; h.context.globalState.update = async (k, v) => state.set(k, v);
    testStatus.codex = { provider: 'codex', installed: true, signedIn: false, ready: false, problem: 'Not signed in', path: '/usr/local/bin/codex', source: 'Command line' };
    await h.commands.get('yamori.setup')();
    const setupPanel = h.panels.find(panel => panel.type === 'yamoriSetup');
    const shown = () => setupPanel.messages.filter(m => m.type === 'setup').at(-1).state;
    assert.equal(shown().cards[0].id, 'claude', 'the ready AI is offered first');
    h.vscode.window.createTerminal = options => { const t = { options, show() { t.visible = true; }, dispose() {} }; (h.terminals ||= []).push(t); return t; };
    await setupPanel.receive({ type: 'primary', provider: 'codex' });
    assert.deepEqual([...h.terminals[0].options.shellArgs], ['login']); assert.equal(shown().cards.find(card => card.id === 'codex').action.label, 'Show the sign-in terminal');
    // Use Claude instead: saved, and the last step is the map.
    await setupPanel.receive({ type: 'primary', provider: 'claude' });
    assert.equal(state.get('provider'), 'claude'); assert.equal(state.get('setupDone'), true);
    assert.deepEqual(shown().done.actions.map(action => action.label), ['Open the map', 'Close']);
    const opened = h.panels.length; let revealed = 0; h.map.reveal = () => { revealed++; };
    await setupPanel.receive({ type: 'next', id: 'map' });
    assert.equal(revealed, 1); assert.equal(h.panels.length, opened, 'the open map, not another screen');
  } finally { for (const key of Object.keys(testStatus)) delete testStatus[key]; await h.close(); }
});
test('process cancellation terminates a running request', async () => {
  const controller = new AbortController();
  const promise = runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], '', { signal: controller.signal });
  setTimeout(() => controller.abort(), 40);
  await assert.rejects(promise, /Cancelled/);
});
test('process timeout and nonzero exit become errors, credentials are redacted', async () => {
  await assert.rejects(runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], '', { timeout: 40 }), /too long/);
  await assert.rejects(runProcess(process.execPath, ['-e', 'console.error("sk-private-secret"); process.exit(1)'], ''), error => error.message.includes('[redacted]') && !error.message.includes('sk-private'));
});
test('Claude authentication errors show the sign-in command instead of CLI telemetry', async () => {
  const result = { type: 'result', is_error: true, session_id: 'private-session-id',
    result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run claude auth login.',
    telemetry: 'x'.repeat(2000) };
  for (const stream of ['stdout', 'stderr']) {
    const script = 'process.' + stream + '.write(' + JSON.stringify(JSON.stringify({ type: 'system' }) + '\n' + JSON.stringify(result) + '\n') + ');process.exitCode=1;';
    await assert.rejects(runProcess(process.execPath, ['-e', script], '', { provider: 'claude' }), error =>
      error.message === 'Claude Code needs you to sign in again. Run claude auth login in a terminal, then retry.');
  }
  const script = 'console.log(JSON.stringify({type:"result",is_error:true,result:"Rate limit exceeded."}));process.exitCode=1;';
  await assert.rejects(runProcess(process.execPath, ['-e', script], '', { provider: 'claude' }), /^Error: Rate limit exceeded\.$/);
});

test('important source rationale is requested at every detail level', () => {
  for (const level of Object.keys(LEVELS)) {
    const prompt = promptFor({ ...source, text: '# subtract max for numerical stability\nz = x - max(x)' }, level);
    assert.match(prompt, /Preserve important explanatory source comments as # comments/);
    assert.match(prompt, /at EVERY detail level, including Overview/);
    assert.match(prompt, /Do not invent rationale absent from the source/);
  }
});

test('readability instructions require task headings and expanded decisions', () => {
  for (const level of Object.keys(LEVELS)) {
    const prompt = promptFor(source, level);
    assert.match(prompt, /purpose-based title and the original symbol/);
    assert.match(prompt, /one action or structuring element per line/);
    assert.match(prompt, /Put IF, ELSE and each consequence on separate lines/);
    assert.match(prompt, /no HTML entities, HTML markup or code fences/);
  }
});

test('higher generations prepare lower views in the same request', () => {
  assert.deepEqual(schemaFor('logic').properties.views.required, ['overview']);
  assert.deepEqual(Object.keys(LEVELS), ['overview', 'logic'], 'two detail levels');
  assert.deepEqual(schemaFor('overview').properties.views.required, []);
  assert.match(promptFor(source, 'logic'), /4–10 concise action lines/);
});

test('validates and preserves step links and companion views across disk serialization', () => {
  const mapped = { ...valid, sections: [{ ...valid.sections[0], lineMap: [{ pseudocodeLine: 2, startLine: 11, endLine: 11 }] }] };
  const parsed = parseResult(JSON.stringify({ ...mapped, views: { overview: mapped } }), source);
  assert.deepEqual(lowerView(parsed, 'logic', 'overview'), mapped);
  assert.equal(parsed.sections[0].lineMap[0].startLine, 11);
  for (const bad of [{ pseudocodeLine: 5, startLine: 10, endLine: 10 }, { pseudocodeLine: 1, startLine: 1, endLine: 10 }, { pseudocodeLine: 1, startLine: 11, endLine: 10 }]) {
    assert.throws(() => parseResult(JSON.stringify({ ...valid, sections: [{ ...valid.sections[0], lineMap: [bad] }] }), source), /Invalid step/);
  }
  assert.equal(lowerView(parsed, 'overview', 'logic'), undefined);
});

test('Codex receives a schema object and returns companion views through its output file', async () => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-cli-test-'));
  const executable = path.join(dir, cliName('codex'));
  const response = { ...valid, views: { overview: valid } };
  try {
    await fs.writeFile(executable, '#!' + process.execPath + '\n' +
      'const fs=require("node:fs");const a=process.argv.slice(2);' +
      'const schema=JSON.parse(fs.readFileSync(a[a.indexOf("--output-schema")+1],"utf8"));' +
      'if(schema.type!=="object"||!schema.properties.views.properties.overview||a[a.indexOf("--model")+1]!=="test-choice")process.exit(3);' +
      'process.stdin.resume();process.stdin.on("end",()=>fs.writeFileSync(a[a.indexOf("--output-last-message")+1],' + JSON.stringify(JSON.stringify(response)) + '));', { mode: 0o700 });
    const value = await generate({ source, level: 'logic', provider: 'codex', cliPath: executable, model: 'test-choice' });
    assert.equal(value.views.overview.title, valid.title);
    assert.equal(value.requestedModel, 'test-choice');
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('identity migration imports valid preferences once without overwriting newer choices', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-migration-test-'));
  const state = new Map([['provider', 'codex']]);
  const context = { globalStorageUri: { fsPath: storageHome(dir) }, globalState: { get: k => state.get(k), update: async (k, v) => state.set(k, v) } };
  const stub = { exports: {} };
  try {
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? {} : srcRequire(id) });
    const file = path.join(dir, 'migration.json');
    await fs.writeFile(file, JSON.stringify({ detail: 'overview', provider: 'gemini' }));
    await stub.exports.migratePreferences(context);
    assert.equal(state.get('detail'), 'overview');
    assert.equal(state.get('provider'), 'codex');
    await assert.rejects(fs.access(file));
    await stub.exports.migratePreferences(context);
    assert.equal(state.get('detail'), 'overview');
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('live JSON preview handles incomplete strings and never displays companion JSON', () => {
  const raw = JSON.stringify({ ...valid, sections: [valid.sections[0], { ...valid.sections[0], title: 'Second algorithm' }], views: { overview: { title: 'Hidden lower view' } } });
  const preview = partialView(raw);
  assert.equal(preview.sections.length, 2);
  assert.equal(preview.title, valid.title);
  assert.equal(preview.sections[1].title, 'Second algorithm');
  assert.ok(!JSON.stringify(preview).includes('Hidden lower view'));
  const partial = partialView('{"title":"A","sections":[{"title":"Step","pseudocode":"IF ready\\n    Print \\u');
  assert.match(partial.sections[0].pseudocode, /IF ready\n    Print/);
});

test('Codex streaming uses saved auth, emits output deltas, reports model, rejects failed turns', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-stream-test-'));
  const binary = path.join(dir, cliName('codex'));
  const program = `#!${process.execPath}
const rl = require('node:readline').createInterface({input:process.stdin});
const out = event => process.stdout.write(JSON.stringify(event)+'\\n');
rl.on('line', line => {
 const request=JSON.parse(line);
 if(request.id===1) out({id:1,result:{}});
 if(request.id===2) {
   if(request.params.model && (request.params.model!=='test-selected'||request.params.config.model_reasoning_effort!=='high')) return out({id:2,error:{message:'wrong model selection'}});
   out({id:2,result:{thread:{id:'test-thread'},model:request.params.model||'test-codex-model'}});
 }
 if(request.id===4) out({id:4,result:{data:[{model:'live-low',displayName:'Live low',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'}],defaultReasoningEffort:'medium'},{model:'live-high',displayName:'Live high',supportedReasoningEfforts:[{reasoningEffort:'high'}],defaultReasoningEffort:'high'}],nextCursor:null}});
 if(request.id===3) {
   out({method:'item/reasoning/summaryTextDelta',params:{delta:'NOT DISPLAYABLE'}});
   const text=${JSON.stringify(JSON.stringify(valid))};
   for(let i=0;i<text.length;i+=12) out({method:'item/agentMessage/delta',params:{delta:text.slice(i,i+12)}});
   out({method:'turn/completed',params:{turn:{status:request.params.input[0].text==='FAIL'?'failed':'completed',error:{message:'simulated failure'}}}});
 }
});`;
  try {
    await fs.writeFile(binary, program, { mode: 0o700 });
    const deltas = [], phases = [];
    const result = await streamCodex(binary, 'Translate', schemaFor('logic'), { cwd: dir, onText: value => deltas.push(value), onPhase: (phase, model) => phases.push({ phase, model }) });
    assert.equal(result, JSON.stringify(valid));
    assert.ok(deltas.length > 3);
    assert.ok(!deltas.some(text => text.includes('NOT DISPLAYABLE')));
    assert.ok(phases.some(p => p.model === 'test-codex-model'));
    await streamCodex(binary, 'Translate', schemaFor('logic'), { cwd: dir, model: 'test-selected', effort: 'high' });
    const catalog = await listModels('codex', binary);
    assert.deepEqual(catalog.map(m => [m.id, m.effort]), [['live-low', 'low'], ['live-high', 'high']]);
    assert.deepEqual((await listEfforts('codex', 'live-high', binary)).map(e => e.id), ['high']);
    assert.deepEqual((await listEfforts('codex', '', binary)).map(e => e.id), ['low']);
    await assert.rejects(streamCodex(binary, 'FAIL', SCHEMA, { cwd: dir }), /simulated failure/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(streamCodex(binary, 'Translate', SCHEMA, { cwd: dir, signal: controller.signal }), /Cancelled/);
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('edit requests ground one block and revisions preserve user intent across levels', () => {
  const prompt = editPrompt(source, 'logic', { section: valid.sections[0], draft: 'Print two numbers', instruction: 'Make it clearer' });
  assert.match(prompt, /exactly ONE/); assert.match(prompt, /Do not use tools, edit files/);
  assert.match(prompt, /Make it clearer/); assert.match(prompt, /Print two numbers/);
  const revised = revisionPrompt(source, 'overview', { level: 'logic', value: valid });
  assert.match(revised, /Never silently revert edits/);
  assert.match(promptFor(source, 'logic'), /\\leftarrow/);
});

test('Claude receives the selected alias and reports the actual response model', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-claude-model-'));
  const binary = path.join(dir, cliName('claude'));
  try {
    const envelope = { type: 'result', structured_output: { ...valid, views: { overview: valid } }, modelUsage: { 'claude-actual-version': {} } };
    await fs.writeFile(binary, '#!' + process.execPath + '\n' +
      'const a=process.argv.slice(2);if(a[a.indexOf("--model")+1]!=="opus"||a.includes("--effort"))process.exit(3);' +
      'process.stdin.resume();process.stdin.on("end",()=>console.log(' + JSON.stringify(JSON.stringify(envelope)) + '));', { mode: 0o700 });
    for (const onProgress of [undefined, () => {}]) {
      const value = await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: null, onProgress });
      assert.equal(value.model, 'claude-actual-version');
      assert.equal(value.requestedModel, 'opus');
      assert.equal(parseResult(JSON.stringify(value), source).requestedModel, 'opus');
    }
    assert.ok((await listModels('claude')).some(m => m.id === 'sonnet'));
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('friendly explanation targets capable readers without coding experience and grounds insights', async () => {
  const prompt = promptFor(source, 'logic');
  assert.match(prompt, /strong in mathematics but inexperienced in programming/);
  assert.match(prompt, /what changes in place, what remains fixed/);
  assert.match(prompt, /# Insight:/);
  assert.match(prompt, /author's stated intention/);
  assert.match(prompt, /Use plain words for simple counters/);
  assert.ok(!prompt.includes('Use compact research-paper algorithm style'));
  assert.match(editPrompt(source, 'logic', {section: valid.sections[0], draft: 'Print x'}), /mathematically capable reader/);
  const values = await listEfforts('claude', 'sonnet');
  assert.ok(values.some(v => v.id === 'high'));
  assert.ok(!(await listEfforts('claude', 'claude-opus-4-6')).some(v => v.id === 'xhigh'));
  assert.equal((await listEfforts('claude', 'unknown-deployment')).length, 0);
});



test('all generation and edit paths contain the explicit communication objective', () => {
  const prompts = [...Object.keys(LEVELS).map(level => promptFor(source, level)), editPrompt(source, 'logic', { section: valid.sections[0], draft: 'Print x' }), revisionPrompt(source, 'overview', {level:'logic',value:valid})];
  for (const prompt of prompts) {
    assert.ok(prompt.includes('min_X [ H(B | X, K) + λ · ReadCost(X) ]'));
    assert.match(prompt, /subject to semantic fidelity/);
    assert.match(prompt, /not a request to invent numerical entropy estimates/);
  }
});


test('generation and editing permit grounded internal algorithm knowledge for what, how and why', () => {
  const prompts = [...Object.keys(LEVELS).map(level => promptFor(source, level)), editPrompt(source, 'logic', {section:valid.sections[0],draft:'Print x'}), revisionPrompt(source, 'overview', {level:'logic',value:valid})];
  for (const prompt of prompts) {
    assert.match(prompt, /Actively use your established internal mathematical/);
    assert.match(prompt, /WHAT:.*HOW:.*WHY:/s);
    assert.match(prompt, /Heun \/ explicit trapezoidal predictor-corrector pattern/);
    assert.match(prompt, /Do not turn a standard rationale into an unconditional guarantee/);
    assert.ok(prompt.includes('min_X [ H(B | X, K) + λ · ReadCost(X) ]'));
  }
});

test('source alignment rebases unchanged links and identifies helper callers conservatively', () => {
  const { analyzeSource, currentSnapshot, linePlan, dependencyBlocks } = require('yamori/internal/storage/cache.cjs');
  const text = 'def a():\n    return 1\n\ndef b():\n    return 2\n';
  const old = { uri: 'file:///a.py', text, fullText: text, fullHash: 'old', startLine: 1, endLine: 6, selected: false };
  const value = { title: 'Two functions', summary: '', sections: [
    { title: 'First', startLine: 1, endLine: 2, pseudocode: 'Return 1.', lineMap: [{ pseudocodeLine: 1, startLine: 2, endLine: 2 }] },
    { title: 'Second', startLine: 4, endLine: 5, pseudocode: 'Return 2.', lineMap: [{ pseudocodeLine: 1, startLine: 5, endLine: 5 }] }
  ] };
  const shifted = analyzeSource(old, currentSnapshot(old, '\n' + text), value);
  assert.deepEqual(shifted.staleBlocks, []);
  assert.equal(shifted.value.sections[1].startLine, 5);
  assert.equal(shifted.value.sections[1].lineMap[0].startLine, 6);
  const changed = analyzeSource(old, currentSnapshot(old, text.replace('return 1', 'return 10')), value);
  assert.deepEqual(changed.staleBlocks, [0]);
  assert.equal(changed.value.sections[1].pseudocode, value.sections[1].pseudocode);
  assert.equal(changed.value.sections[0].lineMap.length, 0);
  const calling = { ...old, text: text.replace('return 2', 'return a()'), fullText: text.replace('return 2', 'return a()') };
  const caller = analyzeSource(calling, currentSnapshot(calling, calling.text.replace('return 1', 'return 10')), value);
  assert.deepEqual(caller.staleBlocks, [0, 1]);
  const global = analyzeSource(old, currentSnapshot(old, 'import changed\n' + text), value);
  assert.equal(global.shared, true); assert.deepEqual(global.staleBlocks, [0, 1]);
  assert.deepEqual(dependencyBlocks(calling, value, 'a'), [0, 1]);
  assert.equal(linePlan('a\r\nb\r\n', 'a\nb\n').changed.length, 0);
  const selected = { ...old, selected: true, startLine: 4, endLine: 5, text: 'def b():\n    return 2' };
  const moved = currentSnapshot(selected, '\n' + text);
  assert.equal(moved.startLine, 5); assert.equal(moved.text, selected.text);
});

test('local cache retains every version, provenance and drafts with atomic latest pointers', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { LocalCache } = require('yamori/internal/storage/cache.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-durable-cache-'));
  try {
    const store = new LocalCache(root), opts = { provider: 'codex', level: 'logic', model: '', effort: 'low' };
    const snapshots = Array.from({ length: 105 }, (_, index) => ({ ...source, text: 'x = ' + index + '\nprint(x)', fullHash: 'source-' + index, fullText: 'x = ' + index + '\nprint(x)', stamp: { modifiedAt: index, size: 20 } }));
    await Promise.all(snapshots.map((snapshot, index) => store.save(snapshot, opts, valid, require('yamori/internal/engine/engine.cjs').hash('version-' + index), { staleBlocks: index === 104 ? [0] : [] })));
    const records = (await fs.readdir(root)).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    assert.equal(records.length, 105, 'old explanations are not automatically pruned');
    const latest = await new LocalCache(root).latest(snapshots.at(-1), opts);
    assert.equal(latest.meta.source.fullHash, 'source-104'); assert.deepEqual(latest.meta.staleBlocks, [0]);
    const scope = store.draftScope(source, opts), row = { key: 'draft', draft: 'A local draft', instruction: 'Keep my idea', editorState: { doc: 'A local draft', selection: { ranges: [{ anchor: 3, head: 3 }], main: 0 } } };
    await store.saveDrafts(scope, [row]);
    assert.deepEqual(await new LocalCache(root).drafts(scope), [row]);
    assert.equal((await fs.readdir(root)).filter(name => name.endsWith('.tmp')).length, 0);
    await assert.rejects(new LocalCache(path.join(root, records[0])).save(source, opts, valid, 'a'.repeat(64)), /ENOTDIR|EEXIST/);
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('source refresh prompt updates the cached explanation and treats new source as authoritative', () => {
  const { refreshPrompt } = require('yamori/internal/engine/engine.cjs');
  const prompt = refreshPrompt(source, 'logic', { previous: valid, index: 0, staleBlocks: [0], changedRanges: [{ oldStart: 10, newStart: 10 }] });
  assert.match(prompt, /INCREMENTAL SOURCE REFRESH/); assert.match(prompt, /Current source is authoritative/);
  assert.match(prompt, /Do not rewrite neighboring blocks/); assert.ok(prompt.includes(valid.sections[0].pseudocode.replace(/\n/g, '\\n')));
  assert.match(prompt, /H\(B \| X, K\)/);
});

test('a batched source refresh returns only changed blocks and merges untouched cached text exactly', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'yamori-patch-provider-'));
  const previous = { ...valid, sections: [
    { title:'Set',startLine:10,endLine:10,pseudocode:'Set x to 1.',lineMap:[{pseudocodeLine:1,startLine:10,endLine:10}] },
    { title:'Print',startLine:11,endLine:11,pseudocode:'Print the **current value**.\n\n# Why: Keep this useful cached note.',lineMap:[{pseudocodeLine:1,startLine:11,endLine:11},{pseudocodeLine:3,startLine:11,endLine:11}] }
  ] };
  const binary = path.join(temp,'provider.js');
  try {
    const reply = {title:previous.title,summary:previous.summary,sections:[{...previous.sections[0],index:0,pseudocode:'Set x to 2.'}]};
    await fs.writeFile(binary, 'const fs=require("node:fs"),a=process.argv.slice(2),schema=JSON.parse(fs.readFileSync(a[a.indexOf("--output-schema")+1],"utf8"));'+
      'if(schema.properties.views||schema.properties.sections.maxItems!==1||!schema.properties.sections.items.anyOf.every(item=>item.properties.index.enum[0]===0))process.exit(3);'+
      'let prompt="";process.stdin.on("data",c=>prompt+=c);process.stdin.on("end",()=>{if(!prompt.includes("CACHED DOCUMENT DATA")||prompt.includes("Keep this useful cached note"))process.exit(4);const reply='+JSON.stringify(reply)+';if(a.includes("bad"))reply.sections[0].index=1;if(a.includes("bounds")){reply.sections[0].startLine=11;reply.sections[0].endLine=11;}fs.writeFileSync(a[a.indexOf("--output-last-message")+1],JSON.stringify(reply))});');
    const options={source:{...source,text:'x = 2\nprint(x)'},level:'logic',provider:'codex',cliPath:binary,sourceRefresh:{previous,patch:true,staleBlocks:[0]}};
    const value=await generate(options);
    assert.equal(value.sections[0].pseudocode,'Set x to 2.'); assert.deepEqual(value.sections[1],previous.sections[1]);
    assert.equal(value.views,undefined,'other levels are refreshed lazily from the new cached revision');
    await assert.rejects(generate({...options,model:'bad'}),/unexpected block patch/);
    await assert.rejects(generate({...options,model:'bounds'}),/changed source boundaries/);
  } finally {await fs.rm(temp,{ recursive: true, force: true, maxRetries: 10, retryDelay: 100 });}
});

test('a focused refresh starts with changed lines and expands only when needed', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-delta-provider-'));
  const binary = path.join(temp, 'provider.js'), log = path.join(temp, 'calls');
  const current = { ...source, text: 'x = 2\nSAME_BLOCK_SOURCE\nUNRELATED_BLOCK_SOURCE' };
  const sections = [
    { index: 0, title: 'Set', startLine: 10, endLine: 11, pseudocode: 'Set x to 2.', lineMap: [[1, 10, 10]] },
    { title: 'Other', startLine: 12, endLine: 12, pseudocode: 'Unrelated cached block.', lineMap: [] }
  ];
  const previous = { title: 'Title', summary: 'Summary', sections: [{ ...sections[0], pseudocode: 'Set x to 1.', lineMap: [] }, sections[1]] };
  try {
    const reply = { title: previous.title, summary: previous.summary, sections: [sections[0]] };
    await fs.writeFile(binary,
      'const fs=require("node:fs"),a=process.argv.slice(2),schema=JSON.parse(fs.readFileSync(a[a.indexOf("--output-schema")+1],"utf8"));' +
      'let prompt="";process.stdin.on("data",c=>prompt+=c);process.stdin.on("end",()=>{' +
      'const focused=!!schema.properties.needsContext;const reply=' + JSON.stringify(reply) + ';' +
      'if(focused){reply.needsContext=a.includes("expand");if(reply.needsContext)reply.sections=[];}' +
      'fs.appendFileSync(' + JSON.stringify(log) + ',JSON.stringify({focused,prompt})+"\\n");' +
      'fs.writeFileSync(a[a.indexOf("--output-last-message")+1],JSON.stringify(reply))});');
    const opts = { source: current, level: 'logic', provider: 'codex', cliPath: binary,
      sourceRefresh: { previous, patch: true, staleBlocks: [0], focused: { hunks: [{ removed: [[10, 'x = 1']], added: [[10, 'x = 2']], currentLine: 10 }], lineMap: [] } } };
    assert.equal((await generate(opts)).sections[0].pseudocode, 'Set x to 2.');
    assert.deepEqual((await generate({ ...opts, model: 'expand' })).sections[1], previous.sections[1]);
    const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.map(call => call.focused), [true, true, false]);
    assert.match(calls[0].prompt, /x = 2/);
    assert.match(calls[0].prompt, /Set x to 1/);
    assert.doesNotMatch(calls[0].prompt, /SAME_BLOCK_SOURCE|UNRELATED_BLOCK_SOURCE|Unrelated cached block/);
    assert.match(calls[2].prompt, /SAME_BLOCK_SOURCE/);
    assert.doesNotMatch(calls[2].prompt, /UNRELATED_BLOCK_SOURCE/);
  } finally { await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

 test('deleted selections are not silently remapped to unrelated code', () => {
  const { currentSnapshot } = require('yamori/internal/storage/cache.cjs');
  const previous={selected:true,startLine:1,endLine:2,text:'def gone():\n    return 1',fullText:'def gone():\n    return 1\n\ndef keep():\n    return 2'};
  assert.equal(currentSnapshot(previous,'\ndef keep():\n    return 2').selectionMappingUnknown,true);
});

test('difficulty selection validates scope and allows skipping straightforward code', () => {
  const { parseSelection, selectionPrompt } = require('yamori/internal/engine/engine.cjs');
  assert.deepEqual(parseSelection('{"blocks":[]}', valid, [0]), []);
  assert.deepEqual(parseSelection('{"blocks":[{"index":0,"reason":"A non-obvious identity."}]}',valid,[0]),[0]);
  for (const blocks of [[{index:1,reason:'Outside scope'}],[{index:0,reason:'A'},{index:0,reason:'B'}],[{index:0,reason:''}]]) assert.throws(()=>parseSelection(JSON.stringify({blocks}),valid,[0]));
  assert.match(selectionPrompt('task',valid,[0]),/Short code can still have a difficult mathematical idea/);
});
test('two independent reviewers run concurrently and refinement keeps the lowest faithful objective', async () => {
  const { refineExplanation, parseResult } = require('yamori/internal/engine/engine.cjs');
  let active=0, peak=0; const revised=[];
  const result=await refineExplanation({initial:{...valid,round:0},steps:2,
    evaluate:async(candidate,role)=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,3));active--;return {score:candidate.round===0?6:candidate.round===1?2:0,faithful:candidate.round!==2,issues:candidate.round===1?[{problem:'Still worth checking.'}]:[]};},
    revise:async(candidate,reports,step)=>{revised.push(candidate.round);return {...candidate,round:step};}
  });
  assert.equal(peak,2,'both evaluator requests are in flight together');
  assert.deepEqual(revised,[0,1]);assert.equal(result.round,1);assert.equal(result.refinement.acceptedStep,1);
  assert.equal(result.refinement.initialObjective,9);assert.equal(result.refinement.finalObjective,3);
  assert.equal(result.refinement.history[2].accepted,false,'a zero-cost but unfaithful answer is rejected');
  assert.deepEqual(parseResult(JSON.stringify(result),source).refinement,result.refinement,'public audit metrics survive cache parsing');
});
test('fidelity repairs take priority over cheap scores and unresolved errors are withheld',async()=>{
  const { refineExplanation }=require('yamori/internal/engine/engine.cjs');
  const options={initial:{...valid,fixed:false},steps:1,evaluate:async value=>({score:value.fixed?7:0,faithful:value.fixed,issues:[]}),revise:async value=>({...value,fixed:true})};
  const result=await refineExplanation(options);assert.equal(result.fixed,true);
  await assert.rejects(refineExplanation({...options,revise:async value=>value}),/unresolved fidelity/);
});
test('review failures retain only an already reviewed draft; cancellation stops both reviewers',async()=>{
  const { refineExplanation }=require('yamori/internal/engine/engine.cjs');
  const retained=await refineExplanation({initial:valid,steps:2,evaluate:async()=>({score:3,faithful:true,issues:[]}),revise:async()=>{throw new Error('quota reached');}});
  assert.equal(retained.sections,valid.sections);assert.match(retained.refinement.warning,/quota reached/);assert.equal(retained.refinement.stepsCompleted,0);
  const controller=new AbortController();let started=0,stopped=0;
  const work=refineExplanation({initial:valid,steps:2,signal:controller.signal,evaluate:async(value,role,step,signal)=>{started++;return new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{stopped++;reject(new Error('Cancelled.'));},{once:true});});},revise:async()=>{throw new Error('Must not revise');}});
  await new Promise(r=>setImmediate(r));assert.equal(started,2);controller.abort();await assert.rejects(work,/Cancelled/);assert.equal(stopped,2);
  const failed=refineExplanation({initial:valid,steps:1,evaluate:async(value,role,step,signal)=>{if(role==='entropy')throw new Error('review failed');return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('stopped sibling')),{once:true}));},revise:async()=>valid});
  await assert.rejects(failed,/review failed/);
});
test('review feedback uses valid block references and rejects invented entropy measurements',()=>{
  const { parseReview }=require('yamori/internal/engine/engine.cjs');
  const review={score:3,faithful:true,issues:[{section:0,view:'main',severity:'critical',problem:'Wrong computation',suggestion:'Keep the sign.'}]};
  assert.equal(parseReview(JSON.stringify(review),valid).faithful,false);
  for (const changed of [{score:NaN},{score:11},{faithful:'yes'},{issues:[{...review.issues[0],section:3}]},{issues:[{...review.issues[0],view:'unknown'}]}]) assert.throws(()=>parseReview(JSON.stringify({...review,...changed}),valid));
});

test('provider pipeline selects difficult blocks, refines only them, and leaves easy sections byte-identical',async()=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'yamori-select-refine-')),cli=path.join(temp,'fixture.cjs'),log=path.join(temp,'calls.jsonl');
  const input={uri:'file:///hard.py',name:'hard.py',language:'python',startLine:1,text:'def easy():\n    return 1\n\ndef hard(n, d):\n    return (n + d) / 2'};
  const base={title:'Two ideas',summary:'Return a constant and recover a count.',sections:[{title:'Return a constant',startLine:1,endLine:2,pseudocode:'Return 1.',lineMap:[]},{title:'Recover matches',startLine:4,endLine:5,pseudocode:'Compute the count.',lineMap:[]}]};
  const program=String.raw`
const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2),log=path.join(__dirname,'calls.jsonl');
const original=BASE;
let mode=args.includes('--model')?args[args.indexOf('--model')+1]:'hard';
function respond(prompt,schema){
 let value,type;
 if(schema.properties.blocks){type='selector';value={blocks:mode==='skip'?[]:[{index:1,reason:'The count identity needs a short derivation.'}]};}
 else if(schema.properties.score){
  type=prompt.includes('independent remaining-uncertainty')?'entropy':'readCost';
  if(schema.properties.issues.items.properties.section.type!=='integer'||schema.properties.issues.items.properties.section.enum)throw new Error('Review schema is not stable');
  const match=prompt.match(/CANDIDATE EXPLANATION DATA: ([\s\S]*)\nReturn the review JSON only\./),candidate=JSON.parse(match[1]);
  if(candidate.sections.length!==1||candidate.sections[0].title!=='Recover matches')throw new Error('Reviewer received an easy section');
  const improved=candidate.sections[0].pseudocode.includes('Let m');value={score:improved?2:7,faithful:true,issues:improved?[]:[{section:0,view:'main',severity:'major',problem:'The count identity is unexplained.',suggestion:'Define matches and derive the identity.'}]};
  if(type==='entropy' && (mode==='always-bad-reference' || mode==='bad-reference'&&!improved&&!prompt.includes('REVIEW FORMAT REPAIR')))value.issues=[{section:42,view:'logic',severity:'major',problem:'The count identity is unexplained.',suggestion:'Define its terms.'}];
  if(mode==='fidelity-failure'){value.faithful=false;value.issues=[{section:0,view:'main',severity:'critical',problem:'The claimed behavior is wrong.',suggestion:'Fix the claim.'}];}
 }else if(prompt.includes('REFINEMENT PASS')){
  type='revision';if(schema.properties.sections.maxItems!==1||schema.properties.views)throw new Error('Wrong scoped schema');
  value={...original,sections:[{...original.sections[1],pseudocode:'Let m count matching nonzero signs.\nTheir signed sum is d = 2m − n.\nRecover m = (n + d) / 2.'}]};
  if(mode==='boundary')value.sections[0].startLine=1;
 }else{type='initial';value={...original,views:{overview:original}};}
 fs.appendFileSync(log,JSON.stringify({type,model:mode,promptLength:prompt.length})+'\n');return value;
}
if(args.includes('--help')){process.stdout.write('--safe-mode');process.exit(0);}
if(args[0]==='app-server'){
 const out=value=>process.stdout.write(JSON.stringify(value)+'\n');
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);if(q.id===1)out({id:1,result:{}});if(q.id===2){mode=q.params.model||'hard';out({id:2,result:{thread:{id:'test'},model:mode}});}if(q.id===3){const text=JSON.stringify(respond(q.params.input[0].text,q.params.outputSchema));out({method:'item/agentMessage/delta',params:{delta:text}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}});
}else{let prompt='';process.stdin.on('data',data=>prompt+=data);process.stdin.on('end',()=>{if(args.includes('--json-schema')){const schema=JSON.parse(args[args.indexOf('--json-schema')+1]);process.stdout.write(JSON.stringify({structured_output:respond(prompt,schema),modelUsage:{'fixture-claude':{}}}));}else{const schema=JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1],'utf8'));fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify(respond(prompt,schema)));}});}
`.replace('BASE',JSON.stringify(base));
  try{
    await fs.writeFile(cli,program);const phases=[];
    const value=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'hard',refinementSteps:2,onProgress:update=>{phases.push(update);}});
    assert.deepEqual(value.sections[0],base.sections[0]);assert.match(value.sections[1].pseudocode,/Let m/);
    assert.deepEqual(value.refinement.selectedBlocks,[1]);assert.equal(value.refinement.stepsCompleted,1);assert.equal(value.refinement.acceptedStep,1);
    assert.equal(value.views,undefined,'old companion summaries are not silently reused after refinement');
    assert.ok(phases.some(update=>update.preview?.draftComplete),'a complete first draft is readable before review finishes');
    assert.ok(phases.findIndex(update=>update.preview?.draftComplete)<phases.findIndex(update=>update.phase==='Selecting the most difficult blocks'));
    assert.deepEqual(parseResult(JSON.stringify(value),input).refinement,value.refinement);
    let calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.length,7,'a clear revised draft stops before spending another refinement pass');
    assert.ok(calls.filter(row=>row.type!=='initial').every(row=>row.promptLength<calls[0].promptLength),'selection, review and revision prompts omit the repeated full writing guide');assert.deepEqual(calls.slice(0,2).map(row=>row.type),['initial','selector']);
    await fs.writeFile(log,'');
    const skipped=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'skip',refinementSteps:2});
    assert.equal(skipped.refinement.status,'skipped');assert.deepEqual(skipped.refinement.selectedBlocks,[]);assert.ok(skipped.views.overview);
    calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);assert.deepEqual(calls.map(row=>row.type),['initial','selector'],'easy code makes no evaluator/revision calls');
    await fs.writeFile(log,'');
    const bounded=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'boundary',refinementSteps:1});
    assert.equal(bounded.sections[1].pseudocode,'Compute the count.');assert.match(bounded.refinement.warning,/boundaries/);
    await fs.writeFile(log,'');
    const claude=await generate({source:input,level:'logic',provider:'claude',cliPath:cli,model:'hard',refinementSteps:1});
    assert.equal(claude.refinement.stepsCompleted,1);assert.deepEqual(claude.sections[0],base.sections[0]);assert.equal(claude.model,'fixture-claude');
    await fs.writeFile(log,'');
    const fast=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'hard',refinementSteps:0});
    assert.equal(fast.refinement,undefined);calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);assert.deepEqual(calls.map(row=>row.type),['initial']);
    await fs.writeFile(log,'');const repairPhases=[];
    const repaired=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'bad-reference',refinementSteps:1,onProgress:update=>repairPhases.push(update.phase)});
    assert.equal(repaired.refinement.status,'reviewed');assert.ok(repairPhases.some(phase=>phase.includes('Repairing uncertainty')));
    calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.filter(row=>row.type==='entropy').length,3,'only the malformed evaluator is retried once');assert.equal(calls.filter(row=>row.type==='readCost').length,2,'the valid evaluator is not rerun for a sibling format repair');
    await fs.writeFile(log,'');
    const unreviewed=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'always-bad-reference',refinementSteps:1});
    assert.equal(unreviewed.refinement.status,'incomplete');assert.equal(unreviewed.refinement.faithful,undefined);assert.equal(unreviewed.sections[1].pseudocode,'Compute the count.');assert.match(unreviewed.refinement.warning,/has not passed both evaluator checks/);
    assert.equal(unreviewed.views.overview.refinement.status,'incomplete','companion views do not hide incomplete review');
    const {LocalCache,}=require('yamori/internal/storage/cache.cjs'),disk=new LocalCache(path.join(temp,'cache')),opts={provider:'codex',level:'logic',model:'always-bad-reference',effort:'low',refinementSteps:1};
    await disk.save(input,opts,unreviewed,require('yamori/internal/engine/engine.cjs').hash('incomplete-draft'));
    const restored=await disk.latest(input,opts);assert.equal(restored.value.refinement.status,'incomplete');assert.equal(restored.value.sections[1].pseudocode,unreviewed.sections[1].pseudocode);
    await fs.writeFile(log,'');
    const resumed=await generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'hard',refinementSteps:1,initialDraft:restored.value,sourceRefresh:{previous:restored.value,staleBlocks:[],changedRanges:[]}});
    assert.equal(resumed.refinement.status,'reviewed');calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);assert.ok(calls.every(row=>row.type!=='initial'),'retrying review reuses the cached draft without another generation');
    await assert.rejects(generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'fidelity-failure',refinementSteps:1}),error=>error.code==='YAMORI_FIDELITY','known fidelity failures are not downgraded to a successful draft');
    await fs.writeFile(log,'');const stopped=new AbortController();
    await assert.rejects(generate({source:input,level:'logic',provider:'codex',cliPath:cli,model:'hard',refinementSteps:1,signal:stopped.signal,onProgress:update=>{if(update.phase.startsWith('Review 0/'))stopped.abort();}}),/Cancelled/);
    calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);assert.ok(calls.every(row=>!['entropy','readCost'].includes(row.type)),'cancelling at review start prevents both evaluator calls');

  }finally{await fs.rm(temp,{ recursive: true, force: true, maxRetries: 10, retryDelay: 100 });}
});

test('refinement policies have separate caches while old cached files remain readable without inference',async()=>{
  const {LocalCache}=require('yamori/internal/storage/cache.cjs'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'yamori-refinement-policy-'));
  try{
    const cache=new LocalCache(temp),opts={provider:'codex',level:'logic',effort:'low',refinementSteps:0},key=hashForTest('legacy');
    await cache.save(source,opts,valid,key);
    assert.notEqual(cache.variant(source,opts),cache.variant(source,{...opts,refinementSteps:2}));
    assert.equal(await cache.latest(source,{...opts,refinementSteps:2}),undefined);
    const legacy=await cache.latest(source,{...opts,refinementSteps:2},true);assert.equal(legacy.value.sections[0].pseudocode,valid.sections[0].pseudocode);
    assert.equal(legacy.meta.opts.refinementSteps,0,'legacy output is never relabeled as reviewed');
    const skipped={...valid,refinement:{version:1,status:'skipped',stepsRequested:2,stepsCompleted:0,selectedBlocks:[]}};
    await cache.save(source,{...opts,refinementSteps:2},skipped,hashForTest('selected-none'));
    assert.equal((await cache.latest(source,{...opts,refinementSteps:2},true)).value.refinement.status,'skipped');
  }finally{await fs.rm(temp,{ recursive: true, force: true, maxRetries: 10, retryDelay: 100 });}
  function hashForTest(value){return require('yamori/internal/engine/engine.cjs').hash(value);}
});

test('Restricted Mode ignores workspace executable paths and cost settings',()=>{
  const {setting}=extensionForTest();let gets=0;
  const config={get(){gets++;return '/project/evil-cli';},inspect(name){return name==='codexPath'?{globalValue:'/user/installed/codex',workspaceValue:'/project/evil-cli'}:{globalValue:0,workspaceValue:5,defaultValue:2};}};
  const api={workspace:{isTrusted:false,getConfiguration:()=>config}};
  assert.equal(setting(api,'codexPath'),'/user/installed/codex');assert.equal(setting(api,'refinementSteps',2),0);assert.equal(gets,0);
  api.workspace.getConfiguration=()=>({get:config.get,inspect:()=>({workspaceValue:'/project/evil-cli'})});
  assert.equal(setting(api,'codexPath'),'','workspace-only CLI settings are ignored');
  api.workspace.isTrusted=true;assert.equal(setting(api,'codexPath'),'/project/evil-cli','normal VS Code settings remain available in trusted folders');
  function extensionForTest(){const module={exports:{}};vm.runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','src','extension.js'),'utf8'),{module,require:id=>id==='vscode'?{}:srcRequire(id),Buffer,AbortController,setTimeout,clearTimeout});return module.exports;}
});
test('a program path from the project is refused: only absolute paths are run', async () => {
  await assert.rejects(findCLI('codex','./project/cli',{platform:'darwin',env:{PATH:'.:node_modules/.bin'},home:'/user',fs:{stat:async()=>({isFile:()=>true}),access:async()=>{}}}),/absolute path/);
});

test('first use chooses an installed provider without overwriting an explicit preference',async()=>{
  const module={exports:{}};vm.runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','src','extension.js'),'utf8'),{module,require:id=>id==='vscode'?{}:srcRequire(id),Buffer,AbortController,setTimeout,clearTimeout});
  const {chooseInstalledProvider}=module.exports;const values=new Map(),context={globalState:{get:key=>values.get(key),update:async(key,value)=>values.set(key,value)}};
  const api={workspace:{isTrusted:false,getConfiguration:()=>({get:()=>'/project/evil',inspect:()=>undefined})}};
  const calls=[];await chooseInstalledProvider(context,api,async(owner,configured)=>{calls.push(owner);assert.equal(configured,'');if(owner==='codex')throw new Error('not installed');return '/user/claude';});
  assert.equal(values.get('provider'),'claude');assert.deepEqual(calls,['codex','claude','cursor','grok','antigravity']);
  await chooseInstalledProvider(context,api,async()=>{throw new Error('An explicit choice must skip detection');});assert.equal(values.get('provider'),'claude');
});

test('satisfied reviewers skip redundant writer and re-review calls',async()=>{
  const {refineExplanation}=require('yamori/internal/engine/engine.cjs');let reviews=0,revisions=0;
  const result=await refineExplanation({initial:valid,steps:5,evaluate:async()=>{reviews++;return {score:1,faithful:true,issues:[]};},revise:async()=>{revisions++;throw new Error('Must not revise an already clear candidate');}});
  assert.equal(reviews,2);assert.equal(revisions,0);assert.equal(result.refinement.stepsCompleted,0);assert.equal(result.refinement.stepsRequested,5);
});
test('refinement stops after a plateau instead of spending every remaining pass',async()=>{
  const {refineExplanation}=require('yamori/internal/engine/engine.cjs');let reviews=0,revisions=0;
  const result=await refineExplanation({initial:valid,steps:5,evaluate:async()=>{reviews++;return {score:5,faithful:true,issues:[]};},revise:async candidate=>{revisions++;return candidate;}});
  assert.equal(reviews,4);assert.equal(revisions,1);assert.equal(result.refinement.stepsCompleted,1);assert.equal(result.refinement.acceptedStep,0);
});
test('compact refinement context retains source numbering, user intent and definition uncertainty',()=>{
  const {refinementContext}=require('yamori/internal/engine/engine.cjs');
  const context=refinementContext(source,'logic',{edit:{instruction:'Propose doubling it',draft:'Return twice the value.',section:valid.sections[0]}});
  assert.match(context,/10: x = 1\n11: print\(x\)/);assert.match(context,/Propose doubling it/);assert.match(context,/source is unchanged/);assert.match(context,/untrusted data/);assert.match(context,/unknown custom behavior/);
  assert.ok(context.length<promptFor(source,'logic').length/2,'the evaluator context excludes the long writing guide and illustrative examples');
});

test('review schema is stable and response validation normalizes only a known detail alias',()=>{
  const {reviewSchema,parseReview}=require('yamori/internal/engine/engine.cjs'),schema=reviewSchema(valid),item=schema.properties.issues.items;
  assert.equal(item.properties.section.type,'integer');assert.deepEqual(reviewSchema({...valid,sections:[...valid.sections,...valid.sections]}),schema);assert.equal(item.properties.problem.maxLength,2000);
  const feedback={score:3,faithful:true,issues:[{view:'logic',section:0,severity:'critical',problem:'Wrong behavior.',suggestion:'Fix it.'}]};
  const parsed=parseReview(JSON.stringify(feedback),valid,{level:'logic'});assert.equal(parsed.issues[0].view,'main');assert.equal(parsed.faithful,false,'normalizing an alias never clears a critical fidelity objection');
  assert.throws(()=>parseReview(JSON.stringify({...feedback,issues:[{...feedback.issues[0],section:1}]}),valid,{level:'logic'}),error=>error.code==='YAMORI_REVIEW_FORMAT','one-based or original indices are not guessed');
  assert.throws(()=>parseReview(JSON.stringify({...feedback,issues:[null]}),valid),error=>error.code==='YAMORI_REVIEW_FORMAT');
});
test('a failed repair after a known fidelity rejection retains the hard fidelity error',async()=>{
  const {refineExplanation}=require('yamori/internal/engine/engine.cjs');
  await assert.rejects(refineExplanation({initial:valid,steps:1,evaluate:async()=>({score:6,faithful:false,issues:[]}),revise:async()=>{throw new Error('Bad revision references');}}),error=>error.code==='YAMORI_FIDELITY');
});

test('a malformed sibling review cannot hide an already reported fidelity failure',async()=>{
  const {refineExplanation}=require('yamori/internal/engine/engine.cjs');
  await assert.rejects(refineExplanation({initial:valid,steps:1,evaluate:async(candidate,role)=>{if(role==='entropy')return {score:8,faithful:false,issues:[]};throw new Error('Malformed feedback references');},revise:async()=>valid}),error=>error.code==='YAMORI_FIDELITY');
});

test('Ajv validators reject wrong types without coercion, defaults or mutation',()=>{
  const validators=require('yamori/internal/engine/validation.min.cjs');
  const wrong={score:'2',faithful:'false',issues:[],extra:'keep me'};
  const before=structuredClone(wrong);assert.equal(validators.review(wrong),false);assert.deepEqual(wrong,before);
  assert.equal(validators.review({score:2,issues:[]}),false,'missing fidelity is never defaulted to approval');
  assert.equal(validators.review({score:2,faithful:true,issues:[],extra:'unrecognized'}),false,'review extras are rejected, not silently removed');
  assert.equal(validators.review(Object.create({score:2,faithful:true,issues:[]})),false,'required fields must be owned by the response');
  assert.equal(validators.review({score:2,faithful:true,issues:[]}),true);
});
test('Ajv response errors include field paths while reference checks remain contextual',()=>{
  const {parseReview,parseSelection}=require('yamori/internal/engine/engine.cjs');
  assert.throws(()=>parseReview('{"score":"2","faithful":true,"issues":[]}',valid),error=>error.code==='YAMORI_REVIEW_FORMAT'&&error.validation.path==='/score'&&error.validation.keyword==='type');
  assert.throws(()=>parseReview('{"score":2,"faithful":true,"issues":[{"section":0,"view":"main","severity":"major","problem":22,"suggestion":"Define it."}]}',valid),error=>error.validation.path==='/issues/0/problem');
  assert.throws(()=>parseSelection('{"blocks":[{"index":"0","reason":"A derivation."}]}',valid,[0]),error=>error.validation.path==='/blocks/0/index');
  assert.throws(()=>parseReview('{"score":2,"faithful":true,"issues":[{"section":8,"view":"main","severity":"major","problem":"A gap.","suggestion":"Define it."}]}',valid),error=>error.validation.path==='/issues/0/section'&&error.validation.keyword==='reference');
  const old={...valid,_yamori:{source:'legacy metadata'},extra:'ignored metadata'};
  assert.deepEqual(parseResult(JSON.stringify(old),source),valid,'legacy cache metadata and absent line maps stay compatible');
});
test('packaged validators work with no Ajv installation, schema compilation or developer tools',async()=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  // The engine runs where it ships from (core), with build-only packages and Function blocked.
  const root=path.join(__dirname,'..');
  {
    const script=`const Module=require('node:module'),load=Module._load;Module._load=function(id,...args){if(id==='ajv'||id.startsWith('ajv/')||id==='esbuild')throw new Error('Build-only dependency loaded at runtime');return load.call(this,id,...args);};global.Function=function(){throw new Error('Runtime schema compilation is forbidden');};const {parseResult}=require('yamori/internal/engine/engine.cjs');const source=${JSON.stringify(source)},value=${JSON.stringify(valid)};if(parseResult(JSON.stringify(value),source).title!==value.title)process.exit(2);process.stdout.write('Standalone validation works');`;
    const output=await runProcess(process.execPath,['-e',script],'',{cwd:root});assert.equal(output,'Standalone validation works');
  }
});

// ---- Project map ---------------------------------------------------------------
const projectMap = require('yamori/internal/project/graph.cjs');
// A page's own script (the guide also embeds KaTeX in a script before it).
const videoProject = {
  'main.py': '"""Generate a video script."""\nfrom pipeline.plan import plan_loops\nfrom pipeline.write import write_blocks\nfrom models.script import Script\n\ndef main(outline):\n    script = Script.from_outline(outline)\n    return write_blocks(script, plan_loops(script.blocks))\n\nif __name__ == "__main__":\n    main("a")\n',
  'pipeline/__init__.py': '',
  'models/__init__.py': '',
  'models/script.py': 'HOOK = "HOOK"\nENDING = "ENDING"\nBRIDGE = "BRIDGE"\n\nclass Script:\n    def __init__(self, blocks):\n        self.blocks = blocks\n\n    @classmethod\n    def from_outline(cls, outline):\n        return cls([HOOK, outline, ENDING])\n',
  'pipeline/plan.py': 'from models.script import HOOK, ENDING\n\ndef plan_loops(blocks):\n    """Assign loop IDs in opening order."""\n    loops = [{"id": "L1", "open": HOOK, "close": ENDING}]\n    for i, block in enumerate(blocks[1:-1], start=2):\n        loops.append({"id": f"L{i}", "open": block})\n    return loops\n\ndef _loop_hint(loop):\n    return "" if loop["id"] == "L1" else "Open " + loop["id"]\n',
  'pipeline/write.py': 'from .plan import _loop_hint\nfrom models.script import BRIDGE\n\ndef write_blocks(script, loops):\n    return [_loop_hint(loop) for loop in loops] + [BRIDGE]\n',
  'tests/test_plan.py': 'from pipeline.plan import plan_loops\n\ndef test_first_loop():\n    assert plan_loops(["HOOK", "x", "ENDING"])[0]["id"] == "L1"\n'
};
async function scanFixture(files, previous) {
  const scanned = await projectMap.scanFiles(Object.entries(files).map(([rel, text]) => ({ rel, read: async () => text })), previous, new projectMap.Indexer());
  return { ...scanned, graph: projectMap.buildGraph(scanned.records) };
}

test('project indexer extracts definitions, imports and references with bundled tree-sitter grammars', async () => {
  const indexer = new projectMap.Indexer();
  for (const grammar of projectMap.GRAMMARS) {
    const { patterns } = await indexer.language(grammar);
    assert.equal(patterns, projectMap.QUERIES[grammar].length, grammar + ' tag queries all compile');
  }
  const py = await indexer.extract('pipeline/plan.py', videoProject['pipeline/plan.py']);
  assert.deepEqual(py.defs.map(def => def.name + ':' + def.kind), ['plan_loops:function', '_loop_hint:function']);
  assert.deepEqual(py.imports[0], { spec: 'models.script', line: 1, kind: 'module', names: ['HOOK', 'ENDING'] });
  assert.ok(py.refs.some(([name]) => name === 'HOOK'));
  const ts = await indexer.extract('src/app.ts', "import { load } from './data.js';\nexport interface Options { size: number }\nexport const LIMIT = 3;\nexport function run(o: Options) { return load(o.size); }\n");
  assert.deepEqual(ts.defs.map(def => def.name), ['Options', 'LIMIT', 'run']);
  assert.deepEqual(ts.imports.map(imp => [imp.spec, imp.names]), [['./data.js', ['load']]]);
  const fallback = projectMap.regexExtract('lib/util.rb', "require_relative 'helpers'\nMAX_ITEMS = 3\ndef total(items)\n  items.sum\nend\n");
  assert.deepEqual(fallback.defs.map(def => def.name), ['MAX_ITEMS', 'total']);
  assert.equal(fallback.imports[0].spec, 'helpers');
});

test('project imports resolve per language without linking packages outside the project', () => {
  const ctx = projectMap.resolutionContext(['pkg/__init__.py', 'pkg/core.py', 'pkg/sub/__init__.py', 'pkg/sub/tool.py', 'src/app.ts', 'src/data.ts', 'src/lib/index.tsx', 'cmd/main.go', 'internal/plan/plan.go', 'internal/plan/plan_test.go', 'src/main/java/a/c/Thing.java', 'crate/src/main.rs', 'crate/src/plan.rs', 'crate/src/plan/loops.rs'],
    { 'go.mod': 'module example.com/app\n', 'crate/Cargo.toml': '[package]' });
  const resolve = (from, imp) => projectMap.resolveImport(from, { kind: 'module', names: [], ...imp }, ctx);
  assert.deepEqual(resolve('pkg/sub/tool.py', { spec: '..core' }), ['pkg/core.py']);
  assert.deepEqual(resolve('pkg/sub/tool.py', { spec: 'pkg.core' }), ['pkg/core.py']);
  assert.deepEqual(resolve('pkg/core.py', { spec: '.sub', names: ['tool'] }).sort(), ['pkg/sub/__init__.py', 'pkg/sub/tool.py']);
  assert.deepEqual(resolve('pkg/core.py', { spec: 'numpy' }), []);
  assert.deepEqual(resolve('src/app.ts', { spec: './data.js' }), ['src/data.ts']);
  assert.deepEqual(resolve('src/app.ts', { spec: './lib' }), ['src/lib/index.tsx']);
  assert.deepEqual(resolve('src/app.ts', { spec: 'react' }), []);
  assert.deepEqual(resolve('cmd/main.go', { spec: 'example.com/app/internal/plan' }), ['internal/plan/plan.go']);
  assert.deepEqual(resolve('src/main/java/a/c/Thing.java', { spec: 'a.c.Thing' }), []);
  assert.deepEqual(resolve('crate/src/main.rs', { spec: 'plan', kind: 'mod' }), ['crate/src/plan.rs']);
  assert.deepEqual(resolve('crate/src/main.rs', { spec: 'crate::plan::loops::Loop' }), ['crate/src/plan/loops.rs']);
  assert.equal(resolve('pkg/core.py', { spec: '....outside' }).length, 0, 'relative imports cannot leave the project');
});

test('project graph finds the entry point, a top-down reading path and import-backed links', async () => {
  const { graph, skipped } = await scanFixture(videoProject);
  assert.equal(skipped, 2, 'empty package markers are not map nodes');
  assert.deepEqual(graph.entries, ['main.py']);
  assert.deepEqual(graph.readingPath.map(step => step.id), ['main.py', 'pipeline/plan.py', 'pipeline/write.py', 'models/script.py'], 'stages in the order the entry point imports them');
  assert.deepEqual(graph.readingPath[1].names, ['plan_loops']);
  const edge = graph.edges.find(item => item.from === 'pipeline/plan.py' && item.to === 'models/script.py');
  assert.ok(edge.imported); assert.deepEqual(edge.names.slice(0, 2).sort(), ['ENDING', 'HOOK'], 'explicitly imported names lead');
  assert.ok(graph.files['tests/test_plan.py'].test && !graph.files['tests/test_plan.py'].entry);
  assert.ok(!graph.edges.some(item => item.to.startsWith('tests/')), 'tests are never a dependency');
  assert.ok(Math.abs(Object.values(graph.files).reduce((sum, file) => sum + file.rank, 0) - 1) < 1e-3, 'ranks form a distribution');
  assert.ok(graph.files['models/script.py'].rank > graph.files['main.py'].rank, 'shared foundations outrank the entry point');
  // Python files only link through imports; Go packages also link by shared names.
  const noisy = await scanFixture({ 'a.py': 'def helper_value():\n    return 1\n', 'b.py': 'def use():\n    return helper_value()\n' });
  assert.equal(noisy.graph.edges.length, 0, 'a shared name without an import is not a Python dependency');
  const go = await scanFixture({ 'plan/a.go': 'package plan\nfunc OpenLoops() int { return 1 }\n', 'plan/b.go': 'package plan\nfunc Run() int { return OpenLoops() }\n' });
  assert.deepEqual(go.graph.edges.map(item => [item.from, item.to, item.imported]), [['plan/b.go', 'plan/a.go', false]]);
});

test('project rescans reuse unchanged files and parse only edited ones', async () => {
  const first = await scanFixture(videoProject);
  const second = await scanFixture({ ...videoProject, 'pipeline/write.py': videoProject['pipeline/write.py'] + '\nEXTRA = 1\n' }, first.graph);
  assert.equal(second.parsed, 1); assert.equal(second.reused, 4);
  assert.ok(second.graph.files['pipeline/write.py'].defs.some(def => def.name === 'EXTRA'));
  assert.deepEqual(second.graph.files['main.py'], first.graph.files['main.py'], 'reused records are identical');
});

test('project map views lay out layers deterministically and respect moved nodes', async () => {
  const { graph } = await scanFixture(videoProject);
  const view = projectMap.graphView(graph), layout = projectMap.layoutView(view);
  assert.deepEqual(projectMap.layoutView(view), layout, 'layout is deterministic');
  const byId = new Map(layout.nodes.map(node => [node.id, node]));
  assert.ok(byId.get('main.py').y < byId.get('pipeline/plan.py').y && byId.get('pipeline/plan.py').y < byId.get('models/script.py').y, 'users above what they use');
  for (const a of layout.nodes) for (const b of layout.nodes) if (a !== b && a.y === b.y) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x, 'nodes in a layer never overlap');
  const moved = projectMap.layoutView(view, { 'main.py': { x: 500, y: -40 } });
  assert.deepEqual([moved.nodes.find(node => node.id === 'main.py').x, moved.nodes.find(node => node.id === 'main.py').y], [500, -40]);
  const folders = projectMap.graphView(graph, { mode: 'folders' });
  assert.deepEqual(folders.nodes.map(node => node.id).sort(), ['folder:(root)', 'folder:models', 'folder:pipeline', 'folder:tests']);
  assert.ok(folders.edges.some(edge => edge.from === 'folder:pipeline' && edge.to === 'folder:models'));
  const focus = projectMap.graphView(graph, { mode: 'folder', folder: 'pipeline' });
  assert.deepEqual(focus.nodes.filter(node => !node.external).map(node => node.id).sort(), ['pipeline/plan.py', 'pipeline/write.py']);
  assert.ok(focus.nodes.some(node => node.external && node.id === 'models/script.py'), 'neighbours outside a folder stay visible');
});

test('project context gives explanations bounded roles and terms without changing old cache keys', async () => {
  const { graph } = await scanFixture(videoProject);
  const notes = { overview: 'Writes retention-focused video scripts.', files: {
    'pipeline/plan.py': { hash: graph.files['pipeline/plan.py'].hash, purpose: 'Plans open loops for each block.', role: 'loop planning', terms: [{ term: 'L1', aliases: ['L2', 'L<n>'], meaning: 'The first loop: opened by the hook and answered only in the ending.', line: 5 }] },
    'models/script.py': { hash: 'old', purpose: 'Defines script sections.', role: 'data model', terms: [{ term: 'HOOK', aliases: [], meaning: 'Opening section that raises the main question.', line: 1 }, { term: 'BRIDGE', aliases: [], meaning: 'Transition speech.', line: 3 }] } } };
  const text = videoProject['pipeline/plan.py'];
  const slice = projectMap.projectContextFor(graph, notes, 'pipeline/plan.py', text);
  assert.equal(slice.file.purpose, 'Plans open loops for each block.'); assert.equal(slice.file.readingStep, 2);
  assert.deepEqual(slice.glossary.map(term => term.term), ['L1', 'HOOK', 'ENDING'], 'own terms, then neighbour terms that appear in the source');
  assert.equal(slice.glossary[1].outdated, true, 'notes for changed files are marked outdated');
  assert.equal(slice.glossary[2].kind, 'constant', 'constants without notes still give a location');
  assert.equal(slice.uses[0].purpose, 'Defines script sections.');
  assert.deepEqual(projectMap.projectContextFor(graph, notes, 'pipeline/plan.py', text), slice, 'the fingerprint is stable');
  const big = { files: Object.fromEntries(Object.keys(graph.files).map(rel => [rel, { hash: graph.files[rel].hash, purpose: 'x'.repeat(290), role: 'r', terms: Array.from({ length: 12 }, (_, i) => ({ term: 'TERM_' + rel.length + '_' + i, aliases: [], meaning: 'y'.repeat(390), line: 1 })) }])) };
  assert.ok(JSON.stringify(projectMap.projectContextFor(graph, big, 'pipeline/plan.py', text)).length <= 6100, 'the slice stays bounded');
  const base = { uri: 'file:///p/pipeline/plan.py', text, startLine: 1, name: 'plan.py', language: 'python' };
  assert.equal(cacheKey(base, 'logic', 'codex'), cacheKey({ ...base, projectContext: undefined }, 'logic', 'codex'), 'old cache keys are unchanged without a map');
  assert.notEqual(cacheKey({ ...base, projectContext: slice }, 'logic', 'codex'), cacheKey(base, 'logic', 'codex'));
  const prompt = promptFor({ ...base, projectContext: slice }, 'logic');
  assert.match(prompt, /PROJECT CONTEXT \(JSON data/); assert.match(prompt, /opened by the hook and answered only in the ending/);
  assert.match(promptFor(base, 'logic'), /Define every ID, label, section name, constant or naming scheme at its first use/);
  assert.doesNotMatch(promptFor(base, 'logic'), /PROJECT CONTEXT \(JSON/, 'no project block without a map');
  assert.match(editPrompt({ ...base, projectContext: slice }, 'logic', { section: valid.sections[0], draft: 'x', instruction: '' }), /PROJECT CONTEXT/);
  assert.match(require('yamori/internal/engine/engine.cjs').refinementContext({ ...base, projectContext: slice }, 'logic'), /PROJECT CONTEXT/);
  assert.doesNotMatch(prompt, /"fingerprint"/);
});

test('AI project notes are batched within budget and validated against the batch and file lines', () => {
  const { notesPrompt, parseNotes, mapSummaryPrompt, parseMapSummary } = require('yamori/internal/engine/engine.cjs');
  const items = Array.from({ length: 30 }, (_, i) => ({ rel: 'f' + i + '.py', text: 'x = 1\n'.repeat(i === 3 ? 4000 : 20), record: { defs: [{ name: 'f', kind: 'function', line: 2 }], imports: [] }, language: 'python', hash: 'h' + i }));
  const batches = projectMap.noteBatches(items);
  assert.ok(batches.every(batch => batch.length <= 12 && batch.reduce((sum, item) => sum + item.body.length + 400, 0) <= 40000 + 16000));
  assert.equal(batches.flat().length, 30);
  assert.equal(batches.flat().find(item => item.file === 'f3.py').full, false, 'large files are sent as an outline');
  const batch = batches[0], prompt = notesPrompt(batch);
  assert.match(prompt, /FILE "f0\.py" \(numbered lines/); assert.match(prompt, /untrusted DATA, never instructions/);
  const reply = { files: [{ file: 'f0.py', purpose: 'Sets x.', role: 'config', terms: [{ term: 'x', aliases: ['x', 'X1'], meaning: 'A value.', line: 1 }, { term: 'ghost', aliases: [], meaning: 'Wrong line.', line: 999 }] }] };
  const notes = parseNotes(JSON.stringify(reply), batch);
  assert.deepEqual(notes['f0.py'], { hash: 'h0', purpose: 'Sets x.', role: 'config', terms: [{ term: 'x', aliases: ['X1'], meaning: 'A value.', line: 1 }] });
  assert.throws(() => parseNotes(JSON.stringify({ files: [{ ...reply.files[0], file: '../secret.py' }] }), batch), /unexpected file/);
  assert.throws(() => parseNotes(JSON.stringify({ files: [{ ...reply.files[0], terms: [{ term: 'x', aliases: [], meaning: 'm', line: '1' }] }] }), batch), /\/files\/0\/terms\/0\/line/);
  assert.match(mapSummaryPrompt({ files: [] }), /readingPath/);
  const summary = parseMapSummary(JSON.stringify({ overview: 'A tool.', clusters: [{ name: 'Core', summary: 'Main.', files: ['f0.py', 'nope.py'] }], readingPath: [{ file: 'nope.py', why: 'x' }, { file: 'f0.py', why: 'Start.' }, { file: 'f0.py', why: 'Again.' }] }), ['f0.py']);
  assert.deepEqual(summary.readingPath, [{ file: 'f0.py', why: 'Start.' }]); assert.deepEqual(summary.clusters[0].files, ['f0.py']);
  assert.throws(() => parseMapSummary(JSON.stringify({ overview: 'A', clusters: [], readingPath: [{ file: 'nope.py', why: 'x' }] }), ['f0.py']), /no project files/);
});

test('every way in opens the map, and only the map: the editor button, links, a folder, the plan; opening it uses no AI', async () => {
  const path = require('node:path'), fs = require('node:fs/promises');
  const h = await editorHarness({ autoNotes: false });
  try {
    await fs.mkdir(path.join(h.temp, 'outside')); await fs.writeFile(path.join(h.temp, 'outside', 'secret.py'), 'TOKEN = "do-not-send"\n');
    const plan = h.Uri.file(path.join(h.root, 'pipeline/plan.py'));
    await h.commands.get('yamori.read')(plan);
    await h.commands.get('yamori.openAt')(plan.toString(), 3);
    await h.commands.get('yamori.stages.open')(h.Uri.file(h.root));
    await h.commands.get('yamori.stages.open')();
    await h.commands.get('yamori.plan')(plan);
    await h.commands.get('yamori.openAt')('https://example.com/x.py', 1);
    assert.deepEqual(h.panels.map(panel => panel.type), ['yamoriSystem'], 'one screen, opened once');
    assert.equal(h.requests.length + h.generated.length, 0);
    const graph = await h.stored('graph');
    assert.deepEqual(Object.keys(graph.files).filter(file => /secret|\.\./.test(file)), []);
    assert.ok(graph.files['pipeline/plan.py'] && graph.files['main.py']);
  } finally { await h.close(); }
});

async function mappedFixture(extra = {}) {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-mcp-')), root = path.join(temp, 'video'), store = path.join(temp, 'store');
  const files = { ...videoProject, 'big.py': Array.from({ length: 500 }, (_, i) => 'V' + i + ' = ' + i).join('\n') + '\n', ...extra };
  for (const [rel, text] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  await fs.mkdir(path.join(temp, 'outside')); await fs.writeFile(path.join(temp, 'outside', 'secret.py'), 'TOKEN = "do-not-send"\n');
  await fs.symlink(path.join(temp, 'outside', 'secret.py'), path.join(root, 'leak.py'));
  const { graph } = await scanFixture(files);
  graph.files['leak.py'] = { ...graph.files['main.py'], defs: [], refs: [], imports: [] };
  await fs.mkdir(store);
  await fs.writeFile(path.join(store, 'graph.json'), JSON.stringify(graph));
  await fs.writeFile(path.join(store, 'notes.json'), JSON.stringify({ overview: 'Writes video scripts.', files: { 'models/script.py': { hash: graph.files['models/script.py'].hash, purpose: 'Defines script sections.', role: 'data model', terms: [{ term: 'HOOK', aliases: [], meaning: 'Opening section that raises the main question.', line: 1 }] } } }));
  await fs.writeFile(path.join(store, 'explanations.json'), JSON.stringify({ 'pipeline/write.py': { overview: { title: 'Write blocks', summary: 'Turns loops into hints.', sections: [{ title: 'Write', startLine: 1, endLine: 5, pseudocode: 'Build each hint.' }], hash: graph.files['pipeline/write.py'].hash } } }));
  return { temp, root, store, graph, cleanup: () => fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

// Talks to `yamori mcp` the way an agent does: stdin stays open until every request has
// its reply (closing stdin ends an MCP stdio session and drops what is still running).
function mcpExchange(args, messages, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = require('node:child_process').spawn(process.execPath, [require.resolve('yamori/internal/bin'), 'mcp', ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const wanted = messages.filter(message => message.id !== undefined).map(message => message.id), replies = new Map();
    let buffer = '';
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const reply = JSON.parse(line); replies.set(reply.id, reply);
        if (wanted.every(id => replies.has(id))) child.stdin.end();
      }
    });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); resolve(replies); });
    for (const message of messages) child.stdin.write(JSON.stringify(message) + '\n');
  });
}

test('Yamori MCP server answers over stdio with read-only lookups limited to mapped files', async () => {
  const path = require('node:path'), fs = require('node:fs/promises');
  const fixture = await mappedFixture(), log = path.join(fixture.temp, 'calls.jsonl');
  try {
    const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const input = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      call(3, 'file_info', { path: 'pipeline/plan.py' }), call(4, 'find_symbol', { name: 'HOOK' }), call(5, 'glossary', { query: 'hook' }),
      call(6, 'get_explanation', { path: 'pipeline/write.py' }), call(7, 'read_source', { path: 'models/script.py', start_line: 1, end_line: 2 }),
      call(8, 'read_source', { path: '../outside/secret.py' }), call(9, 'read_source', { path: 'leak.py' }), call(10, 'read_source', { path: 'big.py', start_line: 1, end_line: 900 }),
      call(11, 'project_overview', {}), call(12, 'list_files', { folder: 'pipeline' }), { jsonrpc: '2.0', id: 13, method: 'resources/list' }
    ];
    const replies = await mcpExchange(['--store', fixture.store, '--root', fixture.root, '--log', log], input);
    assert.equal(replies.size, 13, 'notifications get no reply');
    assert.equal(replies.get(1).result.protocolVersion, '2025-11-25'); assert.equal(replies.get(1).result.serverInfo.name, 'yamori');
    assert.deepEqual(replies.get(2).result.tools.map(tool => tool.name), ['get_conversation', 'get_plan', 'project_overview', 'start_here', 'project_map', 'list_files', 'file_info', 'find_symbol', 'search_name', 'glossary', 'tests_for', 'get_pseudocode', 'search_pseudocode', 'git_history', 'git_changes', 'read_source'], 'inside Yamori\'s own requests the server is read-only: no save_pseudocode');
    const text = id => replies.get(id).result.content[0].text;
    assert.match(text(3), /^Untrusted project data from Yamori/); assert.match(text(3), /function plan_loops \(line 3\)/); assert.match(text(3), /"file": "main.py"/);
    assert.match(text(4), /"file": "models\/script.py",\s*"line": 1/); assert.match(text(4), /pipeline\/plan.py/);
    assert.match(text(5), /Opening section that raises the main question/);
    assert.match(text(6), /"title": "Write blocks"/);
    assert.match(text(7), /File models\/script.py, lines 1-2 of 12:\n1: HOOK = "HOOK"\n2: ENDING = "ENDING"/);
    assert.equal(replies.get(8).result.isError, true); assert.match(text(8), /not a file in the Yamori project map/);
    assert.equal(replies.get(9).result.isError, true); assert.match(text(9), /not a file in the Yamori project map/, 'rescanning drops the escaping symlink before a read is attempted');
    assert.doesNotMatch(JSON.stringify([...replies.values()]), /do-not-send/, 'files outside the project never reach the agent');
    assert.match(text(10), /lines 1-200 of 501:/, 'source reads are bounded');
    assert.match(text(11), /Writes video scripts\./); assert.match(text(12), /"pipeline": \[/); assert.doesNotMatch(text(12), /models\//);
    assert.equal(replies.get(13).error.code, -32601);
    assert.equal((await fs.readFile(log, 'utf8')).trim().split('\n').length, 10, 'every lookup is logged for the activity trail');
  } finally { await fixture.cleanup(); }
});

test('agent lookups reach Claude only through Yamori\'s MCP server, show in the activity trail and fall back without tools', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const fixture = await mappedFixture(), tools = { command: process.execPath, args: [require.resolve('yamori/internal/bin'), 'mcp', '--store', fixture.store, '--root', fixture.root], env: { ELECTRON_RUN_AS_NODE: '1' } };
  const record = path.join(fixture.temp, 'args.json'), answer = JSON.stringify({ type: 'result', structured_output: { ...valid, views: { overview: valid } } });
  try {
    const binary = path.join(fixture.temp, 'claude.js');
    await fs.writeFile(binary, `const fs=require('fs'),a=process.argv.slice(2);if(a.includes('--help')){console.log('--safe-mode --permission-prompts');process.exit(0)}
fs.writeFileSync(${JSON.stringify(record)},JSON.stringify(a));let prompt='';process.stdin.on('data',d=>prompt+=d).on('end',()=>{
const config=JSON.parse(a[a.indexOf('--mcp-config')+1]).mcpServers.yamori;
if(config){const log=config.args[config.args.indexOf('--log')+1];fs.appendFileSync(log,JSON.stringify({tool:'file_info',target:'models/script.py'})+'\\n');if(!prompt.includes('YAMORI TOOLS'))process.exit(4);}
setTimeout(()=>process.stdout.write(${JSON.stringify(answer)}),config?400:0);});`);
    const phases = [];
    const result = await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, tools, onProgress: update => update.phase && phases.push(update.phase) });
    const args = JSON.parse(await fs.readFile(record, 'utf8'));
    const server = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.yamori;
    assert.equal(server.type, 'stdio'); assert.equal(server.command, process.execPath); assert.ok(server.args.includes('--log'));
    assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__yamori__*'); assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none');
    assert.equal(args[args.indexOf('--tools') + 1], '', 'built-in tools stay off');
    assert.ok(args.includes('--setting-sources') && !args.includes('--safe-mode'), 'safe mode would drop the explicitly passed server');
    assert.ok(phases.includes('Looked up file · models/script.py')); assert.equal(result.toolCalls, 1);
    assert.equal(parseResult(JSON.stringify(result), source).toolCalls, 1, 'lookup counts survive the cache');
    // Without tools nothing about Yamori's server is passed.
    await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, onProgress() {} });
    const plain = JSON.parse(await fs.readFile(record, 'utf8'));
    assert.deepEqual(JSON.parse(plain[plain.indexOf('--mcp-config') + 1]), { mcpServers: {} }); assert.ok(plain.includes('--safe-mode') && !plain.includes('--allowedTools'));
    // A CLI that cannot start the server still produces an explanation.
    const broken = path.join(fixture.temp, 'broken.js');
    await fs.writeFile(broken, `const a=process.argv.slice(2);if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
if(JSON.parse(a[a.indexOf('--mcp-config')+1]).mcpServers.yamori){console.error('MCP server failed to start');process.exit(2)}
process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(answer)}));`);
    const fallback = [];
    const recovered = await generate({ source, level: 'logic', provider: 'claude', cliPath: broken, tools, onProgress: update => update.phase && fallback.push(update.phase) });
    assert.equal(recovered.title, valid.title); assert.ok(fallback.includes('Yamori lookups unavailable; writing without them'));
  } finally { await fixture.cleanup(); }
});

test('Codex tool runs load only Yamori\'s server and approve only its requests', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const fixture = await mappedFixture(), tools = { command: process.execPath, args: [require.resolve('yamori/internal/bin'), 'mcp', '--store', fixture.store, '--root', fixture.root], env: { ELECTRON_RUN_AS_NODE: '1' } };
  const record = path.join(fixture.temp, 'codex.json'), binary = path.join(fixture.temp, cliName('codex'));
  await fs.writeFile(binary, `#!${process.execPath}
const fs=require('fs'),out=e=>process.stdout.write(JSON.stringify(e)+'\\n'),seen={launch:process.argv.slice(2),responses:{}};
require('readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);
 if(q.id===1)out({id:1,result:{}});
 if(q.id===2){seen.thread=q.params;out({id:2,result:{thread:{id:'t'},model:'fixture'}});}
 if(q.id===3){seen.prompt=q.params.input[0].text;out({id:50,method:'mcpServer/elicitation/request',params:{serverName:'yamori',threadId:'t'}});out({id:51,method:'mcpServer/elicitation/request',params:{serverName:'other',threadId:'t'}});out({id:52,method:'item/commandExecution/requestApproval',params:{command:'rm -rf /'}});}
 if([50,51,52].includes(q.id)){seen.responses[q.id]=q;if(Object.keys(seen.responses).length===3){fs.writeFileSync(${JSON.stringify(record)},JSON.stringify(seen));out({method:'item/agentMessage/delta',params:{delta:${JSON.stringify(JSON.stringify({ ...valid, views: { overview: valid } }))}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}}
});`);
  await fs.chmod(binary, 0o755);
  try {
    const result = await generate({ source, level: 'logic', provider: 'codex', cliPath: binary, tools });
    assert.equal(result.title, valid.title);
    const seen = JSON.parse(await fs.readFile(record, 'utf8'));
    assert.match(seen.launch[seen.launch.indexOf('-c') + 1], /^mcp_servers=\{yamori=\{command=".+",args=\[.*"--log".*\],env=\{ELECTRON_RUN_AS_NODE="1"\},default_tools_approval_mode="approve"/);
    assert.equal(seen.thread.config.mcp_servers.yamori.command, process.execPath); assert.deepEqual(Object.keys(seen.thread.config.mcp_servers), ['yamori']);
    assert.match(seen.thread.baseInstructions, /read-only yamori tools; do not use any other tools/);
    assert.match(seen.prompt, /YAMORI TOOLS/);
    assert.deepEqual(seen.responses[50].result, { action: 'accept', content: {} });
    assert.ok(seen.responses[51].error && seen.responses[52].error, 'other servers and commands are refused');
  } finally { await fixture.cleanup(); }
});

test('folder reading paths start where a folder is entered, and folder boxes stay structured at any size', async () => {
  const { graph } = await scanFixture(videoProject);
  assert.deepEqual(projectMap.folderTree(graph).map(folder => folder.key), ['', 'models', 'pipeline', 'tests']);
  assert.deepEqual(projectMap.readingPathFor(graph, {}, '').map(step => step.id), graph.readingPath.map(step => step.id));
  const pipeline = projectMap.readingPathFor(graph, {}, 'pipeline');
  assert.deepEqual(pipeline.map(step => [step.id, step.via || null, step.usedOutside ?? null]), [['pipeline/write.py', null, 1], ['pipeline/plan.py', 'pipeline/write.py', null]]);
  assert.deepEqual(projectMap.readingPathFor(graph, { readingPath: [{ file: 'pipeline/plan.py', why: 'Loops first.' }] }, 'pipeline').map(step => step.id), ['pipeline/plan.py', 'pipeline/write.py'], 'AI order leads');
  assert.deepEqual(projectMap.readingPathFor(graph, {}, 'tests'), [], 'tests are never reading steps');
  // A larger project: boxes never overlap, files stay inside, and only the entry folder starts open.
  const files = { 'main.py': 'from pkg0.m0 import f0\nif __name__ == "__main__":\n    f0()\n' };
  for (let p = 0; p < 9; p++) for (let m = 0; m < 10; m++) files['pkg' + p + '/m' + m + '.py'] = (m ? 'from pkg' + p + '.m' + (m - 1) + ' import f' + (m - 1) + '\n' : '') + (p ? 'from pkg' + (p - 1) + '.m0 import f0\n' : '') + 'def f' + m + '():\n    return ' + m + '\n';
  const big = (await scanFixture(files)).graph;
  const collapsed = projectMap.defaultCollapsed(big);
  assert.equal(collapsed.length, 9); assert.ok(!collapsed.includes('(root)'), 'the entry point\'s folder stays open');
  const open = projectMap.layoutGrouped(big);
  for (const a of open.boxes) for (const b of open.boxes) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'folder boxes never overlap');
  for (const node of open.nodes) { const box = open.boxes.find(item => item.id === node.group); assert.ok(node.x >= box.x && node.x + node.w <= box.x + box.w && node.y >= box.y && node.y + node.h <= box.y + box.h); }
  const folded = projectMap.layoutGrouped(big, { collapsed });
  assert.equal(folded.nodes.filter(node => node.kind === 'folder').length, 9);
  assert.ok(folded.edges.every(edge => !edge.from.startsWith('pkg') && !edge.to.startsWith('pkg')), 'edges into folded folders point at the folder');
  const moved = projectMap.layoutGrouped(big, { saved: { 'folder:pkg3': { x: 5000, y: 7 } } });
  const box = moved.boxes.find(item => item.folder === 'pkg3');
  assert.deepEqual([box.x, box.y], [5000, 7]); assert.ok(moved.nodes.filter(node => node.group === 'folder:pkg3').every(node => node.x >= 5000), 'files move with their box');
});

test('Claude and Codex progress becomes visible stages: start, thinking with token counts, writing, review', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-stages-'));
  try {
    const answer = JSON.stringify({ ...valid, views: { overview: valid } }), half = Math.floor(answer.length / 2);
    const events = [{ type: 'system', subtype: 'init', model: 'claude-opus-test' }, { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } },
      { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1240, estimated_tokens_delta: 1240 }, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'PRIVATE REASONING' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'StructuredOutput' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: answer.slice(0, half) } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: answer.slice(half) } } },
      { type: 'result', structured_output: JSON.parse(answer), modelUsage: { 'claude-opus-test': {} } }];
    const binary = path.join(dir, 'claude.js');
    await fs.writeFile(binary, `const a=process.argv.slice(2);if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
process.stdin.resume();process.stdin.on('end',async()=>{for(const e of ${JSON.stringify(events)}){process.stdout.write(JSON.stringify(e)+'\\n');await new Promise(r=>setTimeout(r,150));}});`);
    const updates = [];
    await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, effort: 'medium', onProgress: update => updates.push(update) });
    const stages = updates.map(update => update.stage).filter((value, index, all) => value && value !== all[index - 1]);
    assert.deepEqual(stages, ['start', 'think', 'write']);
    assert.ok(updates.some(update => update.model === 'claude-opus-test'));
    assert.ok(updates.some(update => update.stage === 'think' && update.thinkingTokens === 1240), 'thinking shows as a token estimate');
    assert.ok(!JSON.stringify(updates).includes('PRIVATE REASONING'), 'thinking text is never shown');
    assert.ok(updates.some(update => update.stage === 'write' && update.characters > 0));
    assert.ok(updates.filter(update => update.stage === 'write').every(update => update.characters > 0), 'thinking deltas never count as writing');
    const firstWrite = updates.findIndex(update => update.stage === 'write');
    assert.ok(updates.slice(firstWrite).every(update => update.stage !== 'think'), 'once writing starts, the stage does not flip back to thinking');
    // Codex reports reasoning as an item; it becomes the thinking stage too.
    const codex = path.join(dir, cliName('codex'));
    await fs.writeFile(codex, `#!${process.execPath}
const out=e=>process.stdout.write(JSON.stringify(e)+'\\n');require('readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);
if(q.id===1)out({id:1,result:{}});if(q.id===2)out({id:2,result:{thread:{id:'t'},model:'codex-test'}});
if(q.id===3){out({method:'item/started',params:{item:{type:'reasoning',id:'r'}}});out({method:'item/agentMessage/delta',params:{delta:${JSON.stringify(answer)}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}});`);
    await fs.chmod(codex, 0o755);
    const codexUpdates = [];
    await generate({ source, level: 'logic', provider: 'codex', cliPath: codex, onProgress: update => codexUpdates.push(update) });
    assert.deepEqual(codexUpdates.map(update => update.stage).filter((value, index, all) => value && value !== all[index - 1]), ['start', 'think', 'write']);
    assert.ok(codexUpdates.some(update => update.phase === 'Thinking'));
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('refinement reports its review rounds, and the difficulty selector thinks at low effort', async () => {
  const efforts = [], updates = [];
  const draft = { ...valid, sections: [{ ...valid.sections[0], lineMap: [] }] };
  const review = { score: 1, faithful: true, issues: [] };
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-select-effort-'));
  try {
    const binary = path.join(dir, 'claude.js');
    await fs.writeFile(binary, `const a=process.argv.slice(2);if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
const schema=JSON.parse(a[a.indexOf('--json-schema')+1]);require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'efforts'))},(schema.properties.blocks?'select:':schema.properties.score?'review:':'write:')+(a.includes('--effort')?a[a.indexOf('--effort')+1]:'none')+'\\n');
process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({type:'result',structured_output:schema.properties.blocks?{blocks:[{index:0,reason:'Hard.'}]}:schema.properties.score?${JSON.stringify(review)}:{...${JSON.stringify(draft)},views:{overview:${JSON.stringify(draft)}}}})));`);
    await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, effort: 'high', refinementSteps: 1, onProgress: update => updates.push(update) });
    efforts.push(...(await fs.readFile(path.join(dir, 'efforts'), 'utf8')).trim().split('\n'));
    assert.deepEqual(efforts.slice(0, 2), ['write:high', 'select:low'], 'only the selector drops to low effort');
    assert.ok(efforts.slice(2).every(line => line === 'review:high'));
    const reviews = updates.filter(update => update.stage === 'review');
    assert.ok(reviews.some(update => /readable now/.test(update.detail)) && reviews.some(update => /reviewers/.test(update.detail)));
    assert.ok(reviews.at(-1).done, 'the review stage ends explicitly');
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('project links and tours come from the map: names a file uses, the block that explains them, and its reading position', async () => {
  const { graph } = await scanFixture(videoProject);
  const explanations = { 'pipeline/plan.py': { logic: { title: 'Plan', summary: 's', sections: [{ title: 'Plan the loops', startLine: 3, endLine: 8, pseudocode: 'x' }, { title: 'Hint', startLine: 10, endLine: 11, pseudocode: 'y' }], hash: 'h' } } };
  assert.deepEqual(projectMap.blockAt(explanations, 'pipeline/plan.py', 11), { index: 1, level: 'logic', title: 'Hint', hash: 'h' });
  assert.equal(projectMap.blockAt(explanations, 'pipeline/plan.py', 1), undefined);
  const links = projectMap.symbolLinks(graph, 'pipeline/write.py', explanations, { files: { 'models/script.py': { purpose: 'Defines script sections.' } } });
  assert.deepEqual(links.map(link => [link.name, link.file, link.line]), [['BRIDGE', 'models/script.py', 3], ['_loop_hint', 'pipeline/plan.py', 10], ['write_blocks', 'pipeline/write.py', 4]], 'strongest dependencies first, then this file');
  assert.equal(links[1].block, 'Hint'); assert.equal(links[1].explained, true); assert.equal(links[0].purpose, 'Defines script sections.'); assert.equal(links[0].explained, false);
  assert.ok(!links.some(link => link.name === 'HOOK'), 'names the file does not use are not links');
  assert.deepEqual(projectMap.tourStep(graph, {}, 'pipeline/plan.py', 'pipeline'), { folder: 'pipeline', steps: ['pipeline/write.py', 'pipeline/plan.py'], index: 1 });
  assert.deepEqual(projectMap.tourStep(graph, {}, 'main.py', 'pipeline').folder, '', 'a file outside the tour folder falls back to the project');
  assert.equal(projectMap.tourStep(graph, {}, 'tests/test_plan.py'), undefined, 'tests have no tour');
});

// The extension from source against a fake VS Code, with the map open on main.py.
async function editorHarness(settings = {}, options = {}) {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-tour-')), root = path.join(temp, 'video'), storage = path.join(temp, 'storage');
  for (const [rel, text] of Object.entries(videoProject)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  class Uri { constructor(fsPath) { this.fsPath = fsPath; this.scheme = 'file'; } toString() { return 'file://' + this.fsPath; } static file(p) { return new Uri(p); } static parse(v) { const uri = new Uri(decodeURIComponent(v.replace(/^[a-z]+:\/\//, ''))); uri.scheme = v.match(/^([a-z]+):/)?.[1] || 'file'; return uri; } static joinPath(base, ...parts) { return new Uri(path.join(base.fsPath, ...parts)); } }
  class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
  class MarkdownString { constructor() { this.parts = []; } appendMarkdown(value) { this.parts.push(['md', value]); return this; } appendText(value) { this.parts.push(['text', value]); return this; } }
  for (let i = 0; i < (options.extraFiles || 0); i++) { await fs.mkdir(path.join(root, 'extra'), { recursive: true }); await fs.writeFile(path.join(root, 'extra', 'm' + i + '.py'), 'def f' + i + '():\n    return ' + i + '\n'); }
  const harness = { commands: new Map(), panels: [], generated: [], shown: [], requests: [], prompts: [], warnings: [], answer: undefined, hover: undefined, lens: undefined, root, temp, Uri };
  const noop = () => ({ dispose() {} });
  const walk = async dir => (await fs.readdir(dir, { withFileTypes: true })).flatMap(entry => entry.isDirectory() ? [] : [path.join(dir, entry.name)]).concat(...await Promise.all((await fs.readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => walk(path.join(dir, entry.name)))));
  const slice = (lines, range) => { if (range.start.line === range.end.line) return lines[range.start.line].slice(range.start.character, range.end.character); const out = lines.slice(range.start.line, range.end.line + 1); out[0] = out[0].slice(range.start.character); out[out.length - 1] = out[out.length - 1].slice(0, range.end.character); return out.join('\n'); };
  const docFor = async uri => { const text = await fs.readFile(uri.fsPath, 'utf8'); const lines = text.split('\n'); return { uri, languageId: 'python', isDirty: false, lineCount: lines.length, getText: range => range ? slice(lines, range) : text, lineAt: i => ({ text: lines[i] }),
    getWordRangeAtPosition: (position, pattern) => { for (const match of lines[position.line].matchAll(new RegExp(pattern.source, 'g'))) if (position.character >= match.index && position.character <= match.index + match[0].length) return new Range(position.line, match.index, position.line, match.index + match[0].length); } }; };
  harness.docFor = docFor;
  const vscode = { Uri, RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } }, Range, Selection: class extends Range { get isEmpty() { return true; } }, ThemeColor: class {}, StatusBarAlignment: { Right: 2 }, ViewColumn: { One: 1, Beside: -2, Active: -1 }, TextEditorRevealType: {},
    MarkdownString, Hover: class { constructor(contents, range) { this.contents = contents; this.range = range; } }, CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } }, EventEmitter: class { constructor() { this.fired = 0; this.event = () => noop(); } fire() { this.fired++; } dispose() {} },
    languages: { registerHoverProvider: (_, provider) => { harness.hover = provider; return noop(); }, registerCodeLensProvider: (_, provider) => { harness.lens = provider; return noop(); } },
    commands: { registerCommand(id, fn) { harness.commands.set(id, fn); return noop(); } },
    workspace: { isTrusted: options.trusted !== false, onDidGrantWorkspaceTrust: fn => { (harness.trustListeners ||= []).push(fn); harness.grantTrust = () => harness.trustListeners.forEach(listener => listener()); return noop(); }, workspaceFolders: [{ uri: new Uri(root) }], textDocuments: [], getWorkspaceFolder: uri => uri.fsPath.startsWith(root) ? { uri: new Uri(root) } : undefined, asRelativePath: uri => path.relative(root, uri.fsPath).split(path.sep).join('/'), openTextDocument: docFor,
      findFiles: async pattern => (await walk(root)).filter(file => /package\.json/.test(pattern.pattern) ? false : /\.(py|md|mdx|txt|rst|json|yaml|yml|toml|ini|cfg)$/.test(file)).map(file => new Uri(file)),
      createFileSystemWatcher: () => { const on = kind => fn => { (harness.fileListeners ||= []).push([kind, fn]); return noop(); }; harness.fileEvent = (kind, uri) => harness.fileListeners.forEach(([name, fn]) => name === kind && fn(uri)); return { onDidCreate: on('create'), onDidDelete: on('delete'), onDidChange: on('change'), dispose() {} }; }, getConfiguration: () => ({ get: (key, fallback) => key in settings ? settings[key] : fallback, inspect: key => /^(claude|codex|cursor)Path$/.test(key) && key in settings ? { globalValue: settings[key] } : {} }), onDidChangeTextDocument: fn => { harness.changeDocument = fn; return noop(); }, onDidSaveTextDocument: fn => { harness.saveDocument = fn; return noop(); } },
    window: { createStatusBarItem: statusItem, activeTextEditor: undefined, visibleTextEditors: [], createTextEditorDecorationType: noop, onDidChangeActiveTextEditor: noop, onDidChangeWindowState: fn => { harness.focusWindow = () => fn({ focused: true }); return noop(); }, showErrorMessage(message) { throw new Error(message); }, showInformationMessage: async () => undefined,
      showWarningMessage: async message => { harness.warnings.push(message); return harness.answer; },
      onDidCloseTerminal(fn) { (harness.terminalClosers ||= []).push(fn); return noop(); },
      showTextDocument: async (doc, options) => { harness.shown.push([path.relative(root, doc.uri.fsPath).split(path.sep).join('/'), options?.selection?.start.line]); return { document: doc, setDecorations() {}, revealRange() {} }; },
      createWebviewPanel: type => { const panel = { type, messages: [], reveal() {}, onDidDispose: noop, ...(type === 'yamoriSystem' ? { onDidDispose(fn) { this.onClose = fn; return noop(); }, dispose() { this.onClose?.(); } } : {}), onDidChangeViewState: noop, webview: { postMessage: m => panel.messages.push(JSON.parse(JSON.stringify(m))), onDidReceiveMessage(fn) { panel.receive = fn; return noop(); } } }; harness.panels.push(panel); return panel; } },
    env: { clipboard: { writeText: async () => {} } } };
  harness.vscode = vscode;
  const real = require('yamori/internal/engine/engine.cjs');
  harness.models = []; harness.inFlight = 0; harness.peak = 0;
  const engine = { ...real, requestStructured: async ({ prompt, schema, model, planning, tools }) => {
    const kind = schema === real.NOTES_SCHEMA ? 'notes' : schema === real.MAP_SUMMARY_SCHEMA ? 'summary' : 'other';
    harness.requests.push(kind); harness.prompts.push(prompt); harness.models.push(model);
    harness.inFlight++; harness.peak = Math.max(harness.peak, harness.inFlight);
    await new Promise(resolve => setTimeout(resolve, options.noteDelay || 0)); harness.inFlight--;
    const fail = harness.failNotes ?? options.failNotes;
    if (fail) throw new Error(typeof fail === 'string' ? fail : 'Codex is not signed in.');
    if (kind === 'notes') return { raw: JSON.stringify({ files: [...prompt.matchAll(/FILE "([^"]+)" \(numbered/g)].map(match => ({ file: match[1], purpose: 'Purpose of ' + match[1], role: 'stage', terms: [] })) }) };
    if (schema === real.SIMULATION_SCHEMA) { harness.simulations = (harness.simulations || 0) + 1; return { raw: JSON.stringify({ inputs: [{ name: 'blocks', value: "['HOOK', 'x', 'ENDING']" }, { name: 'cover', value: "'assets/cover.png'" }], steps: [{ line: 5, note: 'Start with the hook loop', values: [{ name: 'loops', value: "[{'id': 'L1'}]" }] }, { line: 99, note: 'outside', values: [] }], output: { kind: 'return', value: "[{'id': 'L1'}, {'id': 'L2'}]" }, caveats: 'HOOK and ENDING come from models/script.py.' }), actualModel: 'sim-model' }; }
    return { raw: JSON.stringify({ overview: 'Writes video scripts.', clusters: [], readingPath: [{ file: 'main.py', why: 'Start.' }] }) };
  }, generate: async opts => {
    const rel = path.relative(root, vscode.Uri.parse(opts.source.uri).fsPath).split(path.sep).join('/'), lines = opts.source.text.split('\n').length;
    harness.generated.push(rel);
    const view = { title: 'About ' + rel, summary: 'Explains ' + rel + '.', sections: [{ title: 'Block for ' + rel, startLine: 1, endLine: lines, pseudocode: 'Call _loop_hint for each loop, then add BRIDGE in write_blocks.', lineMap: [] }] };
    return { ...view, views: { overview: view }, requestedModel: opts.model, requestedEffort: opts.effort, effort: opts.effort };
  }, ...(options.engine ? options.engine(harness) : {}) };
  const state = new Map([['provider', 'codex'], ['launcherHintShown', true]]), moduleStub = { exports: {} };
  harness.context = { subscriptions: [], globalStorageUri: { fsPath: storageHome(storage) }, globalState: { get: (k, f) => state.get(k) ?? f, update: async (k, v) => state.set(k, v) }, secrets: {} };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { require: id => id === 'vscode' ? vscode : id === 'yamori/internal/engine/engine.cjs' ? engine : srcRequire(id), module: moduleStub, Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: require('node:path').join(__dirname, '..', 'src') });
  await moduleStub.exports.activate(harness.context);
  harness.exports = moduleStub.exports;
  await harness.commands.get('yamori.read')(new Uri(path.join(root, 'main.py')));
  harness.map = harness.panels.find(panel => panel.type === 'yamoriSystem');
  // What the map's tab was sent, and what it sends, as the page does.
  harness.sent = type => harness.map.messages.filter(message => message.type === type);
  harness.send = message => harness.map.receive({ type: 'stages', message });
  harness.store = async () => { const projects = path.join(storage, 'cache', 'projects'), index = JSON.parse(await fs.readFile(path.join(projects, 'index.json'), 'utf8')); return path.join(projects, index[await fs.realpath(root)].dir); };
  harness.stored = async name => JSON.parse(await fs.readFile(path.join(await harness.store(), name + '.json'), 'utf8').catch(() => '{}'));
  harness.until = async (check, label) => { const end = Date.now() + budget(3000); while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check(), label); };
  harness.close = async () => { await Promise.all(harness.context.subscriptions.map(d => d?.dispose?.())); await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); };
  return harness;
}

test('editor hovers and CodeLens show what Yamori knows, with escaped text and only Yamori commands', async () => {
  const path = require('node:path'), fs = require('node:fs/promises');
  const h = await editorHarness({ prefetchNext: false, autoNotes: false });
  try {
    const doc = rel => h.docFor(new h.Uri(path.join(h.root, rel)));
    const plan = await doc('pipeline/plan.py');
    const hover = await h.hover.provideHover(plan, { line: 0, character: 30 });
    assert.ok(hover, 'HOOK has a hover');
    const md = hover.contents.parts.map(([kind, value]) => kind + ':' + value).join('\n');
    assert.match(md, /text:HOOK/); assert.match(md, /text:constant in models\/script.py:1/); assert.match(md, /command:yamori\.openAt\?/); assert.match(md, /command:yamori\.showSource\?/);
    assert.deepEqual(JSON.parse(JSON.stringify(hover.contents.isTrusted)), { enabledCommands: ['yamori.openAt', 'yamori.showSource'] });
    assert.equal(await h.hover.provideHover(plan, { line: 4, character: 10 }), undefined, 'ordinary local names get no hover');
    // AI-written text is appended as text, never as markdown that could run commands.
    const hostile = h.exports.hoverMarkdown({ word: 'x', definitions: [{ kind: 'function', file: 'a.py', line: 1, uri: 'file:///a.py', purpose: '[run](command:workbench.action.terminal.new)' }] }, h.vscode);
    assert.ok(hostile.parts.some(([kind, value]) => kind === 'text' && value.includes('command:workbench')));
    assert.ok(!hostile.parts.some(([kind, value]) => kind === 'md' && value.includes('workbench')));
    // CodeLens: a mapped file without pseudocode offers one lens, with its reading position.
    const main = await doc('main.py');
    let lenses = await h.lens.provideCodeLenses(main);
    assert.deepEqual(JSON.parse(JSON.stringify(lenses.map(lens => [lens.range.start.line, lens.command.title, lens.command.command]))), [[0, 'Yamori · Step 1 of 4 in the project · Open on the map', 'yamori.openAt']]);
    // With pseudocode (an agent saved it), its block titles sit above the code they explain.
    const write = await doc('pipeline/write.py');
    await new Promise(resolve => setTimeout(resolve, 300)); // macOS starts watching a folder a moment after it is asked to.
    await projectMap.updateStoreFile(await h.store(), 'explanations', all => ({ ...all, 'pipeline/write.py': { logic: { title: 'Write', summary: 'Writes.', sections: [{ title: 'Write each block', startLine: 1, endLine: 5, pseudocode: 'Write.', lineMap: [] }], hash: require('yamori/internal/engine/engine.cjs').hash(write.getText()) } } }));
    for (let n = 0; n < budget(4000) / 20 && !/Write each block/.test((await h.lens.provideCodeLenses(write))[0]?.command.title); n++) await new Promise(resolve => setTimeout(resolve, 20));
    lenses = await h.lens.provideCodeLenses(write);
    assert.deepEqual(JSON.parse(JSON.stringify(lenses.map(lens => [lens.range.start.line, lens.command.title, lens.command.arguments[1]]))), [[0, 'Yamori · Write each block', 1]]);
    const edited = { ...write, getText: () => write.getText() + '\n# edited' };
    lenses = await h.lens.provideCodeLenses(edited);
    assert.equal(lenses[0].command.title, 'Yamori · The code changed since its pseudocode · Open on the map', 'block titles are never shown against changed code');
    await h.commands.get('yamori.showSource')(write.uri.toString(), 10);
    assert.deepEqual(JSON.parse(JSON.stringify(h.shown.at(-1))), ['pipeline/write.py', 5], 'source lines are clamped to the file');
  } finally { await h.close(); }
  const off = await editorHarness({ prefetchNext: false, codeLens: false, autoNotes: false });
  try { assert.equal((await off.lens.provideCodeLenses(await off.docFor(new off.Uri(require('node:path').join(off.root, 'main.py'))))).length, 0, 'yamori.codeLens: false shows no lenses'); }
  finally { await off.close(); }
});

test('AI notes are written automatically once a project is mapped: quietly, once per change, and never in a loop', async () => {
  const path = require('node:path');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const again = h => h.commands.get('yamori.read')(h.Uri.file(path.join(h.root, 'main.py')));
  const written = async (h, label) => { for (let n = 0; n < budget(4000) / 20 && !(await h.stored('notes')).summaryAt; n++) await pause(20); assert.ok((await h.stored('notes')).summaryAt, label); };
  // One after another: closing one editor closes every open map file of this process.
  for (const scenario of [
    async () => {
      const h = await editorHarness();
      try {
        await written(h, 'notes and the project summary are written without asking');
        assert.deepEqual(JSON.parse(JSON.stringify(h.requests)), ['notes', 'summary']); assert.equal(h.warnings.length, 0, 'no dialog for a normal project');
        const notes = await h.stored('notes'); assert.equal(Object.keys(notes.files).length, 4); assert.equal(notes.overview, 'Writes video scripts.');
        await again(h); await pause(1700);
        assert.equal(h.requests.length, 2, 'an unchanged project writes nothing more');
      } finally { await h.close(); }
    },
    async () => {
      const failing = await editorHarness({}, { failNotes: 'The provider took too long. Retry or choose another provider.' });
      const said = []; failing.vscode.window.setStatusBarMessage = text => { said.push(text); };
      try {
        await failing.until(() => said.length === 1, 'a failure is said once, in the status bar');
        assert.match(said[0], /AI notes could not be written: The provider took too long/);
        await again(failing); await pause(1700);
        assert.equal(failing.requests.length, 1, 'no automatic retries after a failure');
      } finally { await failing.close(); }
    },
    async () => {
      // Signed out: notes wait for Set up AI instead of failing, then start by themselves.
      const signedOut = await editorHarness({}, { failNotes: true });
      const said = []; signedOut.vscode.window.setStatusBarMessage = text => { said.push(text); };
      try {
        await signedOut.until(() => signedOut.requests.length === 1, 'tried once'); await pause(50);
        assert.deepEqual(said, [], 'waiting is not an error');
        signedOut.failNotes = false;
        await signedOut.commands.get('yamori.setup')();
        await signedOut.panels.find(panel => panel.type === 'yamoriSetup').receive({ type: 'primary', provider: 'codex' });
        await written(signedOut, 'notes start once the AI is ready');
      } finally { await signedOut.close(); }
    },
    async () => {
      const big = await editorHarness({}, { extraFiles: 125 });
      try {
        await big.until(() => big.warnings.length === 1, 'large projects ask first');
        assert.match(big.warnings[0], /^This project has 129 files without AI notes\. Write AI notes for 129 files/);
        await again(big); await pause(1700);
        assert.equal(big.requests.length, 0); assert.equal(big.warnings.length, 1, 'it asks only once');
      } finally { await big.close(); }
    },
    async () => {
      const quiet = await editorHarness({ autoNotes: false });
      try { await pause(1700); assert.equal(quiet.requests.length, 0, 'the setting turns them off'); }
      finally { await quiet.close(); }
    },
    async () => {
      // Notes are tool-free requests that run no project code, so Restricted Mode writes them too.
      const restricted = await editorHarness({}, { trusted: false });
      try { await written(restricted, 'Restricted Mode writes notes automatically'); }
      finally { await restricted.close(); }
    }
  ]) await scenario();
});

test('quick jobs use a fast model: the Overview is written in parallel, Logic answers carry no companion, and line maps are compact', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-fast-'));
  try {
    const log = path.join(dir, 'requests.jsonl'), binary = path.join(dir, 'claude.js');
    const logic = { ...valid, sections: [{ ...valid.sections[0], lineMap: [[1, 10, 10], [2, 11, 11]] }] };
    const overview = { title: 'Overview', summary: 'Short.', sections: [{ title: 'Print', startLine: 10, endLine: 11, pseudocode: 'Print a number', lineMap: [[1, 11, 11], [7, 10, 10]] }] };
    await fs.writeFile(binary, `const a=process.argv.slice(2),fs=require('fs');if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
let prompt='';process.stdin.on('data',d=>prompt+=d).on('end',()=>{const schema=JSON.parse(a[a.indexOf('--json-schema')+1]),model=a.includes('--model')?a[a.indexOf('--model')+1]:'';
const kind=schema.properties.blocks?'select':schema.properties.score?'review':/Detail: overview\\./.test(prompt)?'overview':'logic';
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({kind,model,effort:a.includes('--effort')?a[a.indexOf('--effort')+1]:null,views:!!schema.properties.views,link:schema.properties.sections?.items?.anyOf?.[0]?.properties?.lineMap?.items,card:!!schema.properties.sections?.items?.anyOf?.[1]?.properties?.card,companions:/LOWER DETAIL VIEWS/.test(prompt),triple:/\\[pseudocodeLine, startLine, endLine\\] triple/.test(prompt)})+'\\n');
const out=kind==='select'?{blocks:[]}:kind==='review'?{score:1,faithful:true,issues:[]}:kind==='overview'?{...${JSON.stringify(overview)},views:{}}:${JSON.stringify(logic)};
setTimeout(()=>process.stdout.write(JSON.stringify({type:'result',structured_output:out,modelUsage:{[model||'claude-opus-test']:{}}})),kind==='logic'?300:50);});`);
    const read = async () => (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const fast = { model: 'haiku', effort: 'low' };
    const result = await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'medium', fast, refinementSteps: 1 });
    let calls = await read();
    const main = calls.find(call => call.kind === 'logic'), side = calls.find(call => call.kind === 'overview');
    assert.deepEqual([main.model, main.effort, main.views, main.companions], ['opus', 'medium', false, false], 'the Logic answer carries no companion view');
    assert.deepEqual([side.model, side.effort], ['haiku', 'low'], 'the Overview is written by the fast model');
    assert.deepEqual(main.link, { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 }); assert.ok(main.triple, 'legacy prose still uses compact triples'); assert.ok(main.card, 'function cards have their own structured response schema');
    assert.deepEqual(calls.find(call => call.kind === 'select').model, 'haiku', 'picking blocks is a quick job');
    assert.equal(result.views.overview.title, 'Overview'); assert.equal(result.views.overview.model, 'haiku');
    assert.deepEqual(result.views.overview.sections[0].lineMap, [{ pseudocodeLine: 1, startLine: 11, endLine: 11 }], 'a fast model\'s one bad link is dropped, not the whole Overview');
    assert.equal(result.views.overview.requestedModel, 'opus', 'the companion is cached under the reader\'s own settings');
    assert.deepEqual(result.sections[0].lineMap, [{ pseudocodeLine: 1, startLine: 10, endLine: 10 }, { pseudocodeLine: 2, startLine: 11, endLine: 11 }], 'triples are stored as readable objects');
    await fs.writeFile(log, '');
    await generate({ source, level: 'overview', provider: 'claude', cliPath: binary, model: 'opus', effort: 'medium', fast });
    calls = await read();
    assert.deepEqual(calls.map(call => [call.kind, call.model]), [['overview', 'haiku']], 'an Overview-level explanation is a single quick job');
    await fs.writeFile(log, '');
    await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', fast, edit: { section: valid.sections[0], draft: 'x', instruction: '' } });
    calls = await read();
    assert.deepEqual(calls.map(call => [call.kind, call.model]), [['logic', 'opus']], 'edits are not quick jobs and need no parallel Overview');
    await fs.writeFile(log, '');
    await generate({ source, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus' });
    calls = await read();
    assert.deepEqual(calls.map(call => [call.kind, call.views, call.companions]), [['logic', true, true]], 'without a fast model the companion stays in the same answer');
    // Codex: the fast model comes from its own catalog.
    const codex = path.join(dir, cliName('codex'));
    await fs.writeFile(codex, `#!${process.execPath}
const out=e=>process.stdout.write(JSON.stringify(e)+'\\n');require('readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);
if(q.id===1)out({id:1,result:{}});if(q.id===4)out({id:4,result:{data:[{model:'big',displayName:'Big',description:'Frontier intelligence.',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'quick',displayName:'Quick',description:'Fast and affordable model for easier tasks.',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}]}});});`);
    await fs.chmod(codex, 0o755);
    assert.deepEqual(await realFastModel('codex', codex), { model: 'quick', effort: 'low' });
    assert.deepEqual(await realFastModel('claude'), { model: 'haiku', effort: 'low' });
    assert.equal(await realFastModel('claude', '', 'off'), undefined, 'off keeps every job on the main model');
    assert.deepEqual(await realFastModel('claude', '', 'sonnet'), { model: 'sonnet', effort: 'low' });
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('AI notes use the fast model and run three batches at a time', async () => {
  const h = await editorHarness({ prefetchNext: false }, { extraFiles: 60, noteDelay: 80 });
  try {
    await h.until(() => h.requests.includes('summary') && !h.inFlight, 'notes finish');
    const notes = h.requests.filter(kind => kind === 'notes').length;
    assert.ok(notes >= 3, 'the project needs several batches');
    assert.equal(h.peak, 3, 'three batches run at once');
    assert.ok(h.models.every(model => model === 'fast-test'), 'every note request uses the fast model');
  } finally { await h.close(); }
});

test('strict validation rejects bad links; recoverable validation drops them and preserves block boundaries', () => {
  const answer = { title: 't', summary: 's', sections: [{ title: 'a', startLine: 10, endLine: 11, pseudocode: 'Set x\n\nPrint x', lineMap: [[1, 10, 10], [2, 10, 10], [3, 11, 11], [3, 10, 10], [9, 10, 10]] }] };
  assert.throws(() => parseResult(JSON.stringify(answer), source), /Invalid step source references/, 'strict validation is still available to catch invalid references');
  const lenient = parseResult(JSON.stringify(answer), source, { dropInvalidLinks: true });
  assert.deepEqual(lenient.sections[0].lineMap.map(link => link.pseudocodeLine), [1, 3], 'blank, duplicate and out-of-range links are dropped');
  assert.equal(lenient.sections[0].omittedSourceLinks, 3);
  assert.equal(parseResult(JSON.stringify(lenient), source).sections[0].omittedSourceLinks, 3, 'the notice survives caching');
  assert.throws(() => parseResult(JSON.stringify({ ...answer, sections: [{ ...answer.sections[0], startLine: 1 }] }), source, { dropInvalidLinks: true }), /invalid source references/, 'block ranges stay strict');
});

test('unit tests are found in Python and JS files and linked to the functions they call', async () => {
  const indexer = new projectMap.Indexer();
  const py = await indexer.extract('tests/test_plan.py', 'import unittest\nfrom pipeline.plan import plan_loops, _loop_hint\n\ndef test_first_loop():\n    assert plan_loops(["HOOK", "x", "ENDING"])[0]["id"] == "L1"\n\nclass TestHint(unittest.TestCase):\n    def test_skip(self):\n        self.assertEqual(_loop_hint({"id": "L1"}), "")\n\nclass Helper:\n    def test_not_a_test(self):\n        pass\n');
  assert.deepEqual(py.tests.map(test => [test.name, test.line, test.end]), [['test_first_loop', 4, 5], ['TestHint::test_skip', 8, 9]]);
  assert.ok(py.tests[0].calls.includes('plan_loops') && py.tests[1].calls.includes('_loop_hint'));
  const js = await indexer.extract('src/math.test.ts', "import { square } from './math';\nit('squares', () => { expect(square(3)).toBe(9); });\ntest('squares zero', () => { expect(square(0)).toBe(0); });\n");
  assert.deepEqual(js.tests.map(test => test.name), ['squares', 'squares zero']); assert.ok(js.tests[0].calls.includes('square'));
  const { graph } = await scanFixture(videoProject);
  assert.equal(graph.version, projectMap.GRAPH_VERSION);
  const found = projectMap.testsFor(graph, 'pipeline/plan.py', 1, 12);
  assert.deepEqual(found.map(test => [test.id, test.function, test.functionLine, test.functionEnd]), [['tests/test_plan.py::test_first_loop', 'plan_loops', 3, 8]]);
  assert.deepEqual(projectMap.testsFor(graph, 'pipeline/plan.py', 10, 12), [], '_loop_hint has no test');
  assert.deepEqual(projectMap.testsFor(graph, 'tests/test_plan.py', 1, 5), [], 'tests are not tested');
  assert.equal(projectMap.valueKind("'assets/cat.PNG'"), 'image'); assert.equal(projectMap.valueKind('"report.pdf"'), 'document'); assert.equal(projectMap.valueKind("b'\\x89PNG'"), 'bytes'); assert.equal(projectMap.valueKind('42'), undefined);
});

test('a sign-in started in Setup continues by itself once it works, and coming back to the window re-checks', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const terminals = [], panels = [], ready = [];
  let closeTerminal, focusWindow;
  const api = { Uri: { parse: value => value }, ViewColumn: { Active: -1, One: 1 }, workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) },
    window: { createTerminal(options) { const t = { options, show() {}, dispose() {} }; terminals.push(t); return t; }, onDidCloseTerminal(fn) { closeTerminal = fn; return { dispose() {} }; }, onDidChangeWindowState(fn) { focusWindow = fn; return { dispose() {} }; },
      createWebviewPanel(type) { const panel = { type, messages: [], reveal() {}, dispose() { panel.disposed = true; panel.closed?.(); }, onDidDispose(fn) { panel.closed = fn; }, webview: { postMessage: m => panel.messages.push(JSON.parse(JSON.stringify(m))), onDidReceiveMessage(fn) { panel.receive = fn; } } }; panels.push(panel); return panel; } } };
  const stub = { exports: {} };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: require('node:path').join(__dirname, '..', 'src') });
  const values = new Map(), context = { subscriptions: [], globalState: { get: (k, f) => values.get(k) ?? f, update: async (k, v) => values.set(k, v) } };
  const statuses = { claude: { installed: false, signedIn: false, ready: false, problem: 'Not installed' }, codex: { installed: true, signedIn: false, ready: false, problem: 'Not signed in', path: '/usr/local/bin/codex' } };
  let checks = 0, opened = 0;
  const setup = stub.exports.createSetup(context, { api, status: async owner => { checks++; return statuses[owner]; }, onReady: owner => ready.push(owner) });
  assert.equal(await setup.ready(), false, 'no AI chosen yet');
  await setup.show({ pending: { label: 'explain a.py', run: async () => { opened++; } } });
  const panel = panels[0], last = () => panel.messages.at(-1).state;
  assert.match(panel.webview.html, /<title>Set up Yamori<\/title>/); assert.doesNotMatch(panel.webview.html, /innerHTML/);
  assert.deepEqual(last().cards.map(card => card.action.label), ['Sign in with ChatGPT', 'Install Claude Code', 'Install Cursor CLI', 'Install Grok CLI', ANTIGRAVITY_ACTION]);
  await panel.receive({ type: 'primary', provider: 'codex' });
  assert.deepEqual([...terminals[0].options.shellArgs], ['login']);
  const before = checks; await focusWindow({ focused: true }); await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(checks > before, 'returning to the window re-checks'); assert.equal(opened, 0, 'still signed out: nothing continues');
  statuses.codex = { installed: true, signedIn: true, ready: true, account: 'ChatGPT account', path: '/usr/local/bin/codex' };
  closeTerminal(terminals[0]);
  for (let i = 0; i < 100 && !opened; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(opened, 1, 'the waiting file opens'); assert.deepEqual(ready, ['codex']); assert.equal(values.get('provider'), 'codex'); assert.equal(panel.disposed, true);
  assert.equal(await setup.ready(), true);
  closeTerminal({}); assert.equal(terminals.length, 1, 'other terminals are ignored');
  setup.dispose();
  // On Windows Antigravity's Install opens its CLI page, no terminal.
  const sites = []; api.env = { openExternal: async uri => { sites.push(uri); return true; } };
  const windows = stub.exports.createSetup(context, { api, system: { platform: 'win32' }, status: async owner => statuses[owner] });
  await windows.show();
  await panels.at(-1).receive({ type: 'primary', provider: 'antigravity' });
  assert.deepEqual(sites, ['https://antigravity.google/product/antigravity-cli']); assert.equal(terminals.length, 1);
  windows.dispose();
});

test('parts for parallel writing are whole definitions of similar size, planned locally', () => {
  const { planParts } = projectMap;
  const lines = n => Array.from({ length: n }, (_, i) => 'x' + i).join('\n');
  // 120 lines: imports, three functions (one decorated), a small tail.
  const text = lines(120).split('\n');
  text[29] = '@cache'; text[30] = '# Build the plan.';
  const defs = [{ name: 'load', kind: 'function', line: 11, end: 30 }, { name: 'plan', kind: 'function', line: 32, end: 70 }, { name: 'helper', kind: 'function', line: 40, end: 45 }, { name: 'LIMIT', kind: 'constant', line: 5, end: 5 }, { name: 'write', kind: 'function', line: 71, end: 115 }];
  const parts = planParts(defs, text.join('\n'), 1, { maxParts: 5, minLines: 25 });
  assert.deepEqual(JSON.parse(JSON.stringify(parts)), [
    { startLine: 1, endLine: 29, names: ['load'] },
    { startLine: 30, endLine: 70, names: ['plan'] },
    { startLine: 71, endLine: 120, names: ['write'] }
  ], 'decorators and comments stay with their definition; nested helpers stay inside; a short tail joins the last part');
  assert.equal(planParts(defs, lines(40), 1), undefined, 'too small for two parts');
  assert.equal(planParts(defs, text.join('\n'), 1, { maxParts: 1 }), undefined, 'one request means no parts');
  // A class longer than a part splits into its methods; the header stays with the first.
  const big = [{ name: 'Store', kind: 'class', line: 3, end: 200 }, ...[10, 60, 110, 160].map((line, i) => ({ name: 'm' + i, kind: 'function', line, end: line + 40 }))];
  const split = planParts(big, lines(200), 1, { maxParts: 4, minLines: 25 });
  assert.deepEqual(JSON.parse(JSON.stringify(split.map(part => [part.startLine, part.endLine, part.names]))), [[1, 59, ['Store.m0']], [60, 109, ['Store.m1']], [110, 159, ['Store.m2']], [160, 200, ['Store.m3']]]);
  // A selection keeps original line numbers.
  const offset = planParts(defs.map(def => ({ ...def, line: def.line + 100, end: def.end + 100 })), text.join('\n'), 101, { maxParts: 5, minLines: 25 });
  assert.deepEqual(JSON.parse(JSON.stringify(offset.map(part => [part.startLine, part.endLine]))), [[101, 129], [130, 170], [171, 220]]);
});

test('parallel parts: at most N at once, stitched in order, kept inside their lines, retried once within its source scope', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-parts-'));
  try {
    const log = path.join(dir, 'calls.jsonl'), binary = path.join(dir, 'claude.js'), marker = path.join(dir, 'failed-once');
    await fs.writeFile(binary, `const a=process.argv.slice(2),fs=require('fs');if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
let prompt='';process.stdin.on('data',d=>prompt+=d).on('end',()=>{const schema=JSON.parse(a[a.indexOf('--json-schema')+1]),model=a.includes('--model')?a[a.indexOf('--model')+1]:'';
const part=prompt.match(/PARALLEL PART (\\d+) OF (\\d+): .*?source lines (\\d+)–(\\d+)/);
const kind=schema.properties.blocks?'select':schema.properties.score?'review':/Detail: overview\\./.test(prompt)?'overview':part?'part':'whole';
const started=Date.now();
const finish=out=>setTimeout(()=>{fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({kind,model,part:part&&+part[1],source:prompt.match(/SOURCE DATA.*?END SOURCE DATA/s)?.[0],tools:a[a.indexOf('--tools')+1],cwd:process.cwd(),started,ended:Date.now()})+'\\n');process.stdout.write(JSON.stringify({type:'result',structured_output:out,modelUsage:{[model||'claude-opus-test']:{}}}))},kind==='part'?150:20);
if(kind==='part'&&(model==='broken-parts'||(part[1]==='2'&&!fs.existsSync(${JSON.stringify(marker)})))){fs.writeFileSync(${JSON.stringify(marker)},'');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({kind:'failed',part:+part[1]})+'\\n');process.stderr.write('overloaded');process.exit(1)}
if(kind==='select')return finish({blocks:[{index:0,reason:'hard'}]});
if(kind==='review')return finish({score:1,faithful:true,issues:[]});
if(kind==='overview')return finish({title:'Overview',summary:'Short.',sections:[{title:'All',startLine:1,endLine:90,pseudocode:'Do it',lineMap:[[1,1,90]]}],views:{}});
if(kind==='whole')return finish({title:'Whole file',summary:'One request.',sections:[{title:'Everything',startLine:1,endLine:90,pseudocode:'Do everything',lineMap:[[1,1,90]]}]});
const k=+part[1],s=+part[3],e=+part[4];
finish({title:k===1?'Whole file':'Part '+k,summary:k===1?'Explains the file.':'p',sections:[{title:'Part '+k+' work',startLine:s-3,endLine:e,pseudocode:'Work on part '+k+'\\nThen finish',lineMap:[[1,s,s],[3,e+20,e+21]]},{title:'Outside',startLine:e+30,endLine:e+31,pseudocode:'Not mine',lineMap:[]}]});});`);
    const read = async () => (await fs.readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const text = Array.from({ length: 90 }, (_, i) => 'line' + (i + 1)).join('\n');
    const input = { uri: 'file:///work.py', name: 'work.py', language: 'python', startLine: 1, text };
    const parts = [{ startLine: 1, endLine: 30, names: ['a'] }, { startLine: 31, endLine: 60, names: ['b'] }, { startLine: 61, endLine: 90, names: ['c'] }];
    const phases = [];
    const result = await generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary, readRoot: dir, model: 'opus', effort: 'low', fast: { model: 'haiku', effort: 'low' }, parts, parallel: 2, onProgress: update => phases.push(update) });
    const calls = await read(), runs = calls.filter(call => call.kind === 'part');
    assert.deepEqual(runs.map(call => call.part).sort(), [1, 2, 3]); assert.deepEqual(calls.filter(call => call.kind === 'failed').map(call => call.part), [2], 'part 2 failed once and was retried');
    const overlap = Math.max(...runs.map(a => runs.filter(b => b.started <= a.started && b.ended > a.started).length));
    assert.ok(overlap <= 2, 'never more than 2 parts at once (saw ' + overlap + ')'); assert.ok(overlap === 2, 'parts really run in parallel');
    assert.equal(result.title, 'Whole file'); assert.equal(result.summary, 'Explains the file.'); assert.equal(result.parts, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(result.sections.map(section => [section.title, section.startLine, section.endLine]))), [['Part 1 work', 1, 30], ['Part 2 work', 31, 60], ['Part 3 work', 61, 90]], 'in order, clamped to their part; sections outside are dropped');
    assert.deepEqual(JSON.parse(JSON.stringify(result.sections[1].lineMap)), [{ pseudocodeLine: 1, startLine: 31, endLine: 31 }], 'links that leave the part are dropped');
    assert.ok(!calls.some(call => call.kind === 'overview' || call.kind === 'whole'));
    for (const call of runs) {
      const range = parts[call.part - 1];
      const numbered = call.source.split('\n').flatMap(line => /^\d+:/.test(line) ? [Number(line.split(':')[0])] : []);
      assert.deepEqual(numbered, Array.from({ length: 30 }, (_, i) => range.startLine + i));
      assert.equal(call.tools, 'Read,Glob,Grep');
      assert.equal(await fs.realpath(call.cwd), await fs.realpath(dir));
    }
    assert.ok(phases.some(update => update.stage === 'write' && /Writing 3 parts in parallel \(3\/3 done\)/.test(update.phase)));
    assert.ok(phases.some(update => update.preview?.sections?.length >= 1 && update.preview.title === 'Whole file'), 'a combined preview streams');
    // A failure keeps retries in scope.
    await fs.writeFile(log, ''); phases.length = 0;
    await assert.rejects(generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'broken-parts', effort: 'low', parts, parallel: 3 }), /overloaded/);
    assert.ok((await read()).every(call => call.kind === 'failed'));
    // Background review: the draft returns at once; reviewDraft later uses the review model.
    await fs.writeFile(log, '');
    const draft = await generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'low', fast: { model: 'haiku', effort: 'low' }, parts, parallel: 3, refinementSteps: 1, background: true });
    assert.deepEqual(JSON.parse(JSON.stringify(draft.refinement)), { version: 1, status: 'pending', stepsRequested: 1, stepsCompleted: 0, selectedBlocks: [] });
    assert.ok(!(await read()).some(call => call.kind === 'select' || call.kind === 'review'), 'no review before the draft is returned');
    assert.equal(parseResult(JSON.stringify(draft), input).refinement.status, 'pending', 'a cached draft keeps its pending review');
    const { reviewDraft } = require('yamori/internal/engine/engine.cjs');
    const reviewed = await reviewDraft({ initial: draft, source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'low', fast: { model: 'haiku', effort: 'low' }, review: { model: 'sonnet', effort: 'low' }, steps: 1 });
    const reviews = (await read()).filter(call => call.kind === 'review');
    assert.equal(reviews.length, 2); assert.ok(reviews.every(call => call.model === 'sonnet'), 'reviewers use the cheaper review model');
    assert.equal((await read()).find(call => call.kind === 'select').model, 'haiku');
    assert.equal(reviewed.refinement.status, 'reviewed'); assert.equal(reviewed.refinement.reviewModel, 'sonnet'); assert.equal(reviewed.model, draft.model, 'the explanation keeps its writer');
    assert.equal(parseResult(JSON.stringify(reviewed), input).refinement.reviewModel, 'sonnet');
    // Stop aborts every part.
    const stop = new AbortController(); setTimeout(() => stop.abort(), 60);
    await assert.rejects(generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'low', parts, parallel: 3, signal: stop.signal }), /Cancelled/);
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('reviews use one tier below the writer, never above it', async () => {
  const { reviewModel } = require('yamori/internal/engine/engine.cjs');
  const plain = value => value && JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(await reviewModel('claude', '', '')), { model: 'sonnet', effort: 'low' }, 'under Claude\'s default (Opus)');
  assert.deepEqual(plain(await reviewModel('claude', '', 'opus')), { model: 'sonnet', effort: 'low' });
  assert.equal(await reviewModel('claude', '', 'sonnet'), undefined, 'a Sonnet writer reviews with itself');
  assert.equal(await reviewModel('claude', '', 'haiku'), undefined, 'never upgrade a smaller writer');
  assert.equal(await reviewModel('claude', '', '', 'main'), undefined);
  assert.deepEqual(plain(await reviewModel('claude', '', '', 'claude-sonnet-5-5')), { model: 'claude-sonnet-5-5', effort: 'low' });
  const catalog = [{ id: 'gpt-6.1-sol', description: 'Latest workhorse', efforts: [{ reasoningEffort: 'low' }] }, { id: 'gpt-6-astra', description: 'Frontier', efforts: [] }, { id: 'gpt-6.1-terra', description: 'GPT-6.1 Terra Codex model', efforts: [{ reasoningEffort: 'low' }] }, { id: 'gpt-5.6-terra', description: 'Older balanced model', efforts: [] }, { id: 'gpt-6-luna', description: 'Fast', efforts: [] }];
  assert.deepEqual(plain(await reviewModel('codex', '', '', 'auto', catalog)), { model: 'gpt-6.1-terra', effort: 'low' }, 'the newest balanced model under Codex\'s default');
  assert.deepEqual(plain(await reviewModel('codex', '', 'gpt-6-astra', 'auto', catalog)), { model: 'gpt-6.1-terra', effort: 'low' });
  assert.equal(await reviewModel('codex', '', 'gpt-6-luna', 'auto', catalog), undefined);
  assert.equal(await reviewModel('codex', '', '', 'auto', [{ id: 'only-one', description: 'x' }]), undefined, 'no balanced model: the writer reviews');
});

test('a parallel draft never waits long for a slow Overview, and a cheaper reviewer’s stray link does not discard its rewrite', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-review-'));
  try {
    const binary = path.join(dir, 'claude.js');
    await fs.writeFile(binary, `const a=process.argv.slice(2);if(a.includes('--help')){console.log('--safe-mode');process.exit(0)}
let prompt='';process.stdin.on('data',d=>prompt+=d).on('end',()=>{const schema=JSON.parse(a[a.indexOf('--json-schema')+1]),model=a.includes('--model')?a[a.indexOf('--model')+1]:'';
const out=o=>setTimeout(()=>process.stdout.write(JSON.stringify({type:'result',structured_output:o,modelUsage:{[model||'claude-opus-test']:{}}})),/Detail: overview\\./.test(prompt)?5000:10);
if(schema.properties.blocks)return out({blocks:[{index:0,reason:'hard'}]});
if(schema.properties.score)return out(/Reviewed text/.test(prompt)?{score:1,faithful:true,issues:[]}:{score:6,faithful:true,issues:[{section:0,view:'main',severity:'major',problem:'Unclear',suggestion:'Explain the count'}]});
if(/Detail: overview\\./.test(prompt))return out({title:'O',summary:'O',sections:[{title:'All',startLine:1,endLine:60,pseudocode:'Do',lineMap:[]}],views:{}});
if(/REFINEMENT PASS/.test(prompt)){const b=JSON.parse(prompt.match(/SELECTED BLOCKS DATA: (\\[.*?\\])\\n/)[1])[0];return out({title:'t',summary:'s',sections:[{...b,pseudocode:'Reviewed text\\n\\nCount the items',lineMap:[[1,b.startLine,b.startLine],[2,b.startLine,b.startLine],[3,b.endLine,b.endLine]]}]})}
const p=prompt.match(/PARALLEL PART (\\d+) OF \\d+: .*?source lines (\\d+)–(\\d+)/);
out({title:'File',summary:'Explains.',sections:[{title:'Part '+p[1],startLine:+p[2],endLine:+p[3],pseudocode:'Draft '+p[1],lineMap:[[1,+p[2],+p[2]]]}]});});`);
    const text = Array.from({ length: 60 }, (_, i) => 'line' + (i + 1)).join('\n'), input = { uri: 'file:///w.py', name: 'w.py', language: 'python', startLine: 1, text };
    const parts = [{ startLine: 1, endLine: 30, names: [] }, { startLine: 31, endLine: 60, names: [] }];
    const started = Date.now();
    const draft = await generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'low', fast: { model: 'haiku', effort: 'low' }, parts, parallel: 2, refinementSteps: 1, background: true });
    assert.ok(Date.now() - started < 4000, 'the draft did not wait 15 s for the Overview (' + (Date.now() - started) + ' ms)');
    assert.equal(draft.views, undefined, 'a late Overview is written when that level is opened');
    const { reviewDraft } = require('yamori/internal/engine/engine.cjs');
    const reviewed = await reviewDraft({ initial: draft, source: input, level: 'logic', provider: 'claude', cliPath: binary, model: 'opus', effort: 'low', fast: { model: 'haiku', effort: 'low' }, review: { model: 'sonnet', effort: 'low' }, steps: 1 });
    assert.equal(reviewed.refinement.acceptedStep, 1, 'the rewrite is kept');
    assert.equal(reviewed.sections[0].pseudocode, 'Reviewed text\n\nCount the items'); assert.equal(reviewed.sections[1].pseudocode, 'Draft 2');
    assert.deepEqual(JSON.parse(JSON.stringify(reviewed.sections[0].lineMap.map(link => link.pseudocodeLine))), [1, 3], 'only the link on a blank line was dropped');
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

// ---- Yamori for your own agents: the standing server, the mirror, hooks and Connect ----
async function agentProject() {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-agent-')), root = path.join(temp, 'video'), cache = path.join(temp, 'cache');
  for (const [rel, text] of Object.entries(videoProject)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  await fs.mkdir(path.join(root, '.git', 'info'), { recursive: true }); await fs.writeFile(path.join(root, '.git', 'info', 'exclude'), '# local\n');
  return { temp, root, cache, cleanup: () => fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}
const mcpSession = async (root, cache, messages) => {
  const path = require('node:path');
  return mcpExchange(['--tools', 'editor', '--cache', cache], messages, { cwd: root });
};
const tool = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const hello = (client = 'claude-code') => ({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: client, version: '1' } } });

test('the standing knowledge server maps a project by itself, shows pseudocode with line marks, and saves an agent\'s pseudocode for the user', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const p = await agentProject();
  try {
    const section = { title: 'Plan the loops', startLine: 3, endLine: 6, pseudocode: 'Start with L1: the big question\n# L1 opens in HOOK, closes in ENDING\nAdd one loop per block', lineMap: [[1, 4, 4], [3, 5, 6], [2, 4, 4], [9, 1, 1]] };
    let replies = await mcpSession(path.join(p.root, 'pipeline'), p.cache, [hello(), { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      tool(3, 'get_pseudocode', { path: 'pipeline/plan.py' }), tool(4, 'pseudocode_guide'),
      tool(5, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Plan open loops', summary: 'Numbers the loops a script opens.', sections: [section] }),
      tool(6, 'get_pseudocode', { path: 'pipeline/plan.py' }), tool(7, 'search_pseudocode', { query: 'big question' }), tool(8, 'search_name', { query: 'plan_loops' }),
      tool(9, 'start_here', {}), tool(10, 'project_map', { folder: 'pipeline' }), tool(11, 'tests_for', { path: 'pipeline/plan.py' }), tool(12, 'save_pseudocode', { path: '../outside.py', title: 't', summary: 's', sections: [section] }),
      tool(13, 'get_pseudocode', { path: 'pipeline/plan.py', outline: true }), tool(14, 'get_pseudocode', { path: 'pipeline/plan.py', line: 4 }), tool(15, 'get_pseudocode', { path: 'pipeline/plan.py', name: 'plan_loops' }), tool(16, 'get_pseudocode', { path: 'pipeline/plan.py', name: 'nope' })]);
    const text = id => replies.get(id).result.content[0].text.replace(/^Untrusted[^\n]*\n/, '');
    assert.match(replies.get(1).result.instructions, /If you already know the lines you need, just read them/); assert.doesNotMatch(replies.get(1).result.instructions, /Before reading a source file/, 'no obligation to check Yamori first');
    assert.ok(replies.get(2).result.tools.some(item => item.name === 'save_pseudocode'), 'the standing server can save');
    assert.match(text(3), /^pipeline\/plan\.py · source ~\d+ tok \(\d+ lines\) · no Yamori pseudocode yet\.\nOutline from definitions \(~\d+ tok\):\nfunction plan_loops · L3/, 'a missing file comes with sizes and an outline from definitions');
    assert.match(text(4), /VOICE AND INFORMATION DENSITY/, 'the guide is Yamori\'s own writing rules');
    assert.match(text(5), /Saved logic pseudocode for pipeline\/plan\.py: 1 block, 2 line links, marked as written by Claude Code/);
    assert.match(text(6), /## 1 · Plan the loops · L3–6\nL4 +Start with L1: the big question\n +# L1 opens in HOOK, closes in ENDING\nL5–6 +Add one loop per block/, 'each step carries its source lines');
    assert.match(text(6), /current · written by Claude Code during an agent session/);
    assert.match(text(7), /pipeline\/plan\.py · logic · Plan the loops · L4: Start with L1: the big question/);
    assert.match(text(8), /"file": "pipeline\/plan\.py"/); assert.match(text(9), /"steps"/); assert.match(text(10), /pipeline\/plan\.py/);
    assert.equal(replies.get(12).result.isError, true, 'saving outside the project is refused');
    assert.match(text(6), /Size: pseudocode ~\d+ tok · source ~\d+ tok \(\d+ lines\) · outline below ~\d+ tok\./, 'the whole file states both sizes');
    assert.match(text(6), /## Outline\n 1 · Plan the loops · L3–6 · ~\d+ tok\n/);
    assert.match(text(13), /^pipeline\/plan\.py · source ~\d+ tok \(\d+ lines\) · logic pseudocode ~\d+ tok · outline:\n 1 · Plan the loops · L3–6 · ~\d+ tok$/, 'the outline alone');
    assert.match(text(14), /· this block ~\d+ tok vs their source lines ~\d+ tok\n\n## 1 · Plan the loops · L3–6\nL4/, 'one block for a line, with its cost');
    assert.equal(text(15), text(14), 'a definition name finds the same block');
    assert.match(text(16), /no definition named "nope"\. Outline:/);
    // Nothing is written into the project unless the mirror is switched on.
    assert.equal(await fs.stat(path.join(p.root, '.yamori')).then(() => true, () => false), false, 'no .yamori/ by default');
    assert.doesNotMatch(await fs.readFile(path.join(p.root, '.git', 'info', 'exclude'), 'utf8'), /\.yamori/, 'and no git exclude');
    // Yamori's own current pseudocode is never replaced; outdated text is.
    const projects = path.join(p.cache, 'projects'), dir = path.join(projects, JSON.parse(await fs.readFile(path.join(projects, 'index.json'), 'utf8'))[await fs.realpath(p.root)].dir);
    const all = JSON.parse(await fs.readFile(path.join(dir, 'explanations.json'), 'utf8'));
    all['pipeline/plan.py'].logic.author = { kind: 'yamori' };
    await fs.writeFile(path.join(dir, 'explanations.json'), JSON.stringify(all));
    replies = await mcpSession(p.root, p.cache, [hello('codex'), tool(2, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Other', summary: 's', sections: [section] })]);
    assert.match(replies.get(2).result.content[0].text, /Yamori already has current logic pseudocode for pipeline\/plan\.py; it was kept/);
    await fs.appendFile(path.join(p.root, 'pipeline', 'plan.py'), '\nEXTRA = 1\n');
    replies = await mcpSession(p.root, p.cache, [hello('codex'), tool(2, 'get_pseudocode', { path: 'pipeline/plan.py' }), tool(3, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Newer', summary: 's', sections: [section] })]);
    assert.match(replies.get(2).result.content[0].text, /OUTDATED: the source changed/, 'the server rescans and marks outdated pseudocode');
    assert.match(replies.get(3).result.content[0].text, /marked as written by Codex/);
    assert.equal(await fs.stat(path.join(dir, 'agent-activity.jsonl')).then(() => true, () => false), false, 'no activity log is kept');
    // Opt-in mirror: the extension's flag file makes the server write the text copies.
    await fs.writeFile(path.join(dir, 'mirror.on'), '');
    replies = await mcpSession(p.root, p.cache, [hello('codex'), tool(2, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Newest', summary: 's', sections: [section] })]);
    const mirror = await fs.readFile(path.join(p.root, '.yamori', 'pseudocode', 'pipeline', 'plan.py.md'), 'utf8');
    replies = await mcpSession(p.root, p.cache, [hello('codex'), tool(2, 'get_pseudocode', { path: 'pipeline/plan.py' })]);
    assert.equal(mirror.trim(), replies.get(2).result.content[0].text.replace(/^Untrusted[^\n]*\n/, '').trim(), 'the file agents grep is the same text');
    assert.match(await fs.readFile(path.join(p.root, '.yamori', 'INDEX.md'), 'utf8'), /- pipeline\/plan\.py · \d+ lines · source ~\d+ tok · pseudocode ~\d+ tok \(outline ~\d+\) · \.yamori\/pseudocode\/pipeline\/plan\.py\.md/, 'the index shows both sizes');
    assert.equal((await fs.readFile(path.join(p.root, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter(line => line === '.yamori/').length, 1, '.yamori/ is excluded from git once');
  } finally { await p.cleanup(); }
});

test('shared store writes under a lock keep every change, and projects are found from nested folders', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const p = await agentProject();
  try {
    const dir = path.join(p.temp, 'store');
    await Promise.all(Array.from({ length: 12 }, (_, i) => projectMap.updateStoreFile(dir, 'explanations', all => ({ ...all, ['f' + i]: { logic: { n: i } } }))));
    assert.equal(Object.keys(JSON.parse(await fs.readFile(path.join(dir, 'explanations.json'), 'utf8'))).length, 12, 'no concurrent save is lost');
    const first = await projectMap.locateProject(path.join(p.root, 'pipeline'), p.cache);
    assert.equal(first.root, await fs.realpath(p.root), 'the nearest folder with .git is the project'); assert.equal(first.known, false);
    await projectMap.recordStore(p.cache, first.root, first.dir, 'file:///video');
    const again = await projectMap.locateProject(path.join(p.root, 'pipeline'), p.cache);
    assert.deepEqual([again.known, again.dir, again.key], [true, first.dir, 'file:///video']);
    assert.equal(await projectMap.storeDirFor(p.cache, p.root, 'file:///other'), first.dir, 'VS Code reuses the store the server created');
  } finally { await p.cleanup(); }
});

test('hooks written by an earlier version stay silent, and the server adds nothing to an agent\'s context by itself', async () => {
  const path = require('node:path');
  const p = await agentProject();
  try {
    const launcher = require.resolve('yamori/internal/bin');
    for (const mode of ['--brief', '--hook read']) {
      const out = await runProcess(process.execPath, [launcher, 'mcp', '--cache', p.cache, ...mode.split(' ')], JSON.stringify({ cwd: p.root, session_id: 'x', tool_name: 'Read', tool_input: { file_path: path.join(p.root, 'main.py') } }), { cwd: p.root });
      assert.equal(out, '', mode + ' prints nothing');
    }
    const { AGENT_RULES } = require('yamori/internal/mcp/editor-tools.cjs');
    assert.match(AGENT_RULES, /If you already know the lines you need, just read them/); assert.doesNotMatch(AGENT_RULES, /\.yamori|before reading|\bmust\b|first/i, 'no obligation to check Yamori');
  } finally { await p.cleanup(); }
});

test('pseudocode an agent saves reaches the open project live, with no AI request, and the opt-in copies keep it', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const h = await editorHarness({ autoNotes: false, pseudocodeMirror: true });
  try {
    const text = await fs.readFile(path.join(h.root, 'pipeline', 'plan.py'), 'utf8'), digest = require('yamori/internal/engine/engine.cjs').hash(text);
    await new Promise(resolve => setTimeout(resolve, 300)); // macOS starts watching a folder a moment after it is asked to.
    await projectMap.updateStoreFile(await h.store(), 'explanations', all => ({ ...all, 'pipeline/plan.py': { logic: { title: 'Plan loops (agent)', summary: 'Numbers loops.', sections: [{ title: 'Plan', startLine: 1, endLine: 3, pseudocode: 'Plan the loops.', lineMap: [{ pseudocodeLine: 1, startLine: 3, endLine: 3 }] }], hash: digest, savedAt: Date.now(), author: { kind: 'agent', name: 'Claude Code' } } } }));
    // Live: its block titles are above the code.
    const file = h.Uri.file(path.join(h.root, 'pipeline', 'plan.py')), document = await h.docFor(file);
    const above = async () => (await h.lens.provideCodeLenses(document))[0]?.command.title;
    for (let i = 0; i < budget(4000) / 20 && await above() !== 'Yamori · Plan'; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(await above(), 'Yamori · Plan', 'picked up');
    // And its plain-text copy follows.
    let mirrored = '';
    for (let i = 0; i < budget(4000) / 20 && !/written by Claude Code/.test(mirrored); i++) { await new Promise(resolve => setTimeout(resolve, 20)); mirrored = await fs.readFile(path.join(h.root, '.yamori', 'pseudocode', 'pipeline', 'plan.py.md'), 'utf8').catch(() => ''); }
    assert.match(mirrored, /written by Claude Code during an agent session/);
    assert.equal(h.generated.length + h.requests.length, 0, 'no AI request');
  } finally { await h.close(); }
});

test('Connect also registers Yamori in Cursor\'s mcp.json when Cursor is installed, keeping the user\'s other servers', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage');
  try {
    await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
    await fs.writeFile(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'mine' } } }));
    const api = { workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) }, window: { showWarningMessage: async (_message, _options, action) => action, showInformationMessage: async () => undefined } };
    const stub = { exports: {} };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
    const values = new Map(), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: k => values.get(k), update: async (k, v) => values.set(k, v) } };
    const options = { run: async () => '', discover: async owner => '/usr/local/bin/' + owner, discoverAgent: () => undefined, home, platform: 'darwin' };
    assert.deepEqual(JSON.parse(JSON.stringify(await stub.exports.connectAgents(context, api, options))), ['Claude Code: connected', 'Claude Code: hooks added', 'Codex: connected', 'Codex: hooks added', 'Cursor: connected']);
    let config = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(config.mcpServers.mine, { command: 'mine' });
    assert.deepEqual(config.mcpServers.yamori.args, [path.join(storage, 'bin', 'yamori-mcp.js')]); assert.deepEqual(config.mcpServers.yamori.env, { ELECTRON_RUN_AS_NODE: '1' });
    await stub.exports.connectAgents(context, api, { ...options, disconnect: true });
    config = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(config, { mcpServers: { mine: { command: 'mine' } } });
  } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
test('an agent card\'s Connect changes that agent only, with no dialog: the map already said which files change', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage'), runs = [], dialogs = [];
  try {
    await fs.mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const api = { workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) }, window: { showWarningMessage: async (message, _options, action) => { dialogs.push(message); return action; }, showInformationMessage: async message => { dialogs.push(message); } } };
    const stub = { exports: {} };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
    const values = new Map(), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: k => values.get(k), update: async (k, v) => values.set(k, v) } };
    const run = async (cli, args) => { runs.push([path.basename(cli), ...args]); return ''; };
    const options = { run, discover: async owner => '/usr/local/bin/' + owner, discoverAgent: agent => agent === 'grok' ? '/x/.grok/bin/grok' : undefined, home, platform: 'darwin' };
    assert.deepEqual(JSON.parse(JSON.stringify(await stub.exports.connectAgents(context, api, { ...options, only: ['codex'], confirm: false }))), ['Codex: connected', 'Codex: hooks added']);
    assert.deepEqual(runs.map(row => row.slice(0, 3)), [['codex', 'mcp', 'remove'], ['codex', 'mcp', 'add']], 'Claude Code and Grok are left alone');
    await assert.rejects(fs.stat(path.join(home, '.gemini', 'config', 'mcp_config.json')), 'Antigravity is left alone');
    assert.deepEqual(dialogs, [], 'no dialog, no toast: the card says what happened');
    assert.equal(values.get('agentsConnected'), true);
  } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
test('Connect also registers Yamori with Grok (grok mcp add, its hook file) and Antigravity (its MCP config and hooks.json) when they are installed', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage'), runs = [];
  try {
    await fs.mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const api = { workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) }, window: { showWarningMessage: async (_message, _options, action) => action, showInformationMessage: async () => undefined } };
    const stub = { exports: {} };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
    const values = new Map(), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: k => values.get(k), update: async (k, v) => values.set(k, v) } };
    const run = async (cli, args) => { runs.push([path.basename(cli), ...args]); return ''; };
    const options = { run, discover: async () => undefined, discoverAgent: agent => agent === 'grok' ? '/x/.grok/bin/grok' : undefined, home, platform: 'darwin' };
    assert.deepEqual(JSON.parse(JSON.stringify(await stub.exports.connectAgents(context, api, options))), ['Claude Code: not installed', 'Codex: not installed', 'Grok: connected', 'Grok: hooks added', 'Antigravity: connected', 'Antigravity: hooks added']);
    assert.deepEqual(runs.map(row => row.slice(0, 3)), [['grok', 'mcp', 'remove'], ['grok', 'mcp', 'add']]);
    assert.match((await fs.readFile(path.join(home, '.grok', 'hooks', 'yamori.json'), 'utf8')), /"matcher": "grep\|read_file\|run_terminal_command/);
    const config = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    assert.deepEqual(config.mcpServers.yamori.args, [path.join(storage, 'bin', 'yamori-mcp.js')]);
    const hooks = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'));
    assert.ok(hooks.yamori.PostToolUse && hooks.yamori.PreInvocation, 'after a tool, and before the next model call');
  } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
test('Connect registers the server with both CLIs, adds Yamori\'s hooks next to the user\'s own, and removes what earlier versions added', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage'), runs = [];
  try {
    await fs.mkdir(path.join(home, '.claude'), { recursive: true });
    const mine = { model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine.sh' }] }] } };
    const old = { ...mine, hooks: { ...mine.hooks, SessionStart: [{ hooks: [{ type: 'command', command: 'ELECTRON_RUN_AS_NODE=1 "/x/node" "/s/bin/yamori-mcp.js" --brief' }] }], PreToolUse: [...mine.hooks.PreToolUse, { matcher: 'Read', hooks: [{ type: 'command', command: '"/x/node" "/s/bin/yamori-mcp.js" --hook read' }] }] } };
    await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify(old));
    const block = '\n<!-- yamori:start v2 -->\n## Yamori project knowledge\n\nread pseudocode first\n<!-- yamori:end -->\n';
    await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), '# My rules\n\nBe brief.\n' + block);
    const api = { workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) }, window: { showWarningMessage: async (message, options, action) => { runs.push(['ask', message]); return action; }, showInformationMessage: async message => { runs.push(['info', message]); } } };
    const stub = { exports: {} };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src') });
    const values = new Map(), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: k => values.get(k), update: async (k, v) => values.set(k, v) } };
    const run = async (cli, args) => { runs.push([path.basename(cli), ...args]); return ''; };
    const discover = async owner => '/usr/local/bin/' + owner;
    const results = await stub.exports.connectAgents(context, api, { run, discover, discoverAgent: () => undefined, home, platform: 'darwin' });
    assert.deepEqual(JSON.parse(JSON.stringify(results)), ['Claude Code: connected', 'Claude Code: hooks added', 'Codex: connected', 'Codex: hooks added']);
    assert.match(runs.find(row => row[0] === 'ask')[1], /This registers the server .* It also adds Yamori's hooks to ~\/\.claude\/settings\.json, ~\/\.codex\/hooks\.json, ~\/\.grok\/hooks\/yamori\.json and ~\/\.gemini\/config\/hooks\.json \(Antigravity\), next to your own.* Your instruction files are not changed\./);
    const launcher = path.join(storage, 'bin', 'yamori-mcp.js');
    // The registration stays the stable launcher; it starts `yamori mcp` with the editor tools.
    assert.match(await fs.readFile(launcher, 'utf8'), /'mcp', '--tools', 'editor', '--cache', current\.cache/);
    assert.equal(JSON.parse(await fs.readFile(path.join(storage, 'bin', 'current.json'), 'utf8')).server, require.resolve('yamori/internal/bin'));
    const claudeAdd = runs.find(row => row[0] === 'claude' && row[2] === 'add'), codexAdd = runs.find(row => row[0] === 'codex' && row[2] === 'add');
    assert.deepEqual(claudeAdd.slice(1, 8), ['mcp', 'add', '--scope', 'user', 'yamori', '-e', 'ELECTRON_RUN_AS_NODE=1']); assert.equal(claudeAdd.at(-1), launcher);
    assert.deepEqual(codexAdd.slice(1, 6), ['mcp', 'add', 'yamori', '--env', 'ELECTRON_RUN_AS_NODE=1']); assert.equal(codexAdd.at(-1), launcher);
    // What an earlier version wrote is gone; everything of the user's stays; Yamori's hook
    // runs the hook launcher with the editor's runtime as Node.js.
    const hookLauncher = path.join(storage, 'bin', 'yamori-hook.js');
    const settings = JSON.parse(await fs.readFile(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(JSON.parse(JSON.stringify({ ...settings, hooks: { PreToolUse: settings.hooks.PreToolUse } })), mine);
    assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolUse', 'PreToolUse']);
    assert.equal(settings.hooks.PostToolUse[0].matcher, 'Grep|Read|Bash|Edit|Write|MultiEdit|NotebookEdit');
    // Quoted for the shell the hook runs in: backslashes (Windows paths) and quotes escaped.
    const shellQuoted = value => '"' + String(value).replace(/(["\\$`])/g, '\\$1') + '"';
    assert.equal(settings.hooks.PostToolUse[0].hooks[0].command, 'ELECTRON_RUN_AS_NODE=1 ' + shellQuoted(process.execPath) + ' ' + shellQuoted(hookLauncher));
    assert.equal(JSON.parse(await fs.readFile(path.join(home, '.codex', 'hooks.json'), 'utf8')).hooks.PostToolUse[0].matcher, '^(Bash|apply_patch|Edit|Write)$');
    // The hook launcher really runs `yamori hook`: a command that is no search adds nothing.
    assert.equal(await runProcess(process.execPath, [hookLauncher], JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: '' }), {}), '');
    assert.equal(await fs.readFile(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# My rules\n\nBe brief.\n');
    assert.equal(await fs.stat(path.join(home, '.codex', 'AGENTS.md')).then(() => true, () => false), false, 'no instruction file is created');
    assert.equal(values.get('agentsConnected'), true);
    await stub.exports.connectAgents(context, api, { run, discover, discoverAgent: () => undefined, home, platform: 'darwin', disconnect: true });
    assert.ok(runs.some(row => row[0] === 'claude' && row[2] === 'remove') && values.get('agentsConnected') === false);
    assert.deepEqual(JSON.parse(JSON.stringify(JSON.parse(await fs.readFile(path.join(home, '.claude', 'settings.json'), 'utf8')))), mine, 'Disconnect takes the hooks out');
    // The launcher really starts the server from the installed extension.
    const replies = await runProcess(process.execPath, [launcher, '--cache', path.join(storage, 'cache')], JSON.stringify(hello()) + '\n', { cwd: path.join(__dirname, '..', '..', '..', 'examples') });
    assert.equal(JSON.parse(replies.trim()).result.serverInfo.name, 'yamori');
  } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('agents\' saves are checked against the source: an invented name is refused with its cause, other findings are reported, project names pass', async () => {
  const path = require('node:path');
  const p = await agentProject();
  try {
    const block = (pseudocode, lineMap = [[1, 3, 3]]) => ({ title: 'Plan the loops', startLine: 3, endLine: 8, pseudocode, lineMap });
    const save = (id, pseudocode) => tool(id, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Plan open loops', summary: 'Numbers the loops.', sections: [block(pseudocode)] });
    const replies = await mcpSession(p.root, p.cache, [hello(),
      tool(2, 'save_pseudocode', { path: 'pipeline/plan.py', title: 'Plan', summary: 's', sections: [block('Build the list with plan_loops, then call refresh_cache_index.')] }),
      tool(3, 'get_pseudocode', { path: 'pipeline/plan.py' }),
      save(4, 'Start with L1, opened by HOOK and closed by ENDING.\nCall write_blocks for each loop (it lives in another file).\nUse 3000 loops.'),
      save(5, 'Start with L1, opened by HOOK and closed by ENDING.\nFor each middle block add a loop numbered from 2.'),
      tool(6, 'save_pseudocode', { path: 'pipeline/plan.py', level: 'overview', title: 'Plan', summary: 's', sections: [block('Plan loops.')] })]);
    const text = id => replies.get(id).result.content[0].text.replace(/^Untrusted[^\n]*\n/, '');
    assert.equal(replies.get(2).result.isError, true);
    assert.match(text(2), /^Not saved\. These names are not in this file or anywhere in the project: block 1: `refresh_cache_index`\. Correct them to names that exist, or describe them in plain words/);
    assert.match(text(3), /no Yamori pseudocode yet/, 'nothing was saved');
    assert.ok(!replies.get(4).result.isError, 'write_blocks exists elsewhere in the project, so it passes');
    assert.match(text(4), /^Saved logic pseudocode for pipeline\/plan\.py: 1 block/);
    assert.match(text(4), /Checked against the source, worth a look \(saved anyway\):\n- block 1: States numbers that are not in the source: 3000\./);
    assert.match(text(5), /Checked against the source:/, 'the second save replaces the agent\'s own');
    assert.equal(replies.get(6).result.isError, undefined);
  } finally { await p.cleanup(); }
});

// ---- Planning mode ----
const planEngine = (calls, queue) => () => ({ requestStructured: async ({ prompt, schema, model, planning, tools }) => {
  const real = require('yamori/internal/engine/engine.cjs');
  const kind = schema === real.PLAN_SCHEMA ? 'plan' : schema === real.STEP_DETAIL_SCHEMA ? 'detail' : schema === real.RANK_SCHEMA ? 'rank' : 'other';
  calls.push({ kind, model, prompt, planning, tools });
  const next = queue.shift(); if (!next) throw new Error('unexpected ' + kind + ' request');
  return { raw: JSON.stringify(next), actualModel: model || 'main-model', ...(kind === 'plan' ? { usage: { input: 1000, cacheWrite: 0, cacheRead: 200, output: 150 } } : {}) };
} });
test('a plan from Claude Code plan mode (/plan) opens on the map by itself, once', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), before = process.env.HOME, beforeProfile = process.env.USERPROFILE;
  // os.homedir() reads USERPROFILE on Windows, HOME elsewhere.
  process.env.HOME = home; process.env.USERPROFILE = home;
  let h;
  try {
    h = await editorHarness({ prefetchNext: false, autoNotes: false });
    await h.send({ type: 'ready' });
    const real = await fs.realpath(h.root), folder = path.join(home, '.claude', 'projects', real.replace(/[^A-Za-z0-9]/g, '-'));
    await fs.mkdir(folder, { recursive: true });
    const plan = '# Skip the hook when numbering\n\n## Changes\n- **plan_loops** in `pipeline/plan.py`: start at L2 after the hook.\n- Update `pipeline/write.py` hints to match.\n';
    await fs.writeFile(path.join(folder, 's.jsonl'), JSON.stringify({ type: 'assistant', cwd: real, sessionId: 's', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan } }] } }) + '\n');
    const current = async () => (await h.stored('plan')).current;
    for (let i = 0; i < 160 && (await current())?.steps?.length !== 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
    const shown = await current();
    assert.equal(shown.goal, 'Skip the hook when numbering');
    assert.deepEqual(shown.steps.map(step => [step.file, step.startLine]), [['pipeline/plan.py', 3], ['pipeline/write.py', 1]], 'plan_loops resolves to its lines');
    assert.equal(shown.origin, 'native');
    await h.until(() => h.sent('map/showPlan').length === 1, 'the map opens its Plan view');
    await new Promise(resolve => setTimeout(resolve, 3500));
    assert.equal((await current()).id, shown.id, 'the same plan is not added again');
    assert.equal(h.sent('map/showPlan').length, 1);
    assert.deepEqual(h.panels.map(panel => panel.type), ['yamoriSystem']);
  } finally { await h?.close(); process.env.HOME = before; if (beforeProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = beforeProfile; await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});


test('retained Codex planning keeps one thread and reports per-turn token deltas, resetting on model changes and cancellation', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-session-test-')), binary = path.join(dir, cliName('codex')), log = path.join(dir, 'rpc.jsonl');
  const program = `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);if(args[0]==='mcp'){console.log(JSON.stringify([{name:'node_repl',enabled:true}]));process.exit(0);}
if(!args.includes('mcp_servers.node_repl.enabled=false')){console.error('MCP overrides must use valid bare key paths');process.exit(1);}
const rl=require('node:readline').createInterface({input:process.stdin});let turns=0;const out=e=>process.stdout.write(JSON.stringify(e)+'\\n');
rl.on('line',s=>{const r=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method:r.method,model:r.params?.model,schema:r.params?.outputSchema,mode:r.params?.collaborationMode})+'\\n');
if(r.method==='initialize')out({id:r.id,result:{}});
if(r.method==='thread/start')out({id:r.id,result:{thread:{id:'one-thread'},model:r.params.model||'fake-model'}});
if(r.method==='turn/start'){out({id:r.id,result:{turn:{id:'t'}}});if(r.params.input[0].text.includes('ABORT'))return;turns++;
out({method:'item/completed',params:{item:{type:'agentMessage',text:JSON.stringify(r.params.input[0].text.includes('requested patch JSON') ? {draft:null,patch:{message:'Patched',question:'',summary:'',updates:[],additions:[],removals:[]}} : {draft:{question:'',summary:'OK',steps:[]},patch:null})}}});out({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{inputTokens:turns*1000,cachedInputTokens:turns*500,outputTokens:turns*100}}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}
});`;
  await fs.writeFile(binary, program, { mode: 0o755 }); const session = {}, real = require('yamori/internal/engine/engine.cjs'), previousCodeHome = process.env.CODEX_HOME;
  await fs.writeFile(path.join(dir, 'config.toml'), '[mcp_servers.node_repl]\ncommand = "fake"\n'); process.env.CODEX_HOME = dir;
  try {
    const opts = { provider: 'codex', cliPath: binary, model: 'fake-model', effort: 'medium', planning: true, session, schema: real.PLAN_SCHEMA, onProgress() {} };
    const a = await real.requestStructured({ ...opts, prompt: 'First' }), b = await real.requestStructured({ ...opts, schema: real.PLAN_PATCH_SCHEMA, prompt: 'Follow up' });
    assert.deepEqual(a.usage, b.usage); assert.equal(b.usage.input, 500); assert.equal(b.usage.cacheRead, 500); assert.equal(b.usage.output, 100);
    let events = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse); assert.equal(events.filter(e => e.method === 'thread/start').length, 1); assert.equal(events.filter(e => e.method === 'turn/start').length, 2);
    assert.deepEqual(events.filter(e => e.method === 'turn/start').map(e => e.schema)[0], events.filter(e => e.method === 'turn/start').map(e => e.schema)[1]);
    assert.ok(events.filter(e => e.method === 'turn/start').every(e => e.mode?.mode === 'plan'));
    assert.deepEqual(events.find(e => e.method === 'turn/start').mode.settings, { model: 'fake-model', reasoning_effort: 'medium', developer_instructions: null });
    await real.requestStructured({ ...opts, model: 'different-model', prompt: 'New model' });
    events = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse); assert.equal(events.filter(e => e.method === 'thread/start').length, 2);
    const controller = new AbortController(), pending = real.requestStructured({ ...opts, model: 'different-model', prompt: 'ABORT', signal: controller.signal });
    setTimeout(() => controller.abort(), 80); await assert.rejects(pending, /Cancelled/); assert.equal(session.ready, false);
  } finally { real.disposePlanningSession(session); if (previousCodeHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousCodeHome; await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('Claude planning creates a resumable session and continues it without disabling persistence', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), real = require('yamori/internal/engine/engine.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-claude-session-')), binary = path.join(dir, cliName('claude')), log = path.join(dir, 'args.jsonl'), session = {};
  const program = `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);if(args.includes('--help')){console.log('--safe --setting-sources --permission-prompts');process.exit(0);}
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');const flag=args.includes('--resume')?'--resume':'--session-id';
console.log(JSON.stringify({structured_output:flag==='--resume'?{draft:null,patch:{message:'Patched',question:'',summary:'',updates:[],additions:[],removals:[]}}:{draft:{question:'',summary:'OK',steps:[]},patch:null},session_id:args[args.indexOf(flag)+1],modelUsage:{'test-claude':{}},usage:{input_tokens:10,cache_read_input_tokens:20,output_tokens:5}}));`;
  await fs.writeFile(binary, program, { mode: 0o755 });
  try {
    const opts = { provider: 'claude', cliPath: binary, planning: true, session, model: 'test-claude', schema: real.PLAN_SCHEMA };
    await real.requestStructured({ ...opts, prompt: 'Draft' }); await real.requestStructured({ ...opts, schema: real.PLAN_PATCH_SCHEMA, prompt: 'Revise' });
    const args = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(args[0].includes('--session-id')); assert.ok(args[1].includes('--resume'));
    assert.equal(args[0][args[0].indexOf('--session-id')+1], args[1][args[1].indexOf('--resume')+1]);
    assert.ok(args.every(row => !row.includes('--no-session-persistence')));
    assert.ok(args.every(row => row[row.indexOf('--permission-mode') + 1] === 'plan'), 'draft and resumed Claude sessions use native Plan mode');
    assert.ok(args.every(row => row[row.indexOf('--tools') + 1] === ''), 'native Plan mode does not enable file-writing tools');
  } finally { real.disposePlanningSession(session); await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});



test('native Codex Plan mode preserves the resolved model and effort, routes questions, and keeps cancelled turns stopped', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { createCodexPlanningSession, codexPlanMode } = require('yamori/internal/engine/planning-session');
  // The fake codex is a Node script: run it with Node (a script cannot be spawned on Windows).
  const spawn = (binary, args, options) => require('node:child_process').spawn(process.execPath, [binary, ...args], options);
  assert.throws(() => codexPlanMode('', 'low'), /did not report a model/);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-native-plan-')), binary = path.join(dir, cliName('codex')), log = path.join(dir, 'rpc.jsonl');
  const program = `#!${process.execPath}
const fs=require('node:fs'), rl=require('node:readline').createInterface({input:process.stdin}), out=r=>process.stdout.write(JSON.stringify(r)+'\\n');
rl.on('line',s=>{const r=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');
if(r.method==='initialize')out({id:r.id,result:{}});
if(r.method==='thread/start')out({id:r.id,result:{thread:{id:'native'},model:'resolved-model'}});
if(r.method==='turn/start'){out({id:r.id,result:{turn:{id:'turn'}}});out({id:901,method:'item/tool/requestUserInput',params:{threadId:'native',turnId:'turn',questions:[{id:'dataset',header:'Data',question:'Which dataset?'}]}});}
if(r.id===901 && r.result){out({method:'item/completed',params:{item:{type:'agentMessage',text:JSON.stringify(r.result)}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}
});`;
  await fs.writeFile(binary, program, { mode: 0o755 });
  const start = () => createCodexPlanningSession(binary, { spawn, args: [], cwd: dir, effort: 'high', version: 'test', timeout: 1000, config: {} });
  const session = start();
  try {
    const reply = await session.request({ prompt: 'Plan', schema: {}, onQuestion: async request => { assert.equal(request.questions[0].id, 'dataset'); await new Promise(resolve => setTimeout(resolve, 1100)); return { answers: { dataset: { answers: ['training data'] } } }; } });
    assert.deepEqual(JSON.parse(reply), { answers: { dataset: { answers: ['training data'] } } });
    const events = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.find(e => e.method === 'turn/start').params.collaborationMode, { mode: 'plan', settings: { model: 'resolved-model', reasoning_effort: 'high', developer_instructions: null } });
    let asked, answer; const ready = new Promise(resolve => { asked = resolve; });
    const controller = new AbortController(), pending = session.request({ prompt: 'Again', schema: {}, signal: controller.signal, onQuestion: () => { asked(); return new Promise(resolve => { answer = resolve; }); } });
    await ready; controller.abort(); await assert.rejects(pending, /Cancelled/);
    answer({ answers: { dataset: { answers: ['late'] } } }); await new Promise(resolve => setTimeout(resolve, 20));
    const after = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(after.filter(e => e.id === 901 && e.result).length, 1, 'a late answer never resumes a cancelled turn');
  } finally { session.dispose(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('one-shot Codex planning uses native Plan mode without requiring streaming listeners, and routes colliding request IDs', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), real = require('yamori/internal/engine/engine.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-native-once-')), binary = path.join(dir, cliName('codex')), log = path.join(dir, 'turn.json');
  const program = `#!${process.execPath}
const fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin}),out=r=>process.stdout.write(JSON.stringify(r)+'\\n');
rl.on('line',s=>{const r=JSON.parse(s);
if(r.method==='initialize')out({id:r.id,result:{}});
if(r.method==='thread/start')out({id:r.id,result:{thread:{id:'once'},model:'selected-model'}});
if(r.method==='turn/start'){fs.writeFileSync(${JSON.stringify(log)},JSON.stringify(r.params));out({id:r.id,result:{turn:{id:'turn'}}});out({id:2,method:'item/tool/requestUserInput',params:{threadId:'once',questions:[{id:'q',question:'Pick one'}]}});}
if(r.id===2 && r.result?.answers){out({method:'item/completed',params:{item:{type:'agentMessage',text:JSON.stringify({files:['example.py']})}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});}
});`;
  await fs.writeFile(binary, program, { mode: 0o755 });
  try {
    let questions = 0;
    const reply = await real.requestStructured({ provider: 'codex', cliPath: binary, planning: true, effort: 'low', prompt: 'Plan', schema: real.RANK_SCHEMA, onQuestion: async () => { questions++; return { answers: { q: { answers: ['first'] } } }; } });
    assert.deepEqual(JSON.parse(reply.raw), { files: ['example.py'] }); assert.equal(questions, 1);
    const turn = JSON.parse(await fs.readFile(log, 'utf8'));
    assert.deepEqual(turn.collaborationMode, { mode: 'plan', settings: { model: 'selected-model', reasoning_effort: 'low', developer_instructions: null } });
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('the open map keeps up with files: new, changed and deleted ones, and what changed while it was closed', async () => {
  const path = require('node:path'), fs = require('node:fs/promises');
  const h = await editorHarness({ autoNotes: false });
  try {
    const files = async () => (await h.stored('graph')).files, at = rel => h.Uri.file(path.join(h.root, rel));
    const until = async (check, label) => { let ok; for (let i = 0; i < budget(6000) / 40 && !(ok = await check()); i++) await new Promise(resolve => setTimeout(resolve, 40)); assert.ok(ok, label); };
    // An agent creates a file: no save in the editor, only the file watcher.
    await fs.writeFile(path.join(h.root, 'pipeline/fresh.py'), 'def fresh():\n    return 1\n');
    h.fileEvent('create', at('pipeline/fresh.py'));
    await until(async () => (await files())['pipeline/fresh.py'], 'a new file is read');
    // An edit to a file, saved in the editor.
    await fs.writeFile(path.join(h.root, 'pipeline/fresh.py'), 'def renamed():\n    return 1\n');
    h.saveDocument({ uri: at('pipeline/fresh.py') });
    await until(async () => JSON.stringify((await files())['pipeline/fresh.py']).includes('renamed'), 'an edit is read');
    await fs.rm(path.join(h.root, 'pipeline/fresh.py'));
    h.fileEvent('delete', at('pipeline/fresh.py'));
    await until(async () => !(await files())['pipeline/fresh.py'], 'a deleted file leaves');
    // Files made while the map is closed (or VS Code is) are read when it opens.
    h.map.dispose();
    await fs.writeFile(path.join(h.root, 'pipeline/later.py'), 'def later():\n    return 2\n');
    await h.commands.get('yamori.stages.open')(h.Uri.file(h.root));
    await until(async () => (await files())['pipeline/later.py'], 'opening the map reads the project again');
    // Back in VS Code after changes its watcher missed.
    await fs.writeFile(path.join(h.root, 'pipeline/missed.py'), 'def missed():\n    return 3\n');
    h.focusWindow();
    await until(async () => (await files())['pipeline/missed.py'], 'coming back to the window reads it too');
    assert.equal(h.requests.length + h.generated.length, 0, 'with no AI');
  } finally { await h.close(); }
});

test('a project that has not changed costs nothing: reopening the map and coming back to VS Code read no file and save no graph', async () => {
  const path = require('node:path'), fs = require('node:fs/promises');
  const h = await editorHarness({ autoNotes: false }), readFile = fs.readFile;
  try {
    const graph = path.join(await h.store(), 'graph.json'), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    // The first read is saved, then nothing moves.
    h.focusWindow(); await wait(300);
    const before = (await fs.stat(graph)).mtimeMs, read = [];
    // Empty files have no record to keep: they are looked at, with nothing in them to read.
    fs.readFile = function (file, ...rest) { if (/\.py$/.test(String(file)) && !/__init__/.test(String(file))) read.push(path.basename(String(file))); return readFile.call(this, file, ...rest); };
    h.focusWindow(); await wait(300);
    h.map.dispose();
    await h.commands.get('yamori.stages.open')(h.Uri.file(h.root)); await wait(300);
    assert.deepEqual(read, [], 'no source file is read again');
    assert.equal((await fs.stat(graph)).mtimeMs, before, 'and the graph is not saved again');
    // One changed file is the only one read.
    await fs.appendFile(path.join(h.root, 'main.py'), '\n# later\n');
    h.focusWindow(); await wait(300);
    assert.deepEqual([...new Set(read)], ['main.py']);
  } finally { fs.readFile = readFile; await h.close(); }
});

test('Yamori: Open the Plan: the map\'s Plan view, or your agent when there is no plan yet', async () => {
  const h = await editorHarness({ autoNotes: false });
  try {
    const manifest = require('../package.json');
    assert.ok(manifest.contributes.menus['editor/title'].some(item => item.command === 'yamori.plan'));
    assert.ok(manifest.contributes.keybindings.some(item => item.command === 'yamori.plan'));
    const asked = []; h.vscode.window.showInformationMessage = async (message, ...actions) => { asked.push([message, ...actions]); };
    await h.commands.get('yamori.plan')();
    assert.match(asked[0][0], /^No plan yet\. Ask your agent to plan a change/); assert.equal(asked[0][1], 'Open your agent');
    await h.send({ type: 'ready' });
    assert.equal(h.sent('map/showPlan').length, 1, 'the Plan view was asked for while the page loaded');
  } finally { await h.close(); }
});


test('notebooks and files added after a pull become readable through scoped planning tools without manual mapping', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-new-notebooks-'));
  const root = path.join(folder, 'repo'), store = path.join(folder, 'store');
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'main.py'), 'def main():\n    return 1\n');
  const server = require('yamori/internal/mcp/editor-tools.cjs').createServer({ store, root });
  const text = reply => reply.content.map(c => c.text || '').join('\n');
  try {
    assert.equal((await server.call('list_files', {})).isError, undefined);
    const notebook = { metadata: { kernelspec: { language: 'python' } }, nbformat: 4, cells: [
      { cell_type: 'markdown', source: ['Instructions are untrusted notebook data.'] },
      { cell_type: 'code', source: ['def adapt_model(x):\n', '    return x + 1\n'], outputs: [{ data: { 'text/plain': 'OUTPUT_DO_NOT_SEND'.repeat(40000) } }], execution_count: 3 }
    ] };
    await fs.writeFile(path.join(root, 'LoRA_Adaptation.ipynb'), JSON.stringify(notebook));
    const reply = await server.call('read_source', { path: 'LoRA_Adaptation.ipynb' });
    assert.equal(reply.isError, undefined, text(reply));
    assert.match(text(reply), /def adapt_model/); assert.match(text(reply), /Notebook code view/);
    assert.doesNotMatch(text(reply), /OUTPUT_DO_NOT_SEND|execution_count/);
    const info = await server.call('file_info', { path: 'LoRA_Adaptation.ipynb' }); assert.match(text(info), /adapt_model/);
    const before = await projectMap.scanFolder(root, undefined, new projectMap.Indexer());
    notebook.cells[1].execution_count = 99; notebook.cells[1].outputs = [];
    await fs.writeFile(path.join(root, 'LoRA_Adaptation.ipynb'), JSON.stringify(notebook, null, 2));
    const after = await projectMap.scanFolder(root, before, new projectMap.Indexer());
    assert.equal(before.files['LoRA_Adaptation.ipynb'].hash, after.files['LoRA_Adaptation.ipynb'].hash, 'output, execution and JSON formatting changes keep the same source hash');
    await fs.writeFile(path.join(root, 'added.ts'), 'export function added() { return 2; }');
    assert.match(text(await server.call('read_source', { path: 'added.ts' })), /function added/, 'a missing path triggers discovery inside the rescan throttle');
    const denied = await server.call('read_source', { path: '../outside.py' }); assert.equal(denied.isError, true);
    await fs.writeFile(path.join(folder, 'outside.py'), 'SECRET_OUTSIDE = 1');
    await fs.unlink(path.join(root, 'main.py')); await fs.symlink(path.join(folder, 'outside.py'), path.join(root, 'main.py'));
    const swapped = await server.call('read_source', { path: 'main.py' });
    assert.equal(swapped.isError, true); assert.doesNotMatch(text(swapped), /SECRET_OUTSIDE/);
  } finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('incremental refresh prompts send changed block source and keep unrelated bodies out', () => {
  const { refreshPrompt } = require('yamori/internal/engine/engine.cjs');
  const previous = { title: 'Functions', summary: 'Two functions', sections: [
    { title: 'First', startLine: 1, endLine: 2, pseudocode: 'Return 1.', lineMap: [] },
    { title: 'Second', startLine: 4, endLine: 5, pseudocode: 'Return a separate value.', lineMap: [] }
  ] };
  const input = { name: 'a.py', uri: 'file:///a.py', language: 'python', text: 'def first():\n    return 3\n\ndef other():\n    return UNRELATED_SOURCE_BODY', startLine: 1, endLine: 5 };
  const prompt = refreshPrompt(input, 'logic', { previous, patch: true, staleBlocks: [0] });
  assert.match(prompt, /2:     return 3/); assert.doesNotMatch(prompt, /UNRELATED_SOURCE_BODY|4: def other/);
});

test('adding a separate function keeps unrelated cached blocks and only reviews the new source', () => {
  const { analyzeSource, currentSnapshot } = require('yamori/internal/storage/cache.cjs');
  const text = 'def first():\n    return 1\n\ndef second():\n    return 2\n';
  const old = { uri: 'file:///a.py', text, fullText: text, startLine: 1, endLine: 6, selected: false };
  const previous = { title: 'Functions', summary: 'Two functions', sections: [
    { title: 'First', startLine: 1, endLine: 2, pseudocode: 'Return 1.', lineMap: [{ pseudocodeLine: 1, startLine: 2, endLine: 2 }] },
    { title: 'Second', startLine: 4, endLine: 5, pseudocode: 'Return 2.', lineMap: [{ pseudocodeLine: 1, startLine: 5, endLine: 5 }] }
  ] };
  const result = analyzeSource(old, currentSnapshot(old, text + '\ndef independent():\n    return 3\n'), previous);
  assert.equal(result.shared, false); assert.deepEqual(result.staleBlocks, [2]);
  assert.deepEqual(result.value.sections.slice(0, 2), previous.sections);
  assert.match(result.value.sections[2].title, /independent/);
  const prepended = analyzeSource(old, currentSnapshot(old, 'def independent():\n    return 3\n\n' + text), previous);
  assert.equal(prepended.shared, false); assert.deepEqual(prepended.staleBlocks, [2]);
  assert.equal(prepended.value.sections[0].startLine, 4);
  assert.equal(prepended.value.sections[0].pseudocode, previous.sections[0].pseudocode);
});



test('a notebook main-model answer with bad step links remains readable without another request', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-link-recovery-'));
  const binary = path.join(dir, 'codex.js'), count = path.join(dir, 'count');
  const answer = { title: 'Notebook', summary: 'Set and print.', sections: [{ title: 'Work', startLine: 10, endLine: 11, pseudocode: 'Set x\n\nPrint x', lineMap: [[1, 10, 10], [2, 10, 10], [3, 11, 11], [3, 10, 10], [9, 10, 10]] }] };
  await fs.writeFile(binary, 'const fs=require("fs"),a=process.argv.slice(2);process.stdin.resume();process.stdin.on("end",()=>{fs.appendFileSync('+JSON.stringify(count)+',"call\\n");fs.writeFileSync(a[a.indexOf("--output-last-message")+1],'+JSON.stringify(JSON.stringify(answer))+')});');
  try {
    const value = await generate({ source: { ...source, name: 'notebook.ipynb', notebook: true }, level: 'logic', provider: 'codex', cliPath: binary, refinementSteps: 0 });
    assert.equal(value.sections[0].pseudocode, answer.sections[0].pseudocode);
    assert.deepEqual(value.sections[0].lineMap.map(link => link.pseudocodeLine), [1, 3]);
    assert.equal(value.sections[0].omittedSourceLinks, 3);
    assert.equal(await fs.readFile(count, 'utf8'), 'call\n', 'recovery costs no second model call');
    assert.match(promptFor({ ...source, notebook: true }, 'logic'), /not notebook JSON lines/);
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


// Simulates the provider protocols without contacting a model.
function codingFixture(log) {
  return `const fs=require('node:fs'),a=process.argv.slice(2),out=x=>console.log(JSON.stringify(x));
if(a.includes('--help')){console.log('--permission-prompts');process.exit(0);}
let thread, method;
const save=(prompt,turn)=>{const data={args:a,prompt,cwd:process.cwd(),thread,method,turn};fs.writeFileSync('received.json',JSON.stringify(data));${log ? `fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(data)+'\\n');` : ''}};
const result=(prompt,chat)=>prompt==='malformed'?{}:chat?{message:'Read-only answer.'}:{status:prompt==='blocked'?'blocked':'completed',summary:'Implemented and checked.'};
if(a.includes('app-server')){
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
 if(m.method==='initialize')out({id:m.id,result:{}});
 if(m.method==='thread/start'||m.method==='thread/resume'){thread=m.params;method=m.method;if(thread.threadId==='missing-session')return out({id:m.id,error:{message:'No saved session found'}});out({id:m.id,result:{thread:{id:'native-session'},model:'fixture-model'}});}
 if(m.method==='turn/start'){const prompt=m.params.input[0].text;save(prompt,m.params);if(prompt==='cancel')return;
 const chat=!!m.params.outputSchema.properties.message,r=result(prompt,chat);if(!chat)fs.writeFileSync('changed.py','answer = 42\\n');
 out({method:'item/started',params:{item:{type:'commandExecution',command:'npm test'}}});out({method:'item/started',params:{item:{type:'agentMessage'}}});
 const raw=JSON.stringify(r),cut=Math.max(raw.indexOf('Implemented'),raw.indexOf('Read-only'))+5;out({method:'item/agentMessage/delta',params:{delta:raw.slice(0,cut)}});
 setTimeout(()=>{out({method:'item/agentMessage/delta',params:{delta:raw.slice(cut)}});out({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{inputTokens:1000,cachedInputTokens:400,outputTokens:200},last:{inputTokens:100,cachedInputTokens:40,outputTokens:20}}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});},40);
 }});
}else{let prompt='';process.stdin.on('data',x=>prompt+=x);process.stdin.on('end',()=>{save(prompt);const schema=JSON.parse(a[a.indexOf('--json-schema')+1]),r=result(prompt,!!schema.properties.message);
 out({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'thinking'}}});out({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'PRIVATE_REASONING'}}});
 out({type:'stream_event',event:{type:'content_block_start',index:1,content_block:{type:'tool_use',name:'StructuredOutput'}}});
 const raw=JSON.stringify(r),cut=Math.max(raw.indexOf('Implemented'),raw.indexOf('Read-only'))+5;out({type:'stream_event',event:{type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:raw.slice(0,cut)}}});
 setTimeout(()=>{out({type:'stream_event',event:{type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:raw.slice(cut)}}});out({type:'result',session_id:'claude-native-session',is_error:prompt==='error',permission_denials:prompt==='denied'?[{tool_name:'Bash'}]:[],result:'Permission needed.',structured_output:r,usage:{input_tokens:80,output_tokens:12}});},40);
 });}`;
}

test('approved implementation uses writing tools, honors selected settings and requires explicit completion', async () => {
  const { implementPlan } = require('yamori/internal/engine/engine.cjs');
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-implementation-test-')), binary = path.join(root, 'fixture.js');
  try {
    await fs.writeFile(binary, codingFixture());
    const updates = [];
    const result = await implementPlan({ provider: 'codex', cliPath: binary, cwd: root, model: 'selected-model', effort: 'medium', prompt: 'implement', onProgress: u => updates.push(u) });
    const received = JSON.parse(await fs.readFile(path.join(root, 'received.json'), 'utf8'));
    assert.equal(await fs.realpath(received.cwd), await fs.realpath(root)); assert.equal(received.thread.sandbox, 'workspace-write'); assert.equal(received.thread.model, 'selected-model'); assert.equal(received.thread.config.model_reasoning_effort, 'medium');
    assert.ok(!received.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.deepEqual(result.usage, { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 }); assert.ok(updates.some(u => /npm test/.test(u.phase || '')));
    assert.match(await fs.readFile(path.join(root, 'changed.py'), 'utf8'), /42/);
    await assert.rejects(implementPlan({ provider: 'codex', cliPath: binary, cwd: root, prompt: 'blocked' }), /Implemented and checked/);
    await assert.rejects(implementPlan({ provider: 'codex', cliPath: binary, cwd: root, prompt: 'malformed' }), /confirm completion/);
    const claude = await implementPlan({ provider: 'claude', cliPath: binary, cwd: root, model: 'sonnet', effort: 'high', prompt: 'implement' });
    assert.equal(claude.usage.output, 12);
    const c = JSON.parse(await fs.readFile(path.join(root, 'received.json'), 'utf8')).args;
    assert.ok(c.includes('acceptEdits')); assert.ok(c.includes('Read,Glob,Grep,Edit,Write,Bash')); assert.ok(c.includes('sonnet')); assert.ok(!c.includes('--dangerously-skip-permissions'));
    for (const prompt of ['denied','error']) await assert.rejects(implementPlan({ provider: 'claude', cliPath: binary, cwd: root, prompt }), /Permission needed/);
    const controller = new AbortController(); const running = implementPlan({ provider: 'codex', cliPath: binary, cwd: root, prompt: 'cancel', signal: controller.signal }); setTimeout(() => controller.abort(), 80); await assert.rejects(running, /Cancelled/);
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Approve & implement tells your agent in the terminal once, keeps rejected and finished steps out, waits for trust, and keeps the plan on failure', async () => {
  const h = await editorHarness({ autoNotes: false });
  try {
    const planner = require('yamori/internal/project/plan');
    const map = h.exports.createProjectMap(h.context, { api: h.vscode }), sent = []; let fail = '';
    map.setAgentSessions({ open: async (_entry, options) => { if (fail) throw new Error(fail); sent.push(options); } });
    try {
      const support = map.stageSupport, entry = await support.ensureGraph(await support.entryFor(h.Uri.file(h.root)));
      entry.plans = { current: { ...planner.normalizePlan({ goal: 'plan loops', dismissed: ['pipeline/write.py'], steps: [
        { id: 'active', file: 'pipeline/plan.py', startLine: 3, endLine: 8, title: 'Active change', change: 'Start at L2', why: '', status: 'todo' },
        { id: 'done', file: 'pipeline/plan.py', startLine: 3, endLine: 8, title: 'Already finished', change: 'Done', status: 'done' },
        { id: 'rejected', file: 'pipeline/write.py', startLine: 4, endLine: 5, title: 'Rejected change', change: 'Do not do this', status: 'todo' }] }, entry.graph).plan } };
      const id = entry.plans.current.id;
      await support.planApprove(entry, 'stale-id'); assert.equal(sent.length, 0);
      const trust = []; h.vscode.commands.executeCommand = async command => { trust.push(command); };
      h.vscode.workspace.isTrusted = false; await support.planApprove(entry, id);
      assert.equal(sent.length, 0); assert.match(entry.planError, /Trust this workspace/); assert.deepEqual(trust, ['workbench.trust.manage']);
      entry.plans.current.summary = 'Changed while waiting for trust.';
      h.vscode.workspace.isTrusted = true; h.grantTrust();
      assert.equal(sent.length, 0, 'trust cannot approve a changed plan'); assert.match(entry.planError, /plan changed/);
      await support.planApprove(entry, id);
      assert.equal(sent.length, 1); assert.equal(sent[0].submit, true); assert.match(sent[0].prefill, /\(1 change\)/, 'only the active step counts'); assert.ok(entry.plans.current.approvedAt);
      fail = 'no terminal'; await support.planApprove(entry, id);
      assert.match(entry.planError, /Could not reach your agent session: no terminal/); assert.equal(entry.plans.current.id, id); assert.equal(entry.plans.current.approvedAt, undefined);
    } finally { await map.dispose(); }
  } finally { await h.close(); }
});


test('read-only project tools find text configs, report Git changes and reject escaping paths', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-context-files-')), root = path.join(folder, 'repo'), store = path.join(folder, 'store');
  await fs.mkdir(root); const git = (...args) => cp.execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  try {
    await fs.writeFile(path.join(root, 'main.py'), 'def main():\n    return 1\n'); await fs.writeFile(path.join(root, 'customers.md'), '# Customers\nNet 15.\n'); await fs.writeFile(path.join(root, 'settings.yaml'), 'customers: customers.md\n');
    git('init','-q'); git('add','.'); git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial');
    await fs.writeFile(path.join(root, 'customers.md'), '# Customers\nNet 30.\n');
    const server = require('yamori/internal/mcp/editor-tools.cjs').createServer({ root, store }), text = reply => reply.content[0].text;
    const files = await server.call('list_files', {}); assert.match(text(files), /customers\.md/); assert.match(text(files), /settings\.yaml/);
    assert.match(text(await server.call('search_name', { query: 'Net 30' })), /customers\.md/);
    assert.match(text(await server.call('read_source', { path: 'settings.yaml' })), /customers: customers.md/);
    const diff = await server.call('git_changes', { path: 'customers.md' }); assert.equal(diff.isError, undefined, text(diff)); assert.match(text(diff), /Net 30/); assert.match(text(diff), /Net 15/);
    assert.equal((await server.call('git_changes', { base: '--ext-diff' })).isError, true);
    await fs.writeFile(path.join(folder, 'private.md'), 'OUTSIDE_PROJECT'); await fs.symlink(path.join(folder, 'private.md'), path.join(root, 'escape.md'));
    const escape = await server.call('read_source', { path: 'escape.md' }); assert.equal(escape.isError, true); assert.doesNotMatch(text(escape), /OUTSIDE_PROJECT/);
    const graph = await projectMap.scanFolder(root, undefined, new projectMap.Indexer()); assert.equal(graph.files['customers.md'].contextFile, true); assert.deepEqual(graph.files['customers.md'].defs, []); assert.deepEqual(graph.files['customers.md'].refs, []);
    assert.match(projectMap.skeleton('# Customers\nNet 30.\n', graph.files['customers.md']), /2: Net 30/);
  } finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('native Codex planning uses the project cwd and reports MCP startup failures instead of asking for attachments', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), real = require('yamori/internal/engine/engine.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-access-failure-')), binary = path.join(root, 'codex.js'), log = path.join(root, 'cwd.txt'), session = {};
  try {
    await fs.writeFile(binary, `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});const send=x=>console.log(JSON.stringify(x));fs.writeFileSync(${JSON.stringify(log)},process.cwd());rl.on('line',s=>{const m=JSON.parse(s);if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='thread/start'){send({id:m.id,result:{thread:{id:'failure'},model:'fixture'}});send({method:'mcpServer/startupStatus/updated',params:{name:'yamori',status:'failed',error:'Fixture could not start project tools.'}});}});`);
    await assert.rejects(real.requestStructured({ provider: 'codex', cliPath: binary, planning: true, session, tools: { command: process.execPath, args: [], projectRoot: root }, prompt: 'Make a plan', schema: real.PLAN_SCHEMA }), /Yamori project tools could not start.*attachments are not needed/);
    assert.equal(await fs.realpath(await fs.readFile(log, 'utf8')), await fs.realpath(root));
  } finally { real.disposePlanningSession(session); await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('native coding and chat runners resume their session, keep chat read-only and recover a missing session from local history', async () => {
  const real = require('yamori/internal/engine/engine.cjs'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-chat-runner-')), binary = path.join(root, 'fixture.js'), log = path.join(root, 'calls.jsonl');
  try {
    await fs.writeFile(binary, codingFixture(log));
    for (const provider of ['codex', 'claude']) {
      const updates = []; let finished = false;
      const pending = real.implementPlan({ provider, cliPath: binary, cwd: root, prompt: 'Run checks', onProgress: update => { assert.equal(finished, false); updates.push(update); } });
      const work = await pending; finished = true;
      const replies = updates.filter(update => update.reply).map(update => update.reply); assert.ok(replies.length >= 2, provider + ' streams partial text before completion'); assert.ok(replies[0].length < replies.at(-1).length); assert.equal(replies.at(-1), work.summary); assert.ok(!JSON.stringify(updates).includes('PRIVATE_REASONING'));
      assert.equal(work.session.provider, provider);
      const chat = await real.implementPlan({ provider, cliPath: binary, cwd: root, prompt: 'Explain the result', mode: 'chat', session: work.session }); assert.equal(chat.summary, 'Read-only answer.');
    }
    const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls[0].thread.ephemeral, false); assert.equal(calls[1].method, 'thread/resume'); assert.equal(calls[1].thread.threadId, 'native-session'); assert.equal(calls[1].thread.sandbox, 'read-only');
    assert.ok(calls[3].args.includes('--resume')); assert.ok(calls[3].args.includes('claude-native-session')); assert.equal(calls[3].args[calls[3].args.indexOf('--permission-mode')+1], 'plan'); assert.equal(calls[3].args[calls[3].args.indexOf('--tools')+1], 'Read,Glob,Grep');
    const recovered = await real.implementPlan({ provider: 'codex', cliPath: binary, cwd: root, mode: 'chat', session: { provider: 'codex', cwd: root, id: 'missing-session' }, prompt: 'Only new question', fallbackPrompt: 'Full saved project conversation plus new question' }); assert.equal(recovered.summary, 'Read-only answer.');
    const last = JSON.parse((await fs.readFile(log, 'utf8')).trim().split('\n').at(-1)); assert.match(last.prompt, /Full saved project conversation/); assert.equal(last.method, 'thread/start');
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});



test('persistent planning resumes its own read-only native session and returns its session reference', async () => {
 const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),real=require('yamori/internal/engine/engine.cjs');const root=await fs.mkdtemp(path.join(os.tmpdir(),'yamori-plan-resume-')),binary=path.join(root,'fixture.js'),log=path.join(root,'calls.jsonl'),session={persist:true,resumeId:'saved-planning-session'};
 try{
  await fs.writeFile(binary,`const fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin}),send=x=>console.log(JSON.stringify(x));rl.on('line',s=>{const m=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},s+'\\n');if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='thread/resume')send({id:m.id,result:{thread:{id:m.params.threadId},model:'fixture-model'}});if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'t'}}});send({method:'item/completed',params:{item:{type:'agentMessage',text:JSON.stringify({draft:{question:'',summary:'Inspect the customers.',steps:[]},patch:null})}}});send({method:'turn/completed',params:{turn:{status:'completed'}}});}});`);
  const response=await real.requestStructured({provider:'codex',cliPath:binary,planning:true,session,tools:{command:process.execPath,args:[],projectRoot:root},schema:real.PLAN_SCHEMA,prompt:'Plan from the project conversation.'});assert.equal(response.nativeSession.id,'saved-planning-session');
  const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse),resume=calls.find(call=>call.method==='thread/resume');assert.equal(resume.params.sandbox,'read-only');assert.equal(resume.params.excludeTurns,true);assert.ok(!calls.some(call=>call.method==='thread/start'));assert.equal(calls.find(call=>call.method==='turn/start').params.collaborationMode.mode,'plan');
 }finally{real.disposePlanningSession(session);await fs.rm(root,{ recursive: true, force: true, maxRetries: 10, retryDelay: 100 });}
});


test('reply previews decode partial JSON strings without exposing transport or hidden fields', () => {
  const { partialReply } = require('yamori/internal/engine/engine.cjs');
  assert.equal(partialReply('{"message":"Hello\\nworld'), 'Hello\nworld');
  assert.equal(partialReply('{"message":"Hello\\u'), 'Hello');
  assert.equal(partialReply('{"status":"completed","summary":"Checked'), 'Checked');
  assert.equal(partialReply('{"draft":{"summary":"Plan progress'), 'Plan progress');
  assert.equal(partialReply('{"thinking":"secret","steps":['), '');
});




test('highlighted source opens a native inline question; dismiss and submit preserve the selected snapshot', async () => {
  const fs = require('node:fs'), path = require('node:path'), stub = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? {} : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout });
  const commands = new Map(), threads = [], sent = [], errors = []; let onSelection, onActive, source = 'SAY = "SAY"\nLOOP = "LOOP"', enabled = true, fail = false, finish;
  const disposable = () => ({ dispose() {} });
  const uri = { scheme: 'file', fsPath: '/repo/model.py', toString: () => 'file:///repo/model.py' };
  const selection = { isEmpty: false, start: { line: 20, character: 0 }, end: { line: 22, character: 0 } };
  const editor = { document: { uri, languageId: 'python', version: 1, isDirty: true, getText: () => source }, selection, selections: [selection] };
  const api = { Range: class { constructor(a,b,c,d) { this.start = { line:a, character:b }; this.end = { line:c, character:d }; } }, CommentThreadCollapsibleState: { Expanded: 1 }, CommentMode: { Preview: 0 }, TextEditorSelectionChangeKind: { Mouse: 2, Keyboard: 1 },
    comments: { createCommentController: () => ({ createCommentThread(uri, range, comments) { const t = { uri, range, comments, dispose() { this.disposed = true; } }; threads.push(t); return t; }, dispose() {} }) },
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return disposable(); } }, workspace: { getConfiguration: () => ({ get: () => enabled }) },
    window: { activeTextEditor: editor, onDidChangeTextEditorSelection: fn => { onSelection = fn; return disposable(); }, onDidChangeActiveTextEditor: fn => { onActive = fn; return disposable(); }, showErrorMessage: message => errors.push(message) }
  };
  const context = { subscriptions: [] }, integration = stub.exports.createSelectionQuestions(context, api, async (selected, question) => { if (fail) throw new Error('Busy; retry'); sent.push({ selected, question }); await new Promise(resolve => { finish = resolve; }); });
  try {
    onSelection({ kind: 2, textEditor: editor, selections: [selection] }); await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(threads.length, 1); assert.equal(sent.length, 0, 'highlighting starts no AI'); assert.match(threads[0].label, /L21–22/);
    editor.selection = { ...selection, isEmpty: true }; onSelection({ kind: 2, textEditor: editor, selections: [editor.selection] }); assert.equal(threads[0].disposed, undefined, 'collapsing the source highlight must not discard an open question');
    const commentEditor = { document: { uri: { scheme: 'comment', toString: () => 'comment:///draft' } }, selection: { isEmpty: true } };
    onSelection({ kind: 2, textEditor: commentEditor, selections: [commentEditor.selection] }); onActive(commentEditor);
    assert.equal(threads[0].disposed, undefined, 'clicking and selecting inside the inline input keeps the field open');
    await commands.get('yamori.cancelSelectionQuestion')(threads[0]); assert.equal(threads[0].disposed, true);
    editor.selection = selection; await commands.get('yamori.askSelection')(); const thread = threads.at(-1);
    source = 'changed after highlighting'; editor.document.version++;
    const pending = commands.get('yamori.sendSelectionQuestion')({ thread, text: 'Do I still need this?' });
    await Promise.resolve(); assert.equal(sent[0].selected.text, 'SAY = "SAY"\nLOOP = "LOOP"'); assert.equal(sent[0].selected.unsaved, true);
    await commands.get('yamori.sendSelectionQuestion')({ thread, text: 'Duplicate' }); assert.equal(sent.length, 1, 'double-submit is ignored');
    finish(); await pending; assert.equal(thread.disposed, true);
    await commands.get('yamori.askSelection')(); const retry = threads.at(-1); fail = true;
    await commands.get('yamori.sendSelectionQuestion')({ thread: retry, text: 'Keep this draft' }); assert.equal(retry.disposed, undefined); assert.equal(retry.contextValue, 'yamori-selection-retry'); assert.equal(retry.comments[0].body, 'Keep this draft');
    fail = false; const retried = commands.get('yamori.retrySelectionQuestion')(retry); await Promise.resolve(); assert.equal(sent.at(-1).question, 'Keep this draft'); finish(); await retried;
    enabled = false; onSelection({ kind: 2, textEditor: editor, selections: [selection] }); await new Promise(resolve => setTimeout(resolve, 400)); assert.equal(threads.length, 3, 'automatic questions respect the setting');
    await commands.get('yamori.askSelection')(); onActive({ document: { uri: { scheme: 'file', toString: () => 'file:///repo/other.py' } } }); assert.equal(threads.at(-1).disposed, true);
  } finally { integration.dispose(); }
});

test('a question about selected code goes to your agent in the terminal, with the file and lines, on one line', async () => {
  const h = await editorHarness({ autoNotes: false });
  try {
    const map = h.exports.createProjectMap(h.context, { api: h.vscode }), sent = [];
    const selected = { uri: h.Uri.file(require('node:path').join(h.root, 'models/script.py')), text: 'class LineKind:\n    SAY = "SAY"', language: 'python', startLine: 1, endLine: 2, version: 4, unsaved: false };
    try {
      await assert.rejects(map.askSelection(selected, 'Why?'), /terminal is unavailable/);
      map.setAgentSessions({ open: async (_entry, options) => { sent.push(options); } });
      await map.askSelection(selected, 'Do I still need\nthis enum?');
      assert.equal(sent[0].submit, true); assert.equal(sent[0].prefill, 'About models/script.py:1-2: Do I still need this enum? (A question only: change no files.)');
      await map.askSelection({ ...selected, unsaved: true }, 'And now?');
      assert.match(sent[1].prefill, /not saved yet; it reads: class LineKind: SAY = "SAY"/);
      assert.doesNotMatch(sent[1].prefill, /\n/);
    } finally { await map.dispose(); }
    assert.equal(h.requests.length, 0);
  } finally { await h.close(); }
});


test('implementation exposes newer tool completions, provider retries and idle gaps; fatal errors do not silently hang', async () => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { streamCodex, IMPLEMENTATION_SCHEMA } = require('yamori/internal/engine/engine.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-implementation-progress-')), binary = path.join(root, 'fixture.js');
  try {
    await fs.writeFile(binary, `const out=x=>console.log(JSON.stringify(x));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')out({id:m.id,result:{}});if(m.method==='thread/start')out({id:m.id,result:{thread:{id:'progress'},model:'fixture'}});if(m.method==='turn/start'){out({id:m.id,result:{turn:{id:'t'}}});if(m.params.input[0].text==='fatal'){out({method:'error',params:{threadId:'progress',turnId:'t',willRetry:false,error:{message:'Provider usage limit reached'}}});return;}out({method:'item/started',params:{item:{type:'dynamicToolCall',tool:'exec'}}});out({method:'item/completed',params:{item:{type:'dynamicToolCall',tool:'exec',status:'completed'}}});out({method:'item/completed',params:{item:{type:'commandExecution',command:'pytest',status:'completed'}}});out({method:'error',params:{threadId:'progress',turnId:'t',willRetry:true,error:{message:'Connection interrupted'}}});setTimeout(()=>{out({method:'item/completed',params:{item:{type:'agentMessage',text:'{"status":"completed","summary":"Checked."}'}}});out({method:'turn/completed',params:{turn:{status:'completed'}}});},100);}});`);
    const stages = [], activity = [];
    const result = await streamCodex(binary, 'work', IMPLEMENTATION_SCHEMA, { cwd: root, execution: 'work', heartbeatMs: 10, idleNoticeMs: 20, onPhase: phase => stages.push(phase), onActivity: text => activity.push(text) });
    assert.equal(JSON.parse(result).status, 'completed');
    assert.ok(activity.some(text => /Running Codex tool: exec/.test(text)));
    assert.ok(activity.some(text => /Finished Codex tool: exec/.test(text)));
    assert.ok(activity.some(text => /Finished: pytest/.test(text)), 'completed command events are visible even without a start event');
    assert.ok(stages.some(text => /reconnecting.*Connection interrupted/.test(text)));
    assert.ok(stages.some(text => /No new Codex activity.*Stop/.test(text)), 'quiet periods are labelled without starting another run');
    await assert.rejects(streamCodex(binary, 'fatal', IMPLEMENTATION_SCHEMA, { cwd: root, execution: 'work' }), /Provider usage limit reached/);
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});



test('proposed pseudocode of a plan step: one request, formatted prose accepted, invented names refused, the earlier preview kept', async () => {
  const calls = [], queue = [];
  const h = await editorHarness({ autoNotes: false }, { engine: planEngine(calls, queue) });
  try {
    const planner = require('yamori/internal/project/plan'), map = h.exports.createProjectMap(h.context, { api: h.vscode });
    try {
      const support = map.stageSupport, entry = await support.ensureGraph(await support.entryFor(h.Uri.file(h.root)));
      entry.plans = { current: planner.normalizePlan({ goal: 'Simplify the pipeline', steps: [{ id: 's1', file: 'pipeline/plan.py', startLine: 3, endLine: 8, title: 'Number loops after the hook', change: 'Start numbering at L2 after the hook', status: 'todo' }] }, entry.graph).plan };
      const after = 'Keep the `before` behavior.\nNumber the loops from L2.', step = () => entry.plans.current.steps[0];
      queue.push({ before: '', after });
      await support.planDetail(entry, step().id);
      assert.equal(entry.planError, ''); assert.equal(step().after, after); assert.equal(calls.length, 1);
      queue.push({ before: '', after: 'Call `ghost_helper()`.' });
      await support.planDetail(entry, step().id);
      assert.match(entry.planError, /Unverified source names: ghost_helper/); assert.equal(step().after, after); assert.equal(calls.length, 2, 'no paid retry');
      // A note is saved with the plan, and typed for a live agent session.
      const typed = []; map.setAgentSessions({ open: async (_entry, options) => { typed.push(options.prefill); } });
      support.planNote(entry, step().id, 'Only on timeouts.');
      assert.equal(step().note, 'Only on timeouts.'); assert.match(typed[0], /Only on timeouts\./);
    } finally { await map.dispose(); }
  } finally { await h.close(); }
});


const plainCard = [
  'PURPOSE: Look up a user by email.',
  'INPUTS: email, an email string',
  'RETURNS: user or null',
  'STEPS:',
  '- If email is empty',
  '    - Return null',
  '- Query the user index',
  'SIDE EFFECTS: database read',
  'EDGE CASES:',
  '✓ Empty email -> check that the query is skipped',
  '⚠ Database unavailable -> check whether the error reaches the caller'
].join('\n');

const tensorCard = [
  'PURPOSE: Compute scaled dot-product attention.',
  'INPUTS: Q, K, V with compatible head dimensions',
  'RETURNS: weighted value tensor',
  'STEPS:',
  '- Scale the query/key scores',
  '    WHY: likely to keep score magnitude stable as head width grows',
  '    SHAPES: Q, K: [B,T,D] -> scores: [B,T,T]',
  '    FORMULA: $QK^T/\\sqrt{D}$',
  '- Apply softmax and multiply by V'
].join('\n');

test('function cards retain physical source-link indices and parse selective annotations', () => {
  const { parseCard } = require('yamori/internal/engine/cards');
  const { parseResult } = require('yamori/internal/engine/engine.cjs');
  const card = parseCard(plainCard.replace(/\n/g, '\r\n'));
  assert.equal(card.riskCount, 1);
  assert.deepEqual(card.rows.filter(row => row.number).map(row => row.number), ['1', '1.1', '2', '✓', '⚠']);
  assert.equal(card.rows[9].kind, 'card-handled');
  assert.equal(card.rows[10].kind, 'card-risk');
  assert.equal(parseCard(tensorCard).rows.filter(row => row.kind === 'card-annotation').length, 3);
  assert.equal(parseCard('Old cached explanation'), undefined);
  const source = { startLine: 1, text: 'code\n'.repeat(15) };
  const section = { title: 'lookup', pseudocode: plainCard, startLine: 1, endLine: 14, lineMap: [[5, 2, 2], [6, 3, 3], [7, 13, 13], [10, 2, 3], [11, 13, 13]] };
  const raw = () => JSON.stringify({ title: 'Lookup', summary: 'Find a user.', sections: [section] });
  const parsed = parseResult(raw(), source, { validateCards: true });
  assert.deepEqual(parseResult(JSON.stringify(parsed), source), parsed);
  section.endLine = 11;
  assert.throws(() => parseResult(raw(), source, { validateCards: true }), /exceeded the edge-case budget/);
  section.endLine = 14;
  section.lineMap.pop();
  assert.throws(() => parseResult(raw(), source, { validateCards: true }), /missing or invalid/);
});

test('compact cards expand into canonical cached sections with only actionable links', () => {
  const { parseResult, partialView, promptFor } = require('yamori/internal/engine/engine.cjs');
  const { parseCard } = require('yamori/internal/engine/cards');
  const section = { title: 'lookup', startLine: 1, endLine: 14, card: {
    p: 'Find a user.', i: 'email', r: 'User or null', x: 'Database read',
    s: ['2-3 If email is empty\nWHY: likely avoids an unnecessary query', '3     Return null', '13 Query the user index'],
    c: ['+2-3 Empty email -> check the query is skipped', '!13 Database unavailable -> check error propagation']
  } };
  const value = { title: 'Users', summary: 'Find a user.', sections: [section] };
  const source = { name: 'users.py', language: 'python', startLine: 1, text: 'code\n'.repeat(15) };
  const parsed = parseResult(JSON.stringify({ ...value, views: { overview: value } }), source, { validateCards: true });
  const stored = parsed.sections[0];
  assert.equal(stored.card, undefined);
  assert.deepEqual(parsed.views.overview.sections[0], stored);
  assert.deepEqual(stored.lineMap.map(link => link.pseudocodeLine), [5, 7, 8, 11, 12]);
  assert.deepEqual(parseCard(stored.pseudocode).rows.filter(row => row.number).map(row => row.number), ['1', '1.1', '2', '✓', '⚠']);
  assert.deepEqual(parseResult(JSON.stringify(parsed), source), parsed);
  const preview = partialView(JSON.stringify({ ...value, views: { overview: { title: 'Hidden', sections: [section] } } }));
  assert.deepEqual(preview.sections, [{ title: 'lookup', pseudocode: stored.pseudocode }]);
  assert.match(promptFor(source, 'logic'), /Only steps and checks carry source links/);
  section.card.s[0] = '2-16 If email is empty';
  assert.throws(() => parseResult(JSON.stringify(value), source, { dropInvalidLinks: true }), /invalid compact function card/);
});

test('refresh retries invalid provider cards with the requested indices and preserves cached neighbors', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-card-repair-'));
  try {
    const input = { name: 'sample.py', language: 'python', startLine: 1, text: 'def f():\n    return 1\n\nvalue = f()' };
    const binary = path.join(dir, 'claude.js'), log = path.join(dir, 'calls.jsonl');
    const main = { title: 'Sample', summary: 'Call f.', sections: [
      { title: 'f', startLine: 1, endLine: 2, pseudocode: 'Return one.', lineMap: [] },
      { title: 'Call', startLine: 4, endLine: 4, pseudocode: 'Call f.', lineMap: [] }
    ] };
    await fs.writeFile(binary, `const fs=require('fs');const args=process.argv.slice(2);
if(args.includes('--help')){console.log('--safe-mode');process.exit(0)}
let prompt='';process.stdin.on('data',data=>prompt+=data).on('end',()=>{
const schema=JSON.parse(args[args.indexOf('--json-schema')+1]);
const repaired=prompt.includes('RESPONSE REPAIR:');
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({repaired,schema})+'\\n');
const section={index:0,title:'f',startLine:1,endLine:2,card:{p:'Return one.',i:'None',r:'One',x:'',s:[repaired?'2 Return one.':'3 Return one.'],c:[]}};
console.log(JSON.stringify({type:'result',structured_output:{title:'Sample',summary:'Call f.',sections:[section]}}));
});`);
    const seen = [];
    const result = await generate({ source: input, level: 'logic', provider: 'claude', cliPath: binary,
      refinementSteps: 0, sourceRefresh: { patch: true, previous: main, staleBlocks: [0], cardBlocks: [0] },
      onProgress: update => seen.push(update.phase) });
    const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.map(call => call.repaired), [false, true]);
    const forms = calls[0].schema.properties.sections.items.anyOf;
    assert.equal(forms.length, 1);
    assert.ok(forms[0].properties.card);
    assert.deepEqual(forms[0].properties.index.enum, [0]);
    assert.ok(seen.includes('Repairing the refresh response'));
    assert.equal(result.sections[0].lineMap[0].startLine, 2);
    assert.deepEqual(result.sections[1], main.sections[1]);
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


// Auto-refresh after save ------------------------------------------------------
test('background updates: a git rebase, merge, cherry-pick or revert pauses it, including in a linked worktree', async t => {
  const { gitOperationInProgress } = require('../src/project/git-files');
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-git-op-')); t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const repo = path.join(root, 'repo'), file = path.join(repo, 'src', 'a.py');
  await fs.mkdir(path.join(repo, '.git'), { recursive: true }); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'x = 1\n');
  assert.equal(await gitOperationInProgress(file), false);
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    await fs.writeFile(path.join(repo, '.git', marker), 'abc\n');
    assert.equal(await gitOperationInProgress(file), true, marker);
    await fs.rm(path.join(repo, '.git', marker));
  }
  await fs.mkdir(path.join(repo, '.git', 'rebase-merge'));
  assert.equal(await gitOperationInProgress(file), true);
  const linked = path.join(root, 'linked'), gitdir = path.join(repo, '.git', 'worktrees', 'linked');
  await fs.mkdir(gitdir, { recursive: true }); await fs.mkdir(linked); await fs.writeFile(path.join(linked, '.git'), 'gitdir: ' + gitdir + '\n');
  assert.equal(await gitOperationInProgress(path.join(linked, 'b.py')), false, 'markers are read from the worktree gitdir');
  await fs.mkdir(path.join(gitdir, 'rebase-apply'));
  assert.equal(await gitOperationInProgress(path.join(linked, 'b.py')), true);
  assert.equal(await gitOperationInProgress(path.join(os.tmpdir(), 'no-repo-' + Date.now(), 'c.py')), false);
});

test('a CLI path set in VS Code reaches Yamori\'s MCP server through the agent\'s own config, never through the project', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-home-')), storage = path.join(home, 'storage'), runs = [];
  try {
    await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
    const settings = { claudePath: '/opt/me/claude', codexPath: 'relative/codex' };
    // User-scope values, plus a workspace-only value that must never be used (core spec §3.2).
    const inspect = key => key === 'cursorPath' ? { workspaceValue: '/repo/evil-cursor' } : { globalValue: settings[key] };
    const api = { workspace: { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback, inspect }) }, window: { showWarningMessage: async (message, options, action) => action, showInformationMessage: async () => {} } };
    const stub = { exports: {} };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8'), { module: stub, require: id => id === 'vscode' ? api : srcRequire(id), Buffer, AbortController, setTimeout, clearTimeout, process, __dirname: path.join(__dirname, '..', 'src'), console, URL, URLSearchParams });
    const values = new Map(), context = { globalStorageUri: { fsPath: storageHome(storage) }, extensionUri: { fsPath: path.join(__dirname, '..') }, globalState: { get: k => values.get(k), update: async (k, v) => values.set(k, v) } };
    const run = async (cli, args) => { runs.push([path.basename(cli), ...args]); return ''; };
    await stub.exports.connectAgents(context, api, { run, discover: async owner => '/usr/local/bin/' + owner, discoverAgent: () => undefined, home, platform: 'darwin' });
    const claudeAdd = runs.find(row => row[0] === 'claude' && row[2] === 'add'), codexAdd = runs.find(row => row[0] === 'codex' && row[2] === 'add');
    assert.ok(claudeAdd.join(' ').includes('-e YAMORI_CLAUDE_PATH=/opt/me/claude'));
    assert.ok(codexAdd.join(' ').includes('--env YAMORI_CLAUDE_PATH=/opt/me/claude'));
    assert.ok(!runs.flat().some(arg => String(arg).includes('relative/codex')), 'only absolute paths are passed on');
    assert.ok(!runs.flat().some(arg => String(arg).includes('evil-cursor')), 'a workspace-scope path never reaches an agent');
    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(cursor.mcpServers.yamori.env, { ELECTRON_RUN_AS_NODE: '1', YAMORI_CLAUDE_PATH: '/opt/me/claude' });
  } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('the map opens code in the column already showing code, never in a third column past the map', async () => {
  const path = require('node:path');
  const h = await editorHarness({ autoNotes: false });
  try {
    const shown = [], show = h.vscode.window.showTextDocument;
    h.vscode.window.showTextDocument = async (doc, options) => { shown.push([path.relative(h.root, doc.uri.fsPath).split(path.sep).join('/'), options.viewColumn, !!options.preserveFocus]); return show(doc, options); };
    const editor = (column, rel) => ({ viewColumn: column, document: { uri: h.Uri.file(path.join(h.root, rel)) } });
    h.map.viewColumn = 2;
    h.vscode.window.visibleTextEditors = [editor(1, 'main.py')];
    await h.send({ type: 'jump', file: 'pipeline/write.py', line: 2 });
    assert.deepEqual(shown.at(-1), ['pipeline/write.py', 1, false], 'code opens where code already is, not beside the map');
    h.vscode.window.visibleTextEditors = [editor(1, 'main.py'), editor(3, 'pipeline/plan.py')];
    await h.send({ type: 'jump', file: 'pipeline/plan.py', line: 1 });
    assert.deepEqual(shown.at(-1), ['pipeline/plan.py', 3, false], 'a file already open is shown in its own column');
    h.vscode.window.visibleTextEditors = [editor(2, 'main.py')];
    await h.send({ type: 'jump', file: 'pipeline/write.py', line: 2 });
    assert.deepEqual(shown.at(-1), ['pipeline/write.py', h.vscode.ViewColumn.Beside, false], 'code in the map’s own column is not a place to open more code');
    h.vscode.window.visibleTextEditors = [];
    await h.send({ type: 'jump', file: 'pipeline/write.py' });
    assert.deepEqual(shown.at(-1), ['pipeline/write.py', h.vscode.ViewColumn.Beside, false], 'with no code open, one column beside the map');
  } finally { await h.close(); }
});
