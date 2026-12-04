# Yamori MCP benchmark, 2026-11-29

10 read-only questions with runs in both arms (of 30 asked) on 1 open-source project, answered by Claude Code and Codex (Claude Code on sonnet, Codex on its default model), 3 repetitions per task, arm and agent. Runs: 360 counted, 0 failed and left out. Method: [scripts/bench-mcp](../../).

| Project | Commit |
|---|---|
| nanogpt (karpathy/nanoGPT) | `3adf61e154c3` |
| h3 (unjs/h3) | `f0e17808ac24` |
| lazydocker (jesseduffield/lazydocker) | `7e7aadc2071d` |

## Headline

> On 10 questions across 1 open-source repo, Claude Code and Codex used 1% more tokens (median) with Yamori, with 93% vs 92% correct answers. Method and raw numbers: scripts/bench-mcp.

Median per-task change in total tokens, `with` against `without` (−20% is a fifth fewer), with the interquartile range:

| Agent | Median | IQR | Tasks | Correct with | Correct without |
|---|---|---|---|---|---|
| Claude Code | 0% | 0% to +1% | 10 | 100% | 93% |
| Codex | +4% | +3% to +5% | 10 | 87% | 90% |
| **Combined** | +1% | 0% to +4% | 20 | 93% | 92% |

Cost (Claude Code reports it; Codex doesn't): median per-task cost change 0% (IQR −2% to +1%). Cached input is cheap, so cost can move differently from tokens.

## By arm

`with` is the server as `yamori mcp install` registers it (its own instructions only); `mapfirst` adds rules telling the agent to start with `find`; `all` is `with` on the `all` tool profile. Medians per run.

`Yamori KB/call` is the median size of what one Yamori call returned; `Calls after Yamori` counts the other tool calls (reads, greps, shell) a run made after its first Yamori call.

| Agent | Arm | Runs | Correct | Tokens | vs without | Uncached in | Output | Turns | Tool calls | Yamori calls (mean) | Yamori KB/call | Calls after Yamori (mean) | Seconds | Cost (total) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | without | 90 | 98% | 107k |  | 12k | 819 | 4 | 3 | 0.0 | – | – | 10 | $6.41 |
| Claude Code | with | 30 | 100% | 105k | 0% | 10k | 610 | 3 | 2 | 0.1 | 2.1 | 1.0 | 8 | $1.66 |
| Claude Code | mapfirst | 30 | 97% | 106k | +16% | 11k | 483 | 3 | 1 | 1.0 | 3.4 | 0.3 | 8 | $1.84 |
| Claude Code | all | 30 | 100% | 107k | +2% | 11k | 647 | 3 | 2 | 0.0 | – | – | 9 | $1.73 |
| Codex | without | 90 | 97% | 79k |  | 6.9k | 423 | 1 | 3 | 0.0 | – | – | 14 | – |
| Codex | with | 30 | 87% | 72k | +4% | 4.8k | 407 | 1 | 3 | 0.8 | 3.1 | 0.6 | 13 | – |
| Codex | mapfirst | 30 | 77% | 95k | +36% | 4.3k | 385 | 1 | 2 | 1.2 | 3.2 | 1.3 | 14 | – |
| Codex | all | 30 | 83% | 113k | +61% | 9.4k | 379 | 1 | 3 | 2.1 | 2.5 | 0.4 | 14 | – |

## By project

| Project | Agent | Token change (median) | Correct with | Correct without |
|---|---|---|---|---|
| h3 | Claude Code | – | – | 100% |
| h3 | Codex | – | – | 100% |
| lazydocker | Claude Code | – | – | 100% |
| lazydocker | Codex | – | – | 100% |
| nanogpt (small-repo control) | Claude Code | 0% | 100% | 93% |
| nanogpt (small-repo control) | Codex | +4% | 87% | 90% |

## One-time mapping

Stages and pseudocode for each project, made once before the runs and counted apart from the per-question tokens above. Payback is how many questions the median saving per question (`with` against `without`) takes to cover it.

| Project | Parts | Files | Build time | Model calls | Tokens | Cost | Payback |
|---|---|---|---|---|---|---|---|
| h3 | 1 | 91 | 8 min | 86 | 597k* | $0.13 | never (no saving) |
| lazydocker | 1 | 68 | 10 min | 63 | 392k* | $0.15 | never (no saving) |
| nanogpt (small-repo control) | 2 | 15 | 5 min | 17 | 100k* | $0.21 | never (no saving) |

\* Includes Yamori's own estimates for pseudocode calls, whose real usage the engine does not report.

## Per task

| Task | Agent | without tokens | with tokens | mapfirst tokens | all tokens | without correct | with correct | mapfirst correct | all correct |
|---|---|---|---|---|---|---|---|---|---|
| H1-response | Claude Code | 125k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H1-response | Codex | 113k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H10-proxy | Claude Code | 123k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H10-proxy | Codex | 115k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H2-throw | Claude Code | 174k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H2-throw | Codex | 81k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H3-middleware | Claude Code | 87k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H3-middleware | Codex | 83k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H4-body | Claude Code | 83k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H4-body | Codex | 79k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H5-session | Claude Code | 126k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H5-session | Codex | 84k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H6-cors | Claude Code | 125k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H6-cors | Codex | 115k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H7-basic-auth | Claude Code | 82k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H7-basic-auth | Codex | 55k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H8-chunked | Claude Code | 123k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H8-chunked | Codex | 86k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H9-static | Claude Code | 122k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| H9-static | Codex | 58k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L1-cpu | Claude Code | 108k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L1-cpu | Codex | 72k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L10-remove | Claude Code | 107k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L10-remove | Codex | 126k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L2-stats | Claude Code | 110k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L2-stats | Codex | 162k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L3-host | Claude Code | 111k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L3-host | Codex | 101k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L4-config | Claude Code | 107k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L4-config | Codex | 101k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L5-events | Claude Code | 108k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L5-events | Codex | 98k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L6-tasks | Claude Code | 109k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L6-tasks | Codex | 102k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L7-logs | Claude Code | 109k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L7-logs | Codex | 134k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L8-custom | Claude Code | 146k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L8-custom | Codex | 135k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L9-services | Claude Code | 143k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| L9-services | Codex | 72k | – | – | – | 3/3 | 0/0 | 0/0 | 0/0 |
| N1-loss | Claude Code | 70k | 70k | 106k | 70k | 3/3 | 3/3 | 2/3 | 3/3 |
| N1-loss | Codex | 68k | 86k | 93k | 114k | 3/3 | 3/3 | 3/3 | 3/3 |
| N10-config | Claude Code | 105k | 71k | 106k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N10-config | Codex | 70k | 95k | 96k | 82k | 3/3 | 3/3 | 2/3 | 2/3 |
| N2-lr | Claude Code | 106k | 106k | 106k | 108k | 3/3 | 3/3 | 3/3 | 3/3 |
| N2-lr | Codex | 70k | 72k | 93k | 113k | 3/3 | 3/3 | 3/3 | 3/3 |
| N3-ckpt | Claude Code | 105k | 106k | 143k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N3-ckpt | Codex | 72k | 72k | 118k | 113k | 3/3 | 3/3 | 3/3 | 3/3 |
| N4-sample | Claude Code | 105k | 105k | 143k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N4-sample | Codex | 72k | 76k | 96k | 148k | 3/3 | 3/3 | 3/3 | 3/3 |
| N5-tying | Claude Code | 70k | 70k | 70k | 106k | 3/3 | 3/3 | 3/3 | 3/3 |
| N5-tying | Codex | 69k | 69k | 70k | 82k | 3/3 | 3/3 | 3/3 | 3/3 |
| N6-flash | Claude Code | 105k | 106k | 142k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N6-flash | Codex | 68k | 71k | 92k | 82k | 3/3 | 3/3 | 3/3 | 3/3 |
| N7-decay | Claude Code | 69k | 70k | 105k | 71k | 1/3 | 3/3 | 3/3 | 3/3 |
| N7-decay | Codex | 70k | 72k | 92k | 112k | 2/3 | 1/3 | 0/3 | 2/3 |
| N8-generate | Claude Code | 69k | 70k | 71k | 71k | 3/3 | 3/3 | 3/3 | 3/3 |
| N8-generate | Codex | 69k | 72k | 95k | 112k | 3/3 | 3/3 | 3/3 | 3/3 |
| N9-batch | Claude Code | 105k | 106k | 71k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N9-batch | Codex | 69k | 71k | 95k | 144k | 1/3 | 1/3 | 0/3 | 0/3 |

