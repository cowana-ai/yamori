// When Yamori history takes snapshots, from the log tailer (agent hooks come later): a
// "before" snapshot the first time a session is seen live, then one after edits and at
// each turn end, debounced to 2 s. A new user prompt ends the turn at once. Backfilled log
// lines (read when watching began) are in the past and never trigger a snapshot; nor do
// lines older than STALE_MS read live (an old log copied in): the tree now is not theirs.
import type { AgentEvent } from '../agentwatch/types.ts';
import type { History, Snapshot, SnapshotInput } from './capture.ts';

export const DEBOUNCE_MS = 2000;
export const STALE_MS = 15 * 60_000;

export interface ObservedBatch {
  sessionId: string;
  agent: string;
  logPath: string;
  events: AgentEvent[];
  backfill: boolean;
}

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  input: SnapshotInput;
}

// A turn's snapshot is due after an edit, a command, or the agent's words.
const MOVES = new Set<AgentEvent['kind']>(['edit', 'run', 'claim', 'note']);

export class HistoryObserver {
  private readonly history: Pick<History, 'snapshot'>;
  private readonly debounceMs: number;
  private readonly log: (message: string) => void;
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  // Per session: the last log line a snapshot covered, and the prompt being answered.
  private readonly lines = new Map<string, number>();
  private readonly prompts = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  private readonly now: () => number;

  constructor(
    history: Pick<History, 'snapshot'>,
    options: { debounceMs?: number; log?: (message: string) => void; now?: () => number } = {},
  ) {
    this.history = history;
    this.debounceMs = options.debounceMs ?? DEBOUNCE_MS;
    this.log = options.log ?? (() => {});
    this.now = options.now ?? Date.now;
  }

  observe(batch: ObservedBatch): void {
    if (this.stopped || batch.backfill || !batch.events.length) return;
    if (batch.events.every((event) => event.ts < this.now() - STALE_MS)) return;
    // A helper's events belong to its parent session: one tree, one namespace.
    const session = batch.sessionId.split('~')[0] as string;
    const lines = batch.events.map((event) => event.logRef.line);
    const first = Math.min(...lines);
    const last = Math.max(...lines);
    if (!this.seen.has(session)) {
      this.seen.add(session);
      this.take({ agent: batch.agent, session, turn: 0, log: { path: batch.logPath, from: first, to: first } });
      this.lines.set(session, first);
    }
    for (const event of batch.events) {
      if (event.kind !== 'prompt') continue;
      // A new request: the turn before it ends now.
      this.flush(session);
      this.prompts.set(session, event.id);
    }
    if (!batch.events.some((event) => MOVES.has(event.kind))) return;
    const from = (this.lines.get(session) ?? first) + 1;
    const prompt = this.prompts.get(session);
    const input: SnapshotInput = {
      agent: batch.agent,
      session,
      ...(prompt ? { prompt } : {}),
      log: { path: batch.logPath, from: Math.min(from, last), to: last },
    };
    const was = this.pending.get(session);
    if (was) {
      clearTimeout(was.timer);
      input.log = { path: batch.logPath, from: was.input.log?.from ?? Math.min(from, last), to: last };
    }
    const timer = setTimeout(() => this.flush(session), this.debounceMs);
    timer.unref?.();
    this.pending.set(session, { timer, input });
  }

  /** Takes a session's pending snapshot now. */
  flush(session: string): void {
    const pending = this.pending.get(session);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(session);
    this.lines.set(session, pending.input.log?.to ?? this.lines.get(session) ?? 0);
    this.take(pending.input);
  }

  // Snapshots run one after another; a failure is logged and never stops the tailer.
  private take(input: SnapshotInput): void {
    this.queue = this.queue
      .then(() => this.history.snapshot(input))
      .then(
        (snapshot: Snapshot) => this.log(`history: ${snapshot.ref} ${snapshot.tree.slice(0, 8)}`),
        (error: Error) => this.log(`history: ${error.message}`),
      );
  }

  /** Takes every pending snapshot and waits for them. */
  async settle(): Promise<void> {
    for (const session of [...this.pending.keys()]) this.flush(session);
    await this.queue;
  }

  /** Takes the pending snapshots (the turn in progress is not lost), then stops. */
  stop(): void {
    for (const session of [...this.pending.keys()]) this.flush(session);
    this.stopped = true;
  }
}
