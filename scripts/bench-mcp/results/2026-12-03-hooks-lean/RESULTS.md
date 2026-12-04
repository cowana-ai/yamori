# Lean hooks vs no Yamori (2026-12-03, night)

The same benchmark as `../2026-12-03-hooks-rerun/` (36 read-only questions, Claude Code and
Codex, without Yamori vs with its hooks, 4 reps, the same shuffled order and seed, judged
blind), with new hook rules that came from that run's per-run analysis.

## What changed in the hooks (commit d0a064e)

The re-run showed that, at equal task difficulty, the first search answer saves the most and
later ones cost more than they save, and that Claude Code's read answers cost it money (every
answer is new text it writes to its prompt cache, and its Read already shows whole files).
So this run tried, for both agents:

- the first search with matches answered in full, the second with names and lines only (at
  most 500 characters), later ones not at all;
- Claude Code: no read answers (a read still counts as seen) and 3,000 characters per session;
- Codex: read answers kept, 6,000 characters per session;
- `yamori hook --agent claude|codex`, written by the installer, so the hook knows the agent.

Built from `hooks/lean` at d0a064e (`YAMORI_MCP` pointed the harness at that build). Same
machine (Apple M5, 10 cores), load about 3, Claude Code `claude-sonnet-5-5`, Codex
`gpt-6.2-sol`. Spend: Claude runs $19.39, judge about $2.3.

## Results

Δ total = the change in the sum over all tasks, hooks vs without, with a 95% bootstrap
interval that resamples tasks. Full tables: `stats.json` (`node analyze.mjs . --judge judge.json`).

| Δ total, hooks vs without | Old hooks (re-run) | Lean hooks (this run) |
|---|---|---|
| **Claude Code cost $** | +3% (0…+6) | **−3% (−5…0)** |
| Claude Code priced tokens | −2% (−5…+1) | −5% (−8…−1) |
| Claude Code tokens | −12% (−15…−8) | −8% (−13…−3) |
| Claude Code wall time | −5% (−8…−2) | −3% (−6…0) |
| Claude Code tool calls | −28% | −25% |
| Claude Code, Django cost $ | +8% (+3…+11) | +3% (−4…+10) |
| **Codex priced tokens** | **−9% (−14…−4)** | −4% (−7…−1) |
| Codex tokens | −7% | −6% |
| Codex wall time | −5% (−7…−3) | −3% (−5…−1) |
| Codex, Django priced tokens | −1% | −1% |

Judged correct, without → hooks: Claude Code 97% → 97%, Codex 99% → 100% (re-run: 98% → 99%
and 100% → 100%). No quality change in either run.

Hook text per run (median): Claude Code about 4,450 → 2,400 characters, Codex about 5,300 →
4,100.

## What this says

1. **Claude Code: the lean rules work.** With hooks it now costs 3% less than without
   (it cost 3% more before), at the same speed and correctness. Cache writes, which made the
   old hooks cost more, are back to the no-Yamori level while turns stay lower (3.0 vs 3.8).
2. **Codex: the lean rules cost it half its saving** (−9% → −4%). Codex keeps gaining from
   later search answers and from callers after its shell reads (in the re-run, even runs
   with three hook answers saved), so capping it after the first search took away gains.
3. **Next: one balanced rule for both agents** (no per-agent rules, by choice): the first two
   searches in full, the third as names only, then nothing; 4,500 characters per session;
   reads answered briefly (at most 1,200 characters). It sits between what suited each
   agent here and in the re-run, and is measured in `../2026-12-03-hooks-balanced/`.

## Caveats

- **A race in this run's Codex arm.** Codex runs shell commands side by side, and their hook
  calls read the session's counters at the same moment: 5 of 48 checked Codex runs went over
  the 6,000-character budget (by up to 1,400), and a second search could be answered in full.
  Fixed after this run (bd16c82: one hook call per session at a time).
- **Two runs, not one.** The old-vs-lean comparison is across two runs on the same evening,
  each paired against its own no-Yamori runs; their no-Yamori arms agree closely (Claude Code
  $0.068 vs $0.067 median, Codex 13.9k vs 14.5k priced tokens).
- Django (6 questions) stays the least certain row; Claude Code's +3% there is within noise.
- Read-only questions only; the edit hook was installed but never fired.

## Files

`results.json`, `judge.json`, `stats.json`, `meta.json`. Transcripts and hook logs stay in
`raw/` (not committed).
