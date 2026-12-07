# Yamori bins map UI

For Claude Code, in the Yamori monorepo (`cowana-ai/yamori`). Grounded in the checkout at `/workspace/ycore`, branch `core/c1-c9` (head `6f1739c`), 30 Nov 2026 (Europe/London). Related: `map-ui-spec.md`, `map-canvas-followup-spec.md`, `yamori-everywhere-spec.md` (this folder). Work on a branch from `core/agent-opt` if it exists, otherwise from `core/c1-c9`.

This replaces the Your System canvas, behind a flag. Today the client lives in `packages/vscode/src/views/` (`map-view.js`, `map-scene.js`, `canvas.js`, `inside-view.js`, wired from `stages.js` / `panels/project-map.js`). It will move to a shared `packages/web` bundle per `yamori-everywhere-spec.md`. Build the bins view as a self-contained module with the existing `map/*` messages, so that move is mechanical.

Visual target: `bins-mockups/01-system.png`, `02-job.png`, `03-decision.png`, `04-dragged.png` (source mockup: `/workspace/yamori-mockup/index.html`). §7 below is the token system those shots follow. Do not implement the Nov 29 grid-and-side-panel mockups in `map-mockups/` as this UI.

---

## 1. Concept

Three roles, never mixed:

- **The user is the policy.** They choose what the system should mean, what is acceptable, and what happens next: approve, reject, steer, pin, rename, write a note. The map does not run the agent for them.
- **The agent takes actions.** It edits code, proposes a change, refreshes a stage. That work arrives through MCP, Steer, or the user's own edits. The map never calls a model to navigate or to paint a layer.
- **The UI shows state.** Structure, "you are here", stale, pending, and the decision waiting in the bin that was touched. It is a shared picture of the project, not a chat and not a second IDE.

The picture is a nest of **bins**. A bin is one thing at one level (a job, a stage, a step, a file, or a group of those). You zoom into a bin to see its children. You zoom out to see it among its siblings. Change marks and pending counts roll up the nest. When a decision is needed, it is taken in the bin that was touched, not in a separate review mode.

---

## 2. Level model

Five levels, always in this order: **system → job → stage → step → file**.

"Job" is the user-facing word for what the code already calls a **part** / **workflow**. Do not rename tables, APIs, or `map/*` fields. In payloads and IDs it stays `part` / `workflowId`. In the UI, chrome, and this spec it is a job.

| Level | One bin is | Existing data | Existing payload |
|---|---|---|---|
| System | The project | `system.systemView` (`packages/core/src/stages/system.ts`) | `partsPayload` (`map-api.ts`) |
| Job | One part / workflow | `generate.workflowView` (`generate.ts`) | `systemPayload.parts` + that part's `stages` |
| Stage | One stage of a job | `db.stages`, `stageView` | `systemPayload.stages`, then `stagePayload` / `stepsPayload` |
| Step | One step (function, method, class, model) | `db.steps`, `steps.what` | `stagePayload.steps`, `stepsPayload` |
| File | The file that step lives in | `step.file` + `fileDetail().pseudocode` / `pseudocodeFor` | `map/step` (`stepPayload`) |

A single-job project still has a system level, but landing zooms straight into that job (breadcrumb shows System › that job). Shared-code boxes from `partsPayload.shared` are muted bins on the system level, not jobs and not a sixth level. Clicking one lists the jobs that use it.

Stable bin ids (reuse the follow-up spec's scheme):

- `job:<workflowId>`
- `stage:<stageId>`
- `step:<file>#<symbol>` (add `#<line_start>` if two steps share a symbol)
- `file:<path>`
- `group:<level>:<key>` for a group bin (see §3)

Location is a path: `{ part?, stage?, step?, file?, group? }`. `map/open` already takes the first three; add `file` and `group` when needed. MCP `focus` and `show.json` keep using part / stage / step; file is optional.

---

## 3. Bin limits and grouping

Generation already aims for 3–7 stages per job and ≤14 steps per stage (`LIMITS` in `generate.ts`: `minStages` 3, `maxStages` 7, `stepsPerStage` 14). Grouping is the safety net when a real map is larger (many jobs, merged stages, older data).

Hard caps — if a level has more children than this, some of them must live inside group bins. Soft caps — prefer grouping once you pass this, even if you are under the hard cap, so a level stays readable at a glance.

| Level | Children of | Soft cap | Hard cap |
|---|---|---|---|
| System | Jobs (+ shared-code bins, not counted in the cap) | 9 | 12 |
| Job | Stages | 9 | 12 |
| Stage | Top-level steps (`depth === 0` or no parent) | 12 | 16 |
| Step | Sub-steps, or files if the step has no sub-steps | 8 | 12 |
| File | — | 1 | 1 |

The file level is the document, not a peer grid. Its "children" are pseudocode blocks, rendered inside the bin, not as sibling bins. If a step has sub-steps, those are the bins inside the step; the file is the next zoom after a leaf step (or a file chip on the step).

**Grouping** is a pure function, unit-tested, no I/O. `groupBins(items, { soft, hard, level }) → { visible: (item|group)[], groups: group[] }`.

1. If `items.length ≤ soft`, return them in existing order (job: `workflow` list; stage: `position`; step: `position` / depth).
2. Otherwise keep a reserved set as first-class bins, then pack the rest into one or more groups so `visible.length ≤ hard` (and, when possible, `≤ soft`). Reserved, in this order, until the cap is nearly full: pending changes, "you are here", pinned, stale, then the earliest in flow order. Never hide the only pending or "here" item inside a group.
3. Affinity for a group, first match: same file or folder (steps), adjacent in flow order ("Stages 8–11", "4 more steps"), shared outgoing link, else "N more jobs/stages/steps".
4. A group bin shows a name, a count, and rolled-up badges (pending, stale, here). It has no gist of its own.
5. Zooming into a group opens a temporary view of only its members, still at the same level. Breadcrumb gets the group name. Zooming out leaves the group. A group is not a new data type and is not written to the database.
6. Groups recompute when `rev` changes. Ids must be stable for a given `rev` and membership so "here" and pending marks do not jump.

Do not invent a new clustering model or call a model to label groups.

---

## 4. Zoom, navigation, animation

One canvas. Reuse `createCanvas` in `packages/vscode/src/views/canvas.js` (pan, wheel/pinch zoom, `fit`, `centre`, `reveal`, retained-mode world transform, `onView` once a frame). Raise `maxZoom` if a file-level document needs it; keep `minZoom` at 0.15.

**Layout** (world coordinates, not a treemap that throws away order):

- System: packed grid of job bins, size by a simple weight (stage or file count, min size so a label fits). `partsPayload.links` / `codeLinks` are light edges, on demand for the selected job, same idea as map-ui-spec §6.
- Job: existing `gridLayout` (at most 3 columns for ≤9 stages). Flow arrows between stage bins. Size may grow slightly with step count; x stays stable when a stage opens, as in the follow-up spec.
- Stage: top-level steps in position order, one column if they fit, wrapping if not. Sub-steps stay inside their parent when that parent is open.
- File: the focused bin becomes a scrollable document (pseudocode sections from `map/step`). In the VS Code transport, a file chip or a section click sends `jump` with `preserveFocus`.

Every bin shares the same chrome: left colour stripe, title, one-line gist (or count for a group), meta (counts, file chip), badges. At low on-screen size, drop the gist, then the meta, then the title (a coloured bar + a floating label at 13 px screen size). Never let text draw below 11 px; switch content instead of shrinking type.

**Interactions**

- Click a bin: enter it. The camera animates so that bin fills the viewport (padding 32 px, same as `fit`). Then its children are the interactive bins.
- Click empty space, Back, `Esc`, or `Alt+←`: zoom out one level. Focus returns to the bin you came from.
- Breadcrumb (System › job › stage › step › file) jumps to that ancestor, animated.
- Wheel / pinch zooms the camera, anchored at the pointer. Crossing a size threshold enters the bin under the pointer, with hysteresis so a pinch does not flicker (enter when `k` reaches ~82% of that bin's fit; leave the current level when `k` falls below ~72% of its fit). Click is still the precise "enter this bin".
- Hover on a current-level bin is visible (border and a slight fill). The file-level diff is scrollable inside the bin; wheel over the diff scrolls the diff, not the canvas.
- Double-click a leaf step, or click its file chip: enter the file level and peek the source in the editor (`jump`, `preserveFocus`).
- Search stays in the toolbar and uses `map/search`. A hit badges its ancestor bins. `Enter` zooms to the hit; `Shift+Enter` goes to the previous one.

**Drag, pan, and layout persistence**

Every bin at every level is draggable (jobs, stages, steps, and the file sheet by its header). Pointer events cover mouse and touch. Reuse the `createCanvas` 4 px threshold: movement under 4 px screen-pixels is a click (enter the bin); 4 px or more is a drag (do not enter). The dragged bin follows the pointer smoothly. Children move with their parent. Siblings soft-snap: as the dragged bin's centre approaches another slot, that sibling eases into the vacated home; on drop, the dragged bin snaps to the slot, or stays at a free position if it was dropped far from every slot. Dragging never changes which job, stage, or file a step belongs to (same rule as the follow-up spec).

Flow connectors at the job and stage levels (stage-to-stage and step-to-step) are redrawn every frame of a drag so they follow the bins live.

Empty-space drag pans the canvas. A click on empty space (no 4 px move) still zooms out one level.

Positions are remembered per level: in the product, webview state plus `meta('map_bins_layout:<part>')` (or the existing layout message); in the mockup, `localStorage`. A **Reset layout** control (toolbar, and the existing `yamori.map.resetLayout` command) clears saved positions and restores the default grid for the current project, without leaving the current level. Do not put Reset layout on the old full-screen diagram; it belongs to this canvas.

`yamori.map.followEditor` (already default on): highlight the ancestor bins of the active editor line (`map/here`). The camera must not jump to another job or stage by itself. If that bin is already in view, `reveal` it.

Landing: last location stored in webview state and `meta('map_bins:<part>')` if you already have a part; otherwise the sole job, or the system grid if there are two or more jobs.

**Animation.** Level enter/exit and breadcrumb jumps: **280 ms**, ease-out (`t * (2 - t)` already in `createCanvas.setView`). Small recenters (`reveal`, "here"): keep the canvas default **200 ms**. The entered bin keeps its screen position (anchor) while the camera moves; children fade/scale in during the second half. `prefers-reduced-motion: reduce`: jump, no fade, no glow. Cancel an in-flight animation on a new gesture (already how `setView` works).

No AI on any of this. Missing pseudocode is a "Describe" button, not a silent call.

---

## 5. Change highlighting through levels

A change, a stale stage, or a "will change" Steer preview marks the **file** (or step, if that is the finest we know) and **every ancestor bin** up to system.

- Pending (undecided change): the strongest mark. Badge is a count, rolled up (`3` on a job means three pending changes under it, not three stages). Use the changed colour role (§7).
- Approved since last review / recently applied: a lighter "changed" mark until the next review, same roll-up.
- Stale ("Needs update"): dashed border + label, as today. Rolls up as a stale count.
- Steer preview: dashed "will change" outline on the bins the preview would touch. Never writes files.
- "You are here": focus-border mark and a "here" badge. It can sit on the same bin as a change mark; both must remain visible (badge text, not colour alone).

Toggle "What changed" in the toolbar: bins with no pending/recent change dim (opacity 0.4, or a hatch in high contrast — never below 50% opacity there). The nest stays, you do not switch to a different page. Counts come from `map/changes` and the `pending` fields already on `systemPayload` / `stagePayload`. After a write, `map/invalidate` + `rev` is enough; do not refetch the world.

When a change lands (`change-added` event, or the next `map/invalidate`), flash the ancestor chain once (~400 ms, skipped under reduced motion) and announce "N changes in <bin name>" in the live region.

---

## 6. Decisions in the touched bin

Pending changes are decided **inside the bin they belong to**, not in a review bar and not in a map-wide Changes mode that replaces the canvas.

- The nearest owning bin is the stage when the change has a `stageId` (it does: `Change.stageId` in `packages/core/src/types.ts`). If the change names steps/files, those bins also carry the mark; the approve/reject form lives on the stage bin once you have entered it, and as a compact "N pending — review" affordance on every ancestor.
- Entering a stage (or job, if you choose to review there) with pending items expands a decision sheet **inside that bin**: summary, the first diffs (`map/changes` already lazy-loads `before`/`after` for the first three; fetch the rest on expand), why field, Approve, Reject. Several changes in the same bin are a list. "Approve all" / "Reject all" applies to **the current bin's pending set**, not the whole project, unless the current bin is the system (or the only job).
- Wire to existing `decide` and `decideAll`. `decideAll` must accept a scope (`part`, and `stage` when you are in a stage). Do not decide items outside the current bin.
- The last decision in a bin clears its badge, announces the result, and writes the Changes note for approved items the way M6 already does (`review.decide`, `markReviewed`). The last decision in the project may mark the job reviewed, as today.
- Rejected items drop the pending mark and are not "changed" for the highlight toggle.

Do not put Steer compose in the first milestones beyond showing "will change" outlines and keeping the current `steerPreview` / `steerApply` / `steerUndo` messages. Steer stays disabled when the workspace is untrusted, and only on the VS Code transport (`yamori-everywhere-spec.md`).

---

## 7. Visual system

Follow VS Code. No new palette of raw hex in the product UI. Mock chrome (window frames in screenshots) may use the familiar dark editor greys; the map itself uses tokens.

**Type**

| Role | Size | Weight | Font |
|---|---|---|---|
| Eyebrow / badge | 10.5 px | 600 | UI, uppercase + 0.08 em for eyebrows only |
| Meta, file chip, legend | 11 px | 500 / 400 | File chips: `--vscode-editor-font-family` |
| Body, gist, search, buttons | 12.5 px | 400 / 650 (buttons) | `--vscode-font-family` |
| Bin title | 14.5 px (13 px when compact) | 650 | UI |
| Focused heading (entered bin, file doc) | 17 px | 700 | UI |
| Pseudocode | 12.5 / 19.5 | 400 | `--vscode-editor-font-family` |

Body size follows `--vscode-font-size` when the host sets it; the steps above are the 13 px default. Minimum screen text: 11 px. Line length in a file bin: ~72–80 ch.

**Spacing** (px): 4, 8, 12, 16, 24. Bin padding 11×13 (9×10 compact). Grid gap 16–24 at system/job, 8–12 at step. Border radius 3. Border 1 px (2 px in high contrast). Left stripe 4 px (`--st-c0`…`--st-c6` by stage index, already in `STAGES_STYLE`).

**Colour roles** — same mapping as `map-ui-spec.md` §12, via `--st-*` and `--read-*` (`stages.js` `STAGES_STYLE`, `reader.js`):

| Role | Token |
|---|---|
| Page / canvas | `--vscode-editor-background` (`--read-page`) |
| Bin surface | `--vscode-editorWidget-background` |
| Ink / muted | `--vscode-editor-foreground` and the muted mix already in `--read-muted` |
| Border | `--vscode-panel-border` |
| Here / selection / focus ring | `--vscode-focusBorder` |
| Input edge / link | `--vscode-textLink-foreground` |
| Output edge | `--vscode-editorWarning-foreground` |
| Changed / pending | `--vscode-gitDecoration-modifiedResourceForeground`, fallback `--st-add` |
| Stale / warning | `--st-warn` |
| Danger (reject, missing) | `--st-del` or `--vscode-errorForeground` |
| Additions in a diff | `--st-add` |
| On-accent button | ink on `--vscode-button-background` if present, else light ink on the focus colour |

**Themes.** Default: host theme, including light. Paper: keep `data-palette="paper"` overrides already on `#stages-view` (`--st-add` / `--st-del` / `--st-warn`). High contrast (`body.vscode-high-contrast`): 2 px solid borders, no glow, no opacity below 50% (dimming is a hatch or pattern), no hue-only state. "Paper" and high contrast must be screenshot in the last UI milestone.

Never communicate state by colour alone: stale is dashed and labelled, changed has a count or "changed", here has a "here" badge, in/out edges also differ by arrow direction and legend wording.

---

## 8. Accessibility and keyboard

- Canvas: `tabindex="0"`, `role="application"`, `aria-roledescription="zoomable map"`, label "Map of <job or system>, <level>".
- Bins are `role="list"` / `role="listitem"` (or a group of buttons) with labels like "Stage 7 of 9, Send invoices, 22 steps, you are here, 2 pending". Group bins include the count and why they were grouped. Edges are `aria-hidden`; the accessible form of I/O is the text in the bin and the legend.
- Live region (`role="status"`): level changes ("Showing stages of Training"), search counts, "3 changes in Send invoices", decision results, "Map updated".
- Visible focus: `outline: 1px solid var(--vscode-focusBorder)`. Focus returns to the opener on zoom-out.
- Culled off-screen bins leave the tab order. Keep a **List view** toggle (`L`) as a nested list (jobs → stages → steps) so every node stays reachable without the canvas, same idea as the follow-up spec.
- `prefers-reduced-motion` as in §4.

| Key | Action |
|---|---|
| `Enter` / `Space` | Enter the focused bin |
| `Esc` / `Alt+←` | Zoom out one level |
| `+` / `=` / `-` | Zoom camera |
| `0` | Fit the current level |
| Arrow keys | Move focus between sibling bins (reading order). With the canvas itself focused and no bin selected, pan 80 px (320 px with Shift), as in `canvas.js` |
| `Home` / `End` | First / last sibling |
| `Enter` in search | Go to the hit (Shift: previous) |
| `L` | List view |

Everything in §4–6 is reachable without a pointer. Do not require drag to review or decide.

---

## 9. Performance

Reference: 12 jobs, 9 stages per job, 155 steps per job, 500-file repo, M1-class machine. No model calls caused by navigation (budget: 0).

| Action | Budget |
|---|---|
| Panel open → current level painted | ≤ 150 ms after `ready` (SQLite only) |
| Enter a job or stage → children painted | ≤ 80 ms once the payload is cached |
| Enter a step/file with cached pseudocode | ≤ 120 ms (KaTeX may wait; do not block the bin chrome) |
| Cursor move → "here" update | ≤ 30 ms after the existing 200 ms debounce; class/badge patch only |
| Level animation script time | ≤ 8 ms / frame; no `render()` of the page on wheel/pan |
| Search keystroke | ≤ 60 ms after 120 ms debounce |
| Mounted bin DOM (foreignObjects or HTML) | ≤ 120; cull with one screen of margin, recull 80 ms after pan/zoom idle and on every level change |
| First paint of a 12-job system level | ≤ 150 ms, ≤ 300 DOM nodes |
| Webview memory, normal use | ≤ 60 MB |

Prefetch the next level when idle (`map/steps` after `map/system`, as today). Cache by `(kind, key, rev)`. Drop stale `req`. Wheel and pan only set the world transform.

---

## 10. Architecture

**Now**, in the extension views:

- New module `packages/vscode/src/views/bins-view.js` (plus a small `bins-group.js` for the pure grouping function if you want it tested without the DOM). `createBinsView(env)` next to `createLayeredView`.
- Reuse `createCanvas`, `gridLayout`, `pathOf`, `diffBlock` / `lineDiff`, and the `map/*` client already used by the layered view.
- Hook from `stages.js` / `mountStages` and `panels/project-map.js`: if `yamori.map.bins` is on, mount the bins view; otherwise keep today's layered map (`yamori.map.layered`, default on).
- Controller (`packages/core/src/stages/controller.ts`): read `setting('map.bins', false)`. The `map/*` protocol in `map-ui-spec.md` §10 stays the source of truth. Add `file` / `group` to `map/open` if missing. Scope `decideAll` with `stage` when provided. Do not add a parallel API and do not put grouping on the server.

**Next**, `packages/web` per `yamori-everywhere-spec.md` E1: this module moves with `map-view.js` and `canvas.js`. Same message names, three transports (VS Code `postMessage`, MCP Apps, `yamori serve`). File jumps and Steer stay on the VS Code transport. Do not block this work on `packages/web` existing; do not invent a second map implementation there later.

Theming in a non-VS Code host maps the same roles (§7) onto MCP Apps host variables or the `--st-*` / `--read-*` fallbacks.

---

## 11. What the flagged path removes

When `yamori.map.bins` is on, the bins canvas is the map. Do not also show:

- `partFlowView` as the default or as "Expand all" in another world
- The static System-layer DOM grid that cannot pan (`map-view.js` `grid()`), and the layered side panel as the way to go deeper (Stage / Step / Changes / Steer panels). Structure is read in the bins. Notes and a long diff live in the focused bin. A slim overlay for Steer compose may stay later; not a permanent 40% side column
- `pathView`, `filesGraph`, `fileCard` as layers (file chips and the file-level bin replace them; keep "where this file is used" as a popover on a chip if it already exists)
- `reviewBar` / `reviewPanel` and the map-wide Changes page
- Full-screen / hide-graph toggles. Keep **Reset layout** as a toolbar control that restores default bin positions (§4).
- "Expand all" as a jump into the old diagram

When the flag is off, **do not touch** the current Your System behaviour (0.28 / layered map). Do not delete `map-view.js` or `partFlowView` in this work.

---

## 12. Milestones

Small PRs. One commit per milestone. Full test suite after each. The current map stays the default. Stop if a milestone's acceptance check fails.

**B1. Flag and empty camera.** Register `yamori.map.bins` (boolean, default `false`, description: "Your System as zoomable bins: system, job, stage, step, file. Off: the current layered map."). When it is on, mount an empty `createCanvas` in the panel, fit, pan/zoom, and show the breadcrumb shell ("System"). When it is off, behaviour is unchanged. **Accept:** setting appears in the contribution; tests for both values; existing map / stages tests pass; no model calls; no `package.json` version bump.

**B2. Grouping and the system + job levels.** Pure `groupBins` tests (under cap, at cap, overflow, reserved pending/here, stable ids, adjacent-stage labels). Paint system (jobs from `partsPayload` / `systemPayload.parts`) and job (stages from `systemPayload`). Landing rule in §2. Keyboard focus between bins, list-view stub may wait until B7. **Accept:** a 3-job fixture lands on the system grid; a 1-job fixture lands inside the job; a 15-job fixture shows ≤12 bins including groups; zooming into a group then out restores membership; fixtures do not call a model.

**B3. Stage and step levels, zoom animation, breadcrumbs, drag.** Enter/exit a stage and a step; children from `map/stage` / `map/steps`; 280 ms animation (instant under reduced motion); breadcrumb jumps; hysteresis on wheel. Drag every current-level bin (4 px click/drag split, soft snap, children follow, connectors follow live). Pan by dragging empty space. Persist positions; Reset layout restores the grid. **Accept:** click and `Enter` enter one level; a drag of ≥4 px does not enter, and the bin's position is saved and still there after a reload; a click of <4 px still enters; `Esc` / `Alt+←` return focus to the same bin; Reset layout returns bins to the default grid; a timing test that wheel/pan does not call page `render()`; reduced-motion test jumps; 155-step fixture enters a stage in ≤80 ms with a warm cache.

**B4. File level.** `map/step` inside the file bin; section click / chip sends `jump` with `preserveFocus` on the VS Code transport; missing cache shows Describe, not a silent generate. **Accept:** opening a cached step shows pseudocode in the bin; jump reveals the line without stealing focus; no provider call when the cache exists; a missing cache is an explicit button (test).

**B5. Change highlighting.** Roll-up marks and counts; What changed dim toggle; invalidate/rev refresh; flash + live region on new changes. **Accept:** a simulated `addChange` on two stages of one job lights those steps/stages, the job, and the system, and no other job; the count on the job is 2; high-contrast path does not dim below 50%; follow-editor "here" still works and does not steal the camera.

**B6. Decisions in the touched bin.** Decision sheet in the stage (and scoped approve-all on the job/system); `decide` / `decideAll` with scope; Approve, Reject, and Ask why; badge and glow clear up the ancestor chain; Changes note / `markReviewed` as today. **Accept:** approving one of two pending items in a stage leaves the other; approve-all in a stage does not decide another stage's item (test); after Approve, the stage, job, and system pending counts and glow are gone (test); the last decision in the fixture updates `changes.status` / `why` / `decided_at`; no review bar is visible on the flagged path.

**B7. Visual system, a11y, performance.** Tokens, type, spacing, light / dark / paper / high-contrast screenshots in the PR; axe has no serious issues; list view (`L`); perf budgets in §9 against the fixture, including the mounted-node cap and "no `render()` on pan". **Accept:** those screenshots; a perf test in the map/bins test file; keyboard-only path through enter, decide, and zoom out (test or scripted).

Do not ship B7 as "default on". Do not publish, merge to `main`, or bump the version.

---

## 13. Constraints

- Behind `yamori.map.bins`, default **off**. The shipped Your System map stays the layered view until a later, explicit decision.
  - Decided 2026-12-06: on by default, so VS Code shows the same map as the browser map. Off still gives the layered view.
- **No publish**, no Marketplace / npm / Open VSX release from this work.
- **No `main`.** Branch off `core/agent-opt` or `core/c1-c9`. Do not merge.
- **No version bump** in any `package.json`.
- No new model calls, no new MCP tool, no schema migration unless `decideAll` scoping truly cannot be done in the controller (it can).
- Do not rewrite the map in React. Do not start `packages/web` here; leave that to `yamori-everywhere-spec.md`.
- Lean MCP text answers and the 900-token `tools/list` budget are untouched.
- One commit per milestone, `npm test` green after each.

---

## 14. Open questions

1. Should a multi-job project land on the system grid, or on the last opened job? This spec lands on the system grid when there are two or more jobs; easy to flip.
2. Steer compose in a later pass: a sheet in the focused job/stage bin, or keep a slim overlay? Not B1–B7.
3. Trace and selected-stage I/O edges: reuse `map/edges` and `map/trace` after B7, as highlights across bins, not as a reason to bring back the side panel.

---

## 15. References

- This folder: `map-ui-spec.md` (§10 messages, §12 tokens), `map-canvas-followup-spec.md` (`createCanvas`, hysteresis, culling), `yamori-everywhere-spec.md` (`packages/web`, transports)
- Code: `packages/core/src/stages/map-api.ts`, `generate.ts` (`LIMITS`, `workflowView`, `stageView`), `system.ts` (`systemView`), `review.ts`, `controller.ts`; `packages/vscode/src/views/map-view.js`, `canvas.js`, `panels/project-map.js`; `packages/core/src/types.ts` (`Workflow`, `StageView`, `Change`)
