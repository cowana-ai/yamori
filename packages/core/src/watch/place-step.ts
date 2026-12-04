// A step that joined the map with no model call sits in the stage of the step that calls
// it (or of its nearest neighbour). Once its words are settled, the local model compares
// it with the part's stages and says where it belongs: its own stage, or another one and
// which step it follows there. Another stage is only a suggestion: the founder approves
// the move on the map (watcher.ts placeStepFor, stages/drafted.ts placeStep). No "sure"
// flag: on a real map a 4B model said sure on 75 of 76 answers. No tools: the stages and
// the code are given.
import type { Schema } from '../ai/json-check.ts';
import { type AgentTask, AttemptFailure } from '../ai/local-agent.ts';
import type { UnplacedStep } from '../stages/drafted.ts';

// The model sees at most this many stages, steps per stage and lines of code.
export const MAX_STAGES = 20;
export const MAX_LISTED_STEPS = 8;
export const MAX_PLACE_LINES = 40;
export const MAX_PLACE_CHARS = 2500;

export interface Placement {
  stage: string;
  // The step of that stage it follows (1-based), or null: last.
  after: number | null;
  // Why, in the model's words (first sentence, shown with the suggestion).
  reason: string;
}

export function placeSchema(stageIds: string[]): Schema {
  return {
    type: 'object',
    required: ['stage'],
    properties: {
      stage: { type: 'string', enum: stageIds },
      after: { type: ['integer', 'null'], minimum: 0, maximum: 200 },
      reason: { type: ['string', 'null'], maxLength: 300 },
    },
  };
}

const firstSentence = (text: string) => {
  const sentence =
    text
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!?])\s/)[0] ?? '';
  return sentence.length > 160 ? `${sentence.slice(0, 159).trimEnd()}…` : sentence;
};
export function acceptPlacement(value: unknown, stageIds: string[]): Placement {
  const raw = value as { stage: string; after?: number | null; reason?: string | null };
  if (!stageIds.includes(raw.stage))
    throw new AttemptFailure('schema', `stage should be one of ${stageIds.join(', ')}`);
  return {
    stage: raw.stage,
    after: Number.isInteger(raw.after) && (raw.after as number) > 0 ? (raw.after as number) : null,
    reason: firstSentence(String(raw.reason ?? '')),
  };
}

export function placeTask(step: UnplacedStep, source: string[], start: number): AgentTask<Placement> {
  const stages = step.stages.slice(0, MAX_STAGES);
  const ids = stages.map((stage) => stage.id);
  const listing = stages
    .map((stage) => {
      const steps = stage.steps
        .slice(0, MAX_LISTED_STEPS)
        .map((text, index) => `   ${index + 1}. ${text}`)
        .join('\n');
      const more = stage.steps.length > MAX_LISTED_STEPS ? `\n   … ${stage.steps.length - MAX_LISTED_STEPS} more` : '';
      const here = stage.id === step.stage ? ' (where it is now)' : '';
      return `- id "${stage.id}": ${stage.name}${here}${stage.gist ? ` — ${stage.gist}` : ''}\n${steps || '   (no steps)'}${more}`;
    })
    .join('\n');
  let code = source
    .slice(0, MAX_PLACE_LINES)
    .map((line, index) => `${start + index}: ${line}`)
    .join('\n');
  if (code.length > MAX_PLACE_CHARS) code = `${code.slice(0, MAX_PLACE_CHARS)}\n… (cut)`;
  else if (source.length > MAX_PLACE_LINES) code += '\n… (cut)';
  return {
    system: [
      'A new step joined a map of the project, in the stage of the code that calls it.',
      'Compare it with the stages and say which stage it belongs in.',
      'Keep it where it is unless another stage clearly fits what it does better.',
      'after: the number of the step in that stage it should follow, or null to put it last.',
      'reason: one short sentence in everyday words.',
    ].join(' '),
    user: [
      `The step: ${step.what} (${step.symbol}() in ${step.file})`,
      step.callerWhat ? `Called from the step: ${step.callerWhat}` : '',
      `Its code:\n${code}`,
      `The stages:\n${listing}`,
      'Return JSON: {"stage": "<id>", "after": <number> | null, "reason": "…"}',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: placeSchema(ids),
    accept: (value) => acceptPlacement(value, ids),
    temperature: 0.1,
  };
}
