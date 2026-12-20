// Changes that came in with commits. A pull, a merge or a branch switch moves code the map
// has read, and the next update records what changed in behaviour. When that code was
// already committed, there is nothing to decide: it is history ("changed since you last
// looked", with who made it), not a pending change to approve or reject. Only edits not
// committed yet wait for a decision. No AI call: git reads only.

import { git } from '../timeline/git.ts';

export const LANDED_LIMITS = { commits: 300, authors: 3, merges: 4 };

export type Commits = { count: number; authors: { name: string; count: number }[]; merges: string[]; from: string; to: string };

const MERGED = [/^Merge pull request #(\d+)\b/, /\(#(\d+)\)\s*$/, /^Merge branch .* into .*\(#(\d+)\)/];

/** Who made the commits of a log (`%an<TAB>%s` lines), and the pull requests named in merges. */
export function readLog(authorsLog: string, mergesLog: string, from: string, to: string): Commits {
  const counts = new Map<string, number>();
  let count = 0;
  for (const line of authorsLog.split('\n')) {
    if (!line.trim()) continue;
    const [name] = line.split('\t');
    count++;
    const who = (name || 'someone').trim() || 'someone';
    counts.set(who, (counts.get(who) || 0) + 1);
  }
  const merges: string[] = [];
  for (const line of [...mergesLog.split('\n'), ...authorsLog.split('\n').map(line => line.split('\t').slice(1).join('\t'))]) {
    for (const pattern of MERGED) {
      const match = line.trim().match(pattern);
      if (match && !merges.includes('#' + match[1])) merges.push('#' + match[1]);
    }
  }
  merges.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const authors = [...counts].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { count, authors, merges, from, to };
}

/** The commits between two points that touched these files: who made them, and the pull requests merged with them. */
export async function commitsTouching(root: string, from: string, to: string, files: string[]): Promise<Commits | undefined> {
  if (!from || !to || !files.length) return undefined;
  const range = from + '..' + to;
  const [authors, merges] = await Promise.all([
    git(root, ['log', '--no-merges', `--max-count=${LANDED_LIMITS.commits}`, '--format=%an%x09%s', range, '--', ...files]).catch(() => undefined),
    // A merge whose own change (against its first parent) touches these files brought them in.
    git(root, ['log', '--first-parent', '--merges', `--max-count=${LANDED_LIMITS.commits}`, '--format=%s', range, '--', ...files]).catch(() => ''),
  ]);
  if (authors === undefined) return undefined;
  return readLog(authors, merges || '', from, to);
}

/** "3 commits by Dana Reyes 2, Sam Ortiz 1 · #12, #14": who and what, in one line. */
export function commitsWords(commits: Commits | undefined) {
  if (!commits?.count) return 'Came in with commits.';
  const shown = commits.authors.slice(0, LANDED_LIMITS.authors).map(author => author.name + (commits.authors.length > 1 ? ' ' + author.count : ''));
  const more = commits.authors.length - shown.length;
  const merges = commits.merges.slice(0, LANDED_LIMITS.merges), extra = commits.merges.length - merges.length;
  return 'Came in with ' + commits.count + ' commit' + (commits.count === 1 ? '' : 's') + ' by ' + shown.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') +
    (merges.length ? ' · ' + merges.join(', ') + (extra > 0 ? ' +' + extra : '') : '') + '.';
}

type Settle = {
  db: any;
  /** The commit checked out now. */
  head: string;
  /** A file as it is on disk now (undefined: gone). */
  readNow: (file: string) => Promise<string | undefined>;
  /** A file at a commit (undefined: not there). */
  readAt: (sha: string, file: string) => Promise<string | undefined>;
  isAncestor: (older: string, newer: string) => Promise<boolean>;
  commitsOf: (from: string, to: string, files: string[]) => Promise<Commits | undefined>;
};

/**
 * Sort the pending changes whose code is committed now. Every file of the change reads the
 * same on disk as at HEAD, and the commit it was recorded at is HEAD or before it:
 * - landed: its files have not moved since that commit, and commits before it (since the
 *   part's last baseline) touched them. The code was committed when it was recorded.
 * - committed: recorded on uncommitted edits that were committed afterwards (the old rule:
 *   committing them was the decision).
 * Everything else stays pending.
 */
export async function settleChanges({ db, head, readNow, readAt, isAncestor, commitsOf }: Settle) {
  const text = (value: string | undefined) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n') : undefined);
  const memo = new Map<string, Promise<string | undefined>>();
  const read = (key: string, load: () => Promise<string | undefined>) => {
    if (!memo.has(key)) memo.set(key, load().then(text, () => undefined));
    return memo.get(key)!;
  };
  const now = (file: string) => read('now\u0000' + file, () => readNow(file));
  const at = (sha: string, file: string) => read(sha + '\u0000' + file, () => readAt(sha, file));
  const landed: { change: any; commits: Commits }[] = [], committed: any[] = [];
  for (const workflow of db.workflows())
    for (const change of db.changes(workflow.id, { status: 'pending' })) {
      const files: string[] = change.detail?.files || [];
      if (!change.head_sha || !files.length) continue;
      if (change.head_sha !== head && !(await isAncestor(change.head_sha, head).catch(() => false))) continue;
      let clean = true;
      for (const file of files) if ((await at(head, file)) !== (await now(file))) { clean = false; break; }
      if (!clean) continue;
      let since = change.head_sha === head;
      if (!since) {
        since = true;
        for (const file of files) if ((await at(change.head_sha, file)) !== (await at(head, file))) { since = false; break; }
      }
      const commits = since && change.base_sha && change.base_sha !== change.head_sha ? await commitsOf(change.base_sha, change.head_sha, files).catch(() => undefined) : undefined;
      if (commits?.count) landed.push({ change, commits });
      else if (change.head_sha !== head) committed.push(change);
    }
  return { landed, committed };
}
