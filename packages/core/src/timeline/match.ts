// Which agent session a commit came from (DESIGN.md v5 "Matching commits ↔ sessions"), in
// this order, stopping at the first rule any session meets:
//   1. snapshot   the commit's tree equals a session's snapshot tree, or contains it (every
//                 path the session changed up to that snapshot has the snapshot's content in
//                 the commit, and the commit changed one of them), or a Yamori-Session
//                 trailer names it. Squashed and rebased commits still match this way.
//   2. trailer    an agent's commit trailer (Co-Authored-By: Claude, Codex, Grok, Antigravity, Cursor), and
//                 that agent has one session the commit falls in (during, or 30 min after).
//   3. time-paths the commit falls in a session (during, or 30 min after) and at least 60%
//                 of its changed paths were edited by that session's tool calls.
// Two sessions meeting the same rule: no match (the screen then shows no digest).
import { objectIds } from './git.ts';
import type { Match, MatchRule, TimelineCommit, TimelineSession } from './types.ts';

export const AFTER_MS = 30 * 60_000;
export const PATH_SHARE = 0.6;

export interface SnapshotBlobs {
  // The paths that differ between two snapshots.
  changes(a: string, b: string): Promise<{ file: string }[]>;
  // Each path's blob id in a snapshot (absent: not there).
  blobsAt(commit: string, paths: string[]): Promise<Map<string, string>>;
}

// Agent markers in commit trailers.
const MARKERS: [string, RegExp][] = [
  ['claude', /\bclaude\b|anthropic\.com/i],
  ['codex', /\bcodex\b|openai\.com/i],
  ['grok', /\bgrok\b|\bx\.ai\b/i],
  ['antigravity', /\bantigravity\b/i],
  ['cursor', /\bcursor(?:agent)?\b|cursor\.com/i],
];
const TRAILER_KEYS = /^(co-authored-by|generated-by|assisted-by|agent)$/i;

const when = (commit: TimelineCommit) => commit.commitTime;
const inWindow = (commit: TimelineCommit, session: TimelineSession) =>
  when(commit) >= session.start && when(commit) <= session.end + AFTER_MS;
const changedPaths = (commit: TimelineCommit) =>
  [...new Set(commit.paths.flatMap((entry) => [entry.path, ...(entry.from ? [entry.from] : [])]))].sort();
// How many of the commit's changed paths (a rename counts once) the session edited.
function pathShare(commit: TimelineCommit, session: TimelineSession) {
  const edited = new Set(session.edited.map((item) => item.path));
  const hit = commit.paths.filter((entry) => edited.has(entry.path) || (entry.from && edited.has(entry.from))).length;
  return { edited: hit, changed: commit.paths.length };
}

/** Sets each commit's match (or why none) from the sessions. Read-only. */
export async function matchCommits(
  root: string,
  commits: TimelineCommit[],
  sessions: TimelineSession[],
  snapshots?: SnapshotBlobs,
): Promise<void> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  // Rule 1, equal trees: every snapshot after a session's "before".
  const byTree = new Map<string, { session: string; snapshot: string }[]>();
  for (const session of sessions)
    for (const snapshot of session.snapshots.slice(1))
      byTree.set(snapshot.tree, [
        ...(byTree.get(snapshot.tree) ?? []),
        { session: session.id, snapshot: snapshot.commit },
      ]);
  // Rule 1, contains: what each session changed up to a snapshot, and that content.
  const netCache = new Map<string, Promise<Map<string, string | undefined>>>();
  const net = (session: TimelineSession, snapshot: string) => {
    const key = `${session.id}\n${snapshot}`;
    if (!netCache.has(key))
      netCache.set(
        key,
        (async () => {
          const first = session.snapshots[0]?.commit;
          if (!snapshots || !first || first === snapshot) return new Map();
          const paths = (await snapshots.changes(first, snapshot)).map((change) => change.file).sort();
          const blobs = await snapshots.blobsAt(snapshot, paths);
          return new Map(paths.map((path) => [path, blobs.get(path)]));
        })(),
      );
    return netCache.get(key) as Promise<Map<string, string | undefined>>;
  };
  // The commits' blobs for every (commit, path) a containment check needs, in one call.
  const checks: {
    commit: TimelineCommit;
    session: TimelineSession;
    snapshot: string;
    paths: Map<string, string | undefined>;
  }[] = [];
  for (const commit of commits) {
    const changed = new Set(changedPaths(commit));
    for (const session of sessions) {
      if (session.snapshots.length < 2 || Math.max(commit.commitTime, commit.authorTime) < session.start) continue;
      // The last snapshot the commit could hold: at or before its time (plus the window).
      const last = [...session.snapshots]
        .slice(1)
        .reverse()
        .find((snapshot) => snapshot.ts <= Math.max(commit.commitTime, commit.authorTime) + AFTER_MS);
      if (!last) continue;
      const paths = await net(session, last.commit);
      if (![...paths.keys()].some((path) => changed.has(path))) continue;
      checks.push({ commit, session, snapshot: last.commit, paths });
    }
  }
  const specs = checks.flatMap((check) => [...check.paths.keys()].map((path) => `${check.commit.sha}:${path}`));
  const ids = await objectIds(root, specs);
  const contained = new Map<string, { session: string; snapshot: string }[]>();
  let at = 0;
  for (const check of checks) {
    let all = true;
    for (const [, blob] of check.paths) {
      if (ids[at++] !== blob) all = false;
    }
    if (all)
      contained.set(check.commit.sha, [
        ...(contained.get(check.commit.sha) ?? []),
        { session: check.session.id, snapshot: check.snapshot },
      ]);
  }

  for (const commit of commits) {
    commit.match = undefined;
    commit.unmatched = undefined;
    const decide = (rule: MatchRule, found: Match[]): boolean => {
      const sessionsFound = [...new Set(found.map((item) => item.session))].sort();
      if (sessionsFound.length > 1) {
        commit.unmatched = { ambiguous: { rule, sessions: sessionsFound } };
        return true;
      }
      if (found[0]) {
        commit.match = found[0];
        return true;
      }
      return false;
    };
    // 1. Snapshots: an equal tree, a contained one, or a Yamori-Session trailer.
    const rule1: Match[] = [];
    for (const hit of byTree.get(commit.tree) ?? []) {
      const session = byId.get(hit.session);
      if (session)
        rule1.push({
          session: session.id,
          agent: session.agent,
          rule: 'snapshot',
          evidence: { snapshot: hit.snapshot, tree: 'equal' },
        });
    }
    for (const hit of contained.get(commit.sha) ?? []) {
      const session = byId.get(hit.session);
      if (session && !rule1.some((item) => item.session === session.id))
        rule1.push({
          session: session.id,
          agent: session.agent,
          rule: 'snapshot',
          evidence: { snapshot: hit.snapshot, tree: 'contains' },
        });
    }
    for (const trailer of commit.trailers.filter((item) => item.key.toLowerCase() === 'yamori-session')) {
      const session = byId.get(trailer.value);
      if (session && !rule1.some((item) => item.session === session.id))
        rule1.push({
          session: session.id,
          agent: session.agent,
          rule: 'snapshot',
          evidence: { trailer: `${trailer.key}: ${trailer.value}` },
        });
    }
    if (decide('snapshot', rule1)) continue;
    // 2. An agent's trailer, and that agent's one session around the commit.
    const marked = commit.trailers.filter((item) => TRAILER_KEYS.test(item.key));
    const agents = new Map<string, string>();
    for (const item of marked)
      for (const [agent, pattern] of MARKERS)
        if (pattern.test(item.value) && !agents.has(agent)) agents.set(agent, `${item.key}: ${item.value}`);
    const rule2: Match[] = [];
    for (const session of sessions) {
      const trailer = agents.get(session.agent);
      if (!trailer || !inWindow(commit, session)) continue;
      rule2.push({
        session: session.id,
        agent: session.agent,
        rule: 'trailer',
        evidence: {
          trailer,
          window: { start: session.start, end: session.end + AFTER_MS },
          paths: pathShare(commit, session),
        },
      });
    }
    if (decide('trailer', rule2)) continue;
    // 3. Time and paths.
    const rule3: Match[] = [];
    for (const session of sessions) {
      if (!inWindow(commit, session)) continue;
      const share = pathShare(commit, session);
      if (!share.changed || share.edited / share.changed < PATH_SHARE) continue;
      rule3.push({
        session: session.id,
        agent: session.agent,
        rule: 'time-paths',
        evidence: { window: { start: session.start, end: session.end + AFTER_MS }, paths: share },
      });
    }
    decide('time-paths', rule3);
  }
}
