// Parses files on worker threads: several at once for a first index (each a share of
// the files), one for the few files an edit changes. Workers end after IDLE_MS without
// work, taking tree-sitter's memory with them, so a long-running server stays small.
// Where no worker can start (the VS Code bundle, the single-file binary), parsing runs
// in this thread instead.
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { assetsDir } from '../paths.ts';
import { type Extractor, newExtractor, type ParseResult, parseMany } from './parse.ts';

const IDLE_MS = 20_000;
const BATCH = 64;
const MAX_THREADS = 2;
const WORKER_HEAP_MB = 64;

// The worker's own file next to this module: .ts from source, .js in the npm build,
// .mjs in the extension's bundle.
function workerFile(): string | undefined {
  let here: string;
  try {
    here = import.meta.url;
  } catch {
    return undefined;
  }
  if (!here?.startsWith('file:')) return undefined;
  for (const name of ['parse-worker.js', 'parse-worker.mjs', 'parse-worker.ts']) {
    try {
      const file = fileURLToPath(new URL(`./${name}`, here));
      if (fs.existsSync(file)) return file;
    } catch {
      /* next */
    }
  }
  return undefined;
}

interface Slot {
  worker: Worker;
  busy: boolean;
}

export class ParsePool {
  private slots: Slot[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private local: Extractor | undefined;
  private nextId = 1;
  private readonly file = process.env.YAMORI_NO_WORKERS ? undefined : workerFile();
  private failed = false;

  private readonly assets: string;
  constructor(assets?: string) {
    this.assets = assets ?? assetsDir('tree-sitter');
  }

  get threaded(): boolean {
    return !!this.file && !this.failed;
  }

  // Parses rels, handing each batch's rows to onBatch as it is ready, so a first index
  // never holds every file's rows at once.
  async parse(root: string, rels: string[], onBatch: (results: ParseResult[]) => void): Promise<void> {
    if (!rels.length) return;
    clearTimeout(this.timer);
    const batches: string[][] = [];
    for (let i = 0; i < rels.length; i += BATCH) batches.push(rels.slice(i, i + BATCH));
    const delivered = new Set<number>();
    try {
      if (this.threaded) {
        const threads = Number(process.env.YAMORI_PARSE_THREADS) || MAX_THREADS;
        const want = rels.length < 150 ? 1 : Math.max(1, Math.min(threads, (os.availableParallelism?.() ?? 4) - 1));
        while (this.slots.length < want) this.slots.push(this.spawn());
        let next = 0;
        // The caller's own failure (writing the rows) is not a worker's: it is thrown.
        let handlerError: unknown;
        const run = async (slot: Slot) => {
          while (next < batches.length && handlerError === undefined) {
            const index = next++;
            const results = await this.send(slot, root, batches[index] as string[]);
            delivered.add(index);
            try {
              onBatch(results);
            } catch (error) {
              handlerError = error;
            }
          }
        };
        try {
          await Promise.all(this.slots.slice(0, want).map(run));
        } catch {
          // A worker that cannot start or dies: parse here from now on.
          this.failed = true;
          this.end();
        }
        if (handlerError !== undefined) throw handlerError;
        if (!this.failed) return;
      }
      this.local ||= newExtractor(this.assets);
      for (const [index, batch] of batches.entries())
        if (!delivered.has(index)) onBatch(await parseMany(root, batch, this.local));
    } finally {
      this.timer = setTimeout(() => this.end(), IDLE_MS);
      this.timer.unref?.();
    }
  }

  private spawn(): Slot {
    // A small old space makes each worker collect often instead of growing: parsing
    // keeps nothing between files.
    const worker = new Worker(this.file as string, {
      workerData: { assets: this.assets },
      resourceLimits: { maxOldGenerationSizeMb: Number(process.env.YAMORI_PARSE_HEAP_MB) || WORKER_HEAP_MB },
    });
    worker.unref();
    return { worker, busy: false };
  }

  private send(slot: Slot, root: string, rels: string[]): Promise<ParseResult[]> {
    const id = this.nextId++;
    slot.busy = true;
    return new Promise((resolve, reject) => {
      const done = () => {
        slot.busy = false;
        slot.worker.off('message', onMessage);
        slot.worker.off('error', onError);
        slot.worker.off('exit', onExit);
      };
      const onMessage = (message: { id: number; results?: ParseResult[]; error?: string }) => {
        if (message.id !== id) return;
        done();
        if (message.error) reject(new Error(message.error));
        else resolve(message.results || []);
      };
      const onError = (error: Error) => {
        done();
        reject(error);
      };
      const onExit = () => {
        done();
        reject(new Error('parse worker exited'));
      };
      slot.worker.on('message', onMessage);
      slot.worker.on('error', onError);
      slot.worker.on('exit', onExit);
      slot.worker.postMessage({ id, root, rels });
    });
  }

  end(): void {
    clearTimeout(this.timer);
    for (const slot of this.slots) void slot.worker.terminate();
    this.slots = [];
  }
}
