'use strict';
// The project behind the map: its scan, notes, plans and agents' requests (show.json),
// and Your System's own tab, the one screen Yamori has. One entry per open project
// folder. Dependencies that tests replace (vscode, the AI engine) come from extension.js.
const fs = require('node:fs/promises');
const path = require('node:path');
const planner = require('yamori/internal/project/plan');
const journal = require('yamori/internal/project/conversation');
const agentPlanMode = require('../project/native-plans');
const project = require('yamori/internal/project/graph.cjs');
const { adoptPlan } = require('yamori/internal/project/session-tools');
const { stagesHTML } = require('../views/stages');
const { unknownNames, sourceNames } = require('yamori/internal/engine/verify');
const { LocalCache } = require('yamori/internal/storage/cache.cjs');
const { SOURCE_GLOB, EXCLUDED_GLOB, STORE_FILES, RELOADED_STORE_FILES } = require('yamori/internal/shared/constants');

module.exports = function projectMapPanel({ engine, vscode, setting, cliPathFor, connectionOptions, quickModel, openNotebookAt, connectAgents, planComments, APPROVED_PROMPT }) {
  const { stepDetailPrompt, parseStepDetail, STEP_DETAIL_SCHEMA, providerStatus, clearProviderStatus, isSetupProblem, PROVIDERS, hash, requestStructured, notesPrompt, parseNotes, mapSummaryPrompt, parseMapSummary, NOTES_SCHEMA, MAP_SUMMARY_SCHEMA } = engine;
  function createProjectMap(context, { openSetup, api = vscode, indexer = new project.Indexer() } = {}) {
    const cache = new LocalCache(require('yamori/internal/paths').cacheDir());
    const maps = new Map(), listeners = new Set();
    const visibleSourceEditors = (api.window.visibleTextEditors || []).filter(editor => editor.document?.uri?.scheme === 'file');
    let lastSourceEditor = api.window.activeTextEditor || (visibleSourceEditors.length === 1 ? visibleSourceEditors[0] : undefined);
    const editorListener = api.window.onDidChangeActiveTextEditor?.(editor => { if (editor?.document?.uri?.scheme === 'file') lastSourceEditor = editor; noteEditor(editor); });
    // What the founder is looking at, for their agent session (MCP get_view): the
    // editor, Yamori Read, the panel tab and the System selection. Local file only.
    function noteView(entry, patch) {
      if (!entry?.store) return;
      entry.view = { ...(entry.view || {}), ...patch };
      clearTimeout(entry.viewTimer);
      entry.viewTimer = setTimeout(() => {
        const value = { at: new Date().toISOString(), project: path.basename(entry.root.fsPath), ...entry.view };
        void fs.mkdir(entry.store.dir, { recursive: true }).then(() => fs.writeFile(path.join(entry.store.dir, STORE_FILES.view), JSON.stringify(value))).catch(() => {});
      }, 250);
    }
    const mappedEntry = uri => uri?.scheme === 'file' ? [...maps.values()].filter(entry => entry.store && relative(entry.root.fsPath, uri.fsPath)).sort((a, b) => b.root.fsPath.length - a.root.fsPath.length)[0] : undefined;
    let selectionTimer;
    function noteEditor(editor) {
      const doc = editor?.document, entry = mappedEntry(doc?.uri);
      if (!entry) return;
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        const selection = editor.selection, line = (selection?.active?.line ?? 0) + 1;
        const text = selection && !selection.isEmpty && doc.getText ? doc.getText(selection).slice(0, 2000) : '';
        // The layered map shows where this line sits ("you are here").
        try { stagesHost?.editorMoved?.(entry, { file: relative(entry.root.fsPath, doc.uri.fsPath), line }); } catch { /* The map is optional. */ }
        noteView(entry, { editor: { file: relative(entry.root.fsPath, doc.uri.fsPath), line, ...(text ? { selected: text, selectedLines: [selection.start.line + 1, selection.end.line + 1] } : {}), language: doc.languageId, ...(doc.isDirty ? { unsaved: true } : {}) } });
      }, 200);
    }
    const selectionListener = api.window.onDidChangeTextEditorSelection?.(event => { if (event.textEditor?.document?.uri?.scheme === 'file') noteEditor(event.textEditor); });
    if (selectionListener) context.subscriptions?.push(selectionListener);
    if (editorListener) context.subscriptions?.push(editorListener);

    const trustListener = api.workspace.onDidGrantWorkspaceTrust?.(() => {
      for (const entry of maps.values()) if (entry.pendingImplementation) {
        const pending = entry.pendingImplementation; entry.pendingImplementation = undefined;
        if (hash(JSON.stringify(currentPlan(entry) || null)) !== pending.fingerprint) { entry.planError = 'The plan changed while waiting for trust. Review it and press Approve & implement again.'; post(entry); continue; }
        void planExecute(entry, pending.id);
      }
    });
    if (trustListener) context.subscriptions.push(trustListener);
    // Hovers and CodeLens refresh when a map, its notes or an explanation change.
    const changed = () => { for (const listener of listeners) { try { listener(); } catch { /* One listener cannot block another. */ } } };
    const relative = (root, fsPath) => { const rel = path.relative(root, fsPath); return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? undefined : rel.split(path.sep).join('/'); };
    const fileUri = (entry, rel) => api.Uri.joinPath ? api.Uri.joinPath(entry.root, ...rel.split('/')) : api.Uri.file(path.join(entry.root.fsPath, ...rel.split('/')));
    async function entryFor(root) {
      const key = root.toString();
      if (!maps.has(key)) {
        // The same store the standing knowledge server uses, found through the index.
        const opening = (async () => {
          const dir = await project.storeDirFor(cache.root, root.fsPath, key).catch(() => undefined);
          const store = new project.ProjectStore(cache, key, dir);
          await project.recordStore(cache.root, root.fsPath, store.dir, key).catch(() => {});
          Object.assign(maps.get(key), { store }, await store.load());
          const loaded = maps.get(key);
          if (loaded.plans?.conversation && loaded.plans.conversation.displayVersion !== 1) { journal.ensure(loaded.plans); await store.save('plan', loaded.plans); }
          watchStore(maps.get(key));
          watchAgentPlans(maps.get(key));
        })();
        maps.set(key, { key, root, loading: opening, graph: undefined, notes: { files: {} }, layout: {}, explanations: {} });
      }
      const entry = maps.get(key);
      await entry.loading;
      return entry;
    }
    // The agent asked to show something in Yamori (MCP show_in_yamori).
    async function showRequest(entry) {
      const request = await cache.json(entry.store.file('show'));
      if (!request?.token || request.token === entry.lastShowToken) return;
      entry.lastShowToken = request.token;
      const rel = typeof request.file === 'string' && entry.graph?.files[request.file] ? request.file : undefined;
      if (request.tab === 'plan') { await openPlan(entry); return; }
      // A file (older agents say tab "read" or "map" for it): the step that holds its line.
      if (rel && request.tab !== 'system') { await openAt(entry, rel, Number.isInteger(request.line) ? request.line : 1); return; }
      ensureSystemPanel(entry);
      if (!entry.graph && entry.opening) await entry.opening;
      await stagesHost?.reveal(entry, { part: request.part, step: request.step, file: rel });
    }
    // Plans from the agents' own plan mode (/plan in Claude Code, Plan mode in
    // Codex) for this project: read from their session logs, shown on the map's Plan view.
    function watchAgentPlans(entry) {
      if (entry.agentPlans || setting(api, 'agentPlanMode', true) === false) return;
      const reader = agentPlanMode.createNativePlanReader({ root: entry.root.fsPath });
      const waiting = [];
      const tick = async () => {
        if (entry.closed || setting(api, 'agentPlanMode', true) === false) return;
        try { waiting.push(...reader.read()); } catch { return; }
        // Never while Yamori is planning or saving itself; the plan waits for the next look.
        if (!waiting.length || !entry.graph || entry.planController || entry.planBusy) return;
        // The same as the browser map (map-host.mjs): new plans' steps from the map's cheap model
        // first (core project/plan-steps.ts; trusted folders only, else read from the plan's
        // Markdown), then native-plans.js adoptNativePlans.
        const found = waiting.splice(0);
        const ask = stagesHost?.askModel ? (prompt, schema) => stagesHost.askModel(entry, prompt, schema) : undefined;
        const fresh = agentPlanMode.newNativePlans(entry.plans, found);
        const placed = fresh.length ? await agentPlanMode.placeNativePlans(fresh, entry.graph, { root: entry.root.fsPath, ask }) : new Map();
        if (entry.closed) return;
        // Yamori started planning while the model answered: the plans wait (their steps are kept).
        if (entry.planController || entry.planBusy) { waiting.unshift(...found); return; }
        const shown = agentPlanMode.adoptNativePlans(entry.plans ||= {}, found, entry.graph, { planner, journal, adoptPlan, placed });
        if (!shown) return;
        bump(entry); planSave(entry);
        // The map opens on it (the browser map does the same).
        void openPlan(entry, { preserveFocus: true }).catch(() => {});
        // What it decided on its own and why it says so: one cheap request to the map's AI CLI
        // (trusted folders only; else the agent's own words), then the plan again.
        void agentPlanMode.reviewNativePlan(shown, { root: entry.root.fsPath, ask })
          .then(review => { if (!entry.closed && agentPlanMode.attachPlanReview(entry.plans, shown.native.hash, review)) { bump(entry); planSave(entry); post(entry); } }).catch(() => {});
        post(entry);
      };
      const next = () => { if (entry.closed) return; entry.agentPlans = setTimeout(() => { void tick().catch(() => {}).finally(next); }, 3000); entry.agentPlans.unref?.(); };
      entry.agentPlans = true;
      void tick().catch(() => {}).finally(next);
    }
    // The deepest mapped folder containing a file, else its workspace folder.
    async function entryForFile(uri) {
      if (uri?.scheme !== 'file') return undefined;
      const mapped = [...maps.values()].filter(entry => relative(entry.root.fsPath, uri.fsPath)).sort((a, b) => b.root.fsPath.length - a.root.fsPath.length)[0];
      if (mapped) return mapped;
      const folder = api.workspace.getWorkspaceFolder?.(uri);
      return folder ? entryFor(folder.uri) : undefined;
    }
    // Agents save pseudocode and rescan through the standing server: pick it up live.
    function watchStore(entry) {
      if (entry.storeWatch || !entry.store) return;
      try {
        const reload = {};
        require('node:fs').mkdirSync(entry.store.dir, { recursive: true, mode: 0o700 });
        entry.storeWatch = require('node:fs').watch(entry.store.dir, (event, name) => {
          if (name === STORE_FILES.show) { clearTimeout(reload[name]); reload[name] = setTimeout(() => void showRequest(entry).catch(() => {}), 80); return; }
          if (!RELOADED_STORE_FILES.includes(name)) return;
          clearTimeout(reload[name]);
          reload[name] = setTimeout(async () => {
            if (entry.closed) return;
            const value = await cache.json(entry.store.file(name.slice(0, -5)));
            if (!value || typeof value !== 'object') return;
            if (name === STORE_FILES.plan) { if (entry.planController || entry.planDirty || !value.conversation || JSON.stringify(entry.plans) === JSON.stringify(value)) return; entry.plans = value; entry.planError = ''; bump(entry); }
            else if (name === STORE_FILES.explanations) { entry.explanations = value; mirror(entry); }
            else if (name === STORE_FILES.notes && value.files && !entry.notesController) entry.notes = value;
            else if (name === STORE_FILES.graph && value.version === project.GRAPH_VERSION && !entry.scanning) entry.graph = value;
            else return;
            post(entry); changed();
          }, 150);
        });
        entry.storeWatch.on?.('error', () => {}); entry.storeWatch.unref?.();
      } catch { /* Watching is best effort; reopening the map reloads. */ }
    }
    // Opt-in (yamori.pseudocodeMirror): plain-text copies of explained files in
    // <project>/.yamori/. A flag file in the store tells the standing server to
    // keep them current too.
    function mirror(entry) {
      if (!entry.graph || !entry.store) return;
      const flag = path.join(entry.store.dir, 'mirror.on'), on = api.workspace.isTrusted !== false && setting(api, 'pseudocodeMirror', false) === true;
      clearTimeout(entry.mirrorTimer);
      if (!on) { void fs.rm(flag, { force: true }).catch(() => {}); return; }
      entry.mirrorTimer = setTimeout(() => { void fs.writeFile(flag, '').then(() => project.syncMirror(entry.root.fsPath, entry.graph, entry.notes, entry.explanations)).catch(() => {}); }, 400);
    }
    // The plan or its progress moved: the map hears it.
    function post(entry) { try { stagesHost?.planChanged?.(entry); } catch { /* The map is optional. */ } }
    async function readSource(entry, rootReal, uri, raw = false) {
      // A symlink must not pull files from outside the mapped folder, even when
      // the file is open with unsaved edits.
      const real = await fs.realpath(uri.fsPath);
      if (!relative(rootReal, real)) throw new Error('Outside the mapped folder.');
      const doc = api.workspace.textDocuments?.find(item => item.uri.toString() === uri.toString());
      if (doc?.isDirty) return raw ? doc.getText() : project.sourceView(uri.fsPath, doc.getText()).text;
      if ((await fs.stat(real)).size > project.sourceLimit(uri.fsPath)) throw new Error('Too large.');
      const text = await fs.readFile(real, 'utf8'); return raw ? text : project.sourceView(uri.fsPath, text).text;
    }
    // Each file's size, times and inode, as one string; none for a file with unsaved edits.
    async function stampsOf(files) {
      const unsaved = new Set((api.workspace.textDocuments || []).filter(doc => doc.isDirty).map(doc => doc.uri.toString())), out = new Map();
      for (let at = 0; at < files.length; at += 64) await Promise.all(files.slice(at, at + 64).map(async ({ rel, uri }) => {
        if (unsaved.has(uri.toString())) return;
        try { const stat = await fs.stat(uri.fsPath); out.set(rel, [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(' ')); } catch { /* Gone: the read says so. */ }
      }));
      return out;
    }
    async function scan(entry) {
      if (entry.scanning) { entry.rescan = true; return entry.scanning; }
      entry.busy = true; entry.progress = 'Scanning files…'; entry.error = ''; post(entry);
      entry.scanning = (async () => {
        let behind = false;
        try {
          const found = await api.workspace.findFiles(new api.RelativePattern(entry.root, SOURCE_GLOB), EXCLUDED_GLOB, project.MAX_FILES * 40);
          const rootReal = await fs.realpath(entry.root.fsPath);
          const order = new Map(project.prioritizeFiles(found.map(uri => relative(entry.root.fsPath, uri.fsPath)).filter(Boolean)).map((rel, index) => [rel, index]));
          const files = found.map(uri => ({ uri, rel: relative(entry.root.fsPath, uri.fsPath) })).filter(item => item.rel).sort((a, b) => order.get(a.rel) - order.get(b.rel));
          // Every code file up to the map's cap, then docs and data files up to the old total.
          const selection = project.scanSelection(files.map(item => item.rel));
          const picked = new Set(selection.files), limited = selection.limited;
          const manifests = {};
          for (const uri of await api.workspace.findFiles(new api.RelativePattern(entry.root, '**/{package.json,go.mod,Cargo.toml}'), EXCLUDED_GLOB, 50)) {
            const rel = relative(entry.root.fsPath, uri.fsPath);
            if (rel) try { manifests[rel] = await readSource(entry, rootReal, uri); } catch { /* Unreadable manifests add nothing. */ }
          }
          // Files the same on disk as when they were read keep their record unread.
          const chosen = files.filter(item => picked.has(item.rel)), previous = entry.graph, known = entry.stamps || new Map(), stamps = await stampsOf(chosen);
          const scanned = await project.scanFiles(chosen.map(item => ({ rel: item.rel, same: hash => !!stamps.get(item.rel) && known.get(item.rel) === stamps.get(item.rel) + ' ' + hash, read: () => readSource(entry, rootReal, item.uri, true) })), previous, indexer,
            { onProgress: ({ done, total }) => { entry.progress = `Scanning files ${done}/${total}…`; post(entry); } });
          entry.stamps = new Map(Object.entries(scanned.records).filter(([rel]) => stamps.get(rel)).map(([rel, record]) => [rel, stamps.get(rel) + ' ' + record.hash]));
          const madeFrom = hash(JSON.stringify([manifests, limited]));
          // Nothing changed: the map stays as it is, with nothing to build, save or draw again.
          if (previous?.madeFrom === madeFrom && !scanned.parsed && scanned.reused === Object.keys(previous.files).length) return;
          entry.graph = { ...project.buildGraph(scanned.records, manifests), scannedAt: Date.now(), limited, root: entry.key, madeFrom };
          behind = !!previous;
          const referenced = (entry.plans?.current?.steps || []).filter(step => !step.newFile).map(step => step.file);
          if (referenced.length) entry.graph = await project.includeSourceFiles(entry.root.fsPath, entry.graph, referenced, indexer, rel => readSource(entry, rootReal, fileUri(entry, rel), true));
          try { await entry.store.save('graph', entry.graph); } catch (e) { entry.error = 'The project map could not be saved locally: ' + e.message; }
        } catch (e) { entry.error = 'Project scan failed: ' + e.message; }
        finally {
          entry.busy = false; entry.progress = undefined; entry.scanning = undefined;
          post(entry); changed(); if (!entry.error) { scheduleAutoNotes(entry); mirror(entry); }
          if (behind && entry.systemPanel) void stagesHost?.graphRead?.(entry)?.catch(() => {});
        }
        if (entry.rescan) { entry.rescan = false; await scan(entry); }
      })();
      return entry.scanning;
    }
    // The project as its files are now. Opening the map shows what was saved at once and reads the
    // project again behind it (scan: only files that changed); while it is open, a save or a change on disk is read once edits pause: only
    // the changed files, or the whole folder when one is new or gone.
    function readAgain(entry) {
      const reading = scan(entry).finally(() => { if (entry.opening === reading) entry.opening = undefined; });
      entry.opening = reading;
    }
    function fileChanged(uri) {
      if (uri?.scheme !== 'file') return;
      for (const entry of maps.values()) {
        const rel = entry.systemPanel && relative(entry.root.fsPath, uri.fsPath);
        // Yamori's own files (notes, pseudocode copies) are not the project's.
        if (!rel || rel.startsWith('.yamori/')) continue;
        (entry.changedFiles ||= new Set()).add(rel);
        clearTimeout(entry.changedTimer);
        entry.changedTimer = setTimeout(() => void readChanged(entry).catch(() => {}), 1200);
      }
    }
    async function readChanged(entry) {
      const files = [...entry.changedFiles || []]; entry.changedFiles = undefined;
      if (!entry.systemPanel || entry.closed || !files.length) return;
      const there = await Promise.all(files.map(rel => fs.access(path.join(entry.root.fsPath, ...rel.split('/'))).then(() => true, () => false)));
      if (entry.scanning || files.length > 200 || files.some((rel, index) => !there[index] || !entry.graph?.files[rel])) { await scan(entry); return; }
      const before = entry.graph;
      await rescanFiles(entry, files);
      if (entry.graph === before) return;
      changed(); scheduleAutoNotes(entry); mirror(entry);
    }
    async function rescanFiles(entry, files) {
      const rootReal = await fs.realpath(entry.root.fsPath);
      const before = entry.graph;
      entry.graph = await project.includeSourceFiles(entry.root.fsPath, before, files, indexer, rel => readSource(entry, rootReal, fileUri(entry, rel), true));
      if (entry.graph === before) return entry;
      // Saved once edits pause, not on every save: a large project's graph is megabytes, and an
      // older copy only means the next opening hashes a few more files.
      clearTimeout(entry.graphSaveTimer);
      entry.graphSaveTimer = setTimeout(() => { void entry.store.save('graph', entry.graph).catch(() => {}); }, 3000);
      entry.graphSaveTimer.unref?.();
      return entry;
    }
    // AI notes run on their own after each scan and whenever a mapped file is
    // opened. Like explanations they are tool-free requests
    // that never run project code, so Restricted Mode writes them too. Auto runs
    // stay quiet, wait for a ready AI instead of failing, and ask first only for
    // big projects.
    const AUTO_NOTES_LIMIT = 120;
    function scheduleAutoNotes(entry) {
      if (setting(api, 'autoNotes', true) === false || entry.autoFailed || entry.autoDeclined || !entry.graph) return;
      clearTimeout(entry.notesTimer);
      entry.notesTimer = setTimeout(() => { if (!entry.notesController) void runNotes(entry).catch(() => {}); }, 1500);
    }
    async function runNotes(entry) {
      if (entry.notesController) return;
      const graph = entry.graph; if (!graph) return;
      const chosen = context.globalState.get('provider');
      const status = PROVIDERS[chosen] ? await providerStatus(chosen, cliPathFor(api, chosen)).catch(() => undefined) : undefined;
      if (!status?.ready) {
        entry.waitingForAI = true; entry.error = ''; post(entry);
        return;
      }
      entry.waitingForAI = false;
      const provider = chosen;
      const main = connectionOptions(context.globalState, provider, api);
      const connection = { ...main, ...(await quickModel(provider, main.cliPath, api) || {}) };
      const rootReal = await fs.realpath(entry.root.fsPath);
      const order = new Map(graph.readingPath.map((step, index) => [step.id, index]));
      const pending = Object.entries(graph.files).filter(([rel, file]) => !file.test && !file.contextFile && entry.notes.files[rel]?.hash !== file.hash)
        .sort(([a, fa], [b, fb]) => (order.get(a) ?? 1e6) - (order.get(b) ?? 1e6) || fb.rank - fa.rank || a.localeCompare(b));
      const items = [];
      for (const [rel, file] of pending) {
        try {
          const text = await readSource(entry, rootReal, fileUri(entry, rel));
          const links = project.linksFor(graph, rel, 4);
          items.push({ rel, text, record: file, language: file.language, hash: hash(text), links: { uses: links.uses.map(link => link.file), usedBy: links.usedBy.map(link => link.file) } });
        } catch { /* Unreadable files keep their previous note. */ }
      }
      // The project summary is refreshed only when files are new to it.
      const needsSummary = !entry.notes.summaryAt || items.some(item => !entry.notes.files[item.rel]);
      if (!items.length && !needsSummary) return;
      const batches = project.noteBatches(items), requests = batches.length + (needsSummary ? 1 : 0);
      const label = PROVIDERS[provider] + (connection.model ? ' · ' + connection.model : '') + (connection.effort ? ' · ' + connection.effort + ' effort' : '');
      if (items.length > AUTO_NOTES_LIMIT) {
        const action = 'Write notes';
        const choice = await api.window.showWarningMessage(`This project has ${items.length} files without AI notes. Write AI notes for ${items.length} files with ${label}? This sends their source text to the provider and uses about ${requests} model requests. Tools stay disabled.`, { modal: true }, action);
        if (choice !== action) { entry.autoDeclined = true; return; }
      }
      const controller = new AbortController();
      entry.notesController = controller; entry.error = ''; post(entry);
      let changed = false, failure;
      const notify = () => { for (const listener of listeners) { try { listener(); } catch { /* ignored */ } } };
      const run = async (progress, token) => {
        token?.onCancellationRequested?.(() => controller.abort());
        // Three batches at a time; each finished batch is saved at once.
        let next = 0, done = 0;
        entry.progress = `Writing AI notes 0/${batches.length}…`; post(entry);
        const worker = async () => {
          while (next < batches.length && !controller.signal.aborted) {
            const batch = batches[next++];
            const response = await requestStructured({ ...connection, prompt: notesPrompt(batch), schema: NOTES_SCHEMA, signal: controller.signal, showPreview: false });
            if (controller.signal.aborted) throw new Error('Cancelled.');
            Object.assign(entry.notes.files, parseNotes(response.raw, batch)); changed = true; done++;
            entry.progress = `Writing AI notes ${done}/${batches.length}…`; progress?.report?.({ message: entry.progress, increment: 100 / requests }); notify();
            await entry.store.save('notes', entry.notes); post(entry);
          }
        };
        // A failed batch stops its siblings; that is a failure, not the user's Stop.
        try { await Promise.all(Array.from({ length: Math.min(3, batches.length) }, worker)); }
        catch (error) { failure ||= error; controller.abort(); throw failure; }
        if (needsSummary) {
          entry.progress = 'Writing the project summary…'; post(entry); progress?.report?.({ message: entry.progress, increment: 100 / requests });
          const files = Object.entries(graph.files).filter(([, file]) => !file.test).sort((a, b) => b[1].rank - a[1].rank).slice(0, 300).map(([rel, file]) => {
            const note = entry.notes.files[rel], links = project.linksFor(graph, rel, 5);
            return { file: rel, ...(note ? { purpose: note.purpose, role: note.role } : {}), ...(file.entry ? { entry: true } : {}), rank: Math.round(file.rank * 1000) / 1000, uses: links.uses.map(link => link.file), usedBy: links.usedBy.map(link => link.file) };
          });
          const response = await requestStructured({ ...connection, prompt: mapSummaryPrompt({ files, entries: graph.entries, suggestedPath: graph.readingPath.map(step => step.id) }), schema: MAP_SUMMARY_SCHEMA, signal: controller.signal, showPreview: false });
          if (controller.signal.aborted) throw new Error('Cancelled.');
          Object.assign(entry.notes, parseMapSummary(response.raw, Object.keys(graph.files)), { summaryAt: Date.now(), model: response.actualModel || connection.model || undefined });
          await entry.store.save('notes', entry.notes); changed = true; notify();
        }
      };
      try {
        // Automatic notes show a quiet status-bar spinner.
        if (api.window.withProgress && api.ProgressLocation) await api.window.withProgress({ location: api.ProgressLocation.Window, title: 'Yamori: writing AI notes' }, run);
        else await run();
      } catch (e) {
        const stopped = controller.signal.aborted && !failure;
        if (stopped) return;
        // A sign-in problem waits for Set up AI; anything else is said once, in the status bar.
        if (isSetupProblem(e.message)) { clearProviderStatus(); entry.waitingForAI = true; entry.error = ''; return; }
        entry.autoFailed = true;
        api.window.setStatusBarMessage?.('Yamori: AI notes could not be written: ' + e.message + (changed ? ' Notes written so far are saved.' : ''), 10000);
      } finally { entry.notesController = undefined; entry.progress = undefined; post(entry); }
    }
    // ---- The plan: an agent's (save_plan or its own plan mode), read, noted and approved
    // on the map's Plan view ----
    const planTier = () => setting(api, 'planModel', 'main') === 'fast' ? 'fast' : 'main';
    const currentPlan = entry => entry.plans?.current;
    const projectConversation = entry => journal.ensure(entry.plans ||= {});
    const bump = entry => { entry.planRev = (entry.planRev || 0) + 1; };
    function planSave(entry) {
      if (entry.closed) return;
      projectConversation(entry);
      clearTimeout(entry.planSaveTimer); entry.planDirty = true; entry.planWriteVersion = (entry.planWriteVersion || 0) + 1;
      entry.planSaveTimer = setTimeout(() => { void savePlanNow(entry).catch(() => {}); }, 400);
    }
    async function savePlanNow(entry) {
      clearTimeout(entry.planSaveTimer); entry.planSaveTimer = undefined;
      const version = entry.planWriteVersion, plans = entry.plans;
      if (entry.store) await entry.store.save('plan', plans);
      if (entry.planWriteVersion === version && entry.plans === plans) entry.planDirty = false;
    }
    const planAfterChange = async entry => { bump(entry); planSave(entry); post(entry); };
    // The connection for a model tier: the user's own settings, or the quick model.
    async function planConnection(entry, tier) {
      const chosen = context.globalState.get('provider'), main = connectionOptions(context.globalState, chosen, api);
      if (tier === 'main') return { ...main, effort: main.effort ?? 'low', label: main.model || 'default model' };
      const fast = await quickModel(chosen, main.cliPath, api);
      return { ...main, ...(fast || { effort: 'low' }), label: fast?.model || (main.model ? main.model + ' (low effort)' : 'default model, low effort') };
    }
    async function planReady(entry, label, run) {
      const chosen = context.globalState.get('provider');
      const status = PROVIDERS[chosen] ? await providerStatus(chosen, cliPathFor(api, chosen)).catch(() => undefined) : undefined;
      if (!status?.ready) { openSetup?.({ focus: chosen, pending: { label, run } }); return false; }
      return true;
    }
    const usedTokens = usage => usage ? (usage.input || 0) + (usage.cacheWrite || 0) + (usage.output || 0) : undefined;
    function recordPlanCall(entry, stage, response, connection, started, estimate = 0) {
      const tokens = usedTokens(response.usage);
      const call = { id: 'call-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), workflowId: currentPlan(entry)?.id || projectConversation(entry).id, stage, model: response.actualModel || connection.label, tokens: tokens ?? estimate, estimated: tokens === undefined, durationMs: Date.now() - started, ...(response.usage ? { usage: response.usage } : {}) };
      projectConversation(entry).calls.push(call); planSave(entry); return call;
    }
    // Edits arrive as a whole plan: cleaned and saved, never re-asked of the AI.
    function planEdit(entry, raw) {
      const plan = currentPlan(entry); if (!plan || !entry.graph || !raw || typeof raw !== 'object') return;
      // A late model answer must never replace edits made while it was running.
      if (entry.planController) { entry.planController.abort(); entry.planController = undefined; entry.planBusy = undefined; entry.planError = 'AI request stopped because you edited the plan. Your edits were kept.'; }
      const { plan: clean } = planner.normalizePlan({ ...raw, id: plan.id, createdAt: plan.createdAt, models: plan.models, tokens: plan.tokens, calls: plan.calls, approvedAt: plan.approvedAt }, entry.graph);
      entry.plans.current = clean;
      const typed = planComments(plan, clean);
      if (typed) void agentSessions?.open(entry, { prefill: typed, preserveFocus: true, quiet: true }).catch(() => {});
      planSave(entry);
    }
    // Pseudocode stays on demand, with one request and no hidden fallback.
    async function planDetail(entry, id) {
      const plan = currentPlan(entry), step = plan?.steps.find(item => item.id === id);
      // Said, not dropped: the map shows "Writing…" until it hears back.
      if (!step || !step.newFile && !entry.graph?.files[step.file]) { entry.planError = !step ? 'That plan step is no longer in the plan.' : 'Pseudocode not written: ' + step.file + ' is not in the map yet. Save it, then try again.'; post(entry); return; }
      if (!(await planReady(entry, 'preview this change', () => planDetail(entry, id)))) return;
      entry.planController?.abort();
      const controller = new AbortController(); entry.planController = controller; entry.planError = ''; entry.planActivity = [];
      entry.planBusy = { stage: 'detail', text: 'Writing pseudocode for “' + step.title + '”…' }; post(entry);
      try {
        const rootReal = await fs.realpath(entry.root.fsPath), text = step.newFile ? '' : await readSource(entry, rootReal, fileUri(entry, step.file));
        const view = entry.explanations?.[step.file]?.logic || entry.explanations?.[step.file]?.overview, fileInfo = entry.graph.files[step.file];
        const found = view && fileInfo && view.hash === fileInfo.hash ? project.blocksAt(view, step.startLine, step.endLine) : [];
        const before = found.length ? found.slice(0, 3).map(({ section }) => section.pseudocode).join('\n\n').slice(0, 2500) : undefined;
        const source = step.newFile ? 'NEW FILE PROPOSAL: ' + step.file + '. There is no existing source or line range. Describe only the proposed behavior.' : before ? undefined : text.split('\n').slice(step.startLine - 1, Math.min(step.endLine, step.startLine + 119)).map((line, i) => (step.startLine + i) + ': ' + line).join('\n');
        const known = project.projectNames(entry.graph, entry.notes), names = sourceNames(text), calls = [];
        let value;
        {
          const connection = await planConnection(entry, planTier());
          const started = Date.now();
          const response = await requestStructured({ ...connection, prompt: stepDetailPrompt({ step, before, source, goal: plan.goal }), schema: STEP_DETAIL_SCHEMA, signal: controller.signal, showPreview: false, onProgress: update => {
            if (controller.signal.aborted) return;
            if (update.phase && update.stage !== 'usage') entry.planActivity = [...(entry.planActivity || []), update.phase].slice(-6);
            entry.planBusy = { ...entry.planBusy, text: update.stage === 'usage' ? entry.planBusy?.text : update.phase === 'Writing the explanation' ? 'Writing proposed pseudocode' : update.phase || entry.planBusy?.text, usage: update.usage ?? entry.planBusy?.usage, characters: update.characters ?? entry.planBusy?.characters }; post(entry);
          } });
          calls.push(recordPlanCall(entry, 'pseudocode', response, connection, started));
          value = parseStepDetail(response.raw);
          // Names the step coins for new code are fine; names it claims about existing code must exist.
          const bad = step.newFile ? [] : unknownNames(value.after, names, new Set([...known, ...String(step.change).match(/[A-Za-z_$][\w$]*/g) || []]));
          if (bad.length) throw new Error('Unverified source names: ' + bad.join(', ') + '. Your previous preview was kept; no automatic retry was made.');
        }
        if (controller.signal.aborted) return;
        const current = currentPlan(entry)?.steps.find(item => item.id === id);
        if (current) { current.before = before || value.before; current.after = value.after; entry.plans.current.calls = [...(entry.plans.current.calls || []), ...calls].slice(-12); entry.plans.current.tokens = { ...(entry.plans.current.tokens || {}), used: (entry.plans.current.tokens?.used || 0) + calls.filter(call => !call.estimated).reduce((sum, call) => sum + call.tokens, 0) }; }
      } catch (e) { if (!controller.signal.aborted) entry.planError = 'Could not write pseudocode: ' + e.message; }
      finally { if (entry.planController === controller) { entry.planController = undefined; entry.planBusy = undefined; } }
      await planAfterChange(entry);
    }
    // The work in flight for the current plan, stopped (Delete plan).
    function planStopAll(entry) {
      entry.pendingImplementation = undefined; entry.planController?.abort(); entry.planController = undefined; entry.planBusy = undefined; entry.planActivity = []; entry.planError = '';
    }
    // Delete: the plan is gone, not kept in history. One from your
    // agent's plan mode is not picked up again (its hash stays known). The conversation stays.
    async function planDelete(entry, id) {
      const plan = currentPlan(entry);
      if (!plan || (id && plan.id !== id)) return false;
      planStopAll(entry);
      const known = plan.native?.hash ? [...new Set([...(entry.plans?.agentPlans || []), plan.native.hash])].slice(-20) : entry.plans?.agentPlans;
      entry.plans = { ...entry.plans, current: undefined, history: (entry.plans?.history || []).filter(item => item?.id !== plan.id), ...(known ? { agentPlans: known } : {}) };
      await planAfterChange(entry);
      return true;
    }
    // Approve: your agent in the terminal is told, reads the plan with get_plan, and its done
    // moves the plan to history.
    async function planExecute(entry, id) {
      const plan = currentPlan(entry);
      if (!plan || plan.id !== id || entry.planController || entry.planBusy) return;
      if (api.workspace.isTrusted === false) { entry.pendingImplementation = { id, fingerprint: hash(JSON.stringify(plan)) }; entry.planError = 'Trust this workspace in the Workspace Trust screen to let the agent edit files. Your approved plan is kept.'; post(entry); await api.commands.executeCommand?.('workbench.trust.manage'); return; }
      const steps = plan.steps.filter(step => step.status !== 'skipped' && step.status !== 'done' && !plan.dismissed?.includes(step.file));
      if (!steps.length) { entry.planError = 'There are no active changes to implement.'; post(entry); return; }
      plan.approvedAt = plan.updatedAt = Date.now(); entry.planError = ''; projectConversation(entry).mode = 'work';
      journal.add(entry.plans, { role: 'user', mode: 'work', kind: 'approval', text: 'Approved the plan: ' + (plan.summary || plan.goal), details: { planId: plan.id } });
      bump(entry); await savePlanNow(entry); post(entry);
      try {
        if (!agentSessions) throw new Error('The integrated terminal is unavailable.');
        await agentSessions.open(entry, { prefill: APPROVED_PROMPT(steps.length), submit: true, quiet: true });
      }
      catch (error) { plan.approvedAt = undefined; plan.updatedAt = Date.now(); entry.planError = 'Could not reach your agent session: ' + error.message + ' Your plan was kept.'; bump(entry); planSave(entry); post(entry); }
    }
    // Your System: the map in its own tab, the very page the browser map serves
    // (views/stages.js), so the two look and work the same. Core's stages controller runs it.
    // beside: next to the code it was opened from, when it is not open yet.
    function ensureSystemPanel(entry, { beside = false, preserveFocus = false } = {}) {
      // Your agent's get_view says where you are.
      noteView(entry, { tab: 'Your System' });
      if (entry.systemPanel) { entry.systemPanel.reveal(entry.systemPanel.viewColumn, preserveFocus); return entry.systemPanel; }
      const panel = api.window.createWebviewPanel('yamoriSystem', 'Your System · ' + path.basename(entry.root.fsPath), { viewColumn: beside ? api.ViewColumn.Beside : api.ViewColumn.Active ?? api.ViewColumn.One, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      if (context.extensionUri && api.Uri.joinPath) panel.iconPath = api.Uri.joinPath(context.extensionUri, 'media', 'yamori.png');
      panel.webview.html = stagesHTML(context.globalState.get('readingPalette', 'auto'));
      entry.systemPanel = panel;
      stagesHost?.attach(entry, panel.webview);
      readAgain(entry);
      panel.onDidDispose(() => { if (entry.systemPanel !== panel) return; entry.systemPanel = undefined; clearTimeout(entry.changedTimer); stagesHost?.detach(entry); });
      panel.onDidChangeViewState?.(() => { if (panel.active) noteView(entry, { tab: 'Your System' }); });
      panel.webview.onDidReceiveMessage(async message => {
        // The controller shows its own errors in the map; what escapes it goes to the log.
        try { if (message?.type === 'stages') await stagesHost?.message(entry, message.message); } catch (error) { console.error('Yamori map:', error?.message || error); }
      });
      return panel;
    }
    // The map at a file's line, beside the code.
    async function openAt(entry, rel, line = 1) {
      ensureSystemPanel(entry, { beside: true });
      // This file as it is now, before the rest is read, so the line lands on its step.
      if (entry.graph) await rescanFiles(entry, [rel]).catch(() => {});
      await stagesHost?.openAt(entry, { file: rel, line });
    }
    // The map on its Plan view.
    async function openPlan(entry, { preserveFocus = false } = {}) {
      ensureSystemPanel(entry, { preserveFocus });
      stagesHost?.showPlan?.(entry);
      await stagesHost?.show(entry);
    }
    // Where the map opens code: the column already showing that file, else the one with the
    // last code editor, else any column with code, never the map's own. Beside (a new
    // column) only when no code is open, so pressing boxes never stacks code | map | code.
    function sourceColumn(entry, uri) {
      const own = entry?.systemPanel?.viewColumn, key = uri?.toString();
      const editors = [...(api.window.visibleTextEditors || []), ...(api.window.visibleNotebookEditors || [])]
        .filter(editor => Number.isInteger(editor?.viewColumn) && editor.viewColumn > 0 && editor.viewColumn !== own);
      const uriOf = editor => (editor.document || editor.notebook)?.uri?.toString();
      const pick = (key && editors.find(editor => uriOf(editor) === key)) ||
        editors.find(editor => editor.viewColumn === lastSourceEditor?.viewColumn) || editors[0];
      return pick?.viewColumn ?? api.ViewColumn.Beside;
    }
    // preserveFocus: a peek (the map keeps focus). endLine: the range is lit for 2 s.
    async function reveal(entry, rel, line, viewColumn, { preserveFocus = false, endLine } = {}) {
      const uri = fileUri(entry, rel), column = viewColumn ?? sourceColumn(entry, uri);
      if (/\.ipynb$/i.test(rel) && await openNotebookAt(api, uri, entry.graph?.files[rel]?.notebookCells || [], line || 1, column, preserveFocus)) return;
      const doc = await api.workspace.openTextDocument(uri);
      const target = Number.isInteger(line) ? Math.max(0, Math.min(doc.lineCount - 1, line - 1)) : 0;
      const range = new api.Range(target, 0, target, 0);
      const editor = await api.window.showTextDocument(doc, { viewColumn: column, preserveFocus, preview: true, selection: range });
      if (editor && Number.isInteger(endLine) && endLine >= (line || 1) && api.window.createTextEditorDecorationType && api.ThemeColor) {
        const lit = api.window.createTextEditorDecorationType({ backgroundColor: new api.ThemeColor('editor.findMatchHighlightBackground'), isWholeLine: true });
        editor.setDecorations(lit, [new api.Range(target, 0, Math.max(target, Math.min(doc.lineCount - 1, endLine - 1)), 0)]);
        setTimeout(() => lit.dispose(), 2000);
      }
    }
    // What the stage screen needs from the project map: the same graph, notes
    // and pseudocode cache, without another scan or store.
    let stageBaseProvider, stageProposals, stagesHost, agentSessions;
    const stageSupport = {
      entryFor, entryForFile,
      async saveWalkthrough(entry, rel, value) {
        const { saveWalkthrough } = require('yamori/internal/stages/walkthrough');
        entry.explanations = await saveWalkthrough(entry.store.dir, rel, value);
      },
      // Background pseudocode updates (stages/controller.ts): the changed blocks of a file,
      // saved with block hashes; the map hears about it.
      async saveExplanation(entry, rel, view) {
        const text = await fs.readFile(path.join(entry.root.fsPath, ...rel.split('/')), 'utf8');
        const logic = { title: view.title, summary: view.summary, sections: project.stampSections(text, view.sections.map(({ title, startLine, endLine, pseudocode, lineMap }) => ({ title, startLine, endLine, pseudocode, ...(lineMap ? { lineMap } : {}) }))), hash: engine.hash(text), savedAt: Date.now(), author: { kind: 'yamori' } };
        entry.explanations = await project.updateStoreFile(entry.store.dir, 'explanations', all => ({ ...all, [rel]: { ...(all[rel] || {}), logic } }));
        mirror(entry);
        try { stagesHost?.explained?.(entry, rel); } catch { /* The map is optional. */ }
        changed();
      },
      // A file in a visible editor: updated first.
      isOpen: (entry, rel) => (api.window.visibleTextEditors || []).some(editor => editor.document?.uri?.fsPath === path.join(entry.root.fsPath, ...rel.split('/'))),
      noteView: (entry, patch) => noteView(entry, patch),
      openAgentSession: (entry, options) => agentSessions?.open(entry, options),
      agentSessionAlive: entry => !!agentSessions?.alive(entry),
      chatInTerminal: () => true,
      // Your System's own tab (core's show ends here).
      async showStages(entry) { if (!entry.systemPanel) ensureSystemPanel(entry); },
      rootFor: uri => api.workspace.getWorkspaceFolder?.(uri)?.uri?.fsPath,
      relative: (entry, uri) => relative(entry.root.fsPath, uri.fsPath),
      async ensureGraph(entry) { if (!entry.graph && entry.opening) await entry.opening; if (!entry.graph) await scan(entry); if (!entry.graph) throw new Error(entry.error || 'This folder could not be mapped.'); return entry; },
      rescanFiles,
      // Notebooks as their code view, the text the indexer's lines refer to.
      async readSource(entry, rel) { return readSource(entry, await fs.realpath(entry.root.fsPath), fileUri(entry, rel), !/\.ipynb$/i.test(rel)); },
      reveal: (entry, rel, line, options) => entry.graph?.files[rel] ? reveal(entry, rel, line, undefined, options) : undefined,
      openReferenceAsset: (_entry, _rel, real) => api.commands.executeCommand('vscode.open', api.Uri.file(real)),
      sourceColumn: (entry, uri) => sourceColumn(entry, uri),
      // Approve on the Plan view: your agent in the terminal does it.
      planApprove: (entry, id) => planExecute(entry, id),
      // From the bins map's Plan view: a note on a step, and its pseudocode.
      planNote: (entry, id, note) => { const plan = currentPlan(entry); if (!plan?.steps.some(step => step.id === id)) return; planEdit(entry, { ...plan, steps: plan.steps.map(step => step.id === id ? { ...step, note } : step) }); post(entry); },
      planDetail: (entry, id) => planDetail(entry, id),
      planDelete: (entry, id) => planDelete(entry, id),
      openFlow: (entry, rel, line) => entry.graph?.files[rel] ? openAt(entry, rel, line) : undefined,
      async gitHead(entry) {
        const info = entry.git ||= await project.gitInfo(entry.root.fsPath);
        if (!info?.gitDir) return undefined;
        const head = (await fs.readFile(path.join(info.gitDir, 'HEAD'), 'utf8')).trim();
        if (!head.startsWith('ref:')) return head;
        const ref = head.slice(4).trim();
        try { return (await fs.readFile(path.join(info.gitDir, ...ref.split('/')), 'utf8')).trim(); }
        catch { return ((await fs.readFile(path.join(info.gitDir, 'packed-refs'), 'utf8').catch(() => '')).split('\n').find(line => line.endsWith(' ' + ref)) || '').split(' ')[0] || undefined; }
      },
      agentProviderPath: provider => cliPathFor(api, provider),
      // Whose session logs Yamori reads (yamori.agentWatch.*), for the agents' chips and cards.
      agentReads() {
        const config = api.workspace.getConfiguration?.('yamori.agentWatch');
        if (config?.get?.('enabled') === false) return [];
        const list = config?.get?.('agents');
        return Array.isArray(list) && list.length ? list : ['claude', 'codex', 'grok', 'antigravity'];
      },
      // An agent card's Connect: its tools and hooks, after the map said which files change.
      connectAgent: agent => connectAgents(context, api, { only: [agent], confirm: false }).then(lines => lines || []),
      async connection(tier) {
        const provider = context.globalState.get('provider');
        if (!PROVIDERS[provider]) throw new Error('Set up an AI first (Yamori: Set Up AI).');
        const main = connectionOptions(context.globalState, provider, api);
        return tier === 'main' ? main : { ...main, ...(await quickModel(provider, main.cliPath, api) || {}) };
      },
      // Code diff for a stage change: the file at the map's base commit against the working copy.
      async openDiff(entry, base, rel, line) {
        if (!entry.graph?.files[rel] && !rel) return;
        const target = fileUri(entry, rel);
        if (!base) { await reveal(entry, rel, line); return; }
        if (!stageBaseProvider && api.workspace.registerTextDocumentContentProvider) {
          stageBaseProvider = api.workspace.registerTextDocumentContentProvider('yamori-stage-base', { async provideTextDocumentContent(uri) {
            const query = new URLSearchParams(uri.query);
            return (await require('../project/git-files').readBlob(query.get('root'), query.get('sha'), query.get('file')).catch(() => undefined)) ?? '';
          } });
          context.subscriptions.push(stageBaseProvider);
        }
        const left = api.Uri.from({ scheme: 'yamori-stage-base', path: '/' + rel, query: new URLSearchParams({ root: entry.root.fsPath, sha: base, file: rel }).toString() });
        const at = Math.max(0, (Number(line) || 1) - 1);
        await api.commands.executeCommand('vscode.diff', left, target, path.basename(rel) + ' · ' + base.slice(0, 7) + ' → working tree', { preview: true, viewColumn: sourceColumn(entry, target), selection: new api.Range(at, 0, at, 0) });
      },
      fileUri: (entry, rel) => fileUri(entry, rel),
      readAtCommit: (entry, sha, rel) => require('../project/git-files').readBlob(entry.root.fsPath, sha, rel).catch(() => undefined),
      isAncestor: (entry, older, newer) => require('../project/git-files').isAncestor(entry.root.fsPath, older, newer),
      async findDefinition(rel, text, name) { const def = (await indexer.extract(rel, text)).defs.find(item => item.name === name); return def && { from: def.start || def.line, to: def.end || def.line }; },
      isDirty: (entry, rel) => !!(api.workspace.textDocuments || []).find(doc => doc.uri.scheme === 'file' && doc.isDirty && relative(entry.root.fsPath, doc.uri.fsPath) === rel),
      // Steer writes only mapped files, through a real path inside the project.
      async writeSource(entry, rel, text) {
        if (!entry.graph?.files[rel]) throw new Error(rel + ' is not in the project map.');
        const root = await fs.realpath(entry.root.fsPath), real = await fs.realpath(path.join(entry.root.fsPath, ...rel.split('/')));
        if (!relative(root, real)) throw new Error(rel + ' resolves outside the project.');
        await fs.writeFile(real, text);
      },
      // The proposed text beside the file, in VS Code's diff editor.
      async openProposed(entry, rel, text, title) {
        if (!stageProposals) {
          stageProposals = new Map();
          const provider = api.workspace.registerTextDocumentContentProvider?.('yamori-steer', { provideTextDocumentContent: uri => stageProposals.get(uri.query) ?? '' });
          if (provider) context.subscriptions.push(provider);
        }
        const key = String(Date.now()) + Math.random().toString(36).slice(2, 6);
        stageProposals.set(key, text);
        if (stageProposals.size > 20) stageProposals.delete(stageProposals.keys().next().value);
        await api.commands.executeCommand('vscode.diff', fileUri(entry, rel), api.Uri.from({ scheme: 'yamori-steer', path: '/' + rel, query: key }), path.basename(rel) + ' · proposed: ' + String(title || 'steer').slice(0, 60), { preview: true });
      },
      requestStructured
    };
    return {
      stageSupport, setAgentSessions(value) { agentSessions = value; },
      setStages(host) { stagesHost = host; for (const entry of maps.values()) if (entry.systemPanel) host.attach(entry, entry.systemPanel.webview); },
      // A question about selected code goes to your agent in the terminal, with where the code is
      // (and the code itself while the file is not saved).
      async askSelection(selected, question) {
        if (selected?.uri?.scheme !== 'file' || !question?.trim()) throw new Error('Select code and enter a question first.');
        if (question.trim().length > 4000) throw new Error('Keep your question under 4,000 characters.');
        const entry = await entryForFile(selected.uri), rel = entry && relative(entry.root.fsPath, selected.uri.fsPath);
        if (!rel) throw new Error('Open the folder containing this file in VS Code before using Yamori.');
        if (!agentSessions) throw new Error('The integrated terminal is unavailable.');
        // One line: the agent's prompt sends at a line break.
        const oneLine = text => String(text).replace(/\s*\n\s*/g, ' ').trim();
        const where = rel + ':' + selected.startLine + (selected.endLine > selected.startLine ? '-' + selected.endLine : '');
        await agentSessions.open(entry, { submit: true, quiet: true, prefill: 'About ' + where + (selected.unsaved ? ' (not saved yet; it reads: ' + oneLine(selected.text).slice(0, 1500) + ')' : '') + ': ' + oneLine(question) + ' (A question only: change no files.)' });
      },
      // The map, at the file and line when there is one; `plan` opens its Plan view.
      /** @param {any} [folderUri] @param {any} [focusUri] @param {{ line?: number, plan?: boolean }} [options] */
      async show(folderUri, focusUri, { line, plan = false } = {}) {
        const root = folderUri || (focusUri && api.workspace.getWorkspaceFolder?.(focusUri)?.uri) || api.workspace.workspaceFolders?.[0]?.uri;
        if (!root) throw new Error('Open a folder or workspace to map its project.');
        const entry = focusUri ? await entryForFile(focusUri) || await entryFor(root) : await entryFor(root);
        const rel = focusUri && relative(entry.root.fsPath, focusUri.fsPath);
        if (plan) await openPlan(entry);
        else if (rel) await openAt(entry, rel, line);
        else { ensureSystemPanel(entry); await stagesHost?.show(entry); }
        return entry;
      },
      hasPlan: entry => !!currentPlan(entry)?.steps?.length,
      // The palette changed: open maps load again in it.
      recolor() { for (const entry of maps.values()) if (entry.systemPanel) { stagesHost?.attach(entry, entry.systemPanel.webview); entry.systemPanel.webview.html = stagesHTML(context.globalState.get('readingPalette', 'auto')); } },
      onChange(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
      // Editor hover: a project term or definition Yamori knows. No AI.
      async hoverInfo(uri, word) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(word || '') || word.length < 2) return undefined;
        const entry = uri?.scheme === 'file' ? await entryForFile(uri) : undefined;
        const rel = entry?.graph && relative(entry.root.fsPath, uri.fsPath);
        if (!rel || !entry.graph.files[rel]) return undefined;
        const graph = entry.graph, uses = new Set(graph.edges.filter(edge => edge.from === rel).map(edge => edge.to));
        const term = project.glossaryOf(graph, entry.notes).find(item => item.meaning && (item.term === word || item.aliases?.includes(word)));
        const definitions = [];
        // Only this file and files it uses: a local variable elsewhere is not this name.
        for (const file of [rel, ...uses]) for (const def of graph.files[file]?.defs || []) if (def.name === word && !graph.files[file].test) definitions.push({ file, line: def.line, kind: def.kind });
        const shown = definitions.slice(0, 3).map(def => {
          const block = project.blockAt(entry.explanations, def.file, def.line), purpose = entry.notes.files?.[def.file]?.purpose;
          return { ...def, uri: fileUri(entry, def.file).toString(), ...(block ? { block: block.title } : {}), ...(purpose ? { purpose } : {}) };
        });
        if (!term && !shown.length) return undefined;
        return { word, ...(term ? { term: { meaning: term.meaning, file: term.file, line: term.line, uri: fileUri(entry, term.file).toString(), ...(term.outdated ? { outdated: true } : {}) } } : {}), definitions: shown };
      },
      // CodeLens: Yamori's block titles above the code they explain, while the
      // explanation still matches the text; otherwise one lens that opens the file on the map.
      async lensesFor(uri, text) {
        if (setting(api, 'codeLens', true) === false) return [];
        const entry = uri?.scheme === 'file' ? await entryForFile(uri) : undefined;
        const rel = entry?.graph && relative(entry.root.fsPath, uri.fsPath);
        if (!rel || !entry.graph.files[rel] || entry.graph.files[rel].test) return [];
        const saved = entry.explanations?.[rel], view = saved?.logic || saved?.overview;
        if (view && view.hash === hash(text)) return view.sections.map(section => ({ line: section.startLine, title: 'Yamori · ' + section.title }));
        const step = project.tourStep(entry.graph, entry.notes, rel);
        const where = step && step.steps.length > 1 ? 'Step ' + (step.index + 1) + ' of ' + step.steps.length + ' in ' + (step.folder ? step.folder + '/' : 'the project') + ' · ' : '';
        return [{ line: 1, title: view ? 'Yamori · The code changed since its pseudocode · Open on the map' : 'Yamori · ' + where + 'Open on the map' }];
      },
      // Called before the cache folder is removed: stop work and drop state.
      async clear() {
        for (const entry of maps.values()) entry.notesController?.abort();
        await Promise.all([...maps.values()].map(entry => entry.scanning).filter(Boolean));
        await cache.flush();
        for (const entry of maps.values()) Object.assign(entry, { graph: undefined, notes: { files: {} }, layout: {}, explanations: {}, plans: {} });
        changed();
      },
      fileChanged,
      rescanOpen() { for (const entry of maps.values()) if (entry.systemPanel) void scan(entry); },
      // An AI just became ready: maps that were waiting for one write their notes.
      aiReady() {
        for (const entry of maps.values()) {
          if (!entry.graph || !(entry.waitingForAI || entry.autoFailed)) continue;
          entry.waitingForAI = false; entry.autoFailed = false; entry.error = ''; post(entry); scheduleAutoNotes(entry);
        }
      },
      // Opening a file of a mapped project fills in its missing notes.
      async noteFile(uri) {
        if (uri?.scheme !== 'file') return;
        const entry = await entryForFile(uri).catch(() => undefined);
        if (entry?.graph) scheduleAutoNotes(entry);
      },
      async dispose() { const saves = []; for (const entry of maps.values()) { entry.closed = true; clearTimeout(entry.agentPlans); entry.planController?.abort(); clearTimeout(entry.planSaveTimer); if (entry.store && entry.plans) saves.push(entry.store.save('plan', entry.plans)); entry.notesController?.abort(); clearTimeout(entry.notesTimer); entry.storeWatch?.close?.(); clearTimeout(entry.mirrorTimer); entry.systemPanel?.dispose?.(); } maps.clear(); await Promise.allSettled(saves); }
    };
  }

  return { createProjectMap };
};
