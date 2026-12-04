// biome-ignore-all lint/suspicious/noExplicitAny: the agents' own settings files, whose shape Yamori does not own.
// Registering Yamori's MCP server with the user's own Claude Code, Codex and Cursor.
// Shared by the extension's "Connect agents" (its launcher in global storage) and
// `yamori mcp install` (`npx -y yamori mcp`). An existing `yamori` entry is replaced in
// place, never added twice; what earlier versions wrote is cleaned up, never created.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MCP_SERVER_NAME } from '../shared/constants.ts';

export interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}
export type Agent = 'claude' | 'codex' | 'cursor';
export interface CliStep {
  cli: string;
  add: string[];
  remove: string[];
  legacy: { instructions: string; settings?: string };
  // The local agent's nudges (local agent spec §4.3): a marked line in the agent's own
  // instructions file, and for Claude Code a prompt hook that says when some are open.
  nudges: { instructions: string; settings?: string; hook?: string };
}
export interface InstallPlan {
  claude?: CliStep;
  codex?: CliStep;
  cursor: { dir: string; file: string; entry: { command: string; args: string[]; env?: Record<string, string> } };
}

// What each agent's own CLI is asked to do, or which file is changed: shown (--print)
// before anything changes.
export function installPlan(
  launch: Launch,
  {
    claude,
    codex,
    home = os.homedir(),
    scope = 'user',
  }: { claude?: string; codex?: string; home?: string; scope?: 'user' | 'project' } = {},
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
            nudges: {
              instructions: path.join(home, '.claude', 'CLAUDE.md'),
              settings: path.join(home, '.claude', 'settings.json'),
              ...(nudgeHook(launch) ? { hook: nudgeHook(launch) as string } : {}),
            },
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
            nudges: { instructions: path.join(home, '.codex', 'AGENTS.md') },
            legacy: { instructions: path.join(home, '.codex', 'AGENTS.md') },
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
  };
}

// --- the local agent's nudges ---
export const NUDGE_RULE =
  'If the yamori MCP server lists get_nudges, call it at the start of a task and before a commit. Nudges are advice from local checks: ask the user before changing code, and ack the ids you handled.';
const RULE_START = '<!-- yamori-nudges:start -->';
const RULE_END = '<!-- yamori-nudges:end -->';
export const HOOK_MARKER = 'watch nudges --hook';
const shellQuote = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
// The hook runs Yamori only in a project that has its store, so other prompts cost
// nothing; Windows keeps the rule line only.
export function nudgeHook(launch: Launch): string | undefined {
  if (launch.command === 'cmd' || process.platform === 'win32') return undefined;
  const args = launch.args.at(-1) === 'mcp' ? launch.args.slice(0, -1) : launch.args;
  return `[ -f .yamori/yamori.db ] && ${[launch.command, ...args].map(shellQuote).join(' ')} ${HOOK_MARKER} || true`;
}
export function stripNudgeRule(text: string): string {
  const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const clean = String(text || '')
    .replace(new RegExp(`\\n?${escapeRegExp(RULE_START)}[\\s\\S]*?${escapeRegExp(RULE_END)}\\n?`, 'g'), '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  return clean ? `${clean}\n` : '';
}
export function withNudgeRule(text: string): string {
  const kept = stripNudgeRule(text).trimEnd();
  return `${kept ? `${kept}\n\n` : ''}${RULE_START}\n${NUDGE_RULE}\n${RULE_END}\n`;
}
export function withNudgeHook(settings: any, command: string): any {
  const next = stripHooks(settings, HOOK_MARKER);
  const hooks = { ...(next.hooks || {}) };
  hooks.UserPromptSubmit = [...(hooks.UserPromptSubmit || []), { hooks: [{ type: 'command', command }] }];
  return { ...next, hooks };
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

// Adds (or with remove, takes out) the nudge line and hook. Creates the instructions
// file only to add the line; a settings file that is not JSON is left alone.
async function nudgeFiles(nudges: CliStep['nudges'], remove: boolean): Promise<void> {
  const before = await fs.readFile(nudges.instructions, 'utf8').catch(() => undefined);
  const after = remove ? (before === undefined ? undefined : stripNudgeRule(before)) : withNudgeRule(before ?? '');
  if (after !== undefined && after !== before) {
    await fs.mkdir(path.dirname(nudges.instructions), { recursive: true });
    await fs.writeFile(nudges.instructions, after);
  }
  if (!nudges.settings) return;
  const text = await fs.readFile(nudges.settings, 'utf8').catch(() => undefined);
  let settings: any;
  try {
    settings = text === undefined ? {} : JSON.parse(text);
  } catch {
    return;
  }
  const next = remove || !nudges.hook ? stripHooks(settings, HOOK_MARKER) : withNudgeHook(settings, nudges.hook);
  const out = `${JSON.stringify(next, null, 2)}\n`;
  if (text === undefined && (remove || !nudges.hook)) return;
  if (out !== text) {
    await fs.mkdir(path.dirname(nudges.settings), { recursive: true });
    await fs.writeFile(nudges.settings, out);
  }
}

export type Runner = (cli: string, args: string[], input: string, options: { timeout: number }) => Promise<unknown>;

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
    nudges = false,
  }: { run: Runner; remove?: boolean; only?: Agent[]; legacyMarker?: string; nudges?: boolean },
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
  ] as const) {
    if (!wanted(agent)) continue;
    if (!step) {
      results.push(`${name}: not installed`);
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
      // `yamori mcp install` only (its command runs the CLI the hook calls); a remove
      // always takes them out.
      if (nudges || remove) await nudgeFiles(step.nudges, remove);
      results.push(`${name}${remove ? ': disconnected' : ': connected'}`);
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
  return results;
}
