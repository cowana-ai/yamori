# Yamori

A map of how a project works, every file as numbered pseudocode, and your agent to change it.

<p align="center">
  <a href="https://open-vsx.org/extension/cowana-ai/yamori"><img alt="Open VSX" src="https://img.shields.io/open-vsx/v/cowana-ai/yamori?label=Open%20VSX&color=161616"></a>
  <a href="https://open-vsx.org/extension/cowana-ai/yamori"><img alt="Open VSX downloads" src="https://img.shields.io/open-vsx/dt/cowana-ai/yamori?label=downloads&color=161616"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori"><img alt="VS Code Marketplace" src="https://img.shields.io/visual-studio-marketplace/v/cowana-ai.yamori?label=VS%20Code%20Marketplace&color=161616"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori"><img alt="VS Code Marketplace installs" src="https://img.shields.io/visual-studio-marketplace/i/cowana-ai.yamori?label=installs&color=161616"></a>
  <a href="https://github.com/cowana-ai/yamori/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-161616"></a>
  <a href="https://github.com/cowana-ai/yamori/actions/workflows/ci.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/cowana-ai/yamori/ci.yml?branch=main&label=tests"></a>
</p>

<p align="center">
  <img src="media/demo.gif" width="1120" alt="Yamori on nanoGPT in VS Code: Logic steps for train.py, the Your System map, dragging workflow cards, Inside GPT, a plan map, and a model.py file-change card.">
</p>

<p align="center">
  <a href="https://github.com/cowana-ai/yamori/blob/main/media/yamori-launch.mp4"><img src="media/yamori-launch.jpg" width="1120" alt="Watch the 25s demo of Yamori on nanoGPT in VS Code"></a><br>
  <a href="https://github.com/cowana-ai/yamori/blob/main/media/yamori-launch.mp4">Watch the 25s demo</a>
  &nbsp;·&nbsp;
  Music: Sascha Ende, <a href="https://ende.app">ende.app</a> (CC BY 4.0)
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori">VS Code Marketplace</a>
  &nbsp;·&nbsp;
  <a href="https://open-vsx.org/extension/cowana-ai/yamori">Open VSX</a>
  &nbsp;·&nbsp;
  <a href="https://try-yamori.dev">try-yamori.dev</a>
</p>

Yamori works in VS Code and Cursor, and in Claude Code, Codex, Cursor or any MCP client through the `yamori` command. No API key: it uses the Claude Code, Codex or Cursor login already on your machine. Python, JavaScript, TypeScript, Go, Rust, and Java. Free, [MIT](LICENSE).

## Install

Yamori has two parts that share one engine and one cache on your computer. Install either or both:

| | What you get | Install |
|---|---|---|
| **Editor extension** | The map, numbered pseudocode beside each file, plans you review | [VS Code or Cursor](#in-vs-code-or-cursor) |
| **For your agents** | Claude Code, Codex and Cursor can look things up in Yamori, and Claude Code and Codex get hooks that save them steps | [`npm install -g yamori`, then `yamori mcp install claude`](#in-claude-code-codex-and-cursor) |

Both use the Claude Code, Codex or Cursor login already on your machine. There is no API key and nothing to sign up for.

### In VS Code or Cursor

From the Extensions view, search for **Yamori** (`cowana-ai.yamori`), or:

```sh
code --install-extension cowana-ai.yamori
```

It is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori), and on [Open VSX](https://open-vsx.org/extension/cowana-ai/yamori) for Cursor and other compatible editors.

Open a file and click the gecko at the top right of the editor, or **Yamori** in the status bar. The first time, **Set up Yamori** offers **Use**, **Sign in**, or **Install** for Claude Code or Codex.

<p align="center">
  <img src="media/screenshots/setup.png" width="620" alt="Set up Yamori: Claude is signed in through Claude Desktop, and ChatGPT is installed but not signed in">
</p>

To give your agents Yamori from the editor, run **Yamori: Connect Claude Code, Codex & Cursor**. It does the same as `yamori mcp install` below, and needs no separate Node install.

### In Claude Code, Codex and Cursor

You need Node 22.13 or newer (`node --version`). Then:

```sh
npm install -g yamori
yamori mcp install claude    # Claude Code
yamori mcp install codex     # Codex
yamori mcp install cursor    # Cursor
```

Start a new agent session afterwards. Each `install` does two things:

- **Registers Yamori's MCP server** with that agent (`claude mcp add …`, `codex mcp add …`, or the `yamori` entry in `~/.cursor/mcp.json`). Agents can then ask it where things happen, read pseudocode, and see the map and your notes. The tools are in [docs/mcp.md](docs/mcp.md).
- **Adds Yamori's hooks** (Claude Code and Codex only) to `~/.claude/settings.json` or `~/.codex/hooks.json`, next to any hooks you already have. After each search or file read your agent makes, it also gets the functions involved, who calls them and what they call, so it needs fewer steps. This is the part that saves tokens ([numbers](#for-your-agents)). Codex asks you to trust a new hook once: open `/hooks` in Codex.

`--print` shows what would change without changing it. `--no-hooks` registers the server only. `--remove` takes both out. Yamori reads your project and never runs its code.

Installing globally keeps the hooks fast, since they run on every search and read. You can also skip the install and run `npx yamori mcp install claude`. That works too, but each hook call then goes through npx and is slower.

To register only the server, by hand:

<a href="https://cursor.com/install-mcp?name=yamori&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInlhbW9yaSIsIm1jcCIsIi0tcm9vdCIsIiR7d29ya3NwYWNlRm9sZGVyfSJdfQ%3D%3D"><img src="https://img.shields.io/badge/Add_to-Cursor-161616?logo=cursor&logoColor=white" alt="Add Yamori to Cursor"></a>

```sh
claude mcp add --scope user yamori -- npx -y yamori mcp
```

```sh
codex mcp add yamori -- npx -y yamori mcp
```

**Without Node.** Each release also has `yamori` as a single file for macOS, Linux and Windows. Install it with `brew install cowana-ai/tap/yamori`, or download it from [Releases](https://github.com/cowana-ai/yamori/releases) and put it on your `PATH`. Then run `yamori mcp install claude` as above.

### From the terminal

The same `yamori` command reads the map and pseudocode for you:

```sh
yamori find "where is the loss computed"   # the functions that answer it, with their code
yamori explain src/train.py                # a file's pseudocode
yamori stages                              # the map
```

`yamori changes` shows what changed since your last review, and `yamori doctor` what Yamori found on your machine. See [docs/cli.md](docs/cli.md).

## Your System

**Your System** is a map of the project: the workflows Yamori finds (you do not pick entry points), the stages of each one, and the steps in plain words. Open it from the project panel, or run **Yamori: Open System Map**, then **Map my system**.

- Workflows sit on a canvas you can pan, zoom, and drag. Arrows are what one hands to another. Dashed boxes are code they share.
- Stage cards open into steps as you zoom in, and fold back as you zoom out. **Expand all** shows every step. **Enlarge** fills the panel. A dragged box stays where you put it.
- Click a stage for what it takes and gives. Search matches steps across workflows, and forgives a typo, a word ending, and a few verbs that mean the same thing (pick, choose, select).
- Files a step only reads sit on the left. Files it writes sit on the right. Click one for the journey through the stages.
- Click a class to see what it is made of, read from the code with no model call. Python draws how data moves. JavaScript, TypeScript, Java, Go, and Rust show the parts in the order they are used.
- After an update, **What changed** is one sentence per behavior change, with the pseudocode before and after. Approve or reject it. The reason is kept.
- **Steer** (a trusted workspace only) previews a change across the steps it touches, then applies it or hands it to your agent.

<p align="center">
  <img src="media/screenshots/system.png" width="1120" alt="Your System for nanoGPT in VS Code: How nanoGPT works, with eight workflows on the canvas and Training runner in the center">
</p>

<p align="center">
  <img src="media/screenshots/system-inside.png" width="1120" alt="Inside GPT in Yamori, drawn from nanoGPT model.py: GPT is Block, CausalSelfAttention, and MLP, stacked 12 times">
</p>

Looking at the map does not call a model. It reads `.yamori/yamori.db` (SQLite, from the editor; VS Code 1.101 or newer). An update after you save redoes only the stages whose code changed. `yamori.map.layered` turns the layered cards off. **Expand all** still shows the full diagram.

The pictures and the 25s demo are VS Code with Yamori open on [nanoGPT](https://github.com/karpathy/nanoGPT) at `3adf61e`. The map was already in the project; the recording did not call a model.

## Read, edit, plan

Open a file as **Overview** (the goal and the main stages) or **Logic** (the steps, with math rendered). Click a line of pseudocode to jump to the code. Block titles also appear above the source.

<p align="center">
  <img src="media/screenshots/pseudocode.png" width="1120" alt="Yamori reading nanoGPT train.py as numbered Logic steps for estimate_loss, with the source beside it">
</p>

Edit the steps beside the file and your agent updates the code. You can also ask a block to explain better, or to be shorter, which changes only the explanation.

**Chat & plan** drafts steps on the plan canvas. Edit them, leave comments, or reject a file, then **Approve & implement**. With `yamori.chatInTerminal` (on by default), chat is one Claude Code or Codex session in the terminal. It knows the file, line, selection, and the step you have open. Plans from the agent's own plan mode (`/plan` in Claude Code, Plan mode in Codex) show up on the same canvas. `yamori.agentPlanMode` turns that off.

<p align="center">
  <img src="media/screenshots/plan.png" width="1120" alt="A plan on the Chat & plan canvas for nanoGPT: an MoE change across model.py and train.py, ready to Approve & implement">
</p>

**File links** is the other map: which files use which, grouped by folder, plus a reading order and a search that lights up every file mentioning a name.

**Review changes** shows added and removed pseudocode in Read and opens the matching source diff.

When a unit test calls a function, **Run with a test** shows the inputs, the output, and the lines that ran. In Restricted Mode, or for JavaScript and TypeScript tests, an AI simulation stands in and is labeled as one.

Try [examples/demo.py](examples/demo.py), a small logistic-regression example.

## For your agents

**Yamori: Connect Claude Code, Codex & Cursor** in the editor, or `yamori mcp install` in a terminal, registers Yamori's MCP server with your agents and adds its hooks to Claude Code and Codex ([how to install](#in-claude-code-codex-and-cursor)). It does not edit your instruction files (`CLAUDE.md`, `AGENTS.md`).

Through the extension, agents see seventeen tools. Reads come from the map, the pseudocode cache, and your notes, with no model call:

| Tool | What you get |
|---|---|
| `find` | Where or how something happens, in one call: the matching functions whole, with their callers and key callees. A file path alone gives the file's outline |
| `explain_file`, `get_pseudocode` | A file's pseudocode: an outline, one block, or all of it |
| `read_source` | Numbered source lines, or one function or class |
| `list_stages`, `get_stage`, `what_changed` | The workflows, one stage with your notes on it, and what changed since your last review |
| `get_view`, `get_plan` | What you have open, and the current plan |
| `save_plan`, `show_in_yamori` | Put a plan on the canvas, or bring a stage, file, or plan into view |
| `add_note`, `describe_step`, `done`, `save_pseudocode` | Add a note, reword a step on the map, finish an edit (so changed stages update once), or save pseudocode for a file that has none |
| `pseudocode_guide` | How to write pseudocode Yamori will accept |
| `propose_change` | Which files and steps to change for an intent. The only tool that calls a model, at most 20 times a day |

Without the extension, `yamori mcp` gives any agent seven of these: `find`, `explain_file`, `list_stages`, `get_stage`, `what_changed`, `add_note` and `propose_change`. Details are in [Yamori for your own agents](docs/agents.md) and [Your System](docs/stages.md#agents-mcp).

**Does it save tokens?** With the hooks, a little; with the MCP server alone, no. We asked Claude Code and Codex 36 questions about 4 open-source repos, with and without Yamori. With the hooks, Codex used about 11% fewer priced tokens and Claude Code cost 2–5% less, with the same or better answers. With only the MCP server, Codex spent more: it called Yamori, then searched anyway. Yamori is mainly for understanding a project: the map, your notes on its stages as rules for edits, pseudocode, and reviewing a plan before your agent changes code. Numbers: [docs/bench/performance.md](docs/bench/performance.md).

## Settings

Search Settings for Yamori. The ones you are most likely to touch:

| Setting | Default | |
|---|---|---|
| `yamori.map.layered` | on | Stage cards first. Zoom or **Expand all** for every step. |
| `yamori.map.followEditor` | on | Mark the stage the editor cursor is in. |
| `yamori.stages.autoUpdate` | on | After saves settle, update only stages whose code changed. |
| `yamori.chatInTerminal` | on | Chat in the VS Code terminal instead of the panel. |
| `yamori.agentPlanMode` | on | Show plans from the agent's own plan mode. |
| `yamori.agentHooks` | on | **Connect** also adds Yamori's hooks to Claude Code and Codex. |
| `yamori.obsidian.vaultPath` | empty | Notes go to the project's vault, the vault Obsidian has open, or `.yamori/notes/`. |
| `yamori.obsidian.auto` | on | Suggest a vault. Notes are not moved unless you agree. |
| `yamori.cache` | on | Reopen an unchanged explanation with no model call. |
| `yamori.autoRefresh` | `changedBlocks` | After a save, rewrite only blocks whose code changed. |

Notes stay between `<!-- yamori:start -->` and `<!-- yamori:end -->`. A name you set in Obsidian is kept. Everything under **Your notes** is yours.

## Privacy and cost

Explanations are cached in `~/.yamori/cache` on your computer, outside the project, and shared by every editor, the CLI and the MCP server. The map, review history, and layouts are in `.yamori/` inside the project, and that folder is gitignored. **Yamori: Clear Cached Explanations** deletes saved explanations.

In Restricted Mode, Yamori does not run project code and ignores workspace-controlled settings. Applying a change, Steer, or a real test run needs a trusted workspace.

Mapping and updates use the cheap model on your Claude or ChatGPT plan. Opening a cached file, or looking at the map, does not. A measured map of one 49-file project is in the [changelog](CHANGELOG.md).

## FAQ

**Does Yamori need an API key?**
No. The first click offers **Use**, **Sign in**, or **Install** for Claude Code or Codex.

**Can I use it on code an agent just wrote?**
Yes. Read the file as linked pseudocode, edit the steps, and let the agent update the source. **What changed** on the map is the plain-language review of that update.

**Does editing the pseudocode change the code?**
Yes, when you edit steps for the agent to apply. Asking a block to explain better, or to be shorter, changes only the explanation.

**Where does the code go?**
To the Claude Code or Codex CLI already signed in on your machine, under that tool's terms. Cached explanations stay on your computer.

**Is it free?**
The extension is free and [MIT](LICENSE). Generation uses your Claude or ChatGPT plan. Cached reads do not.

## Documentation

- [Getting started](docs/getting-started.md)
- [Your System](docs/stages.md)
- [Reading code](docs/reading.md)
- [Project guide](docs/project-guide.md): Files, File links, and [planning](docs/project-guide.md#plan-a-change)
- [Run a function with its tests](docs/tests.md)
- [Models, speed, and review](docs/models.md)
- [Yamori for your own agents](docs/agents.md) and the [MCP tools](docs/mcp.md)
- [The `yamori` command](docs/cli.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Credits](docs/credits.md)

## Contributing

Bug reports, ideas, and pull requests are welcome. [Contributing](CONTRIBUTING.md) covers tests and how to open a PR.

## License

[MIT](LICENSE). The gecko mascot is separate artwork and is not covered by the code license. Bundled third-party components are listed in [Credits](docs/credits.md).
