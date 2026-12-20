<p align="center">
  <img src="packages/vscode/media/yamori.png" width="104" alt="Yamori's gecko samurai mascot">
</p>

<h1 align="center">Yamori</h1>

<p align="center">
  <strong>See how your project works, and what your agents did to it.</strong><br>
  A plain-language map of your code for you, and the same map for Claude Code, Codex and Cursor.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori"><strong>Install for VS Code</strong></a>
  &nbsp;·&nbsp;
  <a href="https://open-vsx.org/extension/cowana-ai/yamori"><strong>Install for Cursor</strong></a>
  &nbsp;·&nbsp;
  <a href="https://try-yamori.dev">Project website</a>
</p>

<p align="center">
  <img src="media/demo.gif" width="960" alt="Yamori in VS Code showing numbered Logic steps, the Your System map, and a proposed change on the plan canvas">
</p>

<p align="center">
  <a href="https://github.com/cowana-ai/yamori/blob/main/media/yamori-launch.mp4">Watch the 25-second nanoGPT demo</a>
  &nbsp;·&nbsp;
  Music by <a href="https://ende.app">Sascha Ende</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)
</p>

When agents write much of your code, Yamori shows you the whole system in
plain words, so you can understand it and steer it without reading every line.
It maps your project into workflows and stages, reads each file as short
pseudocode, and checks your agents' sessions against the code they changed.
Your agents get the same map, through an MCP server and hooks inside their own
loop.

It uses the Claude Code, Codex or Cursor sign-in you already have. No API key.
Looking at a saved map or explanation never calls a model.

## What it does

- **Your System.** A zoomable map of how the project works: workflows, their
  stages, inputs, outputs and shared code. Zoom into a stage for its steps, or a
  class for its structure. Under the map, a timeline shows your commits and your
  agents' sessions; drag it back to see the project as it was.
  [System map guide](docs/stages.md)
- **What your agents did.** Yamori reads this project's Claude Code and Codex
  session logs on your computer and checks them against the code. It says so the
  first time, and **Never for this repo** (or `--no-agents` in the browser) turns
  it off. The
  panel beside the map shows what each agent decided and did, such as a test it
  said it would add but didn't, or a failed run it didn't mention, with the log
  line and the diff as evidence. **Send** passes a note to that agent, and
  **Rules for agents** keeps your rules in the project's `AGENTS.md`.
- **Plans, reviewed like commits.** A plan from an agent's own plan mode (`/plan`
  in Claude Code, Plan mode in Codex) opens on the map by itself. Yamori shows
  what you asked, what the plan decided that you didn't ask for, and why the
  agent says it chose it, quoted from its own words.
  [Plan mode](docs/stages.md#chat-plan-and-change-things-in-the-terminal)
- **Code as pseudocode.** **Overview** gives a file's goal and main stages;
  **Logic** gives numbered steps with rendered formulas. Click a step to jump to
  its source. Each step is checked against the source, and a name the code
  doesn't have is flagged. **Run with a test** steps through a function's inputs,
  output and executed lines. [Reading guide](docs/reading.md)
- **A local agent that keeps the map true.** A small model on your computer
  watches saves and commits, marks what went stale, and words new steps. Code
  never leaves your machine, and it works only when the machine is idle and on
  power. [Local agent guide](docs/local-agent.md)
- **Steer changes, and hear what changed.** Say what should change: **Steer**
  finds the stages it touches and previews the edit before anything is written.
  When a commit changes how much of the program behaves, **Yamori asks** says so
  in a few plain sentences; every other change is history on the timeline, with
  nothing to approve. [Planning guide](docs/project-guide.md#plan-a-change)

## Hooks for agents

Connecting an agent adds Yamori to the agent's own loop, with no tool for it to
choose:

- **After each search,** the agent gets the functions its matches are in, the
  likeliest ones whole.
- **After each file read,** it gets who calls that code and what it calls.
- **Once it reads code a hook already sent,** the rest of the session gets names
  only, so the hooks stop spending tokens the agent doesn't use.

Measured side by side on 36 questions, with the same answers: Codex used 3% fewer
priced tokens and 11% fewer tool calls; Claude Code cost the same as without
Yamori, with 25% fewer tool calls, finishing 5% sooner. That's a modest effect,
and on a large unmapped project there is no saving yet.
[Benchmark and method](docs/agents.md#does-it-save-agent-tokens)

The hooks sit next to your own and never replace them. Claude Code gets one
`PostToolUse` hook (Grep, Read, Bash) in `~/.claude/settings.json`; Codex gets
one (Bash) in `~/.codex/hooks.json` and asks you to trust it once in `/hooks`.
Your `CLAUDE.md` and `AGENTS.md` are never edited. Agents can also ask the map
directly through seven MCP tools (`find`, `explain_file`, `list_stages`,
`get_stage`, `what_changed`, `add_note`, `propose_change`).
[Agent guide](docs/agents.md) · [MCP tools](docs/mcp.md)

## What's new since 0.28

- **Hooks come with connecting.** **Connect Claude Code, Codex & Cursor** and
  `yamori mcp install` add the search and read hooks above. `--no-hooks` or the
  `yamori.agentHooks` setting registers the server only.
- **A code index for agents.** `find` searches every function in the project from
  a full-text index kept current by file size and time, and the MCP server starts
  in about a third of the time and memory.
- **The local agent works while you look at the map.** In the editor or the
  browser map, one per project, and for 5 minutes after; opening the map again
  catches up on what your agents changed meanwhile. While an agent works, its
  Yamori session keeps the browser map ready: `yamori open` shows it.
- **Plan reviews.** What a plan decided on its own, as described above, in VS
  Code and in the browser map.
- **The map stays true with no extra AI.** Steps follow their functions to new
  lines and files, deleted files leave, and new code joins the map.
- **A gecko to each file your agents read.** Watch reads land on the map as they
  happen.
- **Update notices.** The CLI says when a newer version is out; the extension
  names what's new after it updates.
- **Lighter and steadier.** Resting geckos draw 10 times a second instead of 60,
  and agent sessions on Windows no longer stop loading.

[Changelog](CHANGELOG.md)

## Install

**VS Code or Cursor**

```sh
code --install-extension cowana-ai.yamori
```

Or search for **Yamori** (`cowana-ai.yamori`) in Extensions. Open a source file
and click the gecko in the editor toolbar, or **Yamori** in the status bar. If
asked, **Set up Yamori** helps you choose and sign in to a provider.

**Claude Code, Codex and Cursor agents**

From the editor, run **Yamori: Connect Claude Code, Codex & Cursor**. From a
terminal, with Node.js 22.13 or later:

```sh
npm install -g yamori
yamori mcp install claude    # Claude Code
yamori mcp install codex     # Codex
yamori mcp install cursor    # Cursor (server only, no hooks)
```

Start a new agent session after connecting. `--print` shows what would change,
and `--remove` undoes it. [Agent guide](docs/agents.md)

To register only the MCP server, with no hooks, use
[Add Yamori to Cursor](https://cursor.com/install-mcp?name=yamori&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInlhbW9yaSIsIm1jcCIsIi0tcm9vdCIsIiR7d29ya3NwYWNlRm9sZGVyfSJdfQ%3D%3D)
or:

```sh
claude mcp add --scope user yamori -- npx -y yamori mcp
codex mcp add yamori -- npx -y yamori mcp
```

**The local agent**

The first time Yamori starts in a trusted folder, it downloads its runtime and
model (about 3 GB), with progress you can cancel, unless the model already runs
in Ollama or another local server. Where the model may not fit, it asks first.
To skip it, turn off `yamori.watcher.enabled` in VS Code's user settings, or set
`{"localAgent": {"enabled": false}}` in `~/.yamori/config.json`.

## Use it

In the editor: **Your System** for the map, **Overview** or **Logic** to read a
file, **Chat & plan** to plan a change. Try the
[logistic regression example](examples/demo.py).

From a terminal:

```sh
yamori find "where is the loss computed"   # functions with their code, callers and callees
yamori explain src/train.py                # a file's pseudocode
yamori stages                              # the project's parts and stages
yamori serve                               # the map in your browser
yamori doctor                              # check your setup
```

[CLI reference](docs/cli.md) · [Setup guide](docs/getting-started.md)

## How it works

One engine runs the extension, the CLI and the MCP server, so they share one map
and one cache. The project map lives in the project's `.yamori/` folder;
explanations are cached in `~/.yamori/cache` and reused until the code changes.
New explanations use your AI CLI; the local agent uses a model on your machine.
[Architecture](docs/architecture.md)

## Requirements

- VS Code 1.90 or later (the system map needs 1.101), or Cursor.
- Node.js 22.13 or later for the CLI.
- Claude Code, Codex or Cursor's CLI, signed in, for new explanations and plans.
- Python, JavaScript, TypeScript, Go, Rust or Java.

## Your data

- Source context for an AI request goes only to the provider you choose. While
  the agents panel is open, what Yamori read in your agents' logs goes there too,
  to be put in plain words; a plan review sends your request, the agent's
  reasoning and the plan once.
- Agent logs are read on your computer. Snapshots of your agents' turns are kept
  in `~/.yamori/history` by default, outside your repository.
- Running project code, **Steer**, applying a plan, or adding a rule to
  `AGENTS.md` needs a trusted workspace, and the rules file changes only when you
  click.
- The CLI asks the npm registry for the latest version at most once a day
  (`yamori config set updateCheck false` turns it off).

[Security policy](SECURITY.md)

## More

- [Project guide](docs/project-guide.md) · [Models and performance](docs/models.md) · [Agent benchmarks](docs/bench/performance.md)
- [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) · [CI status](https://github.com/cowana-ai/yamori/actions/workflows/ci.yml)

## License

The application code is licensed under [MIT](LICENSE). The gecko samurai mascot
is separate artwork. For artwork credits and bundled third-party licenses, see
[Credits](docs/credits.md).
