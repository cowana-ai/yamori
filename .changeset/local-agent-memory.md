---
"yamori": patch
"yamori-vscode": patch
---

**The local agent no longer waits for memory a Mac already has.** On macOS the local agent counted only free, inactive, purgeable and speculative memory pages. macOS makes room by compressing memory and dropping cached files, which that count leaves out. On a 16 GB Mac in normal use the count stayed between 2 and 4.5 GB, so the agent kept logging "waits: 3.4 GB free, needs 5.0 GB" while macOS reported normal memory pressure and close to half its memory available. While memory pressure is normal, the agent now uses macOS's own measure of available memory (the share `memory_pressure` prints as free). Under warning or critical pressure the page count still applies.

**A loaded model is no longer counted against itself.** After a job, Yamori's model server stays loaded for 10 minutes, and its memory no longer counts as free. The next job still asked for the model's full 5 GB on top, so it waited until the server stopped. While the server is loaded, a job now asks for 0.75 GB of headroom.
