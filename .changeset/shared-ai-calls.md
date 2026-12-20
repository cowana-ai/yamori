---
"yamori": patch
"yamori-vscode": patch
---

AI calls that share one function are told apart. When several functions send their prompts through one shared function and each hands it its own names (`ask_judge("tone", …)` reading `judges/tone/judge.md`), each caller is its own AI call on the map, with its own prompt files, model setting and traced prompt; its card says which function it is sent through and how many calls share it. A call with a prompt of its own stays one. Tracing also follows functions handed to a pool or thread, reads a path set in each function rather than the last one in the file, and has more room before it stops on large prompts.
