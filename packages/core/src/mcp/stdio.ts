// biome-ignore-all lint/suspicious/noExplicitAny: JSON-RPC params and results are whatever the peer sent.
// The MCP server's wire: JSON-RPC 2.0 over stdio, one message per line (MCP
// "stdio" transport). Yamori serves tools only, so it needs initialize, ping,
// tools/list and tools/call, plus one request of its own to the client (roots/list).
// Written out here instead of loading the SDK's server, which alone doubled the
// server's start-up time and added ~30 MB to every agent session's process. The
// contract tests drive it with the SDK's own client.
import type { Readable, Writable } from 'node:stream';
import type { ToolResult } from './errors.ts';

// Newest first; a client asking for one of these gets it, any other gets the newest.
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];

export interface ListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: unknown;
}
type Id = string | number;
interface Message {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string; data?: unknown };
}
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const INTERNAL_ERROR = -32603;

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export class StdioServer {
  readonly info: { name: string; title?: string; version: string };
  readonly instructions: string | undefined;
  tools: ListedTool[] = [];
  private readonly handlers = new Map<string, (args: unknown) => Promise<ToolResult>>();
  private clientInfo: { name?: string; version?: string } | undefined;
  private clientCapabilities: Record<string, any> | undefined;
  private output: Writable | undefined;
  private nextId = 1;
  private readonly pending = new Map<Id, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private buffer = '';
  private readonly closers: (() => void | Promise<void>)[] = [];
  private readonly initializedHandlers: (() => void)[] = [];

  constructor(info: { name: string; title?: string; version: string }, options: { instructions?: string } = {}) {
    this.info = info;
    this.instructions = options.instructions;
  }

  registerTool(name: string, handler: (args: unknown) => Promise<ToolResult>): void {
    this.handlers.set(name, handler);
  }
  getClientVersion(): { name?: string; version?: string } | undefined {
    return this.clientInfo;
  }
  getClientCapabilities(): Record<string, any> | undefined {
    return this.clientCapabilities;
  }
  onClose(work: () => void | Promise<void>): void {
    this.closers.push(work);
  }
  // The client said it is ready (notifications/initialized): it can answer requests now.
  onInitialized(work: () => void): void {
    this.initializedHandlers.push(work);
  }

  // A request to the client: its roots (folders it works in).
  listRoots(): Promise<{ roots: { uri: string; name?: string }[] }> {
    return this.request('roots/list', {});
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = `yamori-${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  connect(input: Readable, output: Writable): void {
    this.output = output;
    // A client that went away mid-answer: nothing more to say.
    output.on('error', () => undefined);
    input.setEncoding?.('utf8');
    input.on('data', (chunk: string | Buffer) => this.receive(String(chunk)));
    input.on('end', () => void this.close());
  }

  async close(): Promise<void> {
    for (const { reject } of this.pending.values()) reject(new Error('closed'));
    this.pending.clear();
    const closers = this.closers.splice(0);
    for (const work of closers) await work();
  }

  private send(message: Message | Message[]): void {
    if (!this.output || this.output.destroyed) return;
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, at).replace(/\r$/, '');
      this.buffer = this.buffer.slice(at + 1);
      if (line.trim()) void this.line(line);
    }
  }

  private async line(line: string): Promise<void> {
    let parsed: Message | Message[];
    try {
      parsed = JSON.parse(line);
    } catch {
      this.send({ jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Parse error' } });
      return;
    }
    // JSON-RPC batches (allowed by 2025-03-26): answer each request, all in one array.
    if (Array.isArray(parsed)) {
      const replies = (await Promise.all(parsed.map((item) => this.handle(item)))).filter(
        (item): item is Message => !!item,
      );
      if (replies.length) this.send(replies);
      return;
    }
    const reply = await this.handle(parsed);
    if (reply) this.send(reply);
  }

  private async handle(message: Message): Promise<Message | undefined> {
    if (!message || typeof message !== 'object')
      return { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Invalid request' } };
    // A reply to one of our requests.
    if (message.method === undefined && message.id !== undefined && message.id !== null) {
      const waiting = this.pending.get(message.id);
      if (waiting) {
        this.pending.delete(message.id);
        if (message.error) waiting.reject(new Error(message.error.message));
        else waiting.resolve(message.result);
      }
      return undefined;
    }
    if (typeof message.method !== 'string')
      return { jsonrpc: '2.0', id: message.id ?? null, error: { code: INVALID_REQUEST, message: 'Invalid request' } };
    // Notifications (initialized, cancelled, roots changed) need no answer.
    const isRequest = message.id !== undefined && message.id !== null;
    if (!isRequest) {
      if (message.method === 'notifications/initialized')
        for (const work of this.initializedHandlers.splice(0)) {
          try {
            work();
          } catch {
            /* A listener cannot break the wire. */
          }
        }
      return undefined;
    }
    try {
      return { jsonrpc: '2.0', id: message.id as Id, result: await this.answer(message.method, message.params ?? {}) };
    } catch (error) {
      const code = error instanceof RpcError ? error.code : INTERNAL_ERROR;
      return {
        jsonrpc: '2.0',
        id: message.id as Id,
        error: { code, message: (error as Error)?.message || 'Internal error' },
      };
    }
  }

  private async answer(method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        this.clientInfo = params?.clientInfo;
        this.clientCapabilities = params?.capabilities ?? {};
        const asked = String(params?.protocolVersion || '');
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.info,
          ...(this.instructions ? { instructions: this.instructions } : {}),
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.tools };
      case 'tools/call': {
        const name = params?.name;
        const handler = typeof name === 'string' ? this.handlers.get(name) : undefined;
        if (!handler) throw new RpcError(INVALID_PARAMS, `Tool ${String(name).slice(0, 80)} not found`);
        const args = params?.arguments;
        return handler(args && typeof args === 'object' ? args : {});
      }
      default:
        throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method.slice(0, 80)}`);
    }
  }
}
