// biome-ignore-all lint/suspicious/noExplicitAny: the agents' own settings files, whose shape Yamori does not own.
// Yamori's hook entries in Claude Code's settings.json, Codex's hooks.json, Grok's own hook file
// (~/.grok/hooks/yamori.json) and Antigravity's hooks.json (~/.gemini/config, a "yamori" entry):
// written next to the user's own hooks, replaced in place, taken out on remove. Shared by
// `yamori hook install`, `yamori mcp install` and the extension's Connect agents.
import os from 'node:os';
import path from 'node:path';

export type HookAgent = 'claude' | 'codex' | 'grok' | 'antigravity';
// grep and read answer the agent; edit tells the map which files changed (no answer).
export type HookEvent = 'grep' | 'read' | 'edit';
export const HOOK_EVENTS: readonly HookEvent[] = ['grep', 'read', 'edit'];
export const DEFAULT_EVENTS: readonly HookEvent[] = HOOK_EVENTS;

// Codex matches tool names by regex; apply_patch is also reported as Edit or Write.
const codexMatcher = (names: string[]) => (names.length === 1 ? `^${names[0]}$` : `^(${names.join('|')})$`);

export function settingsFile(agent: HookAgent, home = os.homedir()): string {
  if (agent === 'grok') return path.join(home, '.grok', 'hooks', 'yamori.json');
  if (agent === 'antigravity') return path.join(home, '.gemini', 'config', 'hooks.json');
  return agent === 'claude' ? path.join(home, '.claude', 'settings.json') : path.join(home, '.codex', 'hooks.json');
}

// Grok's own tool names (its hook files match those, and Claude's as aliases).
const grokMatcher = (events: HookEvent[]) =>
  [
    ...(events.includes('grep') ? ['grep'] : []),
    ...(events.includes('read') ? ['read_file'] : []),
    ...(events.includes('grep') || events.includes('read') ? ['run_terminal_command'] : []),
    ...(events.includes('edit') ? ['search_replace', 'hashline_edit', 'write'] : []),
  ].join('|');
// Antigravity's tools: a regex on its tool names.
const antigravityMatcher = (events: HookEvent[]) =>
  [
    ...(events.includes('grep') ? ['grep_search'] : []),
    ...(events.includes('read') ? ['read_file', 'view_file'] : []),
    ...(events.includes('grep') || events.includes('read') ? ['run_command'] : []),
    ...(events.includes('edit')
      ? ['edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']
      : []),
  ].join('|');
export const ANTIGRAVITY_HOOK = 'yamori';

/** Antigravity's hooks.json with Yamori's named entry: after a tool, and before the next model
 * call to hand the answer over (Antigravity cannot add to a tool's result). */
export function withAntigravityHooks(config: any, events: HookEvent[], command: string, remove = false): any {
  const next = config && typeof config === 'object' && !Array.isArray(config) ? structuredClone(config) : {};
  delete next[ANTIGRAVITY_HOOK];
  if (!remove && events.length)
    next[ANTIGRAVITY_HOOK] = {
      PostToolUse: [{ matcher: antigravityMatcher(events), hooks: [{ type: 'command', command, timeout: 30 }] }],
      ...(events.includes('grep') || events.includes('read')
        ? { PreInvocation: [{ type: 'command', command, timeout: 10 }] }
        : {}),
    };
  return next;
}

// Yamori's own entries: `… yamori … hook` (the CLI or binary), or the extension's
// yamori-hook.js launcher.
const isOurs = (entry: any) =>
  Array.isArray(entry?.hooks) &&
  entry.hooks.some((hook: any) => {
    const command = typeof hook?.command === 'string' ? hook.command.trim() : '';
    return /yamori/i.test(command) && (/\shook$/.test(command) || /yamori-hook\.js['"]?$/.test(command));
  });

/** Whether Yamori's hook entries are in settings shaped like Claude Code's (Codex's and Grok's too). */
export function hasYamoriHooks(settings: any): boolean {
  const hooks = settings?.hooks;
  return !!hooks && typeof hooks === 'object' && Array.isArray(hooks.PostToolUse) && hooks.PostToolUse.some(isOurs);
}

// The agent's settings with Yamori's hook entries replaced (or removed).
export function withHooks(settings: any, agent: HookAgent, events: HookEvent[], command: string, remove = false): any {
  const next = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const wanted: Record<string, any> = {
    ...(events.length
      ? {
          PostToolUse: {
            matcher:
              agent === 'grok'
                ? grokMatcher(events)
                : agent === 'claude'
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

/** The agent's hook settings with Yamori's entries in (or out): Antigravity's named entry, else
 * Claude Code's shape (Codex's and Grok's files use it too). */
export function hookSettings(
  agent: HookAgent,
  settings: any,
  events: HookEvent[],
  command: string,
  remove = false,
): any {
  return agent === 'antigravity'
    ? withAntigravityHooks(settings, events, command, remove)
    : withHooks(settings, agent, events, command, remove);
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
