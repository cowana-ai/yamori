// The local agent for one project (local agent spec §2): its runtime, store, in-process
// tools and queue, and what it is doing right now (activity). Off unless the watcher
// setting is on; the host creates one per open project and stops it when turned off.
// Workflows add their work through the queue (W3–W7).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORE_FILES } from '../shared/constants.ts';
import { type DraftCard, draftTask } from './draft.ts';
import { definitionsOf, endOf, functionContext, readLines, startOf } from './prefill.ts';
import { type Activity, AgentQueue, type QueueDeps } from './queue.ts';
import { AgentRuntime, type RuntimeDeps, type WatchSettings } from './service.ts';
import { WatchStore } from './store.ts';
import { inProcessTools, type ToolHost } from './tools.ts';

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
export const sourceHash = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

export interface WatcherOptions {
  root: string;
  // The project's cache folder (graph.json, explanations.json).
  store: string;
  settings: WatchSettings;
  onActivity?: (activity: Activity) => void;
  log?: (message: string) => void;
  runtime?: RuntimeDeps;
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
  constructor(options: WatcherOptions) {
    this.root = options.root;
    this.storeDir = options.store;
    this.settings = options.settings;
    this.db = new WatchStore(options.root);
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
        return saved ? `Drafted card for ${symbol}()` : undefined;
      },
    });
  }
  updateSettings(settings: WatchSettings): void {
    this.settings = settings;
    this.runtime.refresh(settings);
  }
  get currentSettings(): WatchSettings {
    return this.settings;
  }
  stop(): void {
    this.queue.stop();
    this.runtime.stop();
    this.db.close();
  }
}
