// The versions view's model words (DESIGN.md v4: "model wording is cached by (snapshot
// pair, step id)"): one sentence per version card saying what the product does at that
// version (states.png: "Every plan is monthly.", "Yearly pricing exists, with 20% off.").
// The model gets only the changed steps' card words and their code at each snapshot, never
// the log or other files; code decides which steps and versions there are, and an answer
// for anything not asked is dropped. Without a model (or before it answers) the cards keep
// code's own wording.
import crypto from 'node:crypto';

const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
/** The cache key of a version's sentence: its snapshot pair and the steps it changed. */
export const versionKey = (from: string, to: string, steps: string[]) =>
  hash(`version\n${from}\n${to}\n${[...steps].sort().join(',')}`);

export interface WordStep {
  id: string;
  words: string;
  where: string;
  // The step's code at that version (absent: the step is not there).
  code?: string;
}
export interface WordsInput {
  agent: string;
  asked?: string;
  versions: { key: string; label: string; before: boolean; steps: WordStep[] }[];
}
export interface WordsTask {
  key: string;
  prompt: string;
  keys: string[];
}

const MAX_CODE = 1600;
const MAX_INPUT = 20_000;
const MAX_TEXT = 240;
const text = (max: number) => ({ type: 'string', maxLength: max });
export const HISTORY_WORDS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sentences: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { key: text(40), text: text(MAX_TEXT) },
        required: ['key', 'text'],
      },
    },
  },
  required: ['sentences'],
};

const PROMPT = `You are Yamori. A person handed work to a coding agent ({agent}) and is looking at what it did as versions of their product. They don't read code. Write for them: plain, specific words about what the product does, not about code. Use a code name only when a person sees it (a label, a page, a command). No jargon, no verdicts ("good", "risky", "should") and no advice: never tell the person what to do, check or consider. Say only what the code below shows.

For each VERSION, write one sentence (at most 22 words) saying what the product does at that version, about the steps listed for it. For the version marked "before", say how it worked before the agent started.

Answer with JSON: {"sentences": [{"key": "<the key given>", "text": "<the sentence>"}]}. Use only the keys given.

{input}`;

const cut = (code: string | undefined) =>
  code === undefined ? '(not there)' : code.length > MAX_CODE ? `${code.slice(0, MAX_CODE)}\n…` : code;
const stepText = (step: WordStep, label: string) =>
  `- step "${step.words}" (${step.where})\n  code ${label}:\n${cut(step.code)
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')}`;

/** The model task for the sentences the cache lacks; undefined when it has them all. */
export function historyWordsTask(input: WordsInput, have: (key: string) => boolean): WordsTask | undefined {
  const versions = input.versions.filter((version) => !have(version.key) && version.steps.length);
  if (!versions.length) return undefined;
  const parts: string[] = [];
  if (input.asked) parts.push(`The person asked: "${input.asked}"`);
  for (const version of versions)
    parts.push(
      `VERSION key=${version.key} (${version.before ? 'before' : version.label})\n${version.steps
        .map((step) => stepText(step, version.before ? 'before' : 'at this version'))
        .join('\n')}`,
    );
  let body = parts.join('\n\n');
  if (body.length > MAX_INPUT) body = `${body.slice(0, MAX_INPUT)}\n…`;
  const keys = versions.map((version) => version.key);
  const prompt = PROMPT.replace('{agent}', input.agent).replace('{input}', body);
  return { key: hash(prompt), prompt, keys };
}

/** The model's sentences for the task's keys: one line each, nothing for a key not asked. */
export function parseHistoryWords(raw: string, task: WordsTask): Record<string, string> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/```$/, ''),
    );
  } catch {
    return undefined;
  }
  const list = (value as { sentences?: unknown })?.sentences;
  if (!Array.isArray(list)) return undefined;
  const out: Record<string, string> = {};
  for (const item of list) {
    const key = typeof item?.key === 'string' ? item.key : '';
    const words = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
    if (!task.keys.includes(key) || !words || words.length > MAX_TEXT || /```|https?:\/\//.test(words)) continue;
    out[key] = /[.!?]$/.test(words) ? words : `${words}.`;
  }
  return out;
}
