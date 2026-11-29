import * as z from 'zod/v4';
import { BUDGETS, CAPS, clipLines, fit } from '../budgets.ts';
import { defineTool } from '../tool.ts';

export const find = defineTool({
  name: 'find',
  description:
    'Where or how something happens: matching functions with file:lines, what each does, its stage, callers, callees and code. Use before grep.',
  input: z.strictObject({
    query: z.string().min(1).max(200),
    limit: z.number().int().min(1).max(10).optional(),
    code: z.boolean().optional(),
  }),
  output: z.object({
    hits: z
      .array(
        z.object({
          file: z.string(),
          symbol: z.string(),
          lines: z.tuple([z.number(), z.number()]),
          does: z.string().optional(),
          part: z.string().optional(),
          stage: z.string().optional(),
          callers: z.array(z.string()).max(CAPS.relations).optional(),
          calls: z.array(z.string()).max(CAPS.relations).optional(),
          code: z.string().optional(),
        }),
      )
      .optional(),
    more: z.number(),
  }),
  annotations: { readOnlyHint: true },
  async run({ yamori }, args) {
    const code = args.code ?? true;
    const found = await yamori.project.find(args.query, { limit: args.limit ?? 5, code });
    let left = CAPS.codeLinesPerAnswer;
    const hits = found.hits.map((hit) => {
      let text = code ? clipLines(hit.code, CAPS.codeLinesPerHit) : undefined;
      if (text) {
        const lines = text.split('\n').length;
        if (lines > left) text = left > 0 ? clipLines(text, left) : undefined;
        left -= Math.min(lines, left);
      }
      return {
        ...hit,
        callers: hit.callers.slice(0, CAPS.relations),
        calls: hit.calls.slice(0, CAPS.relations),
        code: text,
      };
    });
    const answer = { hits, more: found.more };
    return fit(answer, code ? BUDGETS.find.code : BUDGETS.find.brief, (value) => {
      const withCode = [...value.hits].reverse().find((hit) => hit.code);
      if (withCode && value.hits.indexOf(withCode) > 0) {
        withCode.code = undefined;
        return true;
      }
      if (value.hits.length > 1) {
        value.hits.pop();
        value.more++;
        return true;
      }
      if (value.hits[0]?.code) {
        value.hits[0].code = clipLines(value.hits[0].code, Math.floor(value.hits[0].code.split('\n').length / 2));
        return true;
      }
      return false;
    });
  },
});
