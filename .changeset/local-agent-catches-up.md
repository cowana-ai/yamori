---
"yamori": minor
"yamori-vscode": minor
---

**The local agent catches up when it starts.** Changes made while neither the editor nor the browser map was open, say while Claude Code or Codex edited the project, are handled as soon as one opens: each mapped file that differs from what the local agent last saw is marked as a save would be (stale stages, stale local drafts, note updates and questions), and the commits made meanwhile are recorded under the newest one that touched each file.
