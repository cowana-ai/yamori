// The commit sentence's model words (DESIGN.md v5: "Customers can now pay yearly and get 20%
// off. Before, every plan was monthly."), cached by (sha, steps) as digest.ts commitKey.
// The model gets only the changed steps' card words and their cards before and after the
// commit; code decides which commits and steps. Same answer shape and checks as the
// versions view's words (history/words.ts). Without an answer the type-1 sentence stays.
import crypto from 'node:crypto';
import { HISTORY_WORDS_SCHEMA, parseHistoryWords, type WordsTask } from '../history/words.ts';

export const COMMIT_WORDS_SCHEMA = HISTORY_WORDS_SCHEMA;
export const parseCommitWords = parseHistoryWords;

export interface CommitWordsInput {
  key: string;
  steps: { words: string; where: string; before?: string; after?: string }[];
}

const MAX_CARD = 1400;
const MAX_INPUT = 20_000;
const cut = (card: string | undefined) =>
  card === undefined ? '(not there)' : card.length > MAX_CARD ? `${card.slice(0, MAX_CARD)}\n…` : card;
const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

const PROMPT = `You are Yamori. A person is looking back over their project's history, one commit at a time. They don't read code. For each COMMIT below, write what behaves differently in the product now, then how it was before, in plain words: at most 30 words, one or two short sentences ("Customers can now pay yearly and get 20% off. Before, every plan was monthly."). Use a code name only when a person sees it (a label, a page, a command). No jargon, no verdicts ("good", "risky", "should") and no advice. Say only what the cards below show.

Answer with JSON: {"sentences": [{"key": "<the key given>", "text": "<the sentence>"}]}. Use only the keys given.

{input}`;

/** The model task for the commits the cache lacks words for; undefined when it has them all. */
export function commitWordsTask(items: CommitWordsInput[], have: (key: string) => boolean): WordsTask | undefined {
  const asked = items.filter((item) => !have(item.key) && item.steps.length);
  if (!asked.length) return undefined;
  let body = asked
    .map(
      (item) =>
        `COMMIT key=${item.key}\n${item.steps
          .map(
            (step) =>
              `- step "${step.words}" (${step.where})\n  card before:\n${indent(cut(step.before))}\n  card after:\n${indent(cut(step.after))}`,
          )
          .join('\n')}`,
    )
    .join('\n\n');
  if (body.length > MAX_INPUT) body = `${body.slice(0, MAX_INPUT)}\n…`;
  const prompt = PROMPT.replace('{input}', body);
  return {
    key: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16),
    prompt,
    keys: asked.map((item) => item.key),
  };
}
