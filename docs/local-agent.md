# The local agent

[← Yamori](../README.md) · [Design spec](specs/local-agent/yamori-local-agent-spec.md)

A small agent on your own machine that watches saves and commits, keeps the bins map
honest, and queues a few precise nudges for your main agent (Claude Code, Codex,
Cursor). It never writes source, and code never leaves the machine. It is off until you
turn it on.

## Turn it on

In VS Code settings:

| Setting | Default | What it does |
|---|---|---|
| `yamori.watcher.enabled` | off | The master switch. |
| `yamori.watcher.showActivity` | on | Status word, activity strip and pulse while it works. Quiet when idle. |
| `yamori.watcher.model` | `qwen3-4b` | `qwen3-4b` (2.5 GB), `qwen3-8b` (5.0 GB), or your own `.gguf` in `~/.yamori/models`. |
| `yamori.watcher.endpoint` | `auto` | A running Ollama, then a running llama-server on 127.0.0.1:8080, then llama-server started by Yamori. Or a URL on this machine; remote URLs are refused. |
| `yamori.watcher.mutationN` | 5 | Mutation testing every this many commits. |
| `yamori.watcher.mutantCap` | 40 | Mutants per run. |
| `yamori.watcher.maxSteps` | 8 | Tool steps per attempt. |

The spec names the switch `yamori.watcher`; VS Code cannot have a setting that is both
a switch and the parent of other settings, so it is `yamori.watcher.enabled`.

## The model

Nothing is downloaded until you agree. **Yamori: Set Up the Local Agent** (or
`yamori watch setup`) says which runtime it found and offers the model with its size; the
download is checked against its sha256 and kept in `~/.yamori/models/`. A wrong checksum
keeps nothing. `yamori watch status` shows what it would use and whether the machine is
free right now.

Without a model it runs in **lite** mode: no model process is ever started, and the
deterministic work (stale marks, trust on the map, nudges your main agent wrote) still
runs.

It works only on AC power and when the machine is not busy: CPU under 60% over 5 s,
1-minute load under 0.6 × cores, and enough free memory for the model (at least 4 GB).
Otherwise the work waits; nothing is dropped. A server Yamori started stops after 10
minutes with no calls.

## What it shows while it works

With `yamori.watcher.showActivity` on (the default) and the bins map open
(`yamori.map.bins`): a word in the status bar and the map's corner (*Thinking*,
*Reading*, *Drafting*, *Checking*, *Giving up*), a slow pulse and a "working" word on
the bins and the card it is on, and a slim strip along the bottom of the map with the
live line, the last 3 steps (older ones fold under "earlier steps"), queue progress
("3 of 12") and three ticks for the attempt. A finished item holds 800 ms, a give-up
shows *skipped* for 1500 ms, then everything leaves: idle is completely quiet. Reduced
motion (the OS or `workbench.reduceMotion`) turns off the pulse, slide and fade.

Each item gets at most 3 attempts: the tool loop twice, then one single prompt (all
three single prompts for a model that cannot call tools). After that it is "skipped by
local agent" in the log, with no error and no nudge, and the next item starts.

To try it now: open a function and run **Yamori: Draft This Function Locally**.

## Trust on the map

With the watcher on, every save and commit marks the bins whose code changed, at once
and with no model: the stages using a changed file are stale (a pinned stage never is),
and each job, stage and step says **fresh**, **mixed** or **stale** in words, with when
its code last changed. Sibling jobs that do not use the file stay fresh. This is lite
mode's main use.

When idle (on power, machine free, a model set up), the local agent may patch one or two
lines of a stale stage note, or leave it stale. It only looks at a note when a step's own
function changed (an edit elsewhere in the file costs no model call), it sees the
function before and now, and it never changes your founder notes or a pinned stage. A
patch it cannot apply cleanly is a failed attempt; three of those leave the note stale.

## Local drafts

When the machine is idle and on power, the local agent drafts cards for functions that
have none, best first: no card at all, then thin or stale local drafts, favouring
functions that are called a lot, changed today, or in the file you are in. A function
with a Claude or Codex card (current or not) is never drafted.

A local draft is gist level, a one-line purpose and a few steps linked to their lines,
and it is labelled **drafted locally** on the map where Claude's card would be. Step
links outside the function are dropped, never invented.

The agent may then suggest small edits to its own drafts: a clearer purpose, a why on a
surprising step, plainer words, or an outside fact a caller relies on. You accept or
dismiss each one on the map; a suggestion that would change what a step says is
**flagged** and can only be dismissed (or left for Claude). Dismissing a kind twice
without accepting one stops that kind. **Ask Claude to improve** has your main agent
write the full card; the local label then goes for good.

## Must stay true

After each commit (the model runs once the machine is free), the local agent proposes two
or three plain lines that must stay true for the bins the commit touched, such as "never
let the learning rate go below zero after decay". Each line cites the source or test line
it comes from; Yamori drops a line with no citation, a citation of a file or line that does
not exist, a sentence that shares no words with the line it cites, and repeats. An empty
result is fine.

Proposed lines wait as dashed chips on the stage bin. Hover (or tab to) a chip to
**Confirm** or **Dismiss** it; a confirmed line can be **Pinned**. Click the sentence to
peek at the line it cites. Confirmed and pinned lines are never rewritten. Lite mode
proposes nothing.

## Nudges for your main agent

Confirming a must-stay-true line asks your main agent, once, to write a unit test that
would fail if the line stopped being true; you approve the test. When the agent says it
helped, Yamori finds the test it wrote and ties it to the line. From then on the test
runner (pytest or unittest for Python, `node --test` for JavaScript and TypeScript), not
the model, checks each commit that touches the line's bin: a failing test becomes a
nudge with the runner's output. Tests run project code, so they run only in a trusted
workspace and when the machine is free. A confirmed line with no test yet gets one
question to the local model, yes, no or unsure: no stops, yes or unsure is a nudge.

Your main agent sees nudges through the Yamori MCP server's `get_nudges` tool, which is
listed only while the watcher is on (and keeps `tools/list` within its 900 tokens); it
acknowledges one with `ack`, `useful: true` or `false`. `yamori mcp install` also adds a
line to `~/.claude/CLAUDE.md` / `~/.codex/AGENTS.md` and a Claude Code prompt hook that
says when nudges are open. A stage bin with open nudges says "n for your agent"; the
mark goes when they are acknowledged. Nudges are deduped, at most 3 are open, 4 are made
an hour and 8 a day (more wait their turn), and after three dismissals in a row "unsure"
checks stop. `yamori watch nudges` lists them in a terminal.

## Mutation testing

Every `yamori.watcher.mutationN` commits (5 by default), when the machine is free and on
power, the lines those commits changed are mutated with the project's own tool, if it has
one: Stryker for JavaScript and TypeScript (when the project depends on it), mutmut for
Python (on PATH), PIT for Java (configured in `pom.xml`). A language with no tool is
skipped, and Yamori never downloads one. At most `yamori.watcher.mutantCap` mutants run,
with only the related tests and the tests behind confirmed lines. The local model writes
one plain sentence per surviving mutant, such as "nothing tests what happens when the
learning rate is increased": it becomes a nudge for your main agent to tighten a test,
and a ⚠ with the sentence on the card. Mutation runs project code, so it needs a trusted
workspace; lite mode skips it.
