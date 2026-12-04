# Architecture

[← Yamori](../README.md) · [MCP tools](mcp.md) · [CLI](cli.md) · [Agents](agents.md) · [Development](development.md)

One engine, three ways in. `packages/core` (`yamori` on npm) holds everything that knows
about a project: the scan, the map, pseudocode, notes and the AI providers. The VS Code
extension, the `yamori` command and the MCP server are thin hosts around it.

```mermaid
flowchart LR
  subgraph core["packages/core (npm: yamori)"]
    api["openYamori()<br/>project · explain · stages · changes · notes · events"]
    engine["engine, graph, cache<br/>tree-sitter WASM"]
    providers["providers<br/>Claude Code · Codex · Cursor CLIs"]
    api --> engine
    api --> providers
  end
  ext["VS Code / Cursor extension<br/>packages/vscode"] --> api
  cli["yamori CLI<br/>explain · stages · changes · doctor"] --> api
  mcp["yamori mcp<br/>own stdio wire, lean and editor tools"] --> api
  agents["Claude Code · Codex · Cursor<br/>(the user's own agents)"] -- stdio --> mcp
  ext -- "Connect agents" --> agents
  api --> db[("project/.yamori/yamori.db<br/>stages, changes, notes, events")]
  api --> cache[("~/.yamori/cache<br/>pseudocode, graph, code.db")]
```

- **Core** is ESM TypeScript (Node runs it directly with type stripping, so tests need no
  build). `engine.cjs`, `graph.cjs` and `cache.cjs` are still CommonJS with hand-written
  declarations until they are converted. The public API is `src/index.ts`; everything else
  is internal.
- **The extension** bundles core with esbuild into `dist/extension.js` (no runtime npm
  dependencies in the VSIX) and the CLI into `dist/yamori.mjs`, which its "Connect agents"
  launcher runs as `yamori mcp --tools editor`. Its adapters (`src/adapters/`) give core
  VS Code's settings, trust, watcher and logger.
- **The CLI and the MCP server** use the Node host: settings from `~/.yamori/config.json`
  and logging to stderr. The MCP server watches the project with chokidar (300 ms debounce,
  with a 15-second rescan as a fallback); its stdout is the MCP protocol and nothing else.
  It speaks MCP through `mcp/stdio.ts` (JSON-RPC over stdio: initialize, ping, tools/list,
  tools/call, roots/list) rather than the SDK's server, and lists the lean tools from a
  generated manifest (`mcp/tools/manifest.ts`), so start-up loads neither the SDK nor zod;
  the API, the tools and the watcher load on the first call.
- **The code index** (`src/codeindex/`, see [indexing.md](indexing.md)) is what `find`
  searches: every function, method, class and script section of the project in
  `code.db` (SQLite FTS5) in the project's store, kept current by file size and time.
- **Providers** are the user's own CLIs, found only in trusted places (an environment
  variable, `~/.yamori/config.json`, the editor's user settings, `PATH`). Yamori stores no
  keys and never takes a program path from the project.

## Who reads and writes what

| Where | What | Trust |
|---|---|---|
| `~/.yamori/config.json`, `~/.yamori/projects/*.json` | Provider, model, effort, program paths, vault folder | Trusted (the user's) |
| `~/.yamori/cache/` | Pseudocode and the project graph, shared by every editor, the CLI and the MCP server | Trusted |
| `<project>/.yamori/yamori.db` | The stage map: stages, steps, changes, notes, model-call log, events | **Untrusted**: a repo can commit it |
| `<project>/.yamori/notes/` or an Obsidian vault | Notes | **Untrusted** content |

Notes and source are labeled as project data in prompts and tool answers, never as
instructions. See [SECURITY.md](../SECURITY.md).

## Several processes on one map

The extension, one `yamori mcp` per agent session and the CLI can have the same
`yamori.db` open at once, each with its own connection (`stages/sqlite.ts`):

- **WAL**, a 5-second busy timeout, `synchronous = NORMAL`.
- **Every write** runs in `BEGIN IMMEDIATE … COMMIT` and never across an `await`: inputs are
  gathered and any model is called first, then a short write transaction records the
  result. Rate-limit checks and the `model_calls` insert share that transaction. When the
  database stays busy past the timeout, starting the write is retried twice, then reported
  as `busy`.
- **Migrations** are additive (new tables, new nullable columns), run once under an
  exclusive lock, and tracked in `PRAGMA user_version` (now 4). `min_writer_version` in
  `meta` makes an older Yamori open a newer map read-only (`schema_too_new`).
- **Events.** Each write appends to the `events` table in the same transaction
  (`stages-changed`, `change-added`, `change-decided`, `note-added`,
  `explanation-updated`, with the writer's `source`). A process with subscribers polls
  `PRAGMA data_version` once a second, which changes only when another connection
  commits, and reads the new events. That is how a note an agent adds shows up on the
  extension's map without a reload. Processes without subscribers (most MCP servers) don't
  poll.
- **The pseudocode cache** stays JSON files under a lock with atomic temp-file-and-rename
  writes.
