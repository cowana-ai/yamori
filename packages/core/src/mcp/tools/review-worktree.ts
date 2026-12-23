// review_worktree: what one worktree changed, for the manager that gave the work out: the
// functions new or changed against its base (stages/branch.ts branchChanges) with their place on
// the map, what left the brief's scope, the files other worktrees change too, and what its agent
// sessions show (what was asked, commands that failed, tests, problems). Facts from git, the map
// and the logs on record, no model; whether to take the work is the manager's to say.
import crypto from 'node:crypto';
import * as z from 'zod/v4';
import { eventsOf, pastSession } from '../../agentwatch/past.ts';
import { YamoriError } from '../../errors.ts';
import graphModule from '../../project/graph.cjs';
import {
  appendHandoff,
  baseName,
  driftOf,
  findWorktree,
  handoffFor,
  overlapsOf,
  stagesOf,
  worktreeOf,
} from '../../project/worktrees.ts';
import { branchChanges, validRef } from '../../stages/branch.ts';
import { BUDGETS, clip, fit, less } from '../budgets.ts';
import { openStore } from '../past-sessions.ts';
import { defineTool } from '../tool.ts';
import { called, worktreeFacts } from '../worktree-facts.ts';

const SESSIONS = 3;
const NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
};
let indexer: unknown;

const SESSION = z.object({
  agent: z.string(),
  last: z.string(),
  asked: z.string().optional(),
  tests: z.string().optional(),
  failed: z.array(z.string()).optional(),
  problems: z.array(z.string()).optional(),
});
interface SessionFacts {
  agent: string;
  last: string;
  asked: string | undefined;
  tests: string | undefined;
  failed: string[];
  problems: string[];
}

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
    note: z.string().optional(),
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
    const base = args.base ?? target.base;
    indexer ||= new graphModule.Indexer();
    const branch = base
      ? await branchChanges(target.path, { ref: 'HEAD', base, indexer, blame: false }).catch((error: Error) => {
          if (args.base) throw new YamoriError('not_found', `No commit in common with "${args.base}".`);
          throw error;
        })
      : undefined;
    const paths = branch?.files.map((file) => file.path) ?? target.files.map((file) => file.path);

    // Each new or changed function, with what its step does on the map.
    const step = (file: string, name: string) =>
      facts.steps.find((one) => one.file === file && (one.symbol === name || one.symbol.endsWith(`.${name}`)));
    const mapped: string[] = [];
    const other: string[] = [];
    for (const file of branch?.files ?? [])
      for (const def of file.defs) {
        const known = step(file.path, def.name);
        const what = `${file.path}:${def.start}-${def.end} ${def.name} (${def.state})`;
        if (known) mapped.push(`${what} · ${facts.label(known)}${known.what ? ` · ${clip(known.what, 90)}` : ''}`);
        else other.push(what);
      }
    const status: Record<string, string> = { A: 'new', D: 'deleted', R: 'renamed', C: 'copied' };
    const bare = (branch?.files ?? target.files.map((file) => ({ ...file, defs: [] })))
      .filter((file) => !file.defs.length)
      .map((file) => `${file.path}${status[file.status] ? ` (${status[file.status]})` : ''}`);

    const brief = facts.report.handoffs
      .filter((event) => event.kind === 'task_brief' && handoffFor(event, target))
      .at(-1);
    const drift = driftOf(paths, brief, facts.stages);
    const group = [
      ...list.filter((item) => item.active && item !== target),
      { ...target, files: branch ? target.files.filter((file) => paths.includes(file.path)) : target.files },
    ];
    const overlaps = (await overlapsOf(group, facts.stages)).filter((one) => one.worktrees.includes(target.name));
    const byName = new Map(list.map((item) => [item.name, item]));
    const places = stagesOf(paths, facts.stages);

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

    const db = openStore(root);
    const sessions: SessionFacts[] = [];
    try {
      for (const row of db ? target.sessions.slice(0, SESSIONS) : []) {
        const events = eventsOf(db as NonNullable<typeof db>, row.id);
        const one = pastSession(db as NonNullable<typeof db>, row.id, { events });
        if (!one) continue;
        const tests = events.filter((event) => event.kind === 'run' && event.isTest && event.exit !== undefined);
        const last = tests.at(-1);
        const editedAfter = last && events.some((event) => event.kind === 'edit' && event.ts > last.ts);
        sessions.push({
          agent: NAMES[one.agent] ?? one.agent,
          last: new Date(one.ts).toISOString().slice(0, 16).replace('T', ' '),
          asked: clip(one.request || one.title, 200)?.replace(/\s+/g, ' '),
          tests: last
            ? `last run ${last.exit === 0 ? 'passed' : `failed (exit ${last.exit})`}: ${clip(last.cmd?.replace(/\s+/g, ' '), 80)}${editedAfter ? '; edited after it' : ''}`
            : one.files.length
              ? 'none run'
              : undefined,
          failed: one.failed.slice(-3).map((run) => `${clip(run.cmd.replace(/\s+/g, ' '), 100)} (exit ${run.exit})`),
          problems: one.problems.slice(0, 3).map((sentence) => clip(sentence, 180) as string),
        });
      }
    } finally {
      db?.close();
    }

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
      found: { changed: paths.length, overlaps: overlaps.length, drift: drift.length },
    });

    const answer = {
      worktree: called(target),
      base: base && baseName(base),
      commits: branch?.commits.length ?? target.ahead,
      uncommitted: target.files.filter((file) => file.uncommitted).length,
      brief: brief && {
        id: brief.id,
        task: clip(brief.task, 240),
        by: brief.by,
        at: new Date(brief.at).toISOString().slice(0, 16).replace('T', ' '),
      },
      changed: [...mapped, ...other],
      files: bare,
      stages: places.map(facts.label),
      recorded,
      outsideBrief: drift,
      overlaps: overlaps.map(
        (one) =>
          `${one.file} · also ${one.worktrees
            .filter((name) => name !== target.name)
            .map((name) => called(byName.get(name) ?? { name }))
            .join(', ')}`,
      ),
      sessions,
      note:
        [
          !brief && 'No task_brief on record for this worktree.',
          !target.sessions.length && 'No agent session on record for it.',
        ]
          .filter(Boolean)
          .join(' ') || undefined,
    };
    return fit(answer, BUDGETS.reviewWorktree, (value) => {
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
  },
});
