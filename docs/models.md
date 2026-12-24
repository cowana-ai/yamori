# Models and speed

[← Yamori](../README.md) · [Getting started](getting-started.md) · [Your System](stages.md) · [Reading](reading.md) · [Models & speed](models.md) · [Agents](agents.md) · [Development](development.md)

## Models and reasoning effort

Use **Yamori: Choose Provider**, **Yamori: Choose Model** and **Yamori: Choose Effort**.

- **Codex:** model choices and supported effort levels come from its live catalog.
- **Claude Code:** choose Sonnet, Opus, Haiku or Fable, or enter an exact model ID. Known model families use their documented effort levels.
- **Provider default:** lets the CLI choose. Unrecognized custom models offer default effort until their capabilities are known.

Without an effort choice, Yamori asks both Claude and Codex for **low** effort.
On a dense 162-line file, Opus 5.5 started writing after 2 seconds at low effort
and finished in 50; at medium it thought for 77 seconds first and took 137. Raise
the effort with **Yamori: Choose Effort**, or pick **Provider default** to let the
CLI decide.

**Quick jobs use a fast model** (`yamori.fastModel`, default `auto`): Claude's
Haiku, or the model Codex's own catalog describes as fast (for example
`gpt-6-luna`). They handle:
- AI notes, three batches at a time (a 4-file batch takes about 10 seconds)
- the map's words: parts, stages and steps
- automatic pseudocode updates (`yamori.autoRefreshModel`)

**Describe** uses your main model. Set `yamori.fastModel` to `off` to use your main model for
quick jobs, or to an exact model ID.

Model choices are remembered per provider; effort choices are remembered per
provider and model. Choosing either starts no inference. The choice applies to
the next request.

**Effort** controls the model's reasoning. Higher effort can take longer and use more quota
without a longer explanation, and a CLI's own policies can cap it.

## Speed

Reading an unchanged file again does not call the model: its pseudocode and line links are
read from this computer. A change keeps the pseudocode of blocks whose source is the same and
moves their line links; only the changed blocks are written again.

**Parallel parts** (`yamori.parallelRequests`, default 6): Yamori splits a bigger file locally,
with no AI, into parts made of whole functions and classes, and writes them at the same time.
Each request gets its own source, supporting context and an outline of the other parts. A part
that fails is tried once more. On a 354-line Python file (Claude, Opus at low effort) this took
the whole draft from 49.5 s to 17.4 s. Python, JavaScript/TypeScript, Go, Java and Rust; set 1
to always use one request.

**Background updates** stay within `yamori.aiCallsPerDay` (150 a day, at most 20 an hour).
