// `yamori watch status` and `yamori watch setup`: the local agent's runtime (local
// agent spec §4.2, W1). status only looks (servers on this machine, files under
// ~/.yamori/models); setup downloads a model once you agree to its size, and checks it.
import * as z from 'zod/v4';
import { readGlobalConfig } from '../config/global-config.ts';
import { DEFAULT_MODEL, formatBytes, installedModel, MODELS } from '../watch/models.ts';
import { inspectLocalAgent, watchSettings } from '../watch/service.ts';
import {
  fitsHere,
  installLocalSetup,
  localDownloads,
  planLocalSetup,
  settleSetup,
  setupSettled,
} from '../watch/setup.ts';
import { CliError, EXIT, type Io } from './io.ts';

export const WatchStatusOutput = z.object({
  runtime: z.enum(['ollama', 'llama-server', 'bundled', 'lite']),
  model: z.string().optional(),
  url: z.string().optional(),
  reason: z.string().optional(),
  gate: z.object({ ok: z.boolean(), reason: z.string().optional(), detail: z.string().optional() }).optional(),
  models: z.array(z.object({ id: z.string(), label: z.string(), size: z.string(), installed: z.boolean() })),
});

const LABELS = {
  ollama: 'Ollama',
  'llama-server': 'a running llama-server',
  bundled: 'llama-server, started by Yamori when needed',
  lite: 'lite (no model)',
};

export async function watchStatus(options: { model?: string; endpoint?: string }, io: Io): Promise<number> {
  const { runtime, gate } = await inspectLocalAgent(options);
  const models = Object.values(MODELS).map((model) => ({
    id: model.id,
    label: model.label,
    size: formatBytes(model.bytes),
    installed: !!installedModel(model.id),
  }));
  const value = {
    runtime: runtime.kind,
    ...(runtime.model ? { model: runtime.model } : {}),
    ...(runtime.url ? { url: runtime.url } : {}),
    ...(runtime.reason ? { reason: runtime.reason } : {}),
    ...(gate ? { gate } : {}),
    models,
  };
  if (io.json) {
    io.value(WatchStatusOutput, value);
    return EXIT.ok;
  }
  io.out(`${io.bold('Local agent:')} ${LABELS[runtime.kind]}${runtime.model ? ` · ${runtime.model}` : ''}`);
  if (runtime.reason) io.out(io.dim(`  ${runtime.reason}`));
  if (gate) io.out(gate.ok ? '  Free to work now.' : `  Waiting: ${gate.detail}.`);
  for (const model of models)
    io.out(
      `  ${model.installed ? '✓' : '·'} ${model.id}  ${model.label}, ${model.size}${model.installed ? '' : ' (not downloaded)'}`,
    );
  if (runtime.kind === 'lite')
    io.note(io.dim('  Lite still marks stale bins. `yamori watch setup` offers to download the runtime and model.'));
  return EXIT.ok;
}

export async function watchSetup(
  options: { model?: string; endpoint?: string; yes?: boolean },
  io: Io,
): Promise<number> {
  const plan = await planLocalSetup({ model: options.model ?? DEFAULT_MODEL, endpoint: options.endpoint ?? 'auto' });
  const downloads = localDownloads(plan);
  if (!downloads.length) {
    const runtime = plan.runtime;
    io.out(
      runtime.kind === 'lite'
        ? `Local agent in lite mode. ${runtime.reason ?? ''}`.trim()
        : `Local agent ready with ${runtime.model} on ${LABELS[runtime.kind]}.`,
    );
    return EXIT.ok;
  }

  const what = downloads.join(' and ');
  if (!options.yes && !io.interactive)
    throw new CliError(
      EXIT.declined,
      'declined',
      `Downloading ${what} needs your OK.`,
      'Run it at a terminal, or pass --yes.',
    );
  if (!options.yes && !/^y(es)?$/i.test((await io.ask(`Download ${what}? [y/N] `)).trim())) {
    io.out('Lite mode will continue marking stale bins.');
    return EXIT.declined;
  }
  let shown = -10;
  const model = options.model ?? DEFAULT_MODEL;
  await installLocalSetup(plan, {
    onProgress: (received, total) => {
      const percent = Math.floor((received * 100) / total);
      if (percent >= shown + 10) {
        shown = percent;
        io.note(io.dim(`  ${percent}% of ${formatBytes(total)}`));
      }
    },
  });
  settleSetup(model, 'done');
  io.out('Local agent ready. The runtime and model downloads were verified.');
  return EXIT.ok;
}

// The local agent's first start at a terminal (`yamori mcp install`, `yamori serve`), as the
// extension's (watch/setup.ts): where the model can run it sets itself up, with progress, and
// Ctrl-C skips the download; elsewhere it asks first. Once per model on this machine, whichever
// host comes first; nothing without a terminal; off with localAgent.enabled false in
// ~/.yamori/config.json. A failed download is tried again next time.
export async function localAgentFirstStart(
  io: Io,
  {
    plan: planSetup = planLocalSetup,
    install = installLocalSetup,
    fits = fitsHere,
  }: { plan?: typeof planLocalSetup; install?: typeof installLocalSetup; fits?: typeof fitsHere } = {},
): Promise<'ready' | 'done' | 'declined' | 'cancelled' | 'failed' | undefined> {
  const settings = watchSettings(readGlobalConfig().localAgent);
  if (!settings.enabled || setupSettled(settings.model)) return undefined;
  const plan = await planSetup({ model: settings.model, endpoint: settings.endpoint });
  const downloads = localDownloads(plan);
  if (!downloads.length) {
    settleSetup(settings.model, 'ready');
    return 'ready';
  }
  const what = downloads.join(' and ');
  if (!io.interactive) {
    io.note(io.dim(`Yamori's local agent is not set up yet (${what}): run \`yamori watch setup\` at a terminal.`));
    return undefined;
  }
  if (fits(plan)) io.note(`Setting up Yamori's local agent: ${what}. It runs on this computer. Ctrl-C skips.`);
  else {
    settleSetup(settings.model, 'asked');
    const answer = await io.ask(
      `Yamori's local agent needs ${what}, and this computer may be short of memory or disk for it. Download? [y/N] `,
    );
    if (!/^y(es)?$/i.test(answer.trim())) {
      io.note(io.dim('Lite mode still marks stale steps. `yamori watch setup` sets the model up later.'));
      return 'declined';
    }
  }
  const abort = new AbortController();
  const skip = () => abort.abort();
  process.once('SIGINT', skip);
  let shown = -10;
  try {
    await install(plan, {
      signal: abort.signal,
      onProgress: (received, total) => {
        const percent = Math.floor((received * 100) / total);
        if (percent >= shown + 10) {
          shown = percent;
          io.note(io.dim(`  ${percent}% of ${formatBytes(total)}`));
        }
      },
    });
    settleSetup(settings.model, 'done');
    io.note("Yamori's local agent is ready. The downloads were verified.");
    return 'done';
  } catch (error) {
    if (abort.signal.aborted) {
      settleSetup(settings.model, 'cancelled');
      io.note(io.dim('Skipped. Lite mode still marks stale steps; `yamori watch setup` sets the model up later.'));
      return 'cancelled';
    }
    io.note(`Yamori's local agent could not be set up: ${(error as Error).message}. Yamori tries again next time.`);
    return 'failed';
  } finally {
    process.removeListener('SIGINT', skip);
  }
}
