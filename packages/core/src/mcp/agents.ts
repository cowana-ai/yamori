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
  // Seen from real sessions: Antigravity's editor and CLI, and Grok (grok-shell-<server name>).
  'antigravity-client': 'Antigravity',
  antigravity: 'Antigravity',
  grok: 'Grok',
};
export const agentName = (info: { name?: string } | undefined): string => {
  const name = String(info?.name || '').toLowerCase();
  return (
    AGENT_NAMES[name] ||
    (/^grok-/.test(name) ? 'Grok' : '') ||
    (info?.name ? String(info.name).slice(0, 60) : 'an agent')
  );
};
