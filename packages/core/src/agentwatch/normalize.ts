// From parsed records to normalized events: pairs a call with its result by call id,
// makes paths repo-relative (dropping edits outside the repo), caps every field, flags
// claims, and counts what could not be read so a session can say it is partial.
// Ids are `${sessionId}:${seq}` in record order, so the same bytes give the same ids.
import { isTransportPrompt, requestOf } from '../project/transport.ts';
import { claimFlags } from './claims.ts';
import { ANTIGRAVITY_PARSER_VERSION, antigravityParser } from './parsers/antigravity.ts';
import { CLAUDE_PARSER_VERSION, claudeParser } from './parsers/claude.ts';
import { CODEX_PARSER_VERSION, codexParser } from './parsers/codex.ts';
import { isTestCommand } from './parsers/commands.ts';
import { heredocWrites } from './parsers/diff.ts';
import { GROK_PARSER_VERSION, grokParser } from './parsers/grok.ts';
import { headerOf } from './parsers/record.ts';
import {
  type Agent,
  type AgentEvent,
  type FilePatch,
  type Hunk,
  type LogParser,
  type ParseContext,
  type ParsedRecord,
  parseContext,
} from './types.ts';

// Storage caps (spec 4.2): the store never holds whole transcripts.
export const CAPS = {
  promptChars: 500,
  claimChars: 2048,
  outputChars: 2048,
  cmdChars: 4000,
  hunkLines: 200,
  lineChars: 240,
} as const;
// More unknown or unreadable records than this share marks a session partial.
export const PARTIAL_SHARE = 0.2;

export const PARSERS: Record<Exclude<Agent, 'cursor'>, LogParser> = {
  claude: claudeParser,
  codex: codexParser,
  grok: grokParser,
  antigravity: antigravityParser,
};
export const PARSER_VERSIONS: Record<Exclude<Agent, 'cursor'>, number> = {
  claude: CLAUDE_PARSER_VERSION,
  codex: CODEX_PARSER_VERSION,
  grok: GROK_PARSER_VERSION,
  antigravity: ANTIGRAVITY_PARSER_VERSION,
};

// Agents whose shell commands' results come after them, and who report heredoc writes nowhere else.
const HEREDOC_LATER = new Set<string>(['grok', 'antigravity']);

export interface SessionInfo {
  sessionId?: string;
  cwd?: string;
  branch?: string;
  title?: string;
  startedAt?: number;
  lastEventAt?: number;
  // The last time the agent finished a turn (a Codex task_complete).
  lastEndAt?: number;
}

export interface NormalizeOptions {
  agent: Exclude<Agent, 'cursor'>;
  // The log file, for logRef.
  logFile: string;
  // The repo's checkout and its worktrees (absolute). Paths under any of them become
  // relative to it; with none, the session's first cwd is the root.
  roots?: string[];
  // Used when the log does not name its session (Claude names it in every record).
  sessionId?: string;
  // The session's folder when the log does not name it (Grok's folder name, Antigravity's
  // conversation list say it instead).
  cwd?: string;
  // Event ids start with this instead of the session id (a subagent log: its events
  // belong to the parent session but need ids of their own).
  idPrefix?: string;
  // Keep every event in `events` (one-shot parsing). The tailer turns it off and keeps
  // only what each push returns.
  keep?: boolean;
}

// What the normalizer needs to carry on after a restart without reading the log again:
// the next seq, the session facts so far, and the calls still waiting for a result.
export interface NormalizerCursor {
  seq: number;
  session: SessionInfo;
  runs: Record<string, string>;
  edits: Record<string, Extract<ParsedRecord, { t: 'edit' }>[]>;
}

const posix = (value: string) => value.replace(/\\/g, '/');
const isAbsolute = (value: string) => value.startsWith('/') || /^[A-Za-z]:\//.test(value);

function normalizePath(value: string): string {
  const drive = /^[A-Za-z]:/.exec(value)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of value.slice(drive.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${drive}/${parts.join('/')}`;
}

const clip = (line: string) => (line.length > CAPS.lineChars ? `${line.slice(0, CAPS.lineChars - 1)}…` : line);

/** Hunks within the caps: at most 200 lines per event (removed, added, then context), 240 chars each. */
export function capHunks(hunks: Hunk[]): Hunk[] {
  let budget = CAPS.hunkLines;
  const take = (lines: string[]) => {
    const kept = lines.slice(0, Math.max(0, budget)).map(clip);
    budget -= kept.length;
    return kept;
  };
  const changed = hunks.map((hunk) => ({ ...hunk, removed: take(hunk.removed), added: take(hunk.added) }));
  return changed.map((hunk, index) => {
    const context = hunks[index]?.context;
    if (!context?.length) return hunk;
    const kept = take(context);
    const { context: _drop, ...rest } = hunk;
    return kept.length ? { ...rest, context: kept } : rest;
  });
}

const tail = (text: string, chars: number) => (text.length > chars ? `…${text.slice(text.length - chars + 1)}` : text);
const head = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars - 1)}…` : text);

// The checkout an edit was in. Claude Code keeps its worktrees inside the main checkout: one git no
// longer lists is still not the main checkout. An agent's own folder (.claude) is no work on the
// project, so it says nothing of where the agent worked.
function checkoutOf({ root, file }: { root: string; file: string }): { checkout?: string } {
  const gone = /^\.claude\/worktrees\/[^/]+(?=\/)/.exec(file)?.[0];
  return gone ? { checkout: `${root}/${gone}` } : file.startsWith('.claude/') ? {} : { checkout: root };
}

interface PendingEdit {
  record: Extract<ParsedRecord, { t: 'edit' }>;
}

export class Normalizer {
  readonly events: AgentEvent[] = [];
  readonly session: SessionInfo = {};
  private readonly options: NormalizeOptions;
  private readonly runs = new Map<string, AgentEvent>();
  private readonly edits = new Map<string, PendingEdit[]>();
  private seq = 0;
  private batch: AgentEvent[] = [];

  // Grok's and Antigravity's heredoc commands, by call, until their result (not kept across a restart).
  private readonly heredocs = new Map<string, { cmd: string; cwd?: string | undefined }>();
  constructor(options: NormalizeOptions) {
    this.options = options;
    if (options.sessionId) this.session.sessionId = options.sessionId;
    if (options.cwd) this.session.cwd = options.cwd;
  }

  /** The state to save with the log's offset. */
  snapshot(): NormalizerCursor {
    return {
      seq: this.seq,
      session: { ...this.session },
      runs: Object.fromEntries([...this.runs].map(([callId, event]) => [callId, event.id])),
      edits: Object.fromEntries([...this.edits].map(([callId, list]) => [callId, list.map((item) => item.record)])),
    };
  }

  /** Carries on from a saved cursor; `events` finds the pending runs' stored events by id. */
  restore(cursor: NormalizerCursor, events: (ids: string[]) => AgentEvent[]): void {
    this.seq = cursor.seq;
    Object.assign(this.session, cursor.session);
    const byId = new Map(events(Object.values(cursor.runs)).map((event) => [event.id, event]));
    for (const [callId, id] of Object.entries(cursor.runs)) {
      const event = byId.get(id);
      if (event) this.runs.set(callId, event);
    }
    for (const [callId, list] of Object.entries(cursor.edits))
      this.edits.set(
        callId,
        list.map((record) => ({ record })),
      );
  }

  private get sessionId(): string {
    return this.session.sessionId ?? 'session';
  }

  private roots(): string[] {
    const given = (this.options.roots ?? []).map((root) => normalizePath(posix(root)));
    const roots = given.length ? given : this.session.cwd ? [normalizePath(posix(this.session.cwd))] : [];
    return roots.sort((a, b) => b.length - a.length);
  }

  /** A log path as a repo-relative posix path, or undefined when it is outside the repo. */
  relative(file: string, cwd?: string): string | undefined {
    return this.within(file, cwd)?.file;
  }

  // A log path as the checkout it is in and its path there.
  private within(file: string, cwd?: string): { root: string; file: string } | undefined {
    const raw = posix(file.trim());
    if (!raw) return undefined;
    const base = posix(cwd ?? this.session.cwd ?? this.roots()[0] ?? '/');
    const abs = normalizePath(isAbsolute(raw) ? raw : `${base}/${raw}`);
    for (const root of this.roots()) {
      const fold = /^[A-Za-z]:/.test(root);
      const a = fold ? abs.toLowerCase() : abs;
      const r = fold ? root.toLowerCase() : root;
      if (a.startsWith(`${r}/`)) return { root, file: abs.slice(root.length + 1) };
    }
    return undefined;
  }

  private emit(event: Omit<AgentEvent, 'id' | 'sessionId' | 'seq' | 'agent' | 'logRef'>, line: number): AgentEvent {
    const seq = this.seq++;
    const full = {
      id: `${this.options.idPrefix ?? this.sessionId}:${seq}`,
      sessionId: this.sessionId,
      seq,
      agent: this.options.agent,
      ...event,
      logRef: { file: this.options.logFile, line },
    } as AgentEvent;
    this.batch.push(full);
    if (this.options.keep !== false) this.events.push(full);
    if (this.session.startedAt === undefined || full.ts < this.session.startedAt) this.session.startedAt = full.ts;
    if (this.session.lastEventAt === undefined || full.ts > this.session.lastEventAt)
      this.session.lastEventAt = full.ts;
    return full;
  }

  private editEvent(patch: FilePatch, ts: number, line: number, cwd?: string, by?: string): AgentEvent | undefined {
    const at = this.within(patch.path, cwd);
    const file = at?.file;
    // Outside the repo: kept as that, its path only (the problems read it), never a repo file.
    if (file === undefined) {
      const raw = posix(patch.path.trim());
      if (!raw) return undefined;
      const base = posix(cwd ?? this.session.cwd ?? this.roots()[0] ?? '/');
      return this.emit(
        { ts, kind: 'edit', outside: normalizePath(isAbsolute(raw) ? raw : `${base}/${raw}`), op: patch.op, hunks: [] },
        line,
      );
    }
    const to = patch.op === 'rename' && patch.to ? this.relative(patch.to, cwd) : undefined;
    if (patch.op === 'rename' && patch.to && to === undefined) return undefined;
    return this.emit(
      {
        ts,
        kind: 'edit',
        file: to ?? file,
        ...(at ? checkoutOf(at) : {}),
        ...(to ? { from: file } : {}),
        op: patch.op,
        hunks: capHunks(patch.hunks),
        ...(patch.approx ? { approx: true } : {}),
        ...(by ? { by } : {}),
      },
      line,
    );
  }

  private finishRun(event: AgentEvent, exit: number | undefined, output: string | undefined) {
    if (exit !== undefined) event.exit = exit;
    if (output) event.outputTail = tail(output, CAPS.outputChars);
  }

  /** Feeds records in log order; returns the events added and the earlier ones that changed. */
  push(records: ParsedRecord[]): { added: AgentEvent[]; updated: AgentEvent[] } {
    this.batch = [];
    const updated = new Set<AgentEvent>();
    for (const record of records) {
      switch (record.t) {
        case 'meta':
          if (record.sessionId && !this.session.sessionId) this.session.sessionId = record.sessionId;
          if (record.cwd) this.session.cwd ??= record.cwd;
          if (record.branch) this.session.branch = record.branch;
          if (record.title) {
            const title = isTransportPrompt(record.title) ? requestOf(record.title) : record.title;
            if (title) this.session.title = title;
          }
          break;
        case 'prompt': {
          // Yamori's chat panel sends its instructions and the conversation so far, with the
          // person's question at the end: only the question is what they asked.
          const text = isTransportPrompt(record.text) ? requestOf(record.text) : record.text;
          if (text?.trim())
            this.emit({ ts: record.ts, kind: 'prompt', text: head(text.trim(), CAPS.promptChars) }, record.line);
          break;
        }
        case 'text': {
          const flags = claimFlags(record.text);
          this.emit(
            {
              ts: record.ts,
              kind: 'claim',
              text: head(record.text.trim(), CAPS.claimChars),
              ...(flags.length ? { flags } : {}),
            },
            record.line,
          );
          break;
        }
        case 'read': {
          const file = record.path ? this.relative(record.path, record.cwd) : undefined;
          if (file === undefined && !record.query) break;
          this.emit(
            {
              ts: record.ts,
              kind: 'read',
              ...(file !== undefined ? { file } : {}),
              ...(record.query ? { query: record.query } : {}),
            },
            record.line,
          );
          break;
        }
        case 'run': {
          const event = this.emit(
            { ts: record.ts, kind: 'run', cmd: head(record.cmd, CAPS.cmdChars), isTest: isTestCommand(record.cmd) },
            record.line,
          );
          if (record.done) {
            this.finishRun(event, record.exit, record.output);
            // Codex writes files with shell heredocs; Claude Code reports those itself.
            if (this.options.agent === 'codex' && record.exit === 0)
              for (const patch of heredocWrites(record.cmd))
                this.editEvent(patch, record.ts, record.line, record.cwd, event.id);
          } else if (record.callId) {
            this.runs.set(record.callId, event);
            // Grok and Antigravity write files with shell heredocs too, and report them nowhere
            // else: the command's whole text waits for its result.
            if (HEREDOC_LATER.has(this.options.agent) && record.cmd.includes('<<'))
              this.heredocs.set(record.callId, { cmd: record.cmd, cwd: record.cwd });
          }
          break;
        }
        case 'edit':
          if (record.confirmed) this.editEvent(record.patch, record.ts, record.line, record.cwd);
          else if (record.callId) {
            const list = this.edits.get(record.callId) ?? [];
            list.push({ record });
            this.edits.set(record.callId, list);
          }
          break;
        case 'result': {
          const run = this.runs.get(record.callId);
          if (run) {
            this.runs.delete(record.callId);
            this.finishRun(run, record.exit, record.output);
            if (!this.batch.includes(run)) updated.add(run);
          }
          const pending = this.edits.get(record.callId);
          if (pending) {
            this.edits.delete(record.callId);
            // An edit counts once its tool reports success, with the exact hunks if given.
            if (record.ok)
              for (const { record: call } of pending) {
                const exact = record.patches?.find(
                  (patch) => this.relative(patch.path, record.cwd) === this.relative(call.patch.path, call.cwd),
                );
                this.editEvent(exact ?? call.patch, call.ts, call.line, call.cwd);
              }
          }
          // Files a shell command changed happened during that command, before it ended.
          for (const patch of record.alsoChanged ?? [])
            this.editEvent(patch, run?.ts ?? record.ts, run?.logRef.line ?? record.line, record.cwd, run?.id);
          const heredoc = this.heredocs.get(record.callId);
          if (heredoc) {
            this.heredocs.delete(record.callId);
            if (record.ok && (record.exit === undefined || record.exit === 0))
              for (const patch of heredocWrites(heredoc.cmd))
                this.editEvent(
                  patch,
                  run?.ts ?? record.ts,
                  run?.logRef.line ?? record.line,
                  heredoc.cwd ?? record.cwd,
                  run?.id,
                );
          }
          break;
        }
        case 'end':
          this.session.lastEndAt = record.ts;
          this.emit({ ts: record.ts, kind: 'note', text: 'turn complete' }, record.line);
          break;
      }
    }
    const added = this.batch;
    this.batch = [];
    return { added, updated: [...updated] };
  }

  /** Calls still waiting for a result (a run shows as pending, not failed). */
  pending(): { runs: number; edits: number } {
    return { runs: this.runs.size, edits: [...this.edits.values()].reduce((sum, list) => sum + list.length, 0) };
  }
}

/** Whether a session should say "Some of this session could not be read". */
export function isPartial(ctx: ParseContext): boolean {
  if (ctx.missing > 0) return true;
  return ctx.total > 0 && (ctx.unknown + ctx.invalid) / ctx.total > PARTIAL_SHARE;
}

/** The complete lines of a text and the trailing partial line the writer has not finished. */
export function completeLines(text: string): { lines: string[]; rest: string } {
  const end = text.lastIndexOf('\n');
  if (end < 0) return { lines: [], rest: text };
  return { lines: text.slice(0, end).split('\n'), rest: text.slice(end + 1) };
}

export interface ParsedLog {
  events: AgentEvent[];
  session: SessionInfo;
  ctx: ParseContext;
  partial: boolean;
  pending: { runs: number; edits: number };
  // A final line without a newline: left for the next read.
  rest: string;
}

/** Parses a whole log (or a prefix of one): the one-shot form of what the tailer does. */
export function parseLog(text: string, options: NormalizeOptions): ParsedLog {
  const parser = PARSERS[options.agent];
  const ctx = parseContext();
  const normalizer = new Normalizer(options);
  const { lines, rest } = completeLines(text);
  for (const line of lines) normalizer.push(parser.parseLine(line, ctx));
  return {
    events: normalizer.events,
    session: normalizer.session,
    ctx,
    partial: isPartial(ctx),
    pending: normalizer.pending(),
    rest,
  };
}

/** Session id, cwd, branch and start time from a log's first lines (no events). */
export function sessionHeader(agent: Exclude<Agent, 'cursor'>, lines: string[]): SessionInfo {
  return headerOf(PARSERS[agent].parseLine, lines);
}
