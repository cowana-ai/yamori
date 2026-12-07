// "Your project's history" (DESIGN.md v5): the timeline's data. Commits on the current
// branch's first-parent line, the agent sessions behind them, and why each match was made.

export type Agent = 'claude' | 'codex' | 'cursor' | string;

export interface TimelineCommit {
  sha: string;
  parents: string[];
  tree: string;
  author: { name: string; email: string };
  // ms since the epoch.
  authorTime: number;
  commitTime: number;
  subject: string;
  trailers: { key: string; value: string }[];
  // Against the first parent (merges too); renames keep where they came from.
  paths: { status: 'A' | 'C' | 'D' | 'M' | 'R' | 'T' | 'U' | 'X'; path: string; from?: string }[];
  merge: boolean;
  // Set by the matcher: the session behind it, or why none (two qualified, or no log).
  match?: Match;
  unmatched?: Unmatched;
}

export interface LogRef {
  file: string;
  line: number;
}

export interface TimelineSession {
  id: string;
  agent: Agent;
  title: string;
  // ms since the epoch: its first and last log line (or snapshot, when only Yamori history knows it).
  start: number;
  end: number;
  cwd: string;
  // The branch its log says it started on, when it says.
  branch?: string;
  // Run in another folder of this repo (a git worktree or a Yamori Redo copy).
  worktree: boolean;
  // The stretches it was active: its log lines and snapshots, split at gaps over 30 min.
  spans: { start: number; end: number }[];
  prompts: { ts: number; text: string; log: LogRef }[];
  messages: { ts: number; text: string; log: LogRef }[];
  // Each path its tool calls edited, with the first edit's time and log line.
  edited: { path: string; ts: number; log: LogRef }[];
  // Its Yamori snapshots, oldest first (history M1).
  snapshots: { commit: string; tree: string; ts: number; turn: number }[];
}

export type MatchRule = 'snapshot' | 'trailer' | 'time-paths';

export interface Match {
  session: string;
  agent: Agent;
  rule: MatchRule;
  // What the match rests on, so the screen can show it and a test can check it.
  evidence: {
    // snapshot: the snapshot whose tree the commit's tree equals or contains, or the trailer.
    snapshot?: string;
    tree?: 'equal' | 'contains';
    trailer?: string;
    // time-paths (and trailer): the window and how many changed paths the session edited.
    window?: { start: number; end: number };
    paths?: { edited: number; changed: number };
  };
}

export interface Unmatched {
  // Two or more sessions qualified under the same rule: no digest for either.
  ambiguous?: { rule: MatchRule; sessions: string[] };
}

export interface CardChange {
  stepId: string;
  part: string;
  stage: string;
  what: string;
  file: string;
  // The step's card (its code, normalised) at the parent and at the commit; absent: not there.
  before?: string;
  after?: string;
  // The diff hunks inside the step (old and new line ranges).
  hunks: { aStart: number; aLines: number; bStart: number; bLines: number }[];
}

export interface CommitCards {
  sha: string;
  parent: string;
  // No step card changed: a faint tick on the spine, no sentence.
  small: boolean;
  steps: CardChange[];
}

export interface TimelinePage {
  commits: TimelineCommit[];
  // Where the next (older) page starts; absent at the first commit.
  more?: string;
}
