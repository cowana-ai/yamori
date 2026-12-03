// biome-ignore-all lint/suspicious/noExplicitAny: the agents' own settings files, whose shape Yamori does not own.
// Yamori's hook entries in Claude Code's settings.json and Codex's hooks.json: written
// next to the user's own hooks, replaced in place, taken out on remove. Shared by
// `yamori hook install`, `yamori mcp install` and the extension's Connect agents.
import os from 'node:os';
import path from 'node:path';

export type HookAgent = 'claude' | 'codex';
// grep and read answer the agent; edit tells the map which files changed (no answer).
export type HookEvent = 'grep' | 'read' | 'edit';
export const HOOK_EVENTS: readonly HookEvent[] = ['grep', 'read', 'edit'];
export const DEFAULT_EVENTS: readonly HookEvent[] = HOOK_EVENTS;

// Codex matches tool names by regex; apply_patch is also reported as Edit or Write.
const codexMatcher = (names: string[]) => (names.length === 1 ? `^${names[0]}$` : `^(${names.join('|')})$`);

export function settingsFile(agent: HookAgent, home = os.homedir()): string {
  return agent === 'claude' ? path.join(home, '.claude', 'settings.json') : path.join(home, '.codex', 'hooks.json');
}

// Yamori's own entries: `… yamori … hook` (the CLI or binary), or the extension's
// yamori-hook.js launcher.
const isOurs = (entry: any) =>
  Array.isArray(entry?.hooks) &&
  entry.hooks.some((hook: any) => {
    const command = typeof hook?.command === 'string' ? hook.command.trim() : '';
    const bare = command.replace(/\s+--agent\s+\w+$/, '');
    return /yamori/i.test(bare) && (/\shook$/.test(bare) || /yamori-hook\.js['"]?$/.test(bare));
  });

// The agent's settings with Yamori's hook entries replaced (or removed).
export function withHooks(settings: any, agent: HookAgent, events: HookEvent[], command: string, remove = false): any {
  const next = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const wanted: Record<string, any> = {
    ...(events.length
      ? {
          PostToolUse: {
            matcher:
              agent === 'claude'
                ? [
                    ...(events.includes('grep') ? ['Grep'] : []),
                    ...(events.includes('read') ? ['Read'] : []),
                    ...(events.includes('grep') || events.includes('read') ? ['Bash'] : []),
                    ...(events.includes('edit') ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] : []),
                  ].join('|')
                : codexMatcher([
                    ...(events.includes('grep') || events.includes('read') ? ['Bash'] : []),
                    ...(events.includes('edit') ? ['apply_patch', 'Edit', 'Write'] : []),
                  ]),
            // --agent: the hook gives each agent its own budget (cli/hook.ts POLICY).
            hooks: [{ type: 'command', command: `${command} --agent ${agent}`, timeout: 30 }],
          },
        }
      : {}),
  };
  // UserPromptSubmit too: a prompt hook an earlier version installed is taken out.
  for (const event of ['UserPromptSubmit', 'PostToolUse']) {
    const kept = (Array.isArray(next.hooks[event]) ? next.hooks[event] : []).filter((entry: any) => !isOurs(entry));
    if (!remove && wanted[event]) kept.push(wanted[event]);
    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return next;
}
