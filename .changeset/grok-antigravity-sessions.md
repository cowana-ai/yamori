---
"yamori": patch
"yamori-vscode": patch
---

Yamori reads Grok and Antigravity sessions as well as Claude Code and Codex. Grok's are found by the project folder its session folders are named after (`~/.grok/sessions`). Antigravity's are found through its conversation list, which names each conversation's workspace, for both the editor (`~/.gemini/antigravity`) and its CLI (`~/.gemini/antigravity-cli`). Their prompts, replies, file reads, edits and commands (with exit codes when the log has them) show on the map, the timeline, past sessions and Yamori asks like the others, each agent with its own colour. Both are read-only and stay on this machine; `yamori.agentWatch.agents` lists them, on by default. Commits with a Grok or Antigravity trailer match their sessions.
