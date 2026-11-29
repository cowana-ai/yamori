import * as z from 'zod/v4';
import { BUDGETS, CAPS, fit } from '../budgets.ts';
import { defineTool, STAGE, WORKFLOW } from '../tool.ts';

export const proposeChange = defineTool({
  name: 'propose_change',
  description:
    'Costly, rate-limited model call: for an intent on a stage, the files and steps to change, with founder notes as constraints. Call get_stage first.',
  input: z.strictObject({ stage: STAGE, intent: z.string().min(1).max(2000), workflow: WORKFLOW }),
  output: z.object({
    stage: z.string(),
    summary: z.string(),
    steps: z
      .array(
        z.object({
          file: z.string(),
          symbol: z.string(),
          change: z.string(),
          lines: z.tuple([z.number(), z.number()]).optional(),
          outsideStage: z.boolean().optional(),
        }),
      )
      .max(CAPS.proposeSteps)
      .optional(),
    constraints: z.array(z.string()).max(CAPS.proposeConstraints).optional(),
    note: z.string(),
  }),
  annotations: { readOnlyHint: true, openWorldHint: true },
  async run({ yamori }, args) {
    const proposal = await yamori.stages.propose(
      args.stage,
      args.intent,
      args.workflow ? { workflow: args.workflow } : {},
    );
    const answer = {
      stage: proposal.stage,
      summary: proposal.summary,
      steps: proposal.steps.slice(0, CAPS.proposeSteps),
      constraints: proposal.constraints.slice(0, CAPS.proposeConstraints),
      note: 'A proposal, not a patch. Read the source before editing.',
    };
    return fit(answer, BUDGETS.proposeChange, (value) => {
      if (value.steps.length <= 1) return false;
      value.steps.pop();
      return true;
    });
  },
});
