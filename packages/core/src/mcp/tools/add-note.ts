import * as z from 'zod/v4';
import { YamoriError } from '../../errors.ts';
import { mapRoot } from '../../project/worktrees.ts';
import { available, dbPath, openStageDb } from '../../stages/db.ts';
import { defineTool, STAGE, WORKFLOW } from '../tool.ts';

export const NOTES_PER_HOUR = 30;

export const addNote = defineTool({
  name: 'add_note',
  description:
    'A note on a stage for the founder: a decision or constraint you found, not progress. Shown on the stage card.',
  input: z.strictObject({
    stage: STAGE,
    text: z.string().min(1).max(2000),
    workflow: WORKFLOW,
    agent: z.string().max(40).optional(),
  }),
  output: z.object({ ok: z.literal(true), stage: z.string() }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  run({ yamori, root, client, now }, args) {
    // Agents may call it in a loop: 30 notes an hour per project, across every server.
    if (available()) {
      try {
        const db = openStageDb(dbPath(mapRoot(root)), { source: 'mcp' });
        const since = new Date(now().getTime() - 3600_000).toISOString();
        const recent =
          Number(
            db.get("SELECT COUNT(*) AS n FROM events WHERE kind = 'note-added' AND source = 'mcp' AND at > ?", since)
              ?.n,
          ) || 0;
        if (recent >= NOTES_PER_HOUR)
          throw new YamoriError(
            'rate_limited',
            `add_note is limited to ${NOTES_PER_HOUR} notes an hour for this project.`,
            'Keep the most important ones for later.',
          );
      } catch (error) {
        if (error instanceof YamoriError) throw error;
      }
    }
    const author = args.agent?.trim() || client() || 'an agent';
    const added = yamori.notes.add(args.stage, args.text, {
      ...(args.workflow ? { workflow: args.workflow } : {}),
      author,
    });
    return { ok: true, stage: added.stageName };
  },
});
