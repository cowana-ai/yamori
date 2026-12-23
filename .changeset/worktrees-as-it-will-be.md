---
"yamori": minor
"yamori-vscode": minor
---

Worktrees on the map show where the project is going. Each worktree is a stream on the timeline that leaves the line of changes where it was cut. Pick one and the map shows the project as it will be with that work: the steps it changes say what they will do, the rest step back, and a card says what was asked, what each step did and does now, and what its sessions show (its last test run, what it won't merge with). Each agent's own task list shows on its stream (a dot for each step done, a ring for the one it is on) and on the card, and places its written plan names but it has not touched yet are marked planned. "All of them together" shows the project with every worktree's work, whether git can merge each two that change the same file (asked of git without writing to the repository), and the steps two of them change, each in its own words. When Orca manages a worktree, its agent's state is read from Orca as it is now. A worktree's card opens on a thread of messages, like a messenger: what its agent was asked, what it said and did, the mail agents sent each other through Orca, and who is working now, updating as they work.
