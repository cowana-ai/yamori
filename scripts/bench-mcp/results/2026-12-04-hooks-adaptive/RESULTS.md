# Adaptive hooks vs old hooks vs no Yamori (2026-12-04)

Three setups side by side in one run, so their differences aren't blurred by run-to-run
noise: **without** Yamori, the **old** hook rules (`hooksold`: every answer in full), and
the **adaptive** rule (`hooks`, commit 72e76c9). Same 36 read-only questions (30 on
nanoGPT, h3 and lazydocker, 6 on Django), Claude Code (`claude-sonnet-5-5`) and Codex
(`gpt-6.2-sol`), 3 reps, each (rep, task, agent) block's three setups back to back in a
seeded random order, 648 runs, judged blind. Apple M5, load about 3.5. Spend: Claude runs
about $22, judge about $2.6.

## The adaptive rule

From the transcripts of the three earlier runs (`2026-12-03-hooks-*`): hook answers save
when they stand in for the read the agent does next (about half of all runs, −10 to −16%
each) and cost when the agent makes the same calls anyway, and that costs Claude Code more
per token (prompt-cache writes) than Codex. One rule for every agent:

- searches are answered in full until the agent reads code an answer already sent; from
  then on that session gets names and lines only (at most 500 characters);
- a read gets who calls it and what it calls, by name, no code (at most 800 characters);
- at most 6,000 characters per session; side-by-side calls share one count (a lock).

## Results

Δ total = the change in the sum over all tasks against **without**, with a 95% bootstrap
interval resampling tasks. Full tables: `stats-hooks.json`, `stats-hooksold.json`
(`node analyze.mjs . --judge judge.json --arm hooks|hooksold`).

| Δ total vs without | Old hooks | Adaptive hooks |
|---|---|---|
| **Claude Code cost $** | **+4% (+1…+7)** | **+0% (−3…+3)** |
| Claude Code priced tokens | +0% (−3…+3) | −3% (−7…0) |
| Claude Code tokens | −9% | −12% |
| Claude Code wall time | −2% (−5…+1) | −5% (−8…−2) |
| Claude Code tool calls | −22% | −25% |
| Claude Code, Django cost $ | +12% (+6…+18) | +6% (−1…+14) |
| **Codex priced tokens** | **−3% (−8…+3)** | **−3% (−8…+3)** |
| Codex tokens | −6% | −4% |
| Codex wall time | −4% (−7…−1) | −2% (−5…+1) |
| Codex tool calls | −13% | −11% |
| Codex, Django priced tokens | +6% | +7% |

Judged correct: Claude Code 98% in all three setups; Codex 99% without, 100% with either.

## What this says

1. **The adaptive rule is the better single rule.** Against the old rules it takes Claude
   Code's cost from +4% to even, with 5% less wall time, and keeps Codex's saving (−3%
   priced tokens either way); quality is unchanged.
2. **Claude Code's gain comes from the short read answers, not the switch.** The switch to
   names only fired in only a few of its sessions (Claude Code reads other parts of the same
   files, rarely the function it was sent) but in a fifth of Codex's (its narrow line-range
   reads often land on it). Codex's sessions did as well whether it fired or not.
3. **Codex gives up about 2 points of wall time** (−2% vs −4%) and a little of its token
   saving early in the run; that matches it losing the callee code in read answers, which it
   used (it reads code in many small slices: about 3.7 times as many reads as Claude Code).
4. **Django (large, unmapped) still gains nothing**, though the adaptive rule halves Claude
   Code's extra cost there.
5. **The old hooks did less well here than on 2026-12-03** (Codex −3% here, −9% then;
   Claude Code +4% here, +3% then): the size of the effect moves between runs by a few
   points, which is why this run compares the rules side by side.

## Caveats

- 3 reps, 36 tasks; Django rows rest on 6 questions.
- Codex has no dollar figure (ChatGPT plan); priced tokens weight cache reads 0.1×, writes
  1.25×, output 5×.
- Read-only questions only; edits never fired the edit hook.
- `../2026-12-03-hooks-balanced/` (an intermediate rule, stopped at 356 of 576 runs) isn't
  committed; it pointed the same way (Claude Code +2%, Codex −4%).

## Files

`results.json`, `judge.json`, `stats-hooks.json`, `stats-hooksold.json`, `meta.json`.
Transcripts and hook logs stay in `raw/` (not committed).
