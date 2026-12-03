# The code index: how `find` searches a project

[← Yamori](../README.md) · [Architecture](architecture.md) · [MCP tools](mcp.md) · [CLI](cli.md) · [Agents](agents.md)

`find` (the MCP tool and `yamori find`) answers "where is X / how does Y work" with whole
functions. Until this change it ranked the map's units in memory, and the map stops at 500
files, so on a large project most of the code could not be found at all (Django: 500 of
2,989 Python files; its ORM was not among them). It now searches a persistent index of the
whole project.

## Design

| Piece | Where | What it does |
|---|---|---|
| File list | `codeindex/files.ts` | `git ls-files --cached --others --exclude-standard` (respects `.gitignore`; repo config can't run anything: fsmonitor and the untracked cache are off), else a folder walk. Source languages only; no file-count cap (a hard stop at 60,000). |
| Change check | `codeindex/store.ts` | Each file's size and modification time. A refresh stats the folders seen at the last listing; if none changed it stats the known files only (no Git call), and lists again every 5 minutes. With a watcher (the MCP server), only the paths it reported are checked, plus a full check once a minute. |
| Parsing | `codeindex/parse.ts`, `pool.ts`, `parse-worker.ts` | tree-sitter (the map's own grammars and queries) on worker threads: two for a first index, one for an edit. Workers end after 20 s idle, taking tree-sitter's WebAssembly heap with them. Where no worker can start (the single-file binary), parsing runs in the same thread. |
| Storage | `code.db` in the project's store | SQLite, WAL, shared by every process. `files`, `units` (function, method, class, constant, script section, with its lines and first line), and three FTS5 tables: `code` (name, path, body words), `refs` (names each file uses, for callers) and `prose_text` (steps and pseudocode). Full-text tables are contentless with `detail=column` or `none`: Django's index is 10 MB. |
| Words | `codeindex/terms.ts` | Identifiers split into words (`getHTTPServer` → get, http, server), simple endings dropped, the whole compound kept too. A question word is looked up as a prefix that covers every stored form ("response" finds "responses"), plus a few same-meaning verbs. |
| Ranking | `CodeIndex.search` | Unchanged from find v2, so quality could be compared: per question word, the most telling field a unit has it in (a step's words 3, its name 2, its pseudocode 1.5, its code or stage 1), times the word's rarity (idf), times the share of the question's words the unit has, squared; an exact name in the question is an answer of its own. Only the posting lists are new. |
| Answer | `codeindex/answer.ts` | Reads only the files it shows. Callers are looked for only in files whose `refs` name the function (at most 60), callees by name in the index. |

### What agents get differently

- **The whole project.** No 500-file cap.
- **No JSON tail.** `find` answers ended with a line of JSON that repeated the headers: 17% of
  an answer's tokens on the benchmark's 30 questions (344 of 1,999 on average). The same
  fields are now read back from the headers (`findTail`), for tests and `--json`.
- **No code twice.** Within one MCP session, a function already sent whole with the same
  sha comes back as its header and "(same code as sent earlier in this session:
  unchanged)". Changed code is sent again.
- **Outlines.** `find` with a path alone (`train.py`, `src/app.ts`) answers with the file's
  functions, classes and sections, their lines and first line: a fraction of reading it.
- **`yamori find` in a shell.** The same answer for agents that work in a terminal (Codex) or
  have no MCP server registered. It skips the rest of the CLI at start-up, and costs them no
  tool definitions in every request.

### The server itself

- `yamori mcp` speaks MCP through `mcp/stdio.ts`, about 200 lines of JSON-RPC over stdio,
  instead of the SDK's server. The SDK alone doubled start-up time and added about 30 MB to
  every agent session's process. The contract tests still drive the server with the SDK's
  client. `@modelcontextprotocol/server` is no longer a dependency.
- tools/list comes from a generated manifest (`npm run gen:tools`; a test fails when it is
  stale), so start-up loads neither the tools nor zod. The API, each tool, the editor
  profile's tools (only for `--tools editor`) and chokidar load on first use.

## What the research says, and what we took

- **Sparse retrieval with identifier splitting, and its limit.** On Long Code Arena, BM25
  with word-level splitting was the most effective and practical choice for code-to-code
  retrieval, an order of magnitude faster than dense encoders; for natural-language
  questions, dense encoders won, at about 100 times the latency
  ([Galimzyanov et al., arXiv 2510.20609](https://arxiv.org/abs/2510.20609)). Splitters in
  code-search tools keep the compound next to its parts so a whole-name match still counts
  most. We index words, not vectors: no model, no key, nothing leaves the machine. For the
  natural-language side, the index also searches Yamori's plain-words views of the code
  (steps and pseudocode) when the project has them; an optional local embedding re-ranker is
  the obvious next step if questions in plain words keep missing.
- **Grep beside semantic search, not instead of it.** Cursor found semantic search raised
  agent accuracy by 12.5% on average, and best results with both grep and semantic search
  ([Cursor, Nov 2025](https://cursor.com/blog/semsearch)). Claude Code dropped its early
  embedding index for agentic grep because an index drifts from the code. Our index is
  checked against file times before every answer, and `find`'s low-confidence answers
  still suggest one exact `rg` search.
- **Index to narrow, then verify.** Cursor's local regex index (sparse n-grams over a
  trigram design) cuts the files a regex must scan, and argues that search latency compounds
  because agents call search constantly ([Cursor, Mar 2026](https://cursor.com/blog/fast-regex-search)).
  `find` narrows the same way: posting lists choose candidates, and only the files an answer
  shows, or that name a function, are read.
- **Structure as the unit.** Aider's repo map ranks tree-sitter definitions and fits them to
  a token budget; Serena's symbol tools let an agent read a symbol instead of a file. `find`
  answers in whole functions, and the outline answer is the cheap way into a large file.
- **Tool answers for agents.** Anthropic's guidance on writing tools: return meaningful
  context, few tools that each do a whole job, and token-efficient answers
  ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)). Hence no
  machine tail in agent text, no repeated code, and no new tool for outlines (one more line
  in `find`'s description instead).

## Measured

See [bench/performance.md](bench/performance.md) for start-up, memory, latency and quality
before and after, and how to run the measurements (`scripts/bench-mcp/perf.mjs`,
`scripts/bench-mcp/find-eval.mjs`).
