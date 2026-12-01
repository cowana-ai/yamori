// `yamori mcp install <claude|codex|cursor>`: registers `npx -y yamori mcp` with that
// agent, through the same code as the extension's "Connect agents" (mcp/install.ts).
// --print shows the command or config and changes nothing.
import * as z from 'zod/v4';
import engine from '../engine/engine.cjs';
import { type Agent, applyInstall, installPlan, type Launch } from '../mcp/install.ts';
import { binaryPath } from '../paths.ts';
import { configuredPath } from '../provider/locate.ts';
import { MCP_SERVER_NAME } from '../shared/constants.ts';
import { CliError, EXIT, type Io, usage } from './io.ts';

export const AGENTS: readonly Agent[] = ['claude', 'codex', 'cursor'];
const NAMES: Record<Agent, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };

export const InstallOutput = z.object({
  agent: z.enum(['claude', 'codex', 'cursor']),
  action: z.enum(['install', 'remove']),
  changed: z.boolean(),
  command: z.array(z.string()).optional(),
  file: z.string().optional(),
  entry: z.unknown().optional(),
  result: z.string().optional(),
});

export interface InstallOptions {
  print?: boolean;
  scope?: 'user' | 'project';
  remove?: boolean;
}

// What agents start: npx fetches the published package. Windows needs cmd for npx.
export function npxLaunch(platform: NodeJS.Platform = process.platform): Launch {
  const args = ['-y', 'yamori', 'mcp'];
  return platform === 'win32' ? { command: 'cmd', args: ['/c', 'npx', ...args] } : { command: 'npx', args };
}

// What agents start: the binary itself when this is the single-file binary (no Node
// needed), else npx.
export function launch(binary: string | undefined = binaryPath()): Launch {
  return binary ? { command: binary, args: ['mcp'] } : npxLaunch();
}

const quote = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

export async function installCommand(agent: string, options: InstallOptions, io: Io): Promise<number> {
  if (!AGENTS.includes(agent as Agent)) throw usage(`Unknown agent: ${agent}.`, 'Use claude, codex or cursor.');
  const id = agent as Agent;
  if (options.scope && id !== 'claude') throw usage('--scope is for Claude Code only.');
  if (options.scope && options.scope !== 'user' && options.scope !== 'project')
    throw usage('--scope is user or project.');
  const action = options.remove ? 'remove' : 'install';
  const cli =
    id === 'cursor'
      ? undefined
      : await engine.findCLI(id, configuredPath(id).path).catch(() => undefined as string | undefined);
  const plan = installPlan(launch(), {
    ...(id === 'claude' && cli ? { claude: cli } : {}),
    ...(id === 'codex' && cli ? { codex: cli } : {}),
    scope: options.scope ?? 'user',
  });
  const step = id === 'claude' ? plan.claude : id === 'codex' ? plan.codex : undefined;

  if (options.print) {
    if (id === 'cursor') {
      const entry = options.remove ? undefined : plan.cursor.entry;
      if (io.json) io.value(InstallOutput, { agent: id, action, changed: false, file: plan.cursor.file, entry });
      else if (options.remove) io.out(`Remove "${MCP_SERVER_NAME}" from mcpServers in ${plan.cursor.file}`);
      else {
        io.out(`In ${plan.cursor.file}, under "mcpServers":`);
        io.out(JSON.stringify({ [MCP_SERVER_NAME]: entry }, null, 2));
      }
      return EXIT.ok;
    }
    // Shown even when the CLI is not installed, so the command can be copied.
    const shown = installPlan(launch(), { [id]: cli ?? id, scope: options.scope ?? 'user' });
    const printed = (id === 'claude' ? shown.claude : shown.codex) as NonNullable<typeof step>;
    const command = [printed.cli, ...(options.remove ? printed.remove : printed.add)];
    if (io.json) io.value(InstallOutput, { agent: id, action, changed: false, command });
    else io.out(command.map(quote).join(' '));
    return EXIT.ok;
  }

  if (id !== 'cursor' && !step)
    throw new CliError(
      EXIT.provider,
      'no_provider',
      `${NAMES[id]} was not found.`,
      'Install it, or run `yamori doctor`.',
    );
  const [result] = await applyInstall(plan, {
    run: (program, args, input, opts) => engine.runProcess(program, args, input, opts),
    remove: !!options.remove,
    only: [id],
    // The local agent's nudge line (CLAUDE.md / AGENTS.md) and Claude Code prompt hook.
    nudges: true,
  });
  if (!result)
    throw new CliError(
      EXIT.provider,
      'no_provider',
      'Cursor was not found (no ~/.cursor folder).',
      'Install Cursor first.',
    );
  const changed = /: (connected|disconnected)$/.test(result);
  if (io.json) io.value(InstallOutput, { agent: id, action, changed, result });
  else io.out(result);
  if (!changed) return EXIT.error;
  if (!options.remove) io.note(`Start a new ${NAMES[id]} session to use Yamori's tools.`);
  return EXIT.ok;
}
