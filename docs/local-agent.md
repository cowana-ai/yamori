# The local agent

[← Yamori](../README.md) · [Design spec](specs/local-agent/yamori-local-agent-spec.md)

A small agent on your own machine that watches saves and commits and keeps the bins map
honest: it marks what went stale, drafts cards for functions that have none, and keeps
those drafts and stale stage notes up to date. It never writes source, and code never
leaves the machine. It starts in trusted workspaces once the project has a map.

## Where it runs

The local agent works while someone looks at the project's map, and for 5 minutes after
the last look:

- **VS Code and Cursor:** while the Project map or Your System panel is on screen. Running
  **Draft This Function Locally** counts as a look too.
- **The browser map:** while a page of it is open, wherever it is served from.

**The browser map is always there while an agent works.** Each agent's Yamori session
(`yamori mcp`, for a mapped project) keeps the project's map available at
`http://localhost:4820/` (the next free port when that one is taken), served on this
machine only. It reads the project only when someone first opens the page, and calls no
model while nobody looks: saves and plans made meanwhile wait for the next look. Several
sessions on one project share one map; when the session serving it ends, another takes it
over within half a minute. Open it with `yamori open`, or the `map` address the agent gets
from `list_stages`. Without an agent session, `yamori open` serves it itself (as
`yamori serve` does). This works from the npm package (`npm install -g yamori`) and the
source checkout, not yet from the single-file binary.

**It catches up when it starts.** Changes made while nobody looked, say while Claude Code
or Codex edited the project, are handled as soon as someone opens the map again:
each mapped file that differs from what the local agent last saw is marked as a save would
be (stale stages, stale local drafts, note updates and questions), and the commits made
meanwhile are recorded under the newest one that touched each file. The newest 100 commits
are recorded; the files are covered however many there were.

One local agent works on a project at a time, however many maps are open for it: the
editor's first, then the browser map's. When the one at work stops, the next takes over
within half a minute. They share the runtime and model in `~/.yamori`. The map's agent
settings (the gear) say where it runs when it is not that window's own: another editor
window or the browser map.

**For now it does two jobs only:** local cards (drafts) and small updates to stale cards
and notes. The spec's other workflows (must-stay-true lines, test nudges through
`get_nudges`, mutation testing, suggested edits to drafts) are built on the branch
`ui/local-agent-full` and wait until the local model proves reliable on these two.

## Settings

Outside VS Code, the local agent reads `~/.yamori/config.json`:
`{"localAgent": {"enabled": false}}` turns it off for the browser map and agents, and
`"model"` picks the model. The map's agent settings panel writes the same file, and so
does VS Code: your user-level `yamori.watcher.enabled` and `yamori.watcher.model` are
copied there, so turning the local agent off in VS Code turns it off for the browser map
and agents too (a workspace's own value stays in that workspace).

In VS Code settings:

| Setting | Default | What it does |
|---|---|---|
| `yamori.watcher.enabled` | on | Turn the local agent off in VS Code settings. |
| `yamori.watcher.showActivity` | on | Status word, activity strip and pulse while it works. Quiet when idle. |
| `yamori.watcher.model` | `qwen3.5-4b` | `qwen3.5-4b` (3.0 GB), `qwen3-4b` (2.5 GB), `qwen3-8b` (5.0 GB), or your own `.gguf` in `~/.yamori/models`. |
| `yamori.watcher.endpoint` | `auto` | Ollama serving the selected model, then a compatible server serving that model on 127.0.0.1:8080, then llama-server started by Yamori. Or a URL on this machine; remote URLs are refused. |
| `yamori.watcher.mutationN` | 5 | Mutation testing every this many commits. |
| `yamori.watcher.mutantCap` | 40 | Mutants per run. |
| `yamori.watcher.maxSteps` | 8 | Tool steps per attempt; after the last, the model answers with what it read. |

## The model

The local agent comes with Yamori. The first time Yamori starts in a trusted workspace,
it sets up its runtime and model by itself: a notification shows what it is downloading,
its size and progress, and **Cancel** stops it (Yamori then leaves it until you run
**Yamori: Set Up On-Device Model**). A download that fails is tried again the next time
Yamori starts. Turning off `yamori.watcher.enabled` means no local agent and no download.

From a terminal, the first start is `yamori serve`: before the map opens, it prints what it
is downloading, its size and progress, and Ctrl-C skips it. Yamori
remembers what each model's first start settled in `~/.yamori/config.json`, so this
machine downloads or asks once, whether the editor or the terminal comes first.

Setup checks for a running Ollama with the selected model or a compatible local server
first, and downloads nothing then. If needed, Yamori installs its own `llama-server` on
macOS, Linux, and Windows on x64 or ARM64. The Linux build uses glibc and OpenSSL 3.

Yamori asks before downloading only where the model could not run: less than twice the
model's memory in total (10 GB for the default) or too little free disk for the downloads.
**Yamori: Set Up On-Device Model** and `yamori watch setup` always show what's needed and
its size, and ask first. The llama.cpp runtime is
verified and stored in `~/.yamori/runtime/`. The default model, Qwen3.5-4B (Q4_K_M), is
about 3.0 GB and is verified and stored in `~/.yamori/models/`. The downloads are shared
across editor workspaces. `yamori watch status` shows which runtime and model it would
use and whether the machine is free right now.

Until a compatible runtime and model are available, the agent runs in **lite** mode.
It can mark stale map items without starting a model process.

It works on AC power, or on battery while the battery is at 50% or more, never in Low Power
Mode (macOS's Low Power Mode, or a low-power platform profile on Linux), and only when the
machine is not busy: CPU under 60% over 5 s, 1-minute load under 0.6 × cores, and enough free
memory for the model (5 GB for the managed default model). The map's agent settings say what
holds it, for example "Waiting · on battery at 42% (runs from 50%)".
On a Mac, free memory is what macOS says it could make available (the share `memory_pressure`
prints as free) while memory pressure is normal. Under higher pressure it counts only free,
inactive, purgeable and speculative pages. Once Yamori's model server is loaded, the next
job needs only 0.75 GB more, since the model's own memory is already in use.
Otherwise the work waits; nothing is dropped. It looks again once a minute, and jobs that
arrive meanwhile join the wait (the map's log says "local agent waits" once a minute). A
server Yamori started stops after 10 minutes with no calls.

## How well it works (1 Dec 2026)

The same 9 nanoGPT functions and 3 stale-note cases, on this Mac (M-series, 16 GB). The table records results from before the switch to Qwen3.5-4B.

| Model | Drafts | First try | Unlinked steps | Time for 9 | Stale notes (comment / warmup removed / decay changed) |
|---|---|---|---|---|---|
| Qwen3-4B Instruct Q4_K_M (previous default) | 9 / 9 | 9 | 0 | 111 s | unchanged / stale / stale |
| qwen2.5-coder 3B Q4_K_M | 9 / 9 | 8 | 0 | 116 s | unchanged / stale / stale |

Drafts are reliable. Note updates are safe but rarely useful yet: neither model produced
a small, faithful update (the 4B pasted the diff into the note once; Yamori refused it),
so a changed note is left stale for your main agent.

## What it shows while it works

With `yamori.watcher.showActivity` on (the default) and the bins map open
(`yamori.map.bins`, on by default): the Yamori gecko and a word in the status bar and the map's corner (*Thinking*,
*Reading*, *Drafting*, *Checking*, *Giving up*), a slow pulse and a "working" word on
the bins and the card it is on, and a slim strip along the bottom of the map with the
gecko at work (it sways while reading, the dots pulse while thinking, the pencil moves
while drafting), the live line, the last 3 steps (older ones fold under "earlier steps"), queue progress
("3 of 12") and three ticks for the attempt. A finished item holds 800 ms, a give-up
shows *skipped* for 1500 ms, then everything leaves: idle is completely quiet. Reduced
motion (the OS or `workbench.reduceMotion`) turns off the pulse, slide and fade.

Each item gets at most 3 attempts: the tool loop twice, then one single prompt (all
three single prompts for a model that cannot call tools). After that it is "skipped by
local agent" in the log, with no error and no nudge, and the next item starts.

A small model does not always stop on its own. Inside an attempt, the loop makes it
answer when it asks to read the same lines again, when the conversation would fill
three quarters of the context (8,192 tokens on the server Yamori starts; another server
is trusted to say when it is full), when it uses all its tool steps or its time, or when
its answer is not the JSON asked for. That forced answer is one more call without tools:
the task and what the tools already read in one message, with the answer's format
enforced by the server. A read asked for twice is not run again; the model is told it
already has it. When the server refuses a request, the log keeps the server's own
reason, such as `HTTP 400: request (8505 tokens) exceeds the available context size`.

To try it now: open a function and run **Yamori: Draft This Function Locally**.

## Yamori asks

**Yamori asks**, in the top bar, tells you what a commit changed in how your program
behaves, in a few plain sentences, without naming code. Each commit gets one card: yours,
a teammate's, or a merged pull request. At most 3 cards wait at a time.

A commit gets a card only when its change matters to the rest of the program. Yamori reads
the commit with no model and keeps a change in a function when both of these hold:

- **It changes what the function does.** Changes to comments only, or renames only, don't
  count.
- **It reaches far enough.** At least 10 functions run it, or functions in two other parts
  do.

For each change that counts, Yamori reads:

- **Where it reaches:** the parts and stages whose functions run it, and the AI calls it
  makes or whose prompt it feeds.
- **Its decisions before and after:** new rules, rules that are gone, and limits that
  changed.

To change the 10, open the map's settings (the gear) and edit **Yamori asks**. The new
number applies from the next commit.

The card says whose commit it is, when, and its subject. Then your AI CLI's quick model
writes 2 to 4 casual sentences, like a teammate's quick note, about what the program now
does, decides, stops on or sends to an AI differently. It may end with one short question
about what you meant, but only when something looks worth checking: parts that now behave
differently from each other, a decision that now stops or skips work, or an AI call that now
gets different input. Words with function, file or variable names, headers or lists are
refused, and the model is asked once more. Until the words are written, or in a folder you
haven't trusted, the card shows a plain sentence built from what Yamori read. The words are
written once per commit and kept outside your repo.

Under the words, chips name the parts the change touches (each opens that part on the map),
how many functions run it, and the AI calls it reaches (each opens how that call works).
**See the code**, closed by default, lists each changed function with its rules before and
after, what changed in its code, and the changed lines.

**Looks right** or **Dismiss** clears the card. **Ask my agent** types the card's words and
the commit into your agent's prompt.

Commits are read when the map opens and whenever git records a commit, a merge or a pull. On
the first look Yamori reads the last week's commits, up to 5, and after that the ones since it
last looked. This needs no local agent: the cards show with the local agent off too.

Older versions of Yamori had the local agent ask about each changed function in code terms
("… may not expect. Is that intended?"). It no longer does, and any such question still open
is withdrawn when the local agent starts. Questions about plans and about which stage a step
belongs in stay as before.

## Trust on the map

With the watcher on, every save and commit marks the bins whose code changed, at once
and with no model: the stages using a changed file are stale (a pinned stage never is).
A job, stage or step whose code changed after the map last read it says **code changed**
and when: the time today, "yesterday" and the time, or the day before that. Hover a job's
line to see how many of its stages changed. Boxes whose code the map has read show
nothing, and sibling jobs that don't use the file stay unmarked. This is lite mode's
main use.

The mark goes as soon as the map has read that version of the file, even when the file
changed again while no local agent was watching (after a pull, say). Each time the local
agent starts, it clears marks for files the map has already caught up with.

When idle (power allows it, machine free, a model set up), the local agent may update a stale
stage note, or leave it stale. It only looks at a note when a step's own function changed
(an edit elsewhere in the file costs no model call), and it sees the function before and
now. The model sends the whole note back; Yamori keeps it only if at most two sentences
changed and every founder note sentence is still there, otherwise the note stays stale
for your main agent. A pinned stage is never touched.

## Local drafts

When the machine is idle and power allows it, the local agent drafts cards for functions that
have none, best first: no card at all, then thin or stale local drafts, favouring
functions that are called a lot, changed today, or in the file you are in. A function
with a Claude or Codex card (current or not) is never drafted.

A local draft is gist level, a one-line purpose and a few steps linked to their lines,
and it is labelled **drafted locally** on the map where Claude's card would be. Step
links outside the function are dropped, never invented.

Steps that join the map without a model call (when a stage grows) first show their
docstring or their name in words. The local agent then words each one in 3 to 10 everyday
words and checks which stage it belongs in, which you answer in **Yamori asks**. Words that
repeat the agent's own instructions are refused. A step that an older Yamori named that way
is worded again, and a move question quoting those words is withdrawn until it is.

When a drafted function's code changes, its draft is marked stale and drafted again;
**Ask your agent to improve** has your main agent (Claude Code, Codex or Cursor, the
provider you chose) write the full card, and the local label goes for good.
