---
"yamori": minor
"yamori-vscode": minor
---

**Connecting an agent adds Yamori's hooks.** `yamori mcp install claude|codex` and the extension's **Connect Claude Code, Codex & Cursor** now also add Yamori's grep and read hooks (to `~/.claude/settings.json` and `~/.codex/hooks.json`, next to your own), the part of Yamori that measurably saves agents tokens. `--no-hooks`, or the new `yamori.agentHooks` setting, registers the server only; disconnecting removes both. Codex asks you to trust a new hook once, in `/hooks`.
