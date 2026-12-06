// A behaviour you kept goes into the map's description (problems/backlog.ts): the local agent
// reads the stage's note and the code where the behaviour lives, and adds the behaviour in one
// plain sentence, keeping every other word (or says the note already says it). Yamori's code
// checks the answer the way note patches are checked (trust.ts applyUpdate): at most two
// sentences changed, most words kept, founder notes' sentences untouched.
import type { AgentTask } from '../ai/local-agent.ts';
import { applyUpdate, UPDATE_SCHEMA, type UpdateResult } from './trust.ts';

export function enrichTask(input: {
  stage: { name: string };
  note: string;
  behaviour: string;
  code: string;
  file: string;
  line: number;
  pinned: string[];
}): AgentTask<{ op: UpdateResult['op']; body: string }> {
  return {
    system: [
      `The developer agreed that this is how their product should behave: "${input.behaviour}"`,
      `The note for the stage "${input.stage.name}" says what that stage does, for someone who does not read code.`,
      'If the note does not say this yet, answer "update" with the whole note: this behaviour added in one plain',
      'sentence (or the one sentence it contradicts fixed), every other word kept. If the note already says it,',
      'answer "unchanged". If it cannot be said in one sentence, answer "stale". No file names, function names or',
      'code in the note; keep the pinned sentences exactly. You may read the code to check where it happens.',
    ].join(' '),
    user: [
      `Note:\n${input.note}`,
      input.pinned.length ? `Pinned sentences (keep exactly):\n- ${input.pinned.join('\n- ')}` : '',
      `Where it happens (${input.file}${input.line ? `:${input.line}` : ''}):\n${input.code.slice(0, 3000)}`,
      'Return {"op": "update"|"unchanged"|"stale", "note": the whole note | null}.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: UPDATE_SCHEMA,
    accept: (value) => applyUpdate(input.note, value as UpdateResult, input.pinned),
    temperature: 0.2,
  };
}
