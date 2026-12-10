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
import type { Row } from './style.ts';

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
  const s = io.style;
  const agent: Row[] = [['Runtime', LABELS[runtime.kind]]];
  if (runtime.model) agent.push(['Model', runtime.model]);
  if (runtime.url) agent.push(['Address', runtime.url]);
  if (runtime.reason) agent.push(['Note', runtime.reason]);
  if (gate) agent.push(['Now', gate.ok ? s.good('free to work') : s.warn(`waiting: ${gate.detail}`)]);
  const idWidth = Math.max(...models.map((model) => model.id.length));
  const labelWidth = Math.max(...models.map((model) => model.label.length));
  const out = [
    s.heading('Local agent'),
    s.rows(agent, { dimLabels: true }),
    '',
    s.heading('Models'),
    ...models.map(
      (model) =>
        `  ${s.mark(model.installed ? 'ok' : 'none')} ${model.id.padEnd(idWidth)}   ${model.label.padEnd(labelWidth)}   ${s.dim(model.size.padStart(7))}${model.installed ? '' : s.dim('  not downloaded')}`,
    ),
  ];
  io.out(out.join('\n'));
  if (runtime.kind === 'lite')
    io.note(
      s.dim(
        `\nLite mode still marks stale steps. Run ${s.code('yamori watch setup')} to download the runtime and model.`,
      ),
    );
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
  const model = options.model ?? DEFAULT_MODEL;
  const download = io.progress(`Downloading ${what}`);
  try {
    await installLocalSetup(plan, { onProgress: (received, total) => download.bar(received, total) });
  } catch (error) {
    download.fail();
    throw error;
  }
  download.done('Downloaded and verified');
  settleSetup(model, 'done');
  io.out(`${io.style.mark('ok')} Local agent ready.`);
  return EXIT.ok;
}

// The local agent's first start at a terminal (`yamori serve`), as the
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
  const download = io.progress(`Downloading ${what}`);
  try {
    await install(plan, {
      signal: abort.signal,
      onProgress: (received, total) => download.bar(received, total),
    });
    download.done("Yamori's local agent is ready. The downloads were verified.");
    settleSetup(settings.model, 'done');
    return 'done';
  } catch (error) {
    download.fail();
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
