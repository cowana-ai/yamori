---
"yamori": patch
"yamori-vscode": patch
---

The map follows a save within half a second. After a save it waits 0.3 s for more saves instead of 2 s (still 8 s while an agent edits several files, so a function it moves between files is never caught half-way), since catching up on an edit now takes about 0.2 s and needs no AI; the AI update of changed steps still waits for 45 quiet seconds. On the browser map, a mapped step that starts asking a model shows in the AI list about 0.4 s after the save (2.2 s before), checked by a test. After a change the page asks for the AI list and logic marks with the tag of the copy it holds, and an unchanged one comes back as the tag alone, so it is neither sent nor drawn again.
