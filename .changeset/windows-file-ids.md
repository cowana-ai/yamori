---
"yamori": patch
"yamori-vscode": patch
---

**Agent sessions on Windows no longer stop loading.** Windows can give a log file an id too large for Yamori to read back, and the agent session list then failed. Yamori now keeps those ids within range and repairs ones it saved before, without reading those logs again.
