# Tool hooks vs no Yamori: re-run (2026-12-03, evening)

A more careful repeat of the hooks arm in `../2026-12-03-agents/`: the same 36 read-only
questions (30 on nanoGPT, h3 and lazydocker, plus Django D1–D6), Claude Code and Codex, each
**without** Yamori and **with Yamori's hooks**, judged blind.

## Setup

- **Code:** branch `map/reliable-updates` (PR #20) at c5757df, core built from it
  (`node packages/core/dist/bin.js hook`, the build `yamori hook install` points at).
- **"hooks" setup = exactly what `yamori hook install` writes on this branch:** one
  PostToolUse hook, matcher `Grep|Read|Bash|Edit|Write|MultiEdit|NotebookEdit` (Claude Code)
  and `^(Bash|apply_patch|Edit|Write)$` (Codex). So **the new edit hook was installed**, but
  it never fired: the questions are read-only and edit tools are off. What ran were the grep and
  read hooks: 663 hook calls in 288 hooked runs (394 shell, 178 Grep, 91 Read), 588 of them
  added context, about 5,000 characters (~1.3k tokens) per run. No MCP server in either setup,
  and no prompt hook.
- **Agents:** Claude Code 2.1.333, model `claude-sonnet-5-5` (every run, from the transcript);
  Codex CLI 0.172.0, model `gpt-6.2-sol`, reasoning effort medium (from `~/.codex/config.toml`;
  ChatGPT sign-in, so Codex used plan quota, not billed dollars).
- **Machine:** Apple M5, 10 cores, 16 GB, macOS 26.3, Node 26.8.1. Background load came from
  the desktop apps (Claude, Codex/ChatGPT, a VPN). The 1-minute load average was sampled every
  20 s (`load.log`): median 3.2, max 5.3 on 10 cores. Nothing else heavy ran: no other benchmark,
  no local model server. Mean load at run start was the same for both setups (Claude 3.36 vs
  3.38, Codex 3.26 vs 3.27).
- **Reps and order:** 4 reps (2 last time), so 576 runs. Each rep ran all 72 (task, agent)
  blocks in a seeded random order (`--order shuffle --seed 20261203`), with each block's two
  setups back to back in random order, 3 runs at a time. Without ran first in 147 blocks and
  hooks in 141. Paired runs therefore saw the same load and caches, and neither setup was always
  first.
- **Code index warmed** for each project before timing, as an installed user would have it
  (hook calls then took 0.1–0.16 s).
- **Judge:** `judge.mjs` (Sonnet, blind, shuffled, against reference code), all 576 answers.
- **Spend:** Claude runs $20.05, judge about $2.3, a 16-run pilot $1.07: **about $23.4 in all**.
  The run had a `--budget 27` cap; it wasn't reached.

## Results

Medians per run, with the interquartile range in brackets. **Δ per task** = the median, over
tasks, of each task's change (median over 4 reps, hooks vs without), with a 95% bootstrap
interval that resamples tasks. **Δ total** = the change in the sum over all tasks, with the
same kind of interval. Priced tokens = uncached input + cache reads ×0.1 + cache writes ×1.25 +
output ×5 (the only cost measure for Codex). Claude $ is what Claude Code reports, and for Claude
it's the measure that counts. Full tables: `stats.json` (or `node analyze.mjs . --judge judge.json`).

### Claude Code (Sonnet)

| Tasks | Setup | Judged correct (95% CI) | Cost $ | Priced tokens | Tokens | Wall s | Tool calls |
|---|---|---|---|---|---|---|---|
| all 36 | without | 98% (94–99) | 0.068 [0.060–0.075] | 28.8k [26.5–31.6k] | 102k [95–109k] | 10.4 [9.2–11.7] | 3 [2–3] |
| | hooks | 99% (95–100) | 0.070 [0.059–0.079] | 28.9k [24.1–32.3k] | 86k [71–105k] | 10.0 [8.7–11.4] | 2 [1–2] |
| | **Δ per task** | +1 pt | **+2%** (−2…+7) | −2% (−6…+4) | −3% (−15…+1) | **−2%** (−8…−1) | −22% (−33…0) |
| | **Δ total** | | **+3%** (0…+6) | −2% (−5…+1) | **−12%** (−15…−8) | **−5%** (−8…−2) | **−28%** (−35…−21) |
| Django D1–D6 | without | 96% (80–99) | 0.066 [0.064–0.068] | 28.5k | 99k | 11.6 | 3 |
| | hooks | 96% (80–99) | 0.072 [0.066–0.079] | 29.4k | 102k | 11.6 | 2 |
| | **Δ total** | 0 pts | **+8%** (+3…+11) | +3% (−3…+7) | −4% (−15…+3) | +1% (−4…+5) | −23% (−38…−6) |

### Codex

| Tasks | Setup | Judged correct (95% CI) | Priced tokens | Tokens | Wall s | Tool calls |
|---|---|---|---|---|---|---|
| all 36 | without | 100% (97–100) | 14.5k [12.2–19.0k] | 78k [70–102k] | 13.8 [12.3–15.5] | 3 [2–4] |
| | hooks | 100% (97–100) | 14.1k [11.7–17.5k] | 73k [70–86k] | 13.1 [12.0–14.4] | 2 [2–4] |
| | **Δ per task** | 0 pts | −4% (−8…+2) | 0% (−12…+1) | **−5%** (−7…−3) | **−20%** (−29…−14) |
| | **Δ total** | | **−9%** (−14…−4) | **−7%** (−11…−3) | **−5%** (−7…−3) | **−18%** (−24…−13) |
| Django D1–D6 | without | 100% (86–100) | 12.9k | 71k | 14.8 | 3 |
| | hooks | 100% (86–100) | 13.6k | 72k | 14.4 | 3 |
| | **Δ total** | 0 pts | −1% (−6…+4) | −3% (−8…+2) | −2% (−8…+1) | −3% (−15…+12) |

Bold: the 95% interval excludes zero (or touches it, for Claude's total cost). The 30 smaller-repo
tasks alone look like "all 36", slightly stronger (Claude total time −6%, Codex priced −10%).

Per rep, the totals agree in direction. Claude cost changed by +3.6%, +2.1%, +2.4%, +2.3%;
Codex priced tokens by −15%, −7%, −2%, −10%.

## What this says

1. **Codex: the hooks still save, and now with a tighter interval.** About 9% fewer priced
   tokens over the whole set (95% CI −14% to −4%), 5% faster, a fifth fewer tool calls, and
   correctness the same (100%). This matches last time's −11%, now with 4 reps and a clean
   order.
2. **Claude Code: the hooks make it faster and leaner but not cheaper.** It makes 28% fewer
   tool calls, uses 12% fewer tokens and finishes 5% faster (each interval excludes zero), and
   correctness is the same (98% vs 99%). Yet the dollar cost is **+3%** (0% to +6%), where last
   time it was −2% median / −5% total. The reason shows in the token mix: the hooks cut the
   cheap cache reads (89k → 77k) and turns (3.6 → 2.9), but each hook answer is new text, so
   cache writes go up (12.8k → 13.8k). Cache writes are the expensive kind, and they cancel the
   saving. So for Claude, "hooks beat no Yamori" holds for time and tool calls, not for money.
3. **Django (large, unmapped): no gain for either agent.** Codex is flat. Claude costs about 8%
   more (+3% to +11%) at the same time and correctness. The hooks' context costs more there
   than the searches it saves.
4. **Latency:** last time's inflated hook wall times were the shared machine. With paired,
   interleaved runs, hooks are slightly faster for both agents (about −5%), not slower.

## Still uncertain

- **Small effects, few tasks.** The intervals resample 36 tasks (6 for Django). The Django rows
  rest on 6 questions and are the least certain. Claude's +3% cost sits right at the edge of
  "no difference".
- **Claude's dollar figure depends on cache pricing and timing.** Cache writes vs reads move
  the result more than the token totals do. With runs spaced differently (or a long session
  that reuses its cache), the balance could tip either way. The priced-token column, which
  weights writes at 1.25×, shows −2% for the same runs.
- **Codex has no dollar figure** (ChatGPT plan). Its priced tokens use the same weights as
  Claude's, not OpenAI's prices.
- **Read-only questions only.** The edit hook was installed but never exercised. Agents that edit
  code, and longer sessions where the hook's "already sent" memory matters more, weren't
  measured.
- **Correctness is at the ceiling** (96–100% in both setups), so this run can't show a quality
  gain or a small loss. The judge is a single Sonnet pass.
- **Not a clean room.** Desktop apps and a VPN were running (load ~3 on 10 cores). That noise
  is shared equally by both setups, but it widens the latency spread.

## Files

`results.json` (every run's numbers, no answers), `judge.json` (verdicts), `stats.json`
(medians, IQRs, intervals), `meta.json`, `load.log`. Transcripts and hook logs stay in `raw/`,
which isn't committed. Re-run:

```sh
BENCH_HOME=$PWD/scripts/bench-mcp/home node scripts/bench-mcp/run.js --arms without,hooks --reps 4 \
  --order shuffle --seed 20261203 --par 3 --budget 27 --out scripts/bench-mcp/results/<dir>
BENCH_HOME=$PWD/scripts/bench-mcp/home node scripts/bench-mcp/judge.mjs scripts/bench-mcp/results/<dir>
node scripts/bench-mcp/analyze.mjs scripts/bench-mcp/results/<dir> --judge scripts/bench-mcp/results/<dir>/judge.json
```
