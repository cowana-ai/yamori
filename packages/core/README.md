# yamori

A plain-language map of your project for you and your coding agent: the parts and stages
it is made of, numbered pseudocode for each file, and your notes on them. This package is
Yamori's engine, the `yamori` command and its MCP server. The
[VS Code and Cursor extension](https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori)
is built on it and shows the same map.

Runs locally on Node 22.13 or newer, or as a single file with no Node at all (see
[Without Node](#without-node)). It uses your own Claude Code, Codex, Cursor, Grok or Antigravity login
(no API key, nothing stored), and it never runs your code.

## Add it to your agent

You need Node 22.13 or newer. Install the command once, then connect each agent you use:

```sh
npm install -g yamori
yamori mcp install claude    # Claude Code
yamori mcp install codex     # Codex
yamori mcp install grok      # Grok
yamori mcp install cursor    # Cursor (server only, no hooks)
yamori mcp install antigravity  # Antigravity, its editor and CLI
```

Start a new agent session afterwards. Each `install` registers Yamori's MCP server with that
agent and, except for Cursor, adds Yamori's hooks to that agent's own settings (such as
`~/.claude/settings.json` or `~/.codex/hooks.json`), next to your own. After each search or
file read your agent makes, the hooks add the functions involved, who calls them and what
they call, so it needs fewer steps. Codex asks you to trust a new hook once, in
`/hooks`. `--print` shows what would change first, `--no-hooks` registers the server only,
and `--remove` takes both out.

A global install keeps the hooks fast. `npx yamori mcp install claude` also works without
installing, but then each hook call goes through npx.

To register only the server, by hand:

**Claude Code**

```sh
claude mcp add --scope user yamori -- npx -y yamori mcp
```

**Codex**

```sh
codex mcp add yamori -- npx -y yamori mcp
```

**Cursor**: [Add to Cursor](https://cursor.com/install-mcp?name=yamori&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInlhbW9yaSIsIm1jcCIsIi0tcm9vdCIsIiR7d29ya3NwYWNlRm9sZGVyfSJdfQ%3D%3D),
or add this to `~/.cursor/mcp.json`:

```json
{ "mcpServers": { "yamori": { "command": "npx", "args": ["-y", "yamori", "mcp", "--root", "${workspaceFolder}"] } } }
```

## Without Node

Each release also ships `yamori` as one file for macOS and Linux (arm64 and x64) and
Windows (x64), for the commands and the MCP server. The browser map (`yamori open`,
`yamori serve`) needs the npm package. Download `yamori-<os>-<cpu>` from the
[release](https://github.com/cowana-ai/yamori/releases), check it against `SHA256SUMS`,
and put it on your PATH as `yamori`. The commands are the same as below, without `npx`, and
`yamori mcp install` registers the binary itself.
On first run it unpacks its parser into `~/.yamori/runtime/`.

## Tools

| Tool | What it answers | Answer budget (tokens) |
|---|---|---|
| `find` | Where or how something happens: the matching functions whole, as current numbered lines, with their key callees, stage and callers | 400 brief, 3,500 with code |
| `explain_file` | A file's cached pseudocode: an outline, one block, or all of it | 500 outline, 1,200 block, 4,000 full |
| `list_stages` | The map: every part, or one part's stages in order | 600 brief, 1,500 full |
| `get_stage` | One stage's steps and the founder's notes, which are rules for edits there | 800 brief, 2,500 full (6,000 with pseudocode) |
| `what_changed` | What changed in the stages, newest first | 500 (2,000 for long lists) |
| `add_note` | A note on a stage, tagged with the agent's name (30 an hour) | 30 |
| `propose_change` | Which files and steps to change for an intent; calls a model, 20 a day | 800 |
| `past_sessions` | Earlier agent sessions on a step, a file or some words: the request, edits, failed commands and problems | 600 |

Only `propose_change` calls a model. The full reference, with every argument, is
[docs/mcp.md](https://github.com/cowana-ai/yamori/blob/main/docs/mcp.md).

**Does it save tokens?** With the hooks, a little; with the MCP server alone, no. We asked Claude Code and Codex 36 questions about 4 open-source repos, with and without Yamori, with the same answers. With the hooks as they are now, Codex used 3% fewer priced tokens and 11% fewer tool calls; Claude Code cost the same, with 25% fewer tool calls. With only the MCP server, Codex spent more: it called Yamori, then searched anyway. Yamori is mainly for understanding a project: the map, your notes on its stages as rules for edits, pseudocode, and reviewing a plan before your agent changes code. Numbers: [docs/agents.md](https://github.com/cowana-ai/yamori/blob/main/docs/agents.md#does-it-save-agent-tokens).

## The command line

```sh
npx yamori find "where is the loss computed"   # the functions that answer it, with their code
npx yamori explain src/train.py          # a file's pseudocode
npx yamori stages                        # the map: parts, or one part's stages
npx yamori stages --stage evaluate       # one stage, with your notes
npx yamori stages generate --entry main.py:run   # map a part (asks before calling a model)
npx yamori open                          # the map in your browser
npx yamori changes                       # what changed in the stages, newest first
npx yamori doctor                        # Node (or the binary), SQLite, your AI CLIs, the map
npx yamori hook install claude           # just the hooks (mcp install adds them too)
```

Every command takes `--json` for scripts. Costly steps say how many tokens they will use
and ask first; without a terminal they stop unless you pass `--yes`. See
[docs/cli.md](https://github.com/cowana-ai/yamori/blob/main/docs/cli.md).

## Privacy

What Yamori makes stays on your computer: explanations in `~/.yamori/cache`, the stage map
in your project's `.yamori/` folder. Code goes only to the Claude Code, Codex, Cursor, Grok
or Antigravity CLI you are signed in to, under that tool's terms: when you ask for
pseudocode or a map, and while the browser map is open, for its plain words and updates
after a change. The browser map also reads your agents' session logs for the project
(`--no-agents` turns that off). This package never runs your project's code, its tests, or
its scripts.

## License

MIT
