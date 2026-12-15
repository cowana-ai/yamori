---
"yamori": patch
"yamori-vscode": patch
---

**A plan from Claude Code's or Codex's plan mode lands on the map step by step, as the plan says.** The map placed these plans by matching file names in the plan's Markdown. Each bullet became one step on the first file it named, so a bullet that changed three files showed one. A file named only as an example ("like `trace.py` finds the folder") became a step, and the word "new" anywhere in a bullet ("a new branch", "someone new to the topic") made a file new. On a real plan that names about 20 files, the map drew 9 steps: 5 right, 4 wrong, and 8 mapped files missing.

Now one request to your AI CLI's quick model lists the steps: one for each file the plan changes, creates or removes, with a short title of what changes there. The model picks from the map's files that match names in the plan, and Yamori checks each one and finds its lines on the map. Files that aren't on the map are listed under "N changes not on the map", not drawn as new files. The plan appears once its steps are listed (up to a minute), and the answer is kept in `~/.yamori/plans`. The plan view says whether AI listed the steps or file names matched them.

With no AI CLI, the Markdown is still read, with two fixes: a file is new only when the words beside it say so, and sections about branches and pull requests are not steps.
