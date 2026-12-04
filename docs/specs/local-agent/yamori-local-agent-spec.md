# Yamori local agent

A design spec for `cowana-ai/yamori`, 30 Nov 2026 (Europe/London). **This document supersedes** `yamori-local-watcher-spec.md` and `yamori-local-llm-workflows.md`. Implement from here. Those two files stay for history. Related: `bins-map-ui-spec.md` (map, marks, tokens), `codex-structured-pseudocode.md` (GB-25 card format), `yamori-everywhere-spec.md`, `core-mcp-spec.md`. Design only. Do not start a branch or write product code from this document until Chingis asks.

**Goal.** A small on-device agent that watches the repo, keeps the bins map honest, and queues a few precise nudges for the main agent (Claude Code, Codex, Cursor). Four workflows: trust on the map, "must stay true" then tests, mutation testing, and background pseudocode drafts. The local model never invents the picture and never writes source. Yamori code persists what it returns. You approve any code change.

**Non-goals.** No hosted service. No always-on cloud model. No framework (no Hermes Agent, no Vercel AI SDK). No `save_pseudocode` from the local agent. No replacing Steer, founder notes (`add_note`), or the bins map itself. Lite mode (watcher, no model) must stay useful. The earlier "engineer habits / blast radius" checklist is not in v1 (see §12).

The picture below is also saved as `local-agent-diagram.png`. Activity states: `local-agent-activity-states.png`. A static mock of the strip: `local-agent-activity.html` (screenshot: `local-agent-activity.png`).

---

## 1. How it should feel

You work as usual. A save marks the touched bins stale at once. When the machine is free, a quiet corner of the map may say "Reading billing.ts L40–80", then "Drafting card for retry()", then go blank. A local draft appears on a function that had no card, labelled *drafted locally*. After a commit, two or three "must stay true" chips wait on the bin for you or Claude to confirm. Confirmed lines become tests Claude writes and you approve. Every few commits, a surviving mutant shows up as a ⚠ and one plain sentence. Next session, the main agent pulls the queued nudges, and you still approve any fix. If the local agent cannot finish an item, it gives up after three attempts and moves on — no error toast, no blockage.

---

## 2. Architecture

Three kinds of work, never mixed.

1. **Deterministic code.** File saves and commits (existing `fsWatcher` in `packages/core`). Diffs, the dependency graph, `analyzeSource` stale marks (cache key: path + identity + contentHash + depsHash), test runners and mutation tools, nudge dedupe and rate limits, bin marks, skip log, feedback. Most of the signal comes from here. No model.
2. **The local agent.** A tight TypeScript loop in `packages/core` (~80 lines) talking to a small on-device model. Read-only tools, called in-process from the existing `mcp.js` handlers. It returns JSON (a card, an MST list, a proposed edit, a check result, or a survivor sentence). Yamori's own code decides whether to save it. The model never writes a file and is never given `save_pseudocode`.
3. **The main agent.** Writes living notes and bins (`write_notes`, `update_bins`), refreshes notes that stayed stale, confirms or corrects MST lines, writes unit tests and tightens them, and upgrades a local draft when you ask. It pulls work through `get_nudges` / `ack_nudge`. You approve any code change.

State lives in `.yamori/yamori.db`. Runtime and models live under `~/.yamori/`, not in the VSIX. Enabled by default in trusted mapped workspaces via `yamori.watcher.enabled`. Code belongs in `packages/core` (TypeScript): extend the existing Ollama client to pass `tools`, add the loop beside it, and a `watch/` module that owns queues and gates. Do not replace `host/watcher.ts`; call it.

---

## 3. The four workflows

### 3.1 Trust on the map (stale notes)

**When.** Every save or commit, immediately.

**Deterministic.** Mark every touched bin, living note, and card stale, using the existing `analyzeSource` path. Roll the stale mark up the ancestor chain. Each bin shows a trust / freshness indicator (fresh, mixed, stale) — never colour alone: a short label or dashed treatment as in the bins spec. User pins, `pinned_text`, and founder notes are never overwritten; stamps may still update.

**Local model, when idle.** May patch 1–2 lines of a stale note or of a *local* draft card, or leave it marked stale. Never a full rewrite. A valid result is `{ "op": "patch"|"stale"|"unchanged", "replace": string|null, "with": string|null }`. A patch that cannot be applied, or that would touch pinned text, becomes `stale`.

**Main agent.** In its next session, refreshes remaining stale notes and Claude/Codex cards. Pins stay intact.

### 3.2 Must stay true, then tests

**When.** Each commit. Queue the job immediately; run the model only when the machine is free.

**Propose.** The local agent reads the diff, nearby notes, and related tests (prefilled; it may open 4–5 tools). It proposes two or three "must stay true" lines for the bins the commit touched, for example "billing still waits at most 3 retries before it fails." Each line **must** cite the exact source or test line it came from (`path` + `line`). Uncited lines are dropped. A proposal that cites a line that does not exist is dropped, not retried as a failure. If none remain, that is a valid empty result, not a failure.

**Status.** `proposed` → `confirmed` (you or Claude) → `pinned`. Proposed lines appear as pending chips on the bin. Confirmed or pinned lines are not silently rewritten.

**Tests.** A confirmed MST becomes a nudge: Claude writes a unit test that would fail if the line stopped being true; you approve the test. Once the test exists, later commits are caught by the test runner — no model. The local model only answers `yes` / `no` / `unsure` on changes the tests do not cover. `no` stops. `yes` or `unsure` becomes a nudge. A well-formed `unsure` is a valid result, not a failure.

### 3.3 Mutation testing

**When.** Every N commits (default 5, configurable), and only when the machine is idle and on AC.

**Deterministic.** Mutate only the lines the recent commits changed, plus the new MST tests. Use Stryker for JS/TS, mutmut for Python, PIT for Java, if that tool is present; skip a language that has no tool. Cap mutants per run (start at 40). Run only the related tests.

**Local model.** One plain sentence per surviving mutant, for example "nothing tests what happens when the payment retry runs out." That sentence is the nudge. A ⚠ appears on the card. Claude may tighten the test; you approve it.

### 3.4 Background drafts and context improvements

**When.** The machine is idle and on AC. Not on a timer. Rank the work and take from the top.

**Rank.** Prefer functions with no card, then thin local drafts; prefer ones that are called a lot, recently changed, in the bin you are working in, missing a WHY, or full of jargon. Never queue a Claude or Codex card for overwrite.

**New drafts.** The local agent writes a gist-level card in the GB-25 shape: a one-line PURPOSE and a few key STEPS with source line links. INPUTS / RETURNS only if obvious from the signature. WHY and full EDGE CASES are left for Claude. If a step is unclear, it writes a vague or "likely" line rather than guessing. It never invents a line link: a step without a real range is dropped or left unlinked. Every such card is labelled **drafted locally**.

**Improve local drafts.** For an existing local draft, it may propose a small suggested diff: a clearer PURPOSE that says where the function sits (from callers, the bin note, MST lines), a WHY on a surprising step, a plainer wording that keeps the line link, or an "outside context" note such as "billing assumes this returns within 3 retries." You accept or dismiss each suggestion, or Claude accepts a batch in its next session. Dismissals are stored and used to avoid the same kind of "improvement." If a proposal would change the meaning of a step, it is **flagged**, not applied, and can become a nudge.

**Claude upgrade.** You can ask Claude to improve any local draft. That rewrite upgrades the card, removes the *drafted locally* label, and sets origin to the main agent. The local agent never overwrites a Claude or Codex card.

**Stale.** If the code behind a drafted card later changes, workflow 1 marks it stale.

---

## 4. The local agent loop

No framework. A small loop in `packages/core`, next to the existing model client (`src/ai/ollama.js` today, TypeScript as core moves). Extend that client to pass `tools` into Ollama `/api/chat`, or into a llama.cpp OpenAI-compatible `/v1/chat/completions` with `--jinja` and its tool-call parser. Do not parse tool calls out of free text. If the user already runs Ollama, Hermes Agent's llama-server, or another local OpenAI-compatible endpoint, point at that server and do not start a second one.

**Shape.**

```
runLocalAgent({ task, schema, tools, maxSteps = 8, signal })
  messages = [system, user]   // user is already prefilled
  for step in 0 .. maxSteps-1
    reply = chat({ messages, tools, format: schema, signal })
    if no tool_calls: return parse(reply, schema)
    validate each call; on schema error, return a short error once
    run the handler in-process; truncate the result; append role=tool
  fail this attempt   // step cap
```

**Prefill the first turn** with the function (path, signature, a short source window), the current card if any, caller and callee signatures, and the bin note. The model should only open another file when a call is still unclear.

**Tools.** Offer only 4–5 per task, never the whole MCP set. For drafting: `read_source`, `find_symbol`, `file_info`, `get_pseudocode`, `tests_for`. For MST: the same set (the commit diff is prefilled, so `git_changes` is not required). For a yes/no/unsure check or a survivor sentence, drop down to `read_source`, `tests_for`, `get_pseudocode`, `file_info`. Call the existing `mcp.js` handlers **in process**, not through the MCP server. Validate every call against that tool's schema. On a bad call, send a short error and let the model retry that call once (this does not consume an attempt). Truncate tool results (start at 2k tokens). `save_pseudocode` and every other write tool are absent from the list and rejected if somehow named.

**System prompt.** A few hundred tokens, not a long agent preamble. Read-only. Cite real line ranges. Say "likely" if unsure. Never invent line links. Return one JSON object that matches the schema. Do not write source.

**Caps.** Max 8 steps per attempt. One agent at a time. Per-attempt timeout (start at 60 s for the loop, 15 s for the single-prompt fallback). Start the server on demand; exit it after 10 minutes with no calls. Pause when the machine is busy or on battery (start with: not on AC, or 5 s CPU over 60%, or 1-minute load over `0.6 * nproc`, or memory over a conservative cap, start at 4 GB including the model). Defer the job; do not drop it. Temperature 0.2 for drafts and MST, 0.0 for checks and survivor sentences.

### 4.1 Attempts, failure, and giving up

An **item** (one note to patch, one commit's MST, one ranked function, one batch of survivors) gets **at most 3 attempts**, then Yamori gives up. No further retries, no infinite loops, no blockage of the queue. The next item may start.

**A failure** (the attempt does not count as a result; retry if attempts remain): malformed or empty JSON, schema fail, step cap with no final object, timeout, unrecoverable tool or server error, or a patch whose `replace` text is not in the body.

**A valid result** (do not retry): `op: "stale"` or `"unchanged"`; a well-formed `yes` / `no` / `unsure`; an MST list that is empty after dropping uncited or bad citations; a thin but well-formed draft that uses "likely"; a meaning-changing edit correctly returned as a flag; a well-formed list of survivor sentences. These may be modest or empty. They are not failures.

**Give up.** After 3 failed attempts, mark the item `skipped by local agent`, write a line to the skip log, and move on. Do not queue a nudge just because the agent gave up (that is noise). The UI may show a quiet "skipped" state, then go blank.

**Fallback.** If the model has no tool-calling, use the existing `requestOllama` single-prompt path with the same prefilled context, for all 3 attempts. If the model has tools but two loop attempts have failed, the third attempt is that single-prompt fallback. The fallback also stops after 3 attempts total for the item.

### 4.2 Model

Default: **Qwen3.5-4B, Q4_K_M**, about 3.0 GB. Qwen3-4B Instruct remains available at 2.5 GB. Offer Qwen3-8B Instruct Q4_K_M on machines with more memory. Yamori reuses Ollama or llama-server when available, and can install a verified llama.cpp runtime during setup. The model is an opt-in download: show the size, verify a checksum, cache under `~/.yamori/models/`. **Lite mode:** no model. Deterministic work still runs (stale marks, trust indicators, mechanical "this file changed" / "these tests failed" marks, the MST and nudge stores once a main agent has written to them). No drafts, no MST proposals, no survivor sentences. Repo text never leaves the machine.

### 4.3 Nudges

Deterministic. Same queue as the earlier direction: `get_nudges` / `ack_nudge`, registered only when the watcher is on, descriptions ≤30 words, lean 900-token `tools/list` budget. Advisory. Deduped (open item with the same `bin_id` + normalized reason, or dismissed in the last 7 days with an unchanged hash). Caps: 3 open, 4 enqueued per hour, 8 per day. After 3 dismisses in a row with no `useful`, stop queueing `unsure` (keep `yes` and confirmed-MST test requests). A Claude Code hook and a line in `AGENTS.md` (installed by `yamori mcp install`) make the main agent pull at task start and before a commit. Nudges suggest; the main agent decides; you approve.

---

## 5. Workflows and loop

```mermaid
flowchart TB
  save[Save] --> stale[WF1 mark stale now]
  commit[Commit] --> stale
  stale --> patch[WF1 patch 1-2 lines or leave stale]
  commit --> mst[WF2 propose MST]
  nCommits[Every N commits if idle and on AC] --> mut[WF3 mutate changed lines and MST tests]
  mut --> sentence[One sentence per surviving mutant]
  idle[Idle and on AC] --> draft[WF4 draft or improve a local card]
  patch --> prefill
  mst --> prefill
  sentence --> prefill
  draft --> prefill
  subgraph agentLoop [Local agent: at most 3 attempts]
    prefill[Prefill function, card, callers, bin note] --> chat[Chat with 4-5 in-process tools]
    chat -->|tool call| tool[Run mcp.js handler, truncate]
    tool --> chat
    chat -->|valid JSON| persist[Yamori code persists]
    chat -->|failure, tries left| chat
    chat -->|3 failures| skip[Skip silently, next item]
    chat -->|no tool calling| fallback[Single-prompt fallback]
    fallback -->|3 failures| skip
  end
  persist --> mapUi[Map: trust, chips, drafts, warnings]
  persist --> queue[Nudge queue]
  mapUi --> confirm[You or Claude confirm MST]
  confirm --> testNudge[Nudge: Claude writes a unit test]
  testNudge --> you1[You approve the test]
  queue --> main[Claude, Codex, or Cursor]
  main --> you2[You approve any code change]
```

---

## 6. Activity UI

A calm, live view of what the local agent is doing, in the same visual language as the bins map: whitespace, large type, no dotted grid, not a chat log, not "AI slop." It never steals focus, never opens a modal, and never interrupts typing or a main-agent session. When nothing is running, it is **completely quiet** — no idle spinner, no breathing logo, no placeholder line. Behind `yamori.watcher.showActivity` (default on, but only appears when the watcher itself is on).

**Surfaces.**

- A small status in the VS Code status bar and in the map corner. Words only: *Thinking*, *Reading*, *Drafting*, *Checking*, *Giving up*. Hidden when quiet.
- On the bin and card the agent is working on: a subtle pulse (opacity 1.0 → 0.72 → 1.0 over 1600 ms, no scale bounce) plus a static "working" marker so it is not colour-only. The marker leaves when the item is done or skipped.
- A slim activity strip that slides in along the bottom of the map (or under the breadcrumb) only while work is in progress. One current line in plain words, a short list of recent steps, and queue progress on the right, for example "3 of 12."
- MST proposals appear as pending chips on the bin, waiting for confirm. Mutation survivors appear as ⚠ on the card, with the one sentence in the card or chip, not in a toast.

**The live line** is a plain sentence as the step happens, for example: "Reading billing.ts L40–80", "Checking who calls retry()", "Drafting card for retry()", "Proposed: billing waits at most 3 retries", "Try 2 of 3", "Skipped drafting retry()". New lines fade and slide up 6 px over **200 ms** (ease-out `t * (2 - t)`, same family as the map). Keep the last 3 steps visible; older ones collapse under "earlier steps." The strip itself eases in and out over **280 ms**. After a successful item, hold **800 ms**, then fade to quiet. After a give-up, the three-attempt indicator resolves to a quiet *skipped* word, holds **1500 ms**, then fades. No error red on the map.

**Attempt indicator.** Three small ticks, filled as attempts start. They are not a progress bar for tokens. On success they leave with the strip. On give-up they become the single word *skipped*.

**States and timing.**

```mermaid
stateDiagram-v2
  [*] --> Quiet
  Quiet --> Thinking: item starts
  Thinking --> Reading: tool call
  Reading --> Thinking: tool result
  Thinking --> Drafting: writing the JSON
  Drafting --> Done: valid result
  Thinking --> Retrying: failure, attempts remain
  Reading --> Retrying: timeout or tool error
  Retrying --> Thinking: next attempt
  Retrying --> Skipped: third failure
  Done --> Quiet: hold 800 ms
  Skipped --> Quiet: hold 1500 ms
```

`prefers-reduced-motion` (and the VS Code reduced-motion setting): no pulse, no slide, no fade. Jump to the current line and the static "working" / *skipped* marker. Do not animate the map camera for this feature.

A sketch of the strip, only visible while working:

```
  [ billing • retry()  working ]     3 of 12

  Reading billing.ts L40–80
  Checking who calls retry()
  Drafting card for retry()          try 2 of 3
```

When quiet, that whole region is gone. Activity is ephemeral: do not persist the step list. The skip log is the durable record.

---

## 7. Settings

All under `yamori.watcher.*`.

| Setting | Default | Meaning |
|---|---|---|
| `yamori.watcher.enabled` | `true` | Master switch for trusted mapped workspaces. |
| `yamori.watcher.showActivity` | `true` | Activity strip, pulses, status words. Harmless if the watcher is off. |
| `yamori.watcher.model` | `qwen3.5-4b` | `qwen3.5-4b`, `qwen3-4b`, `qwen3-8b`, or a BYO local model name. |
| `yamori.watcher.endpoint` | `auto` | `auto` (Ollama, then llama-server, then a bundled llama.cpp), or a local OpenAI-compatible URL. |
| `yamori.watcher.mutationN` | `5` | Run workflow 3 every N commits. |
| `yamori.watcher.mutantCap` | `40` | Max mutants per run. |
| `yamori.watcher.maxSteps` | `8` | Tool steps per attempt. |

Lite mode is not a separate setting: it is "watcher on, no model installed." There is no setting that sends repo text to a remote API.

---

## 8. Data, stored locally

All in `.yamori/yamori.db` unless noted. Nothing is committed by default.

- **Living notes and stale flags**, as today, plus a trust roll-up per bin.
- **Cards**, in the existing cache. Origin is `local-draft` or `claude` / `codex`. Local drafts carry the label. A Claude upgrade changes origin and drops the label.
- **MST store.** Text, `bin_id`, citation (`path`, `line`), status (`proposed` / `confirmed` / `pinned`), the commit that produced it, and a link to the test once one exists.
- **Nudge queue.** Same shape as before: id, title, `bin_id`, reason, excerpt, status, timestamps, ack (`useful` / `dismissed` / `acknowledged`).
- **Skip log.** Item kind, target, attempt count, last error class, time. For debugging, not for the map.
- **Feedback.** Dismissed card-edit kinds; nudge useful/dismiss counts. Used only to quiet repeats.
- **Suggested diffs** for local-draft improvements, until accepted or dismissed.

---

## 9. Privacy

By default, source, diffs, notes, cards, MST lines, and findings never leave the machine. The model and the server run on device. No telemetry of repo text. Reuse of a local Ollama or llama-server is still on device. A remote endpoint is out of v1. Checksums for the opt-in model download are the only required network use, and only after the user agrees to the size.

---

## 10. Constraints

- Behind `yamori.watcher`, default **off**. No publish, no merge to `main`, no version bump from this work.
- The 900-token `tools/list` budget still holds. New MCP tools are registered only when the watcher is on.
- Never overwrite founder notes, vault constraints, user pins, or a Claude/Codex card.
- The local model does not write source, tests, or bins. It may draft labelled cards and propose MST lines.
- One commit per milestone, tests green after each. Keep private evaluation results out of commits.

---

## 11. Milestones

Small steps. Stop if an acceptance check fails.

**W1. Runtime, model, lite.** Detect Ollama / llama-server / a bundled llama.cpp. Opt-in model download with size shown and checksum verified. Lite mode does no network and starts no model. Busy and battery gates exist in code, even if the values are conservative. **Accept:** a clean setup leaves only the small runtime on disk until the user agrees; a bad checksum aborts; lite never starts a model process; a busy-or-battery fixture does not start the server.

**W2. Agent loop, three-attempt give-up, activity UI.** The loop in `packages/core`, tools in-process, schema validation, result truncation, step cap, concurrency 1. Three attempts then skip. Fallback to `requestOllama` as in §4.1. Activity strip, status words, pulse, reduced motion, quiet when idle. **Accept:** a fixture function yields a valid JSON card or a skip after three scripted failures, never a fourth call; a model without tools takes the single-prompt path; `save_pseudocode` cannot be invoked; with `showActivity` on, a run shows "Reading…" then goes quiet; with reduced motion, no pulse; with the watcher off, no status and no server.

**W3. Workflow 1.** Deterministic stale marks on save and commit, trust indicator on bins, 1–2 line local patch or leave stale, pins and founder notes untouched. **Accept:** changing one file marks that file's bin and ancestors stale, not a sibling job; a pinned sentence is still present after a patch attempt; lite mode marks stale and starts no model; last-changed stamps update.

**W4. Workflow 4, drafts.** Ranking, gist-level local drafts with the label, no overwrite of Claude/Codex cards, suggested diffs on local drafts, flags for meaning-changing edits, dismissals recorded, Claude upgrade removes the label. Stale from W3 applies to new drafts. **Accept:** a function with no card gets a labelled draft with real line links (or is skipped); a fixture Claude card is unchanged; a meaning-changing proposal is flagged, not applied; asking Claude to improve (stub) flips origin and drops the label.

**W5. Workflow 2, MST.** On commit, 2–3 proposed lines with citations; uncited dropped; chips on the bin; confirm by user or a stub Claude path pins the line. **Accept:** a fixture commit produces only cited lines; a fabricated citation is dropped; confirm moves the chip to confirmed; lite mode does not invent MST lines.

**W6. Workflow 2, tests via a Claude nudge.** Confirming an MST enqueues a test-writing nudge; `get_nudges` returns it; Claude writes the test; you approve; later the test runner, not the model, catches a break. Yes/no/unsure only for untested changes. **Accept:** MCP contract tests still pass, including the 900-token budget, watcher on and off; a confirmed MST becomes one nudge, not two; a failing fixture test surfaces without a model call; ack clears the mark.

**W7. Workflow 3, mutation.** Every N commits, idle and on AC, mutate changed lines and new MST tests, language tool if present, cap enforced. One sentence per survivor, ⚠ on the card, nudge to tighten the test. **Accept:** a survivor in the fixture yields one sentence and one nudge; a language with no tool is skipped; a busy-or-battery fixture does not start mutants; N=5 is honoured.

Do not ship any of this as default-on.

---

## 12. Not in v1

The earlier fourth idea — a background "careful engineer" checklist of blast radius, new dependencies that do not belong, "have we broken this before," and "too stale to decide" — is deferred. It needs a trusted map, some confirmed MST tests, and a "broke before" history this work does not yet have. Do not sneak it into W3–W7.

Also not in v1: Hermes Agent as the runner, a remote/API model, from-scratch living notes by the local model, overwriting Claude cards, the local model writing tests, starting a main-agent session automatically, or restyling `packages/web` beyond the activity surfaces in §6.

---

## 13. Open questions

1. Busy and battery detection on macOS, Linux, and Windows that is rarely wrong.
2. Windows runtime: a signed llama.cpp binary, or ask Windows users to install Ollama and stay BYO / lite until that is solid?
3. Do drafts or MST lines ever get committed (for example under `.yamori/`), or do they stay in the local db? The db is the safer default, because they churn.
4. If `write_notes`, `update_bins`, `get_nudges`, and `ack_nudge` threaten the 900-token `tools/list` budget, fold bins into `write_notes` or ack into `get_nudges`. Prefer four short tools if they fit.
5. Qwen3-4B tool-calling quality on this exact loop. If the 4B fails the W2 fixture often, switch the default to 8B on machines that can hold it, and keep 4B for lite-RAM hosts with the single-prompt fallback.

---

## 14. References

- This folder: `bins-map-ui-spec.md`, `codex-structured-pseudocode.md`, `yamori-everywhere-spec.md`, `core-mcp-spec.md`, `yamori-local-watcher-spec.md` and `yamori-local-llm-workflows.md` (superseded)
- Existing code (0.26.17 source under `local-build/src-extracted/src/`): `ai/ollama.js` (`requestOllama`, `/api/chat` with JSON `format`, no tools yet), `ai/engine.js` (`requestStructured`), `project/mcp.js` (in-process handlers listed in §4)
- Later, not now: `packages/core/src/watch/`, `packages/core/src/ai/`, `packages/core/src/mcp/tools/`
