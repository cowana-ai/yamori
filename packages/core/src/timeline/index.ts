// "Your project's history" (DESIGN.md v5), the data layer: the current branch's
// first-parent commits a page at a time (the last 30 days first, then older), each matched
// to the agent session it came from with the reason and evidence, and on demand the step
// cards a commit changed and what the timeline says about it (digest.ts). Read-only git
// only (git.ts); same repo, logs and snapshots, same output.
import type { StepInfo, StepMap } from '../history/evidence.ts';
import project from '../project/graph.cjs';
import { commitCards } from './cards.ts';
import { type CommitDigest, commitDigest } from './digest.ts';
import { catFile, currentBranch, git, LOG_FORMAT, parseLog, userEmail } from './git.ts';
import { matchCommits, type SnapshotBlobs } from './match.ts';
import { type SessionSource, type SnapshotSource, timelineSessions } from './sessions.ts';
import type { CommitCards, TimelineCommit, TimelinePage, TimelineSession } from './types.ts';
import type { CommitWordsInput } from './words.ts';

// A plain import, not createRequire(import.meta.url): the extension bundles core as CommonJS,
// where import.meta.url is empty, and the river never loaded in VS Code.
const isTestFile = (file: string) => project.isTest(file) as boolean;

export { BUDGET, CODE_ONLY, type CommitDigest, commitKey, listRows } from './digest.ts';
export { AFTER_MS, matchCommits, PATH_SHARE } from './match.ts';
export { type TimelineHost, timelineRequest } from './requests.ts';
export { timelineSessions } from './sessions.ts';
export * from './types.ts';

export const PAGE_DAYS = 30;
export const PAGE_MAX = 1000;
const DAY_MS = 86_400_000;

export interface TimelineOptions {
  // The log tailer's sessions and events (agentwatch), and Yamori history (snapshots).
  sessions?: SessionSource;
  history?: SnapshotSource & SnapshotBlobs;
  // The map's steps (history/stepmap.ts), for the step cards; absent before a map.
  map?: () => StepMap | undefined;
  // The commit sentences' model words, by commitKey (History.wording()).
  wording?: { get(key: string): string | undefined };
  // The user's git email ("You"); default: read from git's config files.
  me?: () => string | undefined;
  now?: () => number;
}

export class Timeline {
  readonly root: string;
  private readonly options: TimelineOptions;
  private readonly cardCache = new Map<string, Promise<CommitCards | undefined>>();
  private known?: TimelineSession[];

  constructor(root: string, options: TimelineOptions = {}) {
    this.root = root;
    this.options = options;
  }

  private email?: { value: string | undefined };
  /** The user's git email, lower case: their commits are "You". */
  me(): string | undefined {
    this.email ??= { value: this.options.me ? this.options.me() : userEmail(this.root) };
    return this.email.value;
  }

  private head?: { name?: string; detached?: string };
  /** The branch the timeline reads (HEAD's first-parent line): its name, or a detached commit. */
  branch(): { name?: string; detached?: string } {
    this.head ??= currentBranch(this.root);
    return this.head;
  }

  /** The sessions commits are matched to (read once; refresh() reads them again). */
  sessions(): TimelineSession[] {
    this.known ??= timelineSessions(this.root, this.options.sessions, this.options.history);
    return this.known;
  }
  refresh(): void {
    this.known = undefined;
    this.email = undefined;
    this.head = undefined;
  }

  /**
   * A page of commits, newest first: from the branch tip back 30 days, or from `cursor`
   * (a page's `more`) back 30 days before it. A window with no commits jumps to the next
   * older commit, so every page has some until the first commit.
   */
  async page(cursor?: string, options: { days?: number; max?: number; ref?: string } = {}): Promise<TimelinePage> {
    const days = options.days ?? PAGE_DAYS;
    const max = options.max ?? PAGE_MAX;
    // Another branch: its tip, resolved once (a name that is not a branch is refused).
    let tip = 'HEAD';
    if (!cursor && options.ref !== undefined) {
      const ref = options.ref;
      if (!/^[A-Za-z0-9_./@+-]{1,200}$/.test(ref) || ref.startsWith('-') || ref.includes('..'))
        throw new Error('timeline: not a branch');
      tip = (await git(this.root, ['log', '-n1', '--format=%H', ref, '--']).catch(() => '')).trim();
      if (!/^[0-9a-f]{40,64}$/.test(tip)) throw new Error('timeline: not a branch');
    }
    const [start, before] = cursor ? (cursor.split('@') as [string, string]) : [tip, ''];
    if (!/^(HEAD|[0-9a-f]{40,64})$/.test(start)) throw new Error('timeline: not a page cursor');
    const until = before ? Number(before) : (this.options.now?.() ?? Date.now());
    const read = (since: number) =>
      git(this.root, [
        'log',
        '--first-parent',
        '-z',
        '--diff-merges=first-parent',
        '-M',
        '--name-status',
        '--no-color',
        `--format=${LOG_FORMAT}`,
        `--since=@${Math.floor(since / 1000)}`,
        `-n${max + 1}`,
        start,
        '--',
      ])
        .then(parseLog)
        .catch(() => []);
    let commits = await read(until - days * DAY_MS);
    if (!commits.length) {
      // Nothing in this window: start the window at the next older commit.
      const next = await git(this.root, ['log', '--first-parent', '-n1', '--format=%ct', start, '--']).catch(() => '');
      const at = Number(next.trim()) * 1000;
      if (at) commits = await read(at - days * DAY_MS);
    }
    const more = commits.length > max ? commits[max] : undefined;
    if (more) commits = commits.slice(0, max);
    const oldest = commits.at(-1);
    await matchCommits(this.root, commits, this.sessions(), this.options.history);
    const next = more
      ? `${more.sha}@${more.commitTime + 1}`
      : oldest?.parents[0]
        ? `${oldest.parents[0]}@${oldest.commitTime}`
        : undefined;
    return { commits, ...(next ? { more: next } : {}) };
  }

  /** What the timeline says about a commit; undefined before the map exists. */
  async digest(commit: TimelineCommit): Promise<CommitDigest | undefined> {
    const map = this.options.map?.();
    const cards = await this.cards(commit);
    if (!map || !cards) return undefined;
    const session = commit.match ? this.sessions().find((item) => item.id === commit.match?.session) : undefined;
    return commitDigest({
      commit,
      cards,
      steps: (id) => stepOf(map, cards, id),
      names: map,
      ...(session ? { session, events: this.options.sessions?.events(session.id) ?? [] } : {}),
      ...(this.options.wording ? { wording: this.options.wording } : {}),
      read: async (sha, file) => (await catFile(this.root, [`${sha}:${file}`]))[0],
      isTest: isTestFile,
    });
  }

  /** A step's symbol in a file, as the map has it (the map's own key for its bin). */
  symbolOf(file: string, stepId: string): string | undefined {
    return this.options
      .map?.()
      ?.steps(file)
      .find((step) => step.id === stepId)?.symbol;
  }

  /** The model's input for a commit's sentence: its steps' words and cards before and after. */
  wordsInput(digest: CommitDigest, cards: CommitCards): CommitWordsInput | undefined {
    const map = this.options.map?.();
    if (!map || !digest.sentence) return undefined;
    return {
      key: digest.sentence.key,
      steps: cards.steps.map((change) => ({
        words: (stepOf(map, cards, change.stepId)?.what || change.what).replace(/[.\s]+$/, ''),
        where: `${map.partName(change.part)} › ${map.stageName(change.part, change.stage)}`,
        ...(change.before !== undefined ? { before: change.before } : {}),
        ...(change.after !== undefined ? { after: change.after } : {}),
      })),
    };
  }

  /** The step cards a commit changed (cached by sha); undefined before the map exists. */
  cards(commit: { sha: string } & Parameters<typeof commitCards>[1]): Promise<CommitCards | undefined> {
    const map = this.options.map?.();
    if (!map) return Promise.resolve(undefined);
    if (!this.cardCache.has(commit.sha)) this.cardCache.set(commit.sha, commitCards(this.root, commit, map));
    return this.cardCache.get(commit.sha) as Promise<CommitCards | undefined>;
  }
}

// A step of a commit's cards, as the map has it.
function stepOf(map: StepMap, cards: CommitCards, id: string): StepInfo | undefined {
  const change = cards.steps.find((item) => item.stepId === id);
  return change ? map.steps(change.file).find((step) => step.id === id) : undefined;
}
