---
"yamori": minor
"yamori-vscode": minor
---

**The map is there when you look, and the local agent works while you do.** Each agent's Yamori session (`yamori mcp`, for a mapped project) keeps the project's browser map available at `http://localhost:4820/`; it reads the project only on the first visit and calls no model while nobody looks. `yamori open` opens it (or serves it, when nothing does), `yamori serve --open` opens what it serves, and `list_stages` answers carry the `map` address for the agent to give you. Yamori's local agent now works only while a map of the project is on screen (a browser page, or the Project map or Your System panel in VS Code) and for 5 minutes after the last look; opening the map again catches up on what changed. The map's agent settings say so.
