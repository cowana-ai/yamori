# Speed, memory and answer size of `yamori mcp` (code index, Dec 2026)

[← Yamori](../../README.md) · [The code index](../indexing.md) · [Benchmark](../../scripts/bench-mcp/README.md)

What changed for an agent's session when `find` moved to the code index and the server to
its own stdio layer. No agent and no tokens spent: `scripts/bench-mcp/perf.mjs` starts the
server the way agents do (`yamori mcp --root <project>`), asks each project's questions with
`find`, edits a file, asks again, and samples the process's memory from outside.
`scripts/bench-mcp/find-eval.mjs` scores the answers. Projects: the benchmark's nanoGPT,
h3 and lazydocker, plus Django (7,105 files) for scale. One machine (Apple silicon), fresh
Yamori home per project; the first run builds the index (cold), the second starts from it.

## Start-up and memory

| | Before | After |
|---|---|---|
| Ready to answer (from source) | 213–270 ms | 95–110 ms |
| Start, see stdin close, exit (built, `/usr/bin/time`) | 0.17 s, 92 MB | 0.10 s, 63 MB |
| Ready to answer (built, perf.mjs) | – | 51–57 ms |
| Memory before the first call (built, perf.mjs) | – | 60 MB |
| Memory before the first call (from source) | 130 MB | 94 MB |
| Django: memory once parsing ends (built) | 251 MB (from source) | 84 MB |
| Django: peak while building the index (built) | 260 MB, 500 files | 319–340 MB, all 2,989 Python files |

Node itself is about 50 MB. The rest of the drop is the MCP SDK's server (~30 MB and ~80 ms,
replaced by `mcp/stdio.ts`) and loading the API, tools, zod and chokidar on first use. Peak
memory while a first index is built is higher because the whole project is now parsed (two
worker threads); those workers end 20 s after the last parse and the memory goes back.

## Latency (django, built server)

| | Before (from source) | After |
|---|---|---|
| First `find`, index already on disk | 636 ms | 102 ms |
| `find`, warm, median / p90 | 32 / 44 ms | 12 / 16 ms |
| `find` after an edit | 333 ms | 101 ms |
| First `find`, no index yet | 1.3 s (500 files) | 4.2 s (whole project, once) |
| Index on disk | 1.2 MB graph (500 files) | 10 MB `code.db` |

All four projects: `scripts/bench-mcp/results/perf-2026-12-03/` (`before-src.json`,
`after-src.json`, `after-dist.json`).

## Answers

`find-eval.mjs` on the benchmark's 30 questions and on the 358 queries agents actually sent
to `find` in the C8 runs (each query as its own session):

| | recall@1 | recall@3 | sufficient | median answer |
|---|---|---|---|---|
| 30 questions, before | 15 | 22 | 23 | 2,249 tokens |
| 30 questions, after | 16 | 22 | 24 | 1,882 tokens (−16%) |
| 358 agent queries, before | 209 | 307 | 302 | 2,043 tokens |
| 358 agent queries, after | 210 | 306 | 305 | 1,790 tokens (−12%) |

Same or better on every count but one (recall@3 on agent queries, 306 vs 307), with answers
12–16% smaller, mostly from dropping the JSON tail. These three projects fit the old
500-file cap except lazydocker; the gain the cap hid shows on Django, where the ORM, URL
resolver and CSRF middleware were not in the old map at all. Repeated code within a
session is left out on top of this (not counted here: each query ran as its own session).

Raw rows: `scripts/bench-mcp/results/find-eval/codeindex-*.json`.

## What this does not show

Whether Claude Code and Codex now spend fewer tokens end to end. Earlier runs found agents
check answers by reading and searching around them whatever the answer holds
([agent-optimization.md](agent-optimization.md)); smaller, whole-project answers and
`yamori find` in a shell lower the cost of each call, not the number of calls. That needs
a paid agent run (`scripts/bench-mcp/bench.mjs`).

## Run it

```sh
node scripts/bench-mcp/perf.mjs --server packages/core/dist/bin.js [--extra name=/path/to/repo]
node scripts/bench-mcp/find-eval.mjs [--agent-queries scripts/bench-mcp/results/2026-11-29]
```
