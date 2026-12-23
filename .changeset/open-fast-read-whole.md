---
"yamori": patch
"yamori-vscode": patch
---

The map opens fast and reads large codebases whole. What it works out from each file's text is kept on disk by the text's hash, in the map's folder for the project (outside the project), so a map opened again or a branch switched back parses only what changed: rebuilding the wiring of a project of about 500 code files on opening takes about 0.5 s instead of 1.9 s. Kept files live in a folder per version of the code that wrote them and are removed after two weeks unused. A first read parses many files at once on up to four threads in the browser map and `yamori` (3.8 s instead of 7.9 s for 8,000 files). The map now reads every code file up to 10,000 (`YAMORI_MAX_CODE_FILES` sets another number), where it stopped at 500 files before, so a large codebase's wiring, AI calls and logic are complete; docs and data files fill what's left of 500 files as before.
