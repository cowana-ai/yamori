import * as z from 'zod/v4';
import { BUDGETS, fit } from '../budgets.ts';
import { defineTool, WORKFLOW } from '../tool.ts';

export const whatChanged = defineTool({
  name: 'what_changed',
  description: "Stage changes since the founder's last review (or all), newest first. No model call.",
  input: z.strictObject({
    workflow: WORKFLOW,
    since: z.enum(['review', 'all']).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  output: z.object({
    workflow: z.string(),
    since: z.string().optional(),
    changes: z
      .array(
        z.object({
          id: z.number(),
          stage: z.string(),
          at: z.string(),
          summary: z.string(),
          status: z.enum(['pending', 'approved', 'rejected']),
          by: z.string().optional(),
        }),
      )
      .optional(),
    more: z.number(),
  }),
  annotations: { readOnlyHint: true },
  run({ yamori }, args) {
    const limit = args.limit ?? 10;
    const listed = yamori.changes.list({
      ...(args.workflow ? { workflow: args.workflow } : {}),
      since: args.since ?? 'review',
      limit,
    });
    const answer = {
      workflow: listed.workflowId,
      since: listed.since,
      changes: listed.changes.map((change) => ({
        id: change.id,
        stage: change.stageId,
        at: change.at,
        summary: change.summary,
        status: change.status,
        by: change.by,
      })),
      more: listed.more,
    };
    return fit(answer, limit > 10 ? BUDGETS.whatChanged.most : BUDGETS.whatChanged.normal, (value) => {
      if (value.changes.length <= 1) return false;
      value.changes.pop();
      value.more++;
      return true;
    });
  },
});
