// The System tab of Yamori's project panel: how the whole project works, as
// parts (one per workflow, found automatically) made of a few steps each.
// One SQLite store per project folder. Everything shown is served from SQLite,
// the caches and the notes on disk; AI runs only on an explicit action or
// after saves settle, and every call is logged.
import { openAgents } from '../agentwatch/orca-agents.ts';
import { orcaManagers } from '../agentwatch/orca-manager.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_DIR, PROJECT_FILES, EXCLUDED_DIRS } from '../shared/constants.ts';
import { openStageDb, closeStageDb, dbPath, available, StageDbUnavailable } from './db.ts';
import { createRun, activity } from './budget.ts';
import * as stages from './generate.ts';
import * as system from './system.ts';
import { createStageScheduler, timing } from './scheduler.ts';
import { learningTrail, recordLearning } from './learning.ts';
import { highlightBrief, highlightTask } from './path-highlights.ts';
import { inputPaths } from './input-paths.ts';
import * as mapApi from './map-api.ts';
import { inspectJavaScriptStep, inspectPythonStep } from './step-logic.ts';
import { StepTrees } from './step-trees.ts';
import { answering, pause, turn } from './turns.ts';
import { digestOf, TouchedStore, trustSummary } from './staleness.ts';
import { Questions } from './questions.ts';
import { BEHAVIOUR_LIMITS } from './behaviour.ts';
import { askAboutCommits, codeFile, MIN_KEY } from './behaviour-commits.ts';
import { behaviourWords, codey, WordsStore, wordsKey } from './behaviour-words.ts';
import { PlanStepsStore, readPlanSteps } from '../project/plan-steps.ts';
import { listWorktrees, worktreeNamed } from '../project/worktrees.ts';
import { AccountStore, accountFacts, accountKey, plainAccount, writeAccount } from './worktree-account.ts';
import { MeetsDesk } from './meets-desk.ts';
import { SendDesk } from './send-desk.ts';
import { ChangeWordsStore, changesKey, changeWords, worktreeBehaviour } from './worktree-changes.ts';
import { type StoryFacts, StoryStore, storyKey, storyTask, wholeStory, writeStory } from './worktree-story.ts';
import { type MapStep, movedFiles, movedStep } from './moved-steps.ts';
import { type LinePart, PartLines, partLines } from './part-lines.ts';
import { cleanPseudocodeSettings, writeProjectConfig, readProjectConfig } from '../config/user-config.ts';
import * as review from './review.ts';
import { mainCheckout, ownsSharedNotes } from '../project/git-folders.ts';
import { Vault, vaultRoot, allowedNotesDir, mergeLogs, parseNote, personText } from './vault.ts';
import { claimNotes, newNotesLease, NOTES_BEAT_MS, releaseNotes, writtenElsewhere } from './notes-writer.ts';
import * as steer from './steer.ts';
import { lineDiff } from '../shared/text.ts';
import { callTree, definitions, codeOnly } from './callgraph.ts';
import { partDataInPieces, listProjectFiles } from './datafiles.ts';
import { partLayers } from './layers.ts';
import { fsWatcher, NOTHING } from '../host/watcher.ts';
import { patchBlocks } from '../project/patch-blocks.ts';
import project from '../project/graph.cjs';
import engine from '../engine/engine.cjs';
import { estimateTokens } from '../shared/tokens.ts';
import { ValueFlow } from './value-flow.ts';
import { Connections } from './connections.ts';
import { computeWiring, newWiringMemo, WIRING_VERSION, wiringKey, type Wiring } from './wiring.ts';
import { savedWiring } from './wiring-facts.ts';
import { aiCallCard, mlModelCard } from './ai-cards.ts';
import { type AiRun, runOf } from './ai-run.ts';
import { cachedRunStory, type RunCall, runStory } from './run-story.ts';
import { aiId, aiIndex } from './ai-index.ts';
import { aiSummary, cachedSummary } from './ai-summaries.ts';
import { answerMeaning } from './answer.ts';
import { logicFor, logicIndex, logicTools } from './logic-index.ts';
import { processFor } from './process.ts';
import { cachedStory as cachedProcessStory, processStory } from './process-story.ts';
import { flowAlong, flowFor, mapContext } from './flow.ts';
import { cachedStory, matchProcesses, pathStory, type Process, projectProcesses, savedProcesses } from './processes.ts';
import { cachedWalkthrough, parseWalkthrough, validateQuickWalkthrough, walkthroughSchema, walkthroughTask } from './walkthrough.ts';
import { partialPlain, plainPseudocode } from './plain-pseudocode.ts';
import { serial } from './serial.ts';
import { sessionsForFiles } from '../agentwatch/past.ts';
import { whereItSits, whereWords } from './where.ts';
import * as branches from './branch.ts';
import { currentBranch as headOf } from '../timeline/git.ts';
import { gitRenames, reconcileMap, triageStale } from './reconcile.ts';
import { needsYou } from '../agentwatch/needs.ts';
import { applyWords, NEED_AI_CLI, parseWords, WORDS_SCHEMA, wordsTask } from '../agentwatch/words.ts';
import { dbStepMap } from '../history/stepmap.ts';
import { createTextCache } from './text-cache.ts';
import { codeStamp, fileShards } from './file-shards.ts';
import { factsPool } from './facts-pool.ts';
import { VERSION } from '../paths.ts';
import { agentInventory, INVENTORY } from '../agentwatch/inventory.ts';

// The most file text a project keeps in memory between reads (characters), about 64 MB.
const TEXT_CACHE_BYTES = 64 * 1024 * 1024;

// Past sessions' requests: answered by the agent link (onAgents), like agentView/*.
const SESSION_REQUESTS = new Set(['map/sessions', 'map/sessionIndex', 'map/pastSessions', 'map/commitSession', 'map/agentSessions', 'map/worktrees', 'map/worktreeReview', 'map/worktreeThread']);

// ui: the editor's questions and navigation (host Ui); trust: workspace trust;
// watcher: file watching (host WatcherFactory). The VS Code adapters supply all three.
// onProject follows project events. onShow runs when the System tab becomes visible.
// onAgents gets the agent view's requests (agentView/copy, agentView/accept) and past sessions'
// (map/sessions, map/sessionIndex, map/pastSessions, map/commitSession).
// history (optional): Yamori history's disk use and delete, for the Agent settings panel.
function createStages({ ui, trust, watcher = fsWatcher, map, setting, gitOperationInProgress, extensions = {}, obsidianConfig = defaultObsidianConfig(), onProject, onShow, onAgents, history }: any) {
  const projects = new Map();
  // The agent view that came before this window opened the project's map (VS Code reads the
  // logs when it starts): kept for the map's first open, which then shows it.
  const agentsBeforeOpen = new Map();
  const autoUpdate = () => setting('stages.autoUpdate', true) !== false;

  function projectFor(entry: any) {
    const key = entry.root.toString();
    let item = projects.get(key);
    if (item) { item.entry = entry; return item; }
    item = { key, entry, root: entry.root.fsPath, workflowId: undefined, open: undefined, busy: '', error: '', notice: '', auto: { workflows: new Set(), files: new Set(), failures: new Map(), calls: [], day: [] },
      agents: agentsBeforeOpen.get(key), notesLease: newNotesLease() };
    agentsBeforeOpen.delete(key);
    try { onProject?.(entry); } catch { /* Following other processes is optional. */ }
    item.scheduler = createStageScheduler((files: any, signal: any) => settled(item, files, signal), { paused: () => gitOperationInProgress(path.join(item.root, '.')) });
    projects.set(key, item);
    return item;
  }
  function dbFor(item: any, create = true) {
    if (item.db) return item.db;
    const file = dbPath(item.root);
    if (!create && !fs.existsSync(file)) return undefined;
    if (!available()) throw new StageDbUnavailable();
    item.db = openStageDb(file);
    // The database is derived and local: keep it out of commits.
    try { const ignore = path.join(item.root, PROJECT_DIR, '.gitignore'); if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, [PROJECT_FILES.db, PROJECT_FILES.db + '-*', PROJECT_FILES.agentDone, ''].join('\n')); } catch { /* Best effort. */ }
    if (!item.workflowId) item.workflowId = item.db.meta('last_workflow') || undefined;
    try { vaultFor(item); } catch { /* Notes are optional. */ }
    // An agent's MCP `done` touches .yamori/agent-done: settle the burst now.
    try { item.doneWatch = watcher.watch(path.dirname(file), { ignore: NOTHING }, (paths: any) => { if (paths.some((changed: any) => path.basename(changed) === PROJECT_FILES.agentDone)) agentFinished(item); }); }
    catch { /* Without the watch, the idle timer still settles the burst. */ }
    return item.db;
  }

  // --- notes: Obsidian with no setup ---
  // Where notes go, picked once and remembered: the setting; else a vault the
  // project lives in; else the folder remembered in the user's own settings; else
  // .yamori/notes/ in the project. A vault Obsidian has open is only suggested
  // (useVault), never picked by itself: opening another vault moves nothing.
  function vaultPathFor(root: any) {
    const configured = String(setting('obsidian.vaultPath', '') || '').trim();
    if (configured) return configured;
    for (let dir = root; ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, '.obsidian'))) return dir;
      if (path.dirname(dir) === dir) break;
    }
    const remembered = readProjectConfig(root).vaultDir;
    // A remembered Yamori/<project> folder: its vault is two levels up.
    if (remembered && allowedNotesDir(remembered, root) && remembered !== vaultRoot({ root })) return path.dirname(path.dirname(remembered));
    return '';
  }
  // The notes in use, without looking for a new place (panel refreshes, notes, agents).
  const notesOf = (item: any) => item.vault || vaultFor(item);
  // Picks the notes folder. Only from attach, settings changes and useVault: never on
  // a refresh. When it changes and the old folder has notes, nothing is copied or
  // deleted; the founder is asked (moveNotes, keepNotes).
  // A linked worktree has its own map of its own branch, so it never writes the vault folder
  // it shares with the main checkout: its notes stay in the worktree, out of git, and there is
  // nothing to move or to choose.
  function vaultFor(item: any) {
    const own = ownsSharedNotes(item.root), shared = vaultPathFor(own ? item.root : mainCheckout(item.root)), vaultPath = own ? shared : '';
    item.sharedNotes = !own && shared ? vaultRoot({ vaultPath: shared, root: item.root }) : undefined;
    if (item.vault && item.vault.vaultPath === vaultPath) return item.vault;
    const before = item.vault?.dir;
    // This process writes the old folder no more.
    if (item.vault && item.db) { releaseNotes(item.db, item.vault.dir, item.notesLease); item.notesWriter = false; item.notesRev = undefined; }
    item.vault = new Vault({ vaultPath, root: item.root });
    const local = path.join(item.root, PROJECT_DIR, PROJECT_FILES.notes);
    const from = own && [before, local].find(dir => dir && dir !== item.vault.dir && hasNotes(dir) && dir !== item.keptNotes);
    item.vaultMove = from ? { from, to: item.vault.dir } : undefined;
    // Suggest (never pick) a vault Obsidian has open, when notes are still in the project.
    item.vaultSuggestion = own && !vaultPath && setting('obsidian.auto', true) !== false ? knownVaults(obsidianConfig)[0]?.path : undefined;
    item.vaultWatch?.dispose(); item.vaultWatch = undefined;
    // Agents' add_note (MCP, outside VS Code) finds the notes folder in the user's own settings, never in the repo.
    try { writeProjectConfig(item.root, { vaultDir: item.vault.dir }); } catch { /* Agents then use .yamori/notes. */ }
    if (item.db) sync(item);
    return item.vault;
  }
  // A worktree's own copy of notes that belong in a vault: a new folder ignores itself, so an
  // agent's `git add` never picks it up. Notes the project keeps in git stay as they are.
  function keepOutOfGit(item: any) {
    if (!item.sharedNotes || fs.existsSync(item.vault.dir)) return;
    fs.mkdirSync(item.vault.dir, { recursive: true });
    fs.writeFileSync(path.join(item.vault.dir, '.gitignore'), '*\n');
  }
  const hasNotes = (dir: any) => { try { return fs.readdirSync(dir, { recursive: true }).some(name => String(name).endsWith('.md')); } catch { return false; } };
  // Move notes, only on the founder's click: each note is copied unless the new folder
  // has it; a different note of the same name is kept as "<name> (from <old folder>)".
  // Every copy is checked byte for byte, then the old folder is renamed, never deleted.
  function moveNotes(item: any) {
    const move = item.vaultMove;
    if (!move || !fs.existsSync(move.from)) { item.vaultMove = undefined; return { copied: 0, kept: 0 }; }
    let copied = 0, kept = 0, updated = 0, joined = 0;
    const label = path.basename(move.from) === PROJECT_FILES.notes ? 'project notes' : path.basename(move.from);
    // Text a person wrote: everything outside Yamori's section (a note with no section is all theirs).
    const ownText = (bytes: Buffer) => !!personText(parseNote(bytes.toString('utf8')));
    for (const rel of fs.readdirSync(move.from, { recursive: true }).map(String).filter(name => name.endsWith('.md'))) {
      const source = path.join(move.from, rel), bytes = fs.readFileSync(source);
      let target = path.join(move.to, rel), replace = false;
      if (fs.existsSync(target)) {
        const there = fs.readFileSync(target);
        if (there.equals(bytes)) continue;
        // A day's log is only added to, never written again from the map: both copies become one.
        const log = mergeLogs(there.toString('utf8'), bytes.toString('utf8'));
        if (log !== undefined) { item.vault.put(target, log); joined++; continue; }
        // Only Yamori's own text: the new folder's copy is rewritten by the next write, in place.
        if (!ownText(bytes)) { updated++; continue; }
        // Your text, over a copy that holds only Yamori's: it takes that copy's place.
        if (!ownText(there)) replace = true;
        else {
          // Your text in both: both kept. Skip when an earlier side-by-side copy already matches.
          let same = false;
          for (let n = 1; ; n++) {
            const suffix = n === 1 ? ' (from ' + label + ').md' : ' (from ' + label + ' ' + n + ').md';
            target = path.join(move.to, rel.replace(/\.md$/, suffix));
            if (!fs.existsSync(target)) { kept++; break; }
            if (fs.readFileSync(target).equals(bytes)) { same = true; break; }
          }
          if (same) continue;
        }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, replace ? 0 : fs.constants.COPYFILE_EXCL);
      if (!fs.readFileSync(target).equals(bytes)) throw new Error('A copied note did not match its original: ' + rel + '. Nothing was removed.');
      copied++;
    }
    const movedBase = move.from + '.moved-' + new Date().toISOString().slice(0, 10);
    let movedTo = movedBase;
    for (let n = 2; fs.existsSync(movedTo); n++) movedTo = movedBase + '-' + n;
    fs.renameSync(move.from, movedTo);
    item.vaultMove = undefined;
    return { copied, kept, updated, joined };
  }
  // Notes are written and watched only once there is a map to write. Only what a person
  // can edit wakes the map (a name in front matter, the free text): Yamori's own writes,
  // from this process or another Yamori open on the project, do not (vault.ts edited).
  function watchVault(item: any) {
    if (item.vaultWatch || !fs.existsSync(item.vault.dir)) return;
    try {
      const vault = item.vault, changed = new Set<string>();
      vault.remember();
      item.vaultWatch = watcher.watch(vault.dir, { ignore: NOTHING, recursive: true }, (paths: any) => {
        for (const file of paths) if (file.endsWith('.md')) changed.add(file);
        if (!changed.size) return;
        clearTimeout(item.vaultTimer);
        item.vaultTimer = setTimeout(() => {
          const files = [...changed];
          changed.clear();
          if (!item.closed && item.vault === vault && vault.edited(files).length) vaultChanged(item);
        }, 300);
      });
    } catch { /* Watching is best effort; notes are re-read when shown. */ }
  }
  // While the project's notes are in use, every NOTES_BEAT_MS: the notes writer renews its
  // lease and writes what changed in the map since (another Yamori's rename, a decision in
  // the CLI); another Yamori takes over once the writer is gone. A quiet project costs one
  // small read or write of the database each time.
  function beatNotes(item: any) {
    if (item.notesBeat) return;
    item.notesBeat = setInterval(() => {
      try {
        const db = item.db;
        if (item.closed || !db || !item.vault || item.vaultMove) return;
        if (item.notesWriter && db.rev() === item.notesRev) { if (claimNotes(db, item.vault.dir, item.notesLease) === 'taken') item.notesWriter = false; return; }
        if (!item.notesWriter && writtenElsewhere(db, item.vault.dir, item.notesLease)) { watchVault(item); return; }
        sync(item);
      } catch { /* The next beat tries again. */ }
    }, NOTES_BEAT_MS);
    item.notesBeat.unref?.();
  }
  // Note edits never call AI. A rename in front matter becomes a pinned override.
  function vaultChanged(item: any) {
    const db = dbFor(item, false);
    if (!db) return;
    applyRenames(item, db);
    sync(item);
    post(item);
  }
  // Names typed in Obsidian go to the map (as pinned overrides) before anything is
  // written, so no sync can overwrite a rename the watcher has not seen yet.
  function applyRenames(item: any, db: any) {
    let renamed = false;
    for (const workflow of db.workflows()) for (const change of item.vault.renames(db, workflow.id)) { stages.renameStage(db, workflow.id, change.stageId, change.name); renamed = true; }
    return renamed;
  }
  // Rewrite the managed sections of every note. Pure file IO. Only the folder's notes writer
  // writes (notes-writer.ts): in any other Yamori open on the project, a sync applies names
  // typed in the notes and watches them, and leaves the writing to that one. `take` (an
  // explicit "Update notes") makes this process the writer.
  function sync(item: any, { take = false }: { take?: boolean } = {}) {
    const db = dbFor(item, false);
    // While the founder decides whether to move notes, nothing is written to either folder.
    if (!db || !db.workflows().length || !item.vault || item.vaultMove) return;
    try { applyRenames(item, db); } catch { /* The rename is picked up on the next sync. */ }
    beatNotes(item);
    item.notesWriter = claimNotes(db, item.vault.dir, item.notesLease, { force: take }) === 'held';
    if (!item.notesWriter) { watchVault(item); return; }
    try {
      keepOutOfGit(item);
      const files = item.vault.syncSystem(db, item.entry.graph || { files: {} }, { notes: item.entry.notes, anatomy: item.notesLayers?.layers });
      item.lastSync = { at: new Date().toISOString(), notes: files.length, error: '' };
      item.notesRev = db.rev();
      watchVault(item);
      refreshNotesLayers(item, db);
    } catch (error: any) { item.lastSync = { at: new Date().toISOString(), notes: 0, error: error.message }; item.notice = 'Notes were not written: ' + error.message; }
  }

  // Finds a step's symbol in an old snapshot (Yamori history), made on first use.
  let stepIndexer: any;
  // At most a few AI calls at once, across parts and step writers: each is a CLI process.
  const slots: any = { free: Math.max(1, Math.min(8, Number(setting('parallelRequests', 4)) || 4)), waiting: [] };
  const acquire = () => slots.free > 0 ? (slots.free--, Promise.resolve()) : new Promise((resolve: any) => slots.waiting.push(resolve));
  const release = () => { const next = slots.waiting.shift(); if (next) next(); else slots.free++; };
  // `onCall(about)`: an AI call starts work on `about` (what it works on, from the caller);
  // what it returns runs when the call ends. Only calls that got a slot count.
  // The wording calls' one-at-a-time queue (see cheapAsk).
  const wording = serial();
  async function request(tier: any, { onCall }: { onCall?: (about: any) => (() => void) | undefined } = {}) {
    // Stage work (mapping, step writing, updates) is simple and structured: low
    // reasoning effort cut output tokens in half and time by about 3x in testing.
    const connection = tier === 'cheap' ? { ...(await map.connection(tier)), effort: 'low' } : await map.connection(tier);
    // Agents' propose_change (MCP, outside VS Code) uses the same provider, read from the
    // user's own settings. The CLI path is never stored: the MCP server finds the CLI itself.
    try { for (const item of projects.values()) if (item.db && tier === 'cheap') writeProjectConfig(item.root, { connection: { provider: connection.provider, model: connection.model || '', effort: connection.effort ?? null } }); } catch { /* Agents fall back to get_stage. */ }
    return {
      provider: connection.provider, model: connection.model,
      request: async ({ prompt, schema, signal, about, onProgress, partial }: any) => {
        await acquire();
        let ended: (() => void) | undefined;
        try {
          if (signal?.aborted) throw new Error('Cancelled.');
          try { ended = onCall?.(about); } catch { /* Showing the work is best effort. */ }
          const response = await map.requestStructured({ ...connection, prompt, schema, signal, showPreview: false, ...(onProgress ? { onProgress, partial: !!partial } : {}) });
          return { raw: response.raw, usage: response.usage, model: response.actualModel || connection.model };
        } finally { try { ended?.(); } catch { /* Best effort. */ } release(); }
      }
    };
  }
  const head = async (item: any) => (await map.gitHead(item.entry).catch(() => undefined)) || null;
  const readTexts = async (item: any, files: any) => {
    const texts = new Map();
    for (const file of files) { try { texts.set(file, await map.readSource(item.entry, file)); } catch { /* Unreadable: ranked by structure only. */ } }
    return texts;
  };

  const syncLine = (item: any) => item.lastSync && !item.lastSync.error ? ' Notes updated' + (item.vault?.obsidian ? ' in Obsidian' : '') + ' (' + item.lastSync.notes + ' notes).' : '';
  // --- state for the panel (zero AI calls) ---
  // The panel's own fields: who is busy, errors, notes, edits in progress.
  const shellBase = (item: any, vault: any) => ({ terminalChat: map.chatInTerminal ? map.chatInTerminal() : false, agentSession: !!map.agentSessionAlive?.(item.entry), repo: path.basename(item.root), ...(item.openedBefore ? { openedBefore: item.openedBefore } : {}),
    // The branch checked out (read from HEAD as a file): the map always says which.
    head: headOf(item.root), busy: item.busy, error: item.error, notice: item.notice,
    // While the whole system is being mapped: how far it is, and some of the project's files
    // (the map's geckos "find" them while they search).
    ...(item.mapping ? { mapping: item.mapping } : {}),
      changes: { pending: item.scheduler?.pending.length || 0, auto: autoUpdate(), background: backgroundState(item) },
      vaultMove: item.vaultMove, vaultSuggestion: item.vaultSuggestion, trusted: trusted(),
      vault: { obsidian: vault.obsidian, where: vault.obsidian ? path.basename(vault.vaultPath) + ' › Yamori › ' + vault.repo : item.sharedNotes ? '.yamori/notes in this worktree' : '.yamori/notes in this project', dir: vault.dir, shared: item.sharedNotes, lastSync: item.lastSync } });
  // yamori.map.layered: the panel gets this small shell and asks for each map layer as
  // it opens it (map/* messages, mapRequest); otherwise one full state, as before.
  // yamori.map.bins (default on, as in the browser map): the zoomable bins map. It speaks the
  // same map/* protocol, so it turns the layered transport on with it.
  const bins = () => setting('map.bins', true) === true;
  const layered = () => bins() || setting('map.layered', true) !== false;
  function shellState(item: any) {
    if (!available()) return { unavailable: new StageDbUnavailable().message, layered: true };
    const db = dbFor(item, false), vault = notesOf(item), mapped = !!db && db.workflows().length > 0;
    return { ...shellBase(item, vault), layered: true, ...(bins() ? { bins: true, binsLayout: binsLayout(item), planSig: planSig(planOf(item), item.entry), ...watchShell(item, db) } : {}), mapped, steer: bins() && item.steer ? steerState(item.steer) : undefined, canApplySteer: map.canApplySteer !== false, canApprovePlan: !!map.planApprove, part: item.workflowId, stage: item.open, rev: db ? db.rev() : 0, pending: db && item.workflowId ? db.pendingCount(item.workflowId) : 0, followEditor: setting('map.followEditor', true) !== false,
      ...(mapped ? {} : { estimate: estimateFor(item) }), ...(db ? { activity: { total: activity(db, { limit: 0 }).total } } : {}) };
  }
  // The bins you dragged (yamori.map.bins): layouts.bins, 'container>bin' → place.
  // The map's trust marks (staleness.ts): which mapped files changed since the map read them,
  // and when. Yamori asks: a commit's behaviour change (behaviour-commits.ts).
  const watchShell = (item: any, db: any) => {
    try {
      if (!db) return {};
      const open = asksStore(item)?.open().map((row: any) => ({ id: row.id, kind: row.kind, text: row.text, place: row.place, phrased: row.phrased, ...(row.detail ? { detail: questionDetail(db, row, item) } : {}) }));
      return { trust: trustSummary(db), ...(open?.length ? { questions: open } : {}) };
    } catch { return {}; }
  };
  // A question's facts in the map's words: the part and stage of the changed function, of
  // each place that calls it, and of the line the local model points at.
  function questionDetail(db: any, row: any, item?: any) {
    const named = (file: any, line?: any, symbol?: string) => {
      if (typeof file !== 'string' || !file) return undefined;
      const places = mapApi.placesFor(db, file, Number(line) || 0, Number(line) || 0);
      const at = places.find(place => symbol && place.symbol === symbol) || places[0];
      if (!at) return undefined;
      return [db.workflow(at.part)?.name || at.part, db.stage(at.part, at.stage)?.name || at.stage].join(' › ');
    };
    const { change, origin, behaviour } = row.detail || {};
    // A commit's behaviour changes, with the casual words once written (behaviour-words.ts).
    let words: any;
    if (behaviour && item) try { words = new WordsStore(item.root).get(wordsKey(behaviour, origin)); } catch { words = undefined; }
    return {
      ...(origin ? { origin } : {}),
      ...(behaviour ? { behaviour, ...(words ? { words } : {}) } : {}),
      ...(change ? { change: { ...change, where: named(change.file, 0, String(change.fn || '').replace(/\(\)$/, '')), callers: (change.callers || []).slice(0, 4).map((caller: string) => { const [file, name = ''] = String(caller).split('#'); return { file, name, where: named(file, 0, name) }; }) } } : {}),
    };
  }
  const binsLayout = (item: any) => { try { return layoutsFor(item).bins || {}; } catch { return {}; } };
  // The panel's current plan (an agent's save_plan, or its plan mode), and a short signature of
  // it: the bins map asks for map/plan again when it moves.
  const planOf = (item: any) => item.entry?.plans?.current;
  const planSig = (plan: any, entry: any = {}) => plan?.steps?.length ? [plan.id, plan.updatedAt || 0, plan.steps.length,
    plan.steps.map((step: any) => (step.status || '') + (step.file || '') + (step.startLine || '') + '/' + (step.note || '').length + '/' + (step.after || '').length).join(','),
    entry.planBusy?.stage === 'detail' ? entry.planBusy.text || '' : '', entry.planError || ''].join(':') : '';
  function state(item: any) {
    if (!available()) return { unavailable: new StageDbUnavailable().message };
    const graph = item.entry.graph || { files: {} };
    const db = dbFor(item, false), vault = notesOf(item);
    const base = { ...shellBase(item, vault), layouts: layoutsFor(item) };
    if (!db || !db.workflows().length) return { ...base, estimate: estimateFor(item), system: undefined, activity: db ? activity(db) : undefined };
    const view = system.systemView(db, graph, item.entry.notes);
    if (item.workflowId && !view.parts.some((part: any) => part.id === item.workflowId)) { item.workflowId = undefined; item.open = undefined; }
    if (item.file && !graph.files[item.file]) item.file = undefined;
    const card = item.workflowId && item.open ? stages.stageView(db, graph, item.entry.explanations, item.workflowId, item.open) : undefined;
    if (card) { card.notes = vault.stageNotes(item.workflowId, card.id).text; card.part = item.workflowId; }
    // No review queue: a change the map records is history (settlePending), never a decision.
    return { ...base, system: view, part: item.workflowId, card, systemNotes: vault.systemNotes(),
      partDetail: item.workflowId ? system.partDetail(db, graph, item.entry.notes, item.workflowId) : undefined,
      partFlow: item.workflowId ? system.partFlow(db, graph, item.workflowId) : undefined,
      partCalls: item.workflowId ? item.callLinks?.[item.workflowId]?.links : undefined,
      partBuiltFrom: item.workflowId ? item.callLinks?.[item.workflowId]?.builtFrom : undefined,
      partLayers: item.workflowId ? item.callLinks?.[item.workflowId]?.layers : undefined,
      partData: item.workflowId ? item.callLinks?.[item.workflowId]?.data : undefined,
      shared: item.shared ? sharedDetail(item, view) : undefined,
      file: item.file ? system.fileDetail(db, graph, item.entry.notes, item.file, item.entry.explanations) : undefined,
      route: item.route, steer: item.steer && steerState(item.steer), activity: activity(db) };
  }
  function post(item: any) {
    if (!item.host) return;
    if (layered()) { postShell(item); return; }
    try { void item.host.postMessage({ type: 'stages', state: state(item) }); }
    catch (error: any) { void item.host.postMessage({ type: 'stages', state: { error: error.message } }); }
  }
  // Layered: the shell, then map/invalidate when a write moved the revision, so the
  // panel asks again only for the layers it shows.
  function postShell(item: any) {
    let shell: any;
    try { shell = shellState(item); } catch (error: any) { shell = { layered: true, error: error.message }; }
    void item.host.postMessage({ type: 'map/shell', state: shell });
    if (item.mapRev !== undefined && shell.rev !== undefined && shell.rev !== item.mapRev) void item.host.postMessage({ type: 'map/invalidate', part: item.workflowId, stages: [], rev: shell.rev });
    if (shell.rev !== undefined) item.mapRev = shell.rev;
  }
  let walkthroughIndexer: InstanceType<typeof project.Indexer> | undefined;
  async function describeWalkthrough(item: any, message: any) {
    const db = dbFor(item, false);
    const part = typeof message.part === 'string' ? message.part : '';
    const stage = typeof message.stage === 'string' ? message.stage : '';
    const step = db?.steps(part, stage).find((row: any) => row.position === Number(message.position));
    if (!step) throw new Error('This step is no longer in the map.');
    const { file, symbol } = step;
    const key = JSON.stringify([file, symbol, step.line_start]);
    const running: Map<string, AbortController> = item.walkthroughs ||= new Map();
    if (running.has(key)) return;
    const controller = new AbortController();
    running.set(key, controller);
    const { signal } = controller;
    const post = (type: string, data: object = {}) => item.host?.postMessage({ type: 'map/' + type, req: 0, file, symbol, ...data });
    const progress = (phase: string, detail?: string, words?: number) => void post('describe', { phase, detail, words });
    const started = Date.now();
    try {
      requireTrust('write pseudocode');
      const entry = item.entry;
      const graph = entry.graph || { files: {} };
      const source = async () => project.sourceView(file, await map.readSource(entry, file)).text;
      const text = await source();
      const sourceHash = engine.hash(text);
      const indexed = graph.files[file];
      const record = indexed?.hash === sourceHash ? indexed
        : await (walkthroughIndexer ||= new project.Indexer()).extract(file, text);
      const choices = definitions({ files: { [file]: record } }, file).filter(def => def.name === symbol);
      const def = choices.length === 1 ? choices[0] : choices.find(candidate => candidate.start === step.line_start);
      if (!def) throw new Error('Yamori could not locate this function in the current source.');
      const start = def.start, end = def.end, owner = def.owner || undefined;
      const saved = entry.explanations?.[file];
      const cached = cachedWalkthrough(saved?.walkthroughs, symbol, owner, start, end, sourceHash, text);
      const full = stages.pseudocodeFor({ files: { [file]: record } }, entry.explanations, file, symbol, text);
      if (cached || full?.current && choices.length === 1) { void post('explained'); return; }
      if (!map.saveWalkthrough) throw new Error('This host cannot save the walkthrough.');
      const task = walkthroughTask(text, symbol, start, end);
      const profile = readProjectConfig(item.root).pseudocode;
      const preferred = task.effort === 'quick' && useQuickWalkthrough(profile) ? 'cheap' : 'main';
      progress('reading', 'Reading the selected function');
      const run = createRun(db, { trigger: 'system.describeStep' });
      const meta = { title: symbol, owner, startLine: start, endLine: end, sourceHash, blockHash: task.blockHash };
      const write = async (tier: string) => {
        const connection = await walkthroughConnection(tier, profile);
        if (signal.aborted) throw new Error('The map was closed.');
        let lastUpdate = 0;
        await acquire();
        try {
          if (signal.aborted) throw new Error('The map was closed.');
          progress('writing', 'Waiting for the model');
          const response = await map.requestStructured({ ...connection, prompt: task.prompt, schema: walkthroughSchema, signal, showPreview: false,
            onProgress: (update: any) => {
              if (update.stage !== 'write' || Date.now() - lastUpdate < 350) return;
              lastUpdate = Date.now();
              progress('writing', 'Writing the walkthrough', Math.round((update.characters || 0) / 7));
            } });
          run.log({ model: response.actualModel || connection.model, usage: response.usage, workflowId: part, stageId: stage,
            estimate: estimateTokens(task.prompt, connection.provider, connection.model) + 450, note: file + ' · ' + symbol });
          return response.raw;
        } finally { release(); }
      };
      const raw = await write(preferred);
      let walkthrough;
      try {
        walkthrough = parseWalkthrough(raw, meta);
        if (preferred === 'cheap') validateQuickWalkthrough(walkthrough, task.body);
      }
      catch (error) {
        if (preferred === 'main') throw error;
        progress('checking', 'Checking source links with the main model');
        walkthrough = parseWalkthrough(await write('main'), meta);
      }
      progress('checking', 'Saving the walkthrough');
      if (signal.aborted || engine.hash(await source()) !== sourceHash) throw new Error('The file changed while this was written. Try again for the current version.');
      await map.saveWalkthrough(entry, file, walkthrough, Date.now() - started);
      void post('explained');
    } catch (error: any) { void post('describe', { error: String(error?.message || error).slice(0, 300) }); }
    finally { running.delete(key); }
  }
  const useQuickWalkthrough = (profile: any) => profile?.speed === 'fast' || (
    profile?.speed !== 'main' && setting('fastModel', 'auto') !== 'off'
  );
  async function walkthroughConnection(tier: string, profile: any, inspect = false) {
    const base = map.walkthroughConnection || map.connection;
    if (!profile?.provider && profile?.speed !== 'fast') return base(tier, { inspect });
    const main = await (async () => {
      if (!profile.provider) return base('main', { inspect });
      const status = await engine.providerStatus(profile.provider, map.agentProviderPath?.(profile.provider) || '');
      if (!status.ready && !inspect) throw new Error('Sign in to the selected pseudocode provider, then try again.');
      return { provider: profile.provider, model: profile.model, cliPath: status.path || '' };
    })();
    const fast = tier === 'cheap' && await engine.fastModel(main.provider, main.cliPath, 'auto');
    return { ...main, ...fast };
  }

  function saveAgentSettings(item: any, save: any) {
    requireTrust('change agent settings');
    if (save?.scope === 'pseudocode') {
      const pseudocode = cleanPseudocodeSettings(save.value);
      if (!pseudocode) throw new Error('Choose a provider and enter a valid model ID.');
      writeProjectConfig(item.root, { pseudocode });
    } else throw new Error('This agent setting is unavailable.');
  }

  async function agentStatus(item: any, fresh: boolean) {
    const profile = readProjectConfig(item.root).pseudocode;
    const describeConnection = async () => {
      const main = await walkthroughConnection('main', profile, true).catch(() => undefined);
      if (!main?.provider) return undefined;
      const quick = useQuickWalkthrough(profile) ? await walkthroughConnection('cheap', profile, true).catch(() => undefined) : undefined;
      return { provider: main.provider, main: main.model || undefined, quick: quick?.model || undefined, fast: !!quick };
    };
    const clis: Record<string, string | undefined> = {};
    const [pseudocode, providers] = await Promise.all([
      describeConnection(),
      Promise.all(Object.entries(engine.PROVIDERS).map(async ([id, label]) => {
        const status = await engine.providerStatus(id, map.agentProviderPath?.(id) || '', { fresh }).catch(() => undefined);
        const state = !status ? 'unknown' : !status.installed ? 'missing' : status.signedIn === true ? 'ready'
          : status.signedIn === false ? 'signedOut' : 'unknown';
        if (status?.installed) clis[id] = status.path;
        return { id, label, state };
      })),
    ]);
    // The agents on this computer (agentwatch/inventory.ts): the footer's chips and their cards.
    let agents: any[] = [];
    try {
      agents = agentInventory({
        states: Object.fromEntries(providers.map(one => [one.id, one.state])) as any,
        reads: map.agentReads?.() ?? [],
        ai: pseudocode?.provider,
        clis,
      });
    } catch { /* The chips wait for the next ask. */ }
    // Yamori asks: how many functions must run a change before it is asked about (behaviour.ts).
    const asksMin = Number(dbFor(item, false)?.meta(MIN_KEY)) || BEHAVIOUR_LIMITS.functions;
    return { pseudocode, profile, providers, agents, asks: { min: asksMin }, editable: trusted() };
  }
  // The notes only preview files that were matched to a verified relationship in this map. A project's own
  // files whose names start with a dot can hold its secrets, so they are never read here; the one kind that
  // is prose for people is: a .changeset folder's Markdown at the top of the project.
  const insideProject = (file: unknown): file is string => typeof file === 'string' && file.length <= 520 &&
    !/[\\:\x00]/.test(file) && file.split('/').every(segment => segment && segment !== '.' && segment !== '..');
  const assetPath = (file: unknown): file is string => insideProject(file) &&
    file.replace(/^\.changeset\/(?=[^/]+\.md$)/, '').split('/').every(segment => !segment.startsWith('.') && !EXCLUDED_DIRS.includes(segment));
  // hidden: it is in the project, and kept out of sight on purpose. `shown`: which files it may be.
  class HiddenFile extends Error {}
  async function referenceAsset(root: string, file: string, shown: (file: unknown) => boolean = assetPath) {
    if (!insideProject(file)) throw new Error('That file is outside this map.');
    if (!shown(file)) throw new HiddenFile('That file is hidden from the map.');
    const [realRoot, realFile] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(path.join(root, file))]);
    const rel = path.relative(realRoot, realFile).split(path.sep).join('/');
    if (path.isAbsolute(rel) || !insideProject(rel) || !(await fs.promises.stat(realFile)).isFile())
      throw new Error('That file is outside this map.');
    if (!shown(rel)) throw new HiddenFile('That file is hidden from the map.');
    return realFile;
  }

  // What the page asks for as someone moves around the map, a feature's card included: these go before
  // anything read in the background.
  const CLICKS = new Set(['open', 'system', 'stage', 'steps', 'step', 'process', 'layers', 'source', 'valueFlow', 'aiCall', 'worktrees', 'worktreeChanges']);
  // Map requests read one layer at a time. Describe is an explicit write for one step.
  async function mapRequest(item: any, value: any) {
    const kind = String(value.type).slice(4), req = Number(value.req) || 0;
    const reply = (payload: any) => item.host && void item.host.postMessage({ type: 'map/' + kind, req, ...payload });
    try {
      if (kind === 'agents') {
        let saved: string | undefined, saveError: string | undefined;
        if (value.save) {
          try { saveAgentSettings(item, value.save); saved = value.save.scope; }
          catch (error: any) { saveError = error.code ? 'Couldn’t write agent settings. Check the Yamori user folder and try again.' : error.message; }
        }
        // Yamori history: delete it on request (the person's click), and say how much there is.
        let historyError: string | undefined;
        if (value.deleteHistory === true && history) {
          try { await history.remove(item.entry); } catch (error: any) { historyError = 'Couldn’t delete the history: ' + error.message; }
        }
        // Connect one agent (its card's Connect, after the page said which files change): Yamori's
        // tools and hooks in its own settings, the host's way (VS Code's launcher, or the CLI's).
        let connected: { agent: string; lines: string[] } | undefined;
        const agent = INVENTORY.find(one => one.id === value.connect);
        if (agent) {
          try {
            requireTrust('connect an agent');
            if (!map.connectAgent) throw new Error(`run yamori mcp install ${agent.id} in a terminal`);
            connected = { agent: agent.id, lines: await map.connectAgent(agent.id) };
          } catch (error: any) { saveError = `Couldn’t connect ${agent.name}: ${String(error?.message ?? error).split('\n')[0]}`; }
        }
        const kept = history ? await Promise.resolve(history.usage(item.entry)).catch(() => undefined) : undefined;
        reply({ ...await agentStatus(item, value.fresh === true || !!connected), saved, saveError, ...(connected ? { connected } : {}), ...(kept ? { history: kept } : {}), ...(historyError ? { saveError: historyError } : {}) });
        return;
      }
      const db = dbFor(item, false), graph = item.entry.graph || { files: {} };
      if (!db) { reply({ part: undefined, parts: [], stages: [], rev: 0 }); return; }
      const part = typeof value.part === 'string' && db.workflow(value.part) ? value.part : item.workflowId;
      const linksFor = async (id: any) => { await callLinks(item, id).catch(() => {}); return item.callLinks?.[id] || {}; };
      switch (kind) {
        case 'open': {
          item.workflowId = part || undefined; item.open = typeof value.stage === 'string' && part && db.stage(part, value.stage) ? value.stage : undefined;
          if (item.workflowId) db.setMeta('last_workflow', item.workflowId);
          noteSelection(item);
          reply({ ...systemReply(db, graph, item, item.workflowId), location: { part: item.workflowId, stage: item.open, step: Number.isInteger(value.step) ? value.step : undefined, mode: value.mode } });
          return;
        }
        case 'system': reply(systemReply(db, graph, item, part)); if (part) warmLinks(item, part); return;
        case 'stage': {
          const stage = String(value.stage || '');
          const payload = part && mapApi.stagePayload(db, graph, item.entry.explanations, part, stage, safeNotes(item, part, stage));
          reply(payload || { part, stage, missing: true, rev: db.rev() }); return;
        }
        case 'step': {
          const stage = String(value.stage || ''), position = Number(value.position);
          const read = (file: string) => textOf(item, file);
          // `ahead`: a feature's card opened, and the page fetches the steps it lists before a click asks for one.
          if (value.ahead === true) await turn();
          const answer = async (links: any) => {
            const payload = part && mapApi.stepPayload(db, graph, item.entry.explanations, part, stage, position, links, read);
            const logic = bins() && payload ? await stepLogic(item, payload, links, read) : undefined;
            const references = bins() && payload ? [...new Set(mapApi.functionReferences(graph, payload, links).map(ref => ref.name))] : undefined;
            reply(payload ? { ...payload, ...(logic ? { logic } : {}), ...(references ? { references } : {}) } : { part, stage, position, missing: true, rev: db.rev() });
          };
          // What the part's steps call is read from all its files: after an edit in any of them that takes
          // a while. A click gets the step with the calls last read, and a second answer once they are read again.
          const reading = part ? callLinks(item, part).catch(() => {}) : undefined;
          const known = item.callLinks?.[part];
          if (value.ahead === true || known?.signature === item.callLinksWanted?.[part]) { await reading; await answer(item.callLinks?.[part] || {}); return; }
          await answer(known || {});
          void reading?.then(() => { if (!item.closed && item.callLinks?.[part] && item.callLinks[part] !== known) return answer(item.callLinks[part]); }).catch(() => {});
          return;
        }
        case 'describeStep':
          if (bins()) await describeWalkthrough(item, value);
          return;
        case 'valueFlow': {
          const step = bins() && part && db.steps(part, String(value.stage || '')).find((row: any) => row.position === Number(value.position));
          if (!step || !step.line_start) { reply({ status: 'unsupported' }); return; }
          const flow: ValueFlow = item.valueFlow ||= new ValueFlow(item.indexer ||= new project.Indexer());
          const textOf = (file: string) => map.readSource(item.entry, file);
          reply(await flow.ask(graph, { file: step.file, symbol: step.symbol, line: step.line_start }, textOf, {
            ...(typeof value.target === 'string' ? { target: value.target.slice(0, 2048) } : {}),
            ...(typeof value.evidence === 'string' ? { evidence: value.evidence.slice(0, 2048) } : {}),
            ...(Number.isSafeInteger(value.start) ? { start: value.start } : {}),
            ...(Number.isSafeInteger(value.end) ? { end: value.end } : {}),
            full: value.full === true,
          }));
          return;
        }
        case 'connectionReferences':
        case 'connections': {
          const step = bins() && part && db.steps(part, String(value.stage || '')).find((row: any) => row.position === Number(value.position));
          if (!step?.line_start || db.readOnly) { reply({ status: 'unavailable' }); return; }
          const connections: Connections = item.connections ||= new Connections(db.db, item.indexer ||= new project.Indexer());
          const textOf = (file: string) => (map.readConnectionsSource || map.readSource)(item.entry, file);
          const end = step.line_end || definitions(graph, step.file).find(def => def.name === step.symbol && def.start === step.line_start)?.end || step.line_start;
          const related = await connections.forStep(graph, { file: step.file, symbol: step.symbol, line: step.line_start, end }, textOf,
            typeof value.name === 'string' ? value.name.slice(0, 160) : '');
          if (kind === 'connectionReferences') {
            const edge = related.find(link => link.id === value.edge && link.kind !== 'import');
            if (!edge) { reply({ status: 'changed' }); return; }
            const links = await linksFor(part);
            await connections.describeCalls(graph, [edge], textOf);
            type MappedAsset = { pattern: string; where?: string; examples?: string[]; reads?: string[]; at?: { file: string; line: number }[] };
            const records: MappedAsset[] = Array.isArray(links.data) ? links.data : [];
            const asset = (file: string, access: 'read' | 'write') => ({ file, access });
            const fileRefs = (rows: MappedAsset[], access: 'read' | 'write') =>
              [...new Map(rows.flatMap(row => (row.examples || []).filter(assetPath)
                .map((file: string) => [file, asset(file, access)] as const))).values()].slice(0, 4);
            let inputs: { name: string; binding: { file: string; line: number; end: number }; origins: { file: string; symbol: string; line: number; returnSites: { file: string; line: number; end: number }[] }[]; complete: boolean }[] = [];
            if ((edge.kind === 'call' || edge.kind === 'caller') && edge.callName) {
              const site = edge.sites[edge.kind === 'call' ? 0 : 1];
              const def = site && definitions(graph, site.file).find(def => def.name === site.symbol && def.start <= site.line && def.end >= site.line);
              if (site && def) {
                const flow: ValueFlow = item.valueFlow ||= new ValueFlow(item.indexer ||= new project.Indexer());
                inputs = await flow.noteReferences(graph, { entry: { file: site.file, symbol: def.name, line: def.start }, name: edge.callName, line: site.line }, textOf,
                  async (entry) => {
                    const links = await connections.forStep(graph, { ...entry, end: entry.line }, textOf);
                    return links.flatMap(link => {
                      const caller = link.kind === 'caller' && link.sites[1];
                      const def = caller && definitions(graph, caller.file).find(def => def.name === caller.symbol && def.start <= caller.line && def.end >= caller.line);
                      return caller && def && link.callName ? [{ entry: { file: caller.file, symbol: def.name, line: def.start }, name: link.callName, line: caller.line }] : [];
                    });
                  });
              }
            }
            const values = inputs.map(input => {
              const fromReturn = (row: MappedAsset) => input.origins.some(origin =>
                row.reads?.includes(origin.file + '#' + origin.symbol) &&
                row.at?.some(access => origin.returnSites.some(site => site.file === access.file && site.line <= access.line && site.end >= access.line)));
              const assets = fileRefs(records.filter(fromReturn), 'read');
              const origins = input.origins.map(({ file, symbol, line }) => ({ file, symbol, line }));
              return { ...input, origins, assets };
            });
            const direct = edge.work?.files || (edge.sharedFile ? [{ path: edge.sharedFile.path, access: edge.sharedFile.first }] : []);
            const files = [...new Map(direct.flatMap(({ path: file, access }) => {
              const mapped = fileRefs(records.filter(row => row.pattern === file || row.where === file), access);
              return [...mapped, ...(assetPath(file) ? [asset(file, access)] : [])];
            }).map(ref => [ref.file, ref])).values()].slice(0, 6);
            const candidates = [...new Set([...files, ...values.flatMap(input => input.assets)].map(ref => ref.file))];
            const available = new Set((await Promise.all(candidates.map(file => referenceAsset(item.root, file).then(() => file, () => undefined))))
              .filter((file): file is string => !!file));
            const verified = (refs: typeof files) => refs.filter(ref => available.has(ref.file));
            item.noteAssets ||= new Map();
            if (item.noteAssets.size >= 24) item.noteAssets.delete(item.noteAssets.keys().next().value);
            item.noteAssets.set(part + '|' + edge.id, available);
            reply({ status: 'found', values: values.map(input => ({ ...input, assets: verified(input.assets) })), files: verified(files) });
            return;
          }
          if (typeof value.edge === 'string') {
            const edge = related.find(link => link.id === value.edge);
            if (edge) await connections.describeCalls(graph, [edge], textOf);
            const source = edge && await connections.evidence(edge, graph, textOf);
            reply(source ? { status: 'found', source } : { status: 'changed' });
          } else {
            await connections.describeCalls(graph, related, textOf);
            reply({ status: 'found', related });
          }
          return;
        }
        case 'connectionAsset': {
          const file = value.file;
          if (!item.noteAssets?.get(part + '|' + value.edge)?.has(file) || !assetPath(file)) { reply({ status: 'missing' }); return; }
          const real = await referenceAsset(item.root, file);
          if (value.open === true) {
            if (!map.openReferenceAsset) { reply({ status: 'unavailable' }); return; }
            await map.openReferenceAsset(item.entry, file, real);
            reply({ status: 'opened' });
            return;
          }
          if (!/\.(?:md|mdx|markdown|txt|json|jsonl|csv|tsv|yaml|yml|toml|xml|rst)$/i.test(file)) {
            reply({ status: 'found', file });
            return;
          }
          const handle = await fs.promises.open(real, 'r');
          try {
            const bytes = Buffer.alloc(8193);
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
            const text = bytes.toString('utf8', 0, Math.min(bytesRead, 8192));
            const lines = text.split(/\r?\n/);
            reply({ status: 'found', file, text: lines.slice(0, 34).join('\n'), truncated: bytesRead > 8192 || lines.length > 34 });
          } finally { await handle.close(); }
          return;
        }
        case 'source':
        case 'sourceEditor': {
          const step = bins() && part && db.steps(part, String(value.stage || '')).find((row: any) => row.position === Number(value.position));
          if (!step || !graph.files[step.file]) { reply({ status: 'missing' }); return; }
          try {
            const contents = await map.readSource(item.entry, step.file);
            const text = contents.startsWith('# Yamori notebook code view (source cells only)')
              ? contents : project.sourceView(step.file, contents).text;
            const source = mapApi.sourcePayload(graph, item.entry.explanations, step, text, value);
            if (kind === 'sourceEditor' && source.status === 'found') {
              await map.reveal(item.entry, source.file, source.line, { endLine: source.end, preserveFocus: false });
              reply({ status: 'opened' });
            } else reply(source);
          } catch (error: any) {
            reply({ status: 'unavailable', ...(kind === 'sourceEditor' ? { error: String(error?.message || error).slice(0, 260) } : {}) });
          }
          return;
        }
        // A commit's behaviour changes in a few casual sentences (behaviour-words.ts): the map's quick
        // model, only in a trusted folder, once per commit (cached), one at a time per question.
        case 'asksWords': {
          const row = asksStore(item)?.get(Number(value.id));
          const behaviour = row?.detail?.behaviour;
          if (!row || !behaviour) { reply({ status: 'missing', id: Number(value.id) }); return; }
          const cached = new WordsStore(item.root).get(wordsKey(behaviour, row.detail?.origin));
          if (cached) { reply({ status: 'written', id: row.id, words: cached }); return; }
          if (!trusted()) { reply({ status: 'untrusted', id: row.id }); return; }
          item.wordsRuns ||= new Map();
          const run = item.wordsRuns.get(row.id) || behaviourWords({ root: item.root, behaviour, ...(row.detail?.origin ? { origin: row.detail.origin } : {}), ask: cheapAskFor(item, { word: 'Drafting', label: 'Words for Yamori asks', places: placeOf(row.place?.part, row.place?.stage) }) }).finally(() => item.wordsRuns.delete(row.id));
          item.wordsRuns.set(row.id, run);
          const words = await run;
          reply(words ? { status: 'written', id: row.id, words } : { status: 'failed', id: row.id });
          if (words) post(item);
          return;
        }
        // What a worktree changes in how the program behaves, step by step (worktree-changes.ts):
        // the facts with no model, and the words already written for them.
        case 'worktreeChanges': {
          const name = String(value.name || '').slice(0, 300);
          const made = bins() && name ? await worktreeChangesFor(item, db, graph, name).catch(() => undefined) : undefined;
          // Not read yet (the project's own code still is, after a start), or no such feature.
          if (!made) { reply({ status: bins() && name && await worktreeNamed(item.root, name).catch(() => undefined) ? 'later' : 'missing', name }); return; }
          // Not worded as it is now: what was last said of that step, until it is.
          const { words, last, missing } = new ChangeWordsStore(item.root).read(made.steps, made.name), said = { ...last, ...words };
          reply({ status: 'read', name, changes: made.rows, ...(Object.keys(said).length || !missing.length ? { words: said } : {}), writes: missing.length ? (trusted() ? 'asked' : 'untrusted') : 'done', account: accountOf(item, made), story: storyOf(item, db, made, said) });
          return;
        }
        // Each part it changes, told as before, after and how it runs (worktree-story.ts): the map's quick model,
        // only in a trusted folder, once per set of changes and once the steps have their words.
        case 'worktreeStory': {
          const name = String(value.name || '').slice(0, 300);
          const made = bins() && name ? await worktreeChangesFor(item, db, graph, name).catch(() => undefined) : undefined;
          if (!made) { reply({ status: 'missing', name }); return; }
          const { words, last } = new ChangeWordsStore(item.root).read(made.steps, made.name), said = { ...last, ...words };
          if (storyOf(item, db, made, said).writes === 'asked') {
            const facts = storyFacts(item, db, made, said), key = storyKey(facts);
            item.worktreeStoryRuns ||= new Map();
            const run = item.worktreeStoryRuns.get(key) || writeStory({ root: item.root, name: made.name, facts, ask: cheapAskFor(item, { word: 'Reading', label: made.name }) }).finally(() => item.worktreeStoryRuns.delete(key));
            item.worktreeStoryRuns.set(key, run);
            if (!(await run)) { reply({ status: 'failed', name, story: { ...storyOf(item, db, made, said), writes: 'failed' } }); return; }
          }
          reply({ status: 'written', name, story: storyOf(item, db, made, said) });
          return;
        }
        // One casual line for each part, for its box (part-lines.ts): the quick model, in a trusted folder.
        case 'partLines': {
          const parts = linePartsOf(db);
          if (!trusted() || !parts.length) { reply({ status: 'untrusted' }); return; }
          const run = item.partLinesRun ||= partLines({ root: item.root, parts, ask: cheapAskFor(item, { word: 'Reading', label: 'the map' }) }).finally(() => { item.partLinesRun = undefined; });
          reply({ status: 'written', lines: await run });
          return;
        }
        // Where these features meet, though they changed different files and git can merge them, and
        // whether that is bad (worktree-meets.ts): from the code, no model. The page is told to ask
        // again (map/worktreeMeetsChanged) when a save, a commit or a merge changes what it is read from.
        case 'worktreeMeets': {
          const names = (Array.isArray(value.names) ? value.names : []).filter((name: any) => typeof name === 'string').map((name: string) => name.slice(0, 300));
          if (!bins() || names.length < 2) { reply({ status: 'missing', pairs: [] }); return; }
          const desk: MeetsDesk = item.meetsDesk ||= new MeetsDesk({
            root: item.root, indexer: () => item.indexer ||= new project.Indexer(), view: (file, text) => project.sourceView(file, text).text, watcher, trusted, managers: orcaManagers(),
            changed: () => { if (!item.closed) void item.host?.postMessage({ type: 'map/worktreeMeetsChanged', req: 0 }); },
          });
          const told = await desk.look(db, names, (some) => reply({ status: 'reading', ...some }));
          reply(value.tag === told.tag ? { status: 'read', tag: told.tag, same: true } : { status: 'read', ...told });
          return;
        }
        // The agents open in Orca, for the person to choose whom to send something from the map; and the send
        // (send-desk.ts). About one feature, or two of them and what the gecko says of them, by its first
        // words. The words are the person's; which files to look at is added in core.
        // `reply`: typed in the feature's Chat tab, so it goes as it is.
        case 'worktreeAgents':
        case 'worktreeSend': {
          const names = (Array.isArray(value.names) ? value.names : []).filter((name: any) => typeof name === 'string').slice(0, 2).map((name: string) => name.slice(0, 300));
          const meeting = typeof value.first === 'string' && value.first ? value.first : undefined;
          const about = !bins() || !names.length ? undefined
            : meeting ? (item.meetsDesk as MeetsDesk | undefined)?.about(db, names, meeting)
            : { features: (await listWorktrees(item.root)).filter(one => names.includes(one.name)).sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name)).map(({ name, path: folder }) => ({ name, path: folder })) };
          if (!about?.features.length) { reply({ status: 'missing' }); return; }
          const desk: SendDesk = item.sendDesk ||= new SendDesk({ agents: () => openAgents(), tell: orcaManagers().tell, trusted });
          reply(kind === 'worktreeSend' ? await desk.send(about, String(value.note || ''), String(value.agent || '').slice(0, 100), typeof value.reply === 'string' ? value.reply.slice(0, 60) : undefined) : await desk.list(about));
          return;
        }
        // How the feature changes the system, as a whole (worktree-account.ts): the map's quick model,
        // only in a trusted folder, once per set of changes.
        case 'worktreeAccount': {
          const name = String(value.name || '').slice(0, 300);
          const made = bins() && name ? await worktreeChangesFor(item, db, graph, name).catch(() => undefined) : undefined;
          if (!made) { reply({ status: 'missing', name }); return; }
          if (accountOf(item, made).writes === 'asked') {
            item.worktreeAccountRuns ||= new Map();
            const run = item.worktreeAccountRuns.get(made.key) || writeAccount({ root: item.root, name: made.name, facts: made.facts, ask: cheapAskFor(item, { word: 'Reading', label: made.name }) }).finally(() => item.worktreeAccountRuns.delete(made.key));
            item.worktreeAccountRuns.set(made.key, run);
            if (!(await run)) { reply({ status: 'failed', name, account: { ...accountOf(item, made), writes: 'failed' } }); return; }
          }
          reply({ status: 'written', name, account: accountOf(item, made) });
          return;
        }
        // Their words: the map's quick model, only in a trusted folder, once per set of changes.
        case 'worktreeWords': {
          const name = String(value.name || '').slice(0, 300);
          const made = bins() && name ? await worktreeChangesFor(item, db, graph, name).catch(() => undefined) : undefined;
          if (!made) { reply({ status: 'missing', name }); return; }
          const known = new ChangeWordsStore(item.root).read(made.steps, made.name);
          if (!known.missing.length) { reply({ status: 'written', name, words: known.words }); return; }
          if (!trusted()) { reply({ status: 'untrusted', name }); return; }
          item.worktreeWordsRuns ||= new Map();
          const key = changesKey(made.steps);
          let run = item.worktreeWordsRuns.get(key);
          if (!run) {
            run = { tell: new Set() };
            item.worktreeWordsRuns.set(key, run);
            // No place: a box being worded would look like one an agent is working in.
            run.done = changeWords({ root: item.root, name: made.name, changes: made.steps, ask: cheapAskFor(item, { word: 'Reading', label: made.name }), onWords: (words: any) => { for (const tell of run.tell) tell(words); } }).finally(() => item.worktreeWordsRuns.delete(key));
          }
          // A feature with many steps is worded a few at a time: each lot is shown as it comes.
          const tell = (words: any) => reply({ status: 'writing', name, words: { ...known.last, ...words } });
          run.tell.add(tell);
          const words = await run.done;
          reply(words ? { status: 'written', name, words: { ...known.last, ...words } } : { status: 'failed', name });
          return;
        }
        // The plan a worktree's agent wrote in its plan mode, as steps on the map (project/plan-steps.ts):
        // which files it says it will change and where they are. The page hands over the plan's text
        // (it comes from the agent's log); the list is the quick model's, once per plan, in a trusted folder.
        case 'worktreePlan': {
          const name = String(value.name || '').slice(0, 300), text = String(value.text || '').trim().slice(0, 12_000);
          if (!bins() || !name || !text || !graph?.files) { reply({ status: 'missing', name }); return; }
          const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
          const known = !!new PlanStepsStore(item.root).get(hash);
          if (!known && !trusted()) { reply({ status: 'untrusted', name, hash }); return; }
          item.planRuns ||= new Map();
          const run = item.planRuns.get(hash) || readPlanSteps({ root: item.root, hash, plan: text, graph, ...(known ? {} : { ask: cheapAskFor(item, { word: 'Reading', label: 'The plan of ' + name }) }) }).finally(() => item.planRuns.delete(hash));
          item.planRuns.set(hash, run);
          const placed = await run.catch(() => undefined);
          if (!placed) { reply({ status: 'failed', name, hash }); return; }
          const rows = db.workflows().flatMap((workflow: any) => db.steps(workflow.id).map((step: any) => ({ ...step, part: workflow.id })));
          reply({
            status: 'read', name, hash, unplaced: placed.unplaced.slice(0, 12),
            steps: placed.steps.filter((step: any) => step.status !== 'skipped').slice(0, 30).map((step: any) => {
              // The step of the map its lines are in, else the stage its file's steps share.
              const inFile = rows.filter((row: any) => row.file === step.file);
              const at = inFile.find((row: any) => step.startLine && row.line_start <= (step.endLine || step.startLine) && row.line_end >= step.startLine);
              const home = at || (new Set(inFile.map((row: any) => row.part + '/' + row.stage_id)).size === 1 ? inFile[0] : undefined);
              return {
                file: step.file, title: step.title, ...(step.newFile ? { newFile: true } : {}),
                ...(home ? { part: home.part, stage: home.stage_id, partName: db.workflow(home.part)?.name || home.part, stageName: db.stage(home.part, home.stage_id)?.name || home.stage_id } : {}),
                ...(at ? { symbol: at.symbol } : {}),
              };
            }),
          });
          return;
        }
        // Where a step sits in the program, read from the calls (where.ts, no model): what starts it, the
        // ways down to it, who calls it and where its result goes.
        case 'where': {
          const step = bins() && part && db.steps(part, String(value.stage || '')).find((row: any) => row.position === Number(value.position));
          if (!step || !graph.files[step.file]) { reply({ status: 'missing' }); return; }
          const def = stages.defFor(graph, step.file, step.symbol);
          const { where } = await surroundings(item, db, graph, step, Number(def?.start || def?.line || step.line_start));
          reply(where ? { status: 'found', file: step.file, symbol: step.symbol, where } : { status: 'missing' });
          return;
        }
        // A step's pseudocode in short, for a person who does not read code: what it decides, asks,
        // stops on, repeats, gives back or saves (plain-pseudocode.ts), from its own lines.
        case 'plain': {
          const step = bins() && part && db.steps(part, String(value.stage || '')).find((row: any) => row.position === Number(value.position));
          if (!step || !graph.files[step.file]) { reply({ status: 'missing' }); return; }
          const def = stages.defFor(graph, step.file, step.symbol);
          const start = Number(def?.start || def?.line || step.line_start), end = Number(def?.end || step.line_end);
          // How far along it is, for the page while it waits: reading around it, asking, thinking, and
          // each line as soon as the model has written it.
          let shown = -1, phase = '';
          const progress = (next: string, lines?: any[]) => {
            if (next === phase && (lines?.length ?? -1) === shown) return;
            phase = next; shown = lines?.length ?? shown;
            void item.host?.postMessage({ type: 'map/plainProgress', req, phase: next, ...(lines ? { lines } : {}) });
          };
          progress('context');
          let text: string;
          try { text = project.sourceView(step.file, await map.readSource(item.entry, step.file)).text; } catch { reply({ status: 'missing' }); return; }
          // What the map knows around it, so the lines can say what things are and why it is there: where
          // it sits (what starts it, the ways down to it, where its result goes), who calls it and the lines
          // where they do, what it calls, each with what it does (the map's words, else its docstring).
          const around = await surroundings(item, db, graph, step, start);
          const { home, all, callsOf, does, linesOf, where } = around;
          const callers = await Promise.all((where?.callers || []).map(async (caller, index) => {
            const code = index < 3 ? (await linesOf(caller.file)).slice(Math.max(caller.line - 1, caller.at - 3), caller.at).join('\n') : '';
            return { name: caller.symbol, does: caller.does, ...(code.trim() ? { code } : {}) };
          }));
          // The project's own types it is given (in its signature), as defined.
          const signature = text.split('\n').slice(start - 1, Math.min(end, start + 3)).join(' ');
          const typeDefs = Object.entries(graph.files || {}).flatMap(([file, record]: [string, any]) => (record?.defs || []).filter((def: any) => def.kind === 'class' && def.name && new RegExp(`[:(,\\[|]\\s*${def.name.replace(/[$]/g, '\\$&')}\\b`).test(signature)).map((def: any) => ({ file, def })));
          // A name defined in several places: the definition nearest the step's file (most folders shared).
          const near = (file: string) => file.split('/').findIndex((part, index) => part !== step.file.split('/')[index]);
          const nearest = [...new Map(typeDefs.sort((a, b) => (near(b.file) < 0 ? 99 : near(b.file)) - (near(a.file) < 0 ? 99 : near(a.file))).map(one => [one.def.name, one])).values()];
          const types = (await Promise.all(nearest.slice(0, 3).map(async ({ file, def }) => (await linesOf(file)).slice((def.start ?? def.line) - 1, Math.min(def.end ?? def.line, (def.start ?? def.line) + 13)).join('\n')))).filter(Boolean);
          const calls = home ? callsOf(home.key).filter((call: any) => !call.inner).map((call: any) => all.get(call.key)).filter(Boolean).map((fn: any) => ({ name: fn.symbol, does: does(fn) })) : [];
          const sits = where ? whereWords(where, step.symbol) : { paths: [], feeds: [] };
          const workflowName = db.workflows().find((one: any) => one.id === part)?.name, stageName = db.stages(part).find((one: any) => one.id === step.stage_id)?.name;
          const context = { where: [workflowName, stageName].filter(Boolean).join(' › '), callers, calls, types, paths: sits.paths, feeds: sits.feeds };
          const input = { symbol: step.symbol, ...(step.what ? { what: step.what } : {}), text, start, end, context };
          const ask = async (prompt: string, schema: any) => (await (await request('cheap')).request({ prompt, schema, partial: true, onProgress: (update: any) => {
            if (update.stage === 'think') progress('think');
            else if (update.stage === 'write') progress('write', update.text ? partialPlain(update.text, start, end) : undefined);
            else if (update.stage === 'start') progress('ask');
          } })).raw;
          const lines = await plainPseudocode({ root: item.root, input, ...(trusted() ? { ask } : {}) });
          // The function's code with it: a line's code opens under it with no second request.
          const code = { start, language: graph.files[step.file]?.language, lines: text.split('\n').slice(start - 1, Math.min(end, start + 259)) };
          reply({ file: step.file, symbol: step.symbol, code, ...(lines ? { status: 'written', lines } : { status: trusted() ? 'failed' : 'untrusted' }) });
          return;
        }
        case 'symbol': {
          const name = typeof value.name === 'string' ? value.name.slice(0, 161) : '';
          const stage = String(value.stage || ''), position = Number(value.position);
          const step = part && db.steps(part, stage).find((row: any) => row.position === position);
          if (!step) { reply({ name, status: 'unresolved' }); return; }
          const def = stages.defFor(graph, step.file, step.symbol);
          const primary = { part, file: step.file, symbol: step.symbol, range: [def?.start || def?.line || step.line_start] };
          reply(await mapApi.functionPayload(db, graph, item.entry.explanations, primary, name, await linksFor(part), file => map.readSource(item.entry, file)));
          return;
        }
        case 'expand':
          if (!value.on) { reply({ part, on: false, rev: db.rev() }); return; }
          reply({ ...mapApi.expandPayload(db, graph, item.entry.notes, part, await linksFor(part)), on: true, layouts: layoutsFor(item) }); return;
        case 'pathHighlights': {
          const stage = typeof value.stage === 'string' ? value.stage : '';
          const rev = db.rev();
          const respond = (result: any) => reply({ part, stage, rev, ...result });
          try {
            requireTrust('summarize decisions');
            if (!part || (stage && !db.stage(part, stage)) || value.rev !== rev) throw new Error('The map changed. Open this stage again.');
            const paths = inputPaths(graph, db.steps(part), db.workflow(part)?.folder);
            if (value.stamp && value.stamp !== engine.hash(JSON.stringify(paths))) throw new Error('The indexed paths changed. Reopen the map to load them.');
            const understood = new Set(learningTrail(db).visits.filter(v => v.part === part && v.understood)
              .map(v => JSON.stringify([v.stage, v.file, v.symbol])));
            const { choices, signature } = highlightBrief(paths, stage, understood);
            const cacheKey = 'pathHighlights:' + JSON.stringify([part, stage]);
            // Written by the map's AI CLI (its quick model): one answer per version of these paths.
            const profile = 'cli';
            let cached;
            try { cached = JSON.parse(db.meta(cacheKey) || 'null'); } catch { /* Recreate an unreadable cache. */ }
            if (cached?.signature === signature && cached.profile === profile) { respond(cached.result); return; }
            if (!choices.length) { respond({ picks: [], reviewed: 0 }); return; }
            if (item.highlightWork) throw new Error('Yamori is summarizing another view. Try again in a moment.');
            const work = item.highlightWork = new AbortController();
            try {
              const reviewed = choices.slice(0, 12);
              const task = highlightTask(reviewed);
              // One wording call at a time with the others (serial.ts); Yamori's gecko works on the stage.
              const raw = await cheapAskFor(item, { word: 'Reading', label: 'Picking out the decisions here', places: stage ? [{ part, stage, position: -1, symbol: '' }] : [] })(`${task.system}\n\n${task.user}`, task.schema);
              const picks = task.accept(JSON.parse(raw));
              if (work.signal.aborted || db.rev() !== rev || item.entry.graph !== graph) throw new Error('The map changed during the summary. Try again.');
              const result = { picks, reviewed: reviewed.length };
              if (!db.readOnly) db.setMeta(cacheKey, JSON.stringify({ signature, profile, result }));
              respond(result);
            } finally { item.highlightWork = undefined; }
          } catch (error: any) { respond({ error: error.message || 'Could not summarize this view.' }); }
          return;
        }
        case 'inputPaths': {
          const paths = part ? inputPaths(graph, db.steps(part), db.workflow(part)?.folder) : [];
          reply({ part, rev: db.rev(), stamp: engine.hash(JSON.stringify(paths)), paths });
          return;
        }
        case 'steps': reply(mapApi.stepsPayload(db, graph, item.entry.explanations, part)); return;
        // The part's call links (for the path of a search hit or a selected step on the canvas).
        case 'calls': reply({ part, rev: db.rev(), calls: (await linksFor(part)).links || {} }); return;
        // The files and documents the part reads and writes (input and output assets).
        case 'assets': {
          const own = (await linksFor(part)).data || [];
          // Plus the files wiring found it naming: prompts, style files, config, data handed over.
          const wired = mapApi.wiringAssets(await wiringFor(item, db, graph), db.steps(part), part, own, graph);
          reply({ part, rev: db.rev(), assets: [...own, ...wired] });
          return;
        }
        // What happens for a search, as a path across parts with its AI calls and files (flow.ts).
        // A search's path across parts (flow.ts, no model), with an account written before; the
        // saved processes it matches; or one saved process drawn as a path (process: its id).
        case 'flow': {
          const q = String(value.q || '').trim().slice(0, 200);
          const focus = typeof value.focusPart === 'string' && typeof value.focusStage === 'string' ? { part: value.focusPart, stage: value.focusStage } : undefined;
          const wiring = await wiringFor(item, db, graph);
          const processes = processesFor(item, db, wiring);
          const along = (saved: Process) => flowAlong(saved.stops, { db, wiring, q, process: { id: saved.id, name: saved.name }, story: saved.story });
          if (typeof value.process === 'string') {
            const saved = processes.find(process => process.id === value.process);
            const flow = saved ? along(saved) : undefined;
            reply({ q, rev: db.rev(), ...(flow ? { flow } : {}) });
            return;
          }
          const flow = q.trim() ? flowFor(q, { db, wiring, ...(focus ? { focus } : {}) }) : undefined;
          if (flow) { const story = cachedStory(item.root, flow); if (story) flow.story = story; }
          const matched = (q.trim() ? matchProcesses(q, processes) : []).flatMap(({ process }) => {
            const drawn = along(process);
            return drawn ? [{ id: process.id, name: process.name, story: process.story, stops: drawn.hops.length, ai: drawn.ai }] : [];
          });
          reply({ q, rev: db.rev(), ...(flow ? { flow } : {}), ...(matched.length ? { processes: matched } : {}) });
          return;
        }
        // A path's short account in plain words, by the cheap model (processes.ts): asked when a
        // person opens the path, only in a trusted folder; the same stops are never asked twice.
        case 'flowStory': {
          const q = String(value.q || '').trim().slice(0, 200);
          const focus = typeof value.focusPart === 'string' && typeof value.focusStage === 'string' ? { part: value.focusPart, stage: value.focusStage } : undefined;
          const flow = q.trim() ? flowFor(q, { db, wiring: await wiringFor(item, db, graph), ...(focus ? { focus } : {}) }) : undefined;
          if (!flow) { reply({ q, status: 'none' }); return; }
          const story = await pathStory({ root: item.root, flow, ...(trusted() ? { ask: cheapAskFor(item, { word: 'Drafting', label: 'The path in plain words', places: placeOf(flow.hops[0]?.part, flow.hops[0]?.stage) }) } : {}) });
          reply({ q, ...(story ? { status: 'written', story } : { status: trusted() ? 'failed' : 'untrusted' }) });
          return;
        }
        // Every AI call and ML model, by part and stage (ai-index.ts, no model): the "AI & models"
        // panel, the marks on the bins and the search's AI group.
        case 'models': {
          const wiring = await wiringFor(item, db, graph);
          reply(unlessHeld(value, { rev: db.rev(), ...aiIndex(db, wiring) }));
          return;
        }
        // Where logic sits (logic-index.ts, no model): AI calls, ML models and decisions for each
        // part, stage and step, with what their functions reach.
        case 'logic': {
          const wiring = await wiringFor(item, db, graph);
          reply(unlessHeld(value, { rev: db.rev(), ...logicIndex(db, wiring) }));
          return;
        }
        // One step's marks line by line, and the logic behind each function it calls.
        case 'logicFor': {
          const wiring = await wiringFor(item, db, graph);
          const line = Number(value.line);
          reply({ rev: db.rev(), file: String(value.file || ''), symbol: String(value.symbol || ''), ...logicFor(wiring, String(value.file || ''), String(value.symbol || ''), Number.isFinite(line) && line > 0 ? line : undefined) });
          return;
        }
        // A whole process (process.ts, no model): what starts it, then each read, rule, AI call
        // with what it is told, ML model, call into more and write, in the order of the code.
        case 'process': {
          if (value.ahead === true) await turn();
          const found = await processOf(item, db, graph, value);
          const story = found ? cachedProcessStory(item.root, found) : undefined;
          reply({ rev: db.rev(), ...(found ? { process: found, ...(story ? { story } : {}) } : { missing: true }) });
          return;
        }
        // A process told in a few sentences, and plain words for its unnamed functions, by the
        // cheap model (process-story.ts): asked once per outline, only in a trusted folder.
        case 'processStory': {
          const found = await processOf(item, db, graph, value);
          if (!found || found.size < 3) { reply({ status: 'none' }); return; }
          const story = await processStory({ root: item.root, process: found, ...(trusted() ? { ask: cheapAskFor(item, { word: 'Drafting', label: 'How it works, in plain words', places: placeOf(found.part, found.stage) }) } : {}) });
          reply(story ? { status: 'written', story } : { status: trusted() ? 'failed' : 'untrusted' });
          return;
        }
        // One AI call's card (ai-cards.ts, no model): what it is told as text, who calls it, the
        // files pasted in, the newest prompt its program saved. Read from the files now.
        case 'aiCall': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph);
          const files = () => { if (!item.wiringFiles || Date.now() - item.wiringFiles.at > 5000) item.wiringFiles = { at: Date.now(), files: listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) }; return item.wiringFiles.files; };
          const card = aiCallCard({ db, wiring, id, readText: (file: string) => textOf(item, file), defsOf: (file: string) => graph?.files?.[file]?.defs || [], root: item.root, files });
          const summary = card ? cachedSummary(item.root, card) : undefined;
          // Past agent sessions that changed its prompt files (agentwatch/past.ts; the agent tables
          // in the same database), newest first.
          const past = card ? (() => { try { return sessionsForFiles(db.db, promptFilesOf(wiring?.lineage?.[id]), { limit: 3 }); } catch { return []; } })() : [];
          reply({ id, rev: db.rev(), ...(card ? { card: { ...card, ...(summary ? { summary } : {}), ...(past.length ? { pastSessions: past } : {}) } } : { missing: true }) });
          return;
        }
        // The run around one AI call (ai-run.ts, no model): what starts it, the steps down to it, what
        // its caller runs before it, it, and what runs after, each a box of the map in run order. Its own
        // request so the card opens at once: the run needs every call, which a fresh read of the code keeps.
        case 'aiRun': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph, { facts: true });
          const run = wiring ? runOf({ wiring, map: mapContext(db, wiring), id }) : undefined;
          // Its account in a few sentences, when one was written for this run before (run-story.ts).
          const call = run && runCallOf(db, wiring, id);
          const story = run && call ? cachedRunStory(item.root, run, call) : undefined;
          reply({ id, rev: db.rev(), ...(run ? { run } : {}), ...(story ? { story } : {}) });
          return;
        }
        // The run told in a few sentences by the cheap model, each pointing at its steps (run-story.ts):
        // asked when a card's run has no account yet, only in a trusted folder; the same run never twice.
        case 'aiRunStory': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph, { facts: true });
          const run: AiRun | undefined = wiring ? runOf({ wiring, map: mapContext(db, wiring), id }) : undefined;
          const call = run && runCallOf(db, wiring, id);
          if (!run || !call || run.stops.length < 3) { reply({ id, status: 'none' }); return; }
          const at = run.stops.find(stop => stop.role === 'call');
          const story = await runStory({ root: item.root, run, call, ...(trusted() ? { ask: cheapAskFor(item, { word: 'Drafting', label: 'How this AI call runs, in plain words', places: placeOf(at?.part, at?.stage) }) } : {}) });
          reply({ id, ...(story ? { status: 'written', story } : { status: trusted() ? 'failed' : 'untrusted' }) });
          return;
        }
        // A short summary of what a call is told, by the cheap model (ai-summaries.ts): asked
        // when its card opens, only in a trusted folder; the same instructions never twice.
        // What one AI call sends back and what that thing is, in plain words, from its code and
        // instructions only: the cheap model, once per call text, in a trusted folder.
        case 'answerMeaning': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph);
          const files = () => { if (!item.wiringFiles || Date.now() - item.wiringFiles.at > 5000) item.wiringFiles = { at: Date.now(), files: listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) }; return item.wiringFiles.files; };
          const card = aiCallCard({ db, wiring, id, readText: (file: string) => textOf(item, file), defsOf: (file: string) => graph?.files?.[file]?.defs || [], root: item.root, files });
          if (!card) { reply({ id, status: 'none' }); return; }
          const home = (wiring?.logic || []).find(fn => fn.ai?.some(one => one.id === id));
          const input = {
            symbol: card.symbol, ...(home?.doc ? { doc: home.doc } : {}), ...(card.does ? { does: card.does } : {}), output: card.output, ...(card.json ? { json: true } : {}),
            ...(card.answer?.asked ? { asked: card.answer.asked } : {}), ...(card.usedBy?.length ? { usedAs: card.usedBy.map(one => one.part) } : {}),
            instructions: card.pieceList.map(piece => piece.text).join('\n\n'),
          };
          if (!input.instructions.trim()) { reply({ id, status: 'none' }); return; }
          const meaning = await answerMeaning({ root: item.root, input, ...(trusted() ? { ask: cheapAskFor(item, { word: 'Reading', label: 'What this AI call sends back', places: placeOf(card.part, card.stage) }) } : {}) });
          reply({ id, ...(meaning ? { status: 'written', ...meaning } : { status: trusted() ? 'failed' : 'untrusted' }) });
          return;
        }
        case 'aiSummary': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph);
          const files = () => { if (!item.wiringFiles || Date.now() - item.wiringFiles.at > 5000) item.wiringFiles = { at: Date.now(), files: listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) }; return item.wiringFiles.files; };
          const card = aiCallCard({ db, wiring, id, readText: (file: string) => textOf(item, file), defsOf: (file: string) => graph?.files?.[file]?.defs || [], root: item.root, files });
          if (!card?.pieceList.length) { reply({ id, status: 'none' }); return; }
          const points = await aiSummary({ root: item.root, card, ...(trusted() ? { ask: cheapAskFor(item, { word: 'Reading', label: 'What this AI call is told', places: placeOf(card.part, card.stage) }) } : {}) });
          reply({ id, ...(points ? { status: 'written', points } : { status: trusted() ? 'failed' : 'untrusted' }) });
          return;
        }
        // One ML model's card: what it is made of (the class reading Inside uses), its weights,
        // where it is trained and asked, each with its line of code.
        case 'mlModel': {
          const id = String(value.id || '');
          const wiring = await wiringFor(item, db, graph);
          const card = await mlModelCard({ db, wiring, id, readText: (file: string) => textOf(item, file), layersOf: async (file: string, name: string) => (await classLayersFor(item, [file])).layers?.[file + '#' + name] });
          reply({ id, rev: db.rev(), ...(card ? { card } : { missing: true }) });
          return;
        }
        // One project file to read in the map (an asset's Markdown, a prompt, a config file),
        // or to open in the editor. Text only, up to 256 KB.
        case 'asset': {
          const file = value.file;
          let real: string;
          // Opened in the person's own editor nothing of it comes here, so a hidden one may be; never git's own.
          const shown = value.open === true ? (one: unknown) => !/(^|\/)\.git(\/|$)/i.test(String(one)) : undefined;
          try { real = await referenceAsset(item.root, file, shown); } catch (error) { reply({ status: error instanceof HiddenFile ? 'hidden' : 'missing', file }); return; }
          if (value.open === true) {
            if (!map.openReferenceAsset) { reply({ status: 'unavailable', file }); return; }
            await map.openReferenceAsset(item.entry, file, real);
            reply({ status: 'opened', file });
            return;
          }
          const handle = await fs.promises.open(real, 'r');
          try {
            const size = (await handle.stat()).size, limit = 256 * 1024;
            const bytes = Buffer.alloc(Math.min(size, limit));
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
            if (bytes.subarray(0, Math.min(bytesRead, 4096)).includes(0)) { reply({ status: 'binary', file, size }); return; }
            reply({ status: 'found', file, size, text: bytes.toString('utf8', 0, bytesRead), truncated: size > limit });
          } finally { await handle.close(); }
          return;
        }
        // What each class is made of (layers.js: Python, JS/TS, Java, Go, Rust), for the Inside view.
        case 'layers': reply({ part, rev: db.rev(), layers: (await linksFor(part)).layers || {} }); return;
        // Every workflow on one map: parts, what flows between them, shared code.
        case 'learning': reply({ trail: db.readOnly ? learningTrail(db) : recordLearning(db, value) }); return;
        case 'parts': {
          const wiring = await wiringFor(item, db, graph);
          processesFor(item, db, wiring);
          const said = bins() ? new PartLines(item.root).read(linePartsOf(db)) : undefined;
          reply({ ...mapApi.partsPayload(system.systemView(db, graph, item.entry.notes, wiring), db.rev()), ...(said ? { lines: said.lines, ...(said.missing.length && trusted() ? { linesAsked: true } : {}) } : {}), ...(bins() ? { trail: learningTrail(db), canRemember: !db.readOnly } : {}) });
          return;
        }
        // How reliable each part's map is; coverage measured again only where code or steps changed.
        // Branches and open pull requests to compare (local git; PRs when the GitHub CLI can tell).
        case 'branches': {
          watchHead(item);
          try { reply(await branches.listRefs(item.root, { against: typeof value.against === 'string' ? value.against : undefined })); } catch (error: any) { reply({ refs: [], error: 'Could not list branches: ' + (error?.message || error) }); }
          return;
        }
        // What a branch changes since it left its base: commits, files, new and changed functions.
        case 'branch': {
          const ref = String(value.ref || ''), base = String(value.base || '');
          try {
            const changes = await branches.branchChanges(item.root, { ref, base, indexer: item.indexer ||= new project.Indexer(), current: await branches.currentBranch(item.root) });
            const mapped = new Set(db.workflows().flatMap((workflow: any) => db.steps(workflow.id).map((step: any) => step.file)));
            reply({ ...changes, files: changes.files.map((file: any) => ({ ...file, onMap: mapped.has(file.path) })) });
          } catch (error: any) { reply({ ref, base, error: String(error?.message || error).split('\n')[0] }); }
          return;
        }
        case 'health': {
          const coverage: any = {};
          try {
            for (const workflow of db.workflows()) coverage[workflow.id] = await stages.measureCoverage({ db, graph, workflowId: workflow.id, readText: (file: any) => map.readSource(item.entry, file) }).catch(() => undefined);
            reply(mapApi.healthPayload(db, graph, item.entry.explanations, coverage, db.rev()));
          } catch (error: any) { reply({ rev: db.rev(), parts: [], error: 'Could not measure the map: ' + (error?.message || error) }); }
          return;
        }
        // Search across every part, with the webview's ranking.
        case 'search': {
          if (item.searchRows?.rev !== db.rev()) item.searchRows = { rev: db.rev(), rows: mapApi.searchRows(db, graph, item.entry.explanations) };
          reply(mapApi.searchPayload(item.searchRows.rows, String(value.q || '').slice(0, 200), db.rev())); return;
        }
        case 'changes': reply(mapApi.changesPayload(db, graph, part)); return;
        // The current plan, placed on the map (the bins map's "will change" marks).
        case 'plan': reply(mapApi.planPayload(db, planOf(item), { busy: item.entry?.planBusy, error: item.entry?.planError })); return;
        case 'change': reply(mapApi.changePayload(db, graph, part, Number(value.id))); return;
        // Edges and trace need the call tree: they wait for it (never shown half-built).
        case 'edges': reply(mapApi.edgesPayload(db, part, String(value.stage || ''), await linksFor(part))); return;
        case 'trace': reply(mapApi.tracePayload(db, part, String(value.ref || ''), await linksFor(part))); return;
        // Where the founder is in the map, for get_view and reveal: no reply needed.
        case 'locate': {
          if (part) item.workflowId = part;
          item.open = typeof value.stage === 'string' && part && db.stage(part, value.stage) ? value.stage : undefined;
          noteSelection(item); return;
        }
        default: reply({ unsupported: true, rev: db.rev() });
      }
    } catch (error: any) { reply({ error: error.message }); }
  }
  // The System payload, with each part's upgrade and missing-description counts for its banners.
  function systemReply(db: any, graph: any, item: any, part: any) {
    const payload: any = mapApi.systemPayload(db, part);
    // The part's saved map places (map:<part>:<mode>); boxes from the earlier diagram (pflow:*) are not used.
    const layouts = layoutsFor(item);
    payload.layouts = Object.fromEntries(Object.entries(layouts).filter(([key]) => key.startsWith('map:' + payload.part + ':') || key.startsWith('map:_all:')));
    payload.oldLayouts = Object.keys(layouts).some(key => key.startsWith('pflow:')) && !db.meta('map_layout_notice');
    // The part's saved map view (Expand all, one row, zoom, open frames), when there is one.
    try { const view = payload.part && JSON.parse(db.meta('map_view:' + payload.part) || 'null'); if (view && typeof view === 'object') payload.mapView = view; } catch { /* Start fresh. */ }
    try { const parts: Map<any, any> = new Map(system.systemView(db, graph, item.entry.notes).parts.map((view: any) => [view.id, view])); payload.parts = payload.parts.map((view: any) => ({ ...view, outdated: !!parts.get(view.id)?.outdated, undescribed: parts.get(view.id)?.undescribed || 0 })); } catch { /* Banners only. */ }
    return payload;
  }
  // The editor moved (project map's noteEditor, debounced): post map/here when the
  // place it sits in the map changes. SQLite only; the view only re-styles.
  function editorMoved(entry: any, { file, line }: any = {}) {
    if (!layered() || typeof file !== 'string') return;
    const item = projects.get(entry.root.toString());
    if (!item?.host) return;
    const db = dbFor(item, false); if (!db) return;
    const here = mapApi.herePayload(db, file, Number(line) || 1), key = JSON.stringify([here.part, here.stage, here.step, here.others, here.fileOnly ? here.file : '']);
    if (key === item.hereKey) return;
    item.hereKey = key;
    void item.host.postMessage({ type: 'map/here', req: 0, ...here });
  }
  const safeNotes = (item: any, part: any, stage: any) => { try { return vaultFor(item).stageNotes(part, stage).text || ''; } catch { return ''; } };
  // The call tree reads every file of a part: never on the click path.
  function warmLinks(item: any, part: any) { if (!item.callLinksWarming) { item.callLinksWarming = true; void callLinks(item, part).catch(() => {}).finally(() => { item.callLinksWarming = false; }); } }
  // What mapping the whole system costs, computed once per set of files.
  function estimateFor(item: any) {
    const graph = item.entry.graph;
    if (!graph) return { pending: true };
    const key = system.signature(graph);
    if (item.estimateKey !== key && !item.estimating) {
      item.estimating = true;
      void (async () => {
        // The deep map reads each part's code: estimate from all source files (local reads, no AI).
        const texts = await readTexts(item, Object.keys(graph.files).filter(file => !graph.files[file].test && !graph.files[file].contextFile).slice(0, 800));
        const estimate = system.estimateSystem({ graph, notes: item.entry.notes, explanations: item.entry.explanations, texts, deep: true });
        item.estimate = { ...estimate, missingNotes: estimate.missingNotes.length };
        item.estimateKey = key;
      })().catch(error => { item.estimate = { error: error.message }; item.estimateKey = key; }).finally(() => { item.estimating = false; post(item); });
    }
    return item.estimate && item.estimateKey === key ? item.estimate : { pending: true };
  }

  // A shared-code box up close: its files and which parts use them.
  function sharedDetail(item: any, view: any) {
    const box = view.shared.find((entry: any) => entry.id === item.shared);
    if (!box) return undefined;
    const graph = item.entry.graph, notes = item.entry.notes;
    const files = Object.keys(graph.files).filter(file => system.inFolder(file, box.folder) && !graph.files[file].test).sort();
    const set = new Set(files);
    return { ...box, fileList: files.slice(0, 80).map(file => ({ file, name: file.split('/').at(-1), purpose: notes?.files?.[file]?.purpose || '' })),
      edges: (graph.edges || []).filter((edge: any) => set.has(edge.from) && set.has(edge.to)).map((edge: any) => ({ from: edge.from, to: edge.to, names: (edge.names || []).slice(0, 4) })) };
  }
  // The project panel hosts the System tab.
  function attach(entry: any, host: any) {
    const item = projectFor(entry);
    item.host = host;
    // A new page: it says 'ready' when it can take a place or a plan.
    item.pageReady = false;
    try { markChanged(item); } catch { /* Shown on the next post. */ }
    // Notes are kept current by themselves: opening Yamori brings them up to date.
    try { if (dbFor(item, false)) { vaultFor(item); sync(item); } } catch { /* Shown on the next post. */ }
    return item;
  }
  function detach(entry: any) { const item = projects.get(entry.root.toString()); if (item) { item.host = undefined; item.meetsDesk?.dispose(); item.meetsDesk = undefined; item.pageReady = false; item.landing = undefined; item.planWaiting = false; } }
  // Code that changed while Yamori was closed: hash comparison only.
  // A file's text, for step code.
  // Kept between reads while the file is unchanged on disk (text-cache.ts), so the wiring after an
  // edit reads only what changed.
  const textOf = (item: any, file: any) => (item.texts ??= createTextCache(TEXT_CACHE_BYTES)).read(item.root, String(file));
  // Files whose hash moved since the map last saw them: only stages whose own steps'
  // code changed are marked (as on a save). A file whose text no longer matches the graph
  // is left for the save that will rescan it.
  function markChanged(item: any) {
    const db = dbFor(item, false), graph = item.entry.graph;
    if (!db || !graph) return;
    const files = new Set<string>();
    for (const workflow of db.workflows()) for (const file of stages.workflowStatus(db, graph, workflow.id).changedFiles) files.add(file);
    for (const file of files) {
      const record = graph.files[file];
      if (!record) { stages.fileChanged(db, file, 'removed', stages.codeOf(undefined, undefined)); continue; }
      const text = textOf(item, file);
      if (text === undefined || stages.contentHash(text) !== record.hash) continue;
      stages.fileChanged(db, file, record.hash, stages.codeOf(record, text));
    }
    // Trust marks: files changed while Yamori was closed are stamped; stamps the map has caught
    // up with since (it read that version, or the file went back) settle.
    const stamped = touchedFor(item)?.db.prepare('SELECT file FROM watch_touched LIMIT 3000').all().map((row: any) => String(row.file)) || [];
    if (stampFiles(item, db, new Set([...files, ...stamped]))) db.bumpRev();
  }
  // The functions that call an AI model, as file#symbol: reached from a box, they get one too.
  const aiCallsOf = (wiring?: Wiring) => new Set<string>((wiring?.ai || []).flatMap(site => site.site.symbol ? [site.site.file + '#' + site.site.symbol] : []));
  // A wiring that found AI calls with no box: catch-up runs again, so each joins the box that
  // calls or hands it over (once per set of such calls).
  function boxNewAi(item: any, db: any, wiring: Wiring) {
    if (db.readOnly) return;
    const steps = db.workflows().flatMap((workflow: any) => db.steps(workflow.id));
    // On the map: a box of its own, or inside a box's lines (as the AI card places it).
    const boxed = (site: any) => steps.some((step: any) => step.file === site.file && (step.symbol === site.symbol || (step.line_start && site.line >= step.line_start && site.line <= (step.line_end || step.line_start))));
    const missing = (wiring.ai || []).filter(item => item.site.symbol && !boxed(item.site)).map(item => item.site.file + '#' + item.site.symbol).sort().join('\n');
    if (!missing || item.aiMissing === missing) return;
    item.aiMissing = missing;
    void reconcile(item).then(result => { if (result?.added.length) post(item); }).catch(() => undefined);
  }
  // The map made true to the code with no model call (stages/reconcile.ts): steps follow
  // their functions within and across files, gone files leave, and functions a mapped step
  // newly calls are queued for the next update. `files`: after a save, only growth from
  // those files is looked for, and git is not asked about renames (the last answer is reused).
  async function reconcile(item: any, files?: string[]) {
    const db = dbFor(item, false), graph = item.entry.graph;
    if (!db || !graph || db.readOnly) return undefined;
    if (!files) {
      const renames = new Map<string, string>();
      for (const base of new Set(db.workflows().map((workflow: any) => workflow.base_sha).filter(Boolean)))
        for (const [from, to] of await gitRenames(item.root, base as string)) renames.set(from, to);
      item.renames = renames;
    }
    // A file's text at a base commit, read once per map session (git, no model).
    const atBase = (item.atBase ||= new Map<string, Promise<string | undefined>>());
    const existedAtBase = async (workflowId: string, file: string, symbol: string) => {
      const base = db.workflow(workflowId)?.base_sha;
      if (!base || !map.readAtCommit) return true;
      const key = base + ':' + file;
      if (!atBase.has(key)) atBase.set(key, map.readAtCommit(item.entry, base, file).catch(() => undefined));
      const text = await atBase.get(key);
      if (typeof text !== 'string') return false;
      const found = map.findDefinition ? await map.findDefinition(file, text, symbol).catch(() => undefined) : undefined;
      return found ? true : new RegExp('(?:def|function|class|func)\\s+' + symbol.replace(/[$]/g, '\\$') + '\\b').test(text);
    };
    try {
      const readText = (file: string) => textOf(item, file);
      const result = await reconcileMap({
        db, graph, explanations: item.entry.explanations, readText, exists: (file: string) => fs.existsSync(path.join(item.root, file)),
        renames: item.renames || new Map(), existedAtBase, ...(files ? { files: new Set(files) } : {}),
        aiCalls: aiCallsOf(item.wiring ?? savedWiring(db)),
      });
      // Stages whose code changed only in comments or names: current again, no model.
      const triaged = triageStale({ db, graph, readText });
      const stale = result.stale.filter((id: string) => db.staleStages(id).length);
      if (stale.length) queueAuto(item, stale);
      return { ...result, stale, cleared: triaged.cleared };
    } catch { return undefined; }
  }
  // A pending change you have committed since it was recorded is kept: approved, with
  // "Committed in abc1234" as its note. Its files must read the same on disk as at HEAD,
  // and HEAD must have moved on from the commit it was recorded at (a descendant of it,
  // when the host can tell). No AI call: a git read per file of a pending change.
  // The branch you have checked out: the map hears when it changes (git checkout, switch),
  // so a comparison that follows it moves with you. One non-recursive watch on the git dir.
  function watchHead(item: any) {
    if (item.headWatch !== undefined) return;
    item.headWatch = null;
    void project.gitInfo(item.root).then((info: any) => {
      if (!info?.gitDir || item.closed) return;
      let last = info.detached ? null : info.name, timer: any, commits: any;
      try {
        item.headWatch = fs.watch(info.gitDir, (_event: any, name: any) => {
          // A commit, a merge or a pull: what it changed in how the program behaves, once it settles.
          if (/^(COMMIT_EDITMSG|ORIG_HEAD|FETCH_HEAD)$/.test(String(name || ''))) { clearTimeout(commits); commits = setTimeout(() => void askAboutBehaviour(item), 1500); return; }
          if (name && String(name) !== 'HEAD') return;
          clearTimeout(timer);
          timer = setTimeout(async () => {
            const now = await branches.currentBranch(item.root).catch(() => null);
            if (now === last) return;
            last = now;
            void askAboutBehaviour(item);
            void item.host?.postMessage({ type: 'map/head', req: 0, branch: now });
            // The header's branch chip follows the checkout.
            try { postShell(item); } catch { /* Shown on the next post. */ }
          }, 150);
        });
      } catch { /* No watch: the menu still shows the branch checked out when it opens. */ }
    }).catch(() => {});
  }
  // The questions of Yamori asks (behaviour asks need no model to be found), and the map's trust
  // stamps, in .yamori/yamori.db through one connection of the controller's own.
  function touchedFor(item: any): TouchedStore | undefined {
    try { return item.touched ||= new TouchedStore(item.root); } catch { return undefined; }
  }
  function asksStore(item: any): Questions | undefined {
    try { const store = touchedFor(item); return store ? (item.questions ||= new Questions(store.db)) : undefined; } catch { return undefined; }
  }
  // A mapped file seen now (a save, or the map opening): its trust stamp follows (staleness.ts).
  function stampFiles(item: any, db: any, files: Iterable<string>) {
    if (!db || db.readOnly) return false;
    const store = touchedFor(item);
    if (!store) return false;
    let moved = false;
    for (const file of files) {
      const mapped = (db.all('SELECT hash FROM files WHERE path = ?', file) as { hash: string }[]).map(row => row.hash);
      if (store.see(file, digestOf(item.root, file), mapped)) moved = true;
    }
    return moved;
  }
  // Commits with an important change in how the program behaves (many functions run it, or more than
  // one part) become questions in Yamori asks (behaviour.ts, behaviour-commits.ts): read from the code
  // with read-only git and no model, once at a time per project.
  function askAboutBehaviour(item: any) {
    if (item.behaviourRun) return item.behaviourRun;
    item.behaviourRun = (async () => {
      const db = dbFor(item, false), graph = item.entry?.graph;
      const questions = db && !db.readOnly ? asksStore(item) : undefined;
      if (!questions || !graph?.files) return 0;
      const wiring = await wiringFor(item, db, graph);
      if (!wiring) return 0;
      const added = await askAboutCommits({
        root: item.root,
        db,
        questions,
        ...behaviourInput(item, db, wiring),
        ...(Number(db.meta(MIN_KEY)) > 0 ? { minFunctions: Number(db.meta(MIN_KEY)) } : {}),
      });
      if (added) post(item);
      return added;
    })().catch(() => 0).finally(() => { item.behaviourRun = undefined; });
    return item.behaviourRun;
  }
  // Yamori keeps no review queue: a change the map records is history (the timeline, and Yamori asks for
  // the ones that matter), settled as soon as it is written; so is any an older Yamori left waiting.
  // Settling moves each step's baseline on, so the next change is read against the code as it is now.
  async function settlePending(item: any) {
    const db = dbFor(item, false);
    if (!db || db.readOnly) return 0;
    const sha = await head(item);
    let settled = 0;
    for (const workflow of db.workflows())
      for (const change of db.changes(workflow.id, { status: 'pending' })) {
        try {
          const decided = review.settle(db, change.id, { headSha: sha });
          if (!decided) continue;
          settled++;
          // The change log keeps what changed, with no decision on it.
          try { notesOf(item).appendChange(db, decided, { recorded: true }); } catch { /* The log is best effort. */ }
        } catch { /* Settled meanwhile. */ }
      }
    return settled;
  }
  // What changed since the map last read the code: moved functions followed, stages marked.
  async function markSinceRead(item: any) {
    // A map made before step code gets its baseline from files that have not changed.
    try { const db = dbFor(item, false); if (db && item.entry.graph) stages.backfillStepCode(db, item.entry.graph); } catch { /* Marks fall back to whole files. */ }
    // Follow moved functions, then mark what changed while the map was closed (an agent
    // or git working with the editor shut), so no change waits for the next save.
    // Marked before as well: the page may have been attached before the first scan, and only a
    // stage already marked is cleared when its steps' code turns out not to have changed.
    try { markChanged(item); } catch { /* Marked below. */ }
    await reconcile(item);
    try { markChanged(item); } catch { /* The next save marks it. */ }
  }
  async function show(entry: any, { workflowId, stageId }: any = {}) {
    const item = projectFor(entry);
    if (workflowId) item.workflowId = workflowId;
    if (stageId) item.open = stageId;
    await markSinceRead(item);
    // Parts already marked when the map opens are updated in the background too.
    try {
      const db = dbFor(item, false), stale = db ? db.workflows().map((part: any) => part.id).filter((id: any) => db.staleStages(id).length) : [];
      if (stale.length && !item.auto.timer && !item.auto.running) queueAuto(item, stale);
    } catch { /* The Update buttons stay. */ }
    await settlePending(item);
    void askAboutBehaviour(item);
    watchHead(item);
    await map.showStages(entry);
    post(item);
    return item;
  }
  // What the founder has selected here, for their agent session (get_view).
  function noteSelection(item: any) {
    const db = dbFor(item, false);
    const part = item.workflowId && db?.workflow(item.workflowId), stage = part && item.open ? db.stage(part.id, item.open) : undefined;
    map.noteView?.(item.entry, { system: part || item.file || item.shared ? {
      ...(part ? { part: part.name || part.id, partId: part.id, partDoes: part.summary || undefined } : {}),
      ...(stage ? { step: stage.name, stepId: stage.id, stepDoes: stage.gist || undefined, stepFiles: [...new Set(db.steps(part.id, stage.id).map((step: any) => step.file))] } : {}),
      ...(item.file ? { file: item.file } : {}), ...(item.shared ? { sharedCode: item.shared.replace(/^code:/, '') } : {}) } : { overview: true } });
  }
  // The agent asked to show a part, step or file (MCP show_in_yamori).
  async function reveal(entry: any, { part, step, file }: any = {}) {
    const item = projectFor(entry), db = dbFor(item, false);
    const key = (value: any) => String(value || '').trim().toLowerCase();
    const found = db && part ? db.workflows().find((workflow: any) => workflow.id === part || key(workflow.name) === key(part)) : undefined;
    const stage = found && step ? db.stages(found.id).find((entry: any) => entry.id === step || key(entry.name) === key(step)) : undefined;
    item.workflowId = found?.id; item.open = stage?.id; item.file = file; item.shared = undefined;
    noteSelection(item);
    await show(entry);
    if (found) landOn(item, { keys: ['job:' + found.id, ...(stage ? ['stage:' + stage.id] : [])], title: stage?.name || found.name });
    else if (file) landOn(item, landingOf(item, file, 1));
  }
  // --- opening the map at a place (the editor's buttons, links, an agent's show_in_yamori) ---
  // The page takes it once it is up; until then the newest place waits for its 'ready'.
  function landOn(item: any, place: any) {
    if (!place) return;
    if (!item.pageReady) { item.landing = place; return; }
    item.landing = undefined;
    void item.host?.postMessage({ type: 'map/go', req: 0, ...place });
  }
  // The page is up: it gets the plan or the place asked for while it was loading.
  function pageUp(item: any) {
    item.pageReady = true;
    if (item.planWaiting) { item.planWaiting = false; item.landing = undefined; void item.host?.postMessage({ type: 'map/showPlan' }); }
    else landOn(item, item.landing);
  }
  // Where a file's line sits on the map: the bins on the way down to it. A line outside every
  // step lights the file's steps in its first stage; a file the map does not have says so.
  function landingOf(item: any, file: string, line: number) {
    const db = dbFor(item, false);
    if (!db || !db.workflows().length) return undefined;
    const here: any = mapApi.herePayload(db, file, line);
    if (!here.part) return { file, line, missing: true };
    const rows = db.steps(here.part, here.stage), refOf = (row: any) => row.file + '#' + row.symbol;
    const base = ['job:' + here.part, 'stage:' + here.stage];
    if (here.fileOnly) return { file, line, keys: base, flash: rows.filter((row: any) => row.file === file).map((row: any) => 'step:' + refOf(row)), title: file.split('/').pop() };
    const chain: string[] = [];
    let row = rows.find((candidate: any) => candidate.position === here.step);
    const title = row?.symbol;
    for (let guard = 0; row && guard < 12; guard++) { chain.unshift('step:' + refOf(row)); const parent: any = row.parent; row = parent ? rows.find((candidate: any) => refOf(candidate) === parent) : undefined; }
    return { file, line, keys: [...base, ...chain], title };
  }
  // Boxes you dragged keep their place (per graph), until you reset them.
  function layoutsFor(item: any) {
    const db = dbFor(item, false);
    if (!db) return {};
    try { return JSON.parse(db.meta('layouts') || '{}'); } catch { return {}; }
  }
  // How the project's programs call each other and which files they share (wiring.ts, no
  // AI). Made again only when code, config, assets or parts change; kept in the map's
  // meta so the editor, the browser map and agents' servers share one copy.

  // The process a request names: a function's key, an AI call, or a step's file, name and line.
  async function processOf(item: any, db: any, graph: any, value: any) {
    const wiring = await wiringFor(item, db, graph);
    const line = Number(value.line);
    const files = () => { if (!item.wiringFiles || Date.now() - item.wiringFiles.at > 5000) item.wiringFiles = { at: Date.now(), files: listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) }; return item.wiringFiles.files; };
    return processFor({ db, wiring, root: item.root, readText: (file: string) => textOf(item, file), files, whatOf: (file: string, symbol: string) => db.functionWhat?.(file, symbol) },
      { ...(value.key ? { key: String(value.key) } : {}), ...(value.id ? { id: String(value.id) } : {}), ...(value.file ? { file: String(value.file), symbol: String(value.symbol || '') } : {}), ...(Number.isFinite(line) && line > 0 ? { line } : {}) });
  }
  // While code changes, the last copy answers at once and a new one is made in the background:
  // one run at a time, with the edits made meanwhile folded into the next, each file's own results
  // reused by its text (wiring memo) so a run after an edit costs a fraction of a full one. When
  // a new copy lands the page is told (map/wiring) and asks again for what it shows. Only the very
  // first copy is waited for.
  // A step's surroundings in the program: its function among every function and its calls (kept by the
  // wiring computed in this run, else the ones with logic), the map's words for each, and where it sits.
  // An AI call as its run's account says it: what it does, its models, what it answers with, and the
  // files it is told and has pasted in.
  function runCallOf(db: any, wiring: Wiring | undefined, id: string): RunCall | undefined {
    const site = wiring?.ai.find(one => aiId(one.site) === id);
    if (!site) return undefined;
    const does = aiIndex(db, wiring).ai.find(one => one.id === id)?.does;
    return { ...(does ? { does } : {}), models: site.models.map(model => model.value), output: site.output || 'text', ...(site.json ? { json: true } : {}),
      told: site.prompts || [], pasted: (site.inputs || []).filter(file => file.includes('/')) };
  }
  async function surroundings(item: any, db: any, graph: any, step: any, start: number) {
    const wiring = await wiringFor(item, db, graph, { facts: true });
    const facts = wiring?.facts, all: Map<string, any> = facts?.fns || logicTools(wiring).fns;
    const callsOf = (key: string): any[] => facts?.calls.get(key) || all.get(key)?.calls || [];
    const home = [...all.values()].filter(fn => fn.file === step.file && fn.symbol === step.symbol && fn.line <= start && fn.end >= start).sort((a, b) => a.end - a.line - (b.end - b.line))[0]
      || [...all.values()].find(fn => fn.file === step.file && fn.symbol === step.symbol);
    const said = new Map<string, string>();
    for (const workflow of db.workflows()) for (const stageRow of db.stages(workflow.id)) for (const row of db.steps(workflow.id, stageRow.id)) if (row.what) said.set(`${row.file}#${row.symbol}`, row.what);
    const does = (fn: any) => said.get(`${fn.file}#${fn.symbol}`) || fn.doc;
    const texts = new Map<string, string[]>();
    const linesOf = async (file: string) => {
      if (!texts.has(file)) { try { texts.set(file, project.sourceView(file, await map.readSource(item.entry, file)).text.split('\n')); } catch { texts.set(file, []); } }
      return texts.get(file) as string[];
    };
    // What starts the work: each tool, command or route at the function that handles it.
    const entries = new Map<string, { kind: string; name: string }[]>();
    for (const offer of wiring?.offers || []) {
      const fn = [...all.values()].filter(one => one.file === offer.site.file && one.line <= offer.site.line && one.end >= offer.site.line).sort((a, b) => a.end - a.line - (b.end - b.line))[0];
      if (fn && offer.kind !== 'entry') (entries.get(fn.key) ?? entries.set(fn.key, []).get(fn.key))?.push({ kind: offer.kind, name: offer.name });
    }
    const sites = new Map((wiring?.ai || []).map((site: any) => [aiId(site.site), site]));
    if (home) for (const fn of all.values()) if ((facts?.calls.get(fn.key) || fn.calls || []).some((call: any) => call.key === home.key)) await linesOf(fn.file);
    const where = home ? whereItSits({ home, fns: all, callsOf, entries, does,
      lineOf: (file: string, line: number) => texts.get(file)?.[line - 1],
      modelsOf: (id: string) => ((sites.get(id) as any)?.models || []).map((model: any) => String(model.value).split('/').pop()) }) : undefined;
    return { home, all, callsOf, does, linesOf, where };
  }
  // facts: every function and its calls, which only a wiring computed in this run keeps (not the saved
  // copy): one is computed when it is not there yet.
  async function wiringFor(item: any, db: any, graph: any, { facts = false } = {}): Promise<Wiring | undefined> {
    // Not before the project's code is read: a wiring of no files would only be thrown away.
    if (!db || !graph?.files || !Object.keys(graph.files).length) return undefined;
    const parts = db.workflows().map((workflow: any) => ({ id: workflow.id, folder: workflow.folder || '', files: db.files(workflow.id).map((file: any) => file.path) }));
    if (!parts.length) return undefined;
    // The project's file list, read again at most every few seconds.
    const listFiles = () => {
      if (!item.wiringFiles || Date.now() - item.wiringFiles.at > 5000) item.wiringFiles = { at: Date.now(), files: listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) };
      return item.wiringFiles.files;
    };
    const input = { root: item.root, graph, parts, listFiles };
    const key = wiringKey(input);
    if (facts && item.wiring?.hash === key && !item.wiring.facts) { refreshWiring(item, db, input); return item.wiringRun?.catch(() => item.wiring) ?? item.wiring; }
    if (item.wiring?.hash === key) return item.wiring;
    // The copy the map saved: this version's, even when the code has moved on since.
    item.wiring ??= savedWiring(db);
    if (item.wiring?.hash === key) return item.wiring;
    item.wiringLatest = { db, graph };
    refreshWiring(item, db, input);
    if (facts && !item.wiring?.facts) return item.wiringRun?.catch(() => item.wiring) ?? item.wiring;
    return item.wiring ?? item.wiringRun?.catch(() => undefined);
  }
  // A list the page asks for again after every change (the AI list, the logic marks): tagged by
  // its contents, and only the tag sent back when the page already holds that list (have), so an
  // edit that changes neither costs the page nothing to receive or draw.
  function unlessHeld(value: any, payload: any) {
    const { rev, ...rest } = payload;
    const tag = stages.contentHash(JSON.stringify(rest));
    return value?.have === tag ? { rev, tag, same: true } : { ...payload, tag };
  }
  // The wiring's memo for a project: with what it worked out from each file kept on disk, in the
  // host's folder for the project (outside it), so the map opened again parses only what changed.
  function wiringMemoFor(item: any) {
    if (item.wiringMemo) return item.wiringMemo;
    const dir = item.entry?.cacheDir ?? item.entry?.store?.dir;
    item.wiringMemo = newWiringMemo();
    if (typeof dir === 'string' && dir) {
      item.wiringMemo.shards = fileShards(dir, `${WIRING_VERSION}-${VERSION}-${codeStamp()}`);
      // Kept files no text has used in a while (or older versions') go, once per run.
      setTimeout(() => void item.wiringMemo?.shards?.prune().catch(() => 0), 60_000).unref?.();
    }
    return item.wiringMemo;
  }
  function refreshWiring(item: any, db: any, input: any) {
    if (item.wiringRun) { item.wiringAgain = true; return; }
    const shown = item.wiring?.hash;
    item.wiringRun = computeWiring({ ...input, readText: (file: string) => textOf(item, file), indexer: (stepIndexer ??= new project.Indexer()), memo: wiringMemoFor(item), pool: factsPool() })
      .then((made: Wiring) => {
        item.wiring = made;
        if (!db.readOnly) { try { db.setMeta('wiring', JSON.stringify(made)); } catch { /* Kept in memory. */ } }
        try { boxNewAi(item, db, made); } catch { /* The next catch-up adds them. */ }
        if (shown && shown !== made.hash) void item.host?.postMessage({ type: 'map/wiring', req: 0, hash: made.hash });
        return made;
      })
      .finally(() => {
        item.wiringRun = undefined;
        // Code that changed during the run: one more, from the latest code.
        if (item.wiringAgain) { item.wiringAgain = false; const latest = item.wiringLatest; if (latest) void wiringFor(item, latest.db, item.entry?.graph || latest.graph).catch(() => undefined); }
      });
  }
  // The prompt files an AI call's lineage reads (stages/lineage.ts kind 'prompt'), anywhere in it.
  function promptFilesOf(lineage: any): string[] {
    const found = new Set<string>();
    const walk = (node: any, depth: number) => {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) { for (const one of node) walk(one, depth + 1); return; }
      if (node.kind === 'prompt' && Array.isArray(node.files)) for (const file of node.files) if (typeof file === 'string') found.add(file);
      for (const value of Object.values(node)) walk(value, depth + 1);
    };
    walk(lineage, 0);
    return [...found];
  }
  // The map's own AI CLI, the cheap model: the raw answer. Its wording calls (process names and
  // stories, AI summaries, what an answer means, Yamori asks words, the decisions on a stage) go
  // one at a time (serial.ts). While one runs, Yamori's own gecko works on its bin (map/activity):
  // it walks there, then glows when the words are in.
  const placeOf = (part?: string, stage?: string) => part ? [{ part, stage: stage || '', position: -1, symbol: '' }] : [];
  function yamoriWorking(item: any, activity: any) {
    if (!bins() || !item?.host || item.closed) return;
    void item.host.postMessage({ type: 'map/activity', req: 0, activity: { kind: 'wording', attempt: 1, steps: [], ...activity } });
  }
  // What behaviour.ts reads the map with: its calls, its steps' places and words, and a parser.
  function behaviourInput(item: any, db: any, wiring: Wiring) {
    const indexer = item.indexer ||= new project.Indexer();
    const steps = new Map<string, { part: string; stage: string; what?: string }>();
    for (const workflow of db.workflows())
      for (const step of db.steps(workflow.id)) {
        const key = step.file + '#' + step.symbol;
        if (!steps.has(key)) steps.set(key, { part: workflow.id, stage: step.stage_id, ...(step.what ? { what: step.what } : {}) });
      }
    const grammars = project.GRAMMAR_FOR as Record<string, string>;
    return {
      wiring,
      indexer,
      parse: async (file: string, text: string) => { const grammar = grammars[path.extname(file).toLowerCase()]; if (!grammar) return undefined; const { parser } = await indexer.language(grammar); return parser.parse(text); },
      stepOf: (file: string, symbol: string) => steps.get(file + '#' + symbol),
      partName: (id: string) => db.workflow(id)?.name,
      stageName: (part: string, stage: string) => db.stage(part, stage)?.name,
      isCode: codeFile(grammars),
      view: (file: string, text: string) => project.sourceView(file, text).text,
    };
  }
  const linePartsOf = (db: any): LinePart[] => db.workflows().map((one: any) => ({ id: one.id, name: one.name || one.id, ...(one.summary ? { summary: one.summary } : {}), stages: db.stages(one.id).map((stage: any) => stage.name) }));
  // The places of a worktree's functions whose files have another name on this map (moved-steps.ts).
  async function movedIn(item: any, db: any, worktree: any) {
    const steps: MapStep[] = db.workflows().flatMap((workflow: any) => db.steps(workflow.id).map((step: any) => ({ file: step.file, symbol: step.symbol, part: workflow.id, stage: step.stage_id, ...(step.what ? { what: step.what } : {}) })));
    const known = new Set(steps.map((step) => step.file));
    if (worktree.path === item.root || !worktree.mergeBase || worktree.files.every((file: any) => known.has(file.path) || fs.existsSync(path.join(item.root, file.path)))) return { known, step: () => undefined };
    return { known, step: movedStep(steps, await movedFiles(item.root, worktree.mergeBase)) };
  }
  // A worktree's behaviour changes (worktree-changes.ts), read again when its files or the map change.
  async function worktreeChangesFor(item: any, db: any, graph: any, name: string) {
    const worktree = await worktreeNamed(item.root, name);
    if (!worktree) return undefined;
    const wiring = await wiringFor(item, db, graph);
    if (!wiring) return undefined;
    const stamp = [worktree.head, worktree.mergeBase, wiring.hash, db.rev(), ...worktree.files.map((file) => { try { return file.path + ':' + fs.statSync(path.join(worktree.path, file.path)).mtimeMs; } catch { return file.path; } })].join('|');
    item.worktreeChanges ||= new Map();
    const known = item.worktreeChanges.get(worktree.path);
    if (known?.stamp === stamp) return known;
    const moved = await movedIn(item, db, worktree), input = behaviourInput(item, db, wiring);
    const changes = await worktreeBehaviour({ ...input, stepOf: (file, symbol) => input.stepOf(file, symbol) ?? moved.step(file, symbol), onMap: (file) => moved.known.has(file) }, worktree);
    // A new function has no step yet: it is shown where its file's steps are, when they share one stage.
    const homes = new Map<string, { part: string; stage: string } | null>();
    for (const workflow of db.workflows())
      for (const step of db.steps(workflow.id)) {
        const at = homes.get(step.file);
        if (at === undefined) homes.set(step.file, { part: workflow.id, stage: step.stage_id });
        else if (at && (at.part !== workflow.id || at.stage !== step.stage_id)) homes.set(step.file, null);
      }
    const rows = changes.map((change) => {
      const home = change.part && change.stage ? { part: change.part, stage: change.stage } : homes.get(change.file) || undefined;
      // Where that code is on this map, when it was moved since; `from`: what its own file is called.
      const here = moved.step(change.file, change.symbol);
      return {
        key: change.key,
        file: here?.file ?? change.file,
        symbol: here?.symbol ?? change.symbol,
        ...(here ? { from: change.file } : { line: change.line }),
        ...(home ? { part: home.part, stage: home.stage, partName: db.workflow(home.part)?.name || home.part, stageName: db.stage(home.part, home.stage)?.name || home.stage } : {}),
        // Its own step on the map (not only its file's stage).
        ...(change.part && change.stage ? { step: true } : {}),
        // A step the map never described may be called by its name: nothing to tell a person.
        ...(change.words && !codey(change.words) ? { words: change.words } : {}),
        // What its author wrote on it, and whether it is no step of its own (step-says.ts).
        ...(change.says ? { says: change.says } : {}),
        ...(change.detail ? { detail: true } : {}),
        ...(change.added ? { added: true } : {}),
        affects: change.affects,
        ai: change.ai.map((one) => ({ id: one.id, how: one.how, ...(one.words ? { words: one.words } : {}), models: one.models })),
      };
    });
    const facts = await accountFacts(worktree, changes);
    // Only a step in a part of the map gets a sentence of its own: the rest is what the account says.
    const steps = changes.filter((_, index) => rows[index]?.part);
    const made = { stamp, name: worktree.name, changes, steps, rows, facts, key: accountKey(facts) };
    item.worktreeChanges.set(worktree.path, made);
    if (item.worktreeChanges.size > 12) item.worktreeChanges.delete(item.worktreeChanges.keys().next().value);
    return made;
  }
  // What the story of its parts is written from: each part's changed steps and what is said of them. A part that
  // only holds a changed file, with no changed step the map can place, is there with none.
  function storyFacts(item: any, db: any, made: any, words: any): StoryFacts {
    const lines = new PartLines(item.root).read(linePartsOf(db)).lines, by = new Map<string, any[]>();
    made.rows.forEach((row: any, at: number) => { if (row.part) by.set(row.part, [...(by.get(row.part) || []), made.changes[at]]); });
    return {
      parts: [...by].map(([id, changes]) => { const what = lines[id] ?? db.workflow(id)?.summary; return { id, name: db.workflow(id)?.name || id, ...(what ? { what } : {}), changes }; }),
      words, names: made.facts.names, account: accountOf(item, made).lines.map((one: any) => one.text),
    };
  }
  function storyOf(item: any, db: any, made: any, words: any) {
    const facts = storyFacts(item, db, made, words), told = new StoryStore(item.root).find(made.name, storyKey(facts));
    const asked = storyTask(facts).asked.length > 0;
    return { ...wholeStory(facts, told?.story), writes: told?.current || !asked ? 'done' : trusted() ? 'asked' : 'untrusted' };
  }
  // What is said of a feature as a whole, each line with the part of the map it is about: the model's
  // account, else what its commits and its code say (plain). writes: whether the model is to be asked.
  function accountOf(item: any, made: any) {
    const told = new AccountStore(item.root).find(made.name, made.key);
    const parts = new Map<string, string | undefined>(made.rows.map((row: any) => [row.key, row.part]));
    const partOf = (keys: string[]) => {
      const seen = new Map<string, number>();
      for (const key of keys) { const part = parts.get(key); if (part) seen.set(part, (seen.get(part) || 0) + 1); }
      return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    return {
      lines: (told?.lines ?? plainAccount(made.facts)).map(({ text, keys }: { text: string; keys: string[] }) => { const part = partOf(keys); return { text, ...(part ? { part } : keys.length ? { off: true } : {}) }; }),
      ...(told ? {} : { plain: true }),
      ...(made.facts.quiet ? { quiet: true } : {}),
      // With nothing to read, there is nothing to ask.
      writes: told?.current || !(made.changes.length || made.facts.commits.length || made.facts.texts.length) ? 'done' : trusted() ? 'asked' : 'untrusted',
    };
  }
  function cheapAskFor(item: any, about: { word?: string; label: string; places?: any[] }) {
    const where = (about.places || []).map((place: any) => [dbFor(item, false)?.workflow(place.part)?.name || place.part, place.stage ? dbFor(item, false)?.stage(place.part, place.stage)?.name : ''].filter(Boolean).join(' › ')).find(Boolean) || '';
    return (prompt: string, schema: any) => wording(async () => {
      const job = { where, target: about.label, places: about.places || [] };
      yamoriWorking(item, { ...job, state: 'working', word: about.word || 'Thinking' });
      try { return (await (await request('cheap')).request({ prompt, schema })).raw; }
      finally { yamoriWorking(item, { ...job, state: 'done', word: 'Done' }); }
    });
  }
  // The processes a person uses the project for (processes.ts): named by the cheap model once
  // per shape of the project, in the background and only in a trusted folder; until then, and
  // with no AI CLI, none. A failed try waits ten minutes before the next.
  function processesFor(item: any, db: any, wiring: Wiring | undefined): Process[] {
    if (!db || !wiring) return [];
    const key = `${wiring.hash}:${db.rev()}`;
    if (item.processes?.key !== key) item.processes = { key, ...savedProcesses(item.root, db, wiring) };
    const state = item.processes;
    const tried = item.processesTried;
    if (!state.list && !item.processesRun && trusted() && (tried?.hash !== state.hash || Date.now() - tried.at > 600_000)) {
      item.processesTried = { hash: state.hash, at: Date.now() };
      item.processesRun = projectProcesses({ root: item.root, db, wiring, ask: cheapAskFor(item, { word: 'Thinking', label: 'Naming the processes' }) })
        .then((list) => { if (list && item.processes?.hash === state.hash) state.list = list; })
        .catch(() => undefined)
        .finally(() => { item.processesRun = undefined; });
    }
    return state.list || [];
  }
  // Which steps of a part call which, from its call tree (local, no AI), so a click
  // or a search can trace the real path. Cached until the part's files change.
  async function callLinks(item: any, workflowId: any) {
    const db = dbFor(item, false), graph = item.entry.graph, workflow = db?.workflow(workflowId);
    if (!workflow || !graph) return;
    const steps = db.steps(workflowId), keys = new Set(steps.map((step: any) => step.file + '#' + step.symbol));
    const signature = db.files(workflowId).map((file: any) => file.path + ':' + (graph.files[file.path]?.hash || '')).join('|') + '|' + [...keys].sort().join(',');
    item.callLinks ||= {};
    item.callLinksWanted ||= {};
    item.callLinksRuns ||= new Map();
    item.callLinksWanted[workflowId] = signature;
    if (item.callLinks[workflowId]?.signature === signature) return;
    // Being read for someone else already: one reading serves both.
    const running = item.callLinksRuns.get(workflowId);
    if (running?.signature === signature) return running.done;
    const done = readCallLinks(item, workflowId, { db, graph, workflow, steps, keys, signature }).finally(() => { if (item.callLinksRuns.get(workflowId)?.done === done) item.callLinksRuns.delete(workflowId); });
    item.callLinksRuns.set(workflowId, { signature, done });
    return done;
  }
  // Read in pieces: a click in between is answered.
  async function readCallLinks(item: any, workflowId: any, { db, graph, workflow, steps, keys, signature }: any) {
    const files = [...new Set([...db.files(workflowId).map((file: any) => file.path), ...(system.areasOf(graph).find(area => area.folder === workflow.folder)?.files || [])])].filter(file => graph.files[file]);
    const texts = new Map();
    for (const file of files) { try { texts.set(file, await map.readSource(item.entry, file)); } catch { /* Left out. */ } }
    await pause();
    const tree = callTree(graph, texts, files, workflow.entry_file, workflow.entry_symbol, { maxNodes: 400, maxDepth: 14 });
    const byId = new Map(tree.nodes.map(node => [node.id, node])), links: any = {};
    await pause();
    // A step calls another step directly, or through helpers that are not steps.
    for (const node of tree.nodes) {
      const from = node.file + '#' + node.symbol;
      if (!keys.has(from)) continue;
      const found = new Set(), seen = new Set([node.id]), queue = [...node.calls];
      while (queue.length) {
        const next = byId.get(queue.shift());
        if (!next || seen.has(next.id)) continue;
        seen.add(next.id);
        const key = next.file + '#' + next.symbol;
        if (keys.has(key)) { if (key !== from) found.add(key); continue; }
        queue.push(...next.calls);
      }
      if (found.size) links[from] = [...found];
    }
    // What each class step is built from: the part's classes its code uses (a model from its layers).
    const classes = new Map();
    for (const file of texts.keys()) for (const def of definitions(graph, file)) if (def.kind === 'class' && !classes.has(def.name)) classes.set(def.name, { file, def });
    const builtFrom: any = {};
    // For each class that is a step, or owns a method that is one.
    for (const step of steps) {
      const line = step.line_start || 0;
      const home = classes.get(step.symbol)?.file === step.file ? classes.get(step.symbol)
        : [...classes.values()].filter(item => item.file === step.file && item.def.start < line && item.def.end >= line).sort((a, b) => b.def.start - a.def.start)[0];
      if (!home || !texts.has(step.file) || builtFrom[step.file + '#' + home.def.name]) continue;
      const body = codeOnly(texts.get(step.file).split('\n').slice(home.def.start - 1, home.def.end).join('\n'));
      const used = [...classes.keys()].filter(name => name !== home.def.name && new RegExp('\\b' + name + '\\b').test(body));
      if (used.length) builtFrom[step.file + '#' + home.def.name] = used.slice(0, 8);
    }
    // What each class is made of and how data moves through it (shared cache with the notes).
    await pause();
    const layers = (await classLayersFor(item, [...texts.keys()], texts)).layers;
    // The documents and data files its steps read and write (no AI).
    await pause();
    let data = [];
    try { data = await partDataInPieces({ steps, tree, texts, listFiles: () => listProjectFiles(item.root, { skip: [...EXCLUDED_DIRS, PROJECT_DIR] }) }, pause); } catch { /* The diagram shows without data. */ }
    item.callLinks[workflowId] = { signature, links, builtFrom, layers, data, tree };
  }
  // Kept until one of the files it was read from says something else: the texts come from a cache that
  // looks at each file's size and times, so an unchanged file costs a look, not a parse.
  const LOGIC_KEPT = 400;
  async function stepLogic(item: any, step: any, links: any, textOf: (file: string) => string | undefined) {
    const nodes = links.tree?.nodes || [];
    const root = nodes.find((node: any) => node.file === step.file && node.symbol === step.symbol && node.line === step.range?.[0]);
    const directlyUsed = new Set(root?.calls || []);
    const helpers = nodes.filter((node: any) => directlyUsed.has(node.id)).slice(0, 16).map((node: any) => ({
      file: node.file, symbol: node.symbol, line: node.line, description: node.doc,
    }));
    const related = [{ file: step.file, symbol: step.symbol, line: step.range?.[0] }, ...helpers];
    const kept: Map<string, any> = item.stepLogic ||= new Map(), key = JSON.stringify(related), known = kept.get(key);
    if (known && known.read.every(([file, text]: [string, string | undefined]) => textOf(file) === text)) return known.logic;
    const read = new Map<string, string | undefined>();
    const textNow = (file: string) => { if (!read.has(file)) read.set(file, textOf(file)); return read.get(file); };
    const settings = new Set<string>(), rules = new Map(), outcomes = [];
    let whole = true;
    const trees: StepTrees<any> = item.stepTrees ||= new StepTrees();
    try {
      const indexer = item.indexer ||= new project.Indexer();
      for (const ref of related) {
        const grammar = ref.file.endsWith('.py') ? 'python' : /\.(?:[mc]?js|jsx)$/.test(ref.file) ? 'javascript' : /\.(?:[mc]?ts|tsx)$/.test(ref.file) ? 'tsx' : '';
        if (!grammar || !ref.line || (grammar !== 'python' && ref !== related[0])) continue;
        const text = textNow(ref.file);
        if (!text) continue;
        const { parser } = await indexer.language(grammar);
        const root = trees.root(ref.file, text, () => parser.parse(text));
        if (!root) continue;
        if (grammar === 'python') {
          const found = inspectPythonStep(root, ref.file, ref.symbol, ref.line);
          for (const setting of found.settings) settings.add(setting);
          for (const rule of found.rules) rules.set(rule.file + '#' + rule.symbol, rule);
        } else outcomes.push(...inspectJavaScriptStep(root, ref.file, ref.symbol, ref.line));
      }
    } catch { whole = false; /* Map descriptions and resolved dependencies still work without a grammar. */ }
    const settingValues: Record<string, { file: string; value: number | boolean }> = {};
    // Show literal project settings where available. Runtime overrides and derived values
    // are deliberately left as references because the map has no active run context.
    if (settings.size) {
      const segments = step.file.split('/').slice(0, -1);
      for (let depth = segments.length; depth >= 0; depth--) {
        const file = [...segments.slice(0, depth), 'config.json'].join('/');
        const text = textNow(file);
        if (!text || text.length > 256_000) continue;
        try {
          const config = JSON.parse(text);
          for (const setting of settings) {
            if (settingValues[setting]) continue;
            const value: unknown = setting.split('.').reduce((value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined, config);
            if (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) settingValues[setting] = { file, value };
          }
        } catch { /* The closest parseable configuration containing the setting wins. */ }
      }
    }
    const logic = { helpers, settings: [...settings], settingValues, rules: [...rules.values()], outcomes };
    kept.delete(key);
    if (whole) kept.set(key, { read: [...read], logic });
    while (kept.size > LOGIC_KEPT) kept.delete(kept.keys().next().value as string);
    return logic;
  }
  // What classes are made of, read from code (no AI), cached by the files' content:
  // the Your System tab and the Obsidian notes ask for the same files often.
  const CODE = /\.(py|ipynb|m?[jt]sx?|cjs|java|go|rs)$/i;
  function layersSignature(item: any, files: any) {
    const graph = item.entry.graph || { files: {} };
    const list = [...new Set(files)].filter((file: any) => graph.files[file] && CODE.test(file)).sort();
    return { list, signature: list.map((file: any) => file + ':' + (graph.files[file].hash || graph.files[file].size || '')).join('|') };
  }
  async function classLayersFor(item: any, files: any, texts = new Map()) {
    const { list, signature } = layersSignature(item, files);
    item.layersCache ||= new Map();
    if (item.layersCache.has(signature)) return item.layersCache.get(signature);
    const graph = item.entry.graph;
    const read = new Map();
    for (const file of list) { if (texts.has(file)) read.set(file, texts.get(file)); else { try { read.set(file, await map.readSource(item.entry, file)); } catch { /* Left out. */ } } }
    const classes = [...read.keys()].flatMap(file => definitions(graph, file).filter(def => def.kind === 'class').map(def => ({ file, def })));
    const result = { signature, layers: partLayers(classes, read) };
    item.layersCache.set(signature, result);
    while (item.layersCache.size > 8) item.layersCache.delete(item.layersCache.keys().next().value);
    return result;
  }
  // The notes cover every class in the mapped steps' files and the files they import.
  function notesFiles(item: any, db: any) {
    const graph = item.entry.graph || { files: {}, edges: [] }, files = new Set();
    for (const workflow of db.workflows()) for (const step of db.steps(workflow.id)) if (graph.files[step.file]) files.add(step.file);
    for (const edge of graph.edges || []) if (files.has(edge.from) && graph.files[edge.to]) files.add(edge.to);
    return [...files];
  }
  // Brings the notes' class reading up to date in the background, then writes the notes again.
  function refreshNotesLayers(item: any, db: any) {
    if (item.notesLayersBusy) return;
    const files = notesFiles(item, db), { signature } = layersSignature(item, files);
    if (item.notesLayers?.signature === signature) return;
    item.notesLayersBusy = true;
    classLayersFor(item, files).then(result => {
      item.notesLayersBusy = false;
      // The project may have closed meanwhile.
      if (item.closed) return;
      item.notesLayers = result;
      try { sync(item); } catch { /* Notes are written on the next sync. */ }
    }, () => { item.notesLayersBusy = false; });
  }
  // The agent view (agentwatch/screen.ts) on the bins map: each file it names, placed on the
  // jobs and stages that hold it, and the words a model wrote for each session
  // (agentwatch/words.ts): asked only while the agent view is open, kept in the map's meta.
  function agentPlaces(item: any, db: any) {
    const screen = item.agents, places: Record<string, { part: string; stage: string }[]> = {};
    const files = [...Object.values(screen.moves || {}).flat(), ...(screen.changed || []), ...(screen.sentences || []), ...(screen.problems || []),
      ...(screen.sentences || []).flatMap((entry: any) => [...(entry.code || []), ...(entry.candidates || [])])].map((entry: any) => entry.file);
    for (const file of new Set(files.filter((file: unknown) => typeof file === 'string' && file))) {
      try {
        const seen = new Set<string>();
        places[file as string] = mapApi.placesFor(db, file as string, 0, 0).map((place: any) => ({ part: String(place.part), stage: String(place.stage) }))
          .filter((place: any) => !seen.has(place.part + '/' + place.stage) && !!seen.add(place.part + '/' + place.stage));
      } catch { places[file as string] = []; }
    }
    return places;
  }
  const agentParts = (db: any) => new Map<string, any>(db.workflows().map((row: any) => [String(row.id), { id: String(row.id), name: row.name || String(row.id), summary: row.summary || '' }]));
  // A session's words are worth asking for once it has been quiet a minute.
  const AGENT_QUIET_MS = 60_000;
  function agentWordsFor(item: any, db: any, places: any, parts: any) {
    const out: Record<string, any> = {}, wanted: any[] = [];
    item.agentWords ??= new Map();
    for (const session of item.agents.sessions || []) {
      const task = wordsTask(item.agents, session.id, places, parts);
      if (!task) continue;
      let kept = item.agentWords.get(session.id);
      if (kept?.key !== task.key) {
        try { kept = JSON.parse(db.meta('agentWords:' + session.id) || 'null'); } catch { kept = undefined; }
        if (kept?.key === task.key) item.agentWords.set(session.id, kept);
      }
      if (kept?.key === task.key) out[session.id] = kept.words;
      // Asked and failed for this very work: not again until the work changes.
      else if (item.agentWordsFailed?.has(task.key)) continue;
      else if (Date.now() - session.lastEventAt >= AGENT_QUIET_MS || session.state === 'done') wanted.push(task);
      else if (item.agentMode) {
        // Look again once it has been quiet for a minute.
        clearTimeout(item.agentQuiet);
        item.agentQuiet = setTimeout(() => { if (!item.closed && item.agents) postAgents(item); }, session.lastEventAt + AGENT_QUIET_MS - Date.now() + 50);
        item.agentQuiet.unref?.();
      }
    }
    return { words: out, wanted };
  }
  function postAgents(item: any) {
    const db = bins() && item.host && !item.closed ? dbFor(item, false) : undefined;
    if (!db) return;
    const places = agentPlaces(item, db), parts = agentParts(db);
    const { words, wanted } = agentWordsFor(item, db, places, parts);
    const screen = applyWords(item.agents, words, places, parts);
    // What needs the person, decided once (agentwatch/needs.ts): the panel numbers these
    // and the versions view shows the same (stages.needs).
    item.agentNeeds = needsYou(screen.sentences, screen.accepted?.sentences);
    void item.host.postMessage({ type: 'map/agentView', req: 0, agentView: { ...screen, places, needs: item.agentNeeds.map((sentence: any) => sentence.id),
      words: { busy: !!item.agentWordsBusy, ...(item.agentWordsError ? { error: item.agentWordsError } : {}) } } });
    if (item.agentMode && wanted.length && !item.agentWordsBusy) void writeAgentWords(item, wanted);
  }
  // One session at a time, the cheap model, only with a trusted folder.
  async function writeAgentWords(item: any, tasks: any[]) {
    if (!trusted()) return;
    item.agentWordsBusy = true; item.agentWordsError = '';
    postAgents(item);
    try {
      const connection = await request('cheap');
      for (const task of tasks) {
        if (item.closed || !item.agentMode) break;
        const response = await connection.request({ prompt: task.prompt, schema: WORDS_SCHEMA });
        const words = parseWords(response.raw, task);
        if (!words) throw new Error('the answer was not readable');
        const kept = { key: task.key, words };
        item.agentWords.set(task.sessionId, kept);
        try { dbFor(item, false)?.setMeta('agentWords:' + task.sessionId, JSON.stringify(kept)); } catch { /* Kept for this run only. */ }
      }
    } catch (error: any) {
      // Remembered, so a failure is not asked again in a loop (it fails at once with no CLI).
      item.agentWordsFailed ??= new Set();
      for (const task of tasks) if (!item.agentWords.has(task.sessionId) || item.agentWords.get(task.sessionId)?.key !== task.key) item.agentWordsFailed.add(task.key);
      const said = String(error?.message || error);
      item.agentWordsError = engine.isSetupProblem(said) ? NEED_AI_CLI
        : 'Yamori could not write the summary: ' + (said.split('\n')[0] || '').slice(0, 160);
    } finally {
      item.agentWordsBusy = false;
    }
    if (!item.closed) postAgents(item);
  }

  // When the map was last opened (the project's map store): the time before this window's
  // first open is "while you were away" for the timeline (kept for the whole session).
  function noteOpened(item: any) {
    try {
      const db = dbFor(item, false);
      if (!db) return;
      if (item.openedBefore === undefined) item.openedBefore = Number(db.meta('yamoriOpened')) || 0;
      db.setMeta('yamoriOpened', String(Date.now()));
    } catch { /* The timeline starts at the latest change instead. */ }
  }
  // A message from the System tab: errors show in the tab.
  async function message(entry: any, value: any) {
    const item = projectFor(entry);
    if (value?.type === 'ready') { noteOpened(item); watchHead(item); onShow?.(); }
    if (typeof value?.type === 'string' && (value.type.startsWith('agentView/') || SESSION_REQUESTS.has(value.type))) {
      // The agent view opened or closed: words are written only while it is open.
      if (value.type === 'agentView/mode') { item.agentMode = value.open === true; if (item.agentMode && item.agents) postAgents(item); }
      onAgents?.(entry, value);
      return;
    }
    if (layered() && typeof value?.type === 'string' && value.type.startsWith('map/')) { await (CLICKS.has(value.type.slice(4)) && value.ahead !== true ? answering(() => mapRequest(item, value)) : mapRequest(item, value)); return; }
    // Layered: opening the panel is the shell and the System layer, nothing more.
    if (layered() && value?.type === 'ready') { item.error = ''; postShell(item); await mapRequest(item, { type: 'map/system', req: 0, part: item.workflowId }); if (item.agents) postAgents(item); pageUp(item); return; }
    try {
      item.error = ''; await receive(item, value);
      if (['openPart', 'openStage', 'openFile', 'openShared'].includes(value?.type)) noteSelection(item);
      if (item.workflowId && ['openPart', 'ready', 'remapPart', 'upgradeParts', 'describeParts'].includes(value?.type)) await callLinks(item, item.workflowId).catch(() => {});
    }
    catch (error: any) { item.error = error.message; }
    post(item);
  }

  // --- steering: from a request to the steps it touches, then a preview ---
  function hunks(before: any, after: any) {
    const lines = lineDiff(before, after), keep: Set<any> = new Set();
    lines.forEach((line, index) => { if (line.kind !== 'same') for (let i = Math.max(0, index - 2); i <= Math.min(lines.length - 1, index + 2); i++) keep.add(i); });
    const out = []; let last: any = -2;
    for (const index of [...keep].sort((a: any, b: any) => a - b)) { if (index > last + 1 && out.length) out.push({ kind: 'gap', text: '…' }); out.push(lines[index]); last = index; }
    return out;
  }
  function steerState(value: any) {
    return { phase: value.phase, intent: value.intent, id: value.preview?.id || value.applied?.id, message: value.message || '', targets: value.targets || [],
      summary: value.preview?.summary || value.applied?.summary || '',
      files: (value.preview?.files || []).map((entry: any) => ({ file: entry.file, edits: entry.edits, hunks: hunks(entry.before, entry.after) })),
      applied: value.applied ? value.applied.files.map((entry: any) => entry.file) : [] };
  }
  const steerIO = (item: any) => ({ read: (file: any) => map.readSource(item.entry, file), write: (file: any, text: any) => map.writeSource(item.entry, file, text) });
  async function route(item: any, intent: any, scope: any) {
    const db = dbFor(item);
    const { provider, model, request: send } = await request('cheap');
    item.route = { intent, phase: 'routing' }; item.steer = undefined; post(item);
    try {
      const result = await system.routeIntent({ db, graph: item.entry.graph, intent, notes: notesOf(item).systemNotes(), request: send, run: createRun(db, { trigger: 'system.route' }), provider, model, scope: scope?.part && db.workflow(scope.part) ? { part: scope.part } : undefined });
      item.route = { ...result, phase: 'routed' };
    } catch (error) { item.route = undefined; throw error; }
  }
  // Steer sends code to the main model and writes project files: only in a trusted
  // workspace. Giving the change to the agent (a note) stays allowed.
  const trusted = () => trust?.isTrusted() !== false;
  function requireTrust(action: any) { if (!trusted()) throw new Error('Trust this workspace to ' + action + ' with Yamori.'); }
  async function steerPreview(item: any, intent: any, targets: any) {
    requireTrust('preview changes');
    if (item.steerWriting) throw new Error('Wait for the current write to finish.');
    const db = dbFor(item), graph = item.entry.graph, vault = notesOf(item);
    const valid = (targets || []).filter((target: any) => {
      if (target.file) return !!graph.files[target.file];
      if (!db.stage(target.part, target.stage)) return false;
      return target.position === undefined || db.steps(target.part, target.stage).some((step: any) => step.position === target.position && step.symbol === target.symbol);
    });
    if (!valid.length) throw new Error('Pick where the change goes first.');
    // A file target stands for its own functions.
    const fileView = ({ file, symbol, line }: any) => ({ id: 'file', name: file, gist: item.entry.notes?.files?.[file]?.purpose || '', input: '', output: '',
      steps: stages.symbolsOf(graph.files[file]).filter(def => ['function', 'method', 'class'].includes(def.kind)
        && (!symbol || (def.name === symbol && (!line || (def.start || def.line) === line)))).slice(0, 16)
        .map(def => ({ file, symbol: def.name, line_start: def.start || def.line, line_end: def.end || def.line })) });
    const views = valid.map((target: any) => {
      if (target.file) return fileView(target);
      const view = stages.stageView(db, graph, item.entry.explanations, target.part, target.stage);
      return target.position === undefined ? view : { ...view, steps: view.steps.filter((step: any) => step.position === target.position) };
    });
    const view = { ...views[0], name: views.map((entry: any) => entry.name).join(' + '), gist: views.map((entry: any) => entry.name + ': ' + (entry.gist || '')).join(' '), steps: views.flatMap((entry: any) => entry.steps) };
    const notes = [...new Set(valid.flatMap((target: any) => target.file ? stepsOfFile(db, target.file).map((step: any) => vault.constraints(step.part, step.stage)).concat(stepsOfFile(db, target.file).length ? [] : [vault.systemNotes()]) : [vault.constraints(target.part, target.stage)]))].filter(Boolean).join('\n\n');
    item.steerController?.abort();
    const controller = item.steerController = new AbortController();
    const { provider, model, request: send } = await request('main');
    item.steer = { intent, targets: valid, phase: 'previewing' }; post(item);
    try {
      const preview = await steer.previewSteer({ db, view, notes, intent, io: steerIO(item), request: send, run: createRun(db, { trigger: 'system.steer' }), provider, model, workflowId: valid[0].part || stepsOfFile(db, valid[0].file)[0]?.part || null, signal: controller.signal });
      if (controller.signal.aborted) return;
      item.steer = { intent, targets: valid, phase: preview.files.length ? 'preview' : 'empty', preview, message: preview.files.length ? '' : preview.summary || 'No change was proposed.' };
    } catch (error: any) {
      if (!controller.signal.aborted) item.steer = { intent, targets: valid, phase: 'error', message: error.message };
    }
  }
  async function steerApply(item: any) {
    requireTrust('apply changes');
    const preview = item.steer?.preview;
    if (!preview) throw new Error('Preview a change first.');
    const dirty = preview.files.filter((file: any) => map.isDirty(item.entry, file.file)).map((file: any) => file.file);
    if (dirty.length) throw new Error('Save or revert ' + dirty.join(', ') + ' first: the preview is based on the saved file.');
    const applied = await steer.applyAtomic(preview, steerIO(item));
    logRequest(item, item.steer.intent, item.steer.targets, 'applied', applied.files.map((file: any) => file.file));
    item.steer = { ...item.steer, phase: 'applied', applied, preview: undefined };
    item.route = undefined;
    // The applied change goes through the normal update and review.
    for (const file of applied.files) await saved(map.fileUri(item.entry, file.file));
  }
  async function steerUndo(item: any) {
    requireTrust('apply changes');
    const files = await steer.undoAtomic(item.steer?.applied, steerIO(item));
    logRequest(item, item.steer.intent, item.steer.targets, 'undone', files);
    item.steer = { ...item.steer, phase: 'undone', applied: undefined, message: 'Undone: ' + files.join(', ') + ' are back as they were.' };
    for (const file of files) await saved(map.fileUri(item.entry, file));
  }
  // Every request is remembered in the notes by itself: nothing to write by hand.
  function logRequest(item: any, intent: any, targets: any, outcome: any, files = []) {
    const db = dbFor(item), request = { intent: String(intent || ''), targets: targets || [], outcome, files };
    if (!request.intent) return;
    db.addRequest(request);
    try { notesOf(item).appendRequest(db, request); } catch { /* The request still shows in the History. */ }
  }
  const stepsOfFile = (db: any, file: any) => db.all('SELECT DISTINCT workflow_id AS part, stage_id AS stage FROM steps WHERE file = ?', file);
  // Leave the request for the next agent run instead (no AI call).
  function handToAgent(item: any, intent: any, targets: any) {
    if (item.steerWriting) throw new Error('Wait for the current write to finish.');
    const db = dbFor(item), vault = notesOf(item), text = String(intent || '').trim();
    if (!text) throw new Error('Say what should change.');
    const expanded = (targets || []).flatMap((target: any) => target.file ? stepsOfFile(db, target.file) : target.part && !target.stage ? db.stages(target.part).map((stage: any) => ({ part: target.part, stage: stage.id })) : [target]);
    const valid = expanded.filter((target: any) => db.stage(target.part, target.stage));
    if (valid.length) for (const target of [...new Map<any, any>(valid.map((target: any) => [target.part + '/' + target.stage, target])).values()]) vault.addNote(db, target.part, target.stage, 'To do: ' + text, { author: 'You' });
    else vault.addSystemNote(db, 'To do: ' + text, { author: 'You' });
    logRequest(item, text, valid.length ? valid : targets, 'given to your agent');
    item.route = undefined;
    item.steer = { intent: text, targets: valid, phase: 'saved', message: 'Saved as a to-do in ' + (valid.length ? 'the notes of ' + valid.map((target: any) => db.stage(target.part, target.stage).name).join(', ') : 'the system notes') + '. Your agents read it before they work on that code.' };
  }

  const MUTATIONS = new Set(['rename', 'describeStep', 'pin', 'merge', 'move', 'refresh', 'refreshPart', 'refreshStage', 'handToAgent', 'steerApply', 'steerUndo']);
  async function receive(item: any, value: any) {
    if (!value || typeof value.type !== 'string') return;
    await handle(item, value);
    if (MUTATIONS.has(value.type)) sync(item);
  }
  async function handle(item: any, message: any) {
    const db = () => dbFor(item);
    const part = typeof message.part === 'string' ? message.part : item.workflowId;
    switch (message.type) {
      // The page (re)loaded: changes committed since are settled first.
      case 'ready': if (await settlePending(item)) post(item); void askAboutBehaviour(item); break;
      case 'buildSystem': await buildSystem(item, { force: !!message.force }); break;
      case 'describeParts': await describeParts(item, message.id ? [message.id] : system.systemView(dbFor(item), item.entry.graph || { files: {} }).parts.filter((part: any) => part.undescribed).map((part: any) => part.id)); break;
      case 'remapPart': await remapParts(item, [message.id || item.workflowId].filter(Boolean)); break;
      case 'upgradeParts': await remapParts(item, system.systemView(dbFor(item), item.entry.graph || { files: {} }).parts.filter((part: any) => part.outdated).map((part: any) => part.id)); break;
      case 'openPart': item.workflowId = typeof message.id === 'string' && message.id ? message.id : undefined; item.open = undefined; item.file = undefined; item.shared = undefined; if (item.workflowId) db().setMeta('last_workflow', item.workflowId); break;
      case 'openStage': item.workflowId = part; item.open = typeof message.id === 'string' && message.id ? message.id : undefined; break;
      case 'openFile': item.file = typeof message.file === 'string' && message.file ? message.file : undefined; break;
      case 'openShared': item.shared = typeof message.id === 'string' && message.id ? message.id : undefined; item.workflowId = undefined; item.open = undefined; item.file = undefined; break;
      case 'refresh': await updateChanged(item, { trigger: 'system.update' }); break;
      case 'refreshPart': await updateChanged(item, { trigger: 'system.update', workflows: [part] }); break;
      case 'refreshStage': await updateChanged(item, { trigger: 'system.update', stageId: message.stage, workflows: [part] }); break;
      // Approve on the plan view: your agent, in the editor's terminal, does the plan.
      case 'planApprove': if (typeof message.plan === 'string') await map.planApprove?.(item.entry, message.plan); break;
      // The bins map's Plan view: a note on a plan step, and its proposed pseudocode.
      case 'planNote': if (typeof message.step === 'string') await map.planNote?.(item.entry, message.step, String(message.note ?? '').slice(0, 2000)); break;
      case 'planDetail': if (typeof message.step === 'string') await map.planDetail?.(item.entry, message.step); break;
      // Delete the plan (from the map's plan view).
      case 'planDelete': if (typeof message.plan === 'string') await map.planDelete?.(item.entry, message.plan); break;
      case 'jump': await map.reveal(item.entry, message.file, message.line, { preserveFocus: !!message.preserveFocus, endLine: Number(message.endLine) || undefined }); break;
      case 'flow': await map.openFlow(item.entry, message.file, message.line); break;
      case 'rename': {
        const current = db().stage(part, message.stage);
        const name = await ui.input({ title: 'Rename this step', value: current?.name || '', prompt: 'Renamed steps stay as you set them when the map updates.' });
        if (name?.trim()) stages.renameStage(db(), part, message.stage, name);
        break;
      }
      // A step's description, written by you on the map: it stays when the map updates.
      case 'describeStep': {
        if (typeof message.file !== 'string' || typeof message.symbol !== 'string' || typeof message.what !== 'string') break;
        stages.describeStep(db(), part, { file: message.file, symbol: message.symbol }, message.what.slice(0, 2000), 'founder');
        break;
      }
      case 'pin': { const current = db().stage(part, message.stage); stages.pinStage(db(), part, message.stage, !current?.pinned); break; }
      case 'merge': {
        const others = db().stages(part).filter((stage: any) => stage.id !== message.stage);
        const pick = await ui.pick(others.map((stage: any) => ({ label: stage.name, id: stage.id })), { title: 'Merge which step into this one?' });
        if (pick) stages.mergeStages(db(), part, message.stage, pick.id);
        break;
      }
      case 'move': {
        let newName;
        if (!message.to) { newName = await ui.input({ title: 'Name the new step', prompt: 'This code moves into a new step after this one.' }); if (!newName?.trim()) break; }
        const target = stages.moveStep(db(), part, { from: message.stage, position: message.position, to: message.to || undefined, newName });
        item.open = db().stage(part, message.stage) ? message.stage : target;
        break;
      }
      // Expand all, one row, the zoom and the open frames of one part (small, numbers and ids only).
      case 'mapView': {
        const part = String(message.part || ''), value = message.value;
        if (!part || !db().workflow(part) || !value || typeof value !== 'object') break;
        const num = (v: any) => Number.isFinite(v) ? Math.round(v * 10000) / 10000 : undefined;
        const clean = { v: Number(value.v) || 0, expanded: !!value.expanded, oneRow: !!value.oneRow, k: num(value.k), x: num(value.x), y: num(value.y), open: Array.isArray(value.open) ? value.open.filter((id: any) => typeof id === 'string').slice(0, 200).map((id: any) => id.slice(0, 200)) : [] };
        db().setMeta('map_view:' + part, JSON.stringify(clean));
        break;
      }
      // The one-time "Layout reset for the new map" notice was seen: the old boxes go.
      case 'mapLayoutNotice': { const layouts = layoutsFor(item); for (const key of Object.keys(layouts)) if (key.startsWith('pflow:')) delete layouts[key]; db().setMeta('layouts', JSON.stringify(layouts)); db().setMeta('map_layout_notice', '1'); break; }
      case 'addNote': notesOf(item).addNote(db(), part, message.stage, message.text, { author: 'You' }); break;
      case 'addSystemNote': notesOf(item).addSystemNote(db(), message.text, { author: 'You' }); break;
      case 'openNote': {
        const vault = notesOf(item);
        const file = message.stage ? vault.findStageNote(part, message.stage) : vault.systemFile();
        if (!file || !fs.existsSync(file)) break;
        // In Obsidian when the notes live in a vault; otherwise beside the code.
        if (vault.obsidian && ui.openExternal && await ui.openExternal('obsidian://open?path=' + encodeURIComponent(file))) break;
        await ui.openFile(file, { preview: true, column: map.sourceColumn?.(item.entry) });
        break;
      }
      case 'moveNotes': { const moved = moveNotes(item); item.notice = 'Moved ' + moved.copied + ' notes to ' + item.vault.dir + (moved.updated ? '; ' + moved.updated + ' that held only Yamori’s own text are updated there in place' : '') + (moved.joined ? '; ' + moved.joined + (moved.joined === 1 ? ' day’s log was' : ' days’ logs were') + ' joined with the one there' : '') + (moved.kept ? '; ' + moved.kept + ' with your text in both folders were kept side by side' : '') + '. The old folder was renamed, not deleted.'; sync(item); break; }
      case 'keepNotes': { const from = item.vaultMove?.from; item.keptNotes = from; item.vaultMove = undefined; sync(item); if (from) item.notice = 'Notes go to ' + item.vault.dir + ' from now on; ' + from + ' is left as it was.'; break; }
      case 'useVault': {
        const vaultPath = item.vaultSuggestion; if (!vaultPath) break;
        const dir = vaultRoot({ vaultPath, root: item.root });
        fs.mkdirSync(dir, { recursive: true });
        writeProjectConfig(item.root, { vaultDir: dir }); item.vaultSuggestion = undefined;
        vaultFor(item); break;
      }
      case 'dismissVault': item.vaultSuggestion = undefined; break;
      case 'syncNotes': sync(item, { take: true }); if (item.lastSync && !item.lastSync.error) item.notice = 'Notes updated' + (notesOf(item).obsidian ? ' in Obsidian' : '') + ': ' + item.lastSync.notes + ' notes in ' + notesOf(item).dir + '.'; break;
      case 'revealNotes': if (fs.existsSync(notesOf(item).dir)) await ui.revealInOS?.(notesOf(item).dir); break;
      case 'notesSettings': await ui.openSettings?.('yamori.obsidian'); break;
      case 'route': await route(item, typeof message.intent === 'string' ? message.intent.trim() : '', message.scope); break;
      case 'routeCancel': item.route = undefined; item.steer = undefined; item.steerController?.abort(); break;
      case 'steerPreview': await steerPreview(item, String(message.intent || '').trim(), message.targets); break;
      case 'steerApply':
      case 'steerUndo': {
        if (item.steerWriting) break;
        if (map.canApplySteer === false) throw new Error('Apply or undo this change in the Yamori editor extension.');
        const apply = message.type === 'steerApply';
        const expected = apply ? item.steer?.preview?.id : item.steer?.applied?.id;
        if (message.id && expected !== message.id) throw new Error('This change has expired. Preview it again.');
        item.steerWriting = true;
        try { if (apply) await steerApply(item); else await steerUndo(item); } finally { item.steerWriting = false; }
        break;
      }
      case 'steerCancel': if (!item.steerWriting) { item.steerController?.abort(); item.steer = undefined; } break;
      case 'steerDiff': { const file = item.steer?.preview?.files.find((entry: any) => entry.file === message.file); if (file) await map.openProposed(item.entry, file.file, file.after, item.steer.preview.summary); break; }
      case 'handToAgent': handToAgent(item, message.intent, message.targets); break;
      // Yamori asks: ask about a change when at least this many functions run it (new commits).
      case 'asksMin': {
        const value = Math.round(Number(message.value));
        if (!trusted() || !Number.isFinite(value) || value < 1 || value > 500) break;
        dbFor(item).setMeta(MIN_KEY, String(value));
        break;
      }
      case 'watchQuestion': {
        const questions = asksStore(item);
        const action = message.action;
        // A question in Yamori asks: yes (intended), ask (typed into your agent's prompt with
        // the commit and its words), or dismiss.
        if (!questions || !['yes', 'ask', 'dismiss'].includes(action)) break;
        const row = questions.settle(Number(message.id), action);
        if (!row) break;
        db().bumpRev();
        if (action === 'ask') {
          // A commit's behaviour change: its words (else the plain sentence), and the commit.
          const { origin, behaviour } = row.detail || {};
          const said = behaviour ? new WordsStore(item.root).get(wordsKey(behaviour, origin)) : undefined;
          const from = origin?.commit ? `Commit ${String(origin.commit).slice(0, 7)}${origin.subject ? ` ("${origin.subject}")` : ''}${origin.author && !origin.mine ? ` by ${origin.author}` : ''}: ` : '';
          await map.openAgentSession?.(item.entry, { prefill: (from + [said?.message || row.text, said?.question].filter(Boolean).join(' ')).slice(0, 600) })?.catch(() => {});
        }
        break;
      }
      case 'agentSession': await map.openAgentSession?.(item.entry, { prefill: typeof message.prefill === 'string' ? message.prefill.slice(0, 300) : '' })?.catch(() => {}); break;
      case 'layout': {
        const layouts = layoutsFor(item), key = String(message.key || '').slice(0, 200);
        if (!key) break;
        if (message.reset) delete layouts[key];
        // The whole arrangement of one map mode at once (unknown ids already dropped).
        else if (message.all && typeof message.all === 'object') layouts[key] = Object.fromEntries(Object.entries(message.all).filter(([, at]: any) => Number.isFinite(at?.x) && Number.isFinite(at?.y)).slice(0, 2000).map(([id, at]: any) => [String(id).slice(0, 300), { x: Math.round(at.x), y: Math.round(at.y) }]));
        else if (typeof message.id === 'string' && Number.isFinite(message.x) && Number.isFinite(message.y)) layouts[key] = { ...(layouts[key] || {}), [message.id]: { x: Math.round(message.x), y: Math.round(message.y) } };
        dbFor(item).setMeta('layouts', JSON.stringify(layouts));
        break;
      }
      default: await extensions.receive?.(item, message);
    }
  }

  // --- mapping the whole system ---
  // Map one part (or every outdated part) again, deeply, keeping the parts as they are.
  async function remapParts(item: any, ids: any) {
    const entry = item.entry = await map.ensureGraph(item.entry), db = dbFor(item);
    // A part already being mapped again is not started twice (a second click, another window).
    item.remapping ||= new Set();
    const parts = ids.map((id: any) => db.workflow(id)).filter((part: any) => part && !item.remapping.has(part.id));
    if (!parts.length) { if (ids.length) { item.notice = 'Already mapping that part again.'; post(item); } return; }
    for (const part of parts) item.remapping.add(part.id);
    try { await remapNow(item, entry, db, parts); } finally { for (const part of parts) item.remapping.delete(part.id); }
  }
  async function remapNow(item: any, entry: any, db: any, parts: any) {
    const { provider, model, request: send } = await request('cheap');
    const run = createRun(db, { trigger: 'system.remap' });
    let done = 0; const failed: any = [];
    await busy(item, 'Mapping ' + (parts.length === 1 ? (parts[0].name || parts[0].id) : parts.length + ' parts') + ' again…', async () => {
      await Promise.all(parts.map(async (part: any) => {
        try {
          const result: any = await stages.generateWorkflow({ db, graph: entry.graph, notes: entry.notes, explanations: entry.explanations, entryFile: part.entry_file, entrySymbol: part.entry_symbol, id: part.id, request: send, run, provider, model, headSha: await head(item), force: true,
            readText: (file: any) => map.readSource(entry, file), scope: system.areasOf(entry.graph).find(area => area.folder === part.folder)?.files, part: { name: part.name, does: part.summary },
            onProgress: (text: any) => { item.busy = (parts.length > 1 ? (part.name || part.id) + ': ' : '') + text; post(item); } });
          if (result.failed?.length) failed.push((part.name || part.id) + ': ' + result.failed.length + ' stage(s) not described (' + result.failed[0].replace(/^[^:]+: /, '').slice(0, 120) + ')');
        } catch (error: any) { failed.push((part.name || part.id) + ': ' + error.message); }
        item.busy = 'Mapped ' + (++done) + ' of ' + parts.length + '…'; post(item);
      }));
      sync(item);
    });
    item.notice = failed.length ? 'Not mapped: ' + failed.join('; ') : 'Mapped again: inner steps and key behaviors are on the diagrams.';
  }
  // Finish what a run left undescribed: only step writers, no re-planning.
  async function describeParts(item: any, ids: any) {
    const entry = item.entry = await map.ensureGraph(item.entry), db = dbFor(item);
    const parts = ids.map((id: any) => db.workflow(id)).filter(Boolean);
    const { provider, model, request: send } = await request('cheap');
    const run = createRun(db, { trigger: 'system.describe' });
    let described = 0; const failed: any = [];
    await busy(item, 'Describing the missing steps…', async () => {
      await Promise.all(parts.map(async (part: any) => {
        try {
          const result = await stages.describeMissing({ db, graph: entry.graph, explanations: entry.explanations, workflowId: part.id, request: send, run, provider, model, readText: (file: any) => map.readSource(entry, file), part: { name: part.name, does: part.summary } });
          described += result.described; failed.push(...result.failed.map((reason: any) => (part.name || part.id) + ' · ' + reason));
        } catch (error: any) { failed.push((part.name || part.id) + ': ' + error.message); }
        post(item);
      }));
      sync(item);
    });
    item.notice = failed.length ? 'Described ' + described + ' steps; not done: ' + failed.slice(0, 3).join('; ') : 'Described ' + described + ' steps.';
  }
  async function buildSystem(item: any, { force = false, confirm = false }: any = {}) {
    const entry = item.entry = await map.ensureGraph(item.entry);
    const db = dbFor(item);
    if (confirm && !db.workflows().length) {
      const texts = await readTexts(item, Object.keys(entry.graph.files).filter(file => !entry.graph.files[file].test && !entry.graph.files[file].contextFile).slice(0, 800));
      const estimate = system.estimateSystem({ graph: entry.graph, notes: entry.notes, explanations: entry.explanations, texts, deep: true });
      const pick = await ui.confirm(`Map how ${path.basename(item.root)} works? Yamori finds its parts and their steps: about ${estimate.calls} AI calls, ${estimate.tokens.toLocaleString()} tokens.`, 'Map it');
      if (pick !== 'Map it') return;
    }
    // The AI calls at work, each on what it says it works on (a part, a stage, its files):
    // the map's geckos go there. Changes reach the page at most every 120 ms.
    const jobs = new Map<number, any>();
    let jobCount = 0, pending: any;
    const showJobs = () => {
      if (!item.mapping) return;
      item.mapping = { ...item.mapping, jobs: [...jobs.values()] };
      if (!pending) pending = setTimeout(() => { pending = undefined; if (item.mapping) post(item); }, 120);
    };
    const onCall = (about: any) => {
      if (!about || typeof about !== 'object') return undefined;
      const id = ++jobCount;
      jobs.set(id, { id, kind: String(about.kind || 'work'), ...(about.workflowId ? { part: String(about.workflowId) } : {}), ...(about.part ? { partName: String(about.part) } : {}),
        ...(about.stageId ? { stage: String(about.stageId), stageName: String(about.stage || '') } : {}),
        files: (Array.isArray(about.files) ? about.files : []).slice(0, 12).map(String), ...(Array.isArray(about.symbols) ? { symbols: about.symbols.slice(0, 6).map(String) } : {}) });
      showJobs();
      return () => { jobs.delete(id); showJobs(); };
    };
    const { provider, model, request: send } = await request('cheap', { onCall });
    item.mapping = { phase: 'finding', done: 0, total: 0, jobs: [] };
    await busy(item, 'Finding the parts of your system…', async () => {
      const texts = await readTexts(item, system.readFiles(entry.graph));
      // You asked for the map after seeing its estimate: it is logged, not capped.
      const run = createRun(db, { trigger: 'system.map' });
      const result = await system.buildSystem({ db, graph: entry.graph, notes: entry.notes, explanations: entry.explanations, texts, request: send, run, provider, model, headSha: await head(item), project: path.basename(item.root), force,
        readText: (file: any) => map.readSource(entry, file),
        onProgress: (text: any, progress: any) => { item.busy = text; if (progress && item.mapping) item.mapping = { ...item.mapping, ...progress }; post(item); } });
      item.notice = result.failed.length ? 'Some parts could not be mapped: ' + result.failed.map((entry: any) => entry.part + ' (' + entry.reason + ')').join('; ') : result.calls ? '' : 'Nothing changed since the map was made: no AI call.';
      notesOf(item); sync(item);
    });
  }
  async function updateChanged(item: any, { trigger, stageId, signal, workflows, quiet = false }: any = {}) {
    const db = dbFor(item), entry = item.entry;
    await reconcile(item);
    markChanged(item);
    const targets = workflows || db.workflows().map((workflow: any) => workflow.id).filter((id: any) => db.staleStages(id).length);
    if (!targets.length) { sync(item); item.notice = 'Everything is up to date: no code changed since the last update.' + syncLine(item); return { calls: 0 }; }
    const { provider, model, request: send } = await request('cheap');
    const readExcerpt = async (file: any, from: any, to: any) => { try { return (await map.readSource(entry, file)).split('\n').slice(from - 1, to).map((line: any, index: any) => (from + index) + ': ' + line).join('\n'); } catch { return undefined; } };
    const run = createRun(db, { trigger });
    let calls = 0; const skipped: any = [];
    await busy(item, 'Updating the steps whose code changed…', async () => {
      for (const workflowId of targets) {
        // A function's text at the map's base commit (git, no AI call).
        const readBefore = async (file: any, symbol: any) => {
          const base = db.workflow(workflowId)?.base_sha;
          if (!base || !map.readAtCommit) return undefined;
          const text = await map.readAtCommit(entry, base, file);
          const def = text && await map.findDefinition(file, text, symbol);
          return def && text.split('\n').slice(def.from - 1, Math.min(def.to, def.from + 60)).map((line: any, index: any) => (def.from + index) + ': ' + line).join('\n');
        };
        const common = { db, graph: entry.graph, notes: entry.notes, explanations: entry.explanations, workflowId, request: send, run, provider, model, headSha: await head(item), readExcerpt, readBefore, readText: (file: any) => textOf(item, file), signal };
        if (stageId) { calls += (await stages.refreshStage({ ...common, stageId })).calls; continue; }
        const result = await stages.refreshStale(common);
        calls += result.calls; skipped.push(...result.skipped);
      }
      await settlePending(item);
      sync(item);
    });
    // A background run says nothing unless something went wrong; the map shows its result.
    if (!quiet || skipped.length) item.notice = skipped.length ? skipped[0].reason : 'Updated ' + calls + ' step' + (calls === 1 ? '' : 's') + ' whose code changed.' + syncLine(item);
    return { calls, skipped };
  }
  async function busy(item: any, label: any, work: any) {
    item.busy = label; post(item);
    try { return await work(); } finally { item.busy = ''; item.mapping = undefined; post(item); }
  }

  // --- saves: hash, mark stale, then (after the burst settles) update ---
  async function saved(uri: any) {
    if (uri?.scheme !== 'file' || !available()) return;
    // Most saves are in projects without a map: one stat, no store load.
    const root = map.rootFor?.(uri);
    if (root && !fs.existsSync(dbPath(root)) && ![...projects.values()].some(item => item.db && uri.fsPath.startsWith(item.root + path.sep))) return;
    const entry = await map.entryForFile(uri).catch(() => undefined);
    if (!entry) return;
    const item = projectFor(entry), db = dbFor(item, false);
    const rel = map.relative(entry, uri);
    if (!db || !rel || rel.startsWith('.yamori/')) return;
    // Code off the map still feeds how parts call each other and the logic marks: it is read
    // again once edits pause, then the wiring catches up in the background.
    if (!db.all('SELECT 1 FROM files WHERE path = ? LIMIT 1', rel).length) { codeChanged(item, rel); return; }
    item.scheduler.saved(rel);
    // Still being edited: a waiting background update waits for quiet again.
    if (item.auto?.timer) armAuto(item, timing.autoQuiet);
    post(item);
  }
  // Edits to code the map does not hold: gathered, then read again in one go after a pause
  // (a commit or a checkout touching many files is one rescan), and the wiring refreshed.
  function codeChanged(item: any, rel: string) {
    if (!item.wiring && !item.wiringRun) return;
    (item.codeDirty ??= new Set()).add(rel);
    clearTimeout(item.codeTimer);
    item.codeTimer = setTimeout(async () => {
      const files = [...item.codeDirty];
      item.codeDirty.clear();
      try {
        if (!item.entry.graph) await map.ensureGraph(item.entry);
        item.entry = await map.rescanFiles(item.entry, files);
        void wiringFor(item, dbFor(item, false), item.entry.graph).catch(() => undefined);
      } catch { /* The next save tries again. */ }
    }, timing.codeQuiet);
    item.codeTimer.unref?.();
  }
  async function settled(item: any, files: any, signal: any) {
    const db = dbFor(item);
    if (!item.entry.graph) await map.ensureGraph(item.entry);
    const entry = item.entry = await map.rescanFiles(item.entry, files);
    // How parts call each other and the logic marks catch up in the background (no AI).
    void wiringFor(item, db, entry.graph).catch(() => undefined);
    // Hashing and marking stale cost no AI: done even when a newer save interrupts,
    // so no changed file is ever left unmarked. Only the model work below waits.
    const affected = new Set();
    // Only stages whose own steps' code changed (the rest of the file can change freely).
    for (const file of files) for (const stage of stages.fileChanged(db, file, entry.graph.files[file]?.hash || 'removed', stages.codeOf(entry.graph.files[file], textOf(item, file)))) affected.add(stage.workflow_id);
    // The trust marks: when each mapped file changed since the map read it (staleness.ts).
    try { if (stampFiles(item, db, files)) db.bumpRev(); } catch { /* Marks follow on the next save. */ }
    if (signal.aborted) return;
    sync(item);
    post(item);
    if (signal.aborted) return;
    // Lines, moves, functions a step in these files newly calls, and stages whose change
    // was only comments or names (no git, no model).
    const reconciled = await reconcile(item, files);
    for (const id of reconciled?.stale || []) affected.add(id);
    for (const id of [...affected]) if (!db.staleStages(id as string).length) affected.delete(id);
    for (const file of files) if (pseudocodeDue(item, file)) item.auto.files.add(file);
    if (!affected.size && !item.auto.files.size) return;
    queueAuto(item, [...affected] as string[]);
  }
  // A changed file whose saved pseudocode has block hashes and no longer matches the code:
  // its changed blocks are rewritten in the background.
  function pseudocodeDue(item: any, file: string) {
    if (setting('autoRefresh', 'changedBlocks') === 'off' || !map.saveExplanation) return false;
    const saved = item.entry.explanations?.[file]?.logic, text = textOf(item, file);
    if (!saved?.sections?.some((section: any) => section.code) || text === undefined) return false;
    if (saved.hash === stages.contentHash(text)) return false;
    return true;
  }

  // What the map shows about background updates: waiting (and until when), or why not.
  function backgroundState(item: any) {
    const auto = item.auto ? autoState(item) : undefined;
    if (!auto) return undefined;
    return { on: autoUpdate(), waiting: !!auto.timer, dueAt: auto.dueAt, queued: [...auto.workflows], files: [...auto.files], blocked: auto.blocked, limit: auto.limit, error: auto.error, last: auto.last, perHour: timing.autoCallsPerHour, perDay: perDay(), today: auto.day.length };
  }
  // --- background updates: once the code has settled ---
  // A save marks stages at once (no AI). The model update waits until the project has been
  // quiet for timing.autoQuiet (an agent's `done` ends the wait), no git operation is
  // running, and fewer than timing.autoCallsPerHour background calls were made in the
  // last hour. Otherwise the stage keeps its Update button, with the reason.
  // Background calls in the last day, kept in the map's database so a reload does not reset
  // the daily cap (meta: not map data, no revision bump).
  function autoState(item: any) {
    const auto = item.auto;
    if (!auto.loaded) {
      auto.loaded = true;
      try {
        const kept = JSON.parse(dbFor(item, false)?.meta('auto_calls') || '[]');
        if (Array.isArray(kept)) { auto.day = [...kept.filter(Number.isFinite), ...auto.day].sort((a, b) => a - b); auto.calls = auto.day.filter((at: number) => at > Date.now() - 3600_000); }
      } catch { /* Counted from now. */ }
    }
    const hour = Date.now() - 3600_000, day = Date.now() - 86_400_000;
    auto.calls = auto.calls.filter((at: number) => at > hour);
    auto.day = auto.day.filter((at: number) => at > day);
    return auto;
  }
  function armAuto(item: any, ms: number) {
    const auto = item.auto;
    clearTimeout(auto.timer);
    auto.timer = setTimeout(() => void runAuto(item), ms);
    auto.timer.unref?.();
    auto.dueAt = Date.now() + ms;
  }
  // The most background calls a day (pseudocode and map together).
  const perDay = () => Math.max(1, Number(setting('aiCallsPerDay', timing.autoCallsPerDay)) || timing.autoCallsPerDay);
  const spent = (auto: any) => auto.calls.length >= timing.autoCallsPerHour ? 'hour' : auto.day.length >= perDay() ? 'day' : undefined;
  function spend(item: any, calls: number) {
    const auto = autoState(item);
    if (!calls) return;
    for (let n = 0; n < calls; n++) { auto.calls.push(Date.now()); auto.day.push(Date.now()); }
    try { dbFor(item, false)?.setMeta('auto_calls', JSON.stringify(auto.day)); } catch { /* Kept in memory. */ }
  }
  function queueAuto(item: any, workflows: string[]) {
    const auto = autoState(item);
    for (const id of workflows) auto.workflows.add(id);
    if (!autoUpdate()) { auto.blocked = 'off'; post(item); return; }
    if (auto.blocked !== 'budget') auto.blocked = undefined;
    armAuto(item, auto.soon ? 0 : timing.autoQuiet);
    post(item);
  }
  function agentFinished(item: any) {
    item.scheduler.done();
    item.auto.soon = true;
    if (item.auto.timer) armAuto(item, 0);
  }
  // Files on screen first, then the most central (graph rank), then the rest.
  function priority(item: any, file: string) {
    let open = false;
    try { open = !!map.isOpen?.(item.entry, file); } catch { /* Rank only. */ }
    return (open ? 0 : 10) - Math.min(9, Number(item.entry.graph?.files?.[file]?.rank || 0) * 9);
  }
  // One file's changed pseudocode blocks: the quick model for small blocks (checked, the main
  // model again if the check fails), never a whole-file rewrite (that stays an explicit
  // Describe). Saved through the host, which tells the open views.
  async function patchFile(item: any, rel: string) {
    const entry = item.entry, saved = entry.explanations?.[rel]?.logic, record = entry.graph?.files?.[rel], text = textOf(item, rel);
    if (!saved || !record || text === undefined) return { calls: 0 };
    const main = await map.connection('main');
    const quick = setting('autoRefreshModel', 'quick') === 'main' ? undefined : await map.connection('cheap').catch(() => undefined);
    const known = (() => { try { return project.projectNames(entry.graph, entry.notes); } catch { return []; } })();
    const result = await patchBlocks({ rel, root: item.root, text, language: record.language, saved, defs: [...(record.defs || []), ...(record.blocks || [])], main, ...(quick ? { quick } : {}), known, parallel: Number(setting('parallelRequests', 6)) || 6 });
    if (result.kind === 'full') return { calls: 0 };
    await map.saveExplanation(entry, rel, result.value);
    if (result.calls) dbFor(item, false)?.logCall({ trigger: 'system.auto', model: result.model || quick?.model || main?.model || null, estimated: true, note: rel + ' · ' + result.stale + ' changed block' + (result.stale === 1 ? '' : 's') + (result.quick ? ' · ' + (result.quick - result.retried) + ' on the quick model' : '') + (result.retried ? ' · ' + result.retried + ' again on the main model' : ''), at: new Date() });
    return { calls: result.calls };
  }
  async function runAuto(item: any) {
    const auto = autoState(item);
    auto.timer = undefined; auto.dueAt = undefined; auto.soon = false;
    if ((!auto.workflows.size && !auto.files.size) || item.closed) return;
    // Still being edited (a newer save is waiting), mid-rebase, or another job running: later.
    if (item.scheduler.pending.length || item.scheduler.busy || item.busy || await gitOperationInProgress(path.join(item.root, '.')).catch(() => false)) {
      armAuto(item, timing.autoQuiet);
      return;
    }
    if (!autoUpdate()) { auto.blocked = 'off'; post(item); return; }
    const waitFor = (auto: any) => { const over = spent(auto); auto.blocked = 'budget'; auto.limit = over; post(item); armAuto(item, Math.max(60_000, (over === 'day' ? auto.day[0] + 86_400_000 : auto.calls[0] + 3600_000) - Date.now())); };
    if (spent(auto)) { waitFor(auto); return; }
    // Pseudocode first (most important files first), so the map's update reads it fresh.
    const files = [...auto.files].sort((a, b) => priority(item, a) - priority(item, b)), failed: string[] = [];
    auto.files.clear();
    for (const [index, file] of files.entries()) {
      if (spent(auto)) { for (const rest of files.slice(index)) auto.files.add(rest); waitFor(auto); return; }
      try {
        auto.running = patchFile(item, file);
        spend(item, (await auto.running)?.calls || 0);
        auto.failures.delete(file);
      } catch (error: any) {
        // One file failing does not stop the others; it gets one more try later. The
        // calls it made before failing still count.
        spend(item, Number(error?.calls) || 0);
        if (error?.calls) try { dbFor(item, false)?.logCall({ trigger: 'system.auto', model: null, estimated: true, note: file + ' · failed after ' + error.calls + ' call' + (error.calls === 1 ? '' : 's'), at: new Date() }); } catch { /* The count is kept. */ }
        auto.error = file + ': ' + (error?.message || String(error));
        const tries = (auto.failures.get(file) || 0) + 1;
        auto.failures.set(file, tries);
        if (tries < 2) failed.push(file);
      }
    }
    for (const file of failed) auto.files.add(file);
    if (spent(auto) && auto.workflows.size) { waitFor(auto); return; }
    const db = dbFor(item, false);
    const workflows = [...auto.workflows].filter((id) => db?.staleStages(id).length);
    auto.workflows.clear();
    const later = () => { if (auto.files.size && !auto.timer) armAuto(item, timing.autoQuiet); };
    if (!workflows.length) { later(); post(item); return; }
    try {
      auto.running = updateChanged(item, { trigger: 'system.auto', workflows, quiet: true });
      const result: any = await auto.running;
      spend(item, result?.calls || 0);
      auto.blocked = undefined; auto.limit = undefined;
      if (!failed.length) auto.error = undefined;
      auto.last = { at: Date.now(), calls: result?.calls || 0 };
    } catch (error: any) {
      auto.blocked = 'error'; auto.error = error?.message || String(error);
    }
    later();
    post(item);
  }

  return {
    show: async (entry: any, options?: any) => show(await map.ensureGraph(entry), options),
    // The map at a file's line: the step that holds it.
    async openAt(entry: any, { file, line }: any = {}) {
      const item = await show(await map.ensureGraph(entry));
      if (typeof file === 'string' && file) landOn(item, landingOf(item, file, Number(line) || 1));
      return item;
    },
    // Another process changed the map (an agent's note, a decision in the CLI): post the
    // panel again; the moved revision makes it ask for the layers it shows.
    external(entry: any, _event: any) {
      const item = projects.get(entry.root.toString());
      if (!item || item.closed || !item.host) return;
      post(item);
    },
    attach, detach, message, reveal,
    // The project was read again behind an open map, and its code had changed (files edited while
    // the map was closed): the map shown from what was saved catches up.
    async graphRead(entry: any) {
      const item = projects.get(entry.root.toString());
      if (!item?.host || item.closed) return;
      await markSinceRead(item);
      void wiringFor(item, dbFor(item, false), item.entry.graph).catch(() => undefined);
      if (item.host && !item.closed) post(item);
    },
    // Command palette: map the whole system, with one confirmation.
    fromEntry: async (entry: any) => { const item = projectFor(entry); await show(entry); await buildSystem(item, { confirm: true }); post(item); },
    regenerate: async (entry: any) => { const item = projectFor(entry); await show(entry); await buildSystem(item, { force: true }); post(item); },
    saved, updateChanged, post, state, projectFor, dbFor, vaultFor, sync, vaultChanged, request, busy, moveNotes, editorMoved,
    // Yamori: Reset map layout — every saved arrangement of the open part (or all parts).
    resetMapLayout(entry: any) {
      const item = projectFor(entry), db = dbFor(item, false); if (!db) return;
      const layouts = layoutsFor(item), prefix = item.workflowId ? 'map:' + item.workflowId + ':' : 'map:';
      for (const key of Object.keys(layouts)) if (key.startsWith(prefix)) delete layouts[key];
      // The bins map's places are the project's, one arrangement: they go too.
      delete layouts.bins;
      db.setMeta('layouts', JSON.stringify(layouts));
      if (item.host) void item.host.postMessage({ type: 'map/layoutReset', part: item.workflowId || '' });
    },
    // Pseudocode for a file is being written (Describe): progress for the map, then done
    // (yamori.map.bins only; the layered map is untouched). The bins map shows it in the file's bin and asks again for the step when it lands.
    describing(entry: any, file: any, progress: any = {}) {
      const item = projects.get(entry.root.toString());
      if (bins() && item?.host && typeof file === 'string') void item.host.postMessage({ type: 'map/describe', req: 0, file, ...(progress && typeof progress === 'object' ? { phase: String(progress.phase || 'writing'), words: Number(progress.words) || 0, ...(progress.detail ? { detail: String(progress.detail).slice(0, 120) } : {}), ...(progress.error ? { error: String(progress.error).slice(0, 300) } : {}) } : {}) });
    },
    // A new plan from an agent's plan mode: the bins map opens it on its own canvas.
    showPlan(entry: any) {
      const item = projects.get(entry.root.toString());
      if (!bins() || !item?.host || item.closed) return;
      if (!item.pageReady) { item.planWaiting = true; return; }
      void item.host.postMessage({ type: 'map/showPlan' });
    },
    // The panel posted its state: when the plan moved, the bins map hears it (shell planSig).
    planChanged(entry: any) {
      const item = projects.get(entry.root.toString());
      if (!bins() || !item?.host || item.closed) return;
      const sig = planSig(planOf(item), item.entry);
      if (sig === (item.planSig ?? '')) return;
      item.planSig = sig;
      try { postShell(item); } catch { /* Shown on the next post. */ }
    },
    // Past sessions (agentwatch/link.ts): a search's hits, reading progress, the sessions at a
    // place, a commit's session.
    sessionsPost(entry: any, type: string, payload: any) {
      const item = projects.get(entry.root.toString());
      if (!['sessions', 'sessionIndex', 'pastSessions', 'commitSession', 'agentSessions', 'worktrees', 'worktreeReview', 'worktreeThread'].includes(type)) return;
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/' + type, req: 0, ...payload });
    },
    // The map's version (the stage db's rev), or 0 before a map.
    mapRev(entry: any) {
      const item = projects.get(entry.root.toString());
      try { return (item && dbFor(item, false)?.rev()) || 0; } catch { return 0; }
    },
    // Yamori history's versions view of one session, and a full diff, for the bins map.
    agentVersions(entry: any, view: any) {
      const item = projects.get(entry.root.toString());
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/agentVersions', req: 0, view });
    },
    // The timeline (core timeline/requests.ts): a page, step cards, a commit's digest.
    timelinePost(entry: any, type: string, payload: any) {
      const item = projects.get(entry.root.toString());
      if (!['timeline', 'timelineCards', 'timelineDigest'].includes(type)) return;
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/' + type, req: 0, ...payload });
    },
    // The rules for agents (core rules/requests.ts): the view, and the answer to a click.
    rulesPost(entry: any, payload: any) {
      const item = projects.get(entry.root.toString());
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/rules', req: 0, ...payload });
    },
    // Send / Dismiss on a problem (core problems/screen.ts): where it went, in one sentence.
    problemAnswer(entry: any, answer: any) {
      const item = projects.get(entry.root.toString());
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/problemAnswer', req: 0, answer });
    },
    agentDiff(entry: any, diff: any) {
      const item = projects.get(entry.root.toString());
      if (item?.host && !item.closed) void item.host.postMessage({ type: 'map/agentDiff', req: 0, diff });
    },
    // Yamori history's card words (history/words.ts): the map's own AI CLI, the cheap model,
    // only in a trusted folder. Returns the raw answer.
    async askModel(_entry: any, prompt: string, schema: any) {
      if (!trusted()) throw new Error('this folder is not trusted');
      const connection = await request('cheap');
      return (await connection.request({ prompt, schema })).raw;
    },
    // The map's steps for Yamori history's evidence (history/stepmap.ts), or none before a map.
    stepMap(entry: any) {
      const item = projects.get(entry.root.toString());
      const db = item ? dbFor(item, false) : undefined;
      if (!db) return undefined;
      stepIndexer ??= new project.Indexer();
      return dbStepMap(db, (file: string, text: string) => stepIndexer.extract(file, text));
    },
    // What needs the person in one session: the list the agent view's panel shows.
    needs(entry: any, sessionId: string) {
      const item = projects.get(entry.root.toString());
      return (item?.agentNeeds || []).filter((sentence: any) => sentence.sessionId === sessionId);
    },
    // The agent view: kept per project, so a map opened later shows it too.
    agents(entry: any, screen: any) {
      if (!screen || typeof screen !== 'object') return;
      const item = projects.get(entry.root.toString());
      if (!item) { agentsBeforeOpen.set(entry.root.toString(), screen); return; }
      item.agents = screen;
      postAgents(item);
    },
    explained(entry: any, file: any) {
      const item = projects.get(entry.root.toString());
      if (bins() && item?.host && typeof file === 'string') void item.host.postMessage({ type: 'map/explained', req: 0, file });
    },
    // A yamori.map setting changed (bins, layered): post every open panel again.
    repost() { for (const item of projects.values()) { try { if (item.host && !item.closed) post(item); } catch { /* Shown on the next post. */ } } },
    // The notes setting changed: pick the folder again (moving nothing by itself).
    settingsChanged() { for (const item of projects.values()) { try { if (item.vault) { vaultFor(item); post(item); } } catch { /* Shown on the next post. */ } } },
    // An agent finished a run (MCP `done`): summarize once, now.
    agentDone(entry: any) { agentFinished(projectFor(entry)); },
    dispose() { for (const item of projects.values()) { item.closed = true; item.stepTrees?.clear(); item.highlightWork?.abort(); try { item.headWatch?.close(); } catch { /* Closing anyway. */ } try { item.touched?.close(); } catch { /* Closing anyway. */ } item.scheduler.dispose(); item.steerController?.abort(); for (const writing of item.walkthroughs?.values() || []) writing.abort(); item.doneWatch?.dispose(); item.vaultWatch?.dispose(); item.meetsDesk?.dispose(); clearTimeout(item.vaultTimer); clearInterval(item.notesBeat); if (item.db) { if (item.vault) releaseNotes(item.db, item.vault.dir, item.notesLease); closeStageDb(item.db.file); } } projects.clear(); }
  };
}

// Obsidian keeps its vault list in obsidian.json; the open vault first, then the most recent.
function defaultObsidianConfig() {
  const home = os.homedir();
  return process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'obsidian', 'obsidian.json')
    : process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'obsidian', 'obsidian.json')
      : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'obsidian', 'obsidian.json');
}
function knownVaults(file: any): any[] {
  try {
    const vaults = Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).vaults || {});
    return vaults.filter((vault: any) => typeof vault?.path === 'string' && fs.existsSync(path.join(vault.path, '.obsidian'))).sort((a: any, b: any) => (b.open ? 1 : 0) - (a.open ? 1 : 0) || (b.ts || 0) - (a.ts || 0));
  } catch { return []; }
}

export { createStages, knownVaults };
