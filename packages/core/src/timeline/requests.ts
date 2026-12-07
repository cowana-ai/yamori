// The map's timeline requests, the same in every host (VS Code, the browser map host):
//   agentView/timeline        a page of commits (newest first; `cursor` for older ones) and
//                             the sessions, then each commit's changed steps in batches
//   agentView/timelineDigest  what the timeline says about one commit; once the model has
//                             worded its sentence (cached by sha and steps), again
// The host only posts what this sends (map/timeline, map/timelineCards, map/timelineDigest).
import type { History } from '../history/capture.ts';
import type { Timeline } from './index.ts';
import type { TimelineCommit, TimelineSession } from './types.ts';
import { COMMIT_WORDS_SCHEMA, commitWordsTask, parseCommitWords } from './words.ts';

export type TimelinePost = 'timeline' | 'timelineCards' | 'timelineDigest';
export interface TimelineHost {
  timeline: Timeline;
  post(type: TimelinePost, payload: Record<string, unknown>): void;
  // The map's own AI CLI (the cheap model) for commit sentences; absent: code's words.
  model?(prompt: string, schema: object): Promise<string>;
  // Where model words are kept (Yamori history's words file).
  words?: Pick<History, 'wording' | 'saveWords'>;
  now?(): number;
}

const CARD_BATCH = 40;
// Commits read so far and commits whose words were asked for, per timeline.
const seen = new WeakMap<Timeline, Map<string, TimelineCommit>>();
const asked = new WeakMap<Timeline, Set<string>>();

const initials = (name: string) =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';
// A commit's lane: its agent's, else "you" for the user's email, else its author's own.
const commitView = (commit: TimelineCommit, me?: string) => ({
  sha: commit.sha,
  ts: commit.commitTime,
  subject: commit.subject,
  author: { name: commit.author.name, initials: initials(commit.author.name) },
  lane:
    commit.match?.agent ??
    (me && commit.author.email.toLowerCase() === me ? 'you' : `person:${commit.author.email.toLowerCase()}`),
  ...(commit.match ? { session: commit.match.session, rule: commit.match.rule } : {}),
  ...(commit.unmatched?.ambiguous ? { ambiguous: true } : {}),
  merge: commit.merge,
});
const sessionView = (session: TimelineSession) => ({
  id: session.id,
  agent: session.agent,
  title: session.title,
  start: session.start,
  end: session.end,
  worktree: session.worktree,
  ...(session.branch ? { branch: session.branch } : {}),
  spans: session.spans,
  snapshots: session.snapshots.length,
});

/** Answers one timeline request; false for anything else. */
export async function timelineRequest(
  value: { type?: string; cursor?: unknown; sha?: unknown; ref?: unknown } | undefined,
  host: TimelineHost,
): Promise<boolean> {
  const { timeline } = host;
  const known = seen.get(timeline) ?? new Map<string, TimelineCommit>();
  seen.set(timeline, known);
  if (value?.type === 'agentView/timeline') {
    const cursor = typeof value.cursor === 'string' ? value.cursor : undefined;
    // Another branch's river (Compare): its own first-parent line, from its tip.
    const ref = typeof value.ref === 'string' && value.ref ? value.ref : undefined;
    if (!cursor) timeline.refresh();
    const page = await timeline.page(cursor, ref ? { ref } : {});
    const branch = ref ? { name: ref } : timeline.branch();
    for (const commit of page.commits) known.set(commit.sha, commit);
    host.post('timeline', {
      ...(cursor ? { cursor } : {}),
      ...(ref ? { ref } : {}),
      page: {
        commits: page.commits.map((commit) => commitView(commit, timeline.me())),
        ...(page.more ? { more: page.more } : {}),
      },
      // This branch only: sessions its log puts on another branch stay out, unless a commit
      // on this branch came from them (a merged pull request's session).
      branch,
      sessions: timeline
        .sessions()
        .filter((session) => {
          const name = branch.name;
          if (!session.branch || (name && session.branch === name)) return true;
          return [...known.values()].some((commit) => commit.match?.session === session.id);
        })
        .map(sessionView),
      now: host.now?.() ?? Date.now(),
    });
    // Each commit's changed steps (small or not), newest first, a batch at a time.
    for (let at = 0; at < page.commits.length; at += CARD_BATCH) {
      const cards: Record<
        string,
        {
          small: boolean;
          steps: { id: string; part: string; stage: string; file: string; symbol: string; added?: true }[];
        }
      > = {};
      for (const commit of page.commits.slice(at, at + CARD_BATCH)) {
        const found = await timeline.cards(commit).catch(() => undefined);
        if (!found) continue;
        cards[commit.sha] = {
          small: found.small,
          steps: found.steps.map((step) => ({
            id: step.stepId,
            part: step.part,
            stage: step.stage,
            file: step.file,
            symbol: timeline.symbolOf(step.file, step.stepId) ?? '',
            // New in this commit: before it the map shows it as a ghost.
            ...(step.before === undefined ? { added: true as const } : {}),
          })),
        };
      }
      if (Object.keys(cards).length) host.post('timelineCards', { cards });
    }
    return true;
  }
  if (value?.type === 'agentView/timelineDigest' && typeof value.sha === 'string') {
    const commit = known.get(value.sha);
    if (!commit) {
      host.post('timelineDigest', { sha: value.sha, error: 'Yamori has not read this commit yet.' });
      return true;
    }
    const digest = await timeline.digest(commit).catch((error: Error) => ({ error: error.message }));
    const session = commit.match ? timeline.sessions().find((item) => item.id === commit.match?.session) : undefined;
    // Redo starts from a snapshot: the one the commit matched, else the session's last before it.
    const redo =
      commit.match?.evidence.snapshot ??
      [...(session?.snapshots ?? [])].reverse().find((snapshot) => snapshot.ts <= commit.commitTime + 30 * 60_000)
        ?.commit;
    const payload = {
      sha: commit.sha,
      ...(digest && 'error' in digest
        ? { error: digest.error }
        : digest
          ? { digest }
          : { error: 'Map this project first: the timeline follows the map’s steps.' }),
      ...(session ? { session: sessionView(session) } : {}),
      ...(redo && session ? { redo } : {}),
    };
    // The sentence's words: one model call for this commit if the cache lacks them.
    const sentence = digest && !('error' in digest) ? digest.sentence : undefined;
    const cards = sentence ? await timeline.cards(commit) : undefined;
    const input = sentence && cards && digest && !('error' in digest) ? timeline.wordsInput(digest, cards) : undefined;
    const done = asked.get(timeline) ?? new Set<string>();
    asked.set(timeline, done);
    const words = host.words;
    const task =
      input && host.model && words
        ? commitWordsTask([input], (key) => words.wording().has(key) || done.has(key))
        : undefined;
    host.post('timelineDigest', { ...payload, ...(task ? { wording: { busy: true } } : {}) });
    if (task && host.model && words) {
      for (const key of task.keys) done.add(key);
      const model = host.model;
      setTimeout(async () => {
        let error: string | undefined;
        try {
          const got = parseCommitWords(await model(task.prompt, COMMIT_WORDS_SCHEMA), task);
          if (!got) error = 'the answer was not readable';
          else if (Object.keys(got).length) words.saveWords(got);
        } catch (failure) {
          error = (failure as Error).message.split('\n')[0]?.slice(0, 160) || 'the model did not answer';
        }
        const again = await timeline.digest(commit).catch(() => undefined);
        host.post('timelineDigest', {
          ...payload,
          ...(again ? { digest: again } : {}),
          ...(error ? { wording: { error } } : {}),
        });
      }, 0);
    }
    return true;
  }
  return false;
}
