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
] as const;

// The extension's terminal chat and "Connect agents": lean, plus what needs the editor.
export const EDITOR_TOOLS = [
  'get_view',
  'show_in_yamori',
  'get_plan',
  'save_plan',
  'done',
  'get_pseudocode',
  'read_source',
  'save_pseudocode',
  'pseudocode_guide',
] as const;

// At most 80 tokens; the lean profile's whole guide for the agent.
export const LEAN_INSTRUCTIONS =
  'Yamori maps this project into parts and stages with plain-language pseudocode. Use find for where/how questions, list_stages and get_stage for how parts fit, explain_file before reading a long file. Founder notes on a stage are constraints for edits there.';
