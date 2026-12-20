// A step that joined the map with no model call has a draft for its text (its docstring,
// else its name in words: "Suggest"). The local model words it: 3 to 10 everyday words
// saying what the step does, from the function's code and the text of the step that calls
// it. No tools: the context is all given. Yamori's own code checks the answer.
import type { Schema } from '../ai/json-check.ts';
import { type AgentTask, AttemptFailure } from '../ai/local-agent.ts';

export const STEP_TEXT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['what'],
  properties: { what: { type: 'string', minLength: 3, maxLength: 90 } },
};
// The code given to the model, at most.
export const MAX_SOURCE_LINES = 80;
export const MAX_SOURCE_CHARS = 4000;

export interface StepTextContext {
  file: string;
  symbol: string;
  // The function's lines as they are now, and where they start.
  source: string[];
  start: number;
  draft: string;
  stageName: string;
  callerWhat?: string;
}

// 3 to 10 words, no code names (snake_case, camelCase, calls, backticks), one line.
// GitHub passes; getUser does not. A small model's usual miss is a good but long answer
// ("Checks each line, skips broken ones, keeps the rest"); its first clause is kept when
// that alone is 3 to 10 words (a retry repeats the same answer).
const tidy = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/[.;:,]+$/, '')
    .trim();
const count = (text: string) => text.split(' ').filter(Boolean).length;

// The rules the model gets, word for word (the parts with no names in them).
export const STEP_TEXT_RULES = [
  'Write for someone who does not read code: no function, variable or file names, no jargon.',
  'One short phrase with no commas, starting with a verb such as check, build, save or send.',
  'If unsure, say what it most likely does.',
];
// Words a small model copied from these instructions, once, instead of saying what the step
// does: an example sentence they used to give. Steps that still carry it are worded again.
const COPIED = ['check the payment went through'];
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
// Whether words are lifted from the instructions rather than about the step: an old
// example, or an answer of three or more words found as they are in the rules.
export function copiesInstructions(text: string): boolean {
  const said = plain(text);
  if (!said) return false;
  if (COPIED.includes(said)) return true;
  return count(said) >= 3 && STEP_TEXT_RULES.some((rule) => ` ${plain(rule)} `.includes(` ${said} `));
}

export function acceptStepText(value: unknown): string {
  let text = tidy(String((value as { what?: unknown })?.what ?? ''));
  if (count(text) > 10) {
    const first = tidy(text.split(/[,;:]| - | — /)[0] ?? '');
    if (count(first) >= 3 && count(first) <= 10) text = first;
  }
  const words = count(text);
  if (words < 3 || words > 10) throw new AttemptFailure('schema', `what should be 3 to 10 words, not ${words}`);
  if (/[`(){}[\]<>=]|\w_\w|\b[a-z][a-z0-9]*[A-Z]/.test(text))
    throw new AttemptFailure('schema', 'what should be everyday words, with no code names');
  if (copiesInstructions(text))
    throw new AttemptFailure('schema', 'what repeats the instructions: say what this function does');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function stepTextTask(context: StepTextContext): AgentTask<string> {
  const lines = context.source.slice(0, MAX_SOURCE_LINES);
  let code = lines.map((line, index) => `${context.start + index}: ${line}`).join('\n');
  if (code.length > MAX_SOURCE_CHARS) code = `${code.slice(0, MAX_SOURCE_CHARS)}\n… (cut)`;
  else if (context.source.length > lines.length) code += '\n… (cut)';
  return {
    system: [
      `Say in 3 to 10 everyday words what ${context.symbol}() does, as one step of "${context.stageName}" on a map of the project.`,
      ...STEP_TEXT_RULES,
    ].join(' '),
    user: [
      context.callerWhat ? `The step it belongs to: ${context.callerWhat}` : '',
      // A draft that only repeats the instructions would be copied again.
      copiesInstructions(context.draft) ? '' : `Its draft text (weak, replace it): ${context.draft}`,
      `${context.symbol}() in ${context.file}:\n${code}`,
      'Return JSON: {"what": "…"}',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: STEP_TEXT_SCHEMA,
    accept: acceptStepText,
    temperature: 0.2,
  };
}
