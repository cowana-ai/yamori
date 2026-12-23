---
"yamori": patch
"yamori-vscode": patch
---

Agent sessions you had through Yamori's chat panel show your questions, not the panel's instructions. The panel sends its instructions and the conversation so far with your question at the end, and only the first 500 characters of a prompt are kept, so "What you asked", search hits and the session's title showed the instructions instead. Logs are read once more to fix sessions already on the map.
