---
"yamori": minor
"yamori-vscode": patch
---

**Know when Yamori updates.** When a newer `yamori` is published, a command at a terminal ends with one line saying so and how to update this copy (`npm i -g yamori@latest`, `brew upgrade yamori`, or the latest binary). Yamori asks the npm registry at most once a day and says it at most once a day; never with `--json` or `--quiet`, in scripts or CI, or for agents. `yamori config set updateCheck false` or `YAMORI_NO_UPDATE_CHECK=1` turns it off. In VS Code and Cursor, which update Yamori by themselves, the first start after an update names the new version and its main change, with **See what's new**.
