---
"yamori": patch
"yamori-vscode": patch
---

Every AI call gets a box on the map. A function a box hands to another call to run (`pool.submit(work, …)`, `Thread(target=work)`, `map(work, items)`, a callback) now joins that box's stage, like one it calls. An AI call a box reaches always gets its own box: through private helpers, even if it existed when the map was made, and past the usual limits on how many functions join at once. When the map works out its AI calls after a change and finds one without a box, it adds it with no model call. A function that hands a model helper to a pool counts as an AI call, and of several functions with one name, the one the file imports is the one followed.
