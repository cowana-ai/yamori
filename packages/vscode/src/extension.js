// @ts-check
'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const engine = require('yamori/internal/engine/engine.cjs');
const { fastModel, LEVELS, PROVIDERS, findCLI } = engine;
const { gitOperationInProgress } = require('./project/git-files');
const { SOURCE_GLOB, IGNORED_CHANGE } = require('yamori/internal/shared/constants');
const { MIGRATION_FILE } = require('./constants');
const corePaths = require('yamori/internal/paths');
const { configuredPath } = require('yamori/internal/provider/locate');
const { migrateCache, clearCache } = require('yamori/internal/storage/migrate');
const { createVscodeHost } = require('./adapters/host');
const { editorPath, mirrorChoices, userValue, PATH_SETTINGS } = require('./adapters/settings');
const { openYamori } = require('yamori/internal/api');
const { createLiveMap } = require('./project/live-map');
const { createAgentWatch } = require('./agentwatch');
// Provider CLIs see the extension's own version, as before core existed.
corePaths.configure({ clientVersion: require('./paths').packageVersion() });

async function openNotebookAt(api, uri, cells, line = 1, viewColumn, preserveFocus = false) {
  if (!api.workspace.openNotebookDocument || !api.window.showNotebookDocument) return false;
  const notebook = await api.workspace.openNotebookDocument(uri);
  const target = cells.find(cell => cell.endLine >= line) || cells.at(-1);
  const range = target && api.NotebookRange ? new api.NotebookRange(target.cell, target.cell + 1) : undefined;
  const editor = await api.window.showNotebookDocument(notebook, { viewColumn: viewColumn ?? api.ViewColumn.Beside, preserveFocus, ...(range ? { selections: [range] } : {}) });
  if (range) editor.revealRange?.(range); return true;
}

// Restricted Mode never accepts an executable path or usage policy from a project.
/** @param {any} api @param {string} name @param {any} [fallback] */
function setting(api, name, fallback = '') {
  const config = api.workspace.getConfiguration('yamori');
  if (api.workspace.isTrusted !== false) return config.get(name, fallback);
  const inspected = config.inspect?.(name);
  return inspected?.globalValue ?? inspected?.defaultValue ?? fallback;
}

// Hover text is escaped; only Yamori's own two commands may run from its links.
function hoverMarkdown(info, api = vscode) {
  const md = new api.MarkdownString();
  md.isTrusted = { enabledCommands: ['yamori.openAt', 'yamori.showSource'] };
  const link = (label, command, uri, line) => '[' + label + '](command:' + command + '?' + encodeURIComponent(JSON.stringify([uri, line])) + ')';
  md.appendMarkdown('**'); md.appendText(info.word); md.appendMarkdown('** · Yamori\n\n');
  if (info.term) {
    md.appendText(info.term.meaning); md.appendMarkdown('\n\n');
    md.appendText('Defined in ' + info.term.file + ':' + info.term.line + (info.term.outdated ? ' (note may be outdated)' : ''));
    md.appendMarkdown(' · ' + link('Show definition', 'yamori.showSource', info.term.uri, info.term.line) + '\n\n');
  }
  for (const def of info.definitions) {
    md.appendText(def.kind + ' in ' + def.file + ':' + def.line + (def.block ? ' · explained in "' + def.block + '"' : '')); md.appendMarkdown('\n\n');
    if (def.purpose) { md.appendText(def.purpose); md.appendMarkdown('\n\n'); }
    md.appendMarkdown(link('Open on the map', 'yamori.openAt', def.uri, def.line) + ' · ' + link('Go to definition', 'yamori.showSource', def.uri, def.line) + '\n\n');
  }
  return md;
}

// The quick-job model for a provider: AI notes and the map's words.
function quickModel(provider, cliPath, api = vscode) {
  return fastModel(provider, cliPath, setting(api, 'fastModel', 'auto')).catch(() => undefined);
}
// The provider, model and effort Yamori uses for its next request.
function connectionOptions(globalState, provider, api = vscode) {
  const choice = globalState.get(provider + 'Model');
  const model = typeof choice?.id === 'string' ? choice.id : '';
  const override = globalState.get('effortChoices', {})[provider + ':' + model];
  // Without a choice, both providers think at low effort. On a dense 162-line
  // file Opus started writing after 2 s at low, against 77 s at medium.
  const effort = override === 'auto' ? null : typeof override === 'string' ? override : model ? choice.effort ?? null : 'low';
  // Cursor's and Antigravity's models carry their own effort (Antigravity's ids end in -low, -high…).
  return { provider, model, effort: provider === 'cursor' || provider === 'antigravity' ? null : effort, cliPath: cliPathFor(api, provider) };
}

// Project map: one local graph (plus optional AI notes and moved node
// positions) per mapped folder. The scan reads files but never runs them and
// never asks a language service, so it also works in Restricted Mode.
// Native inline question drafts: no source edits and no AI until Submit.
function createSelectionQuestions(context, api, sendQuestion) {
  const subscriptions = [], drafts = new WeakMap();
  const controller = api.comments?.createCommentController('yamori-selection', 'Yamori');
  let current, timer, closed = false;
  const disposeDraft = () => { clearTimeout(timer); if (current?.sending) return; current?.thread?.dispose(); current = undefined; };
  if (controller) {
    controller.options = { prompt: 'Send your question to your agent in the terminal.', placeHolder: 'Ask about this code…' };
    controller.commentingRangeProvider = { provideCommentingRanges: () => [] };
    subscriptions.push(controller);
  }
  function snapshot(editor) {
    const doc = editor?.document, selection = editor?.selection;
    if (doc?.uri?.scheme !== 'file' || !selection || selection.isEmpty || editor.selections?.length > 1) return;
    const text = doc.getText(selection); if (!text.trim() || text.length > 12000) return;
    const range = new api.Range(selection.start.line, selection.start.character, selection.end.line, selection.end.character);
    return { uri: doc.uri, range, text, language: doc.languageId, version: doc.version, unsaved: !!doc.isDirty, startLine: selection.start.line + 1, endLine: selection.end.line + (selection.end.character === 0 ? 0 : 1) };
  }
  async function open(editor = api.window.activeTextEditor, automatic = false) {
    if (closed || current?.sending) return;
    const selected = snapshot(editor);
    if (!selected) { if (!automatic && current?.thread) { current.thread.collapsibleState = api.CommentThreadCollapsibleState?.Expanded ?? 1; return; } if (!automatic) api.window.showInformationMessage?.('Select up to 12,000 characters of code to ask Yamori.'); return; }
    const key = JSON.stringify([selected.uri.toString(), selected.version, selected.range.start, selected.range.end, selected.text]);
    if (current?.key === key) { if (current.thread) current.thread.collapsibleState = api.CommentThreadCollapsibleState?.Expanded ?? 1; return; }
    disposeDraft();
    if (!controller) {
      if (automatic) return;
      const question = await api.window.showInputBox?.({ title: 'Ask Yamori about selected code', placeHolder: 'What would you like to understand?', prompt: selected.startLine === selected.endLine ? 'Selected line ' + selected.startLine : 'Selected lines ' + selected.startLine + '–' + selected.endLine });
      if (question?.trim()) await sendQuestion(selected, question.trim());
      return;
    }
    const thread = controller.createCommentThread(selected.uri, selected.range, []);
    thread.label = 'Ask Yamori · ' + path.basename(selected.uri.fsPath) + ' · L' + selected.startLine + (selected.endLine > selected.startLine ? '–' + selected.endLine : '');
    thread.contextValue = 'yamori-selection'; thread.canReply = true; thread.collapsibleState = api.CommentThreadCollapsibleState?.Expanded ?? 1;
    current = { key, thread, selected, sending: false }; drafts.set(thread, current);
  }
  async function submit(reply) {
    const thread = reply?.thread || reply, draft = thread && drafts.get(thread), question = typeof reply?.text === 'string' ? reply.text.trim() : draft?.pendingText;
    if (!draft || draft !== current || draft.sending || !question) return;
    draft.pendingText = question; draft.sending = true; thread.canReply = false;
    try {
      await sendQuestion(draft.selected, question);
      thread.dispose(); drafts.delete(thread); if (current === draft) current = undefined;
    } catch (error) {
      draft.sending = false; thread.canReply = true; thread.contextValue = 'yamori-selection-retry';
      thread.comments = [{ body: question, author: { name: 'Your question · not sent' }, mode: api.CommentMode?.Preview ?? 0 }];
      api.window.showErrorMessage?.(error.message || 'Could not send this question. Use Retry to keep your question and selection.');
    }
  }
  const command = (id, fn) => subscriptions.push(api.commands.registerCommand(id, fn));
  command('yamori.askSelection', () => open());
  command('yamori.sendSelectionQuestion', submit);
  command('yamori.retrySelectionQuestion', submit);
  command('yamori.cancelSelectionQuestion', thread => { if (!thread || current?.thread === (thread?.thread || thread)) disposeDraft(); });
  if (api.window.onDidChangeTextEditorSelection) subscriptions.push(api.window.onDidChangeTextEditorSelection(event => {
    if (event.textEditor?.document?.uri?.scheme !== 'file') return;
    if (closed || current?.sending || ![api.TextEditorSelectionChangeKind?.Mouse ?? 2, api.TextEditorSelectionChangeKind?.Keyboard ?? 1].includes(event.kind)) return;
    clearTimeout(timer);
    if (!event.selections?.length || event.selections[0].isEmpty || event.selections.length > 1 || !setting(api, 'selectionQuestions', true)) return;
    timer = setTimeout(() => { void open(event.textEditor, true).catch(() => {}); }, 350);
  }));
  if (api.window.onDidChangeActiveTextEditor) subscriptions.push(api.window.onDidChangeActiveTextEditor(editor => { if (editor?.document?.uri?.scheme === 'file' && current && editor.document.uri.toString() !== current.selected.uri.toString()) disposeDraft(); }));
  const result = { dispose() { closed = true; clearTimeout(timer); if (current) { current.sending = false; disposeDraft(); } subscriptions.forEach(item => item?.dispose?.()); } };
  context.subscriptions?.push(result); return result;
}

async function migratePreferences(context) {
  const file = path.join(context.globalStorageUri.fsPath, MIGRATION_FILE);
  let saved;
  try { saved = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return; }
  if (LEVELS[saved.detail] && context.globalState.get('detail') === undefined) await context.globalState.update('detail', saved.detail);
  if (PROVIDERS[saved.provider] && context.globalState.get('provider') === undefined) await context.globalState.update('provider', saved.provider);
  await fs.unlink(file);
}

// ---- Setup and the founder's own agents (src/agents) ----
// A provider's program from trusted places only: YAMORI_*_PATH, ~/.yamori/config.json,
// then the user-scope VS Code setting; '' lets the engine search PATH and known folders.
function cliPathFor(api, owner) { const id = PATH_SETTINGS[owner] ? owner : 'codex'; return configuredPath(id, { editorPath: provider => editorPath(api, provider) }).path || ''; }
const { setupTerminal, setupView, createSetup, chooseInstalledProvider } = require('./agents/setup')({ vscode, os, engine, cliPathFor });
const { writeLauncher, SESSION_RULES, APPROVED_PROMPT, planComments, createAgentSessions, agentPlan, stripRulesBlock, stripHooks, connectAgents } = require('./agents/sessions')({ vscode, os, engine, connectionOptions, cliPathFor });
const { chooseModel, chooseEffort } = require('./agents/models')({ vscode, engine, connectionOptions });
const { createProjectMap } = require('./panels/project-map')({ engine, vscode, setting, cliPathFor, connectionOptions, quickModel, openNotebookAt, connectAgents, planComments, APPROVED_PROMPT });

async function activate(context) {
  await migratePreferences(context);
  // The pseudocode cache is shared in ~/.yamori/cache: copy this editor's old one in once.
  await migrateCache(path.join(context.globalStorageUri.fsPath, 'cache')).catch(() => undefined);
  mirrorChoices(vscode, context);
  // VS Code updated Yamori: say so once, with the release's first change (no network).
  void require('./adapters/whats-new').whatsNew(context, vscode).catch(() => undefined);
  const host = createVscodeHost(vscode, context);
  await context.secrets.delete?.('geminiKey');
  let lastEditor = vscode.window.activeTextEditor;
  const projectMap = createProjectMap(context, /** @type {any} */ ({ openSetup: options => setup.show(options) }));
  // The one way into Yamori: Your System, at the file and line you are on.
  /** @param {any} [uri] @param {{ line?: number }} [options] */
  async function open(uri, { line } = {}) {
    const editor = vscode.window.activeTextEditor || lastEditor, target = uri instanceof vscode.Uri ? uri : editor?.document.uri;
    const at = line ?? (editor && target && editor.document.uri.toString() === target.toString() ? (editor.selection?.active?.line ?? 0) + 1 : 1);
    const entry = await projectMap.show(undefined, target?.scheme === 'file' ? target : undefined, { line: at });
    if (target?.scheme === 'file') void projectMap.noteFile(target).catch(() => {});
    return entry;
  }
  const setup = createSetup(context, /** @type {any} */ ({ onReady: () => projectMap.aiReady(), onNext: () => open() }));
  context.subscriptions.push(setup);
  const command = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...args) => {
    try { return await fn(...args); } catch (e) { vscode.window.showErrorMessage(e.message); }
  }));
  createSelectionQuestions(context, vscode, (selected, question) => projectMap.askSelection(selected, question));
  command('yamori.read', uri => open(uri));
  command('yamori.setup', () => setup.show()); command('yamori.provider', () => setup.show());
  command('yamori.connectAgents', () => connectAgents(context));
  command('yamori.disconnectAgents', () => connectAgents(context, vscode, { disconnect: true }));
  // Keep the launcher pointing at this version of the extension.
  if (context.globalState.get('agentsConnected')) void writeLauncher(context).catch(() => {});
  command('yamori.connectClaude', () => setup.show());
  // Hidden commands behind hovers, CodeLens and links: the map at a file's line, or
  // the source line itself. Local files only.
  const fileTarget = uri => { const target = typeof uri === 'string' ? vscode.Uri.parse(uri) : uri; return target?.scheme === 'file' ? target : undefined; };
  // Stages: the shared map between the founder and their agents.
  // Agents' notes and other processes' changes reach the open map (core spec §9).
  const liveMap = createLiveMap({
    open: root => openYamori({ root, source: 'extension', host: { settings: host.settings, trust: host.trust, watcher: host.watcher, logger: host.logger } }),
    onEvent: (entry, event) => stageScreen.external(entry, event),
    logger: host.logger
  });
  context.subscriptions.push(liveMap);
  let agentWatch;
  const stageScreen = require('yamori/internal/stages/controller').createStages({
    onProject: entry => void liveMap.follow(entry),
    // The agent view's Copy and Accept on the bins map.
    onAgents: (entry, value) => void agentWatch?.fromMap(entry, value).catch(() => {}),
    history: { usage: entry => agentWatch?.historyUsage(entry), remove: entry => agentWatch?.historyDelete(entry) },
    ui: host.ui, trust: host.trust, watcher: host.watcher, map: projectMap.stageSupport,
    // The notes vault is a write location: user scope only (core spec §10, rule 1).
    setting: (name, fallback) => name === 'obsidian.vaultPath' ? userValue(vscode, name) ?? fallback
      // One map: the earlier views are gone, whatever an old settings file still says.
      : name === 'map.bins' || name === 'map.layered' ? true : setting(vscode, name, fallback),
    gitOperationInProgress
  });
  context.subscriptions.push({ dispose: () => stageScreen.dispose() });
  // A new notes setting picks the notes folder again; it never moves notes by itself.
  if (vscode.workspace.onDidChangeConfiguration) context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration?.('yamori.obsidian')) stageScreen.settingsChanged(); if (event.affectsConfiguration?.('yamori.map')) stageScreen.repost(); }));
  // Agent logs: this repo's Claude Code and Codex sessions, read only after the user agrees.
  const agentSessions = createAgentSessions(context);
  // Send on a problem: Claude Code's live session in Yamori's terminal, typed in and sent.
  const liveAgent = { id: entry => agentSessions.liveId(entry), type: async (entry, text) => !!(await agentSessions.open(entry, { prefill: text, submit: true, preserveFocus: true, quiet: true }).catch(() => undefined)) };
  agentWatch = createAgentWatch(context, vscode, { stageScreen, stageSupport: projectMap.stageSupport, log: message => host.logger?.info?.(message, undefined),
    // Grok's grok and Antigravity's agy are found where their installers put them (core agentwatch/agent-clis.ts).
    findAgentCLI: agent => agent === 'grok' || agent === 'antigravity'
      ? Promise.resolve(require('yamori/internal/agentwatch/agent-clis').findAgentCli(agent))
      : findCLI(agent, cliPathFor(vscode, agent)).catch(() => undefined), liveAgent });
  projectMap.setStages(stageScreen);
  projectMap.setAgentSessions(agentSessions);
  command('yamori.agentSession', async () => agentSessions.open(await stageEntry()));
  const stageEntry = async () => {
    const uri = (vscode.window.activeTextEditor || lastEditor)?.document?.uri;
    const entry = uri?.scheme === 'file' ? await projectMap.stageSupport.entryForFile(uri) : undefined;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!entry && !root) throw new Error('Open a folder or workspace to map its stages.');
    return entry || projectMap.stageSupport.entryFor(root);
  };
  // From the Explorer: that folder's map.
  command('yamori.stages.open', async uri => uri instanceof vscode.Uri ? projectMap.show(uri) : stageScreen.show(await stageEntry()));
  command('yamori.stages.fromEntry', async () => stageScreen.fromEntry(await stageEntry()));
  command('yamori.stages.regenerate', async () => stageScreen.regenerate(await stageEntry()));
  command('yamori.map.resetLayout', async () => stageScreen.resetMapLayout(await stageEntry()));
  if (vscode.workspace.onDidSaveTextDocument) context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => { projectMap.fileChanged(doc.uri); void stageScreen.saved(doc.uri).catch(() => {}); }));
  // Back in VS Code: what its file watcher missed meanwhile.
  if (vscode.window.onDidChangeWindowState) context.subscriptions.push(vscode.window.onDidChangeWindowState(state => { if (state.focused) projectMap.rescanOpen(); }));
  // Edits made outside VS Code's editor (your terminal agent, git pull, a branch
  // switch) reach Your System too. Only files already in a map do any work.
  if (vscode.workspace.createFileSystemWatcher) {
    const watcher = vscode.workspace.createFileSystemWatcher(SOURCE_GLOB);
    const changed = uri => { if (IGNORED_CHANGE.test(uri?.fsPath || '')) return; projectMap.fileChanged(uri); void stageScreen.saved(uri).catch(() => {}); };
    context.subscriptions.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed));
  }
  // Deep links from Obsidian notes: vscode://cowana-ai.yamori/open?file=<repo-relative>&line=N[&root=<abs>]
  if (vscode.window.registerUriHandler) context.subscriptions.push(vscode.window.registerUriHandler({
    async handleUri(uri) {
      if (uri.path !== '/open') return;
      const query = new URLSearchParams(uri.query), file = query.get('file') || '', line = Math.max(1, Number(query.get('line')) || 1);
      if (!file || file.includes('\0')) return;
      const folders = (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.fsPath);
      const roots = query.get('root') ? [query.get('root'), ...folders] : folders;
      for (const root of roots) {
        const target = path.resolve(root, file), rel = path.relative(root, target);
        if (rel.startsWith('..') || path.isAbsolute(rel) || !folders.some(folder => !path.relative(folder, target).startsWith('..'))) continue;
        try { await fs.access(target); } catch { continue; }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
        const position = new vscode.Range(line - 1, 0, line - 1, 0);
        await vscode.window.showTextDocument(doc, { selection: position, preview: true });
        return;
      }
      vscode.window.showWarningMessage('Yamori: ' + file + ' is not in an open workspace folder.');
    }
  }));
  command('yamori.openAt', async (uri, line) => { const target = fileTarget(uri); if (target) await open(target, Number.isInteger(line) ? { line } : {}); });
  command('yamori.showSource', async (uri, line) => {
    const target = fileTarget(uri); if (!target) return;
    const doc = await vscode.workspace.openTextDocument(target), at = Math.max(0, Math.min(doc.lineCount - 1, (Number.isInteger(line) ? line : 1) - 1));
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(at, 0, at, 0), preview: true });
  });
  if (vscode.languages?.registerHoverProvider && vscode.MarkdownString && vscode.Hover) {
    context.subscriptions.push(vscode.languages.registerHoverProvider({ scheme: 'file' }, { provideHover: async (document, position) => {
      const range = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
      const info = range && await projectMap.hoverInfo(document.uri, document.getText(range)).catch(() => undefined);
      return info ? new vscode.Hover(hoverMarkdown(info), range) : undefined;
    } }));
  }
  let lensesChanged;
  if (vscode.languages?.registerCodeLensProvider && vscode.CodeLens && vscode.EventEmitter) {
    lensesChanged = new vscode.EventEmitter();
    context.subscriptions.push(lensesChanged, vscode.languages.registerCodeLensProvider({ scheme: 'file' }, { onDidChangeCodeLenses: lensesChanged.event, provideCodeLenses: async document => {
      const lenses = await projectMap.lensesFor(document.uri, document.getText()).catch(() => []);
      return lenses.filter(lens => lens.line >= 1 && lens.line <= document.lineCount).map(lens => new vscode.CodeLens(new vscode.Range(lens.line - 1, 0, lens.line - 1, 0), { title: lens.title, command: 'yamori.openAt', arguments: [document.uri.toString(), lens.line] }));
    } }));
  }
  context.subscriptions.push(projectMap.onChange(() => lensesChanged?.fire()));
  // The plan on the map; without one, your agent, which makes it.
  command('yamori.plan', async uri => {
    const entry = await projectMap.show(undefined, uri instanceof vscode.Uri ? uri : (vscode.window.activeTextEditor || lastEditor)?.document.uri, { plan: true });
    if (projectMap.hasPlan(entry)) return;
    const choice = await vscode.window.showInformationMessage('No plan yet. Ask your agent to plan a change; the plan opens on the map.', 'Open your agent');
    if (choice) await agentSessions.open(entry);
  });
  command('yamori.model', () => chooseModel(context)); command('yamori.effort', () => chooseEffort(context));
  command('yamori.colors', async () => {
    const picked = await vscode.window.showQuickPick([
      { label: 'Follow editor', id: 'auto', description: 'Light or dark, to match your editor' },
      { label: 'Light', id: 'paper', description: 'Dark ink on white' },
      { label: 'Dark', id: 'slate', description: 'Light ink on black' }
    ], { title: 'Yamori · Colors', placeHolder: 'Applies to the map at once.' });
    if (!picked) return;
    await context.globalState.update('readingPalette', picked.id); projectMap.recolor();
  });
  command('yamori.clear', async () => {
    await projectMap.clear();
    await clearCache();
    projectMap.rescanOpen();
    vscode.window.setStatusBarMessage('Yamori cache cleared', 2000);
  });
  const launcher = vscode.window.createStatusBarItem('yamori.open', vscode.StatusBarAlignment.Right, 110);
  launcher.name = 'Yamori map';
  launcher.text = '$(yamori-gecko) Yamori';
  function updateLauncher(editor) {
    if (editor) lastEditor = editor;
    const doc = editor?.document;
    if (!doc || !['file', 'untitled'].includes(doc.uri.scheme)) {
      launcher.command = undefined; launcher.hide(); return;
    }
    const name = path.basename(doc.uri.fsPath);
    launcher.tooltip = `Show ${name} on the map`;
    launcher.accessibilityInformation = { label: `Show ${name} on the map` };
    // Pin the URI so clicking always opens the displayed file, even if focus
    // moves before the command runs. Opening is explicit; navigation is free.
    launcher.command = { command: 'yamori.read', title: 'Show on the map', arguments: [doc.uri] };
    launcher.show();
  }
  context.subscriptions.push(launcher, vscode.window.onDidChangeActiveTextEditor(updateLauncher));
  updateLauncher(vscode.window.activeTextEditor);
  // First run: the setup screen when no AI is ready yet, otherwise a pointer
  // to the gecko.
  if (!context.globalState.get('launcherHintShown') && vscode.window.showInformationMessage) {
    await context.globalState.update('launcherHintShown', true);
    void setup.ready().then(ready => {
      if (!ready) return setup.show();
      const action = 'Open the map';
      return Promise.resolve(vscode.window.showInformationMessage('Yamori is ready. Click the gecko beside any script to see where it sits in your system.', action)).then(choice => {
        if (choice === action) return vscode.commands.executeCommand('yamori.read');
      });
    }).catch(error => vscode.window.showErrorMessage(error.message));
  }
  context.subscriptions.push({ async dispose() { await projectMap.dispose(); require('yamori/internal/stages/db').closeAllStageDbs(); } });
}

module.exports = { createAgentSessions, SESSION_RULES, APPROVED_PROMPT, planComments, createSelectionQuestions, connectAgents, agentPlan, stripRulesBlock, stripHooks, writeLauncher, hoverMarkdown, createProjectMap, createSetup, setupView, setupTerminal, connectionOptions, chooseInstalledProvider, setting, activate, migratePreferences };
