// `yamori config get|set|path`: ~/.yamori/config.json, the user's global choices.
// Known keys are checked before anything is written; unknown keys are kept as text.
import * as z from 'zod/v4';
import { cleanGlobalConfig, type GlobalConfig, readGlobalConfig, writeGlobalConfig } from '../config/global-config.ts';
import { configFile } from '../paths.ts';
import { CliError, EXIT, type Io, usage } from './io.ts';
import { tilde } from './style.ts';

export const KNOWN_KEYS = [
  'provider',
  'model',
  'effort',
  'providerPaths.claude',
  'providerPaths.codex',
  'providerPaths.cursor',
  'obsidianVault',
  'sendSource',
  'autoUpdate',
  'updateCheck',
] as const;

export const ConfigPathOutput = z.object({ path: z.string() });
export const ConfigGetOutput = z.object({ key: z.string().optional(), value: z.unknown() });

const BOOLEAN_KEYS = new Set(['autoUpdate', 'updateCheck']);
const KEY = /^[A-Za-z][\w-]{0,63}(?:\.[A-Za-z][\w-]{0,63})?$/;

function lookup(config: GlobalConfig, key: string): unknown {
  const [head, tail] = key.split('.') as [string, string | undefined];
  const value = (config as Record<string, unknown>)[head];
  if (tail === undefined) return value;
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[tail] : undefined;
}

export function configPath(io: Io): void {
  if (io.json) io.value(ConfigPathOutput, { path: configFile() });
  else io.out(configFile());
}

export function configGet(key: string | undefined, io: Io): void {
  const config = readGlobalConfig();
  if (key !== undefined && !KEY.test(key)) throw usage(`Not a config key: ${key}.`);
  const value = key === undefined ? config : lookup(config, key);
  if (value === undefined) throw new CliError(EXIT.error, 'not_found', `${key} is not set.`);
  if (io.json) {
    io.value(ConfigGetOutput, { ...(key ? { key } : {}), value });
    return;
  }
  if (key !== undefined) {
    io.out(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    return;
  }
  // Every setting, one per line, nested ones by their dotted key.
  const rows: [string, string][] = [];
  const add = (prefix: string, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item))
      for (const [name, inner] of Object.entries(item)) add(prefix ? `${prefix}.${name}` : name, inner);
    else if (item !== undefined) rows.push([prefix, typeof item === 'string' ? item : JSON.stringify(item)]);
  };
  add('', value);
  if (!rows.length) {
    io.out(`No settings yet: Yamori uses its defaults.`);
    io.note(io.style.dim(`Change one with ${io.style.code('yamori config set <key> <value>')}.`));
    return;
  }
  io.out(io.style.rows(rows, { indent: 0, dimLabels: true }));
  io.note(io.style.dim(`\n${tilde(configFile())}`));
}

// `set <key>` with no value removes the key.
export function configSet(key: string, raw: string | undefined, io: Io): void {
  if (!KEY.test(key)) throw usage(`Not a config key: ${key}.`);
  const [head, tail] = key.split('.') as [string, string | undefined];
  const current = readGlobalConfig();
  const value: unknown =
    raw === undefined || raw === '' ? undefined : BOOLEAN_KEYS.has(head) ? { true: true, false: false }[raw] : raw;
  if (raw && BOOLEAN_KEYS.has(head) && value === undefined) throw usage(`${head} is true or false.`);
  let patch: Record<string, unknown>;
  if (tail === undefined) patch = { [head]: value };
  else {
    if (head !== 'providerPaths') throw usage(`Only providerPaths.<claude|codex|cursor> takes a dot: ${key}.`);
    const paths = { ...((current.providerPaths as Record<string, unknown>) ?? {}), [tail]: value };
    if (value === undefined) delete paths[tail];
    patch = { providerPaths: Object.keys(paths).length ? paths : undefined };
  }
  // A known key whose value does not survive the check is refused, not dropped.
  if (value !== undefined && lookup(cleanGlobalConfig({ ...current, ...patch }), key) === undefined)
    throw usage(`Not a valid ${key}: ${raw}.`, hintFor(head));
  const saved = writeGlobalConfig(patch);
  if (io.json) io.value(ConfigGetOutput, { key, value: lookup(saved, key) });
  else
    io.note(
      `${io.style.mark('ok')} ${value === undefined ? `Reset ${io.style.bold(key)} to its default.` : `Set ${io.style.bold(key)} to ${io.style.code(String(value))}.`}`,
    );
}

function hintFor(key: string): string | undefined {
  if (key === 'provider') return 'Use claude, codex, cursor, grok or antigravity.';
  if (key === 'effort') return 'Use low, medium or high (Claude also takes xhigh and max).';
  if (key === 'providerPaths' || key === 'obsidianVault') return 'Give an absolute path.';
  if (key === 'sendSource') return 'Use fallback or never.';
  return undefined;
}
