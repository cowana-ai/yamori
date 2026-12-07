// The suggested rule (DESIGN v8 U4): after you send a problem back to an agent, and when the
// same correction shows up again in a later session, one quiet line under the item offers it
// as a rule for agents. Its words are one short imperative sentence: from the model (a local
// one or your agent CLI) over the message you sent and the problem; with no model, your own
// sentence from the Send box, trimmed. Nothing is written until you click Add to rules.
import type { Problem } from './detect.ts';

/** The correction a problem asks for: the same key in a later session is the same correction. */
export function correctionKey(problem: Pick<Problem, 'kind' | 'facts' | 'ruleId'>): string {
  const f = problem.facts ?? {};
  switch (problem.kind) {
    case 'promise':
      return f.test ? 'promise:test' : `promise:${f.file ?? ''}`;
    case 'claim':
      return `claim:${f.claim ?? ''}`;
    case 'failed-run':
      return `failed-run:${f.cmd ?? ''}`;
    case 'broke-rule':
      return `broke-rule:${problem.ruleId ?? f.rule ?? ''}`;
    // Deciding what the request did not say is one correction, whatever it decided.
    case 'assumed':
      return 'assumed';
    case 'loop':
      return f.cmd ? `loop:${f.cmd}` : 'loop:flip';
    default:
      return problem.kind;
  }
}

const MAX = 140;
// A sentence that tells: it does not start by saying what happened ("You said …", "It …").
const TELLING = /^(?!(?:you|i|we|it|its|this|that|these|those|the|our|there|here|my|and|but|so)\b)[a-z]/i;
const tidy = (sentence: string) => {
  let text = sentence
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/,?\s+(?:right\s+)?now(?=[,.!]|$)/i, '')
    .replace(/[.!]+$/, '');
  if (text.length > MAX) text = `${text.slice(0, MAX).replace(/\s+\S*$/, '')}`;
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : '';
};

/** With no model: your own sentence from the Send box (the first that tells), trimmed. */
export function ruleFromMessage(message: string): string {
  // The rules a live session was sent are not your words.
  const own = message.split(/\n\s*\nOur rules here:/)[0] ?? '';
  const sentences = own
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !sentence.endsWith('?'));
  return tidy(sentences.find((sentence) => TELLING.test(sentence)) ?? sentences[0] ?? '');
}

export const RULE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rule'],
  properties: { rule: { type: 'string', maxLength: 160 } },
} as const;

/** The model's task: one short imperative rule from the message you sent and the problem. */
export function ruleTask(
  message: string,
  problem: Pick<Problem, 'sentence'>,
): { prompt: string; schema: typeof RULE_SCHEMA } {
  return {
    prompt: `A developer sent this message to their coding agent about a problem Yamori found. Write ONE rule the agent should follow from now on in this project, so it does not happen again.
- One short imperative sentence, at most 14 words, ending with a period (e.g. "Use date-fns, not moment.js.").
- Plain words. No names of people, sessions or tools the developer did not use.
- Only what the message asks for; do not add anything.

THE PROBLEM:
${problem.sentence.slice(0, 400)}

THE MESSAGE:
${message.split(/\n\s*\nOur rules here:/)[0]?.slice(0, 1500) ?? ''}`,
    schema: RULE_SCHEMA,
  };
}

/** The model's rule, or undefined when it is not one short sentence. */
export function parseRule(raw: string): string | undefined {
  try {
    const rule = String(JSON.parse(raw)?.rule ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rule || rule.length > MAX || (rule.match(/[.!?](\s|$)/g)?.length ?? 0) > 1) return undefined;
    return /[.!]$/.test(rule) ? rule : `${rule}.`;
  } catch {
    return undefined;
  }
}
