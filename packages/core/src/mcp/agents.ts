// Which agent a client is, by the name it gives in initialize: notes and changes
// say "Claude Code" or "Codex", not a client id.
const AGENT_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  claude: 'Claude Code',
  codex: 'Codex',
  'codex-mcp-client': 'Codex',
  codex_mcp_client: 'Codex',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
  'cursor-agent': 'Cursor',
};
export const agentName = (info: { name?: string } | undefined): string =>
  AGENT_NAMES[String(info?.name || '').toLowerCase()] || (info?.name ? String(info.name).slice(0, 60) : 'an agent');
