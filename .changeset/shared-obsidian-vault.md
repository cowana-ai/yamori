---
"yamori-vscode": patch
"yamori": patch
---

The browser map (`yamori open`, `yamori serve`) writes notes to the Obsidian vault set in `~/.yamori/config.json` (`obsidianVault`), and VS Code shares its `yamori.obsidian.vaultPath` there, so every Yamori on a project writes the same notes folder. Before, the browser map never read the setting and wrote to `.yamori/notes` while VS Code wrote to the vault.
