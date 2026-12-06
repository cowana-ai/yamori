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
    return /yamori/i.test(command) && (/\shook$/.test(command) || /yamori-hook\.js['"]?$/.test(command));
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
            hooks: [{ type: 'command', command, timeout: 30 }],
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

// Yamori history's hooks (`yamori hook history`, Claude Code only): their own entries,
// added and taken out on their own, so `yamori hook install` never turns history on.
const isHistory = (entry: any) =>
  Array.isArray(entry?.hooks) &&
  entry.hooks.some((hook: any) => {
    const command = typeof hook?.command === 'string' ? hook.command.trim() : '';
    return /yamori/i.test(command) && /\shook['"]?\s+history$/.test(command);
  });
export const HISTORY_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit|Bash';

/** Claude Code's settings with Yamori history's PostToolUse and Stop hooks added (or removed). */
export function withHistoryHooks(settings: any, command: string, remove = false): any {
  const next = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const hook = { type: 'command', command, timeout: 30 };
  const wanted: Record<string, any> = {
    PostToolUse: { matcher: HISTORY_TOOLS, hooks: [hook] },
    Stop: { hooks: [hook] },
  };
  for (const event of ['PostToolUse', 'Stop']) {
    const kept = (Array.isArray(next.hooks[event]) ? next.hooks[event] : []).filter((entry: any) => !isHistory(entry));
    if (!remove) kept.push(wanted[event]);
    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return next;
}
