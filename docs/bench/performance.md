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
| 30 questions, after | 16 | 22 | 24 | 1,584 tokens (−30%) |
| 358 agent queries, before | 209 | 307 | 302 | 2,043 tokens |
| 358 agent queries, after | 210 | 306 | 305 | 1,572 tokens (−23%) |
| 6 Django questions, after (no map) | 3 | 4 | 5 | 2,158 tokens |

Same or better on every count but one (recall@3 on agent queries, 306 vs 307), with answers
23–30% smaller: the JSON tail is gone, and callees are resolved by how they are called
(`self.x()` in the same class, `obj.x()` only for a name defined once) instead of by bare
name, which had shown unrelated functions. These three projects fit the old
500-file cap except lazydocker; the gain the cap hid shows on Django, where the ORM, URL
resolver and CSRF middleware were not in the old map at all. Repeated code within a
session is left out on top of this (not counted here: each query ran as its own session).

Raw rows: `scripts/bench-mcp/results/find-eval/codeindex-*.json`.

## With agents (Claude Code and Codex, 2026-12-03)

36 read-only questions (the benchmark's 30 on nanoGPT, h3 and lazydocker, plus 6 on
Django, which is not mapped), Claude Code (Sonnet) and Codex, 2 repetitions, paired with
the same question and repetition without Yamori. Correctness by a blind model judge
(`judge.mjs`: every answer to a question, shuffled and unnamed, against its key points and
the reference code; paraphrase counts), with the `must` regexes as a strict second score.
Changes are the median over questions; priced tokens = uncached input + cache reads ×0.1 +
cache writes ×1.25 + output ×5 (Codex reports no cost).

| | Claude: correct | Claude: Δ cost | Claude: tool calls | Codex: correct | Codex: Δ priced tokens | Codex: Δ time | Codex: tool calls |
|---|---|---|---|---|---|---|---|
| Without Yamori | 94% | – | 2.6 | 99% | – | – | 3.1 |
| MCP, before this PR | 96% | +10% | 2.4 | 100% | +28% | +30% | 3.7 |
| MCP, this PR | 97% | +1% | 2.1 | 100% | +29% | +20% | 3.5 |
| MCP + "start with find" rule | 100% | +8% | 2.0 | 99% | +45% | +28% | 4.6 |
| **Hooks: grep + read** (`yamori hook install`) | **100%** | **−2%** (total −5%) | 1.9 | **100%** | **−11%** | 0% | 2.7 |
| Hook: grep only | 98% | −2% | 1.9 | 100% | −11% | −7% | 2.5 |
| Prompt hook (tried and removed; 60 runs) | 95% | −1% | 2.3 | 100% | −10% | −4% | 2.7 |

- The MCP server in this PR roughly halves Claude's cost of having Yamori (+10% → +1%)
  and cuts Codex's extra time by a third, but Codex still spends more with an MCP tool
  than without: it calls `find`, then greps and reads anyway.
- Hooks, which put Yamori into the grep and read results agents already ask for, are the
  first setup that costs less than no Yamori on both agents, with the same or better
  correctness. The saving is modest: about 11% of Codex's priced tokens and 2–5% of
  Claude's cost, from fewer tool calls.
- A prompt hook, which added the question's best functions before the agent's first
  step, saved about as much, but it guesses before the agent has shown what it is after
  and stays in the conversation either way. It was removed; hooks act on the agent's own
  tool calls only.
- Django (12 runs per arm): no clear gain from hooks yet (Claude cost +8% with grep +
  read, Codex −3%); the old server's +28% (Claude) and +58% (Codex) on it are gone with
  the new one (+5%, +44%).
- Wall time: Claude's runs with hooks took ~9% longer. The hook adds ~0.25 s per grep or
  read, and these arms ran while other benchmark runs shared the machine; the arms without
  hooks did not. Tokens and cost don't depend on load; treat the times as an upper bound.

Raw numbers (no answers or transcripts): `scripts/bench-mcp/results/2026-12-03-agents/`
(`COMPARE.md`, `results-*.json`, `judge.json`).

## Run it

```sh
node scripts/bench-mcp/perf.mjs --server packages/core/dist/bin.js [--extra name=/path/to/repo]
node scripts/bench-mcp/find-eval.mjs [--agent-queries scripts/bench-mcp/results/2026-11-29]
```
