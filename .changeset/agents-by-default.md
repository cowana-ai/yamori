---
"yamori": patch
"yamori-vscode": patch
---

**The map shows what your agents did without asking first.** The browser map (`yamori open`, `yamori serve`) never read agents' session logs, and the command line had no way to turn that on. Now it reads this folder's Claude Code and Codex logs on this machine by default and says so once in the terminal. `--no-agents` leaves them unread. In VS Code, `yamori.agentWatch.enabled` is now on by default for trusted folders. The first time Yamori reads a repo's logs, it says so once, with **Never for this repo**. Turning the setting off stops it and goes back to asking per repo. Logs stay on this machine. Your AI CLI gets a session's requests and changes only while the map's agents panel is open, as before.
