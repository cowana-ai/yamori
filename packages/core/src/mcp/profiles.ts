// Which tools each profile lists (core spec §5.2).
export type Profile = 'lean' | 'editor' | 'all';
export const PROFILES: readonly Profile[] = ['lean', 'editor', 'all'];

// `npx yamori mcp` in any agent. find is the 7th: agents ask where/how most.
export const LEAN_TOOLS = [
  'explain_file',
  'find',
  'list_stages',
  'get_stage',
  'what_changed',
  'add_note',
  'propose_change',
  'past_sessions',
  'task_brief',
  'review_worktree',
] as const;

// The extension's terminal chat and "Connect agents": lean, plus what needs the editor.
export const EDITOR_TOOLS = [
  'get_view',
  'show_in_yamori',
  'get_plan',
  'save_plan',
  'done',
  'describe_step',
  'get_pseudocode',
  'read_source',
  'save_pseudocode',
  'pseudocode_guide',
] as const;

// At most 100 tokens; the lean profile's whole guide for the agent. The last sentence keeps an
// agent from looking for a tool to show its plan: the map reads plan mode from the agent's
// own session log (vscode src/project/native-plans.js).
export const LEAN_INSTRUCTIONS =
  'For "where is X" or "how does Y work", call find {"query": "..."} first, not grep or file reads: current code, file:lines, callers, callees. Work for an agent in another git worktree: task_brief first; to check it, review_worktree. Each has the code and other worktrees\' changes. Founder notes are constraints. Plan-mode plans show on the map unasked.';
