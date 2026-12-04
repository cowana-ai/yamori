// The host for the CLI and the MCP server: settings from ~/.yamori/config.json,
// trust by being started in the folder (core still never runs project code),
// no secrets store, stderr logging.
import { readGlobalConfig } from '../config/global-config.ts';
import { createLogger, type LoggerOptions } from './logger.ts';
import type { Host, WatcherFactory } from './types.ts';
import { fsWatcher } from './watcher.ts';

export class SecretsUnavailableError extends Error {
  readonly code = 'secrets_unavailable';
}

// The watcher defaults to node:fs.watch; `yamori mcp` and the CLI pass chokidar
// (host/chokidar.ts), which stays out of the editor's bundle.
export function createNodeHost(
  options: { configFile?: string; log?: LoggerOptions; watcher?: WatcherFactory } = {},
): Host {
  const unavailable = async (): Promise<never> => {
    throw new SecretsUnavailableError('No secrets store outside the editor. Yamori stores no keys.');
  };
  return {
    settings: { get: (key) => readGlobalConfig(options.configFile)[key] },
    secrets: { get: unavailable, set: unavailable, delete: unavailable },
    trust: { isTrusted: () => true },
    watcher: options.watcher ?? fsWatcher,
    logger: createLogger(options.log),
  };
}
