---
"yamori": patch
"yamori-vscode": patch
---

The map keeps up with large and fast-changing code. Reading how a project's parts are wired after an edit no longer compares every function with every other: callers, functions by name, imports, model settings, file patterns and where an object's fields are set are looked up by name, and each file is parsed once for its code facts and its logic. After one edit, a project of about 500 code files is read again in 0.4 s instead of 1.3 s, and one of 8,000 files in 0.7 s instead of 9.5 s; a first read takes about half as long. What the map shows is unchanged. `npm run bench --workspace yamori` times this on made-up projects of several sizes.
