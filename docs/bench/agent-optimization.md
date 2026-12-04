# Can Yamori's MCP tools save agents tokens? (O0–O2, Nov 2026)

[← Yamori](../../README.md) · [Benchmark](../../scripts/bench-mcp/README.md) · [Spec](../specs/agent-optimization-spec.md)

**Conclusion: no, not with these agents.** Even when Yamori's answer contains the
complete code they need, Claude Code and Codex go on to read and search other files to
check it. Their extra calls cost more than Yamori's answers save. Yamori's value to an agent
is understanding: the map, stages and the founder's notes as constraints, and plans the
founder can review. It is not fewer tokens.

## What we measured first (C8, 720 runs)

On 30 read-only questions in nanoGPT, h3 and lazydocker, agents with Yamori used 32% more
tokens (median per question) for the same accuracy (97% vs 97%). From the transcripts
(`scripts/bench-mcp/followups.mjs`):

- Re-reading lines Yamori had already returned: about 0%. Trust wasn't the problem.
- Codex made 4.1 tool calls after its first Yamori call, and only 4% of its runs stopped at
  Yamori's answer: reading more of a returned file (24%), other files (28%), whole files
  (11%) and searches (36%).
- Claude Code paid one extra round trip per run to load the tool's schema (ToolSearch).

## What we changed

- **O1, coverage.** One bad block no longer fails a whole file's pseudocode: 12 failed files
  (5% of the three projects) now have it.
- **O2, find v2.** One call meant to end the search: the top hit as the whole function
  (up to 150 lines), the second whole when short, the callees most related to the question
  with their code, callers with the calling line, plain numbered lines instead of escaped
  JSON, a hash and a `complete` flag per span, freshness and coverage, a confidence flag,
  and up to three queries per call. The hint to "read only its lines" is gone.

Offline (`scripts/bench-mcp/find-eval.mjs`, no agent), on the 358 queries agents sent in
C8: recall@3 stayed at 28/30 tasks, and answers that contain every fact the grader looks
for went from 22/30 to 27/30 (73% to 84% of queries). find v2 answers more completely,
so it stays.

## The screen (20 Codex runs, `with` arm, h3 and lazydocker)

Against C8's `without` runs on the same 20 questions:

| Codex | Runs | Correct | Median tokens | Median priced tokens* | Reads after the first `find` | Searches after it | Seconds |
|---|---|---|---|---|---|---|---|
| without Yamori (C8) | 60 | 100% | 101k | 18.2k | – | – | 14 |
| find v1 (C8) | 60 | 100% | 139k | 22.5k | 3.5 | 1.8 | 18 |
| find v2 | 20 | 100% | 148k | 24.5k | 2.3 | 1.9 | 19 |

\* Uncached input ×1 + cache reads ×0.1 + output; Codex doesn't report a cost.

Per question, find v2 used a median of 50% more tokens than without Yamori (32% more
priced), and was cheaper on 2 of 20. Codex stopped reading more of the files find had
returned (1.35 such reads per run with find v1, none with v2) and read fewer whole files
(0.53 to 0.25 per run). But it still read other files (2.05 per run) and searched (1.85 per
run): it confirms an answer by looking around it, whatever the answer contains. Each of
those calls costs a round trip, about 15k tokens.

Our decision rule for going on to O3–O5 was at most 1 read per run after `find` and median
tokens at or below the baseline. Neither held, so the optimization work stops here.

Raw numbers: `scripts/bench-mcp/results/2026-11-30-o2-screen/` (results, follow-up
classes), `results/find-eval/` and `results/2026-11-29/`.
