# Spec: making Yamori's MCP tools save agents tokens (O1–O6)

Written 29 Nov 2026 from branch `core/c1-c9` at `6f1739c` (C8, pushed), the C8 results in
`scripts/bench-mcp/results/2026-11-29/` (720 runs) and `-v1/`, and core spec §5 and §12.
Code read: `packages/core/src/mcp/{tools/find.ts,budgets.ts,profiles.ts,server.ts}`,
`src/project/find.ts`, `src/api.ts` (`project.find`), `src/engine/cards.ts`,
`src/prompts/mcp/*`, `scripts/bench-mcp/*`. Raw transcripts (`raw/`) are not committed, so
the follow-up analysis below comes from `results.json` fields, not from reading transcripts.

## 1. What the numbers actually say

The result is not "the map is useless". The result is that **round trips, not answer size,
set the bill**, and Yamori currently adds round trips instead of removing them.

Re-cut of `results.json` (medians, `with` and `mapfirst` arms):

| Agent | Run type | Share of Yamori runs | Tokens | vs without |
|---|---|---|---|---|
| Claude Code | without | – | 107k (4 turns, 2.6 tool calls) | |
| Claude Code | Yamori, 0 follow-ups | 26% (with), 36% (mapfirst) | 106k (3 turns) | −1% |
| Claude Code | Yamori, 1–2 follow-ups | ~60% | 147–151k (4 turns) | +38% |
| Codex | without | – | 79k (3.5 tool calls) | |
| Codex | Yamori, 0 follow-ups | **6%** (with), 4% (mapfirst) | **70k** | **−12%** |
| Codex | Yamori, 1–2 follow-ups | ~45% | 95–110k | +20–40% |
| Codex | Yamori, 3+ follow-ups | ~50% | 141–151k, 20 KB of tool output | +80–90% |

So: when the agent trusts one Yamori answer, Codex already saves ~12% and Claude Code
breaks even. Everything else is the follow-up habit. Each Codex follow-up costs ~15k tokens;
each Claude Code turn costs ~35–40k (the per-task numbers jump in ~36k steps: 70k, 106k, 145k).

### Cost model, in one line

`tokens ≈ Σ over model calls (fixed prefix + everything said so far)`. Claude Code's prefix
is ~33k (system prompt and tools), Codex's ~20k. A 3 KB Yamori answer is ~800 tokens; one
extra round trip is 15–40k. **Shrinking answers barely matters; removing calls is everything.**
A bigger, complete answer that ends the search is cheap.

Cached vs uncached: Claude Code's prefix is almost all cache reads (priced ×0.1), so its
cost moved +1% while tokens moved +31%. Uncached input is tiny for Claude Code (cache
writes ~12k/run dominate) and ~7–9k for Codex. Cost per Claude Code run: $0.071 without,
$0.069 with. Token counts overstate the damage on Claude Code and understate it on Codex,
whose follow-ups add uncached input (6.9k → 9.3k in 3+ runs).

## 2. Root causes, ranked

**C1. The answer is incomplete by construction, and it says so.**
- `api.find` excerpts with gaps (`excerpt()` keeps the first half, then matching lines,
  marked `…`), then `tools/find.ts` clips to 40 lines per hit and 120 per answer, then
  `fit()` drops code from hits 2..n to stay under `BUDGETS.find.code = 1500` tokens.
- The hint then tells the agent: *"If a hit's code is cut or missing, read only its lines."*
  The tool literally instructs the follow-up read. Codex obeys, usually with `sed -n`/`cat`
  on the whole file (20 KB tool output in 3+ runs).
- The decisive fact is often one hop away, in a callee whose code is never shown: the
  `must` patterns include `prepareResponse` (from `toResponse`), `timingSafeEqual`
  (`requireBasicAuth`), `parseAcceptEncoding` (`serveStatic`), `getProxyRequestHeaders`,
  `isPreflightRequest`, `appendStats`, `memmap` (`get_batch`). `calls` lists only names.

**C2. Claude Code pays a ToolSearch tax.** Claude Code defers MCP tool definitions by
default and must call `ToolSearch` before `find` ([tool search docs](https://code.claude.com/docs/en/agent-sdk/tool-search):
"adds one extra round-trip"). In the `with` arm, 62 ToolSearch calls for 65 `find` calls.
That is ~35k tokens per run, the whole +31%. A perfect `find` can only tie under this tax.
It is a benchmark-setup and install issue as much as a tool issue.

**C3. Trust and freshness aren't machine-checkable.** Answers are JSON with code inside an
escaped string (`\n`, `\"`), with no hash, no "complete: true", no coverage flag, and a
generic "read just now" note. Codex's default habit is to quote code it has seen through
its own shell commands; with nothing that says "these are the exact lines, whole", it re-reads.

**C4. Coverage and ranking gaps.** 12/174 files have no pseudocode: `cards.ts:26` throws for
the whole file when one block has more than 3 `checks` (or any on a block under 12 lines).
`src/utils/cors.ts` failed, and H6-cors is a benchmark question. h3 and lazydocker have one
part each, so the step text (`does`, weight 3 in `rank()`) is thin and ranking falls back to
names plus code tokens, which is grep's own signal.

**C5. The questions favour grep.** Most of the 30 tasks name the file's concept or the
symbol (`readBody`, `serveStatic`, `proxyRequest`, cors, basic auth). The baseline needs
only 2.6–3.5 tool calls. To win, a Yamori call must replace at least 2 of them, plus the
ToolSearch call on Claude Code. That's hard on well-named repos, whatever we ship.

**Why Codex is worse:** its harness is shell-first (one `codex exec` turn, many command
calls); it treats MCP text as a pointer, not as source; it reads whole files with `sed`/`cat`
rather than ranges; and on the `all` profile it swaps greps for more Yamori calls (3.1
per run) instead of fewer calls. Codex follows instructions literally, so the "read only its
lines" hint costs most there. The flip side: Codex already saves 12% when it stops at one call.

### Where Yamori can and can't win

- **Can't:** small or well-named repos and named-symbol "where is X" questions. One `rg`
  finds the answer, so the best case is break-even. nanoGPT shows this (CC +1%).
- **Can:** questions with no identifier in them ("how does the UI learn containers changed"),
  cross-file flows (3+ files), "what would I touch to add X" (change planning), and large or
  messy repos where grep returns pages of noise. Its edge there is pre-computed
  callers/callees and plain-language step text. The [codebase-memory paper](https://arxiv.org/abs/2603.27277)
  reports wins mostly on structural queries (call tracing, hubs), while grep keeps its edge
  for "full source context". An independent [252-run benchmark](https://github.com/nefayran/claude-code-token-bench)
  found graph MCPs cost more than Read/Grep with Claude on repos up to 25k nodes, unless a
  routing rule said when to use which. That matches our result.

## 3. Ranked optimizations

Impact is the expected change in median tokens on h3 and lazydocker. Effort assumes a solo
founder with an agent.

| # | Change | Impact | Effort | Risk |
|---|---|---|---|---|
| 1 | find v2: complete answers, no re-read hint | High (Codex) | M | Low |
| 2 | Remove the ToolSearch round trip for Claude Code | High (CC) | S | Low |
| 3 | Trust fields: span hash, `complete`, coverage, confidence | Med–High | S | Low |
| 4 | Routing: say when *not* to use Yamori; lean "ask" profile | Med (stops losses) | S | Low |
| 5 | Fix pseudocode coverage (`too many checks`) | Med | S | Low |
| 6 | Offline find eval (recall and answer sufficiency, no agent tokens) | Enabler | S | None |
| 7 | Batch queries in one call | Med on multi-part questions | S | Low |
| 8 | Cheaper mapping: find without pseudocode, incremental | Payback | M | Med |
| 9 | Agent hints: AGENTS.md / CLAUDE.md snippet from `mcp install` | Low–Med | S | Low |
| 10 | Budget trimming (tools/list 618 tokens, instructions 75) | Low | S | Low |

**1. find v2: one call that ends the search** (`src/api.ts` `find`, `src/project/find.ts`,
`mcp/tools/find.ts`, `budgets.ts`)
- Top hit: the **whole** unit, with no `…` gaps, up to ~150 lines. Hit 2: whole if under
  60 lines. Others: a signature plus `file:lines` only.
- Add the **1–2 most relevant callees' code** (score callees by query-word overlap; this
  is what answers C1's one-hop facts). Callers stay `file:line (fn)` with the calling line's text.
- Return **plain text, not JSON-escaped code**: a `file:start-end · symbol · does` header,
  then numbered lines. Keep a small JSON tail for machine fields. Escaped code costs ~10–15%
  more tokens and reads worse.
- Delete `HINT`. When something is truncated, say exactly which range is missing
  (`omitted: 212-260`) so the one follow-up is a range, never the file.
- Raise `BUDGETS.find.code` from 1500 to ~3500 tokens. It's still well below one round trip
  (15–35k). Drop `codeLinesPerHit: 40` and `codeLinesPerAnswer: 120` in favour of one
  line budget per answer.
- Compare [Serena](https://github.com/oraios/serena) `find_symbol(include_body=true)`,
  which returns the whole symbol body, so agents don't re-open it.

**2. Remove Claude Code's ToolSearch round trip**
- In the benchmark: run Claude Code arms with `ENABLE_TOOL_SEARCH=false` (or `auto`; lean
  tools are 618 tokens, far below the 10% threshold), and report both settings.
- For users: have `yamori mcp install` document it, and set the per-server always-load
  option if the installed Claude Code supports one ([reported here](https://www.matthewswong.com/en/blog/claude-code-tool-search-deferred-tools/); verify before relying on it).
- Server `instructions` are loaded up front even with deferral, so keep the one-line
  "use find for where/how" there; it is what makes Claude search for the tool at all.

**3. Trust fields** (per hit and per answer)
- `sha` (8 hex chars of the span's text) and `complete: true|false`.
- `fresh: true` means the file on disk matches the map's hash; if not, say
  `stale: map older than file, code shown is current`.
- `coverage`: whether this file has pseudocode and steps.
- `confidence: high|low` from the gap between the top two scores. When low, say so and
  suggest **one** exact `rg` pattern, so the agent spends one targeted call, not three.
- Tool description: "Code shown is the current file text, exact lines; when
  `complete` is true, don't re-open it."

**4. Routing and profiles** (`prompts/mcp/tools.json`, `profiles.ts`)
- Add when-not-to-use to `find`: "If you already know the exact file or name, read or grep
  it directly; that's cheaper." This stops the nanoGPT-style losses.
- Add an `ask` profile for Q&A agents with just `find` and `explain_file`. The `all` profile
  made Codex call Yamori 3.1 times per run, and tools/list grew from 618 to 3270 tokens.

**5. Pseudocode coverage** (`engine/cards.ts:26`)
- Don't throw on too many `checks`: keep the first `EDGE_CASE_LIMIT`, drop checks on short
  blocks, and log a warning.
- Fail per block, not per file: write the other blocks, and retry only the failing block
  once. Target: 0 failed files in `premap.json`.

**6. Offline find eval** (new `scripts/bench-mcp/find-eval.mjs`)
- Run `project.find(task.q)` for the 30 tasks with no agent at all, and score:
  - **recall@1/@3**: the expected symbol is in the top hits.
  - **sufficiency**: every `must` pattern appears in the find answer text itself.
- This is free, takes seconds, and lets you iterate on items 1, 3 and 5 without spending
  plan usage. Sufficiency is the best predictor of zero follow-ups.

**7. Batching**: `find` accepts `queries: string[]` (up to 3) for multi-part questions
like H3, returning one shared bundle with duplicate hits removed.

**8. Cheaper mapping**
- Measure, with item 6, whether pseudocode actually lifts find recall. If names, code, the
  call graph and stages get within ~5 points, make pseudocode optional for agent use, so
  the one-time cost drops from ~1.1M tokens to ~0 and payback stops being a question.
- Otherwise map incrementally, by file hash, as the engine's disk cache already does, and
  map only files that find returns, lazily.
- Compare [Aider's repo map](https://aider.chat/docs/repomap.html): tree-sitter plus
  PageRank over the call graph, fit to a token budget, with no LLM cost at all.

**9. Agent hints**: an optional `yamori mcp install --agents-md` adds 2 lines to
AGENTS.md/CLAUDE.md. Rank it low: `mapfirst` (explicit rules) didn't beat `with`, and
Codex with rules had the *lowest* zero-follow-up rate (4%). Fix the answers first.

**10. Budgets**: the fixed overhead is ~700 tokens per request. Trim only after 1–4.

**Measuring verification** (in every rerun):
- `afterYamori` already exists. Add a classification of each follow-up:
  - **redundant**: re-reads lines Yamori already returned (a trust problem).
  - **extends**: reads other lines of a returned file (a completeness problem).
  - **elsewhere**: other files (a ranking or one-hop problem).
  - **whole-file**: reads the whole file (a habit).
- Do this from `raw/` transcripts with a local script.

## 4. Benchmark changes (C8 → v2)

- **Metrics:**
  - Model round trips for both agents (Codex reports `turns: 1`, so count its command calls
    and model calls).
  - **Priced tokens**: fresh ×1, cache write ×1.25, cache read ×0.1, as in
    [nefayran's bench](https://github.com/nefayran/claude-code-token-bench). Also estimate
    Codex cost from its token split.
  - Uncached input, wall time, zero-follow-up rate, the follow-up classes above, and the
    ToolSearch count.
- **Question mix** (per repo, 12 questions):
  - 3 navigation (names a symbol), as the control where we expect to tie.
  - 3 concept (no identifier; words differ from the names).
  - 3 flow (the answer spans 3+ files).
  - 3 change-planning ("which functions would change to add X"; graded by a list of must-touch files).
  - Write them before any run; don't tune afterwards.
- **A messier public repo:** large, inconsistent names, mixed layers, in a language the
  graph parses well (TS, Go or Python). For example cal.com's `packages/` subset or
  excalidraw (TS), or the gitea `services/` subset (Go). Keep nanoGPT as the small control
  and drop h3 or lazydocker if usage is tight.
- **Settings:** Claude Code with tool search off and on; only `without` and `with` by
  default. Make `mapfirst` and `all` opt-in, which halves the cost.
- **Cheap loop:** use the offline find eval for every change; 1-rep screens on 2 repos with
  Codex (where the signal is); the full 3-rep run only for milestone gates.
- **Payback:** `payback questions = mapping priced cost ÷ median priced saving per question`.
  Today's Claude Code run costs ~$0.07, and mapping costs $0.13–0.21 per repo. A 10% saving
  ($0.007/q) pays back in ~20–30 questions, which is a week of normal use. Report it per repo,
  and report "never" honestly when the saving is ≤0.

## 5. Milestones (solo-founder sized)

Gates use h3 plus lazydocker plus the messy repo unless noted; "tokens" means median priced tokens.

**O0. Diagnose for free (½ day, no agent runs)**
- Follow-up classifier over the existing `raw/`, and the offline find eval (item 6) on the
  current code.
- Accept: a table of follow-up classes per agent, and baseline recall@1/@3 and sufficiency
  for the 30 tasks. This tells us whether item 1 or item 3 matters more.

**O1. Coverage (½ day)**
- Item 5.
- Accept: `premap.json` `failed: []` on all 3 repos; all tests green.

**O2. find v2 (2–3 days)**
- Items 1, 3 and 7.
- Accept (offline): on the queries agents actually sent to `find` in the C8 transcripts
  (358 queries; a task counts when most of its queries pass), recall@3 ≥ 28/30 and
  sufficiency ≥ 24/30. *Changed 30 Nov 2026:* the literal task questions are full of
  everyday words that no lexical ranker separates (UI string tables and main loops contain
  them all), and agents never send them; their recall and sufficiency are tracked, not gated.
  O2 result: agent queries recall@3 28/30, sufficiency 27/30 (find v1: 28 and 22); literal
  questions recall@3 22/30, sufficiency 23/30 (v1: 22 and 21).
- O2 screen (30 Nov 2026, 20 Codex runs): 2.3 reads and 1.85 searches per run after `find`,
  median 148k tokens vs 101k without; accuracy 100%. The rule (≤ 1 read per run and tokens
  ≤ baseline) failed, so O3–O6 are stopped. See [docs/bench/agent-optimization.md](../bench/agent-optimization.md).
- Deviation in item 7: `find` keeps `query` required and takes up to two more in `also`,
  instead of one `queries` list, so a call made before the schema is loaded still works.
- Accept (1-rep Codex screen): zero-follow-up rate ≥ 40% (from 6%), mean follow-ups ≤ 1.0
  (from 3.1), and Codex tokens ≤ without on h3 and lazydocker.

**O3. Routing and the ToolSearch fix (1 day)**
- Items 2, 4 and 9 (optional).
- Accept: Claude Code with tool search off shows ToolSearch = 0; Claude Code tokens ≤ without
  (from +31%); navigation questions within ±5% of without for both agents (no losses).

**O4. Benchmark v2 (2 days to write, 1 run)**
- Section 4: the new metrics, 12-question mix, messy repo and payback.
- Accept: the harness reports priced tokens, round trips and follow-up classes; questions are
  committed before the first run.

**O5. Gate run and decision (1 run, about a day of wall time)**
- Full 3-rep `with` vs `without`, both agents.

**O6. Cheap mapping (2 days; only if O5 is go)**
- Item 8.
- Accept: either agent-use mapping ≤ 10% of today's tokens with recall within 5 points, or
  incremental mapping where a 1-file change costs one file.

### Go / no-go after O5

**Go**, and keep "saves tokens" in the pitch, if all of these hold:
- Concept, flow and change-planning questions: median priced tokens ≤ −15% for at least one
  agent and ≤ 0% for the other.
- Navigation questions: within ±5% of without.
- Accuracy is no worse than without.
- Payback is ≤ 50 questions.

**Partial**: savings only on the messy repo or only on flow questions. Pitch it narrowly:
"on large, unfamiliar codebases, agents need fewer steps", with the numbers.

**No-go**, and pivot the pitch, if after O2–O3 the zero-follow-up rate stays under 40% or the
hard-question median is above −5%. Then Yamori's MCP is the **review and handoff channel**:
- the same answers plus a map you can see and review;
- stages and founder notes as constraints;
- `propose_change` into Plan review.

Report its value as fewer wrong edits and plan-review quality, not tokens. The README line
from C8 already fits that pitch; it would just stay.

A realistic expectation: the ceiling on today's easy questions is about −10 to −15%. That's
the Codex zero-follow-up number, −12%, if most runs reach it. Real wins, if they exist, will
show on flow and change-planning questions in a messy repo, which C8 didn't test.
