---
"yamori": patch
"yamori-vscode": patch
---

**The local agent waits with one retry a minute, however much work piles up.** When memory, CPU or power kept the local agent waiting, each job that arrived during the wait checked the machine again and started a new once-a-minute retry, and the old retry was never cancelled. A busy agent session left many retries running side by side, until the map restarted. On one Mac, 18 of them each logged "local agent waits" every minute. Now jobs that arrive during a wait join it, and a single retry looks again once a minute.
