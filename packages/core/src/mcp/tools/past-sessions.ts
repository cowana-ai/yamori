// The past_sessions lean tool: its schema and annotations; the answer is mcp/past-sessions.ts.
import * as z from 'zod/v4';
import { PAST_MAX, pastSessionsAnswer } from '../past-sessions.ts';
import { defineTool } from '../tool.ts';

export { NO_SESSIONS, pastSessionsAnswer } from '../past-sessions.ts';

export const pastSessions = defineTool({
  name: 'past_sessions',
  description:
    'Earlier agent sessions on a step, file or words: when, agent, request, edits, failed commands, problems.',
  input: z
    .strictObject({
      step: z.string().min(1).max(300).optional(),
      file: z.string().min(1).max(300).optional(),
      query: z.string().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(PAST_MAX).optional(),
    })
    .refine((value) => !!(value.step || value.file || value.query), { message: 'give step, file or query' }),
  output: z.object({
    sessions: z.array(
      z.object({
        date: z.string(),
        agent: z.string(),
        asked: z.string().optional(),
        edited: z.array(z.string()).optional(),
        steps: z.array(z.string()).optional(),
        failed: z.array(z.string()).optional(),
        problems: z.array(z.string()).optional(),
      }),
    ),
    more: z.number(),
  }),
  annotations: { readOnlyHint: true },
  run({ root }, args) {
    return pastSessionsAnswer(root, args);
  },
});
