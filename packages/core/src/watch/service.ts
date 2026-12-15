// The local agent's runtime as the watcher sees it (local agent spec §2, §4, §7):
// settings, the detected runtime, the gates, and the one on-demand server. Work asks
// for a model through acquire(): lite gets none and starts nothing; a closed gate
// defers (the caller keeps the job); otherwise the server is started if needed.
import { checkGates, type GateOptions, type GateProbe, type GateResult, systemProbe } from './gates.ts';
import { DEFAULT_MODEL } from './models.ts';
import { detectRuntime, LocalServer, type Runtime, type SpawnLike } from './runtime.ts';

export interface WatchSettings {
  enabled: boolean;
  showActivity: boolean;
  model: string;
  endpoint: string;
  mutationN: number;
  mutantCap: number;
  maxSteps: number;
}
export const WATCH_DEFAULTS: WatchSettings = {
  enabled: true,
  showActivity: true,
  model: DEFAULT_MODEL,
  endpoint: 'auto',
  mutationN: 5,
  mutantCap: 40,
  maxSteps: 8,
};
const clampInt = (value: unknown, min: number, max: number, fallback: number) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : fallback;
export function watchSettings(raw: Partial<Record<keyof WatchSettings, unknown>> = {}): WatchSettings {
  return {
    enabled: raw.enabled !== false,
    showActivity: raw.showActivity !== false,
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : WATCH_DEFAULTS.model,
    endpoint: typeof raw.endpoint === 'string' && raw.endpoint.trim() ? raw.endpoint.trim() : 'auto',
    mutationN: clampInt(raw.mutationN, 1, 100, WATCH_DEFAULTS.mutationN),
    mutantCap: clampInt(raw.mutantCap, 1, 500, WATCH_DEFAULTS.mutantCap),
    maxSteps: clampInt(raw.maxSteps, 1, 16, WATCH_DEFAULTS.maxSteps),
  };
}

/** Read model availability and machine readiness without starting a model server. */
export async function inspectLocalAgent(options: { model?: string; endpoint?: string; home?: string } = {}) {
  const runtime = await detectRuntime(options);
  const gate =
    runtime.kind === 'lite'
      ? undefined
      : await checkGates(undefined, {
          cpuSampleMs: 1000,
          modelMemory: runtime.memory,
        });
  return { runtime, gate };
}

// Free memory a job asks for while this host's model server is already loaded.
const LOADED_HEADROOM = 0.75e9;

export type Acquired =
  | { kind: 'lite'; reason: string }
  | { kind: 'deferred'; gate: GateResult }
  | { kind: 'model'; runtime: Runtime; url: string; compact?: boolean; release?: () => void };

export interface RuntimeDeps {
  fetch?: typeof globalThis.fetch;
  spawn?: SpawnLike;
  probe?: GateProbe;
  gateOptions?: GateOptions;
  which?: (name: string) => string | undefined;
  home?: string;
  detect?: typeof detectRuntime;
}

export class AgentRuntime {
  private detected?: Promise<Runtime>;
  private server?: LocalServer;
  private summaryServer?: LocalServer;
  private settings: WatchSettings;
  private deps: RuntimeDeps;
  constructor(settings: WatchSettings, deps: RuntimeDeps = {}) {
    this.settings = settings;
    this.deps = deps;
  }
  runtime(): Promise<Runtime> {
    this.detected ||= (this.deps.detect ?? detectRuntime)({
      endpoint: this.settings.endpoint,
      model: this.settings.model,
      ...(this.deps.home ? { home: this.deps.home } : {}),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(this.deps.which ? { which: this.deps.which } : {}),
    });
    return this.detected;
  }
  // Settings changed or a model was downloaded: look again (stops a server we started).
  refresh(settings: WatchSettings = this.settings): void {
    this.settings = settings;
    this.detected = undefined;
    this.stop();
    this.server = undefined;
  }
  // Lite before the gates: lite never measures the machine nor starts anything.
  async acquire(workload?: 'summary'): Promise<Acquired> {
    const runtime = await this.runtime();
    if (runtime.kind === 'lite') return { kind: 'lite', reason: runtime.reason ?? 'No local model.' };
    const probe = this.deps.probe ?? systemProbe;
    // A model this host already loaded holds its memory, and those pages no longer count as
    // free: the next job needs headroom, not the model's memory a second time.
    const loaded = runtime.kind === 'bundled' && !!this.server?.running && !!this.server.url;
    const options: GateOptions = loaded
      ? { ...this.deps.gateOptions, modelMemory: LOADED_HEADROOM, memoryCap: this.deps.gateOptions?.memoryCap ?? 0 }
      : { modelMemory: runtime.memory, ...this.deps.gateOptions };
    let compact = false;
    let gate = await checkGates(probe, options);
    // A short summary can use pageable CPU weights and small compute buffers.
    // Keep the full-model budget for normal background jobs and unprofiled models.
    if (
      gate.reason === 'memory' &&
      workload === 'summary' &&
      runtime.kind === 'bundled' &&
      runtime.catalog &&
      probe.platform === 'darwin'
    ) {
      const pressure = await probe.memoryPressure?.();
      if (pressure === 1 || pressure === 2) {
        compact = true;
        // The mapped weights can be reclaimed. Still require room for most of
        // the file and at least 1.5 GB for inference on modest models.
        const budget = loaded ? LOADED_HEADROOM : Math.max(1.5e9, runtime.catalog.bytes * 0.75);
        gate = await checkGates(probe, {
          ...options,
          modelMemory: budget,
          memoryCap: this.deps.gateOptions?.memoryCap ?? 0,
        });
      }
    }
    if (!gate.ok) return { kind: 'deferred', gate };
    if (runtime.kind !== 'bundled') return { kind: 'model', runtime, url: runtime.url as string };
    if (this.summaryServer)
      return { kind: 'deferred', gate: { ok: false, detail: 'a local summary is already running' } };
    const serverOptions = {
      ...(this.deps.spawn ? { spawn: this.deps.spawn } : {}),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
    };
    if (workload === 'summary' && !this.server?.active) {
      const server = new LocalServer(runtime, { ...serverOptions, compact });
      this.summaryServer = server;
      const release = () => {
        server.stop();
        if (this.summaryServer === server) this.summaryServer = undefined;
      };
      try {
        return { kind: 'model', runtime, url: await server.ensure(), compact, release };
      } catch (error) {
        release();
        throw error;
      }
    }
    this.server ||= new LocalServer(runtime, serverOptions);
    return { kind: 'model', runtime, url: await this.server.ensure() };
  }
  touch(): void {
    this.server?.touch();
  }
  stop(): void {
    this.summaryServer?.stop();
    this.summaryServer = undefined;
    this.server?.stop();
  }
}
