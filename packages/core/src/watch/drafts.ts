// Workflow 4, background drafts (local agent spec §3.4). Deterministic ranking of what
// to draft next, the "improve a local draft" task (small suggested edits, meaning
// changes flagged, never applied), applying an accepted suggestion, and the Claude
// upgrade (a Claude or Codex card for the function flips the draft's origin for good).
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
  kind: 'draft' | 'improve';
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

// What to draft next, best first: functions with no card, then thin or stale local
// drafts to redraft, then local drafts not yet improved. A function is worth more when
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
  store: Pick<WatchStore, 'draft' | 'suggestions' | 'skippedSince' | 'touched'>;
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
      const kind: Candidate['kind'] = draft && !draft.stale && draft.card?.steps?.length >= 2 ? 'improve' : 'draft';
      const key = `${kind}:${file}#${def.name}`;
      if (store.skippedSince(key, now - 24 * 3600_000)) continue;
      if (kind === 'improve' && store.suggestions(file, def.name, true).length) continue;
      const why: string[] = [];
      let score = kind === 'draft' ? (draft ? 60 : 100) : 20;
      why.push(
        kind === 'improve'
          ? 'local draft to improve'
          : draft
            ? draft.stale
              ? 'stale local draft'
              : 'thin local draft'
            : 'no card',
      );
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

// --- improving a local draft ---
export const SUGGESTION_KINDS = ['purpose', 'why', 'plainer', 'context'] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export interface Suggestion {
  kind: SuggestionKind;
  step: number | null;
  text: string;
  changes_meaning: boolean;
}
export const IMPROVE_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['suggestions'],
  properties: {
    suggestions: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'step', 'text', 'changes_meaning'],
        properties: {
          kind: { type: 'string', enum: [...SUGGESTION_KINDS] },
          step: { type: ['integer', 'null'] },
          text: { type: 'string', minLength: 3, maxLength: 240 },
          changes_meaning: { type: 'boolean' },
        },
      },
    },
  },
};

const cardText = (card: DraftCard) =>
  [
    `PURPOSE: ${card.purpose}`,
    ...card.steps.map(
      (step, index) => `${index + 1}. ${step.text}${step.lines ? ` (L${step.lines[0]}–${step.lines[1]})` : ''}`,
    ),
  ].join('\n');

// Keeps suggestions that fit the card: a step number that exists for plainer/why, the
// kinds you have not been dismissing. A suggestion the model marks as changing meaning
// is kept, flagged (never applied by itself).
export function acceptSuggestions(value: unknown, card: DraftCard, quiet: string[]): Suggestion[] {
  // A purpose or outside-context suggestion is about the whole card, never one step.
  const list = (value as { suggestions: Suggestion[] }).suggestions.map((item) =>
    item.kind === 'purpose' || item.kind === 'context' ? { ...item, step: null } : item,
  );
  return list.filter((item) => {
    if (quiet.includes(item.kind)) return false;
    if (item.kind === 'plainer' || item.kind === 'why')
      return item.step !== null && item.step >= 1 && item.step <= card.steps.length;
    return true;
  });
}

export function improveTask(context: FunctionContext, card: DraftCard, quiet: string[]): AgentTask<Suggestion[]> {
  const kinds = SUGGESTION_KINDS.filter((kind) => !quiet.includes(kind));
  return {
    system: [
      `Suggest at most 3 small improvements to the locally drafted card for ${context.def.name}().`,
      'Kinds: purpose (a clearer one-line purpose that says where it sits, from its callers),',
      'why (a short reason on a surprising step, with step = its number), plainer (simpler words for',
      'step n that keep its meaning), context (an outside fact the caller relies on, such as',
      '"billing assumes this returns within 3 retries"). Set changes_meaning true if the',
      'suggestion would change what a step says the code does. Return no suggestions if the card is good.',
      `Allowed kinds: ${kinds.join(', ')}.`,
    ].join(' '),
    user: `${contextText(context)}\n\nThe local draft:\n${cardText(card)}\n\nReturn {"suggestions": [{"kind": …, "step": n | null, "text": …, "changes_meaning": true | false}]}`,
    schema: IMPROVE_SCHEMA,
    accept: (value) => acceptSuggestions(value, card, quiet),
    temperature: 0.2,
  };
}

// An accepted suggestion, applied to the local draft (links are kept: only words move).
export function applySuggestion(
  card: DraftCard & { context?: string[] },
  suggestion: { kind: string; step: number | null; text: string },
) {
  const next = { ...card, steps: card.steps.map((step) => ({ ...step })) } as DraftCard & {
    context?: string[];
    steps: (DraftCard['steps'][number] & { why?: string })[];
  };
  const step = suggestion.step ? next.steps[suggestion.step - 1] : undefined;
  if (suggestion.kind === 'purpose') next.purpose = suggestion.text;
  else if (suggestion.kind === 'plainer' && step) step.text = suggestion.text;
  else if (suggestion.kind === 'why' && step) step.why = suggestion.text;
  else if (suggestion.kind === 'context') next.context = [...(card.context ?? []), suggestion.text].slice(-3);
  return next;
}

// You (or Claude, in a batch) accept or dismiss one suggestion. Accepting applies it to
// the local draft; a flagged one is never applied (it would change meaning); dismissing
// records its kind so the same kind is not proposed again and again.
export function settleSuggestion(store: WatchStore, id: number, action: 'accept' | 'dismiss'): boolean {
  const row = store.suggestion(id);
  if (!row || (row.status !== 'open' && row.status !== 'flagged')) return false;
  if (action === 'dismiss') {
    store.settleSuggestion(id, 'dismissed');
    return true;
  }
  const draft = store.draft(row.file, row.symbol);
  if (row.status === 'flagged' || !draft || draft.origin !== 'local-draft') return false;
  store.updateDraftCard(row.file, row.symbol, applySuggestion(draft.card, row));
  store.settleSuggestion(id, 'accepted');
  return true;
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
