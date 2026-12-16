---
"yamori": patch
"yamori-vscode": patch
---

**Yamori history says what it saved in one line.** While the map reads agent logs, Yamori saves a snapshot of the project after each agent turn. It used to print a line per snapshot, such as `history: refs/yamori/s/claude-…/7 b10d6149`, so a busy session filled the `yamori open` terminal and VS Code's Yamori output. Now one line comes once the snapshots stop for 10 seconds, such as `history: saved 17 snapshots of agent turns (1 Claude Code session)`. A snapshot that fails is still reported at once.
