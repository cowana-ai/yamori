// The CLIs of the agents Yamori reads but does not run for its own words: Grok's `grok` and
// Antigravity's `agy`. Found on PATH or where their installers put them, for resuming a
// session in a terminal and for registering Yamori's MCP server with them. Nothing here runs
// them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type CliAgent = 'grok' | 'antigravity';
export const CLI_NAMES: Record<CliAgent, string> = { grok: 'grok', antigravity: 'agy' };

/** The agent's CLI, or undefined when it is not installed. */
export function findAgentCli(
  agent: CliAgent,
  { env = process.env, home = os.homedir(), platform = process.platform } = {},
): string | undefined {
  const windows = platform === 'win32';
  const name = CLI_NAMES[agent];
  const names = windows ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  const dirs = [
    // Grok's installer keeps its binary in its own home.
    ...(agent === 'grok' ? [path.join(env.GROK_HOME || path.join(home, '.grok'), 'bin')] : []),
    ...String(env.PATH || env.Path || '')
      .split(path.delimiter)
      .filter(Boolean),
    path.join(home, '.local', 'bin'),
    ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
  ].filter((dir) => path.isAbsolute(dir));
  for (const dir of [...new Set(dirs)])
    for (const file of names) {
      const candidate = path.join(dir, file);
      try {
        if (fs.statSync(candidate).isFile()) {
          fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK);
          return candidate;
        }
      } catch {
        /* Not here. */
      }
    }
  return undefined;
}
