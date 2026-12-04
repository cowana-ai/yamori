// The local agent loop (local agent spec §4): no framework, a prefilled first turn, at
// most a few read-only tools called in-process, every call checked against its schema,
// results cut to about 2k tokens, at most maxSteps tool rounds, then one JSON answer
// that Yamori's own code checks and persists. One attempt per call; the queue decides
// how many attempts an item gets (watch/queue.ts).

import { checkJson, extractJson, type Schema } from './json-check.ts';
import { type ChatMessage, type ChatReply, ModelError, type ToolCall, type ToolSpec } from './ollama.ts';

// The only tools the local agent may ever be offered: reads. save_pseudocode and every
// other write tool are absent, and refused if named.
export const READ_ONLY_TOOLS = ['read_source', 'find_symbol', 'file_info', 'get_pseudocode', 'tests_for'] as const;
export type ReadOnlyTool = (typeof READ_ONLY_TOOLS)[number];
export const MAX_TOOL_CHARS = 8000; // about 2k tokens

export interface AgentTool {
  spec: ToolSpec;
  run(args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }>;
}
export interface AgentTask<T = unknown> {
  system: string;
  user: string;
  schema: Schema;
  // Yamori's own check after the schema: returns the value to persist, or throws
  // AttemptFailure (a failed attempt). Drops what it can (uncited lines) without failing.
  accept?: (value: unknown) => T;
  temperature: number;
}
export type Chat = (request: {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  schema?: Schema;
  temperature: number;
  signal: AbortSignal;
  timeout: number;
}) => Promise<ChatReply>;
export type StepEvent =
  | { kind: 'thinking' }
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'answer' };

export type FailureKind = 'json' | 'schema' | 'steps' | 'timeout' | 'tool' | 'server' | 'no-tools' | 'patch' | 'empty';
export class AttemptFailure extends Error {
  readonly kind: FailureKind;
  constructor(kind: FailureKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export const SYSTEM_RULES = [
  'You are a read-only helper inside Yamori, on the user’s own machine.',
  'You never write source, tests or files. You only answer with JSON.',
  'Cite real line ranges you have seen. Never invent a line link: leave it null instead.',
  'If you are not sure, say "likely" rather than guessing.',
  'Open another file only when a call is still unclear; the context you need is usually given.',
  'End with exactly one JSON object that matches the schema, and nothing else.',
].join(' ');

export function assertReadOnly(tools: { spec: ToolSpec }[]): void {
  for (const tool of tools)
    if (!(READ_ONLY_TOOLS as readonly string[]).includes(tool.spec.name))
      throw new Error(`The local agent may not be given ${tool.spec.name}: it only reads.`);
  if (tools.length > 5) throw new Error('The local agent is offered at most 5 tools.');
}

const truncate = (text: string) =>
  text.length <= MAX_TOOL_CHARS ? text : `${text.slice(0, MAX_TOOL_CHARS)}\n… (cut; ask for a smaller line range)`;

function answer<T>(task: AgentTask<T>, content: string): T {
  let value: unknown;
  try {
    value = extractJson(content);
  } catch {
    throw new AttemptFailure(content.trim() ? 'json' : 'empty', 'The answer was not JSON.');
  }
  const problem = checkJson(task.schema, value);
  if (problem) throw new AttemptFailure('schema', problem);
  return task.accept ? task.accept(value) : (value as T);
}

const asFailure = (error: unknown, timedOut: boolean): AttemptFailure => {
  if (error instanceof AttemptFailure) return error;
  if (timedOut) return new AttemptFailure('timeout', 'The attempt timed out.');
  if (error instanceof ModelError)
    return new AttemptFailure(
      error.kind === 'no-tools'
        ? 'no-tools'
        : error.kind === 'timeout'
          ? 'timeout'
          : error.kind === 'empty'
            ? 'empty'
            : 'server',
      error.message,
    );
  return new AttemptFailure('server', String((error as Error)?.message ?? error));
};

// One attempt of the tool loop.
export async function runLocalAgent<T>({
  task,
  tools,
  chat,
  maxSteps = 8,
  signal,
  timeoutMs = 60_000,
  onStep,
}: {
  task: AgentTask<T>;
  tools: AgentTool[];
  chat: Chat;
  maxSteps?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStep?: (event: StepEvent) => void;
}): Promise<{ value: T; steps: number }> {
  assertReadOnly(tools);
  const deadline = AbortSignal.timeout(timeoutMs);
  const attemptSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const offered = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const specs = tools.map((tool) => tool.spec);
  const messages: ChatMessage[] = [
    { role: 'system', content: `${SYSTEM_RULES}\n\n${task.system}` },
    { role: 'user', content: task.user },
  ];
  // A bad call gets a short error and one retry of that call; a second bad call fails the attempt.
  const badCalls = new Map<string, number>();
  try {
    for (let step = 0; step < maxSteps; step++) {
      onStep?.({ kind: 'thinking' });
      const reply = await chat({
        messages,
        tools: specs,
        schema: task.schema,
        temperature: task.temperature,
        signal: attemptSignal,
        timeout: Math.max(1000, timeoutMs),
      });
      if (!reply.toolCalls.length) {
        onStep?.({ kind: 'answer' });
        return { value: answer(task, reply.content), steps: step };
      }
      messages.push({ role: 'assistant', content: reply.content, tool_calls: reply.toolCalls });
      for (const call of reply.toolCalls) messages.push(await runCall(call, offered, badCalls, onStep));
    }
    throw new AttemptFailure('steps', `No answer within ${maxSteps} steps.`);
  } catch (error) {
    throw asFailure(error, deadline.aborted && !signal?.aborted);
  }
}

async function runCall(
  call: ToolCall,
  offered: Map<string, AgentTool>,
  badCalls: Map<string, number>,
  onStep?: (event: StepEvent) => void,
): Promise<ChatMessage> {
  const reply = (content: string): ChatMessage => ({ role: 'tool', tool_call_id: call.id, name: call.name, content });
  const tool = offered.get(call.name);
  const problem = !tool
    ? `${call.name || 'That tool'} is not available. Use one of: ${[...offered.keys()].join(', ')}.`
    : call.raw !== undefined
      ? 'The arguments were not valid JSON.'
      : checkJson(tool.spec.parameters, call.arguments, 'arguments');
  if (problem) {
    const count = (badCalls.get(call.name) ?? 0) + 1;
    badCalls.set(call.name, count);
    if (count > 1) throw new AttemptFailure('tool', `A second bad call to ${call.name}: ${problem}`);
    return reply(`Error: ${problem} Fix the call and try once more.`);
  }
  onStep?.({ kind: 'tool', name: call.name, args: call.arguments });
  const result = await (tool as AgentTool).run(call.arguments);
  return reply(truncate(result.isError ? `Error: ${result.text}` : result.text));
}

// The single-prompt fallback: the same prefilled context in one message, the schema as
// the reply format, no tools.
export async function runSinglePrompt<T>({
  task,
  chat,
  signal,
  timeoutMs = 15_000,
  onStep,
}: {
  task: AgentTask<T>;
  chat: Chat;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStep?: (event: StepEvent) => void;
}): Promise<{ value: T; steps: number }> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const attemptSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    onStep?.({ kind: 'thinking' });
    const reply = await chat({
      messages: [{ role: 'user', content: `${SYSTEM_RULES}\n\n${task.system}\n\n${task.user}` }],
      schema: task.schema,
      temperature: task.temperature,
      signal: attemptSignal,
      timeout: Math.max(1000, timeoutMs),
    });
    onStep?.({ kind: 'answer' });
    return { value: answer(task, reply.content), steps: 0 };
  } catch (error) {
    throw asFailure(error, deadline.aborted && !signal?.aborted);
  }
}
