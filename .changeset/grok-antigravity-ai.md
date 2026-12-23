---
"yamori": minor
"yamori-vscode": minor
---

Grok and Antigravity can be Yamori's own AI, next to Claude Code, Codex and Cursor: choose them in **Set Up AI**, **AI ▾** in a reading tab, `yamori config set provider grok|antigravity` or `--provider`. They write pseudocode, maps, plan steps, Yamori asks and the other plain words, one request at a time. Yamori runs them in an empty folder with their tools off: Grok with no built-in tools and every MCP tool denied, Antigravity in its read-only Plan mode (its default mode may edit files in any git repository, so it is never used). The prompt goes in on stdin, so long prompts work on every system. Quick jobs use Grok at low reasoning or Antigravity's `…-low` model. Set Up AI checks each sign-in without a model request (`grok models`, `agy login --status`), installs Grok with xAI's own installer and Antigravity's CLI with Homebrew's `antigravity-cli` cask (on Windows it opens the CLI's page). New settings `yamori.grokPath` and `yamori.antigravityPath`, and `YAMORI_GROK_PATH` / `YAMORI_ANTIGRAVITY_PATH`, point at a CLI Yamori can't find. Chat and carrying out plans in Yamori's panel still need Claude Code, Codex or Cursor, and say so.
