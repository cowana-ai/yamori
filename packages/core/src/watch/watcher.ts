// The local agent for one project (local agent spec §2): its runtime, store, in-process
// tools and queue, and what it is doing right now (activity). Off unless the watcher
// setting is on; the host creates one per open project and stops it when turned off.
// Workflows add their work through the queue (W3–W7).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WatcherFactory } from '../host/types.ts';
import { fsWatcher } from '../host/watcher.ts';
import project from '../project/graph.cjs';
import { STORE_FILES } from '../shared/constants.ts';
import { dbPath, openStageDb } from '../stages/db.ts';
import * as stages from '../stages/generate.ts';
import * as mapApi from '../stages/map-api.ts';
import { Vault } from '../stages/vault.ts';
import { type DraftCard, draftTask } from './draft.ts';
import { type Candidate, hasAgentCard, improveTask, rankCandidates, settleSuggestion, syncUpgrades } from './drafts.ts';
import { checkGates, type GateProbe, systemProbe } from './gates.ts';
import { type Bin, checkTask, mstTask, numberedDiff, settleMst } from './mst.ts';
import { changedRanges, type MutationTool, type Survivor, survivorTask, TOOLS } from './mutation.ts';
import { enqueueNudge } from './nudges.ts';
import { definitionsOf, endOf, functionContext, readLines, startOf } from './prefill.ts';
import { type Activity, AgentQueue, type QueueDeps } from './queue.ts';
import { AgentRuntime, type RuntimeDeps, type WatchSettings } from './service.ts';
import type { MstRow } from './store.ts';
import { WatchStore } from './store.ts';
import { failureExcerpt, isTestFile, runTest } from './tests.ts';
import { inProcessTools, type ToolHost } from './tools.ts';
import { changeText, digestOf, patchTask, pinnedSentences, symbolChanges } from './trust.ts';

// biome-ignore lint/suspicious/noExplicitAny: graph and explanations are untyped JSON.
type Json = any;
const readJson = (file: string): Json => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
export const DRAFT_TOOLS = ['read_source', 'find_symbol', 'file_info', 'get_pseudocode', 'tests_for'] as const;
export const PATCH_TOOLS = ['read_source', 'get_pseudocode', 'file_info', 'tests_for'] as const;
// A yes / no / unsure check or a survivor sentence: the smaller set (spec §4).
export const CHECK_TOOLS = ['read_source', 'tests_for', 'get_pseudocode', 'file_info'] as const;
// Saves under these never count (dependencies, VCS, Yamori's own folder, build output).
const IGNORED =
  /(?:^|[\\/])(?:node_modules|\.git|\.yamori|__pycache__|\.venv|venv|dist|build|out|\.next|coverage)(?:[\\/]|$)/;
const HEARTBEAT_MS = 60_000;

const git = (root: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(
      'git',
      args,
      { cwd: root, timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => resolve(error ? '' : String(stdout)),
    ),
  );
export const sourceHash = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

export interface WatcherOptions {
  root: string;
  // The project's cache folder (graph.json, explanations.json).
  store: string;
  settings: WatchSettings;
  onActivity?: (activity: Activity) => void;
  // The map changed (stale marks, stamps, a patched note): open maps post again.
  onChange?: () => void;
  log?: (message: string) => void;
  runtime?: RuntimeDeps;
  // File watching (saves) and .git/logs/HEAD (commits); off in tests that call changed().
  watch?: boolean;
  watcher?: WatcherFactory;
  // Notes folder for founder notes (the vault), when the user set one.
  vaultPath?: string;
  queue?: Partial<Pick<QueueDeps, 'chat' | 'loopTimeoutMs' | 'fallbackTimeoutMs' | 'retryMs'>>;
  tools?: ToolHost;
}

export class Watcher {
  readonly root: string;
  readonly storeDir: string;
  readonly db: WatchStore;
  readonly runtime: AgentRuntime;
  readonly queue: AgentQueue;
  private settings: WatchSettings;
  private handles: { dispose(): void }[] = [];
  private heartbeat?: ReturnType<typeof setInterval>;
  private vaultPath?: string;
  private log: (message: string) => void;
  private lite?: boolean;
  private onChange: () => void;
  // A watcher record the map shows changed (a draft, a suggestion): move the map's
  // revision so open views ask again, then tell the host.
  private mapChanged(): void {
    try {
      const file = dbPath(this.root);
      if (fs.existsSync(file)) openStageDb(file).bumpRev();
    } catch {
      /* The map catches up on its next look. */
    }
    this.onChange();
  }
  // biome-ignore lint/suspicious/noExplicitAny: project.Indexer (graph.cjs), loaded when first needed.
  private indexer?: any;
  constructor(options: WatcherOptions) {
    this.root = options.root;
    this.storeDir = options.store;
    this.settings = options.settings;
    this.db = new WatchStore(options.root);
    if (options.runtime?.probe) this.gateProbe = options.runtime.probe;
    this.log = options.log ?? (() => {});
    this.onChange = options.onChange ?? (() => {});
    if (options.vaultPath) this.vaultPath = options.vaultPath;
    this.runtime = new AgentRuntime(options.settings, options.runtime);
    this.queue = new AgentQueue({
      acquire: () => this.runtime.acquire(),
      store: this.db,
      tools: options.tools ?? inProcessTools({ store: options.store, root: options.root }),
      maxSteps: options.settings.maxSteps,
      ...(options.onActivity ? { onActivity: options.onActivity } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...options.queue,
    });
  }
  graph(): Json {
    return readJson(path.join(this.storeDir, STORE_FILES.graph));
  }
  explanations(): Json {
    return readJson(path.join(this.storeDir, STORE_FILES.explanations)) || {};
  }
  // The bin a file's function sits in, for the strip ("billing · retry()") and the prefill.
  binOf(file: string, symbol: string): { name: string; note?: string } | undefined {
    try {
      const row = this.db.db
        .prepare(
          `SELECT s.name AS name, s.gist AS gist FROM steps st JOIN stages s ON s.workflow_id = st.workflow_id AND s.id = st.stage_id
           WHERE st.file = ? ORDER BY (st.symbol = ?) DESC LIMIT 1`,
        )
        .get(file, symbol) as { name: string; gist?: string } | undefined;
      return row ? { name: row.name, ...(row.gist ? { note: `${row.name}: ${row.gist}` } : {}) } : undefined;
    } catch {
      return undefined;
    }
  }
  // Queue a locally drafted card for one function (gist level, labelled "drafted locally").
  draftFunction(file: string, symbol: string): boolean {
    const graph = this.graph();
    const def = definitionsOf(graph, file).find((item) => item.name === symbol);
    if (!def) return false;
    const existing = this.db.draft(file, symbol);
    if (existing && existing.origin !== 'local-draft') return false;
    // Never overwrite a Claude or Codex card: such a function is not drafted at all.
    if (hasAgentCard(graph, this.explanations(), file, symbol)) return false;
    const bin = this.binOf(file, symbol);
    return this.queue.enqueue({
      key: `draft:${file}#${symbol}`,
      kind: 'draft',
      where: bin?.name ?? path.posix.basename(file),
      target: `${symbol}()`,
      file,
      line: startOf(def),
      end: endOf(def),
      doing: `Drafting card for ${symbol}()`,
      skipped: `Skipped drafting ${symbol}()`,
      tools: DRAFT_TOOLS,
      task: () =>
        draftTask(
          functionContext({
            root: this.root,
            graph: this.graph() ?? graph,
            explanations: this.explanations(),
            rel: file,
            def,
            ...(bin?.note ? { binNote: bin.note } : {}),
          }),
        ),
      persist: (card) => {
        const text = (readLines(this.root, file) ?? []).slice(startOf(def) - 1, endOf(def)).join('\n');
        const saved = this.db.saveDraft({
          file,
          symbol,
          start_line: startOf(def),
          end_line: endOf(def),
          hash: sourceHash(text),
          card: card as DraftCard,
        });
        if (saved) this.mapChanged();
        return saved ? `Drafted card for ${symbol}()` : undefined;
      },
    });
  }
  // Turned on: say so in the store (the MCP server and the map read it), and watch saves
  // and commits. A heartbeat keeps "on" honest if the editor quits without stopping.
  start(options: Pick<WatcherOptions, 'watch' | 'watcher'> & { drafts?: boolean } = {}): Promise<void> {
    const beat = () => this.db.setState('watcher', JSON.stringify({ on: true, at: Date.now() }));
    beat();
    this.heartbeat = setInterval(beat, HEARTBEAT_MS);
    this.heartbeat.unref?.();
    void this.runtime.runtime().then((runtime) => {
      this.lite = runtime.kind === 'lite';
      this.db.setState('mode', runtime.kind);
      if (options.drafts !== false && !this.lite) {
        this.idleTimer = setTimeout(() => void this.idleWork(), this.idleMs);
        this.idleTimer.unref?.();
      }
    });
    const baselined = this.baseline().catch(() => undefined);
    // Where the history stands now: the next commit is the first one that counts.
    void this.commitSeen().catch(() => undefined);
    if (options.watch === false) return baselined;
    const factory = options.watcher ?? fsWatcher;
    try {
      this.handles.push(
        factory.watch(this.root, { ignore: IGNORED, debounceMs: 400, recursive: true }, (paths) => {
          const files = [
            ...new Set(
              paths
                .map((file) => path.relative(this.root, file).split(path.sep).join('/'))
                .filter((rel) => rel && !rel.startsWith('..')),
            ),
          ];
          if (files.length) void this.changed(files).catch((error) => this.log(`local agent: ${error.message}`));
        }),
      );
    } catch (error) {
      this.log(`local agent: cannot watch saves (${(error as Error).message})`);
    }
    const logs = path.join(this.root, '.git', 'logs');
    try {
      if (fs.existsSync(logs))
        this.handles.push(
          factory.watch(logs, { ignore: /refs/, debounceMs: 300 }, () => void this.commitSeen().catch(() => undefined)),
        );
    } catch {
      /* No commit hook: saves still mark stale. */
    }
    return baselined;
  }
  // The source baseline: each mapped file as the watcher first sees it (files over
  // 400 KB are left out), so a later save can say which functions changed.
  async baseline(): Promise<void> {
    const file = dbPath(this.root);
    if (!fs.existsSync(file)) return;
    const rows = openStageDb(file).all('SELECT DISTINCT path FROM files') as { path: string }[];
    for (const { path: rel } of rows.slice(0, 3000)) {
      if (this.db.source(rel)) continue;
      const text = this.sourceText(rel);
      if (text !== undefined && text.length <= 400_000) this.db.setSource(rel, digestOf(this.root, rel), text);
    }
  }
  private sourceText(rel: string): string | undefined {
    try {
      return project.sourceView(rel, fs.readFileSync(path.join(this.root, ...rel.split('/')), 'utf8')).text;
    } catch {
      return undefined;
    }
  }
  // What changed in a file since the baseline (else HEAD in git): function → before/after.
  private async functionsChanged(rel: string): Promise<Map<string, { before: string; after: string }> | undefined> {
    const now = this.sourceText(rel) ?? '';
    let before = this.db.source(rel)?.text;
    if (before === undefined) {
      const shown = await git(this.root, ['show', `HEAD:${rel}`]);
      before = shown ? project.sourceView(rel, shown).text : undefined;
    }
    if (now.length <= 400_000) this.db.setSource(rel, digestOf(this.root, rel), now);
    if (before === undefined) return undefined;
    this.indexer ||= new project.Indexer();
    return symbolChanges(rel, before, now, this.indexer);
  }
  // What the last change did, per file: the functions that changed (undefined: unknown).
  // Kept as the work in flight, so a commit that lands while its save is still being
  // read waits for the same answer instead of seeing none.
  private recent = new Map<string, Promise<Map<string, { before: string; after: string }> | undefined>>();
  private async recentFor(rel: string) {
    return (await this.recent.get(rel)?.catch(() => undefined)) ?? undefined;
  }

  // The newest commit, once: its files are changed like saves, and later workflows
  // (MST, mutation) hear about it. Returns its sha when it was new.
  async commitSeen(): Promise<string | undefined> {
    const sha = (await git(this.root, ['rev-parse', 'HEAD'])).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) return undefined;
    const files = (await git(this.root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha]))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('.yamori/'));
    // The first commit the watcher sees is where it starts, not news.
    const first = this.db.commitCount() === 0;
    if (!this.db.recordCommit(sha, files) || first) return undefined;
    await this.changed(files, { commit: sha });
    await this.proposeMst(sha, files);
    await this.guardMst(sha, files);
    await this.mutationTick(sha);
    this.onCommit?.(sha, files);
    return sha;
  }
  // Workflows after W3 hook in here (MST, mutation).
  onCommit?: (sha: string, files: string[]) => void;

  // A save or commit changed these files (relative paths). Deterministic: no model.
  async changed(files: string[], { commit, at = Date.now() }: { commit?: string; at?: number } = {}) {
    const stale = new Map<string, { part: string; stage: string }>();
    const touched: string[] = [];
    const file = dbPath(this.root);
    const stageDb = fs.existsSync(file) ? openStageDb(file) : undefined;
    for (const rel of files) {
      const digest = digestOf(this.root, rel);
      const mapped = stageDb ? (stageDb.all('SELECT hash FROM files WHERE path = ?', rel) as { hash: string }[]) : [];
      const drafts = this.db.drafts(rel);
      if (!mapped.length && !drafts.length) continue;
      if (this.db.source(rel)?.hash !== digest) this.recent.set(rel, this.functionsChanged(rel));
      await this.recent.get(rel)?.catch(() => undefined);
      if (mapped.some((row) => row.hash !== digest) || drafts.length) {
        const before = this.db.touched(rel);
        if (!before || before.hash !== digest) {
          this.db.touch(rel, digest, at, commit);
          touched.push(rel);
        }
      }
      if (stageDb && mapped.length)
        for (const row of stages.fileChanged(stageDb, rel, digest) as { workflow_id: string; id: string }[])
          stale.set(`${row.workflow_id}|${row.id}`, { part: row.workflow_id, stage: row.id });
      // Local drafts whose function changed are stale too.
      const lines = drafts.length ? (readLines(this.root, rel) ?? []) : [];
      for (const draft of drafts) {
        const text = lines.slice(draft.start_line - 1, draft.end_line).join('\n');
        if (!draft.stale && sourceHash(text) !== draft.hash) this.db.markDraftStale(rel, draft.symbol);
      }
    }
    if (touched.length && stageDb) stageDb.bumpRev();
    if (touched.length || stale.size) this.onChange();
    for (const target of stale.values()) await this.patchStage(target.part, target.stage, files);
    return { touched, stale: [...stale.values()] };
  }

  // When idle, the local model may patch 1–2 lines of a stale stage note (never a pinned
  // stage, never founder notes). Lite never queues it.
  // Only when a step's code really changed (its snapshot differs): an edit elsewhere in
  // the file leaves the note alone, with no model call.
  async patchStage(part: string, stage: string, files: string[]): Promise<boolean> {
    if (this.lite !== false) return false;
    const file = dbPath(this.root);
    if (!fs.existsSync(file)) return false;
    const db = openStageDb(file);
    const row = db.stage(part, stage);
    if (!row || row.pinned || !row.stale || !row.gist) return false;
    // The stage's steps whose code changed in the files this change touched.
    const steps = db.steps(part, stage) as { file: string; symbol: string }[];
    const maps = new Map(await Promise.all(files.map(async (rel) => [rel, await this.recentFor(rel)] as const)));
    const known = files.every((rel) => !steps.some((step) => step.file === rel) || maps.get(rel));
    const changedSteps = steps.flatMap((step) => {
      const change = files.includes(step.file) ? maps.get(step.file)?.get(step.symbol) : undefined;
      return change ? [{ file: step.file, symbol: step.symbol, ...change }] : [];
    });
    if (known && !changedSteps.length) return false;
    const founder = (() => {
      try {
        return new Vault({ root: this.root, vaultPath: this.vaultPath }).stageNotes(part, stage).text || '';
      } catch {
        return '';
      }
    })();
    return this.queue.enqueue({
      key: `patch:${part}|${stage}`,
      kind: 'patch',
      where: row.name,
      target: 'its note',
      file: files[0] ?? '',
      place: { part, stage },
      doing: `Checking the note for ${row.name}`,
      skipped: `Left the note for ${row.name} stale`,
      tools: PATCH_TOOLS,
      task: async () => {
        const current = openStageDb(file).stage(part, stage);
        const diff = changedSteps.length
          ? changeText(changedSteps)
          : (await git(this.root, ['diff', '--unified=2', 'HEAD', '--', ...files.slice(0, 8)])).trim();
        return patchTask({
          stage: current,
          note: String(current?.gist ?? ''),
          pinned: pinnedSentences(founder),
          changed: diff || `Changed files: ${files.join(', ')}`,
        });
      },
      persist: (result) => {
        const now = openStageDb(file);
        const current = now.stage(part, stage);
        if (!current || current.pinned) return undefined;
        if (result.op === 'patch') {
          now.updateStage(part, stage, { gist: result.body, stale: false });
          this.onChange();
          return `Patched the note for ${current.name}`;
        }
        if (result.op === 'unchanged') {
          now.updateStage(part, stage, { stale: false });
          this.onChange();
          return `The note for ${current.name} still holds`;
        }
        return `Left the note for ${current.name} stale`;
      },
    });
  }

  // Small suggested edits to a local draft: open for you to accept or dismiss; one that
  // changes what a step says is flagged and never applied by itself.
  improveDraft(file: string, symbol: string): boolean {
    const draft = this.db.draft(file, symbol);
    const graph = this.graph();
    const def = definitionsOf(graph, file).find((item) => item.name === symbol);
    if (!draft || draft.origin !== 'local-draft' || draft.stale || !def) return false;
    const bin = this.binOf(file, symbol);
    return this.queue.enqueue({
      key: `improve:${file}#${symbol}`,
      kind: 'improve',
      where: bin?.name ?? path.posix.basename(file),
      target: `${symbol}()`,
      file,
      line: startOf(def),
      end: endOf(def),
      doing: `Suggesting edits to the card for ${symbol}()`,
      skipped: `Skipped improving ${symbol}()`,
      tools: DRAFT_TOOLS,
      task: () =>
        improveTask(
          functionContext({
            root: this.root,
            graph: this.graph() ?? graph,
            explanations: this.explanations(),
            rel: file,
            def,
            ...(bin?.note ? { binNote: bin.note } : {}),
          }),
          (this.db.draft(file, symbol)?.card ?? draft.card) as DraftCard,
          this.db.quietKinds(),
        ),
      persist: (suggestions) => {
        const current = this.db.draft(file, symbol);
        if (!current || current.origin !== 'local-draft') return undefined;
        for (const item of suggestions)
          this.db.addSuggestion({
            file,
            symbol,
            kind: item.kind,
            step: item.step,
            text: item.text,
            flagged: item.changes_meaning,
          });
        this.mapChanged();
        const flagged = suggestions.filter((item) => item.changes_meaning).length;
        return suggestions.length
          ? `Suggested ${suggestions.length} edit${suggestions.length === 1 ? '' : 's'} to ${symbol}()${flagged ? ` (${flagged} flagged)` : ''}`
          : `The card for ${symbol}() looks right`;
      },
    });
  }
  // You (or Claude, in a batch) accept a suggestion: it is applied to the local draft. A
  // flagged one is not applied (it would change meaning); dismissing records the kind.
  settleSuggestion(id: number, action: 'accept' | 'dismiss'): boolean {
    const done = settleSuggestion(this.db, id, action);
    if (done) this.mapChanged();
    return done;
  }
  // A main-agent card landed: the drafts it covers lose the label for good.
  upgrades(file?: string): string[] {
    const upgraded = syncUpgrades(this.db, this.graph(), this.explanations(), file);
    if (upgraded.length) this.mapChanged();
    return upgraded;
  }

  // Background drafts (§3.4): when the queue is empty and a model is set up, take the
  // best-ranked function (no card first) and draft or improve it; then look again.
  // Not on a timer: each pick waits for the last item, the gates and at most 30 an hour.
  focus(file: string | undefined): void {
    this.focusFile = file;
  }
  private focusFile?: string;
  private picks: number[] = [];
  private idleTimer?: ReturnType<typeof setTimeout>;
  async idleWork(): Promise<Candidate | undefined> {
    if (this.stopped || this.lite !== false || this.queue.size) return undefined;
    const now = Date.now();
    this.picks = this.picks.filter((at) => now - at < 3600_000);
    if (this.picks.length >= 30) return undefined;
    this.upgrades();
    const [pick] = rankCandidates({
      graph: this.graph(),
      explanations: this.explanations(),
      store: this.db,
      ...(this.focusFile ? { focusFile: this.focusFile } : {}),
      now,
      limit: 1,
    });
    if (!pick) return undefined;
    const queued =
      pick.kind === 'improve' ? this.improveDraft(pick.file, pick.symbol) : this.draftFunction(pick.file, pick.symbol);
    if (!queued) return undefined;
    this.picks.push(now);
    void this.queue.idle().then(() => {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => void this.idleWork(), this.idleMs);
      this.idleTimer.unref?.();
    });
    return pick;
  }
  idleMs = 20_000;
  private stopped = false;

  // Workflow 2 (§3.2): on a commit, queue "must stay true" proposals for the bins it
  // touched (stages whose step code changed first; at most 3 bins). The model runs when
  // the machine is free; lite never proposes anything.
  async proposeMst(sha: string, files: string[]): Promise<boolean> {
    if (this.lite !== false || !files.length) return false;
    const file = dbPath(this.root);
    if (!fs.existsSync(file)) return false;
    const db = openStageDb(file);
    const rows = files.flatMap(
      (rel) => db.stagesUsingFile(rel) as { workflow_id: string; id: string; name: string; pinned: number }[],
    );
    const maps = new Map(await Promise.all(files.map(async (rel) => [rel, await this.recentFor(rel)] as const)));
    const changedIn = (part: string, stage: string) =>
      (db.steps(part, stage) as { file: string; symbol: string }[]).some((step) =>
        maps.get(step.file)?.has(step.symbol),
      );
    const seen = new Set<string>();
    const bins: Bin[] = [];
    for (const row of [...rows].sort(
      (a, b) => Number(changedIn(b.workflow_id, b.id)) - Number(changedIn(a.workflow_id, a.id)),
    )) {
      const key = `${row.workflow_id}|${row.id}`;
      if (seen.has(key) || bins.length >= 3) continue;
      seen.add(key);
      const stage = db.stage(row.workflow_id, row.id);
      const notes = (() => {
        try {
          return (
            new Vault({ root: this.root, vaultPath: this.vaultPath }).stageNotes(row.workflow_id, row.id).text || ''
          );
        } catch {
          return '';
        }
      })();
      bins.push({
        part: row.workflow_id,
        stage: row.id,
        name: row.name,
        ...(stage?.gist ? { gist: stage.gist } : {}),
        ...(notes ? { notes } : {}),
      });
    }
    if (!bins.length) return false;
    const first = bins[0] as Bin;
    return this.queue.enqueue({
      key: `mst:${sha}`,
      kind: 'mst',
      where: first.name,
      target: 'what must stay true',
      file: files[0] as string,
      place: { part: first.part, stage: first.stage },
      doing: 'Proposing what must stay true',
      skipped: `Skipped must-stay-true lines for ${sha.slice(0, 7)}`,
      tools: DRAFT_TOOLS,
      task: async () => {
        const [message, raw] = await Promise.all([
          git(this.root, ['log', '-1', '--format=%s%n%b', sha]),
          git(this.root, ['show', '--format=', '--unified=3', sha, '--', ...files.slice(0, 12)]),
        ]);
        const graph = this.graph();
        const tests = files.flatMap((rel) =>
          graph?.files?.[rel]
            ? (
                project.testsFor(graph, rel, 1, graph.files[rel].lines) as {
                  id: string;
                  line: number;
                  function: string;
                }[]
              ).map((test) => `- ${test.function} in ${test.id} line ${test.line}`)
            : [],
        );
        const existing = bins.flatMap((bin) =>
          this.db.mstFor(bin.part, bin.stage).map((row) => ({ stage: row.stage, text: row.text })),
        );
        return mstTask({
          root: this.root,
          bins,
          existing,
          message,
          diff: numberedDiff(raw) || `Changed files: ${files.join(', ')}`,
          tests,
        });
      },
      persist: (lines) => {
        for (const item of lines) {
          const [part, stage] = item.bin.split('|') as [string, string];
          this.db.addMst({ part, stage, text: item.text, path: item.path, line: item.line, commit: sha });
        }
        if (lines.length) this.mapChanged();
        return lines.length ? `Proposed: ${(lines[0] as { text: string }).text}` : 'Nothing new must stay true';
      },
    });
  }
  // W6: confirmed lines a commit may affect (their bin was touched, or their test file
  // changed). With a test, the test runner decides (no model); a failure is a nudge. With
  // no test, the local model answers yes / no / unsure; yes or unsure is a nudge.
  async guardMst(sha: string, files: string[]): Promise<{ ran: string[]; failed: string[]; checks: number }> {
    const out = { ran: [] as string[], failed: [] as string[], checks: 0 };
    const file = dbPath(this.root);
    if (!fs.existsSync(file)) return out;
    const db = openStageDb(file);
    const touched = new Set(
      files.flatMap((rel) =>
        (db.stagesUsingFile(rel) as { workflow_id: string; id: string }[]).map((row) => `${row.workflow_id}|${row.id}`),
      ),
    );
    const lines = this.db
      .mstFor(undefined, undefined, ['confirmed', 'pinned'])
      .filter(
        (line) => touched.has(`${line.part}|${line.stage}`) || (line.test_path && files.includes(line.test_path)),
      );
    for (const line of lines) {
      if (line.test_path) {
        if (!this.trusted()) continue;
        const gate = await this.testGate();
        if (!gate.ok) {
          this.log(`local agent: tests wait (${gate.detail})`);
          continue;
        }
        const result = await runTest(this.root, line.test_path, this.testTimeoutMs);
        if (!result) continue;
        out.ran.push(line.test_path);
        if (result.ok) continue;
        out.failed.push(line.test_path);
        enqueueNudge(this.db, {
          kind: 'failing-test',
          title: `A must-stay-true test fails: ${line.text}`,
          bin_id: `${line.part}|${line.stage}`,
          reason: `${line.test_path} fails after ${sha.slice(0, 7)}`,
          excerpt: failureExcerpt(result.output),
          mst_id: line.id,
        });
        this.mapChanged();
      } else if (this.lite === false) {
        out.checks += Number(this.checkMst(line, sha, files));
      }
    }
    return out;
  }
  private checkMst(line: MstRow, sha: string, files: string[]): boolean {
    return this.queue.enqueue({
      key: `check:${line.id}:${sha}`,
      kind: 'check',
      where: (() => {
        try {
          return openStageDb(dbPath(this.root)).stage(line.part, line.stage)?.name ?? line.stage;
        } catch {
          return line.stage;
        }
      })(),
      target: 'a confirmed line',
      file: line.path,
      line: line.line,
      place: { part: line.part, stage: line.stage },
      doing: `Checking: ${line.text}`,
      skipped: `Skipped checking: ${line.text}`,
      tools: CHECK_TOOLS,
      task: async () => {
        const raw = await git(this.root, ['show', '--format=', '--unified=3', sha, '--', ...files.slice(0, 12)]);
        const code = (readLines(this.root, line.path) ?? [])[line.line - 1]?.trim() ?? '';
        return checkTask({ line, code, diff: numberedDiff(raw) || `Changed files: ${files.join(', ')}` });
      },
      persist: (result) => {
        if (result.answer === 'no') return `Still true: ${line.text}`;
        const queued = enqueueNudge(this.db, {
          kind: 'check',
          title: `${result.answer === 'yes' ? 'May no longer hold' : 'Check'}: ${line.text}`,
          bin_id: `${line.part}|${line.stage}`,
          reason: `${result.answer === 'yes' ? 'Likely broken' : 'Unsure'} after ${sha.slice(0, 7)}: ${line.text}`,
          excerpt: result.reason,
          ...(result.answer === 'unsure' ? { unsure: true } : {}),
        });
        if (queued.id) this.mapChanged();
        return result.answer === 'yes' ? `May break: ${line.text}` : `Unsure: ${line.text}`;
      },
    });
  }
  // Tests run on the project's own code: only in a trusted project (the host says), and
  // when the machine is free (not on battery or busy; tests need far less than a model).
  trusted: () => boolean = () => true;
  testTimeoutMs = 120_000;
  private testGate() {
    return checkGates(this.gateProbe ?? systemProbe, { memoryCap: 1e9, cpuSampleMs: 1000 });
  }
  gateProbe?: GateProbe;

  // W7 (§3.3): every N commits (counted from where the watcher started), when the machine
  // is free and on power, mutate what those commits changed with the project's own tool;
  // a survivor gets one sentence from the local model, becomes a nudge and a ⚠ on its
  // card. Waits (never runs) on battery or busy; lite and untrusted projects skip it.
  mutationTools: MutationTool[] = TOOLS;
  async mutationTick(sha: string): Promise<{ ran: number; survivors: number; skipped?: string } | undefined> {
    const seen = this.db.commitCount() - 1; // the first commit seen is where the watcher started
    const last = Number(this.db.state('mutation_at') ?? 0);
    const every = this.currentSettings.mutationN;
    if (seen - last < every) return undefined;
    if (this.lite !== false) return { ran: 0, survivors: 0, skipped: 'lite' };
    if (!this.trusted()) return { ran: 0, survivors: 0, skipped: 'untrusted' };
    const gate = await checkGates(this.gateProbe ?? systemProbe, { memoryCap: 2e9, cpuSampleMs: 1000 });
    if (!gate.ok) {
      this.log(`local agent: mutation testing waits (${gate.detail})`);
      return { ran: 0, survivors: 0, skipped: gate.reason as string };
    }
    this.db.setState('mutation_at', String(seen));
    const diff = await git(this.root, ['diff', '--unified=0', `${sha}~${every}`, sha]);
    const changed = changedRanges(diff || (await git(this.root, ['show', '--unified=0', '--format=', sha]))).filter(
      (file) => !isTestFile(file.path) && !file.path.startsWith('.yamori/'),
    );
    const graph = this.graph();
    const lineTests = this.db
      .mstFor(undefined, undefined, ['confirmed', 'pinned'])
      .flatMap((line) => (line.test_path ? [line.test_path] : []));
    let ran = 0;
    const survivors: Survivor[] = [];
    for (const tool of this.mutationTools) {
      const files = changed.filter((file) => tool.matches(file.path));
      if (!files.length || !(await tool.available(this.root))) continue;
      const tests = [
        ...new Set([
          ...files.flatMap((file) =>
            graph?.files?.[file.path]
              ? (project.testsFor(graph, file.path, 1, graph.files[file.path].lines) as { id: string }[]).map(
                  (test) => test.id,
                )
              : [],
          ),
          ...lineTests,
        ]),
      ];
      const result = await tool.run({
        root: this.root,
        files,
        tests,
        cap: this.currentSettings.mutantCap - ran,
        timeoutMs: 15 * 60_000,
      });
      ran += result.ran;
      survivors.push(...result.survivors);
      if (ran >= this.currentSettings.mutantCap) break;
    }
    if (survivors.length) this.describeSurvivors(sha, survivors.slice(0, 20));
    return { ran, survivors: survivors.length };
  }
  private describeSurvivors(sha: string, survivors: Survivor[]): boolean {
    const first = survivors[0] as Survivor;
    return this.queue.enqueue({
      key: `survivors:${sha}`,
      kind: 'survivors',
      where: path.posix.basename(first.file),
      target: `${survivors.length} surviving mutant${survivors.length === 1 ? '' : 's'}`,
      file: first.file,
      line: first.line,
      doing: 'Saying what no test checks',
      skipped: 'Skipped describing the surviving mutants',
      tools: CHECK_TOOLS,
      task: () => survivorTask(survivors),
      persist: (sentences) => {
        const file = dbPath(this.root);
        const db = fs.existsSync(file) ? openStageDb(file) : undefined;
        for (const { survivor, sentence } of sentences) {
          this.db.addSurvivor({ ...survivor, sentence, commit: sha });
          const place = db
            ? (mapApi.placesFor(db, survivor.file, survivor.line, survivor.line)[0] as
                | { part: string; stage: string }
                | undefined)
            : undefined;
          enqueueNudge(this.db, {
            kind: 'survivor',
            title: `Tighten a test: ${sentence}`,
            bin_id: place ? `${place.part}|${place.stage}` : survivor.file,
            reason: `A mutant survived at ${survivor.file}:${survivor.line}`,
            excerpt: `- ${survivor.original}\n+ ${survivor.mutated}`,
          });
        }
        if (sentences.length) this.mapChanged();
        return sentences.length ? `⚠ ${(sentences[0] as { sentence: string }).sentence}` : undefined;
      },
    });
  }

  // You or Claude confirm a proposed line, pin it, or dismiss it. Confirmed and pinned
  // lines are never rewritten by the local agent.
  settleMst(id: number, action: 'confirm' | 'pin' | 'dismiss', by = 'you'): boolean {
    const done = !!settleMst(this.db, id, action, by);
    if (done) {
      this.mapChanged();
      this.onMstSettled?.(id, action, by);
    }
    return done;
  }
  // W6 hooks in here (a confirmed line becomes a test nudge).
  onMstSettled?: (id: number, action: 'confirm' | 'pin' | 'dismiss', by: string) => void;

  updateSettings(settings: WatchSettings): void {
    this.settings = settings;
    this.runtime.refresh(settings);
    void this.runtime.runtime().then((runtime) => {
      this.lite = runtime.kind === 'lite';
      this.db.setState('mode', runtime.kind);
    });
  }
  get currentSettings(): WatchSettings {
    return this.settings;
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.idleTimer);
    clearInterval(this.heartbeat);
    for (const handle of this.handles.splice(0)) handle.dispose();
    try {
      this.db.setState('watcher', undefined);
    } catch {
      /* Closing anyway. */
    }
    this.queue.stop();
    this.runtime.stop();
    this.db.close();
  }
}
