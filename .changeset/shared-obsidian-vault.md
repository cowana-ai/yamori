---
"yamori-vscode": patch
"yamori": patch
---

The browser map (`yamori open`, `yamori serve`) writes notes to the Obsidian vault set in `~/.yamori/config.json` (`obsidianVault`), and VS Code shares its `yamori.obsidian.vaultPath` there, so every Yamori on a project writes the same notes folder. Before, the browser map never read the setting and wrote to `.yamori/notes` while VS Code wrote to the vault. When the notes folder changes, the map now asks whether to move the old notes (only the older Stages view asked before, so notes could pause unseen), and **Keep where they are** writes the new folder right away instead of at the next save. **Move notes** copies only the notes you wrote in: Yamori's own notes are rewritten in the new folder in place, instead of being kept twice as "… (from project notes).md".
