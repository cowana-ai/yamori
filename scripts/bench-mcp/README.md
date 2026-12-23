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

## A manager and workers in worktrees

`manager-worker.mjs` measures the two worktree tools, `task_brief` and `review_worktree`: Grok
briefs Claude Code in one of several parallel worktrees, reviews the result and sends it back
at most once.

```sh
node scripts/bench-mcp/manager-worker.mjs --dry-run   # offline: checks everything, starts no agent
node scripts/bench-mcp/manager-worker.mjs --yes       # live: 5 tasks, 2 arms, 3 runs of each
```

`--limit n` takes the first n tasks, `--reps n` sets the runs of each, `--timeout s` ends an
agent's turn (600). No full live run has been made yet.

- **Fixtures** (`manager-worker/fixtures/`): five small made-up projects, each with two other
  worktrees at work, hidden tests and a known solution. Three start from the task, two from
  finished work with something wrong in it.
- **Arms:** `control` and `yamori`. Both get the Control prompt (`manager-worker/control.md`)
  word for word; `yamori` also has what `yamori mcp install` sets up, the MCP server and the
  hooks, for the manager and the worker, with a map, notes and earlier sessions. `--arms` also
  takes `tools` (the server alone) and `hooks` (the hooks alone). What the notes say is in each project's `docs/decisions.md` too.
- **Manager:** Grok, or Claude Code with `--manager claude`: it reads the repo and runs read-only
  git, and cannot edit. Results with one say nothing about the other.
- **Cost is skewed by the prompt cache:** Claude Code's first turn after a pause pays to write its
  own long prompt (about $0.09 with Sonnet), and later runs read it. With few runs, compare tokens,
  or take that out; each turn's own numbers are in `turns`.
- **Scores:** right at the end (hidden tests pass and nothing changed outside the scope), whether
  the work merges with the other worktrees that change the same files (git's own answer), right
  after the first try, whether the review accepted or sent back rightly and named the right
  files, tokens and time for each agent, and whether Yamori was called at all.
- **Locked:** `tasks.lock.json` holds a hash of every task, fixture, hidden test and prompt. A
  run stops when one differs, so results stay comparable; a new version starts with a new
  `version` in `tasks.json` and `--lock`.
- **Your own setup stays out:** Grok runs from the benchmark's home (sign in there once; the
  script prints the command) with an empty `HOME`, because it also imports servers, hooks and
  skills from your Claude Code and Cursor settings; and Claude Code without your settings,
  hooks or other servers. A command that is not allowed is refused, and the turn goes on.
- **Grok's plan limits it:** the free plan can run out within a few runs. Runs it cuts off are
  counted as errors and left out of the scores.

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

