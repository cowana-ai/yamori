---
"yamori": minor
"yamori-vscode": minor
---

Agents get what they need about parallel worktrees sooner. `task_brief` and `review_worktree` now include the code in scope and the exact changes when they fit whole, so a manager agent needs one call instead of many. `task_brief` also finds the code from an ordinary sentence, with no files named, and says that scope is a guess. The hooks tell an agent when a file it reads or edits is also being changed in another worktree, and when an edit is outside its brief. `past_sessions` and `explain_file` say when there is nothing on record at all, and `find` no longer fails when it is asked with more than two extra phrases.
