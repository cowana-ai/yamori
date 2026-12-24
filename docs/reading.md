# Reading code with Yamori

[← Yamori](../README.md) · [Getting started](getting-started.md) · [Your System](stages.md) · [Reading](reading.md) · [Models & speed](models.md) · [Agents](agents.md) · [Development](development.md)

You read code on the map, **Your System**: from the whole project down to one function's
pseudocode. VS Code and the browser map (`yamori open`) show the same page.

## Open the file you are in

Click the gecko at the top right of an editor, **Yamori** in the status bar, or press
**⌘⌥P** (**Ctrl+Alt+P** elsewhere). The map opens beside your code on the step that holds
your cursor's line. If no step holds that line, the file's steps are lit in their stage. A
file the map does not use yet says so, and appears once a mapped part uses it.

The first time in a project, the map offers **Map my system** ([how](stages.md#map-it)).

## Pseudocode

Zoom into a step to read what its function does, in short numbered lines with its exact
constants, decisions and formulas. **Describe** writes it when there is none yet.

- Click a line to see the source it stands for. Double-click a step to open its code.
- Functions it calls sit inside it: zoom in to follow them.
- After you change the code, only the blocks whose code changed are written again, in the
  background (`yamori.autoRefresh`). Until then the pseudocode is marked out of date.
- Your agents can write pseudocode too (`save_pseudocode`); it shows on the map at once.

Added notes use these labels:

| Note | Meaning |
| --- | --- |
| `# Insight:` | A non-obvious consequence supported by the operations. |
| `# Context:` | Relevant established background that helps explain the code. |
| `# Inferred:` | A necessary interpretation whose intent is uncertain. |
| `# Unresolved:` | Missing information that affects the meaning or correctness of an explanation. |

An AI wrote the pseudocode, and valid line links do not prove it right. The source is the
evidence.

## In the editor

- **Above the code** (`yamori.codeLens`): Yamori's block titles. Click one to open it on the
  map. They go away while the code differs from what they describe.
- **On hover:** a project name shows its meaning, where it is defined and the block that
  explains it, with links to the map and to the definition.
- **Ask about selected code** (`yamori.selectionQuestions`): highlight code, type a question
  and press **Ask Yamori**, or use **⌘⌥Q** (**Ctrl+Alt+Q**). It goes to your agent in the
  terminal with the file and lines, as a question only.

Neither the titles nor the hovers use AI.

## AI notes

Once a folder is mapped, your AI's quick model writes a one-line purpose for each file, the
project's terms and a short overview. They give new pseudocode its context.

- They run in the background, and only new or changed files are read again.
- A project with more than 120 files without notes asks once first.
- With no AI ready they wait, and start when **Set up Yamori** finishes.
- They are tool-free requests that never run project code. `yamori.autoNotes` turns them off.

## Storage and privacy

- Source goes only to the AI you chose, for the file being described and bounded context from
  the files around it.
- Pseudocode and notes are kept on this computer, outside your project, and reused until the
  code changes. **Yamori: Clear Cached Pseudocode** removes them.
- `yamori.pseudocodeMirror` also keeps plain-text copies in `.yamori/pseudocode/`, for agents
  that search files.
- Yamori has no telemetry and no account.
