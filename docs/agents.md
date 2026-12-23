# Yamori for your own agents

[← Yamori](../README.md) · [Getting started](getting-started.md) · [Reading](reading.md) · [Project guide](project-guide.md) · [Tests](tests.md) · [Models & speed](models.md) · [Agents](agents.md) · [MCP tools](mcp.md) · [CLI](cli.md) · [Development](development.md)

Your own Claude Code, Codex, Grok, Cursor and Antigravity sessions can look things up in Yamori's project map and its pseudocode. When they read a file to understand it, they can also save pseudocode for it, so you see that explanation in Yamori without pressing a button.

## Connect once

Run **Yamori: Connect Claude Code, Codex, Grok, Cursor & Antigravity**, or press **Connect agents** in the Project guide. Yamori asks first. It registers its knowledge server with each agent that is installed and, except for Cursor, adds its hooks:

- Claude Code: `claude mcp add --scope user yamori …`, and a `PostToolUse` hook (Grep, Read, Bash) in `~/.claude/settings.json`
- Codex: `codex mcp add yamori …`, and a `PostToolUse` hook (Bash) in `~/.codex/hooks.json`; Codex asks you to trust a new hook once, in `/hooks`
- Grok: `grok mcp add yamori …`, and a `PostToolUse` hook (its `grep`, `read_file` and shell) in its own file, `~/.grok/hooks/yamori.json`. Grok runs hooks only in folders you trust: run `/hooks-trust` once per project. Grok also reads Claude Code's hooks; Yamori answers each tool call once either way.
- Cursor, when it is installed: a `yamori` entry in `~/.cursor/mcp.json` (no hooks)
- Antigravity, when its editor or its CLI is installed: a `yamori` entry in `~/.gemini/config/mcp_config.json`, which both read, and a `yamori` entry in `~/.gemini/config/hooks.json`. Antigravity can't add to a tool's result, so Yamori keeps its answer after a search or read and hands it over as a system message just before the next model call (a `PreInvocation` hook). Yamori reads a search's matches from the result Antigravity sends with the tool call; when a result is missing, it runs the same search in the project's code files.

You can also connect one agent at a time from the map: each agent on this computer has a chip in the map's bottom bar (its gecko, a dot while it works). Click it for its card, which lists its sessions in this project and what is connected. **Connect** there says which of the agent's files it changes, and changes them on a second click. It works in VS Code and in the browser map (`yamori serve`), where it does what `yamori mcp install <agent>` does.

## Your agents on the map

The bottom bar shows a chip for each agent that is installed, or whose sessions are on the map:

- **A dot** while one of its sessions is working (its log is still growing).
- **A hollow circle** when it is signed in but Yamori's tools aren't in its settings.

Its card says whether it is signed in, lists its newest sessions in this project (a click opens one, as search does), and marks what is connected: whether Yamori reads its sessions (`yamori.agentWatch.agents` in VS Code), Yamori's tools and hooks in its own settings (read from its files, nothing run), and whether it writes Yamori's plain words in this project (**Use it for Yamori's words** makes it the Pseudocode provider). **Settings › Agents** lists them as rows (each with its CLI, whether it is signed in and connected, and Connect), and an agent whose CLI isn't installed under **Not on this computer**. Settings is a set of pages with a menu: Agents, AI writing and Rules for agents, then Yamori asks, Yamori history and your learning trail for this project.

The hooks save steps: after each search your agent makes, it gets the functions the matches are in, the likeliest ones whole, and after each read, who calls that code and what it calls, so it needs fewer reads (see below). Once the agent reads code a hook already sent, the rest of the session gets names only. They sit next to your own hooks and never replace them. Turn off **yamori.agentHooks** and connect again to register the server only. Your instruction files (`CLAUDE.md`, `AGENTS.md`) are not edited. Small launchers in Yamori's storage folder start the server and the hook from the installed extension, so updating Yamori never breaks them. **Yamori: Disconnect Claude Code, Codex & Cursor** removes both. If an earlier version of Yamori added other hooks or a rules block, connecting or disconnecting removes those too, and leaves everything of yours alone.

The server finds the project from the agent's working folder and maps it by itself if needed, so it works with VS Code closed. Files that changed since the last scan are rescanned before it answers.

### Without the extension

Any agent can run the server straight from npm, with no editor open:

```sh
npx yamori mcp install claude   # or codex, grok, cursor, antigravity; --print shows what it changes
```

That registers `npx -y yamori mcp`, the lean tools, and for every agent but Cursor the same hooks as above (`--no-hooks` for the server only; `yamori hook install` adds or removes just the hooks). The two registrations use the same name, `yamori`: installing one replaces the other instead of adding a second server.

## What agents can ask

The lean tools (`npx yamori mcp`) are `find`, `explain_file`, `list_stages`, `get_stage`, `what_changed`, `add_note`, `propose_change`, `past_sessions`, `task_brief` and `review_worktree`. Through the extension, agents also get what needs the editor: what you have open (`get_view`), the Plan canvas (`get_plan`, `save_plan`), bringing something into view (`show_in_yamori`), and writing pseudocode (`pseudocode_guide`, `save_pseudocode`). Every tool, argument and answer budget is in [mcp.md](mcp.md).

Answers are marked as untrusted project data. The server never runs project code or reads outside the project folder. Only `propose_change` calls a model, and it is rate-limited.

## One agent hands work to others

A manager agent (say, Grok) can split work between workers (say, Claude Code), each in its own git worktree:

1. It calls `task_brief` with the task and, if it knows them, the files or folders. Without files, Yamori looks for the code from the task's words and says that the scope is a guess; only a scope the manager named is used to say what left it. The answer is what the worker needs: the code's stages with your notes, earlier sessions on the same files, and other worktrees already changing them. When it fits the answer's budget, the code in scope and the others' exact changes come with it, each whole, so the manager doesn't have to read them again.
2. The worker does the work in its worktree. There, Yamori's tools read the main checkout's map and past sessions.
3. The manager calls `review_worktree`: what changed by stage, what is outside the brief, files another worktree changes too, and what the worker's sessions show, such as a failed test run. It also says what no checkout can see from inside: whether the work merges with each other worktree that changes the same files and into the branch it left (git's own answer), and how far the worker's own task list is. A small change comes with its whole diff.

The hooks help agents that never call a tool. In a repo with more than one worktree, an agent that reads or edits a file another worktree is changing is told which one, with that change when it is short. When its own edit to such a file no longer merges with the other worktree's change, it is told so at that edit, once ("Git cannot merge this change to src/price.ts with two-years as it stands"), while it can still write the change another way. An edit outside the worktree's brief gets the brief's scope, and `git worktree list` gets a line on what each worktree changes. Each is said once per session, nothing is said when nothing overlaps, and work already merged doesn't count. With more than eight worktrees the facts are read in the background, so the first answer can come a call later.

You see the same on the map: [Worktrees](stages.md#worktrees-agents-working-at-once).

## Agents share what they learn

When an agent reads a whole file to understand it and Yamori has no pseudocode for it, the agent can write pseudocode with Yamori's own writing rules (`pseudocode_guide`) and save it (`save_pseudocode`):

- Yamori validates it like any explanation: blocks and line links must fit the file.
- It then appears in the Project guide and in the reader, labelled "Written by Claude Code during an agent session". Opening it uses no AI.
- An agent never replaces current pseudocode that Yamori wrote. It may replace outdated pseudocode, or its own.
- **Names are checked against the source.** A save that uses a name found nowhere in the file or the project is refused, and the answer names the block and the name, so the agent can fix it and save again. Other findings (a number the source doesn't contain, a side effect left unsaid) are reported with the saved result. See [Checked against the source](reading.md#checked-against-the-source).

## Does it save agent tokens?

No, not in our benchmark. In the benchmark in [scripts/bench-mcp](../scripts/bench-mcp/results/2026-11-29/RESULTS.md), 30 read-only questions on three open-source projects (nanoGPT, h3 and lazydocker), Claude Code and Codex answered just as well with Yamori as without it (97% correct in both) but used 32% more tokens (median per question). Claude Code's bill barely moved (+1%), because the extra tokens were cached.

What the transcripts show: Yamori's answers usually point at the right function, but agents still check them by reading and searching around them, and every extra step costs a turn. We then made `find` return whole functions with their most related callees, which stopped agents re-reading what it returned; they went on reading other files and searching anyway, and used more tokens ([what we tried](bench/agent-optimization.md)). So Yamori doesn't claim to save tokens. What it adds is understanding: the map, your notes on stages as rules for edits, plans you review, and agents' explanations reaching you.

Since then two things changed ([numbers](bench/performance.md), [how the index works](indexing.md)). The MCP server got cheaper per call: `find` searches the whole project, answers are 23–30% smaller, and the server starts in ~55 ms and 60 MB; that cut Claude Code's extra cost from +10% to +1%, but Codex still spends more with it. And Yamori can now work inside the agent's own loop with no tool to choose: `yamori hook install claude` (or `codex`) adds hooks that, after each grep, name the functions the matches are in (the likeliest whole), and after each read, say who calls what was read and what it calls. Measured side by side on 36 questions ([results](../scripts/bench-mcp/results/2026-12-04-hooks-adaptive/RESULTS.md)), with the same answers: Codex uses 3% fewer priced tokens and 11% fewer tool calls; Claude Code costs the same as without Yamori but makes 25% fewer tool calls and finishes 5% sooner. The hooks used to cost Claude Code 4% more; they now send only names once an agent reads past their answers, and no code after a read. On a large unmapped project (Django) there is no saving yet. A modest effect, not a large one.

## Optional: text copies in the project

Turn on `yamori.pseudocodeMirror` to keep plain-text pseudocode in `<project>/.yamori/pseudocode/<path>.md`, plus `.yamori/INDEX.md` listing each file with its size and purpose. It's off by default because Yamori's tools don't need it; it's there for agents or scripts that read files directly. When on, Yamori adds `.yamori/` to `.git/info/exclude`, which stays on your machine.

## Read the human's current plan

`get_plan` reads the saved Plan canvas directly from extension storage: the goal, proposed steps and source ranges, comments, statuses, and rejected files. Rejected/skipped steps are excluded by default. Use `include_skipped: true` to inspect them, `path` to focus on one file, and `include_pseudocode: true` for generated before/proposed snippets. Plans are proposals, not evidence that code has been changed. Inspect current source before acting on a range.

The `.yamori` folder is an optional grep-friendly mirror. It is not required for MCP plan access; disabling the mirror does not delete the plan or explanations in extension storage. A running agent may need to reconnect/restart its MCP session to discover a newly installed tool.
