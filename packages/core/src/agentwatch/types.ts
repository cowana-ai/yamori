// Agent log types: the normalized events every parser produces, the sessions they
// belong to, and the findings the rules make from them. Plain TypeScript with no
// imports: the extension bundles this and carries no npm package
// (packages/vscode/test/bundle.test.js).

export const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'cursor'] as const;
export type Agent = (typeof AGENTS)[number];

export const CLAIM_FLAGS = ['tests_pass', 'done', 'ran_tests', 'fixed'] as const;
export type ClaimFlag = (typeof CLAIM_FLAGS)[number];

// One changed region of a file. Line numbers are 1-based; 0 means "not known" (an
// apply_patch hunk or an Edit rebuilt from its old and new strings carries no numbers).
// `context` holds the unchanged lines around the change when the log has them, so a rule
// can tell a line that was already in the file from one the agent added.
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  removed: string[];
  added: string[];
  context?: string[];
}

export const EVENT_KINDS = ['prompt', 'claim', 'read', 'edit', 'run', 'note'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface AgentEvent {
  // `${sessionId}:${seq}` (a subagent log: `${sessionId}~${agent}:${seq}`): the same
  // bytes always give the same ids.
  id: string;
  sessionId: string;
  seq: number;
  // ms since the epoch, from the record (never the clock when parsing).
  ts: number;
  agent: Agent;
  kind: EventKind;
  // prompt: the user's message (first 500 characters). claim: assistant text (at most 2 KB).
  // note: a marker such as the end of a Codex turn.
  text?: string;
  flags?: ClaimFlag[];
  // read: a file (repo-relative) or a search query.
  // edit: one change to one file (repo-relative, posix). An edit outside the repo has no
  // `file` (so nothing reads it as a repo file) and no hunks: only `outside`, its path.
  file?: string;
  // edit: the checkout the file is in (its folder), which is not always the one the session started
  // in. Kept beside the event (store.ts agent_places), not in it.
  checkout?: string;
  outside?: string;
  query?: string;
  op?: 'write' | 'patch' | 'delete' | 'rename';
  hunks?: Hunk[];
  // Hunks rebuilt without the old file or without line numbers: what was added is
  // known, where it went is not.
  approx?: boolean;
  // A rename's old path (repo-relative).
  from?: string;
  // An edit made by a shell command: that run's id (rules order it just before the run).
  by?: string;
  // run: a shell command and its result. `exit` stays undefined while the result has not
  // arrived (pending), which is never read as a failure.
  cmd?: string;
  isTest?: boolean;
  exit?: number;
  outputTail?: string;
  logRef: { file: string; line: number };
}

export interface Session {
  id: string;
  agent: Agent;
  logPath: string;
  cwd: string;
  branch?: string;
  title: string;
  startedAt: number;
  lastEventAt: number;
  state: 'live' | 'idle' | 'done';
  // Some records could not be read: the UI says so instead of showing a silent gap.
  partial: boolean;
  unreadLines: number;
  parserVersion: number;
  offset: number;
}

// What Yamori says about a session (docs: the agent view brief), and only these.
// assumed: the agent wrote that it assumed something and then changed code.
// setting: a value people feel (pricing, sign-in, personal data) now differs.
// unchecked: its report says the tests pass, but its last test run failed or it ran none.
// promise: it said it would come back to something and did not change it after.
// retries: the same command failed the same way three or more times in a row.
// leftover: it renamed something and the code still uses the old name (lines found in the
//   code now; a model confirms which ones mean the renamed thing).
// dropped: it settled a merge conflict by keeping one side, and the code now lacks lines
//   the other side added (checked with git).
// outside: it changed a part of the product that no request of yours was about (a model
//   reads the requests and the parts changed).
export const SENTENCE_KINDS = [
  'assumed',
  'setting',
  'unchecked',
  'promise',
  'retries',
  'leftover',
  'dropped',
  'outside',
] as const;
export type SentenceKind = (typeof SENTENCE_KINDS)[number];

// One log line behind a sentence: where it is in the agent's log, and what it shows.
export interface LogLine {
  eventId: string;
  file: string;
  line: number;
  ts: number;
  // What happened, in a few plain words ("Ran npm test: 38 passed").
  what: string;
  // The agent's or the person's own words, quoted.
  words?: string;
  // A change, as -/+ lines.
  diff?: string[];
}

// A line of the code as it is now (repo-relative file, 1-based line).
export interface CodeLine {
  file: string;
  line: number;
  text: string;
}

export interface Sentence {
  // The same kind over the same log lines always gives the same id.
  id: string;
  kind: SentenceKind;
  sessionId: string;
  agent: Agent;
  ts: number;
  // The repo file it is about (repo-relative): where it sits on the map.
  file?: string;
  // The sentence on the main screen.
  text: string;
  // The drill-in: what the person asked, what the agent did, why it matters, whether
  // anything checked it, and what to send the agent (redo it, or ask about it).
  asked?: string;
  did: string;
  why: string;
  checked: string;
  reply: string;
  question: string;
  log: LogLine[];
  // Lines of the code now that the sentence is about (leftover, dropped).
  code?: CodeLine[];
  // leftover: the lines git found, before a model says which still mean the renamed
  // thing. Shown only once confirmed (`code` then holds the confirmed lines).
  candidates?: CodeLine[];
  // leftover: what was renamed, and what else the session renamed (the model reads both).
  rename?: { from: string; to: string; with?: string[] };
}

// What a parser hands the normalizer: one log record's meaning, before ids, pairing,
// repo-relative paths and caps. Parsers are pure; the normalizer owns all state.
export interface FilePatch {
  // As written in the log: absolute, or relative to `cwd`.
  path: string;
  op: 'write' | 'patch' | 'delete' | 'rename';
  hunks: Hunk[];
  approx?: boolean;
  // A rename's new path.
  to?: string;
}
export type ParsedRecord =
  | { t: 'meta'; line: number; ts?: number; sessionId?: string; cwd?: string; branch?: string; title?: string }
  | { t: 'prompt'; line: number; ts: number; text: string }
  | { t: 'text'; line: number; ts: number; text: string }
  | { t: 'read'; line: number; ts: number; path?: string; query?: string; cwd?: string }
  // A command. `done` when the record carries its result too (Codex), else it waits for
  // a `result` with the same callId (Claude).
  | {
      t: 'run';
      line: number;
      ts: number;
      callId?: string;
      cmd: string;
      cwd?: string;
      done?: boolean;
      exit?: number;
      output?: string;
    }
  // A file change. `confirmed` when the record says it was applied; otherwise it counts
  // only once a `result` with the same callId reports success.
  | { t: 'edit'; line: number; ts: number; callId?: string; cwd?: string; patch: FilePatch; confirmed: boolean }
  | {
      t: 'result';
      line: number;
      ts: number;
      callId: string;
      ok: boolean;
      exit?: number;
      output?: string;
      // Exact hunks for the call's own edit (Claude structuredPatch).
      patches?: FilePatch[];
      // Further files the call changed (Claude bashEditDiff for a shell command).
      alsoChanged?: FilePatch[];
      cwd?: string;
    }
  | { t: 'end'; line: number; ts: number };

// Counters a parser keeps while reading one log, so the normalizer can mark a session
// partial instead of leaving a silent gap.
export interface ParseContext {
  // 1-based line number of the record being parsed.
  line: number;
  total: number;
  // Records of a type this parser does not know (known records it skips do not count).
  unknown: number;
  // Complete lines that are not JSON.
  invalid: number;
  // Known records missing a field the parser needs (an id, a timestamp).
  missing: number;
  // The latest timestamp seen, used for a record without one.
  lastTs?: number;
}

export function parseContext(): ParseContext {
  return { line: 0, total: 0, unknown: 0, invalid: 0, missing: 0 };
}

export interface LogParser {
  agent: Agent;
  parseLine(raw: string, ctx: ParseContext): ParsedRecord[];
}
