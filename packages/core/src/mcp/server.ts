// `yamori mcp`: Yamori's MCP server (core spec §5) on its own small stdio wire
// (stdio.ts). Answers are one text block of minified JSON within a token budget; stdout
// carries nothing but the protocol (logs go to stderr). Start-up loads only what
// tools/list needs: the API, the editor profile's tools and the watcher load on use.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNodeHost } from '../host/node-host.ts';
import type { Host } from '../host/types.ts';
import { cacheDir, VERSION } from '../paths.ts';
import { IGNORED_CHANGE } from '../shared/constants.ts';
import type { Yamori } from '../types.ts';
import { agentName } from './agents.ts';
import type EditorTools from './editor-tools.cjs';
import { ok, type ToolResult, toolError } from './errors.ts';
import { EDITOR_TOOLS, LEAN_INSTRUCTIONS, type Profile } from './profiles.ts';
import { type ListedTool, StdioServer } from './stdio.ts';
import type { ToolContext } from './tool.ts';
import { LEAN_MANIFEST } from './tools/manifest.ts';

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
  // The editor profile's tools (editor-tools.cjs): required for the editor and "all"
  // profiles and for --store, loaded by the caller so the lean server never loads them.
  editorTools?: typeof EditorTools;
  // Run Yamori's local agent for the project (watch/runner.ts), as the editor does: one per
  // project across hosts, the editor's first. `yamori mcp` turns it on; tests leave it off.
  localAgent?: boolean;
}

// How long after the client is ready the local agent starts: the agent's first calls go first.
const LOCAL_AGENT_DELAY_MS = 1500;

// How often the map is rescanned for tools that read it, without a watcher event.
const RESCAN_MS = 15_000;

export { leanInputSchema } from './schema.ts';

export function createServer(options: ServerOptions): StdioServer {
  const host = { ...createNodeHost(), ...(options.host ?? {}) } as Host;
  const cache = options.cache || cacheDir();
  const now = options.now ?? (() => new Date());
  const internal = !!options.store;
  const editor = internal || options.profile !== 'lean';
  const editorTools = options.editorTools;
  if (editor && !editorTools) throw new Error('The editor profile needs editor-tools.cjs (options.editorTools).');
  const instructions = internal ? undefined : options.profile === 'lean' ? LEAN_INSTRUCTIONS : editorTools?.AGENT_RULES;
  const server = new StdioServer(
    { name: 'yamori', title: 'Yamori project map', version: VERSION },
    instructions ? { instructions } : {},
  );
  // One call at a time, in the order they arrive, as Yamori's server always answered:
  // an agent's save is done before its next read.
  let queue: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const register = (name: string, cb: (args: unknown) => Promise<ToolResult>) =>
    server.registerTool(name, (args) => inOrder(() => cb(args)));
  const client = () => {
    const info = server.getClientVersion();
    return info?.name ? agentName(info) : undefined;
  };

  // --- the project, found once on the first call ---
  let rootFound: Promise<string> | undefined;
  async function resolveRoot(): Promise<string> {
    if (options.root) return fs.realpathSync(options.root);
    try {
      if (server.getClientCapabilities()?.roots) {
        const listed = await Promise.race([
          server.listRoots(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no roots')), 2000)),
        ]);
        const first = listed.roots.find((item) => item.uri.startsWith('file://'));
        if (first) return fs.realpathSync(fileURLToPath(first.uri));
      }
    } catch {
      /* The client has no roots to give: the folder it started us in. */
    }
    const { default: graphModule } = await import('../project/graph.cjs');
    return (await graphModule.locateProject(options.cwd ?? process.cwd(), cache)).root;
  }
  const root = () => (rootFound ||= resolveRoot());

  let opened: Promise<Yamori> | undefined;
  let stale = true;
  let lastScan = 0;
  let watching: { dispose(): void } | undefined;
  // `map`: whether the tool reads the map's graph (find reads the code index instead,
  // which keeps itself current from the watcher's paths).
  const yamori = async (map = true) => {
    const at = await root();
    // The API (most of core) loads on the first call, not at start: tools/list needs none of it.
    opened ||= import('../api.ts')
      .then(({ openYamori }) => openYamori({ root: at, source: 'mcp', host }))
      .then((value) => {
        // Saves in the project mark the map stale; it is rescanned before the next answer.
        try {
          watching = host.watcher.watch(at, { ignore: IGNORED_CHANGE, debounceMs: 300 }, (paths) => {
            stale = true;
            value.project.noteChanges?.(Array.isArray(paths) ? paths : []);
          });
          value.project.noteChanges?.([]);
        } catch {
          /* Without a watcher, the 15 s rescan still keeps it current. */
        }
        return value;
      });
    const value = await opened;
    if (map && (stale || Date.now() - lastScan > RESCAN_MS)) {
      stale = false;
      lastScan = Date.now();
      await value.project.scan().catch(() => undefined);
    }
    return value;
  };

  // --- the lean tools (lean and editor; "all" is today's full set, for the benchmark) ---
  // Listed from the generated manifest; a tool's code (and zod) loads on its first call.
  let leanTools: Promise<typeof import('./tools/index.ts')> | undefined;
  let leanTool: Promise<typeof import('./tool.ts')> | undefined;
  const wanted = new Set<string>(LEAN_MANIFEST.map((tool) => tool.name));
  if (!internal && options.profile !== 'all')
    for (const listed of LEAN_MANIFEST) {
      register(listed.name, async (args: unknown): Promise<ToolResult> => {
        let at: string | undefined;
        try {
          // One after the other: CommonJS parts of core can't load during another import.
          leanTools ??= import('./tools/index.ts');
          const { LEAN } = await leanTools;
          leanTool ??= import('./tool.ts');
          const { parseArgs } = await leanTool;
          const tool = LEAN.find((item) => item.name === listed.name) as (typeof LEAN)[number];
          const input = parseArgs(tool.input, args);
          at = await root();
          const context: ToolContext = { yamori: await yamori(tool.name !== 'find'), root: at, client, now };
          return ok(await tool.run(context, input as never));
        } catch (error) {
          return toolError(error, at);
        }
      });
    }

  // What tools/list shows. Every tool a mode answers is registered; some stay unlisted
  // but callable, as today's server kept them for older callers.
  const shown: ListedTool[] = [];
  if (!internal && options.profile !== 'all') shown.push(...LEAN_MANIFEST);

  // --- the editor profile's tools: today's server, unchanged ---
  if (editor && editorTools) {
    let made: Promise<ReturnType<typeof editorTools.createServer>> | undefined;
    const tools = () =>
      (made ||= root().then((at) => {
        const value = editorTools.createServer({ store: options.store, root: at, log: options.log, cache });
        value.initialize(server.getClientVersion());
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
        async (args: unknown): Promise<ToolResult> =>
          (await tools()).call(tool.name, args && typeof args === 'object' ? (args as Record<string, unknown>) : {}),
      );
    }
  }
  server.tools = shown as never;

  // --- the local agent, as in the editor (local agent spec; watch/runner.ts) ---
  let agent: { stop(): void } | undefined;
  let closed = false;
  if (options.localAgent && !internal) {
    const startAgent = async () => {
      try {
        const at = await root();
        const { default: graphModule } = await import('../project/graph.cjs');
        const located = await graphModule.locateProject(at, cache);
        const store = located.root === at ? located.dir : await graphModule.storeDirFor(cache, at);
        const [{ LocalAgentRunner }, { watchSettings }, { readGlobalConfig }] = await Promise.all([
          import('../watch/runner.ts'),
          import('../watch/service.ts'),
          import('../config/global-config.ts'),
        ]);
        if (closed) return;
        agent = new LocalAgentRunner({
          root: at,
          store,
          holder: 'mcp',
          // ~/.yamori/config.json's localAgent (enabled, model), as the editor's defaults.
          settings: () => watchSettings(readGlobalConfig().localAgent),
          log: (message) => host.logger?.info?.(message),
        }).start();
      } catch (error) {
        host.logger?.warn?.(`local agent: ${(error as Error).message}`);
      }
    };
    server.onInitialized(() => {
      setTimeout(() => void startAgent(), LOCAL_AGENT_DELAY_MS).unref?.();
    });
    // The lease goes back however the server ends (the client closing stdin ends it at once).
    process.once('exit', () => agent?.stop());
  }
  server.onClose(async () => {
    closed = true;
    agent?.stop();
    watching?.dispose();
    await (await opened?.catch(() => undefined))?.close();
  });
  return server;
}
