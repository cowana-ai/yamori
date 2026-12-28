<p align="center">
  <img src="packages/vscode/media/yamori.png" width="104" alt="Yamori's gecko samurai mascot">
</p>

<h1 align="center">Yamori</h1>

<p align="center">
  <strong>See how your project works, and what your agents did to it.</strong><br>
  A plain-language map of your code for you, and the same map for your coding agents.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori"><strong>Install for VS Code</strong></a>
  &nbsp;·&nbsp;
  <a href="https://open-vsx.org/extension/cowana-ai/yamori"><strong>Install for Cursor</strong></a>
  &nbsp;·&nbsp;
  <a href="https://try-yamori.dev">Project website</a>
</p>

<p align="center">
  [![Yamori MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/cowana-ai/yamori/badges/score.svg)](https://glama.ai/mcp/servers/cowana-ai/yamori)
</p>

<p align="center">
  <img src="media/demo.gif" width="960" alt="Yamori on karpathy/llm-council: the map, the steps in the order they run, a step in plain pseudocode with the code behind a line, an AI call with its four models, the real prompt it sends, the next prompt its answer goes into, and what a worktree changes before it is merged">
</p>

<p align="center">
  <a href="https://github.com/cowana-ai/yamori/blob/main/media/yamori-launch.mp4">Watch it as a 28-second video</a>
  &nbsp;·&nbsp;
  Filmed on <a href="https://github.com/karpathy/llm-council">karpathy/llm-council</a> (not affiliated)
</p>

When agents write much of your code, Yamori shows you the whole system in
plain words, so you can understand it and steer it without reading every line.
It maps your project into workflows and stages, reads each file as short
pseudocode, and checks your agents' sessions against the code they changed.
Your agents get the same map, through an MCP server and hooks inside their own
loop.

It uses the Claude Code, Codex, Cursor, Grok or Antigravity sign-in you already
have. No API key. The map's structure is read from the code with no model; your
AI writes the plain words, and each text is kept until the code behind it changes.

## What it does

- **Your System.** A zoomable map of how the project works: workflows, their
  stages, inputs, outputs and shared code. Zoom into a stage for its steps, or a
  class for its structure. Under the map, a timeline shows your commits and your
  agents' sessions; drag it back to see the project as it was.
  [System map guide](docs/stages.md)
- **What your agents did.** Yamori reads this project's Claude Code, Codex, Grok
  and Antigravity session logs on your computer and checks them against the code.
  It says so the first time, and **Never for this repo** (or `--no-agents` in
  the browser) turns it off. The panel beside the map shows what each agent
  decided and did, such as a test it said it would add but didn't, or a failed
  run it didn't mention, with the log line and the diff as evidence. **Send**
  passes a note to that agent, and **Rules for agents** keeps your rules in the
  project's `AGENTS.md`.
- **Plans, reviewed like commits.** A plan from an agent's own plan mode (`/plan`
  in Claude Code, Plan mode in Codex, Grok's plan mode, Antigravity's
  implementation plan) opens on the map by itself. Yamori shows
  what you asked, what the plan decided that you didn't ask for, and why the
  agent says it chose it, quoted from its own words.
  [Plan mode](docs/stages.md#chat-plan-and-change-things-in-the-terminal)
- **Code as pseudocode.** Zoom into a step for what its function does, in
  numbered lines with rendered formulas. Click a line to see its source. From an
  editor, the gecko opens the map at the step you are in.
  [Reading guide](docs/reading.md)
- **A map that keeps up.** Every save and commit reaches the map at once, with no
  model. When a commit changes how much of the program behaves, **Yamori asks**
  says so in a few plain sentences; every other change is history on the
  timeline, with nothing to approve. [Yamori asks](docs/yamori-asks.md)
- **Steer changes.** Say what should change: **Steer** finds the stages it touches
  and previews the edit before anything is written.
  [Plans and changes](docs/stages.md#chat-plan-and-change-things-in-the-terminal)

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
Grok and Antigravity get theirs in their own settings; Cursor gets the MCP server
only. Connecting never edits your `CLAUDE.md` or `AGENTS.md`. Agents can also ask the map
directly through eight MCP tools (`find`, `explain_file`, `list_stages`,
`get_stage`, `what_changed`, `add_note`, `propose_change`, `past_sessions`).
[Agent guide](docs/agents.md) · [MCP tools](docs/mcp.md)

## What's new

- **One map, everywhere.** VS Code and the browser show the same screen. The older
  file reader, project guide and Plan panels are gone from VS Code.
- **See what each agent is changing.** The map is quiet at first: each part, and
  what it does in one line. With agents on several jobs at once, press a job and
  the parts it changes light up; press a part to read Before, After and How it
  runs, in plain words. When two jobs meet, even in different files and when git
  can merge them, the gecko says what would go wrong ("The receipt is wrong. A $5
  order would print as $500."), and when git cannot join two jobs it says so before
  you press anything. You can send either to an agent open in Orca, in words you
  can change.
  [Who is working](docs/stages.md#see-who-is-working-and-where)
- **Every AI call, explained.** Search the map for an AI call or a machine-learning
  model to see what it is told, the files its prompt comes from, what it gives
  back, and the steps around it.
- **Past agent sessions.** Search finds them by what was asked, said or changed,
  and a part lists the sessions that worked on it.
- **Grok and Antigravity.** Yamori reads their sessions and plans, connects to
  them, and can use either as its own AI, next to Claude Code, Codex and Cursor.
- **Your agents at a glance.** A chip for each agent in the map's bottom bar, and
  an Agents page in Settings to connect them.
- **Nothing to approve, no model to download.** The map follows each save within
  half a second. The change review and the on-device model are gone.

[Changelog](CHANGELOG.md)

## Install

**VS Code or Cursor**

```sh
code --install-extension cowana-ai.yamori
```

Or search for **Yamori** (`cowana-ai.yamori`) in Extensions. Open a source file
and click the gecko in the editor toolbar, or **Yamori** in the status bar. If
asked, **Set up Yamori** helps you choose and sign in to a provider.

**Claude Code, Codex, Grok, Cursor and Antigravity agents**

From the editor, run **Yamori: Connect Claude Code, Codex, Grok, Cursor & Antigravity**. From a
terminal, with Node.js 22.13 or later:

```sh
npm install -g yamori
yamori mcp install claude    # Claude Code
yamori mcp install codex     # Codex
yamori mcp install grok      # Grok
yamori mcp install cursor    # Cursor (server only, no hooks)
yamori mcp install antigravity  # Antigravity, its editor and CLI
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

## Use it

In the editor: click the gecko for the map, at the file you are in. The browser
shows the same map. Try the
[logistic regression example](examples/demo.py).

From a terminal:

```sh
yamori find "where is the loss computed"   # functions with their code, callers and callees
yamori explain src/train.py                # a file's pseudocode
yamori stages                              # the project's parts and stages
yamori open                                # the map in your browser
yamori doctor                              # check your setup
```

[CLI reference](docs/cli.md) · [Setup guide](docs/getting-started.md)

## How it works

One engine runs the extension, the CLI and the MCP server, so they share one map
and one cache. The project map lives in the project's `.yamori/` folder;
explanations are cached in `~/.yamori/cache` and reused until the code changes.
Your AI CLI writes new explanations and the map's plain words, some when you open
them and some in the background after a change. Background work runs only in folders
you trust, with at most 150 updates a day (`yamori.aiCallsPerDay`).
[Architecture](docs/architecture.md)

## Requirements

- VS Code 1.90 or later (the system map needs 1.101), or Cursor.
- Node.js 22.13 or later for the CLI.
- Claude Code, Codex, Cursor's, Grok's or Antigravity's CLI, signed in, for new explanations,
  plans and chat.
- Python, JavaScript, TypeScript, Go, Rust or Java.

## Your data

- Source context for an AI request goes only to the provider you choose. While
  the agents panel or a feature's card is open, what Yamori read in your agents'
  logs and changes goes there too, to be put in plain words; so does a commit
  **Yamori asks** about. A plan review sends your request, the agent's reasoning
  and the plan once.
- Agent logs are read on your computer. Snapshots of your agents' turns are kept
  in `~/.yamori/history` by default, outside your repository.
- **Steer**, approving or applying a plan, or adding a rule to
  `AGENTS.md` needs a trusted workspace, and the rules file changes only when you
  click.
- The CLI asks the npm registry for the latest version at most once a day
  (`yamori config set updateCheck false` turns it off).

[Security policy](SECURITY.md)

## More

- [Reading guide](docs/reading.md) · [Models and performance](docs/models.md) · [Agent benchmarks](docs/bench/performance.md)
- [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) · [CI status](https://github.com/cowana-ai/yamori/actions/workflows/ci.yml)

## License

The application code is licensed under [MIT](LICENSE). The gecko samurai mascot
is separate artwork. For artwork credits and bundled third-party licenses, see
[Credits](docs/credits.md).
