// "Yamori 0.3.0 is out": the CLI says when a newer version is published, with the command
// that updates this copy (npm, Homebrew or the single-file binary). At most one request a day
// to the npm registry (the package's latest version; nothing about you or your project), and
// the notice at most once a day per version. Never for agents (`yamori mcp`, `find`, `hook`
// do not come here), with --json or --quiet, when stderr is not a terminal, in CI, from a
// source checkout or npx, or when turned off (YAMORI_NO_UPDATE_CHECK=1, or
// `yamori config set updateCheck false`).
import fs from 'node:fs';
import path from 'node:path';
import { readGlobalConfig } from '../config/global-config.ts';
import { binaryPath, homeDir, VERSION } from '../paths.ts';

const DAY = 24 * 3600_000;
export const REGISTRY_LATEST = 'https://registry.npmjs.org/yamori/latest';

interface Cache {
  checkedAt?: number;
  latest?: string;
  notified?: string;
  notifiedAt?: number;
}
const cacheFile = () => path.join(homeDir(), 'update-check.json');
function readCache(file: string): Cache {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
}
function writeCache(file: string, cache: Cache): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(cache)}\n`);
  } catch {
    /* Next time. */
  }
}

// 1.2.3 > 1.2.2; a pre-release (1.3.0-beta.1) is never offered.
export function newer(latest: string, current: string): boolean {
  const parts = (version: string) => (/^\d+\.\d+\.\d+$/.test(version) ? version.split('.').map(Number) : undefined);
  const a = parts(latest),
    b = parts(current.replace(/-.*$/, ''));
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

// How this copy was installed, and so how it updates; undefined: a copy that does not
// update itself this way (a source checkout, npx's cache).
export function updateCommand(
  argv1: string | undefined = process.argv[1],
  binary: string | undefined = binaryPath(),
): string | undefined {
  const where = (() => {
    try {
      return fs.realpathSync(binary ?? argv1 ?? '');
    } catch {
      return binary ?? argv1 ?? '';
    }
  })().replaceAll('\\', '/');
  // Homebrew installs the binary; an npm install can sit in Homebrew's folder too (its Node).
  if (binary && /\/(Cellar|homebrew|linuxbrew)\//i.test(where)) return 'brew upgrade yamori';
  if (binary) return 'download it from https://github.com/cowana-ai/yamori/releases/latest';
  if (where.includes('/_npx/')) return undefined;
  if (where.includes('/node_modules/yamori/')) return 'npm i -g yamori@latest';
  return undefined;
}

export interface UpdateCheckOptions {
  argv: string[];
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  now?: number;
  current?: string;
  command?: string | undefined;
  fetchLatest?: () => Promise<string | undefined>;
  file?: string;
  configUpdateCheck?: boolean | undefined;
}

async function registryLatest(): Promise<string | undefined> {
  const response = await fetch(REGISTRY_LATEST, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) return undefined;
  const value = (await response.json()) as { version?: unknown };
  return typeof value.version === 'string' ? value.version : undefined;
}

/**
 * Starts the check (a request only when the last one is a day old) and returns a function
 * that, after the command, gives the notice to print, if any (waiting at most `waitMs` for a
 * request still on its way). Undefined when the check does not run at all.
 */
export function startUpdateCheck(
  options: UpdateCheckOptions,
): ((waitMs?: number) => Promise<string | undefined>) | undefined {
  const { argv, env, isTTY } = options;
  const off =
    !isTTY ||
    env.CI ||
    env.YAMORI_NO_UPDATE_CHECK ||
    argv.includes('--json') ||
    argv.includes('--quiet') ||
    (options.configUpdateCheck ?? readGlobalConfig().updateCheck) === false;
  const command = 'command' in options ? options.command : updateCommand();
  if (off || !command) return undefined;
  const now = options.now ?? Date.now();
  const current = options.current ?? VERSION;
  const file = options.file ?? cacheFile();
  let cache = readCache(file);
  let refresh: Promise<void> = Promise.resolve();
  if (!cache.checkedAt || now - cache.checkedAt >= DAY) {
    refresh = (options.fetchLatest ?? registryLatest)()
      .then((latest) => {
        cache = { ...readCache(file), checkedAt: now, ...(latest ? { latest } : {}) };
        writeCache(file, cache);
      })
      .catch(() => {
        // Offline or refused: not asked again until tomorrow.
        cache = { ...readCache(file), checkedAt: now };
        writeCache(file, cache);
      });
  }
  return async (waitMs = 300) => {
    await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
    const latest = cache.latest;
    if (!latest || !newer(latest, current)) return undefined;
    if (cache.notified === latest && cache.notifiedAt && now - cache.notifiedAt < DAY) return undefined;
    writeCache(file, { ...cache, notified: latest, notifiedAt: now });
    return `Yamori ${latest} is out (you have ${current}). To update: ${command}`;
  };
}
