// The coding agents on this computer, as the map's footer and agent card show them: whether
// each is installed and signed in (the engine's provider status, asked by the caller), whether
// Yamori's tools and hooks are in its settings (read from its own files, nothing run), whether
// Yamori reads its sessions, and whether it writes Yamori's plain words here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANTIGRAVITY_HOOK, hasYamoriHooks } from '../mcp/hooks-config.ts';
import { MCP_SERVER_NAME } from '../shared/constants.ts';

export type InventoryAgent = 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor';
export const INVENTORY: readonly { id: InventoryAgent; name: string }[] = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'grok', name: 'Grok' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'cursor', name: 'Cursor' },
];
// The agents whose session logs Yamori can read (agentwatch/paths.ts).
const LOGS_READ = new Set<InventoryAgent>(['claude', 'codex', 'grok', 'antigravity']);

export type ProviderState = 'ready' | 'missing' | 'signedOut' | 'unknown';
export interface AgentInfo {
  id: InventoryAgent;
  name: string;
  state: ProviderState;
  // Yamori's MCP server is in the agent's settings.
  tools: boolean;
  // Yamori's hooks are in its hook settings (null: the agent has none Yamori uses, Cursor).
  hooks: boolean | null;
  // Yamori reads its session logs (null: it can't yet, Cursor).
  reads: boolean | null;
  // It writes Yamori's plain words for this project (pseudocode, asks, stories).
  ai: boolean;
  // The files Connect changes, said before it does.
  files: string[];
  // Its CLI, where Yamori found it.
  cli?: string;
}

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};
// A JSON object, or undefined for anything else.
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
const readJson = (file: string): unknown => {
  const text = readText(file);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
// `[mcp_servers.yamori]` (or a quoted name) in a TOML config.
const tomlHasServer = (text: string | undefined) =>
  !!text &&
  new RegExp(`^\\s*\\[mcp_servers\\.(?:"${MCP_SERVER_NAME}"|${MCP_SERVER_NAME})\\]\\s*(?:#.*)?$`, 'm').test(text);
const jsonHasServer = (config: unknown) => {
  const servers = obj(obj(config)?.mcpServers);
  return !!servers && MCP_SERVER_NAME in servers;
};

export interface Homes {
  home?: string;
  env?: NodeJS.ProcessEnv;
}
const homes = ({ home = os.homedir(), env = process.env }: Homes = {}) => ({
  home,
  claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
  codex: env.CODEX_HOME || path.join(home, '.codex'),
  grok: env.GROK_HOME || path.join(home, '.grok'),
});

// Where each agent keeps its MCP servers and hooks (core mcp/install.ts writes these).
export function agentFiles(agent: InventoryAgent, options: Homes = {}): { tools: string; hooks?: string } {
  const h = homes(options);
  switch (agent) {
    case 'claude':
      return { tools: path.join(h.home, '.claude.json'), hooks: path.join(h.claude, 'settings.json') };
    case 'codex':
      return { tools: path.join(h.codex, 'config.toml'), hooks: path.join(h.codex, 'hooks.json') };
    case 'grok':
      return { tools: path.join(h.grok, 'config.toml'), hooks: path.join(h.grok, 'hooks', 'yamori.json') };
    case 'antigravity':
      return {
        tools: path.join(h.home, '.gemini', 'config', 'mcp_config.json'),
        hooks: path.join(h.home, '.gemini', 'config', 'hooks.json'),
      };
    default:
      return { tools: path.join(h.home, '.cursor', 'mcp.json') };
  }
}

/** Whether Yamori's tools (MCP) and hooks are in the agent's own settings: read, nothing run. */
export function connections(agent: InventoryAgent, options: Homes = {}): { tools: boolean; hooks: boolean | null } {
  const files = agentFiles(agent, options);
  if (agent === 'cursor') return { tools: jsonHasServer(readJson(files.tools)), hooks: null };
  const tools =
    agent === 'codex' || agent === 'grok'
      ? tomlHasServer(readText(files.tools))
      : agent === 'claude'
        ? // User scope at the top; local scope under the project's own entry.
          ((config: unknown) =>
            jsonHasServer(config) || Object.values(obj(obj(config)?.projects) ?? {}).some(jsonHasServer))(
            readJson(files.tools),
          )
        : jsonHasServer(readJson(files.tools));
  const settings = files.hooks ? readJson(files.hooks) : undefined;
  const hooks = agent === 'antigravity' ? !!obj(settings)?.[ANTIGRAVITY_HOOK] : hasYamoriHooks(settings);
  return { tools, hooks };
}

/** Every agent Yamori knows, with what is on this computer and connected. */
export function agentInventory(options: {
  states: Partial<Record<InventoryAgent, ProviderState>>;
  reads?: readonly string[];
  ai?: string;
  // Each agent's CLI, where the provider status found it.
  clis?: Partial<Record<InventoryAgent, string | undefined>>;
  home?: string;
  env?: NodeJS.ProcessEnv;
}): AgentInfo[] {
  const where = { ...(options.home ? { home: options.home } : {}), ...(options.env ? { env: options.env } : {}) };
  return INVENTORY.map(({ id, name }) => {
    const state = options.states[id] ?? 'unknown';
    const { tools, hooks } = connections(id, where);
    const files = agentFiles(id, where);
    return {
      id,
      name,
      state,
      tools,
      hooks,
      reads: LOGS_READ.has(id) ? (options.reads ?? []).includes(id) : null,
      ai: options.ai === id,
      files: [files.tools, ...(files.hooks ? [files.hooks] : [])],
      ...(options.clis?.[id] ? { cli: options.clis[id] } : {}),
    };
  });
}
