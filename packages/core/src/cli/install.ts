// `yamori mcp install <claude|codex|cursor>`: registers `npx -y yamori mcp` with that
// agent, through the same code as the extension's "Connect agents" (mcp/install.ts), and
// for Claude Code and Codex adds Yamori's grep and read hooks (`yamori hook`) unless
// --no-hooks. --print shows the command or config and changes nothing.
import * as z from 'zod/v4';
import engine from '../engine/engine.cjs';
import { type Agent, applyInstall, installPlan, type Launch } from '../mcp/install.ts';
import { binaryPath } from '../paths.ts';
import { configuredPath } from '../provider/locate.ts';
import { MCP_SERVER_NAME } from '../shared/constants.ts';
import { hookLaunch } from './hook-install.ts';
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
  results: z.array(z.string()).optional(),
  hooks: z.object({ file: z.string(), command: z.string() }).optional(),
});

export interface InstallOptions {
  print?: boolean;
  scope?: 'user' | 'project';
  remove?: boolean;
  // commander's --no-hooks: false. Hooks are on by default.
  hooks?: boolean;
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
  const withHooks = id !== 'cursor' && options.hooks !== false;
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
    const hooks = withHooks ? { file: printed.hooks, command: hookLaunch().command } : undefined;
    if (io.json) io.value(InstallOutput, { agent: id, action, changed: false, command, ...(hooks ? { hooks } : {}) });
    else {
      io.out(command.map(quote).join(' '));
      if (hooks)
        io.out(
          `${options.remove ? "and take Yamori's hooks out of" : "and add Yamori's grep and read hooks to"} ${hooks.file}: ${hooks.command}`,
        );
    }
    return EXIT.ok;
  }

  if (id !== 'cursor' && !step)
    throw new CliError(
      EXIT.provider,
      'no_provider',
      `${NAMES[id]} was not found.`,
      'Install it, or run `yamori doctor`.',
    );
  const results = await applyInstall(plan, {
    run: (program, args, input, opts) => engine.runProcess(program, args, input, opts),
    remove: !!options.remove,
    only: [id],
    ...(id === 'cursor' ? {} : { hooks: options.hooks === false ? false : { command: hookLaunch().command } }),
  });
  const [result] = results;
  if (!result)
    throw new CliError(
      EXIT.provider,
      'no_provider',
      'Cursor was not found (no ~/.cursor folder).',
      'Install Cursor first.',
    );
  const changed = /: (connected|disconnected)$/.test(result);
  if (io.json) io.value(InstallOutput, { agent: id, action, changed, result, results });
  else
    for (const line of results) {
      // "Claude Code: connected" → "✓ Claude Code connected"; anything else is a warning.
      const [, name = line, state = ''] = /^(.*?): (.*)$/.exec(line) ?? [];
      const ok = /^(connected|disconnected|hooks added|hooks removed)$/.test(state);
      io.out(`${io.style.mark(ok ? 'ok' : 'warn')} ${io.style.bold(name)} ${state}`.trimEnd());
    }
  if (!changed) return EXIT.error;
  if (!options.remove) {
    io.note(io.style.dim(`\nNext: start a new ${NAMES[id]} session to use Yamori's tools.`));
    if (id === 'codex' && results.some((line) => /hooks added/.test(line)))
      io.note(io.style.dim('Codex asks you to trust a new hook once: open /hooks in Codex.'));
    if (withHooks && /npx/.test(hookLaunch().command)) io.note(hookLaunch().note ?? '');
  }
  return EXIT.ok;
}
