---
"yamori": minor
"yamori-vscode": minor
---

A repository has one folder in your Obsidian vault, however many worktrees agents work in. A linked worktree no longer makes a folder of its own there, and no longer asks to move notes: its notes stay in its own `.yamori/notes`, out of git, and the main checkout writes the ones in the vault. The daily change log is marked as Yamori's own, so moving notes joins two logs of one day instead of keeping both side by side; anything you wrote in a log stays. Moving notes also no longer fails when an earlier copy or an earlier renamed folder is already there.
