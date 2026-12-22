// Where a provider's program is, from trusted places only, in order:
// 1. YAMORI_CLAUDE_PATH / YAMORI_CODEX_PATH / YAMORI_CURSOR_PATH (… _GROK_, _ANTIGRAVITY_) in the environment
//    (set by the user's own agent MCP config);
// 2. providerPaths in ~/.yamori/config.json;
// 3. the editor's user setting (the VS Code extension's yamori.claudePath, user scope only);
// then the engine's own search: PATH, then known install folders.
// Never anything under the project folder.
import path from 'node:path';
import { readGlobalConfig } from '../config/global-config.ts';
import type { ProviderId } from '../host/types.ts';
import type { PathSource } from './types.ts';

export const PATH_ENV: Record<ProviderId, string> = {
  claude: 'YAMORI_CLAUDE_PATH',
  codex: 'YAMORI_CODEX_PATH',
  cursor: 'YAMORI_CURSOR_PATH',
  grok: 'YAMORI_GROK_PATH',
  antigravity: 'YAMORI_ANTIGRAVITY_PATH',
};

export interface LocateOptions {
  env?: NodeJS.ProcessEnv;
  configFile?: string;
  editorPath?: (id: ProviderId) => string | undefined;
}

// The configured path and where it came from, or {} to let the engine search.
export function configuredPath(id: ProviderId, options: LocateOptions = {}): { path?: string; source?: PathSource } {
  const env = options.env ?? process.env;
  const fromEnv = env[PATH_ENV[id]]?.trim();
  if (fromEnv && path.isAbsolute(fromEnv)) return { path: fromEnv, source: 'env' };
  const fromConfig = readGlobalConfig(options.configFile).providerPaths?.[id];
  if (fromConfig) return { path: fromConfig, source: 'user-config' };
  const fromEditor = options.editorPath?.(id)?.trim();
  if (fromEditor) return { path: fromEditor, source: 'editor-setting' };
  return {};
}

// For a program the engine found by itself: on PATH, or in a known folder.
export function searchSource(binary: string, env: NodeJS.ProcessEnv = process.env): PathSource {
  const dirs = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  return dirs.includes(path.dirname(path.resolve(binary))) ? 'path' : 'known-folder';
}
