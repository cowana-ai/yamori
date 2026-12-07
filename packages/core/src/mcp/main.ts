// `yamori mcp [--tools lean|editor|all] [--root <dir>] [--log-file <path>]` on stdio.
// Also accepts what older registrations pass: --cache (the shared cache), --store and
// --root (Yamori's own read-only requests), and the hooks of early versions, which stay
// silent.
import { createLogger } from '../host/logger.ts';
import { createNodeHost } from '../host/node-host.ts';
import type { WatcherFactory } from '../host/types.ts';
import { logDir } from '../paths.ts';
import { PROFILES, type Profile } from './profiles.ts';
import { createServer } from './server.ts';

export interface McpArgs {
  profile: Profile;
  root?: string;
  store?: string;
  cache?: string;
  log?: string;
  logFile?: string;
  hook: boolean;
}

export function parseMcpArgs(argv: string[]): McpArgs {
  const value = (name: string) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const tools = value('tools') ?? 'lean';
  if (!PROFILES.includes(tools as Profile)) throw new Error(`--tools is lean, editor or all, not ${tools}.`);
  const logFile = argv.includes('--log-file') ? (value('log-file') ?? `${logDir()}/yamori.log`) : undefined;
  return {
    profile: tools as Profile,
    ...(value('root') ? { root: value('root') } : {}),
    ...(value('store') ? { store: value('store') } : {}),
    ...(value('cache') ? { cache: value('cache') } : {}),
    ...(value('log') ? { log: value('log') } : {}),
    ...(logFile ? { logFile } : {}),
    hook: argv.includes('--brief') || argv.includes('--hook'),
  };
}

export async function main(argv: string[]): Promise<void> {
  let args: McpArgs;
  try {
    args = parseMcpArgs(argv);
  } catch (error) {
    process.stderr.write(`yamori mcp: ${(error as Error).message}\n`);
    process.exitCode = 2;
    return;
  }
  // Hooks from older versions may still call the launcher: read stdin, say nothing.
  if (args.hook) {
    for await (const chunk of process.stdin) void chunk;
    return;
  }
  const logger = createLogger(args.logFile ? { file: args.logFile } : {});
  // The watcher (chokidar) loads with the project, on the first call that opens it.
  const host = { ...createNodeHost({ watcher: lazyWatcher }), logger };
  const editorTools = args.profile !== 'lean' || args.store ? (await import('./editor-tools.cjs')).default : undefined;
  const server = createServer({
    profile: args.profile,
    host,
    ...(editorTools ? { editorTools } : {}),
    ...(args.root ? { root: args.root } : {}),
    ...(args.store ? { store: args.store } : {}),
    ...(args.cache ? { cache: args.cache } : {}),
    ...(args.log ? { log: args.log } : {}),
    // Yamori's local agent for the project, as in the editor (one per project across hosts).
    localAgent: true,
  });
  server.connect(process.stdin, process.stdout);
  // The client closed its end: leave promptly, even with a watcher still open.
  process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
}

// chokidar on first use: watching starts when the project opens, not at start-up.
const lazyWatcher: WatcherFactory = {
  watch(dir, options, onChange) {
    let inner: { dispose(): void } | undefined;
    let disposed = false;
    void import('../host/chokidar.ts').then(({ chokidarWatcher }) => {
      if (!disposed) inner = chokidarWatcher.watch(dir, options, onChange);
    });
    return {
      dispose() {
        disposed = true;
        inner?.dispose();
      },
    };
  },
};
