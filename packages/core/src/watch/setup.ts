import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readGlobalConfig, type SetupState, writeGlobalConfig } from '../config/global-config.ts';
import { configFile, homeDir } from '../paths.ts';
import type { DownloadOptions } from './download.ts';
import { type CatalogModel, catalogModel, downloadModel, formatBytes, installedModel } from './models.ts';
import { type DetectOptions, detectRuntime, findLlamaServer, type Runtime } from './runtime.ts';
import { installLlamaServer, type RuntimeArchive, runtimeArchive } from './runtime-install.ts';

interface SetupPlan {
  runtime: Runtime;
  modelDownload?: CatalogModel;
  runtimeDownload?: RuntimeArchive;
}

export async function planLocalSetup({
  model,
  endpoint,
  home,
  detect = detectRuntime,
  installed = installedModel,
  find = findLlamaServer,
  archive = runtimeArchive,
}: Pick<DetectOptions, 'endpoint' | 'home'> & {
  model: string;
  detect?: typeof detectRuntime;
  installed?: typeof installedModel;
  find?: typeof findLlamaServer;
  archive?: typeof runtimeArchive;
}): Promise<SetupPlan> {
  const runtime = await detect({ model, ...(endpoint ? { endpoint } : {}), ...(home ? { home } : {}) });
  if (runtime.kind !== 'lite' || (endpoint && endpoint !== 'auto')) return { runtime };

  const existingModel = installed(model, home);
  const modelDownload = existingModel ? undefined : catalogModel(model);
  if (!modelDownload && !existingModel) return { runtime };

  const existingRuntime = find(home);
  const runtimeDownload = existingRuntime ? undefined : archive();
  if (!runtimeDownload && !existingRuntime) {
    return {
      runtime: {
        kind: 'lite',
        reason: 'Yamori has no managed runtime for this platform. Connect a local Ollama or llama-server.',
      },
    };
  }
  return {
    runtime,
    ...(modelDownload ? { modelDownload } : {}),
    ...(runtimeDownload ? { runtimeDownload } : {}),
  };
}

export function localDownloads(plan: SetupPlan): string[] {
  return [plan.runtimeDownload, plan.modelDownload].flatMap((asset) =>
    asset ? [`${asset.label} (${formatBytes(asset.bytes)})`] : [],
  );
}

export async function installLocalSetup(
  plan: SetupPlan,
  options: DownloadOptions & {
    home?: string;
    download?: typeof downloadModel;
    install?: typeof installLlamaServer;
  },
): Promise<void> {
  const runtimeBytes = plan.runtimeDownload?.bytes ?? 0;
  const total = runtimeBytes + (plan.modelDownload?.bytes ?? 0);
  if (plan.runtimeDownload) {
    await (options.install ?? installLlamaServer)(plan.runtimeDownload, {
      ...options,
      onProgress: (received) => options.onProgress?.(received, total),
    });
  }
  options.signal?.throwIfAborted();
  if (plan.modelDownload) {
    await (options.download ?? downloadModel)(plan.modelDownload.id, {
      ...options,
      consent: true,
      onProgress: (received) => options.onProgress?.(runtimeBytes + received, total),
    });
  }
}

// --- The first start, the same in every host (the extension, `yamori mcp install`, `yamori
// serve`): Yamori sets up its runtime and model by itself where the model can run, with
// progress you can cancel, and asks first only where it could not. What it settled is kept
// per model in ~/.yamori/config.json, so this machine downloads or asks once, whichever host
// comes first. A failed download settles nothing: it is tried again on the next start.

const GB = 1e9;
// Free space on the disk that holds Yamori's home (it may not exist yet: its nearest folder).
export function diskFree(dir: string = homeDir()): number | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    try {
      const stat = fs.statfsSync(at);
      return stat.bavail * stat.bsize;
    } catch {
      /* Up one folder. */
    }
    if (path.dirname(at) === at) return undefined;
  }
}
// Where the model can run: memory for it twice over (it waits for that much free), and room
// for the downloads with 1 GB to spare. Elsewhere Yamori asks before downloading.
export function fitsHere(
  plan: SetupPlan,
  { totalMemory = os.totalmem(), freeDisk = diskFree() }: { totalMemory?: number; freeDisk?: number | undefined } = {},
): boolean {
  const need = plan.modelDownload?.memory ?? 0;
  const bytes = (plan.modelDownload?.bytes ?? 0) + (plan.runtimeDownload?.bytes ?? 0);
  return totalMemory >= 2 * need && (freeDisk === undefined || freeDisk >= bytes + GB);
}

// Whether this machine's first start for the model is settled (set up, cancelled, asked, or
// nothing to download).
export function setupSettled(model: string, file: string = configFile()): SetupState | undefined {
  return readGlobalConfig(file).localAgent?.setup?.[model];
}
export function settleSetup(model: string, state: SetupState, file: string = configFile()): void {
  const localAgent = readGlobalConfig(file).localAgent ?? {};
  writeGlobalConfig({ localAgent: { ...localAgent, setup: { ...localAgent.setup, [model]: state } } }, file);
}
