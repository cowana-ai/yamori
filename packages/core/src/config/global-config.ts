// ~/.yamori/config.json: the user's global choices (provider, model, effort,
// program paths), shared by the CLI, the MCP server and every editor. Written by
// `yamori config set` and mirrored from the VS Code extension's user choices.
// Known keys are checked; unknown keys are kept as they are. Never read from a
// project folder.
import fs from 'node:fs';
import path from 'node:path';
import type { Effort, ProviderId, UserSettings } from '../host/types.ts';
import { configFile } from '../paths.ts';

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'codex', 'cursor'];
// The efforts the extension offers (Claude adds xhigh and max).
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MAX_TEXT = 500;

// setup: what the local agent's first start settled, per model (watch/setup.ts), shared by
// the extension and the CLI so Yamori downloads or asks once on this machine.
export const SETUP_STATES = ['ready', 'done', 'cancelled', 'asked'] as const;
export type SetupState = (typeof SETUP_STATES)[number];
export type LocalAgentDefaults = { model?: string; enabled?: boolean; setup?: Record<string, SetupState> };
export type GlobalConfig = UserSettings & { localAgent?: LocalAgentDefaults; [key: string]: unknown };

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= MAX_TEXT ? value.trim() : undefined;
const absolute = (value: unknown): string | undefined => {
  const file = text(value);
  return file && path.isAbsolute(file) ? file : undefined;
};

// Drops known keys that are malformed; keeps everything else.
export function cleanGlobalConfig(value: unknown): GlobalConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const out: GlobalConfig = {};
  for (const [key, item] of Object.entries(input)) {
    if (key === 'provider') {
      if (PROVIDER_IDS.includes(item as ProviderId)) out.provider = item as ProviderId;
    } else if (key === 'model') {
      const model = text(item);
      if (model) out.model = model;
    } else if (key === 'effort') {
      if (EFFORTS.includes(item as string)) out.effort = item as Effort;
    } else if (key === 'providerPaths') {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const paths: Partial<Record<ProviderId, string>> = {};
        for (const id of PROVIDER_IDS) {
          const file = absolute((item as Record<string, unknown>)[id]);
          if (file) paths[id] = file;
        }
        if (Object.keys(paths).length) out.providerPaths = paths;
      }
    } else if (key === 'obsidianVault') {
      const dir = absolute(item);
      if (dir) out.obsidianVault = dir;
    } else if (key === 'sendSource') {
      if (item === 'fallback' || item === 'never') out.sendSource = item;
    } else if (key === 'autoUpdate') {
      if (typeof item === 'boolean') out.autoUpdate = item;
    } else if (key === 'updateCheck') {
      if (typeof item === 'boolean') out.updateCheck = item;
    } else if (key === 'localAgent') {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const fields = item as Record<string, unknown>;
      const modelName = (value: unknown) => {
        const candidate = text(value);
        return candidate && /^[a-z0-9][\w. -]{0,119}$/i.test(candidate) ? candidate : undefined;
      };
      const model = modelName(fields.model);
      const enabled = fields.enabled;
      const setup: Record<string, SetupState> = {};
      if (fields.setup && typeof fields.setup === 'object' && !Array.isArray(fields.setup))
        for (const [name, state] of Object.entries(fields.setup as Record<string, unknown>))
          if (modelName(name) === name && SETUP_STATES.includes(state as SetupState)) setup[name] = state as SetupState;
      if (model || typeof enabled === 'boolean' || Object.keys(setup).length)
        out.localAgent = {
          ...(model ? { model } : {}),
          ...(typeof enabled === 'boolean' ? { enabled } : {}),
          ...(Object.keys(setup).length ? { setup } : {}),
        };
    } else out[key] = item;
  }
  return out;
}

// {} when missing or unreadable.
export function readGlobalConfig(file: string = configFile()): GlobalConfig {
  try {
    return cleanGlobalConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return {};
  }
}

// Merges a patch (undefined removes a key) and writes atomically: folder 0700, file 0600.
export function writeGlobalConfig(patch: Partial<GlobalConfig>, file: string = configFile()): GlobalConfig {
  const next: Record<string, unknown> = { ...readGlobalConfig(file) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  const clean = cleanGlobalConfig(next);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  return clean;
}
