---
"yamori": patch
"yamori-vscode": patch
---

**Every AI call and ML model in a project, found as you search the map.** Yamori now finds, from the code and config with no AI, every place a program asks a model and every machine-learning model it builds or loads. There is no button: when the map's search matches an AI call or a model (a model name, a setting, a prompt file, a stage, or words like "image" or "judge"), a list docks beside the map with only the matches, follows each keystroke, and lights up the parts and stages that hold them. Clearing the search closes it; "ai", "prompt" or "model" lists everything. Parts and stages carry an "AI n · ML n" mark that lists theirs.

**What each AI call is told.** A call's card shows its instructions piece by piece as plain text: system text first, the strings code sends read as the text they make, prompt files whole, and slots marked. It also shows who calls it, the model and the setting that names it, the files pasted in, and the newest copy its program saved of what it sent (a run's prompt file with its reply, or a JSON prompt field), saying whether it is surely this call's. Prompts are found where they are built, even when a caller builds one and passes it in, a file is loaded by name, or text is set on the object and sent later.

**In short.** At the top of a call's card, your AI CLI's quick model writes three to six plain points on what the call is told, each pointing at its lines. A point citing no real line is dropped. It is asked when the card opens, in a trusted folder only, and kept in `~/.yamori/ai-calls` by the text of the instructions.

**ML models.** Models are found by their base class (PyTorch, Lightning, Keras, Flax, Equinox, Hugging Face) or by the library that builds them (scikit-learn, XGBoost, LightGBM, CatBoost, statsmodels, Hugging Face, ONNX Runtime, Transformers.js, TensorFlow.js). A model's card shows its parts with sizes and plain words, and where it is built, saved, loaded, trained and on what data, and asked, each with its line of code.

**Smaller things.** The map's reader wraps long lines, so a prompt written in code stays inside the panel. Agents' `get_stage` names the prompt files the new linking finds.
