---
"yamori": patch
"yamori-vscode": patch
---

Fix high idle CPU when more than one Yamori is open on the same project (a `yamori open` or `serve` map, VS Code, extra maps). Each one rewrote the project's notes in turn, forever, whenever their versions of a note differed by a line. Now only one Yamori writes the notes; the others only read them. Yamori also no longer reacts to its own note writes: only a rename or text you type in a note wakes the map.
