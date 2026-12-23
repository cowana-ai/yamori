---
"yamori": minor
"yamori-vscode": minor
---

Agents in parallel worktrees get the merge facts too. The hooks tell an agent when its own edit no longer merges with another worktree's change to the same file, at that edit and once. `review_worktree` says whether the work merges with each other worktree that changes the same files and into the branch it left, and how far the worker's own task list is.
