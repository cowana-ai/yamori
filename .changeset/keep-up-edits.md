---
"yamori": patch
"yamori-vscode": patch
---

After an edit, the map works out again only what the edit reaches. File texts are read from disk only after they changed. A file's AI calls and each AI call's trace are kept with every file and lookup they came from, and used again only when each still gives the same, so nothing is kept past a change that could alter it; the same goes for paths traced into prompts, config values and file patterns. The browser map reads only the changed files into its code graph and keeps one parser for its whole run. One edit now takes about 0.2 s to catch up on a project of about 500 code files (0.45 s before, 1.3 s originally) and about 0.45 s on a made-up one of 8,000 (0.7 s before, 9.5 s originally). A test edits a made-up project step by step and checks the kept-up result against a fresh read after each edit.
