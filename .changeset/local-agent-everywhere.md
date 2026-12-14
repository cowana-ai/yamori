---
"yamori": minor
"yamori-vscode": minor
---

**The local agent comes with the browser map too.** Besides the editor, the browser map (`yamori serve`) now runs Yamori's local agent for its project. One works on a project at a time, however many are open: the editor's first, then the browser map's, and the next takes over when one stops. Agents' own Yamori sessions (`yamori mcp`) do not run it. From a terminal, `yamori serve` sets up the local model the first time, as the extension does: where it can run, the download starts by itself with progress, and Ctrl-C skips it; elsewhere Yamori asks first. What the first start settled is kept in `~/.yamori/config.json`, so this machine downloads or asks once, whether the editor or the terminal comes first. `{"localAgent": {"enabled": false}}` there turns it off outside VS Code, and VS Code's own `yamori.watcher.enabled` and `yamori.watcher.model` (user settings) are copied there, so turning it off in VS Code turns it off everywhere. The map's agent settings say where the local agent runs when another window or the browser map has the project.
