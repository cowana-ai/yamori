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
