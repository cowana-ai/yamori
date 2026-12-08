---
"yamori": patch
---

**Old session lines are no longer taken for live ones at start.** When Yamori began watching a repo, the fallback poll or a folder watch could reach a log before the backfill read it: its old lines then counted as just happening, and the watch could say it was ready before they were read. The backfill now reads its logs first; the poll and folder watches pick up only what changes after.
