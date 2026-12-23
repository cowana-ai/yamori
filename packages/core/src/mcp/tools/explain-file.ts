import * as z from 'zod/v4';
import { BUDGETS, CAPS, fit } from '../budgets.ts';
import { defineTool } from '../tool.ts';

const BLOCK = z.object({
  n: z.number(),
  title: z.string(),
  lines: z.tuple([z.number(), z.number()]),
  steps: z.array(z.string()).optional(),
});
const OUTDATED = 'Source changed since this was written; check lines before editing.';

export const explainFile = defineTool({
  name: 'explain_file',
  description:
    'Use before reading a long file: its cached pseudocode, as an outline, one block (line or symbol), or all.',
  input: z.strictObject({
    path: z.string().max(400),
    line: z.number().int().min(1).optional(),
    symbol: z.string().max(200).optional(),
    detail: z.enum(['outline', 'block', 'full']).optional(),
  }),
  output: z.object({
    file: z.string(),
    status: z.enum(['current', 'outdated', 'missing']),
    lang: z.string().optional(),
    tokens: z.object({ pseudo: z.number(), source: z.number() }).optional(),
    blocks: z.array(BLOCK).optional(),
    block: BLOCK.optional(),
    more: z.number().optional(),
    hint: z.string().optional(),
  }),
  annotations: { readOnlyHint: true },
  async run({ yamori }, args) {
    const detail = args.detail ?? (args.line !== undefined || args.symbol ? 'block' : 'outline');
    const found = await yamori.explain.get(args.path, {
      ...(args.line !== undefined ? { line: args.line } : {}),
      ...(args.symbol ? { symbol: args.symbol } : {}),
      detail,
    });
    if (found.status === 'missing')
      return {
        file: found.file,
        status: 'missing',
        hint: found.explained
          ? 'No Yamori pseudocode yet. Read the file directly.'
          : 'No file in this project has Yamori pseudocode yet. Read files directly.',
      };
    const hint = found.status === 'outdated' ? OUTDATED : undefined;
    const head = {
      file: found.file,
      status: found.status,
      lang: found.language,
      ...(found.tokens ? { tokens: { pseudo: found.tokens.pseudocode, source: found.tokens.source } } : {}),
    };
    if (detail === 'block' && found.blocks[0]) {
      const answer = {
        file: found.file,
        status: found.status,
        block: { ...found.blocks[0], steps: [...(found.blocks[0].steps ?? [])] },
        more: 0,
        hint,
      };
      return fit(answer, BUDGETS.explainFile.block, (value) => {
        if (!value.block.steps.length) return false;
        value.block.steps.pop();
        value.more++;
        return true;
      });
    }
    const full = detail === 'full';
    const all = full ? found.blocks : found.blocks.map(({ n, title, lines }) => ({ n, title, lines }));
    const blocks = full ? all.slice() : all.slice(0, CAPS.outlineBlocks);
    const answer = {
      ...head,
      blocks,
      more: all.length - blocks.length + found.more,
      hint: detail === 'block' ? 'No block covers that line or symbol; here is the outline.' : hint,
    };
    // A long answer is cut at a block boundary, with how many were left out.
    return fit(answer, full ? BUDGETS.explainFile.full : BUDGETS.explainFile.outline, (value) => {
      if (value.blocks.length <= 1) return false;
      value.blocks.pop();
      value.more++;
      return true;
    });
  },
});
