// `yamori mcp`: Yamori's MCP server on the official SDK (core spec §5). Answers are
// one text block of minified JSON within a token budget; stdout carries nothing but
// the protocol (logs go to stderr).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { openYamori } from '../api.ts';
import { createNodeHost } from '../host/node-host.ts';
import type { Host } from '../host/types.ts';
import { cacheDir, VERSION } from '../paths.ts';
import graphModule from '../project/graph.cjs';
import { IGNORED_CHANGE } from '../shared/constants.ts';
import type { Yamori } from '../types.ts';
import { watcherOnAt } from '../watch/trust.ts';
import editorTools from './editor-tools.cjs';
import { ok, type ToolResult, toolError } from './errors.ts';
import { EDITOR_TOOLS, LEAN_INSTRUCTIONS, type Profile } from './profiles.ts';
import { type LeanTool, parseArgs, type ToolContext } from './tool.ts';
import { getNudges } from './tools/get-nudges.ts';
import { LEAN } from './tools/index.ts';

export interface ServerOptions {
  profile: Profile;
  // --root; else the client's first file:// root; else the project around cwd.
  root?: string;
  // Yamori's own explanation requests: a read-only server over one store.
  store?: string;
  cache?: string;
  log?: string;
  host?: Partial<Host>;
  cwd?: string;
  now?: () => Date;
}

// Advertises a schema to clients but lets every value through: the tool checks its
// own arguments (lean tools with zod, editor tools as they always have), so a bad
// one comes back as a Yamori error. No schema is compiled at runtime.
function advertised(jsonSchema: Record<string, unknown>): StandardSchemaWithJSON {
  return {
    '~standard': {
      version: 1,
      vendor: 'yamori',
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => jsonSchema, output: () => jsonSchema },
    },
  } as unknown as StandardSchemaWithJSON;
}
// What agents see of a lean tool's zod input: types, enums, required fields. Length
// limits and closed objects are enforced by the tool itself (parseArgs), so they stay
// out of tools/list, which must fit 900 tokens for all seven tools.
function advertisedShape(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(advertisedShape);
  if (!node || typeof node !== 'object') return node;
  const value = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      key === 'maxLength' ||
      key === 'minLength' ||
      key === 'maxItems' ||
      key === 'minItems' ||
      key === 'additionalProperties' ||
      key === '$schema' ||
      // Ranges too: each tool checks its numbers (parseArgs) and says what was wrong.
      key === 'maximum' ||
      key === 'minimum' ||
      key === 'exclusiveMaximum' ||
      key === 'exclusiveMinimum'
    )
      continue;
    if (key === 'type' && value.enum) continue;
    out[key] =
      key === 'properties'
        ? Object.fromEntries(
            Object.entries(item as Record<string, unknown>).map(([name, child]) => [name, advertisedShape(child)]),
          )
        : advertisedShape(item);
  }
  return out;
}
export const leanInputSchema = (tool: LeanTool): Record<string, unknown> => {
  const shape = advertisedShape(
    (tool.input as unknown as StandardSchemaWithJSON)['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
  ) as Record<string, unknown> & { properties?: Record<string, unknown> };
  for (const name of tool.unlisted ?? []) delete shape.properties?.[name];
  return shape;
};
const leanSchema = (tool: LeanTool) => advertised(leanInputSchema(tool));

// registerTool's callback type follows the schema it gets; ours is pass-through by design.
type Register = (name: string, config: Record<string, unknown>, cb: (args: unknown) => Promise<ToolResult>) => void;

export function createServer(options: ServerOptions): McpServer {
  const host = { ...createNodeHost(), ...(options.host ?? {}) } as Host;
  const cache = options.cache || cacheDir();
  const now = options.now ?? (() => new Date());
  const internal = !!options.store;
  const editor = internal || options.profile !== 'lean';
  const instructions = internal ? undefined : options.profile === 'lean' ? LEAN_INSTRUCTIONS : editorTools.AGENT_RULES;
  const server = new McpServer(
    { name: 'yamori', title: 'Yamori project map', version: VERSION },
    { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) },
  );
  // One call at a time, in the order they arrive, as Yamori's server always answered:
  // an agent's save is done before its next read.
  let queue: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const registerTool = server.registerTool.bind(server) as unknown as Register;
  const register: Register = (name, config, cb) => registerTool(name, config, (args) => inOrder(() => cb(args)));
  const client = () => {
    const info = server.server.getClientVersion?.();
    return info?.name ? editorTools.agentName(info) : undefined;
  };

  // --- the project, found once on the first call ---
  let rootFound: Promise<string> | undefined;
  async function resolveRoot(): Promise<string> {
    if (options.root) return fs.realpathSync(options.root);
    try {
      if (server.server.getClientCapabilities?.()?.roots) {
        const listed = await Promise.race([
          server.server.listRoots(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no roots')), 2000)),
        ]);
        const first = listed.roots.find((item) => item.uri.startsWith('file://'));
        if (first) return fs.realpathSync(fileURLToPath(first.uri));
      }
    } catch {
      /* The client has no roots to give: the folder it started us in. */
    }
    return (await graphModule.locateProject(options.cwd ?? process.cwd(), cache)).root;
  }
  const root = () => (rootFound ||= resolveRoot());

  let opened: Promise<Yamori> | undefined;
  let stale = true;
  let lastScan = 0;
  let watching: { dispose(): void } | undefined;
  const yamori = async () => {
    const at = await root();
    opened ||= openYamori({ root: at, source: 'mcp', host }).then((value) => {
      // Saves in the project mark the map stale; it is rescanned before the next answer.
      try {
        watching = host.watcher.watch(at, { ignore: IGNORED_CHANGE, debounceMs: 300 }, () => {
          stale = true;
        });
      } catch {
        /* Without a watcher, the 15 s rescan still keeps it current. */
      }
      return value;
    });
    const value = await opened;
    if (stale || Date.now() - lastScan > editorTools.RESCAN_MS) {
      stale = false;
      lastScan = Date.now();
      await value.project.scan().catch(() => undefined);
    }
    return value;
  };

  // --- the lean tools (lean and editor; "all" is today's full set, for the benchmark) ---
  // get_nudges only while the project's local agent watcher is on (its heartbeat in .yamori).
  const lean = !internal && watcherOnAt(options.root ?? options.cwd ?? process.cwd()) ? [...LEAN, getNudges] : LEAN;
  const wanted = new Set<string>(lean.map((tool) => tool.name));
  if (!internal && options.profile !== 'all')
    for (const tool of lean) {
      register(
        tool.name,
        {
          description: tool.description,
          inputSchema: leanSchema(tool as LeanTool),
          ...(Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}),
        },
        async (args: unknown): Promise<ToolResult> => {
          let at: string | undefined;
          try {
            const input = parseArgs(tool.input, args);
            at = await root();
            const context: ToolContext = { yamori: await yamori(), root: at, client, now };
            return ok(await tool.run(context, input as never));
          } catch (error) {
            return toolError(error, at);
          }
        },
      );
    }

  // What tools/list shows. Every tool a mode answers is registered; some stay unlisted
  // but callable, as today's server kept them for older callers.
  const shown: { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: unknown }[] =
    [];
  if (!internal && options.profile !== 'all')
    for (const tool of lean)
      shown.push({
        name: tool.name,
        description: tool.description,
        inputSchema: leanInputSchema(tool as LeanTool),
        ...(Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}),
      });

  // --- the editor profile's tools: today's server, unchanged ---
  if (editor) {
    let made: Promise<ReturnType<typeof editorTools.createServer>> | undefined;
    const tools = () =>
      (made ||= root().then((at) => {
        const value = editorTools.createServer({ store: options.store, root: at, log: options.log, cache });
        value.initialize(server.server.getClientVersion?.());
        return value;
      }));
    // Listing needs the definitions before any call: they do not depend on the project.
    const shapes = editorTools.createServer({
      store: options.store,
      root: options.root || options.cwd || process.cwd(),
      cache,
    });
    const listed = internal
      ? shapes.tools
      : options.profile === 'all'
        ? shapes.all
        : EDITOR_TOOLS.map((name) => shapes.tools.find((tool) => tool.name === name)).filter(
            (tool): tool is (typeof shapes.tools)[number] => !!tool,
          );
    for (const tool of listed) if (!wanted.has(tool.name) || internal || options.profile === 'all') shown.push(tool);
    for (const tool of shapes.callable) {
      if (!internal && options.profile !== 'all' && wanted.has(tool.name)) continue;
      register(
        tool.name,
        { description: tool.description, inputSchema: advertised(tool.inputSchema), annotations: tool.annotations },
        async (args: unknown): Promise<ToolResult> =>
          (await tools()).call(tool.name, args && typeof args === 'object' ? (args as Record<string, unknown>) : {}),
      );
    }
  }
  const lowLevel = server.server as unknown as {
    removeRequestHandler(method: string): void;
    setRequestHandler(method: string, handler: () => unknown): void;
  };
  lowLevel.removeRequestHandler('tools/list');
  lowLevel.setRequestHandler('tools/list', () => ({ tools: shown }));

  const close = server.close.bind(server);
  server.close = async () => {
    watching?.dispose();
    await (await opened?.catch(() => undefined))?.close();
    return close();
  };
  return server;
}
