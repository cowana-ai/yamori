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
      'Write for someone who does not read code: no function, variable or file names, no jargon.',
      'One short phrase, no commas. Start with a verb, for example "Check the payment went through".',
      'If unsure, say what it most likely does.',
    ].join(' '),
    user: [
      context.callerWhat ? `The step it belongs to: ${context.callerWhat}` : '',
      `Its draft text (weak, replace it): ${context.draft}`,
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
