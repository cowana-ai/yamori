---
"yamori": patch
"yamori-vscode": patch
---

Plans from Grok's plan mode and Antigravity's implementation plan open on the Plan canvas by themselves, in VS Code and the browser map, like Claude Code's and Codex's. Grok's is its session's `plan.md`, taken when it calls `exit_plan_mode`; Antigravity's is `implementation_plan.md`, taken when it asks you to review it, with its links into the project read as file paths and lines. The plan's review (what you asked, what it decided on its own) reads their session logs too. A step's lines come from any mention of its file in the item. Grok sessions are dated right (its log's times are seconds, not milliseconds; Grok logs are read again), and files Grok or Antigravity write with a shell heredoc count as edits, as Codex's do.
