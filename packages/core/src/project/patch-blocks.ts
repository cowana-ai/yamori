// Rewrite only the pseudocode blocks whose code changed, and write new blocks for code added
// between them (block-refresh.ts plans which and where they are now; deleted blocks are
// dropped there), in batches of up to 4 written at once. With a quick connection,
// small blocks go to the quick model first; a batch whose answer fails Yamori's check (a
// name that is not in the code, a link outside its block) is written again once with the
// main model. Shared by Describe (api.ts) and the background updates (stages/controller.ts).
import engine from '../engine/engine.cjs';
import { verifyPseudocode } from '../engine/verify.ts';
import cacheModule from '../storage/cache.cjs';
import { planBlockRefresh } from './block-refresh.ts';

export const SMALL_BLOCK_LINES = 80;

interface Connection {
  provider: string;
  cliPath?: string;
  model?: string;
  effort?: string | null;
}
export interface PatchOptions {
  rel: string;
  root: string;
  text: string;
  language?: string;
  saved: any;
  defs: any[];
  main: Connection;
  // The quick model, for small blocks; omitted: the main model writes everything.
  quick?: Connection;
  parallel?: number;
  // Names that exist elsewhere in the project (they are not invented).
  known?: Iterable<string>;
  signal?: AbortSignal;
  onProgress?: (reply: string) => void;
}
export interface PatchResult {
  kind: 'same' | 'patch' | 'full';
  reason?: string;
  value?: any;
  stale?: number;
  calls: number;
  quick: number;
  retried: number;
  model?: string;
}

const snapshotOf = (rel: string, root: string, text: string, language = 'text') => ({
  uri: `file://${root}/${rel}`,
  name: rel.split('/').pop() || rel,
  language,
  text,
  fullText: text,
  fullHash: engine.hash(text),
  startLine: 1,
  endLine: text.split('\n').length,
  workspace: root,
  relPath: rel,
});

// The answer for these blocks is usable: no invented names, every link inside its block.
export function blocksPass(sections: any[], indices: number[], text: string, known: Iterable<string> = []): boolean {
  for (const index of indices) {
    const section = sections[index];
    if (!section?.pseudocode?.trim()) return false;
    for (const link of section.lineMap ?? []) {
      const start = Array.isArray(link) ? link[1] : link.startLine;
      const end = Array.isArray(link) ? link[2] : link.endLine;
      if (start < section.startLine || end > section.endLine) return false;
    }
  }
  const check = verifyPseudocode({
    source: { text, startLine: 1 },
    sections: indices.map((index) => sections[index]),
    known: new Set(known),
    level: 'logic',
  });
  return !check.findings.some((finding: any) => finding.kind === 'name');
}

export async function patchBlocks(options: PatchOptions): Promise<PatchResult> {
  const { rel, root, text, saved, defs, main, quick, signal } = options;
  const plan = saved ? planBlockRefresh(saved, text, defs) : ({ kind: 'full', reason: 'no saved pseudocode' } as const);
  const counts = { calls: 0, quick: 0, retried: 0 };
  if (plan.kind === 'same') return { kind: 'same', value: { ...saved, ...plan.previous }, ...counts };
  if (plan.kind === 'full') return { kind: 'full', reason: plan.reason, ...counts };
  const snapshot = snapshotOf(rel, root, text, options.language);
  const batches: number[][] = [];
  for (const index of plan.stale) {
    const last = batches.at(-1);
    if (last && last.length < 4) last.push(index);
    else batches.push([index]);
  }
  const small = (batch: number[]) =>
    batch.every((index) => {
      const section = plan.previous.sections[index];
      return !!section && section.endLine - section.startLine + 1 <= SMALL_BLOCK_LINES;
    });
  // The quick model gets the surrounding code in the prompt and no file reading (with it, the
  // CLI runs in plan mode and may not keep the quick model); the main model may read files.
  const write = (batch: number[], connection: Connection, progress: boolean) => {
    counts.calls++;
    return engine.generate({
      ...connection,
      signal,
      ...(connection === quick ? {} : { readRoot: root }),
      source: snapshot,
      level: 'logic',
      sourceRefresh: {
        patch: true,
        previous: plan.previous,
        staleBlocks: batch,
        changedRanges: [],
        sharedContext: cacheModule.refreshSupport(
          snapshot,
          batch.map((index) => plan.previous.sections[index]),
          defs,
          6000,
        ),
      },
      ...(progress && options.onProgress
        ? { onProgress: (update: any) => update?.reply && options.onProgress?.(update.reply) }
        : {}),
    } as any) as Promise<any>;
  };
  const results: any[] = [];
  let model: string | undefined;
  let failure: { error: unknown } | undefined;
  const queue = batches.map((batch, at) => ({ batch, at }));
  // A batch that fails on the main model fails the whole patch (nothing is saved), so
  // no further batch is started; the ones already running finish.
  const worker = async () => {
    for (let next = queue.shift(); next && !failure; next = queue.shift()) {
      const { batch, at } = next;
      let value: any;
      if (quick && small(batch)) {
        counts.quick++;
        value = await write(batch, quick, at === 0).catch(() => undefined);
        if (!value || !blocksPass(value.sections ?? [], batch, text, options.known)) {
          counts.retried++;
          value = undefined;
        }
      }
      try {
        value ??= await write(batch, main, at === 0);
      } catch (error) {
        failure ??= { error };
        queue.length = 0;
        return;
      }
      model ??= value?.actualModel || value?.model;
      results[at] = value;
    }
  };
  const parallel = Math.max(1, Math.min(8, options.parallel ?? 6));
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
  // The calls made still count (the background budget spends them).
  if (failure) {
    const error = failure.error instanceof Error ? failure.error : new Error(String(failure.error));
    throw Object.assign(error, { calls: counts.calls });
  }
  const sections = plan.previous.sections.map((section, index) => {
    const at = batches.findIndex((batch) => batch.includes(index));
    return at >= 0 ? (results[at]?.sections?.[index] ?? section) : section;
  });
  return { kind: 'patch', value: { ...plan.previous, sections }, stale: plan.stale.length, ...counts, ...(model ? { model } : {}) };
}
