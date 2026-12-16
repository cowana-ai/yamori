---
"yamori": patch
"yamori-vscode": patch
---

**The local agent's jobs fail far less often.** A small model does not always stop on its own: it asked for the same lines again and again until it ran out of steps ("No answer within 8 steps"), read until the request no longer fit the model's context (HTTP 400), or ended with text that was not the JSON asked for. Now the loop makes it answer in those cases. When it repeats a read, nears three quarters of the context, uses all its steps or its time, or gives an invalid answer, Yamori asks once more without tools. That message holds the task and what the tools already read, with the answer's format enforced by the server. A read asked for twice is not run again. When the server refuses a request, the log now keeps its reason, for example `HTTP 400: request (8505 tokens) exceeds the available context size (8192 tokens)`, not just `HTTP 400`.
