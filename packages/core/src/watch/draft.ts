// A gist-level card drafted locally (local agent spec §3.4, GB-25 shape): one-line
// PURPOSE and a few key STEPS with source line links; INPUTS / RETURNS only when the
// signature makes them obvious. WHY and edge cases stay for Claude. A step link outside
// the function is dropped (the step stays, unlinked): a link is never invented.

import type { Schema } from '../ai/json-check.ts';
import type { AgentTask } from '../ai/local-agent.ts';
import { contextText, type FunctionContext } from './prefill.ts';

export interface DraftCard {
  purpose: string;
  steps: { text: string; lines: [number, number] | null }[];
  inputs?: string | null;
  returns?: string | null;
}

export const CARD_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['purpose', 'steps'],
  properties: {
    purpose: { type: 'string', minLength: 3, maxLength: 240 },
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'lines'],
        properties: {
          text: { type: 'string', minLength: 2, maxLength: 200 },
          lines: { type: ['array', 'null'], items: { type: 'integer' }, minItems: 2, maxItems: 2 },
        },
      },
    },
    inputs: { type: ['string', 'null'], maxLength: 200 },
    returns: { type: ['string', 'null'], maxLength: 200 },
  },
};

// Keeps only links inside the function, in order; trims words.
export function acceptCard(value: unknown, context: Pick<FunctionContext, 'start' | 'end'>): DraftCard {
  const card = value as DraftCard;
  const steps = card.steps.map((step) => {
    const [from, to] = Array.isArray(step.lines) ? step.lines : [0, 0];
    const real =
      Number.isInteger(from) && Number.isInteger(to) && from >= context.start && to <= context.end && from <= to;
    return { text: step.text.trim(), lines: real ? ([from, to] as [number, number]) : null };
  });
  return {
    purpose: card.purpose.trim(),
    steps,
    ...(card.inputs ? { inputs: card.inputs.trim() } : {}),
    ...(card.returns ? { returns: card.returns.trim() } : {}),
  };
}

export function draftTask(context: FunctionContext): AgentTask<DraftCard> {
  return {
    system: [
      `Draft a short card for ${context.def.name}() in ${context.file}.`,
      'purpose: one line saying what it is for and where it sits (use the callers).',
      'steps: 2 to 6 key steps in plain words, each with lines [start, end] inside',
      `${context.start}–${context.end}, or null when you cannot point at real lines.`,
      'inputs and returns only when the signature makes them obvious, else null.',
      'Leave out why and edge cases. If a step is unclear, write "likely …".',
    ].join(' '),
    user: `${contextText(context)}\n\nReturn the card as JSON: {"purpose": …, "steps": [{"text": …, "lines": [start, end] | null}], "inputs": … | null, "returns": … | null}`,
    schema: CARD_SCHEMA,
    accept: (value) => acceptCard(value, context),
    temperature: 0.2,
  };
}
