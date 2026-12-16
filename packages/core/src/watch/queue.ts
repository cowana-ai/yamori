// The local agent's queue (local agent spec §4, §4.1, §6). One item at a time, in the
// whole process. Each item gets at most 3 attempts: the tool loop for attempts 1 and 2
// and the single-prompt fallback for the 3rd (all 3 single-prompt when the model has
// no tools). A valid result, however modest, is persisted and ends the item; 3 failures
// mark it "skipped by local agent" in the skip log, with no nudge and no error, and the
// next item starts. A closed gate defers the queue; lite never runs an item.
//
// Activity: plain-words snapshots for the UI (never persisted): the status word, the
// item being worked on, the last steps, queue progress and the attempt.
import path from 'node:path';
import {
  type AgentTask,
  AttemptFailure,
  type Chat,
  type ReadOnlyTool,
  runLocalAgent,
  runSinglePrompt,
  type StepEvent,
} from '../ai/local-agent.ts';
import type { ChatMessage, ToolSpec } from '../ai/ollama.ts';
import { chatOllama, chatOpenAI, requestOllama } from '../ai/ollama.ts';
import type { GateResult } from './gates.ts';
import { BUNDLED_CONTEXT, type Runtime } from './runtime.ts';
import type { Acquired } from './service.ts';
import type { WatchStore } from './store.ts';
import type { ToolHost } from './tools.ts';

export const MAX_ATTEMPTS = 3;
// step: a map step's drafted text, worded by the local model (step-text.ts); place: which
// stage such a step belongs in (place-step.ts).
export type ItemKind =
  | 'patch'
  | 'draft'
  | 'step'
  | 'place'
  | 'improve'
  | 'mst'
  | 'check'
  | 'survivors'
  | 'connection'
  | 'settle'
  | 'enrich';
// The status words (§6): words only, hidden when quiet.
export type ActivityWord = 'Thinking' | 'Reading' | 'Drafting' | 'Checking' | 'Giving up';

export interface WorkItem<T = unknown> {
  // Same key: the same item, queued once.
  key: string;
  kind: ItemKind;
  // What the strip names: "billing · retry()".
  where: string;
  target: string;
  file: string;
  line?: number;
  end?: number;
  // The bin itself, when the item is about a stage (a note) rather than lines of a file.
  place?: { part: string; stage: string };
  // Live lines: "Drafting card for retry()", "Skipped drafting retry()".
  doing: string;
  skipped: string;
  tools: readonly ReadOnlyTool[];
  // Built when the item starts (prefill reads current code then).
  task(): Promise<AgentTask<T>> | AgentTask<T>;
  // Yamori's own code persists the valid result; returns a live line to show, if any.
  persist(value: T): Promise<string | undefined> | string | undefined;
}

export interface Activity {
  state: 'working' | 'done' | 'skipped' | 'quiet';
  word?: ActivityWord;
  kind?: ItemKind;
  where?: string;
  target?: string;
  file?: string;
  line?: number;
  end?: number;
  place?: { part: string; stage: string };
  // The last steps, oldest first (the UI shows 3 and folds the rest under "earlier steps").
  steps: string[];
  index?: number;
  total?: number;
  attempt?: number;
}

const base = (file: string) => path.posix.basename(file.replace(/\\/g, '/'));
const lines = (start: unknown, end: unknown) =>
  Number.isInteger(start) ? ` L${start}${Number.isInteger(end) && end !== start ? `–${end}` : ''}` : '';

// A tool call in plain words, as it happens.
export function stepWords(name: string, args: Record<string, unknown>): string {
  const file = typeof args.path === 'string' ? base(args.path) : '';
  const symbol = typeof args.symbol === 'string' ? args.symbol : typeof args.name === 'string' ? args.name : '';
  switch (name) {
    case 'read_source':
      return symbol ? `Reading ${symbol}() in ${file}` : `Reading ${file}${lines(args.start_line, args.end_line)}`;
    case 'find_symbol':
      return `Checking who calls ${symbol || 'it'}()`;
    case 'get_pseudocode':
      return symbol ? `Reading the card for ${symbol}()` : `Reading the cards in ${file}`;
    case 'tests_for':
      return `Looking for tests of ${file}${lines(args.line, undefined)}`;
    case 'file_info':
      return `Looking over ${file}`;
    default:
      return `Reading ${name}`;
  }
}

const answerWord = (kind: ItemKind): ActivityWord =>
  kind === 'check' || kind === 'survivors' || kind === 'place' || kind === 'settle' ? 'Checking' : 'Drafting';

// The chat function for a runtime: Ollama's /api/chat, or OpenAI-compatible /v1.
export function chatFor(runtime: Runtime, url: string): Chat {
  if (runtime.kind === 'ollama')
    return (request) =>
      chatOllama({
        base: url,
        model: runtime.model as string,
        ...(runtime.catalog?.template?.enable_thinking === false ? { think: false } : {}),
        messages: request.messages,
        ...(request.tools?.length ? { tools: request.tools } : {}),
        ...(request.schema ? { schema: request.schema } : {}),
        temperature: request.temperature,
        signal: request.signal,
        timeout: request.timeout,
      });
  return (request) =>
    chatOpenAI({
      base: url,
      ...(runtime.model ? { model: runtime.model } : {}),
      messages: request.messages,
      ...(request.tools?.length ? { tools: request.tools as ToolSpec[] } : {}),
      ...(request.schema ? { schema: request.schema } : {}),
      temperature: request.temperature,
      signal: request.signal,
      timeout: request.timeout,
      ...(runtime.catalog?.template ? { template: runtime.catalog.template } : {}),
    });
}

// The single-prompt fallback chat: requestOllama for Ollama (its own path, as in 0.26),
// the same server without tools otherwise.
export function fallbackFor(runtime: Runtime, url: string, chat: Chat): Chat {
  if (runtime.kind !== 'ollama') return chat;
  return async (request) => {
    const prompt = request.messages.map((message: ChatMessage) => message.content).join('\n\n');
    const reply = await requestOllama({
      prompt,
      ...(request.schema ? { schema: request.schema } : {}),
      model: runtime.model as string,
      ...(runtime.catalog?.template?.enable_thinking === false ? { think: false } : {}),
      signal: request.signal,
      temperature: request.temperature,
      timeout: request.timeout,
      base: url,
    });
    return { content: reply.content, toolCalls: [] };
  };
}

// One agent at a time in this process, whatever the number of projects.
let lock: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
  const run = lock.then(work, work);
  lock = run.catch(() => undefined);
  return run;
};

export interface QueueDeps {
  acquire(): Promise<Acquired>;
  store: Pick<WatchStore, 'skip'>;
  tools: ToolHost;
  // Built per runtime; tests script it.
  chat?: (runtime: Runtime, url: string) => Chat;
  maxSteps?: number;
  loopTimeoutMs?: number;
  fallbackTimeoutMs?: number;
  // When a closed gate defers the queue, how long until it looks again.
  retryMs?: number;
  onActivity?: (activity: Activity) => void;
  onDeferred?: (item: WorkItem, gate: GateResult) => void;
  log?: (message: string) => void;
}

export class AgentQueue {
  private items: WorkItem[] = [];
  private running = false;
  private current?: WorkItem;
  private waiters: (() => void)[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private abort = new AbortController();
  private done = 0;
  private deps: QueueDeps;
  // Whether the runtime calls tools; a refusal turns every later attempt into the fallback.
  private toolsOk = new WeakMap<Runtime, boolean>();
  constructor(deps: QueueDeps) {
    this.deps = deps;
  }
  get size(): number {
    return this.items.length + (this.current ? 1 : 0);
  }
  // Resolves once nothing is queued or running (or the queue waits on a gate).
  idle(): Promise<void> {
    if (!this.running && (!this.items.length || this.timer)) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  enqueue<T>(item: WorkItem<T>): boolean {
    if (this.stopped || this.items.some((queued) => queued.key === item.key)) return false;
    this.items.push(item as WorkItem);
    // Waiting on a closed gate: the new item joins the wait, and the gate is looked at again
    // when the retry comes (not once per new item).
    if (!this.timer) queueMicrotask(() => void this.pump());
    return true;
  }
  has(key: string): boolean {
    return this.items.some((item) => item.key === key);
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.abort.abort();
    this.items = [];
  }
  // Runs items until the queue is empty, a gate closes, or the runtime is lite.
  async pump(): Promise<void> {
    if (this.running || this.stopped || !this.items.length) return;
    this.running = true;
    try {
      while (this.items.length && !this.stopped) {
        const acquired = await this.deps.acquire();
        if (this.stopped || !acquired) break;
        if (acquired.kind === 'lite') {
          // Lite does no model work: such items are dropped, quietly.
          this.items = [];
          break;
        }
        if (acquired.kind === 'deferred') {
          const waiting = this.items[0];
          if (waiting) this.deps.onDeferred?.(waiting, acquired.gate);
          this.deps.log?.(`local agent waits: ${acquired.gate.detail}`);
          // One retry at a time: a pump while one waits replaces it (before, the old one kept
          // running, and each item queued during a wait added a retry that never stopped).
          clearTimeout(this.timer);
          this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.pump();
          }, this.deps.retryMs ?? 60_000);
          this.timer.unref?.();
          break;
        }
        const item = this.items.shift() as WorkItem;
        this.current = item;
        try {
          await oneAtATime(() => this.run(item, acquired.runtime, acquired.url));
        } finally {
          this.current = undefined;
        }
        this.done++;
      }
    } finally {
      this.running = false;
      if (!this.items.length) this.done = 0;
      for (const resolve of this.waiters.splice(0)) resolve();
    }
  }

  private async run(item: WorkItem, runtime: Runtime, url: string): Promise<'done' | 'skipped'> {
    const chat = (this.deps.chat ?? ((rt, u) => chatFor(rt, u)))(runtime, url);
    const fallback = this.deps.chat ? chat : fallbackFor(runtime, url, chat);
    const activity: Activity = {
      state: 'working',
      word: 'Thinking',
      kind: item.kind,
      where: item.where,
      target: item.target,
      file: item.file,
      ...(item.line ? { line: item.line } : {}),
      ...(item.end ? { end: item.end } : {}),
      ...(item.place ? { place: item.place } : {}),
      steps: [],
      index: this.done + 1,
      total: this.done + 1 + this.items.length,
      attempt: 1,
    };
    const emit = () => this.deps.onActivity?.({ ...activity, steps: activity.steps.slice(-8) });
    const step = (text: string) => {
      if (activity.steps.at(-1) !== text) activity.steps.push(text);
    };
    const onStep = (event: StepEvent) => {
      if (event.kind === 'thinking') activity.word = 'Thinking';
      else if (event.kind === 'tool') {
        activity.word = 'Reading';
        step(stepWords(event.name, event.args));
      } else {
        activity.word = answerWord(item.kind);
        step(item.doing);
      }
      emit();
    };
    emit();
    let loopFailures = 0;
    let last: AttemptFailure | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (this.stopped) return 'skipped';
      activity.attempt = attempt;
      if (attempt > 1) {
        step(`Try ${attempt} of ${MAX_ATTEMPTS}`);
        emit();
      }
      const single = this.toolsOk.get(runtime) === false || runtime.tools === false || loopFailures >= 2;
      try {
        const task = await item.task();
        const { value } = single
          ? await runSinglePrompt({
              task,
              chat: fallback,
              signal: this.abort.signal,
              ...(this.deps.fallbackTimeoutMs ? { timeoutMs: this.deps.fallbackTimeoutMs } : {}),
              onStep,
            })
          : await runLocalAgent({
              task,
              tools: this.deps.tools.tools(item.tools),
              chat,
              maxSteps: this.deps.maxSteps ?? 8,
              // Yamori's own server has a known context; another server says when it is full.
              ...(runtime.kind === 'bundled' ? { contextTokens: BUNDLED_CONTEXT } : {}),
              signal: this.abort.signal,
              ...(this.deps.loopTimeoutMs ? { timeoutMs: this.deps.loopTimeoutMs } : {}),
              onStep,
            });
        const said = await item.persist(value);
        if (said) step(said);
        activity.state = 'done';
        emit();
        return 'done';
      } catch (error) {
        last =
          error instanceof AttemptFailure
            ? error
            : new AttemptFailure('server', String((error as Error)?.message ?? error));
        if (last.kind === 'no-tools') this.toolsOk.set(runtime, false);
        else if (!single) loopFailures++;
        this.deps.log?.(`local agent: ${item.key} attempt ${attempt} failed (${last.kind}): ${last.message}`);
      }
    }
    this.deps.store.skip({ kind: item.kind, target: item.key, attempts: MAX_ATTEMPTS, error: last?.kind ?? 'unknown' });
    activity.state = 'skipped';
    activity.word = 'Giving up';
    step(item.skipped);
    emit();
    return 'skipped';
  }
}
