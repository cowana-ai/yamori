// biome-ignore-all lint/suspicious/noExplicitAny: the agents' own settings files, whose shape Yamori does not own.
// Registering Yamori's MCP server with the user's own Claude Code, Codex, Grok, Cursor and
// Antigravity (its editor and CLI share ~/.gemini/config/mcp_config.json).
// Shared by the extension's "Connect agents" (its launcher in global storage) and
// `yamori mcp install` (`npx -y yamori mcp`). An existing `yamori` entry is replaced in
// place, never added twice; what earlier versions wrote is cleaned up, never created.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MCP_SERVER_NAME } from '../shared/constants.ts';
import { DEFAULT_EVENTS, type HookAgent, type HookEvent, hookSettings } from './hooks-config.ts';

export interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}
export type Agent = 'claude' | 'codex' | 'grok' | 'cursor' | 'antigravity';
export interface CliStep {
  cli: string;
  add: string[];
  remove: string[];
  legacy: { instructions: string; settings?: string };
  // Where the agent keeps hooks: Claude Code's settings.json, Codex's hooks.json.
  hooks: string;
}
export interface InstallPlan {
  claude?: CliStep;
  codex?: CliStep;
  grok?: CliStep;
  cursor: { dir: string; file: string; entry: { command: string; args: string[]; env?: Record<string, string> } };
  // Antigravity is installed when one of its homes is there; its MCP config and hooks are files.
  antigravity: {
    homes: string[];
    file: string;
    hooks: string;
    entry: { command: string; args: string[]; env?: Record<string, string> };
  };
}

// What each agent's own CLI is asked to do, or which file is changed: shown (--print)
// before anything changes.
export function installPlan(
  launch: Launch,
  {
    claude,
    codex,
    grok,
    home = os.homedir(),
    scope = 'user',
  }: { claude?: string; codex?: string; grok?: string; home?: string; scope?: 'user' | 'project' } = {},
): InstallPlan {
  const pairs = Object.entries(launch.env ?? {}).map(([key, value]) => `${key}=${value}`);
  return {
    ...(claude
      ? {
          claude: {
            cli: claude,
            add: [
              'mcp',
              'add',
              '--scope',
              scope,
              MCP_SERVER_NAME,
              ...pairs.flatMap((pair) => ['-e', pair]),
              '--',
              launch.command,
              ...launch.args,
            ],
            remove: ['mcp', 'remove', '--scope', scope, MCP_SERVER_NAME],
            hooks: path.join(home, '.claude', 'settings.json'),
            // Earlier versions also wrote these; install and remove clean them up.
            legacy: {
              settings: path.join(home, '.claude', 'settings.json'),
              instructions: path.join(home, '.claude', 'CLAUDE.md'),
            },
          },
        }
      : {}),
    ...(codex
      ? {
          codex: {
            cli: codex,
            add: [
              'mcp',
              'add',
              MCP_SERVER_NAME,
              ...pairs.flatMap((pair) => ['--env', pair]),
              '--',
              launch.command,
              ...launch.args,
            ],
            remove: ['mcp', 'remove', MCP_SERVER_NAME],
            hooks: path.join(home, '.codex', 'hooks.json'),
            legacy: { instructions: path.join(home, '.codex', 'AGENTS.md') },
          },
        }
      : {}),
    ...(grok
      ? {
          grok: {
            cli: grok,
            // Its options go before the server's name; the command after --.
            add: [
              'mcp',
              'add',
              ...pairs.flatMap((pair) => ['-e', pair]),
              MCP_SERVER_NAME,
              '--',
              launch.command,
              ...launch.args,
            ],
            remove: ['mcp', 'remove', MCP_SERVER_NAME],
            hooks: path.join(home, '.grok', 'hooks', 'yamori.json'),
            legacy: { instructions: path.join(home, '.grok', 'AGENTS.md') },
          },
        }
      : {}),
    cursor: {
      dir: path.join(home, '.cursor'),
      file: path.join(home, '.cursor', 'mcp.json'),
      entry: {
        command: launch.command,
        args: launch.args,
        ...(launch.env && Object.keys(launch.env).length ? { env: launch.env } : {}),
      },
    },
    antigravity: {
      homes: [path.join(home, '.gemini', 'antigravity'), path.join(home, '.gemini', 'antigravity-cli')],
      file: path.join(home, '.gemini', 'config', 'mcp_config.json'),
      hooks: path.join(home, '.gemini', 'config', 'hooks.json'),
      entry: {
        command: launch.command,
        args: launch.args,
        ...(launch.env && Object.keys(launch.env).length ? { env: launch.env } : {}),
      },
    },
  };
}

// The marked rules block an earlier version added to an instructions file.
export function stripRulesBlock(text: string): string {
  const clean = String(text || '')
    .replace(/\n?<!-- yamori:start[^>]*-->[\s\S]*?<!-- yamori:end -->\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  return clean ? `${clean}\n` : '';
}

// Hooks an earlier version added to Claude Code's settings.json, recognised by the
// launcher's file name.
export function stripHooks(settings: any, marker: string): any {
  const next = { ...(settings || {}) };
  const all = { ...(next.hooks || {}) };
  for (const event of Object.keys(all)) {
    all[event] = (all[event] || [])
      .map((group: any) => ({
        ...group,
        hooks: (group.hooks || []).filter((hook: any) => !String(hook.command || '').includes(marker)),
      }))
      .filter((group: any) => group.hooks.length);
    if (!all[event].length) delete all[event];
  }
  if (Object.keys(all).length) next.hooks = all;
  else delete next.hooks;
  return next;
}

export type Runner = (cli: string, args: string[], input: string, options: { timeout: number }) => Promise<unknown>;

// Yamori's hooks with an agent: what they run (`yamori hook`, or the extension's
// launcher) and which tool calls they answer. false takes them out.
export interface HookSpec {
  command: string;
  events?: HookEvent[];
}

// Writes (or takes out) Yamori's hook entries in an agent's hook file, keeping the
// user's own. Returns whether the file changed.
export async function applyHooks(file: string, agent: HookAgent, hooks: HookSpec | false): Promise<boolean> {
  const before = await fs.readFile(file, 'utf8').catch(() => undefined);
  let current: any = {};
  if (before !== undefined)
    try {
      current = JSON.parse(before);
    } catch {
      throw new Error(`${file} is not valid JSON; hooks not changed`);
    }
  const next = hooks
    ? hookSettings(agent, current, hooks.events ?? [...DEFAULT_EVENTS], hooks.command)
    : hookSettings(agent, current, [], '', true);
  const after = `${JSON.stringify(next, null, 2)}\n`;
  if (before === undefined ? !hooks : after === before) return false;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, after);
  await fs.rename(temp, file);
  return true;
}

// Carries the plan out: for each agent, the old entry is removed and (unless removing)
// the new one added; Cursor's mcp.json is edited in place, only when Cursor is
// installed. Returns one line per agent, such as "Codex: connected".
export async function applyInstall(
  plan: InstallPlan,
  {
    run,
    remove = false,
    only,
    legacyMarker = 'yamori-mcp.js',
    hooks,
  }: { run: Runner; remove?: boolean; only?: Agent[]; legacyMarker?: string; hooks?: HookSpec | false },
): Promise<string[]> {
  const results: string[] = [];
  const wanted = (agent: Agent) => !only || only.includes(agent);
  const clean = async (file: string, change: (text: string) => string) => {
    const before = await fs.readFile(file, 'utf8').catch(() => undefined);
    if (before === undefined) return;
    let after: string;
    try {
      after = change(before);
    } catch {
      return;
    }
    if (after !== before) await fs.writeFile(file, after);
  };
  for (const [agent, name, step] of [
    ['claude', 'Claude Code', plan.claude],
    ['codex', 'Codex', plan.codex],
    ['grok', 'Grok', plan.grok],
  ] as const) {
    if (!wanted(agent)) continue;
    if (!step) {
      // Grok is said only when asked for by name: most people connecting have no Grok.
      if (agent !== 'grok' || only?.includes('grok')) results.push(`${name}: not installed`);
      continue;
    }
    try {
      await run(step.cli, step.remove, '', { timeout: 20000 }).catch(() => {});
      if (!remove) await run(step.cli, step.add, '', { timeout: 20000 });
      await clean(step.legacy.instructions, stripRulesBlock);
      if (step.legacy.settings)
        await clean(
          step.legacy.settings,
          (text) => `${JSON.stringify(stripHooks(JSON.parse(text), legacyMarker), null, 2)}\n`,
        );
      results.push(`${name}${remove ? ': disconnected' : ': connected'}`);
      // Hooks after the server (and after cleaning what earlier versions wrote): on
      // connect when asked, out on disconnect or when turned off.
      if (hooks !== undefined || remove)
        try {
          const changed = await applyHooks(step.hooks, agent, remove ? false : (hooks as HookSpec | false));
          if (changed) results.push(`${name}: ${!remove && hooks ? 'hooks added' : 'hooks removed'}`);
        } catch (error) {
          results.push(`${name}: hooks not changed (${String((error as Error)?.message || error).slice(0, 160)})`);
        }
    } catch (error) {
      results.push(
        `${name}: ${String((error as Error)?.message || error)
          .split('\n')[0]
          ?.slice(0, 200)}`,
      );
    }
  }
  if (
    wanted('cursor') &&
    (await fs.stat(plan.cursor.dir).then(
      (stat) => stat.isDirectory(),
      () => false,
    ))
  ) {
    try {
      const before = await fs.readFile(plan.cursor.file, 'utf8').catch(() => undefined);
      const config = before === undefined ? {} : JSON.parse(before);
      const servers = { ...(config.mcpServers || {}) };
      if (remove) delete servers[MCP_SERVER_NAME];
      else servers[MCP_SERVER_NAME] = plan.cursor.entry;
      const after = `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`;
      if (after !== before && !(before === undefined && remove)) await fs.writeFile(plan.cursor.file, after);
      results.push(`Cursor${remove ? ': disconnected' : ': connected'}`);
    } catch (error) {
      results.push(
        `Cursor: ${String((error as Error)?.message || error)
          .split('\n')[0]
          ?.slice(0, 200)}`,
      );
    }
  }
  if (
    wanted('antigravity') &&
    (
      await Promise.all(
        plan.antigravity.homes.map((dir) =>
          fs.stat(dir).then(
            (stat) => stat.isDirectory(),
            () => false,
          ),
        ),
      )
    ).some(Boolean)
  ) {
    try {
      // An empty file (Antigravity makes one) is an empty config.
      const before = await fs.readFile(plan.antigravity.file, 'utf8').catch(() => undefined);
      const config = before?.trim() ? JSON.parse(before) : {};
      const servers = { ...(config.mcpServers || {}) };
      if (remove) delete servers[MCP_SERVER_NAME];
      else servers[MCP_SERVER_NAME] = plan.antigravity.entry;
      const after = `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`;
      if (after !== before && !(before === undefined && remove)) {
        await fs.mkdir(path.dirname(plan.antigravity.file), { recursive: true });
        await fs.writeFile(plan.antigravity.file, after);
      }
      results.push(`Antigravity${remove ? ': disconnected' : ': connected'}`);
      if (hooks !== undefined || remove)
        try {
          const changed = await applyHooks(
            plan.antigravity.hooks,
            'antigravity',
            remove ? false : (hooks as HookSpec | false),
          );
          if (changed) results.push(`Antigravity: ${!remove && hooks ? 'hooks added' : 'hooks removed'}`);
        } catch (error) {
          results.push(`Antigravity: hooks not changed (${String((error as Error)?.message || error).slice(0, 160)})`);
        }
    } catch (error) {
      results.push(
        `Antigravity: ${String((error as Error)?.message || error)
          .split('\n')[0]
          ?.slice(0, 200)}`,
      );
    }
  }
  return results;
}
