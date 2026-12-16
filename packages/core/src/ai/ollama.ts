// Yamori's local model client. requestOllama / chatOllama / selectOllamaModel are the
// 0.26.17 extension's src/ai/ollama.js, ported; the local agent (local agent spec §4)
// adds tools, and chatLocal() also speaks the OpenAI-compatible /v1/chat/completions of
// llama-server (started with --jinja so tool calls come back parsed, never from text).
// Only servers on this machine are called.

// biome-ignore lint/suspicious/noExplicitAny: replies are untyped JSON, read field by field.
type Json = any;
type Fetch = typeof globalThis.fetch;

export const OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  // The raw text when the arguments were not valid JSON.
  raw?: string;
}
// Messages in the OpenAI shape; converted for Ollama.
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}
export interface ChatReply {
  content: string;
  toolCalls: ToolCall[];
  usage?: { input: number; output: number };
  model?: string;
}

function localClient(base: string, signal: AbortSignal | undefined, fetchLocal: Fetch) {
  return async function fetchJSON(path: string, timeout: number, payload?: unknown): Promise<Json> {
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response | undefined;
    try {
      response = await fetchLocal(base + path, {
        signal: requestSignal,
        redirect: 'error',
        ...(payload
          ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
          : {}),
      });
      if (response.ok) return await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      if (deadline.aborted) throw new ModelError('timeout', 'The local model timed out.');
      if (!response) throw new ModelError('server', 'The local model server is unavailable on this machine.');
      throw new ModelError('server', 'The local model server returned an unreadable response.');
    }
    const text = await response.text().catch(() => '');
    const why = serverReason(text);
    throw new ModelError(
      response.status === 400 && CONTEXT_FULL.test(text)
        ? 'context'
        : response.status === 400 && /tool/i.test(text)
          ? 'no-tools'
          : 'server',
      `The local model server could not complete the request (HTTP ${response.status}${why ? `: ${why}` : ''}).`,
    );
  };
}

// llama-server: "exceed_context_size_error … exceeds the available context size"; others say
// "context length" or "too many tokens".
const CONTEXT_FULL = /exceed_context_size|context size|context length|context window|too many tokens/i;

// The server's own words for a failed request, short: {"error":{"message":…}}, {"error":…} or text.
export function serverReason(text: string): string {
  let reason = text;
  try {
    const body = JSON.parse(text);
    const error = body?.error ?? body;
    reason = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : text;
  } catch {}
  reason = reason.replace(/\s+/g, ' ').trim();
  return reason.length > 200 ? `${reason.slice(0, 199)}…` : reason;
}

export class ModelError extends Error {
  // context: the request did not fit the server's context.
  readonly kind: 'timeout' | 'server' | 'no-tools' | 'empty' | 'context';
  constructor(kind: ModelError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

async function localModel(preferred: string, fetchJSON: ReturnType<typeof localClient>): Promise<string> {
  const { models } = await fetchJSON('/api/tags', 4000);
  const localModels = (Array.isArray(models) ? models : [])
    .filter((item: Json) => item && !item.remote_host && !item.remote_model)
    .map((item: Json) => item.model || item.name)
    .filter(
      (name: unknown): name is string =>
        typeof name === 'string' &&
        !!name &&
        !/[:-]cloud$/i.test(name) &&
        !/(?:^|[/:_-])embed(?:ding)?(?:[/:_-]|$)/i.test(name),
    );
  const wanted = preferred.trim();
  const candidates = wanted
    ? localModels.filter(
        (name: string) =>
          name === wanted || (name === `${wanted}:latest` && !(wanted.split('/').at(-1) ?? '').includes(':')),
      )
    : localModels;
  for (const name of candidates) {
    const details = await fetchJSON('/api/show', 10000, { model: name });
    if (
      details.remote_host ||
      details.remote_model ||
      (Array.isArray(details.capabilities) && !details.capabilities.includes('completion'))
    )
      continue;
    return name;
  }
  throw new ModelError(
    'server',
    wanted
      ? `Ollama has no local chat model named ${wanted}.`
      : 'Ollama has no suitable local model. Download a chat or coding model in Ollama, then try again.',
  );
}

const ollamaTools = (tools: ToolSpec[]) => tools.map((tool) => ({ type: 'function', function: tool }));
function ollamaMessages(messages: ChatMessage[]) {
  return messages.map((message) =>
    message.role === 'assistant' && message.tool_calls?.length
      ? {
          role: 'assistant',
          content: message.content,
          tool_calls: message.tool_calls.map((call) => ({ function: { name: call.name, arguments: call.arguments } })),
        }
      : message.role === 'tool'
        ? { role: 'tool', content: message.content, ...(message.name ? { tool_name: message.name } : {}) }
        : { role: message.role, content: message.content },
  );
}

let callIds = 0;
function parseArgs(raw: unknown): { arguments: Record<string, unknown>; raw?: string } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { arguments: raw as Record<string, unknown> };
  if (typeof raw === 'string') {
    try {
      const value = JSON.parse(raw || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) return { arguments: value };
    } catch {
      /* Reported to the model as a bad call. */
    }
    return { arguments: {}, raw };
  }
  return { arguments: {} };
}

export async function chatOllama(
  {
    messages,
    schema,
    model,
    tools,
    temperature = 0,
    think,
    signal,
    timeout = 300000,
    base = OLLAMA_ENDPOINT,
  }: {
    messages: ChatMessage[];
    schema?: unknown;
    model: string;
    tools?: ToolSpec[];
    temperature?: number;
    think?: boolean;
    signal?: AbortSignal;
    timeout?: number;
    base?: string;
  },
  fetchJSON = localClient(base, signal, globalThis.fetch),
): Promise<ChatReply & { raw: string; actualModel: string }> {
  const reply = await fetchJSON('/api/chat', timeout, {
    model,
    messages: ollamaMessages(messages),
    ...(tools?.length ? { tools: ollamaTools(tools) } : {}),
    // A JSON format constrains every token, which would also forbid a tool call.
    ...(schema && !tools?.length ? { format: schema } : {}),
    stream: false,
    ...(think === undefined ? {} : { think }),
    options: { temperature },
  });
  const raw = typeof reply?.message?.content === 'string' ? reply.message.content : '';
  const toolCalls: ToolCall[] = (Array.isArray(reply?.message?.tool_calls) ? reply.message.tool_calls : []).map(
    (call: Json) => ({
      id: `call_${++callIds}`,
      name: String(call?.function?.name ?? ''),
      ...parseArgs(call?.function?.arguments),
    }),
  );
  if (!raw.trim() && !toolCalls.length) throw new ModelError('empty', 'The local model returned an empty answer.');
  const usage =
    Number.isFinite(reply.prompt_eval_count) || Number.isFinite(reply.eval_count)
      ? { input: reply.prompt_eval_count || 0, output: reply.eval_count || 0 }
      : undefined;
  return {
    raw,
    content: raw,
    toolCalls,
    actualModel: reply.model || model,
    model: reply.model || model,
    ...(usage ? { usage } : {}),
  };
}

// The single-prompt path: one user message, a JSON schema for the reply.
export async function requestOllama(
  {
    prompt,
    schema,
    model: preferred = '',
    signal,
    temperature = 0,
    think,
    timeout,
    base = OLLAMA_ENDPOINT,
  }: {
    prompt: string;
    schema?: unknown;
    model?: string;
    signal?: AbortSignal;
    temperature?: number;
    think?: boolean;
    timeout?: number;
    base?: string;
  },
  fetchLocal: Fetch = globalThis.fetch,
) {
  const fetchJSON = localClient(base, signal, fetchLocal);
  const model = await localModel(preferred, fetchJSON);
  return chatOllama(
    {
      messages: [{ role: 'user', content: prompt }],
      schema,
      model,
      temperature,
      ...(think === undefined ? {} : { think }),
      ...(timeout ? { timeout } : {}),
      ...(signal ? { signal } : {}),
      base,
    },
    fetchJSON,
  );
}

export async function selectOllamaModel(preferred = '', signal?: AbortSignal, base = OLLAMA_ENDPOINT): Promise<string> {
  return localModel(preferred, localClient(base, signal, globalThis.fetch));
}

// llama-server and other OpenAI-compatible servers on this machine.
export async function chatOpenAI(
  {
    base,
    messages,
    model,
    tools,
    schema,
    temperature = 0,
    signal,
    timeout = 300000,
    template,
  }: {
    base: string;
    messages: ChatMessage[];
    model?: string;
    tools?: ToolSpec[];
    schema?: unknown;
    temperature?: number;
    signal?: AbortSignal;
    timeout?: number;
    template?: Record<string, unknown>;
  },
  fetchLocal: Fetch = globalThis.fetch,
): Promise<ChatReply> {
  const fetchJSON = localClient(base, signal, fetchLocal);
  const reply = await fetchJSON('/v1/chat/completions', timeout, {
    ...(model ? { model } : {}),
    messages: messages.map((message) =>
      message.role === 'assistant' && message.tool_calls?.length
        ? {
            role: 'assistant',
            content: message.content || null,
            tool_calls: message.tool_calls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.raw ?? JSON.stringify(call.arguments) },
            })),
          }
        : message.role === 'tool'
          ? { role: 'tool', tool_call_id: message.tool_call_id, content: message.content }
          : { role: message.role, content: message.content },
    ),
    ...(tools?.length ? { tools: ollamaTools(tools), tool_choice: 'auto' } : {}),
    // Grammar and tools cannot be combined in llama.cpp; the schema applies when no tools are offered.
    ...(schema && !tools?.length
      ? { response_format: { type: 'json_schema', json_schema: { name: 'result', schema, strict: true } } }
      : {}),
    ...(template ? { chat_template_kwargs: template } : {}),
    temperature,
    stream: false,
  });
  const message = reply?.choices?.[0]?.message ?? {};
  const content = typeof message.content === 'string' ? message.content : '';
  const toolCalls: ToolCall[] = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((call: Json) => ({
    id: String(call?.id || `call_${++callIds}`),
    name: String(call?.function?.name ?? ''),
    ...parseArgs(call?.function?.arguments),
  }));
  if (!content.trim() && !toolCalls.length) throw new ModelError('empty', 'The local model returned an empty answer.');
  const usage = reply?.usage
    ? { input: Number(reply.usage.prompt_tokens) || 0, output: Number(reply.usage.completion_tokens) || 0 }
    : undefined;
  return { content, toolCalls, ...(usage ? { usage } : {}), ...(reply?.model ? { model: reply.model } : {}) };
}
