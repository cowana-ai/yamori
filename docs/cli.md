# The `yamori` command

[← Yamori](../README.md) · [MCP tools](mcp.md) · [Agents](agents.md) · [Architecture](architecture.md) · [Development](development.md)

The same map and pseudocode as the extension, from a terminal. Run it with `npx yamori …`, or
install it once with `npm i -g yamori`. It needs Node 22.13 or newer, unless you use the
single-file binary (`brew install cowana-ai/tap/yamori`, or a file from the GitHub
release), which has no Node requirement.

```sh
npx yamori explain src/train.py
```

## Commands

| Command | What it does |
|---|---|
| `yamori explain <file>` | Prints the file's pseudocode: numbered blocks with their source lines (`L120–124`). `--outline` for block titles, `--line <n>` or `--symbol <name>` for one block. With no cached pseudocode it offers to generate it (costly); `--no-generate` exits 3 instead. `--provider`, `--model` and `--effort` choose the AI. |
| `yamori stages [part]` | Lists the parts, or one part's stages in order. `--stage <id>` shows one stage: its steps, your notes (the rules for edits there) and pending changes. `--full` adds inputs, outputs and files; `--pseudocode` adds each step's pseudocode. |
| `yamori stages generate --entry <file[:symbol]>` | Maps a part from its entry point (costly), as in `--entry main.py:run_agent`. |
| `yamori changes` | Stage changes since your last review, newest first. `--all` for every change, `--workflow <id>`, `--limit <n>` (1–50). |
| `yamori open [folder]` | Opens the project's map in your browser: the one an agent's Yamori session or `yamori serve` already serves, else it serves it here (as `yamori serve --open`, until Ctrl-C). `YAMORI_BROWSER` names another command to open the address with. |
| `yamori serve [folder]` | Shows the map in your browser at `http://localhost:4820/` until you press Ctrl-C: the same Your System page as in VS Code, on the same data (the folder's `.yamori/yamori.db`, and the pseudocode, notes and plans VS Code keeps for it, else `~/.yamori/cache`). A folder never mapped shows **Map my system** with its cost first. Served to this machine only; it never edits your files, and calls your AI CLI only when you ask it to describe, map or update, and for the map's background updates after a change. `--port <n>` (the next free port is used when it is taken), `--theme dark\|light\|hc`, `--editor code` (or `cursor`) to open code links in your editor, `--open` to open it in your browser too. It reads this folder's Claude Code and Codex session logs on this machine to show your agents' work on the map, and says so once when it starts; `--no-agents` leaves them unread (also on `yamori open`, when it serves the map itself). When the folder's map is already served (by an agent's session or another `yamori serve`), it says where and stops. It runs Yamori's [local agent](local-agent.md) while a page of the map is open and for 5 minutes after (one per project: the editor's goes first), and its first start, before the map opens, sets up the local model the first time (Ctrl-C skips it), as the extension does. It works from the npm package and the source checkout; the copies inside the VS Code extension and the single-file binary don't serve the map yet. |
| `yamori find <question or name>` | Where/how in this project, the same answer as the MCP `find` tool: the best functions with their current numbered lines, callers and most related callees, or a file's outline when you give a path. `--also <query>` (up to twice) answers more in one call, `--limit <n>` (1–10), `--brief` for locations without code, `--json` for the machine fields. Exits 3 when nothing matches. It skips the rest of the command line at start-up, so agents that work in a shell (Codex) can call it in a loop; the first call in a project builds its code index (seconds on a large repo), later ones take a fraction of a second. |
| `yamori hook install <claude\|codex>` | Just the hooks (`yamori mcp install` and the extension's Connect add them too): puts Yamori inside the agent's own loop through its hooks, with no MCP tool to choose. After each search (Claude's Grep, or `rg`/`grep`/`git grep` in a shell): the functions the matches are in, the likeliest ones whole. After each read (Claude's Read, or `sed -n`/`cat`/`head`/`tail`/`nl`): who calls what was read and what it calls, by name. Once the agent reads code a search answer already sent, later searches in that session get names and lines only; a session gets at most 6,000 characters. After each edit (Claude's Edit/Write, Codex's apply_patch): nothing for the agent; a background worker brings the map up to date with those files (see [Your System](stages.md#keeping-the-map-true-to-the-code-with-no-ai)). Code the agent already read or was sent isn't sent again. Writes `~/.claude/settings.json` or `~/.codex/hooks.json`, keeping your own hooks (Codex asks you to trust a new hook once, in `/hooks`). `--events` to pick among `grep`, `read` and `edit` (default all three), `--print` to only show the entries, `--remove`. `--history` (Claude Code only) adds Yamori history's own hooks instead: `PostToolUse` on Edit, Write, MultiEdit, NotebookEdit and Bash, and `Stop`, running `yamori hook history`; a plain install never adds them, and `--history --remove` takes out only those. |
| `yamori hook` | What those hooks run: reads the hook's JSON on stdin, prints `additionalContext` (or nothing), always exits 0. Code already sent in the same session is named, not repeated. `YAMORI_HOOK_LOG=<file>` logs each call. |
| `yamori hook history` | What the history hooks run: a snapshot of the folder after the tool or at the turn's end, unless the tree is the session's last one, into the same refs the map's agent view writes (`~/.yamori/history`, or `refs/yamori/` in the project's `.git` in fast mode). The first call in a session takes the "before" first, with the edited file's original text when Claude Code sends it. Only folders Yamori already keeps a history for are captured; the log tailer skips sessions the hooks capture. Prints nothing, always exits 0. |
| `yamori mcp` | Runs the MCP server on stdio for an agent: `--tools lean` (default), `editor` or `all`; `--log-file`. It keeps the project's browser map available for you (for a mapped project, from the npm package or the source checkout): it reads the project only on the first visit, and Yamori's [local agent](local-agent.md) works there only while a page is open. `list_stages` answers carry its `map` address. See [mcp.md](mcp.md). |
| `yamori mcp install <claude\|codex\|cursor>` | Registers `npx -y yamori mcp` (the binary's own path when run from the single-file binary) with that agent, with the same code as the extension's **Connect agents**, and for Claude Code and Codex adds Yamori's grep and read hooks (see `yamori hook install`); `--no-hooks` registers the server only. `--print` shows the command or config and changes nothing; `--scope user\|project` for Claude Code (the hooks always go in your user settings); `--remove` unregisters it and takes the hooks out. |
| `yamori config get [key]`, `set <key> [value]`, `path` | Reads or changes `~/.yamori/config.json`: `provider`, `model`, `effort`, `providerPaths.<claude\|codex\|cursor>`, `obsidianVault`, `sendSource`, `autoUpdate`, `updateCheck`. `set` with no value removes the key; a bad value is refused. |
| `yamori watch setup` | Shows the sizes of any missing local-agent downloads and asks before installing the verified runtime and model, also after a first start you skipped. `--model` selects a model, `--yes` accepts the download. |
| `yamori watch status` | Shows the detected local runtime and model and whether the machine is free to run it. |
| `yamori doctor` | Checks Node (or, for the single-file binary, its built-in runtime), `node:sqlite` and whether it keeps WAL, which AI CLIs are found and signed in, Yamori's folders, and whether this project has a map. Changes nothing. |

## Options for every command

- `--root <dir>`: the project. By default, the project around the current folder (its git root, or the nearest `package.json`, `pyproject.toml`, `go.mod` and so on).
- `--json`: machine output on stdout. Answers have the same shape as the matching MCP tool (`explain_file`, `list_stages`, `get_stage`, `what_changed`); errors are `{"error", "message", "hint"}`.
- `--quiet` prints only the answer; `--verbose` logs debug lines on stderr; `--no-color` (or `NO_COLOR`) turns colors off. Text output wraps to the terminal's width (40–100 columns; 80 when piped). Piped output has no color unless `FORCE_COLOR=1`; `--json` never does.

## Costly steps

Only `explain` (when nothing is cached) and `stages generate` call your AI. They first say
how many tokens they will use, as in "This will use about 12k tokens of your Claude Code
plan. Continue? [y/N]". Without a terminal, for example in a script or CI, they stop with
exit code 5 before running anything, unless you pass `--yes`.

## Updates

When a newer `yamori` is published, a command at a terminal ends with one line saying so and
how to update this copy: `npm i -g yamori@latest`, `brew upgrade yamori`, or the latest
binary from GitHub Releases. To know, Yamori asks the npm registry for the latest version at
most once a day (no project data is sent) and keeps the answer in `~/.yamori/update-check.json`;
the line shows at most once a day. Never with `--json` or `--quiet`, when the output is not a
terminal, in CI, or for agents (`yamori mcp`, `yamori find`, `yamori hook`). Turn it off with
`yamori config set updateCheck false` or `YAMORI_NO_UPDATE_CHECK=1`.

The editor extension updates itself (VS Code and Cursor do that by default); the first start
after an update names the new version and its main change, and **See what’s new** opens the
changelog. That one asks nothing of the network.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | Error (a missing file or stage, a path outside the project, …) |
| 2 | Bad usage: an unknown command or flag, a bad value |
| 3 | No map, or no pseudocode for the file |
| 4 | No AI provider found, or it isn't signed in |
| 5 | Rate limited, or a costly step wasn't confirmed |

## Where things are

Per-user state is in `~/.yamori` (or `$YAMORI_HOME`): `config.json`, per-project choices in
`projects/`, the shared pseudocode cache in `cache/`, logs in `logs/`. The stage map is
`<project>/.yamori/yamori.db`. Settings come only from these places and flags, never from
files in the project.
