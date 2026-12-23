# Yamori MCP benchmark

How many tokens Claude Code and Codex use to answer questions about a codebase with
Yamori's MCP server (`yamori mcp`), compared with without it. It spends real tokens on
your own Claude Code and Codex sign-ins and is not part of `npm test`.

```sh
node scripts/bench-mcp/bench.mjs --project h3   # one project, end to end
node scripts/bench-mcp/bench.mjs                # all three
```

`bench.mjs` builds core, clones the project at its pinned commit (`setup.mjs`), maps it
once if it has no map yet (`premap.mjs`, which asks first), runs every arm and agent
(`run.js`) and writes `results/<date>/RESULTS.md` (`report.js`). The steps also run on
their own; each script's header lists its flags.

## Method

- **Projects** (`projects.json`): karpathy/nanoGPT (Python), unjs/h3 v2.0.8 (TypeScript)
  and jesseduffield/lazydocker v0.25.2 (Go), at the commits recorded there; since
  2026-12-03 also django/django (7,105 files), cloned but not mapped, as a large project a
  new user would point Yamori at.
- **Tasks** (`tasks.json`): 10 read-only where/how/why questions per project, written from
  the code before any run and not tuned afterwards. An answer counts as correct when every
  `must` pattern appears in it.
- **Pre-mapping:** stages from each entry point and pseudocode for every source file, made
  once with the `yamori` CLI, into the benchmark's own Yamori home (`home/`). Its cost is
  reported separately, with how many questions it takes to pay back.
- **Arms:** `without` (no Yamori); `with` (the server as `yamori mcp install` registers it,
  lean tools, nothing added to the prompt); `mapfirst` (`with`, plus rules telling the agent
  to start with `find`); `all` (`with` on the `all` tool profile). Write tools stay off.
  `--arms` also takes the hooks with no MCP server: `hooks` (as `yamori hook install` sets
  them up) and `grephint` (searches only).
- **Runs:** Claude Code (Sonnet) and Codex (its default model), 3 repetitions per task, arm
  and agent, the same prompt in every arm, no file edits, other MCP servers off. The
  server runs as `node packages/core/dist/bin.js mcp` (`YAMORI_MCP` overrides the path).
- **Metrics per run:** total tokens (input including cache reads and writes, plus output),
  uncached input, output, cost where the CLI reports it (Claude Code), turns, tool calls,
  Yamori tool calls, wall time and correctness. `meta.json` records each profile's fixed
  overhead (tools/list and instructions).
- **Analysis:** runs are paired by task, agent and repetition. The headline is the median
  per-task change in total tokens, `with` against `without`, with the interquartile range,
  next to correctness for both arms, for each agent and combined.

`results/<date>/` keeps `results.json` (every run's numbers, without answers),
`meta.json`, `premap.json` and `RESULTS.md`. Transcripts stay in `raw/`, which is not
committed because they quote the projects' code.

## Tried and removed: help for agents in parallel worktrees

Two MCP tools (`task_brief`, `review_worktree`) and a hook that told an agent what other worktrees
change were built and measured in December 2026: five small made-up tasks, Claude Code as manager
and worker, two rounds of one run each way. All 20 runs were right with and without them, cost
went from 3% lower to 8% higher, and the work merged with the other worktrees as often. They were
taken out again. The runner and its fixtures are in git's history (`a90aced`).

## Without an agent

- `perf.mjs`: start-up, memory, `find` latency (cold, warm, after an edit) and answer size of
  `yamori mcp`, the way agents start it. Free.
- `find-eval.mjs`: recall and sufficiency of `find` answers on the tasks, or on the queries
  agents sent (`--agent-queries`). Free.
- `analyze.mjs <dir> --judge <dir>/judge.json`: for a two-arm folder (default without vs
  hooks), each arm's median and IQR of cost, priced tokens, tokens, time and tool calls,
  judged correctness with a Wilson interval, and the paired change with a bootstrap interval
  over tasks; per agent, for the smaller repos and Django apart. Pair it with run.js
  `--order shuffle --seed n` (random, interleaved order) and `--budget <usd>` (a spend cap).
- `compare.mjs <dir>[=label] …`: paired comparison of run.js result folders (a folder's
  `with` arm can be relabelled, e.g. to compare two servers): tokens, priced tokens, Claude
  cost, time and tool calls against `without`, per agent and project size.

## Where the tokens went: `spend.mjs`

`node scripts/bench-mcp/spend.mjs [--days 21] [--project <part of a folder's name>]` reads Claude
Code's own session logs on this computer and prints numbers only: the share of spend that is
re-reading the conversation so far, new text, output and helper agents; spend by how large the
context was when a call was made; and by how many model calls a typed request took. Its last table
is a model, not a measurement: what the same calls would have cost with less to re-read. Run it
before and after a change to how sessions are kept short. Nothing is written or sent.

