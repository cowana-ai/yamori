---
"yamori": minor
"yamori-vscode": minor
---

**The map stays true to the code, with no extra AI.** Each time the map opens and after every settled save, Yamori fixes what it can by itself:
- steps follow their functions to new lines, renamed files and moved code;
- deleted files leave the map;
- new code joins: functions a mapped step newly calls, and new commands beside mapped ones (such as `@app.command`). Their text comes from saved pseudocode, a docstring or the name;
- stages whose code changed only in comments or names are current again without a model call;
- edits made while the editor was closed are marked when the map opens.

Agents' edits reach the map as they happen through a new edit hook (installed with the others), editor open or not. **Compare a branch** no longer lists docs, tests and config as missing from the map.
