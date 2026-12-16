// Where the local agent's model runs (local agent spec §4, §4.2, §9). In order: a
// running Ollama, a running llama-server (Hermes Agent's or any OpenAI-compatible
// server on this machine), else llama-server started by Yamori with a downloaded or
// BYO model. With none of those it is lite: no model, and no process is ever started.
// Only loopback addresses are used; a remote endpoint is refused.
import { type ChildProcess, spawn as spawnProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { homeDir } from '../paths.ts';
import { type CatalogModel, catalogModel, DEFAULT_MODEL, installedModel, MODELS } from './models.ts';
import { managedLlamaServer } from './runtime-install.ts';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
export const LLAMA_SERVER_URL = 'http://127.0.0.1:8080';
export const IDLE_EXIT_MS = 10 * 60 * 1000;
// The context Yamori starts its own llama-server with, in tokens.
export const BUNDLED_CONTEXT = 8192;

export type RuntimeKind = 'ollama' | 'llama-server' | 'bundled' | 'lite';
export interface Runtime {
  kind: RuntimeKind;
  // OpenAI-compatible base (llama-server, bundled) or Ollama's base URL.
  url?: string;
  // The model name to send (Ollama tag or the server's model id).
  model?: string;
  // Whether the model can call tools; undefined until the first try tells.
  tools?: boolean;
  binary?: string;
  modelPath?: string;
  memory?: number;
  catalog?: CatalogModel;
  // Why it is lite, in plain words.
  reason?: string;
}
export interface DetectOptions {
  endpoint?: string;
  model?: string;
  home?: string;
  fetch?: typeof globalThis.fetch;
  // Finds an executable on PATH; injectable for tests.
  which?: (name: string) => string | undefined;
}

export function isLoopback(url: string): boolean {
  try {
    const { hostname, protocol } = new URL(url);
    return (
      (protocol === 'http:' || protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)
    );
  } catch {
    return false;
  }
}

export function whichOnPath(name: string, env = process.env): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (dir && fs.statSync(file).isFile()) return file;
      } catch {
        /* Not here. */
      }
    }
  }
  return undefined;
}

// Prefer Yamori’s verified runtime, then an existing llama.cpp installation.
export function findLlamaServer(home = homeDir(), which = whichOnPath): string | undefined {
  const managed = managedLlamaServer(home);
  if (managed && fs.existsSync(managed)) return managed;
  const own = path.join(home, 'runtime', 'llama', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  return fs.existsSync(own) ? own : which('llama-server');
}

// A server's reply, read field by field and checked where used.
// biome-ignore lint/suspicious/noExplicitAny: untyped JSON from a local server.
type Reply = any;

async function getJSON(fetcher: typeof globalThis.fetch, url: string, timeout = 1500): Promise<Reply> {
  if (!isLoopback(url)) throw new Error('Only servers on this machine are used.');
  const response = await fetcher(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Match Qwen family and size exactly. Ollama tags and llama-server IDs
// may add a namespace, quantization suffix, or GGUF file extension.
function servesModel(name: string, wanted: string): boolean {
  if (name === wanted || name === wanted + ':latest') return true;
  if (!catalogModel(wanted)) return false;
  const variant = (id: string) => /^(qwen3(?:\.5)?)[-:](\d+b)(?=$|[-:._])/i.exec(id.split(/[\\/]/).at(-1) || '');
  const actual = variant(name),
    expected = variant(wanted);
  return !!actual && actual[1]?.toLowerCase() === expected?.[1] && actual[2]?.toLowerCase() === expected?.[2];
}

function modelProfile(model: string): CatalogModel | undefined {
  return Object.values(MODELS).find((entry) => servesModel(model, entry.id));
}

// Ollama: the wanted model if it is pulled (a catalog id matches qwen3 of that size),
// else none. Capabilities say whether it calls tools.
async function ollama(fetcher: typeof globalThis.fetch, base: string, wanted: string): Promise<Runtime | undefined> {
  let tags: Reply;
  try {
    tags = await getJSON(fetcher, `${base}/api/tags`);
  } catch {
    return undefined;
  }
  const names: string[] = (Array.isArray(tags?.models) ? tags.models : [])
    .filter((item: Reply) => item && !item.remote_host && !item.remote_model)
    .map((item: Reply) => item.model || item.name)
    .filter(
      (name: unknown) => typeof name === 'string' && !/(?:^|[:-])cloud(?:$|[:-])/i.test(name) && !/embed/i.test(name),
    );
  const pick = names.find((name) => servesModel(name, wanted));
  if (!pick) return undefined;
  let tools: boolean | undefined;
  try {
    const response = await fetcher(`${base}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: pick }),
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    const details: Reply = response.ok ? await response.json() : undefined;
    if (Array.isArray(details?.capabilities)) tools = details.capabilities.includes('tools');
  } catch {
    /* Capabilities unknown: the first try tells. */
  }
  const catalog = modelProfile(pick);
  return {
    kind: 'ollama',
    url: base,
    model: pick,
    ...(catalog?.template ? { catalog } : {}),
    ...(tools === undefined ? {} : { tools }),
  };
}

// An OpenAI-compatible server already running (llama-server, Hermes Agent's, LM Studio…).
async function openAI(
  fetcher: typeof globalThis.fetch,
  base: string,
  wanted: string,
  allowOtherModel: boolean,
): Promise<Runtime | undefined> {
  try {
    const url = base.replace(/\/v1\/?$/, '');
    const models = await getJSON(fetcher, `${url}/v1/models`);
    const ids = (Array.isArray(models?.data) ? models.data : [])
      .map((entry: Reply) => entry?.id)
      .filter((id: unknown): id is string => typeof id === 'string' && !!id);
    const model = ids.find((id: string) => servesModel(id, wanted)) ?? (allowOtherModel ? ids[0] : undefined);
    if (!model) return undefined;
    const catalog = modelProfile(model);
    return { kind: 'llama-server', url, model, ...(catalog?.template ? { catalog } : {}) };
  } catch {
    return undefined;
  }
}

export async function detectRuntime(options: DetectOptions = {}): Promise<Runtime> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const wanted = (options.model || DEFAULT_MODEL).trim();
  const endpoint = (options.endpoint || 'auto').trim();
  const home = options.home ?? homeDir();
  if (endpoint !== 'auto') {
    if (!isLoopback(endpoint))
      return { kind: 'lite', reason: 'The endpoint is not on this machine; the local agent only uses local servers.' };
    const base = endpoint.replace(/\/+$/, '');
    return (
      (await ollama(fetcher, base, wanted)) ??
      (await openAI(fetcher, base, wanted, true)) ?? { kind: 'lite', reason: `Nothing answers at ${base}.` }
    );
  }
  const running =
    (await ollama(fetcher, OLLAMA_URL, wanted)) ??
    (await openAI(fetcher, LLAMA_SERVER_URL, wanted, !catalogModel(wanted)));
  if (running) return running;
  const model = installedModel(wanted, home);
  const binary = findLlamaServer(home, options.which);
  if (model && binary)
    return {
      kind: 'bundled',
      binary,
      modelPath: model.path,
      memory: model.memory,
      model: path.basename(model.path, '.gguf'),
      ...(model.model ? { catalog: model.model } : {}),
    };
  const catalog = catalogModel(wanted);
  return {
    kind: 'lite',
    reason: !model
      ? catalog
        ? `${catalog.label} is not downloaded.`
        : `No model named ${wanted} in ~/.yamori/models.`
      : 'No llama-server on this machine (Ollama or llama.cpp can run the model).',
  };
}

export type SpawnLike = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => Pick<ChildProcess, 'kill' | 'once' | 'pid'> & {
  exitCode?: number | null;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

// llama-server started on demand for a 'bundled' runtime and stopped after
// IDLE_EXIT_MS with no calls. ensure() starts it only when the gate says so.
export class LocalServer {
  private child?: ReturnType<SpawnLike>;
  private starting?: Promise<string>;
  private generation = 0;
  private idle?: ReturnType<typeof setTimeout>;
  url?: string;
  private runtime: Runtime;
  private deps: {
    spawn?: SpawnLike;
    fetch?: typeof globalThis.fetch;
    port?: () => Promise<number>;
    idleMs?: number;
    readyMs?: number;
    compact?: boolean;
  };
  constructor(runtime: Runtime, deps: LocalServer['deps'] = {}) {
    this.runtime = runtime;
    this.deps = deps;
  }
  get running(): boolean {
    return !!this.child && this.child.exitCode == null;
  }
  get active(): boolean {
    return this.running || !!this.starting;
  }
  async ensure(): Promise<string> {
    this.touch();
    if (this.url && this.running) return this.url;
    if (!this.starting) {
      const attempt = this.start(this.generation).finally(() => {
        if (this.starting === attempt) this.starting = undefined;
      });
      this.starting = attempt;
    }
    return this.starting;
  }
  private async start(generation: number): Promise<string> {
    const { binary, modelPath } = this.runtime;
    if (!binary || !modelPath) throw new Error('No local model to start.');
    const port = await (this.deps.port ?? freePort)();
    if (generation !== this.generation) throw new Error('Stopped while starting llama-server.');
    const args = [
      '-m',
      modelPath,
      '--jinja',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '-c',
      String(BUNDLED_CONTEXT),
      ...(this.deps.compact ? ['--parallel', '1', '-ngl', '8', '--mmap', '--no-warmup', '-b', '128', '-ub', '64'] : []),
      '--no-webui',
    ];
    const child = (this.deps.spawn ?? (spawnProcess as unknown as SpawnLike))(binary, args, {
      stdio: 'ignore',
      windowsHide: true,
      ...(path.isAbsolute(binary) ? { cwd: path.dirname(binary) } : {}),
    });
    this.child = child;
    let launchError: Error | undefined;
    child.once('error', (error: Error) => {
      launchError = error;
      if (this.child === child) this.child = undefined;
    });
    child.once('exit', () => {
      if (this.child === child) {
        this.child = undefined;
        this.url = undefined;
      }
    });
    const url = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + (this.deps.readyMs ?? 120_000);
    const fetcher = this.deps.fetch ?? globalThis.fetch;
    while (Date.now() < deadline) {
      if (generation !== this.generation) throw new Error('Stopped while starting llama-server.');
      if (launchError) throw new Error('Could not start llama-server.', { cause: launchError });
      if (!this.running) throw new Error('llama-server exited while loading the model.');
      try {
        const response = await fetcher(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        if (response.ok) {
          if (this.child === child) {
            this.url = url;
            this.touch();
            return url;
          }
        }
      } catch {
        /* Still loading. */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (generation !== this.generation) throw new Error('Stopped while starting llama-server.');
    this.stop();
    throw new Error('llama-server did not become ready in time.');
  }
  touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.deps.idleMs ?? IDLE_EXIT_MS);
    this.idle.unref?.();
  }
  stop(): void {
    clearTimeout(this.idle);
    this.generation++;
    this.starting = undefined;
    this.child?.kill();
    this.child = undefined;
    this.url = undefined;
  }
}
