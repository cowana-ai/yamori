# Yamori MCP benchmark, 2026-11-29

30 read-only questions with runs in both arms (of 30 asked) on 3 open-source projects, answered by Claude Code and Codex (Claude Code on sonnet, Codex on its default model), 3 repetitions per task, arm and agent. Runs: 720 counted, 0 failed and left out. Method: [scripts/bench-mcp](../../).

| Project | Commit |
|---|---|
| nanogpt (karpathy/nanoGPT) | `3adf61e154c3` |
| h3 (unjs/h3) | `f0e17808ac24` |
| lazydocker (jesseduffield/lazydocker) | `7e7aadc2071d` |

## Headline

> On 30 questions across 3 open-source repos, Claude Code and Codex used 32% more tokens (median) with Yamori, with 97% vs 97% correct answers. Method and raw numbers: scripts/bench-mcp.

Median per-task change in total tokens, `with` against `without` (−20% is a fifth fewer), with the interquartile range:

| Agent | Median | IQR | Tasks | Correct with | Correct without |
|---|---|---|---|---|---|
| Claude Code | +31% | 0% to +35% | 30 | 99% | 98% |
| Codex | +34% | +24% to +58% | 30 | 94% | 97% |
| **Combined** | +32% | +2% to +42% | 60 | 97% | 97% |
| Combined, without nanogpt (small-repo control) | +31% | +3% to +64% | 40 | 100% | 100% |

Cost (Claude Code reports it; Codex doesn't): median per-task cost change +1% (IQR −3% to +5%). Cached input is cheap, so cost can move differently from tokens.

## By arm

`with` is the server as `yamori mcp install` registers it (its own instructions only); `mapfirst` adds rules telling the agent to start with `find`; `all` is `with` on the `all` tool profile. Medians per run.

`Yamori KB/call` is the median size of what one Yamori call returned; `Calls after Yamori` counts the other tool calls (reads, greps, shell) a run made after its first Yamori call.

| Agent | Arm | Runs | Correct | Tokens | vs without | Uncached in | Output | Turns | Tool calls | Yamori calls (mean) | Yamori KB/call | Calls after Yamori (mean) | Seconds | Cost (total) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | without | 90 | 98% | 107k |  | 12k | 819 | 4 | 3 | 0.0 | – | – | 10 | $6.41 |
| Claude Code | with | 90 | 99% | 143k | +31% | 12k | 809 | 4 | 2 | 0.8 | 3.2 | 1.0 | 11 | $6.24 |
| Claude Code | mapfirst | 90 | 100% | 145k | +31% | 12k | 733 | 4 | 2 | 1.2 | 3.2 | 0.9 | 10 | $6.36 |
| Claude Code | all | 90 | 99% | 109k | +2% | 12k | 845 | 4 | 3 | 0.1 | 4.2 | 1.4 | 11 | $6.20 |
| Codex | without | 90 | 97% | 79k |  | 6.9k | 423 | 1 | 3 | 0.0 | – | – | 14 | – |
| Codex | with | 90 | 94% | 124k | +34% | 7.8k | 511 | 1 | 4 | 1.0 | 3.4 | 3.1 | 17 | – |
| Codex | mapfirst | 90 | 97% | 126k | +44% | 8.0k | 556 | 1 | 5 | 2.5 | 2.4 | 2.6 | 18 | – |
| Codex | all | 90 | 93% | 125k | +59% | 12k | 438 | 1 | 3 | 3.1 | 3.7 | 0.6 | 15 | – |

## By project

| Project | Agent | Token change (median) | Correct with | Correct without |
|---|---|---|---|---|
| h3 | Claude Code | +34% | 100% | 100% |
| h3 | Codex | +68% | 100% | 100% |
| lazydocker | Claude Code | +17% | 100% | 100% |
| lazydocker | Codex | +23% | 100% | 100% |
| nanogpt (small-repo control) | Claude Code | +1% | 97% | 93% |
| nanogpt (small-repo control) | Codex | +35% | 83% | 90% |

## Fixed overhead

What the server adds to every request before any call (tools/list plus its instructions, write tools left out as in the runs):

| Profile | Tools | tools/list tokens | Instructions tokens |
|---|---|---|---|
| lean | 5 | 618 | 75 |
| all | 22 | 3270 | 219 |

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
| H1-response | Claude Code | 125k | 210k | 165k | 128k | 3/3 | 3/3 | 3/3 | 3/3 |
| H1-response | Codex | 113k | 141k | 139k | 130k | 3/3 | 3/3 | 3/3 | 3/3 |
| H10-proxy | Claude Code | 123k | 123k | 207k | 125k | 3/3 | 3/3 | 3/3 | 3/3 |
| H10-proxy | Codex | 115k | 177k | 143k | 168k | 3/3 | 3/3 | 3/3 | 3/3 |
| H2-throw | Claude Code | 174k | 173k | 162k | 133k | 3/3 | 3/3 | 3/3 | 3/3 |
| H2-throw | Codex | 81k | 176k | 143k | 170k | 3/3 | 3/3 | 3/3 | 3/3 |
| H3-middleware | Claude Code | 87k | 165k | 164k | 131k | 3/3 | 3/3 | 3/3 | 3/3 |
| H3-middleware | Codex | 83k | 143k | 148k | 170k | 3/3 | 3/3 | 3/3 | 3/3 |
| H4-body | Claude Code | 83k | 161k | 162k | 84k | 3/3 | 3/3 | 3/3 | 3/3 |
| H4-body | Codex | 79k | 135k | 141k | 124k | 3/3 | 3/3 | 3/3 | 3/3 |
| H5-session | Claude Code | 126k | 164k | 162k | 126k | 3/3 | 3/3 | 3/3 | 3/3 |
| H5-session | Codex | 84k | 138k | 145k | 157k | 3/3 | 3/3 | 3/3 | 3/3 |
| H6-cors | Claude Code | 125k | 166k | 164k | 124k | 3/3 | 3/3 | 3/3 | 3/3 |
| H6-cors | Codex | 115k | 137k | 141k | 128k | 3/3 | 3/3 | 3/3 | 3/3 |
| H7-basic-auth | Claude Code | 82k | 162k | 163k | 83k | 3/3 | 3/3 | 3/3 | 3/3 |
| H7-basic-auth | Codex | 55k | 107k | 109k | 126k | 3/3 | 3/3 | 3/3 | 3/3 |
| H8-chunked | Claude Code | 123k | 165k | 165k | 82k | 3/3 | 3/3 | 3/3 | 3/3 |
| H8-chunked | Codex | 86k | 140k | 142k | 128k | 3/3 | 3/3 | 3/3 | 3/3 |
| H9-static | Claude Code | 122k | 85k | 207k | 125k | 3/3 | 3/3 | 3/3 | 3/3 |
| H9-static | Codex | 58k | 140k | 139k | 128k | 3/3 | 3/3 | 3/3 | 3/3 |
| L1-cpu | Claude Code | 108k | 107k | 107k | 109k | 3/3 | 3/3 | 3/3 | 3/3 |
| L1-cpu | Codex | 72k | 95k | 121k | 144k | 3/3 | 3/3 | 3/3 | 3/3 |
| L10-remove | Claude Code | 107k | 144k | 109k | 110k | 3/3 | 3/3 | 3/3 | 3/3 |
| L10-remove | Codex | 126k | 129k | 124k | 117k | 3/3 | 3/3 | 3/3 | 3/3 |
| L2-stats | Claude Code | 110k | 145k | 145k | 112k | 3/3 | 3/3 | 3/3 | 3/3 |
| L2-stats | Codex | 162k | 157k | 156k | 199k | 3/3 | 3/3 | 3/3 | 3/3 |
| L3-host | Claude Code | 111k | 145k | 145k | 113k | 3/3 | 3/3 | 3/3 | 3/3 |
| L3-host | Codex | 101k | 156k | 156k | 117k | 3/3 | 3/3 | 3/3 | 3/3 |
| L4-config | Claude Code | 107k | 107k | 72k | 109k | 3/3 | 3/3 | 3/3 | 3/3 |
| L4-config | Codex | 101k | 97k | 123k | 115k | 3/3 | 3/3 | 3/3 | 3/3 |
| L5-events | Claude Code | 108k | 146k | 146k | 110k | 3/3 | 3/3 | 3/3 | 3/3 |
| L5-events | Codex | 98k | 124k | 129k | 118k | 3/3 | 3/3 | 3/3 | 3/3 |
| L6-tasks | Claude Code | 109k | 145k | 111k | 153k | 3/3 | 3/3 | 3/3 | 3/3 |
| L6-tasks | Codex | 102k | 154k | 192k | 155k | 3/3 | 3/3 | 3/3 | 3/3 |
| L7-logs | Claude Code | 109k | 145k | 145k | 110k | 3/3 | 3/3 | 3/3 | 3/3 |
| L7-logs | Codex | 134k | 158k | 162k | 232k | 3/3 | 3/3 | 3/3 | 3/3 |
| L8-custom | Claude Code | 146k | 145k | 146k | 149k | 3/3 | 3/3 | 3/3 | 3/3 |
| L8-custom | Codex | 135k | 158k | 187k | 159k | 3/3 | 3/3 | 3/3 | 3/3 |
| L9-services | Claude Code | 143k | 145k | 183k | 111k | 3/3 | 3/3 | 3/3 | 3/3 |
| L9-services | Codex | 72k | 124k | 128k | 120k | 3/3 | 3/3 | 3/3 | 3/3 |
| N1-loss | Claude Code | 70k | 105k | 105k | 70k | 3/3 | 3/3 | 3/3 | 3/3 |
| N1-loss | Codex | 68k | 95k | 95k | 113k | 3/3 | 3/3 | 3/3 | 3/3 |
| N10-config | Claude Code | 105k | 105k | 106k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N10-config | Codex | 70k | 94k | 96k | 83k | 3/3 | 3/3 | 3/3 | 1/3 |
| N2-lr | Claude Code | 106k | 143k | 108k | 108k | 3/3 | 3/3 | 3/3 | 3/3 |
| N2-lr | Codex | 70k | 93k | 96k | 114k | 3/3 | 3/3 | 3/3 | 3/3 |
| N3-ckpt | Claude Code | 105k | 106k | 145k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N3-ckpt | Codex | 72k | 95k | 119k | 112k | 3/3 | 3/3 | 3/3 | 3/3 |
| N4-sample | Claude Code | 105k | 106k | 105k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N4-sample | Codex | 72k | 97k | 98k | 115k | 3/3 | 3/3 | 3/3 | 3/3 |
| N5-tying | Claude Code | 70k | 106k | 106k | 106k | 3/3 | 3/3 | 3/3 | 3/3 |
| N5-tying | Codex | 69k | 70k | 93k | 82k | 3/3 | 3/3 | 3/3 | 3/3 |
| N6-flash | Claude Code | 105k | 106k | 106k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N6-flash | Codex | 68k | 92k | 95k | 82k | 3/3 | 3/3 | 3/3 | 3/3 |
| N7-decay | Claude Code | 69k | 70k | 105k | 71k | 1/3 | 2/3 | 3/3 | 2/3 |
| N7-decay | Codex | 70k | 95k | 94k | 112k | 2/3 | 1/3 | 3/3 | 1/3 |
| N8-generate | Claude Code | 69k | 106k | 106k | 71k | 3/3 | 3/3 | 3/3 | 3/3 |
| N8-generate | Codex | 69k | 95k | 96k | 112k | 3/3 | 3/3 | 3/3 | 3/3 |
| N9-batch | Claude Code | 105k | 106k | 106k | 107k | 3/3 | 3/3 | 3/3 | 3/3 |
| N9-batch | Codex | 69k | 93k | 95k | 113k | 1/3 | 0/3 | 0/3 | 1/3 |

