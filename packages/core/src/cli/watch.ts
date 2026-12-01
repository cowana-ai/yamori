// `yamori watch status` and `yamori watch setup`: the local agent's runtime (local
// agent spec §4.2, W1). status only looks (servers on this machine, files under
// ~/.yamori/models); setup downloads a model once you agree to its size, and checks it.
import * as z from 'zod/v4';
import { checkGates } from '../watch/gates.ts';
import { catalogModel, DEFAULT_MODEL, downloadModel, formatBytes, installedModel, MODELS } from '../watch/models.ts';
import { openNudges } from '../watch/nudges.ts';
import { detectRuntime } from '../watch/runtime.ts';
import { WatchStore } from '../watch/store.ts';
import { watcherOnAt } from '../watch/trust.ts';
import { CliError, EXIT, type Io, usage } from './io.ts';
import { findRoot } from './project.ts';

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
  const runtime = await detectRuntime({ model: options.model ?? DEFAULT_MODEL, endpoint: options.endpoint ?? 'auto' });
  // Lite measures nothing; otherwise one quick look (1 s CPU sample) at the gates.
  const gate =
    runtime.kind === 'lite'
      ? undefined
      : await checkGates(undefined, { cpuSampleMs: 1000, ...(runtime.memory ? { modelMemory: runtime.memory } : {}) });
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
    io.note(io.dim('  Lite still marks stale bins. `yamori watch setup` downloads a model (asks first).'));
  return EXIT.ok;
}

export async function watchSetup(options: { model?: string; yes?: boolean }, io: Io): Promise<number> {
  const id = options.model ?? DEFAULT_MODEL;
  const model = catalogModel(id);
  if (!model)
    throw usage(
      `Unknown model ${id}.`,
      `Use ${Object.keys(MODELS).join(' or ')}, or put your own .gguf in ~/.yamori/models.`,
    );
  if (installedModel(id)) {
    io.out(`${model.label} is already downloaded and checked.`);
    return EXIT.ok;
  }
  const what = `${model.label}, ${formatBytes(model.bytes)} from huggingface.co, checked against its sha256`;
  let consent = options.yes === true;
  if (!consent) {
    if (!io.interactive)
      throw new CliError(
        EXIT.declined,
        'declined',
        `Downloading ${what} needs your OK.`,
        'Run it at a terminal, or pass --yes.',
      );
    consent = /^y(es)?$/i.test((await io.ask(`Download ${what}? [y/N] `)).trim());
  }
  if (!consent) {
    io.out('Nothing downloaded. Lite mode keeps working without a model.');
    return EXIT.declined;
  }
  let shown = -1;
  const file = await downloadModel(id, {
    consent,
    onProgress: (received, total) => {
      const percent = Math.floor((received / total) * 100);
      if (percent >= shown + 10) {
        shown = percent;
        io.note(io.dim(`  ${percent}% of ${formatBytes(total)}`));
      }
    },
  });
  io.out(`Downloaded and checked: ${file}`);
  return EXIT.ok;
}

// `yamori watch nudges`: what the local agent queued for your main agent. With --hook
// (Claude Code's prompt hook) it prints one short line only when some are open, and
// nothing at all otherwise, so a prompt costs no tokens when there is nothing to say.
export async function watchNudges(options: { hook?: boolean }, root: string | undefined, io: Io): Promise<number> {
  let dir: string;
  try {
    dir = await findRoot(root);
  } catch {
    return EXIT.ok;
  }
  if (!watcherOnAt(dir)) {
    if (!options.hook) io.out('The local agent watcher is off for this project.');
    return EXIT.ok;
  }
  const store = new WatchStore(dir);
  try {
    const open = openNudges(store);
    if (options.hook) {
      if (open.length)
        io.out(
          `Yamori's local checks left ${open.length} nudge${open.length === 1 ? '' : 's'} (call get_nudges; advice only, ask before changing code).`,
        );
      return EXIT.ok;
    }
    if (!open.length) io.out('No open nudges.');
    for (const row of open) io.out(`${row.id}. ${row.title}\n   ${row.excerpt.split('\n')[0]}`);
    return EXIT.ok;
  } finally {
    store.close();
  }
}
