// What needs the person: the one list the agent view's panel numbers and the versions view
// shows for a session. Nothing else decides it: the versions view has no judgement of its
// own, so the two never disagree. Code decides; the same sentences give the same list.
import type { Sentence, SentenceKind } from './types.ts';

// Retries are told on their own line, not as an item to read.
export const NEEDS_KINDS: readonly SentenceKind[] = [
  'assumed',
  'setting',
  'unchecked',
  'promise',
  'leftover',
  'dropped',
  'outside',
];

/**
 * The sentences that need the person, in time order: not the ones they kept (accepted),
 * and a leftover only once its lines are confirmed (it then carries `code`).
 */
export function needsYou(sentences: Sentence[], accepted: string[] = []): Sentence[] {
  const kept = new Set(accepted);
  return sentences
    .filter(
      (sentence) =>
        NEEDS_KINDS.includes(sentence.kind) &&
        !kept.has(sentence.id) &&
        (sentence.kind !== 'leftover' || !!sentence.code?.length),
    )
    .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}
