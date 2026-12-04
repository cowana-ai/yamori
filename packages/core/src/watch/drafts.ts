// Workflow 4, background drafts (local agent spec §3.4): deterministic ranking of what
// to draft next, and the upgrade (a card from the main agent for the function flips the
// draft's origin for good). Suggested edits to drafts are deferred (ui/local-agent-full).
import type { Schema } from '../ai/json-check.ts';
import type { AgentTask } from '../ai/local-agent.ts';
import type { DraftCard } from './draft.ts';
import { cardFor, contextText, definitionsOf, endOf, type FunctionContext, startOf } from './prefill.ts';
import type { DraftRow, WatchStore } from './store.ts';

// biome-ignore lint/suspicious/noExplicitAny: the graph and explanations are untyped JSON.
type Json = any;

export interface Candidate {
  file: string;
  symbol: string;
  kind: 'draft';
  score: number;
  why: string[];
}

// A card from the main agent (Claude, Codex, Cursor) covers this function, current or
// not: a section named after it, or (when the cache is current) one overlapping it. An
// out-of-date Claude card is still Claude's: the main agent refreshes it, not the local
// model.
export function hasAgentCard(graph: Json, explanations: Json, file: string, symbol: string): boolean {
  const view = explanations?.[file]?.logic || explanations?.[file]?.overview;
  if (!view?.sections?.length) return false;
  const def = definitionsOf(graph, file).find((item) => item.name === symbol);
  const named = new RegExp(`(^|[^\\w])${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`);
  if (view.sections.some((section: { title?: string }) => named.test(section.title || ''))) return true;
  return !!def && view.hash === graph?.files?.[file]?.hash && !!cardFor(explanations, file, def);
}

// What to draft next, best first: functions with no card, then local drafts whose code
// changed (stale: drafted again), then thin ones. A function is worth more when
// it is called a lot, changed lately, or sits where you are working. Never a function
// with a Claude or Codex card; never one skipped in the last day; never a one-liner.
export function rankCandidates({
  graph,
  explanations,
  store,
  focusFile,
  now = Date.now(),
  limit = 20,
}: {
  graph: Json;
  explanations: Json;
  store: Pick<WatchStore, 'draft' | 'skippedSince' | 'touched'>;
  focusFile?: string;
  now?: number;
  limit?: number;
}): Candidate[] {
  const calls = new Map<string, number>();
  for (const edge of graph?.edges ?? [])
    for (const name of edge.names ?? []) calls.set(name, (calls.get(name) ?? 0) + 1);
  const out: Candidate[] = [];
  for (const [file, info] of Object.entries(graph?.files ?? {}) as [string, Json][]) {
    if (info?.test || info?.contextFile) continue;
    const touched = store.touched(file);
    for (const def of definitionsOf(graph, file)) {
      if (def.kind === 'class' || endOf(def) - startOf(def) < 2) continue;
      if (hasAgentCard(graph, explanations, file, def.name)) continue;
      const draft = store.draft(file, def.name);
      if (draft && draft.origin !== 'local-draft') continue;
      // A current local draft with a few steps is done until its code changes.
      if (draft && !draft.stale && draft.card?.steps?.length >= 2) continue;
      const kind: Candidate['kind'] = 'draft';
      if (store.skippedSince(`draft:${file}#${def.name}`, now - 24 * 3600_000)) continue;
      const why: string[] = [];
      let score = !draft ? 100 : draft.stale ? 70 : 50;
      why.push(!draft ? 'no card' : draft.stale ? 'stale local draft' : 'thin local draft');
      const used = calls.get(def.name) ?? 0;
      if (used) {
        score += Math.min(20, used * 4);
        why.push(`called from ${used} place${used === 1 ? '' : 's'}`);
      }
      if (touched && now - touched.at < 24 * 3600_000) {
        score += 15;
        why.push('changed today');
      }
      if (focusFile === file) {
        score += 25;
        why.push('where you are working');
      }
      out.push({ file, symbol: def.name, kind, score, why });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, limit);
}

// After a main-agent card lands (Describe, save_pseudocode): every local draft it
// covers is upgraded. Returns the upgraded functions.
export function syncUpgrades(store: WatchStore, graph: Json, explanations: Json, file?: string): string[] {
  const upgraded: string[] = [];
  for (const draft of store.drafts(file) as DraftRow[]) {
    if (draft.origin !== 'local-draft') continue;
    if (
      hasAgentCard(graph, explanations, draft.file, draft.symbol) &&
      store.upgradeDraft(draft.file, draft.symbol, 'claude')
    )
      upgraded.push(`${draft.file}#${draft.symbol}`);
  }
  return upgraded;
}
