---
"yamori": patch
"yamori-vscode": patch
---

**The map no longer reports an agent's own files as edits outside the repo.** The agent panel said "Claude Code edited a file outside this repo" for every file an agent wrote outside the project. That included Claude Code's own plan files (`~/.claude/plans`) and memory (`~/.claude/projects/…/memory`). In one project, all 14 such findings were Claude Code's own files. Edits in the agents' own folders (`~/.claude` and `~/.codex`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point) and in the system's temp folders are left out now. An edit to another project or to a file such as `~/.zshrc` is still reported.
