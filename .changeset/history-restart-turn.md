---
"yamori": patch
"yamori-vscode": patch
---

**Restarting the map no longer breaks Yamori history for a long agent session.** A map that starts while an agent session is under way saves a "before" snapshot of that session, numbered turn 0. When the session already had snapshots from an earlier map, turn 0 existed, so the save tried 1, 2, 3 and so on. It gave up after 50, and printed `history: Command failed: git … update-ref … cannot lock ref '…/49': reference already exists`. Now the first snapshot after a restart takes the session's next turn number. A session seen for the first time still gets its "before".
