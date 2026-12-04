# yamori

## 0.1.0

First release of Yamori's core on npm.

- `npx yamori mcp`: an MCP server for Claude Code, Codex, Cursor or any agent, with seven lean tools (`find`, `explain_file`, `list_stages`, `get_stage`, `what_changed`, `add_note`, `propose_change`) whose answers fit a token budget. `--tools editor` keeps the extension's full set.
- `yamori` CLI: `explain`, `stages`, `stages generate`, `changes`, `config`, `doctor` and `mcp install <claude|codex|cursor>`, with `--json` output and exit codes for scripts.
- `openYamori()`: the typed API the extension and the CLI share. Reads never call a model; generating pseudocode or a stage map asks first.
