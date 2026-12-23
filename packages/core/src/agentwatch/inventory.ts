// The coding agents on this computer, as the map's footer and agent card show them: whether
// each is installed and signed in (the engine's provider status, asked by the caller), whether
// Yamori's tools and hooks are in its settings (read from its own files, nothing run), whether
// Yamori reads its sessions, whether it writes Yamori's plain words here, and how much of its
// usage limit is used, where the agent tells it outside its own screen: Codex in its session
// logs, Antigravity through `agy usage`. Claude Code, Grok and Cursor show no number.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANTIGRAVITY_HOOK, hasYamoriHooks } from '../mcp/hooks-config.ts';
import { MCP_SERVER_NAME } from '../shared/constants.ts';
import { claudeUsage, relayOn } from './claude-relay.ts';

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
export interface UsageWindow {
  // "5-hour", "weekly"; with the agent's own name for the pool when it has several.
  label: string;
  // Percent of the limit used, 0–100.
  used: number;
  resetsAt?: number;
  // The limit reset after the last time the agent said how much was used.
  reset?: boolean;
}
// When the agent last ran out of an allowance, as its own log says (Grok): a past event, not how
// much is used now (its window rolls, so it frees up as the hours pass).
export interface LastLimit {
  at: number;
  hours: number;
  model?: string;
  tokens?: { used: number; limit: number };
}
export interface AgentUsage {
  windows: UsageWindow[];
  // When the numbers were read: the log's last write, when `agy usage` answered, or when
  // Claude Code last gave them to its status line (claude-relay.ts).
  asOf: number;
  from: 'log' | 'cli' | 'statusline';
}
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
  usage?: AgentUsage;
  // Claude Code only: Yamori's relay is its status line, so its usage reaches Yamori.
  relay?: boolean;
  // Grok only: when its log last said an allowance ran out (within that window).
  lastLimit?: LastLimit;
  // The files Connect changes, said before it does.
  files: string[];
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

// --- usage ---------------------------------------------------------------------------------
const windowLabel = (minutes: number) =>
  minutes === 10080
    ? 'weekly'
    : minutes === 1440
      ? 'daily'
      : minutes % 60 === 0
        ? `${minutes / 60}-hour`
        : `${minutes}-minute`;

// Codex's newest session logs, newest first (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
function codexLogs(dir: string, limit: number): string[] {
  const down = (folder: string) => {
    try {
      return fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => Number(b) - Number(a))
        .map((name) => path.join(folder, name));
    } catch {
      return [];
    }
  };
  const found: { file: string; mtime: number }[] = [];
  for (const year of down(dir))
    for (const month of down(year))
      for (const day of down(month)) {
        try {
          for (const name of fs.readdirSync(day))
            if (name.endsWith('.jsonl')) {
              const file = path.join(day, name);
              found.push({ file, mtime: fs.statSync(file).mtimeMs });
            }
        } catch {
          // An unreadable day folder is skipped.
        }
        if (found.length >= limit) return found.sort((a, b) => b.mtime - a.mtime).map((item) => item.file);
      }
  return found.sort((a, b) => b.mtime - a.mtime).map((item) => item.file);
}
// The last 512 KB of a file: the rate limits are in its latest token counts.
function tail(file: string, bytes = 512 * 1024): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size,
      start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Codex's usage as its last session logged it (`rate_limits` on its token counts). A window
 * whose reset time has passed since is shown as reset, at 0%. */
export function codexUsage(options: Homes & { now?: number } = {}): AgentUsage | undefined {
  const now = options.now ?? Date.now();
  for (const file of codexLogs(path.join(homes(options).codex, 'sessions'), 3)) {
    const lines = tail(file).split('\n');
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index] ?? '';
      if (!line.includes('"rate_limits"')) continue;
      let limits: Obj | undefined;
      try {
        limits = obj(obj(obj(JSON.parse(line))?.payload)?.rate_limits);
      } catch {
        continue;
      }
      const windows = [obj(limits?.primary), obj(limits?.secondary)]
        .filter((item): item is Obj => !!item && Number.isFinite(Number(item.used_percent)))
        .map((item): UsageWindow => {
          const resetsAt = Number(item.resets_at) > 0 ? Number(item.resets_at) * 1000 : undefined;
          const reset = resetsAt !== undefined && resetsAt <= now;
          return {
            label: windowLabel(Number(item.window_minutes) || 0),
            used: reset ? 0 : Math.max(0, Math.min(100, Math.round(Number(item.used_percent)))),
            ...(resetsAt && !reset ? { resetsAt } : {}),
            ...(reset ? { reset: true } : {}),
          };
        });
      if (!windows.length) continue;
      let asOf = now;
      try {
        asOf = fs.statSync(file).mtimeMs;
      } catch {
        // The file went away: now.
      }
      return { windows, asOf, from: 'log' };
    }
  }
  return undefined;
}

/** Grok says its usage only in its own /usage screen, but its log records when an allowance
 * ran out: `subscription:…-usage-exhausted … for model grok-4.7 … rolling 24-hour window — tokens
 * (actual/limit): 607753/600000`. When that was, within that window; nothing otherwise. It is not
 * how much is used now: a rolling window frees up as the hours pass. */
export function grokLastLimit(options: Homes & { now?: number } = {}): LastLimit | undefined {
  const now = options.now ?? Date.now();
  const lines = tail(path.join(homes(options).grok, 'logs', 'unified.jsonl'), 2 * 1024 * 1024).split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index] ?? '';
    if (!/usage-exhausted|tokens \(actual\/limit\)/.test(line)) continue;
    let at = Number.NaN;
    try {
      at = Date.parse(String(obj(JSON.parse(line))?.ts ?? ''));
    } catch {
      continue;
    }
    if (!Number.isFinite(at)) continue;
    const hours = Number(/rolling (\d+)-hour window/.exec(line)?.[1]) || 24;
    if (now - at >= hours * 3600_000) return undefined;
    const counts = /tokens \(actual\/limit\): (\d+)\/(\d+)/.exec(line);
    const used = Number(counts?.[1]),
      limit = Number(counts?.[2]);
    const model = /for model ([\w.-]+)/.exec(line)?.[1];
    return { at, hours, ...(model ? { model } : {}), ...(limit > 0 ? { tokens: { used, limit } } : {}) };
  }
  return undefined;
}

/** `agy usage`'s table: `Gemini Models<TAB>Weekly Limit Remaining<TAB>67%<TAB>2026-12-29T10:57:57Z`. */
export function parseAgyUsage(text: string, now = Date.now()): AgentUsage | undefined {
  const rows = String(text)
    .split('\n')
    .map((line) => line.split('\t').map((cell) => cell.trim()))
    .filter((cells) => cells.some((cell) => /^\d+(?:\.\d+)?%$/.test(cell)));
  const windows = rows.map((cells): UsageWindow => {
    const pct = Number(cells.find((cell) => /^\d+(?:\.\d+)?%$/.test(cell))?.replace('%', ''));
    const kind = cells.find((cell) => /limit|remaining|used/i.test(cell)) ?? '';
    const span = /week/i.test(kind)
      ? 'weekly'
      : /day|daily/i.test(kind)
        ? 'daily'
        : /hour/i.test(kind)
          ? 'hourly'
          : 'limit';
    const name = cells[0] && cells[0] !== kind && !/%$/.test(cells[0]) ? cells[0] : '';
    const used = /remaining|left/i.test(kind) ? 100 - pct : pct;
    const when = Date.parse(cells.find((cell) => /^\d{4}-\d\d-\d\dT/.test(cell)) ?? '');
    return {
      label: name && rows.length > 1 ? `${name} · ${span}` : span,
      used: Math.max(0, Math.min(100, Math.round(used))),
      ...(Number.isFinite(when) && when > now ? { resetsAt: when } : {}),
    };
  });
  return windows.length ? { windows, asOf: now, from: 'cli' } : undefined;
}

export type Runner = (program: string, args: string[], input: string, options: { timeout: number }) => Promise<unknown>;
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; value: AgentUsage | undefined }>();

/** An agent's usage, kept for 10 minutes (Antigravity's is asked of `agy`, Codex's read from its
 * logs). `fresh` asks again. */
export async function agentUsage(
  agent: InventoryAgent,
  options: Homes & { cli?: string; run?: Runner; fresh?: boolean; now?: number; yamori?: string } = {},
): Promise<AgentUsage | undefined> {
  const now = options.now ?? Date.now();
  // Read from files every time: they are small, and change as the agent works.
  if (agent === 'claude') return claudeUsage({ ...(options.yamori ? { yamori: options.yamori } : {}), now });
  if (agent !== 'codex' && agent !== 'antigravity') return undefined;
  const key = `${agent}|${options.home ?? ''}|${options.cli ?? ''}`;
  const kept = cache.get(key);
  if (!options.fresh && kept && now - kept.at < CACHE_MS) return kept.value;
  let value: AgentUsage | undefined;
  if (agent === 'codex') value = codexUsage({ ...options, now });
  else if (options.cli && options.run) {
    const out = await options.run(options.cli, ['usage'], '', { timeout: 15_000 }).catch(() => undefined);
    const stdout = obj(out)?.stdout;
    const text = typeof out === 'string' ? out : typeof stdout === 'string' ? stdout : '';
    value = parseAgyUsage(text, now);
  }
  cache.set(key, { at: now, value });
  return value;
}

/** Every agent Yamori knows, with what is on this computer and connected. */
export async function agentInventory(options: {
  states: Partial<Record<InventoryAgent, ProviderState>>;
  reads?: readonly string[];
  ai?: string;
  usage?: (agent: InventoryAgent) => Promise<AgentUsage | undefined>;
  home?: string;
  env?: NodeJS.ProcessEnv;
  // Yamori's folder (~/.yamori): where Claude Code's relay keeps its usage.
  yamori?: string;
}): Promise<AgentInfo[]> {
  const where = { ...(options.home ? { home: options.home } : {}), ...(options.env ? { env: options.env } : {}) };
  return Promise.all(
    INVENTORY.map(async ({ id, name }) => {
      const state = options.states[id] ?? 'unknown';
      const { tools, hooks } = connections(id, where);
      const usage = state === 'missing' ? undefined : await options.usage?.(id).catch(() => undefined);
      const files = agentFiles(id, where);
      return {
        id,
        name,
        state,
        tools,
        hooks,
        reads: LOGS_READ.has(id) ? (options.reads ?? []).includes(id) : null,
        ai: options.ai === id,
        ...(usage ? { usage } : {}),
        ...(id === 'grok' ? ((last) => (last ? { lastLimit: last } : {}))(grokLastLimit(where)) : {}),
        ...(id === 'claude'
          ? {
              relay: relayOn({
                ...(options.yamori ? { yamori: options.yamori } : {}),
                settings: path.join(homes(where).claude, 'settings.json'),
              }),
            }
          : {}),
        files: [files.tools, ...(files.hooks ? [files.hooks] : [])],
      };
    }),
  );
}
