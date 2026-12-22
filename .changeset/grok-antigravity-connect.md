---
"yamori": patch
"yamori-vscode": patch
---

Grok and Antigravity join the agents Yamori connects to and works inside. `yamori mcp install grok` (through `grok mcp add`) and `yamori mcp install antigravity` (`~/.gemini/config/mcp_config.json`, read by its editor and CLI) register Yamori's MCP server, and so does **Connect agents** in VS Code, renamed **Connect Claude Code, Codex, Grok, Cursor & Antigravity**. Each also gets Yamori's search and read hooks: Grok in `~/.grok/hooks/yamori.json` (its tool names read as Claude Code's, each tool call answered once even when Grok also runs Claude Code's hooks), Antigravity as a `yamori` entry in `~/.gemini/config/hooks.json` whose answer reaches the agent before its next model call, since Antigravity can't add to a tool's result. Antigravity passes no search output to hooks, so Yamori runs the same search in the project's code. `yamori hook install grok|antigravity` adds the hooks alone. A message for a Grok session resumes it with `grok --resume`, and one for an Antigravity CLI conversation with `agy --conversation … -i`; editor conversations still get a copy at a snapshot or the message to copy.
