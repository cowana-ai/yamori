---
"yamori": minor
---

**New steps get real words, and the right stage, from the local model.** A function that joins the map with no AI call starts with its docstring or its name as its text ("Suggest"). With the local agent on and a model set up, it rewords such a step on your machine in a few everyday words, from the function's code and the step that calls it, when the machine is idle and on power. Then it checks which stage the step belongs in and, when it is sure another stage fits better, moves it there with the steps under it. Words you wrote, or a refresh wrote since, and pinned stages are never touched; with no model the draft stays.
