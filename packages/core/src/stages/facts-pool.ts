// Works out what many files hold on worker threads at once (facts-worker.ts), for a first read of
// a project or a checkout that changed many files: each thread takes batches of files until none
// are left. Threads end after IDLE_MS without work, taking tree-sitter's memory with them. Where no
// worker can start (a bundle without the worker file, the single-file binary), it says so and the
// caller works the files out itself, as before.
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { FileEntry } from './wiring.ts';

const IDLE_MS = 20_000;
const BATCH = 24;
const MAX_THREADS = 4;
// Fewer files than this are worked out faster here than by starting threads.
export const POOL_FROM = 40;

function workerFile(): string | undefined {
  let here: string;
  try {
    here = import.meta.url;
  } catch {
    return undefined;
  }
  if (!here?.startsWith('file:')) return undefined;
  for (const name of ['facts-worker.js', 'facts-worker.mjs', 'facts-worker.ts']) {
    try {
      const file = fileURLToPath(new URL(`./${name}`, here));
      if (fs.existsSync(file)) return file;
    } catch {
      /* next */
    }
  }
  return undefined;
}

type Slot = { worker: Worker };

export class FactsPool {
  private slots: Slot[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;
  private readonly file = process.env.YAMORI_NO_WORKERS ? undefined : workerFile();
  private failed = false;

  get threaded(): boolean {
    return !!this.file && !this.failed;
  }

  /** Each file's wiring entry, by file; undefined when no thread could do it (the caller works them out). */
  async compute(items: { file: string; text: string }[]): Promise<Map<string, FileEntry> | undefined> {
    const out = await this.run<FileEntry & { file: string }>('facts', items);
    if (!out) return undefined;
    return new Map(out.map(({ file, ...rest }) => [file, rest]));
  }

  /** Each file's code graph record parts (graph.cjs scanFiles' extractMany), in order. */
  async extract(items: { rel: string; text: string }[]): Promise<unknown[] | undefined> {
    return this.run<unknown>('extract', items.map(item => ({ file: item.rel, text: item.text })));
  }

  // Batches handed to the threads as each finishes its last; the results in the items' order.
  private async run<T>(kind: 'facts' | 'extract', items: { file: string; text: string }[]): Promise<T[] | undefined> {
    if (!this.threaded || !items.length) return undefined;
    clearTimeout(this.timer);
    const batches: { file: string; text: string }[][] = [];
    for (let at = 0; at < items.length; at += BATCH) batches.push(items.slice(at, at + BATCH));
    const want = Math.max(1, Math.min(Number(process.env.YAMORI_FACT_THREADS) || MAX_THREADS, (os.availableParallelism?.() ?? 4) - 1, batches.length));
    try {
      while (this.slots.length < want) this.slots.push(this.spawn());
      const done: T[][] = new Array(batches.length);
      let next = 0;
      const work = async (slot: Slot) => {
        while (next < batches.length) {
          const index = next++;
          done[index] = (await this.send(slot, kind, batches[index] as { file: string; text: string }[])) as T[];
        }
      };
      await Promise.all(this.slots.slice(0, want).map(work));
      return done.flat();
    } catch {
      // A thread that cannot start or dies: the caller works the files out itself from now on.
      this.failed = true;
      this.end();
      return undefined;
    } finally {
      this.timer = setTimeout(() => this.end(), IDLE_MS);
      this.timer.unref?.();
    }
  }

  private spawn(): Slot {
    const worker = new Worker(this.file as string);
    worker.unref();
    return { worker };
  }

  private send(slot: Slot, kind: 'facts' | 'extract', items: { file: string; text: string }[]): Promise<unknown[]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const done = () => {
        slot.worker.off('message', onMessage);
        slot.worker.off('error', onError);
        slot.worker.off('exit', onExit);
      };
      const onMessage = (message: { id: number; out?: unknown[]; error?: string }) => {
        if (message.id !== id) return;
        done();
        if (message.error) reject(new Error(message.error));
        else resolve(message.out || []);
      };
      const onError = (error: Error) => {
        done();
        reject(error);
      };
      const onExit = () => {
        done();
        reject(new Error('facts worker exited'));
      };
      slot.worker.on('message', onMessage);
      slot.worker.on('error', onError);
      slot.worker.on('exit', onExit);
      slot.worker.postMessage({ id, kind, items });
    });
  }

  end(): void {
    clearTimeout(this.timer);
    for (const slot of this.slots) void slot.worker.terminate();
    this.slots = [];
  }
}

// One pool for the process: the map's reads and its code graph's share its threads.
let shared: FactsPool | undefined;
export const factsPool = (): FactsPool => (shared ??= new FactsPool());
