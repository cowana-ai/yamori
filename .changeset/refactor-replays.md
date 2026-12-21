---
"yamori": patch
"yamori-vscode": patch
---

The map keeps up with common refactors, checked by tests that replay them: an AI call split in two, a shared helper pulled out, prompts moved into folders, rewritten or written into the code, and calls renamed or deleted. A box whose function is gone (deleted, renamed, split) is replaced by the new functions of its file in its place, or leaves the map when there are none. A function that reads its own prompt is an AI call even when its file builds the model client, and a model name in a string (`"openai/gpt-5.2"`) no longer counts as using that SDK. A model written at the call is the call's model, shown as written in the code; a short model helper such as `ask` counts as one.
