// review_worktree: what one worktree changed, for the manager that gave the work out: the
// functions new or changed against its base with their place on the map, what left the brief's
// scope, the files other worktrees change too, and what its agent sessions show (what was asked,
// commands that failed, tests, problems). The facts are project/worktree-review.ts's, from git,
// the map and the logs on record, no model; a small change comes with its whole diff. Whether to take the work is the manager's to say.
import crypto from 'node:crypto';
import * as z from 'zod/v4';
import { AGENT_NAMES } from '../../agentwatch/detect/view.ts';
import { sessionPlan } from '../../agentwatch/session-plan.ts';
import { YamoriError } from '../../errors.ts';
import { mergeFacts } from '../../project/worktree-merge.ts';
import { reviewOf } from '../../project/worktree-review.ts';
import { appendHandoff, baseName, fileDiff, findWorktree, worktreeOf } from '../../project/worktrees.ts';
import { validRef } from '../../stages/branch.ts';
import { BUDGETS, clip, compact, fit, less, tokens } from '../budgets.ts';
import { openStore } from '../past-sessions.ts';
import { defineTool } from '../tool.ts';
import { called, worktreeFacts } from '../worktree-facts.ts';

const minute = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ');

// More changed files than this never fit whole.
const DIFF_FILES = 12;

const SESSION = z.object({
  agent: z.string(),
  last: z.string(),
  asked: z.string().optional(),
  tests: z.string().optional(),
  failed: z.array(z.string()).optional(),
  problems: z.array(z.string()).optional(),
});
export const reviewWorktree = defineTool({
  name: 'review_worktree',
  description:
    "What a worktree changed against its base: functions by stage, files outside its task_brief, files other worktrees change too, its sessions' failures and tests.",
  input: z.strictObject({
    worktree: z.string().min(1).max(300).optional(),
    base: z.string().min(1).max(200).optional(),
  }),
  output: z.object({
    worktree: z.string(),
    base: z.string().optional(),
    commits: z.number(),
    uncommitted: z.number(),
    brief: z
      .object({ id: z.string(), task: z.string().optional(), by: z.string().optional(), at: z.string() })
      .optional(),
    changed: z.array(z.string()).optional(),
    files: z.array(z.string()).optional(),
    stages: z.array(z.string()).optional(),
    recorded: z.array(z.string()).optional(),
    outsideBrief: z.array(z.string()).optional(),
    overlaps: z.array(z.string()).optional(),
    sessions: z.array(SESSION).optional(),
    merging: z.array(z.string()).optional(),
    plan: z.string().optional(),
    note: z.string().optional(),
    diff: z.array(z.object({ file: z.string(), diff: z.string() })).optional(),
    diffIs: z.string().optional(),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  async run({ yamori, root, client, now }, args) {
    const at = now().getTime();
    const facts = await worktreeFacts(root, at);
    const list = facts.report.worktrees;
    const from = worktreeOf(list, root);
    const target = args.worktree ? findWorktree(list, args.worktree) : from;
    if (!target)
      throw new YamoriError(
        'not_found',
        args.worktree ? `No single worktree "${args.worktree.slice(0, 80)}".` : 'This folder is not a git worktree.',
        `Worktrees: ${list
          .slice(0, 8)
          .map((item) => item.name)
          .join(', ')}${list.length > 8 ? ` +${list.length - 8} more` : ''}.`,
      );
    if (args.base && !validRef(args.base)) throw new YamoriError('not_found', 'base is a branch, tag or commit.');
    const db = openStore(root);
    const review = await reviewOf(target, {
      ...facts,
      db,
      ...(args.base ? { base: args.base } : {}),
    }).catch((error: Error) => {
      db?.close();
      if (args.base) throw new YamoriError('not_found', `No commit in common with "${args.base}".`);
      throw error;
    });
    // Its agent's own task list, from the newest of its sessions that keeps one: how far it is.
    let plan: string | undefined;
    try {
      for (const session of target.sessions.slice(0, 3)) {
        const log = db?.prepare('SELECT log_path FROM agent_sessions WHERE id = ?').get(session.id) as
          | { log_path?: string }
          | undefined;
        const steps = sessionPlan(session.agent, log?.log_path)?.steps ?? [];
        if (!steps.length) continue;
        const now = steps.find((step) => step.status === 'now');
        const left = steps.filter((step) => step.status === 'left').map((step) => clip(step.text, 60));
        plan = `${steps.filter((step) => step.status === 'done').length} of ${steps.length} steps done${now ? `; on: ${clip(now.text, 100)}` : ''}${left.length ? `; left: ${left.slice(0, 4).join(' | ')}${left.length > 4 ? ` +${left.length - 4} more` : ''}` : ''}`;
        break;
      }
    } catch {
      plan = undefined;
    } finally {
      db?.close();
    }
    const { brief, overlaps, stages: places } = review;
    const byName = new Map(list.map((item) => [item.name, item]));
    const status: Record<string, string> = { A: 'new', D: 'deleted', R: 'renamed', C: 'copied' };

    // Stage changes the map recorded for these stages: their summaries only (the changes
    // themselves come from git above).
    const recorded: string[] = [];
    for (const part of new Set(places.map((place) => place.part)))
      try {
        for (const change of yamori.changes.list({ workflow: part, since: 'all', limit: 20 }).changes)
          if (
            recorded.length < 2 &&
            places.some((place) => place.part === part && place.stage === change.stageId) &&
            Date.parse(change.at) >= at - 14 * 86_400_000
          )
            recorded.push(`${facts.label({ part, stage: change.stageId })}: ${clip(change.summary, 140)}`);
      } catch {
        /* No map, or a part it no longer has. */
      }

    // Whether its work merges with the worktrees that change the same files, and into the branch it
    // left: git's own answer (project/worktree-merge.ts), which no checkout can see from inside.
    const others = list.filter(
      (item) => item.active && item.path !== target.path && overlaps.some((one) => one.worktrees.includes(item.name)),
    );
    const fits = args.base ? undefined : await mergeFacts(root, [target, ...others], overlaps).catch(() => undefined);
    const merging = [
      ...(fits?.pairs ?? [])
        .filter((pair) => pair.worktrees.includes(target.name))
        .map((pair) => {
          const other = pair.worktrees.find((name) => name !== target.name) as string;
          const name = called(byName.get(other) ?? { name: other });
          return pair.clean
            ? `merges with ${name}`
            : `does not merge with ${name}: ${pair.files.slice(0, 4).join(', ')}`;
        }),
      ...(fits?.lands ?? [])
        .filter((one) => one.worktree === target.name && (one.behind || !one.clean))
        .map((one) =>
          one.clean
            ? `${baseName(one.base)} moved on by ${one.behind} commit${one.behind === 1 ? '' : 's'}; still merges into it`
            : `no longer merges into ${baseName(one.base)}: ${one.files.slice(0, 4).join(', ')}`,
        ),
    ];

    const by = client();
    appendHandoff(root, {
      kind: 'review_worktree',
      id: `r-${crypto.randomBytes(4).toString('hex')}`,
      at,
      ...(by ? { by } : {}),
      ...(from ? { from: from.name } : {}),
      worktree: target.name,
      path: target.path,
      ...(brief ? { brief: brief.id } : {}),
      found: { changed: review.paths.length, overlaps: overlaps.length, drift: review.drift.length },
    });

    const answer = {
      worktree: called(target),
      base: review.base && baseName(review.base),
      commits: review.commits,
      uncommitted: review.uncommitted,
      brief: brief && { id: brief.id, task: clip(brief.task, 240), by: brief.by, at: minute(brief.at) },
      changed: review.changed.map(
        (one) =>
          `${one.file}:${one.start}-${one.end} ${one.name} (${one.state})${one.place ? ` · ${facts.label(one.place)}` : ''}${one.what ? ` · ${clip(one.what, 90)}` : ''}`,
      ),
      files: review.files.map((file) => `${file.path}${status[file.status] ? ` (${status[file.status]})` : ''}`),
      stages: places.map(facts.label),
      recorded,
      outsideBrief: review.drift,
      overlaps: overlaps.map(
        (one) =>
          `${one.file} · also ${one.worktrees
            .filter((name) => name !== target.name)
            .map((name) => called(byName.get(name) ?? { name }))
            .join(', ')}`,
      ),
      merging,
      ...(plan ? { plan } : {}),
      sessions: review.sessions.map((one) => ({
        agent: AGENT_NAMES[one.agent as keyof typeof AGENT_NAMES] ?? one.agent,
        last: minute(one.last),
        asked: clip(one.asked, 200),
        tests: one.tests
          ? `last run ${one.tests.exit === 0 ? 'passed' : `failed (exit ${one.tests.exit})`}: ${clip(one.tests.cmd, 80)}${one.tests.editedAfter ? '; edited after it' : ''}`
          : one.untested
            ? 'none run'
            : undefined,
        failed: one.failed.slice(-3).map((run) => `${clip(run.cmd, 100)} (exit ${run.exit})`),
        problems: one.problems.slice(0, 3).map((sentence) => clip(sentence, 180) as string),
      })),
      note:
        [
          !brief && 'No task_brief on record for this worktree.',
          !target.sessions.length && 'No agent session on record for it.',
        ]
          .filter(Boolean)
          .join(' ') || undefined,
    };
    const said = fit(answer, BUDGETS.reviewWorktree, (value) => {
      // Overlaps, drift and session signals stay longest; long lists of functions go first.
      if (less(value.changed, 12) || less(value.files, 6)) return true;
      if (value.recorded.length) return !!value.recorded.pop();
      if (less(value.stages, 5) || less(value.changed, 6)) return true;
      if (value.sessions.length > 1) return !!value.sessions.pop();
      if (less(value.outsideBrief, 6) || less(value.overlaps, 6) || less(value.files, 1)) return true;
      const session = value.sessions[0];
      if (session && (less(session.problems, 1) || less(session.failed, 1))) return true;
      return less(value.changed, 1) || less(value.outsideBrief, 1) || less(value.overlaps, 1) || less(value.stages, 1);
    });

    // The whole diff when all of it fits; a part of one would have to be read again anyway.
    if (args.base || !target.files.length || target.files.length > DIFF_FILES) return said;
    const diff: { file: string; diff: string }[] = [];
    const diffIs = 'The whole change against the base: no need to run git diff.';
    for (const file of target.files) {
      const text = await fileDiff(target, file.path);
      if (!text && file.status !== 'D') return said;
      diff.push({ file: file.path, diff: text });
      if (tokens(compact({ ...said, diff, diffIs })) > BUDGETS.reviewWorktree) return said;
    }
    return { ...said, diff, diffIs };
  },
});
