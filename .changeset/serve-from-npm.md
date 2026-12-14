---
"yamori": minor
"yamori-vscode": patch
---

**The map in your browser works from npm.** `yamori serve`, `yamori open` and the map an agent's session keeps available now work from `npm install -g yamori`, not only from the Yamori source checkout: the package carries the map page (`dist/map-host.mjs`, built from the extension's own page, and its KaTeX). A plain install no longer answers `yamori open` with "runs from the Yamori source checkout", and `yamori serve` sets up the local agent on its first start as the extension does. The copies of core inside the extension and the single-file binary still don't serve the map, and now say so plainly.

**The start screen's gecko no longer throws in a browser.** On the **Map my system** screen, the waiting gecko measured the map outline with an array method a browser's element list doesn't have, so it failed quietly in VS Code and the browser map; it now keeps off the outline as meant. Saving a step's description also reads the edited text from the page again.
