// `yamori mcp install <claude|codex|grok|cursor|antigravity>`: registers `npx -y yamori mcp`
// with that agent, through the same code as the extension's "Connect agents" (mcp/install.ts),
// and for Claude Code, Codex, Grok and Antigravity adds Yamori's grep and read hooks
// (`yamori hook`) unless --no-hooks. --print shows the command or config and changes nothing.
import * as z from 'zod/v4';
import { findAgentCli } from '../agentwatch/agent-clis.ts';
import engine from '../engine/engine.cjs';
import { type Agent, applyInstall, installPlan, type Launch } from '../mcp/install.ts';
import { binaryPath } from '../paths.ts';
import { configuredPath } from '../provider/locate.ts';
import { MCP_SERVER_NAME } from '../shared/constants.ts';
import { hookLaunch } from './hook-install.ts';
import { CliError, EXIT, type Io, usage } from './io.ts';

export const AGENTS: readonly Agent[] = ['claude', 'codex', 'grok', 'cursor', 'antigravity'];
const NAMES: Record<Agent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
};
// Agents whose MCP config Yamori edits as a file (no CLI is run).
const FILE_AGENTS = new Set<Agent>(['cursor', 'antigravity']);

export const InstallOutput = z.object({
  agent: z.enum(['claude', 'codex', 'grok', 'cursor', 'antigravity']),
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

// The agent's CLI and what installing Yamori in it does (its own command, or a file).
async function planFor(id: Agent, scope: 'user' | 'project') {
  const cli =
    id === 'grok'
      ? findAgentCli('grok')
      : id === 'claude' || id === 'codex'
        ? await engine.findCLI(id, configuredPath(id).path).catch(() => undefined as string | undefined)
        : undefined;
  const plan = installPlan(launch(), {
    ...(id === 'claude' && cli ? { claude: cli } : {}),
    ...(id === 'codex' && cli ? { codex: cli } : {}),
    ...(id === 'grok' && cli ? { grok: cli } : {}),
    scope,
  });
  const step = id === 'claude' ? plan.claude : id === 'codex' ? plan.codex : id === 'grok' ? plan.grok : undefined;
  return { cli, plan, step };
}
// Yamori's server (and hooks, but for Cursor) put in, or taken out: one line per change.
async function applyFor(
  id: Agent,
  plan: ReturnType<typeof installPlan>,
  step: unknown,
  options: { remove?: boolean; hooks?: boolean; cli?: string },
): Promise<string[]> {
  if (!FILE_AGENTS.has(id) && !step)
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
    ...(id === 'cursor'
      ? {}
      : {
          hooks:
            options.hooks === false
              ? false
              : { command: (options.cli === undefined ? hookLaunch() : hookLaunch(options.cli)).command },
        }),
  });
  if (!results[0])
    throw new CliError(
      EXIT.provider,
      'no_provider',
      id === 'antigravity'
        ? 'Antigravity was not found (no ~/.gemini/antigravity or antigravity-cli folder).'
        : 'Cursor was not found (no ~/.cursor folder).',
      `Install ${NAMES[id]} first.`,
    );
  return results;
}

/** Connect one agent to Yamori as `yamori mcp install <agent>` does (the browser map's Connect).
 * `cli`: Yamori's CLI script for the hooks to run, when the program running this is not it (the
 * browser map's host); '' when there is none here, so the hooks run `npx -y yamori hook`. */
export async function connectAgent(
  agent: string,
  options: { remove?: boolean; hooks?: boolean; cli?: string } = {},
): Promise<string[]> {
  if (!AGENTS.includes(agent as Agent)) throw new Error(`Unknown agent: ${agent}.`);
  const id = agent as Agent;
  const { plan, step } = await planFor(id, 'user');
  return applyFor(id, plan, step, options);
}

export async function installCommand(agent: string, options: InstallOptions, io: Io): Promise<number> {
  if (!AGENTS.includes(agent as Agent))
    throw usage(`Unknown agent: ${agent}.`, 'Use claude, codex, grok, cursor or antigravity.');
  const id = agent as Agent;
  if (options.scope && id !== 'claude') throw usage('--scope is for Claude Code only.');
  if (options.scope && options.scope !== 'user' && options.scope !== 'project')
    throw usage('--scope is user or project.');
  const action = options.remove ? 'remove' : 'install';
  const withHooks = id !== 'cursor' && options.hooks !== false;
  const { cli, plan, step } = await planFor(id, options.scope ?? 'user');

  if (options.print) {
    if (FILE_AGENTS.has(id)) {
      const file = id === 'cursor' ? plan.cursor.file : plan.antigravity.file;
      const entry = options.remove ? undefined : id === 'cursor' ? plan.cursor.entry : plan.antigravity.entry;
      const hooks =
        withHooks && id === 'antigravity' ? { file: plan.antigravity.hooks, command: hookLaunch().command } : undefined;
      if (io.json)
        io.value(InstallOutput, { agent: id, action, changed: false, file, entry, ...(hooks ? { hooks } : {}) });
      else if (options.remove) io.out(`Remove "${MCP_SERVER_NAME}" from mcpServers in ${file}`);
      else {
        io.out(`In ${file}, under "mcpServers":`);
        io.out(JSON.stringify({ [MCP_SERVER_NAME]: entry }, null, 2));
      }
      if (hooks && !io.json)
        io.out(
          `${options.remove ? "and take Yamori's hooks out of" : "and add Yamori's grep and read hooks to"} ${hooks.file}: ${hooks.command}`,
        );
      return EXIT.ok;
    }
    // Shown even when the CLI is not installed, so the command can be copied.
    const shown = installPlan(launch(), { [id]: cli ?? (id === 'grok' ? 'grok' : id), scope: options.scope ?? 'user' });
    const printed = (id === 'claude' ? shown.claude : id === 'codex' ? shown.codex : shown.grok) as NonNullable<
      typeof step
    >;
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

  const results = await applyFor(id, plan, step, options);
  const [result] = results as [string];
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
    if (id === 'grok' && results.some((line) => /hooks added/.test(line)))
      io.note(io.style.dim('Grok runs these hooks in folders you trust: run /hooks-trust in Grok once per project.'));
    if (withHooks && /npx/.test(hookLaunch().command)) io.note(hookLaunch().note ?? '');
  }
  return EXIT.ok;
}
