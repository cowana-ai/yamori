---
"yamori": minor
"yamori-vscode": minor
---

**The local agent comes with every way you use Yamori.** Besides the editor, the browser map (`yamori serve`) and agents' MCP servers (`yamori mcp`, what `yamori mcp install` connects) now run Yamori's local agent for their project. One works on a project at a time, however many are open: the editor's first, then the browser map's, then an agent's, and the next takes over when one stops. From a terminal, `yamori mcp install` and `yamori serve` set up the local model the first time, as the extension does: where it can run, the download starts by itself with progress, and Ctrl-C skips it; elsewhere Yamori asks first. An agent's own session never downloads. What the first start settled is kept in `~/.yamori/config.json`, so this machine downloads or asks once, whether the editor or the terminal comes first. `{"localAgent": {"enabled": false}}` there turns it off outside VS Code.
