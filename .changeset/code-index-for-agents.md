---
"yamori": minor
"yamori-vscode": patch
---

**A code index for agents.** `find` now searches every function in the project, not the map's first 500 files: a SQLite full-text index (`code.db` next to the project's store) built once and kept current by file size and time, so a search no longer reads or parses the project. Parsing runs on worker threads that end when idle, so a long agent session stays small. `find` answers drop the JSON line at the end (17% of an answer), leave out code already sent in the same session, and a file path alone returns the file's outline. New `yamori find "<question>"` gives the same answer in a shell. `yamori mcp` starts in about a third of the time and memory: it speaks MCP over its own small stdio layer and loads tools on their first call. New `yamori hook install claude|codex` puts Yamori inside the agent's own loop: after each grep, the functions the matches are in (the likeliest whole); after each read, who calls it and what it calls. On 36 benchmark questions that cost less than no Yamori on both agents (Codex −11% priced tokens, Claude Code −2 to −5% cost) with the same or better answers.
