# yamori

A plain-language map of your project for you and your coding agent: the parts and stages
it is made of, numbered pseudocode for each file, and your notes on them. This package is
Yamori's engine, the `yamori` command and its MCP server. The
[VS Code and Cursor extension](https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori)
is built on it and shows the same map.

Runs locally on Node 22.13 or newer, or as a single file with no Node at all (see
[Without Node](#without-node)). It uses your own Claude Code, Codex or Cursor login
(no API key, nothing stored), and it never runs your code.

## Add it to your agent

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

Or let Yamori register itself: `npx yamori mcp install claude` (or `codex`, `cursor`). For Claude Code and Codex this also adds Yamori's grep and read hooks, the part that saves tokens (`--no-hooks` to skip them).
`--print` shows the command or config first, and `--remove` takes it out again.

## Without Node

Each release also ships `yamori` as one file for macOS, Linux and Windows (arm64 and
x64), with everything it needs inside. With Homebrew:

```sh
brew install cowana-ai/tap/yamori
yamori mcp install claude        # registers the binary itself, not npx
```

Or download `yamori-<os>-<cpu>` from the
[release](https://github.com/cowana-ai/yamori/releases), check it against `SHA256SUMS`,
and put it on your PATH as `yamori`. The commands are the same as below, without `npx`.
On first run it unpacks its parser into `~/.yamori/runtime/`.

## Tools

| Tool | What it answers | Answer budget (tokens) |
|---|---|---|
| `find` | Where or how something happens: the matching functions whole, as current numbered lines, with their key callees, stage and callers | 400 brief, 3,500 with code |
| `explain_file` | A file's cached pseudocode: an outline, one block, or all of it | 500 outline, 1,200 block, 4,000 full |
| `list_stages` | The map: every part, or one part's stages in order | 400 brief, 1,500 full |
| `get_stage` | One stage's steps and the founder's notes, which are rules for edits there | 600 brief, 2,500 full |
| `what_changed` | Stage changes since your last review | 500 (2,000 for long lists) |
| `add_note` | A note on a stage, tagged with the agent's name (30 an hour) | 30 |
| `propose_change` | Which files and steps to change for an intent; calls a model, 20 a day | 800 |

Only `propose_change` calls a model. The full reference, with every argument, is
[docs/mcp.md](https://github.com/cowana-ai/yamori/blob/main/docs/mcp.md).

**Does it save tokens?** Through hooks, a little; as an MCP tool, no. On 36 questions across 4 open-source repos, `yamori hook install` (Yamori adds the functions behind each grep and read the agent makes) used about 11% fewer priced tokens for Codex and cost 2–5% less for Claude Code than no Yamori, with the same or better answers. The MCP server alone still costs Codex more (agents call it, then search anyway). Yamori is mainly for understanding a project: the map, your notes on its stages as rules for edits, pseudocode, and reviewing a plan before your agent changes code. Numbers: [docs/bench/performance.md](https://github.com/cowana-ai/yamori/blob/main/docs/bench/performance.md).

## The command line

```sh
npx yamori explain src/train.py          # a file's pseudocode
npx yamori stages                        # the map: parts, or one part's stages
npx yamori stages --stage evaluate       # one stage, with your notes
npx yamori stages generate --entry main.py:run   # map a part (asks before calling a model)
npx yamori changes                       # what changed since your last review
npx yamori doctor                        # Node (or the binary), SQLite, your AI CLIs, the map
```

Every command takes `--json` for scripts. Costly steps say how many tokens they will use
and ask first; without a terminal they stop unless you pass `--yes`. See
[docs/cli.md](https://github.com/cowana-ai/yamori/blob/main/docs/cli.md).

## Privacy

Everything stays on your computer: explanations in `~/.yamori/cache`, the stage map in
your project's `.yamori/` folder. Code goes only to the Claude Code, Codex or Cursor CLI
you are signed in to, when you ask for pseudocode or a map, under that tool's terms. Yamori
never runs your project's code, its tests, or its scripts.

## License

MIT
