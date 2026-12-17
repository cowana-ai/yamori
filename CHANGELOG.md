# Changelog

### 0.29.10 · 2026-12-17

- **The map shows how a project's programs call each other, read from the code with no AI.** One part offers a name and another uses it: an MCP tool another part calls (often named in config such as `pipeline.yaml`), a route a client asks for (template strings too), a command or script another part runs (even when built from a list), a file one part writes and another reads, or a package one part imports. What counts as offering a name is a table of rules per language and framework, for Python, JavaScript/TypeScript, Go, Java and Rust, plus the usual manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `cmd/`, `Procfile`, `docker-compose`, Makefile). When several parts offer the same name and the code doesn't say which, the line is marked as one of several, never guessed. At the system level, lines under the boxes show these calls, and hovering a part labels them ("calls tool make_set", "requests /api/topics +21"). The result is saved in the map's database and made again only when code, config or files change.
  
  **Files a part reads open on the map.** A part's and a stage's file boxes list the non-code files its code names (prompts, style guides, Markdown, YAML and JSON config, data handed between parts) with the other parts using each one. **Read it** opens one in a panel docked beside the map, with Markdown shown as Markdown.
  
  **Search draws a process across programs, with its AI calls.** Typing what you want to understand ("images") gives a process first: the path across parts that does it, in a docked panel like Compare. It numbers the stops on the map and says how each is reached and which files it reads and writes. It also lists every place the path asks a model, with the model, the setting that names it, the prompt file, and whether a picture comes back.
  
  **AI names the processes and tells a path in plain words.** Once per shape of the project, in the background and in a trusted folder only, your AI CLI's quick model names the processes people use it for ("Make the visuals"). They come first in search, and opening a path the code found asks for a short account of it whose numbers go to the stops. The model only names and picks: stops not on the map are dropped, and what calls into a process comes from the code. Answers are kept in `~/.yamori/processes`, outside the repo, and nothing is asked without an AI CLI or in an untrusted folder.
  
  **Agents get the same facts.** `list_stages` lists how parts call each other ("Server → Command-line tool: runs cli"), and for one part, the parts calling it and those it calls. `get_stage` adds who calls into the stage, what it calls, the files it reads and writes, and where it asks a model, with the model and its setting. Both servers have it: `yamori mcp` and the one in VS Code. So does `yamori stages`. It is read from the copy the map saved, so the tools stay read-only. The brief answer budgets go from 400 to 600 tokens for `list_stages` and from 600 to 800 for `get_stage`. A brief `list_stages` that has to shorten now keeps every part, with a count of each part's stages. Before, it cut the first part's stages over and over and went past its budget.

### 0.29.9 · 2026-12-16

- **A plan from Claude Code's plan mode reaches the map after a `cd`.** The map reads plans from Claude Code's session log, but it only took a plan written while Claude's shell sat in the project's top folder. Once Claude had moved into a subfolder (`cd server/api`), its plan was skipped and never reached the Plan canvas. Plans from any folder inside the project now count, except a git worktree or nested repository inside it, which has a map of its own. This applies in VS Code and in the browser map.
  
  **A Yamori MCP server that an update replaced says to restart it.** After `npm install -g yamori` replaced the package under a running `yamori mcp`, every call failed with "busy … Cannot find module", and `yamori doctor`, which checks the new install, said all was well. Such a call now answers with the new error code `restart_needed`, both versions, and how to restart the server.
  
  **Agents learn that plan-mode plans show by themselves.** The MCP server's instructions, and the editor profile's rules, now say that a plan finished in the agent's own plan mode appears on Yamori's map with no tool call, so an agent no longer looks for a tool to show it. The instructions budget goes from 80 to 100 tokens (95 used).

### 0.29.8 · 2026-12-16

- **The local agent's jobs fail far less often.** A small model does not always stop on its own: it asked for the same lines again and again until it ran out of steps ("No answer within 8 steps"), read until the request no longer fit the model's context (HTTP 400), or ended with text that was not the JSON asked for. Now the loop makes it answer in those cases. When it repeats a read, nears three quarters of the context, uses all its steps or its time, or gives an invalid answer, Yamori asks once more without tools. That message holds the task and what the tools already read, with the answer's format enforced by the server. A read asked for twice is not run again. When the server refuses a request, the log now keeps its reason, for example `HTTP 400: request (8505 tokens) exceeds the available context size (8192 tokens)`, not just `HTTP 400`.

### 0.29.7 · 2026-12-16

- **Restarting the map no longer breaks Yamori history for a long agent session.** A map that starts while an agent session is under way saves a "before" snapshot of that session, numbered turn 0. When the session already had snapshots from an earlier map, turn 0 existed, so the save tried 1, 2, 3 and so on. It gave up after 50, and printed `history: Command failed: git … update-ref … cannot lock ref '…/49': reference already exists`. Now the first snapshot after a restart takes the session's next turn number. A session seen for the first time still gets its "before".

### 0.29.6 · 2026-12-16

- **The map no longer reports an agent's own files as edits outside the repo.** The agent panel said "Claude Code edited a file outside this repo" for every file an agent wrote outside the project. That included Claude Code's own plan files (`~/.claude/plans`) and memory (`~/.claude/projects/…/memory`). In one project, all 14 such findings were Claude Code's own files. Edits in the agents' own folders (`~/.claude` and `~/.codex`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point) and in the system's temp folders are left out now. An edit to another project or to a file such as `~/.zshrc` is still reported.
- **Yamori history says what it saved in one line.** While the map reads agent logs, Yamori saves a snapshot of the project after each agent turn. It used to print a line per snapshot, such as `history: refs/yamori/s/claude-…/7 b10d6149`, so a busy session filled the `yamori open` terminal and VS Code's Yamori output. Now one line comes once the snapshots stop for 10 seconds, such as `history: saved 17 snapshots of agent turns (1 Claude Code session)`. A snapshot that fails is still reported at once.

### 0.29.5 · 2026-12-16

- **The map shows what your agents did without asking first.** The browser map (`yamori open`, `yamori serve`) never read agents' session logs, and the command line had no way to turn that on. Now it reads this folder's Claude Code and Codex logs on this machine by default and says so once in the terminal. `--no-agents` leaves them unread. In VS Code, `yamori.agentWatch.enabled` is now on by default for trusted folders. The first time Yamori reads a repo's logs, it says so once, with **Never for this repo**. Turning the setting off stops it and goes back to asking per repo. Logs stay on this machine. Your AI CLI gets a session's requests and changes only while the map's agents panel is open, as before.

### 0.29.4 · 2026-12-16

- **The local agent works on battery while the battery is at 50% or more.** It used to wait for AC power at any charge, so a laptop at 94% logged "local agent waits: on battery" every minute. Now it waits on battery only below 50%, or when it can't read the charge. It waits in Low Power Mode on battery or on AC (macOS's Low Power Mode, or a low-power profile on Linux). The map's agent settings and canvas-note status say what holds it, such as "Waiting · on battery at 42% (runs from 50%)" or "Waiting · Low Power Mode is on", not always "Waiting for AC power".

### 0.29.3 · 2026-12-16

- **The local agent waits with one retry a minute, however much work piles up.** When memory, CPU or power kept the local agent waiting, each job that arrived during the wait checked the machine again and started a new once-a-minute retry, and the old retry was never cancelled. A busy agent session left many retries running side by side, until the map restarted. On one Mac, 18 of them each logged "local agent waits" every minute. Now jobs that arrive during a wait join it, and a single retry looks again once a minute.
- **A plan from Claude Code's or Codex's plan mode lands on the map step by step, as the plan says.** The map placed these plans by matching file names in the plan's Markdown. Each bullet became one step on the first file it named, so a bullet that changed three files showed one. A file named only as an example ("like `trace.py` finds the folder") became a step, and the word "new" anywhere in a bullet ("a new branch", "someone new to the topic") made a file new. On a real plan that names about 20 files, the map drew 9 steps: 5 right, 4 wrong, and 8 mapped files missing.
  
  Now one request to your AI CLI's quick model lists the steps: one for each file the plan changes, creates or removes, with a short title of what changes there. The model picks from the map's files that match names in the plan, and Yamori checks each one and finds its lines on the map. Files that aren't on the map are listed under "N changes not on the map", not drawn as new files. The plan appears once its steps are listed (up to a minute), and the answer is kept in `~/.yamori/plans`. The plan view says whether AI listed the steps or file names matched them.
  
  With no AI CLI, the Markdown is still read, with two fixes: a file is new only when the words beside it say so, and sections about branches and pull requests are not steps.

### 0.29.2 · 2026-12-15

- **The local agent no longer waits for memory a Mac already has.** On macOS the local agent counted only free, inactive, purgeable and speculative memory pages. macOS makes room by compressing memory and dropping cached files, which that count leaves out. On a 16 GB Mac in normal use the count stayed between 2 and 4.5 GB, so the agent kept logging "waits: 3.4 GB free, needs 5.0 GB" while macOS reported normal memory pressure and close to half its memory available. While memory pressure is normal, the agent now uses macOS's own measure of available memory (the share `memory_pressure` prints as free). Under warning or critical pressure the page count still applies.
  
  **A loaded model is no longer counted against itself.** After a job, Yamori's model server stays loaded for 10 minutes, and its memory no longer counts as free. The next job still asked for the model's full 5 GB on top, so it waited until the server stopped. While the server is loaded, a job now asks for 0.75 GB of headroom.

### 0.29.1 · 2026-12-14

- **The map in your browser works from npm.** `yamori serve`, `yamori open` and the map an agent's session keeps available now work from `npm install -g yamori`, not only from the Yamori source checkout: the package carries the map page (`dist/map-host.mjs`, built from the extension's own page, and its KaTeX). A plain install no longer answers `yamori open` with "runs from the Yamori source checkout", and `yamori serve` sets up the local agent on its first start as the extension does. The copies of core inside the extension and the single-file binary still don't serve the map, and now say so plainly.
  
  **The start screen's gecko no longer throws in a browser.** On the **Map my system** screen, the waiting gecko measured the map outline with an array method a browser's element list doesn't have, so it failed quietly in VS Code and the browser map; it now keeps off the outline as meant. Saving a step's description also reads the edited text from the page again.

### 0.29.0 · 2026-12-14

- **Connecting an agent adds Yamori's hooks.** `yamori mcp install claude|codex` and the extension's **Connect Claude Code, Codex & Cursor** now also add Yamori's grep and read hooks (to `~/.claude/settings.json` and `~/.codex/hooks.json`, next to your own), the part of Yamori that measurably saves agents tokens. `--no-hooks`, or the new `yamori.agentHooks` setting, registers the server only; disconnecting removes both. Codex asks you to trust a new hook once, in `/hooks`.
- **Built on Yamori's core.** The extension now runs on the same engine as the `yamori` command and `npx yamori mcp`, so the map, pseudocode and notes are shared by VS Code, Cursor, the CLI and any agent. Explanations are cached in `~/.yamori/cache` for every editor; your existing cache is copied there once. **Yamori: Connect Claude Code, Codex & Cursor** keeps working as before. The Obsidian vault folder (`yamori.obsidian.vaultPath`) is now read from your user settings only, never from a project.
- **The local agent catches up when it starts.** Changes made while neither the editor nor the browser map was open, say while Claude Code or Codex edited the project, are handled as soon as one opens: each mapped file that differs from what the local agent last saw is marked as a save would be (stale stages, stale local drafts, note updates and questions), and the commits made meanwhile are recorded under the newest one that touched each file.
- Enable the local agent in trusted mapped workspaces. It comes with Yamori: on Yamori's first start in a trusted workspace, its runtime and model download by themselves (verified, with progress you can cancel); Yamori asks first only where the model could not run. Existing local servers can still be used.
- **The local agent comes with the browser map too.** Besides the editor, the browser map (`yamori serve`) now runs Yamori's local agent for its project. One works on a project at a time, however many are open: the editor's first, then the browser map's, and the next takes over when one stops. Agents' own Yamori sessions (`yamori mcp`) do not run it. From a terminal, `yamori serve` sets up the local model the first time, as the extension does: where it can run, the download starts by itself with progress, and Ctrl-C skips it; elsewhere Yamori asks first. What the first start settled is kept in `~/.yamori/config.json`, so this machine downloads or asks once, whether the editor or the terminal comes first. `{"localAgent": {"enabled": false}}` there turns it off outside VS Code, and VS Code's own `yamori.watcher.enabled` and `yamori.watcher.model` (user settings) are copied there, so turning it off in VS Code turns it off everywhere. The map's agent settings say where the local agent runs when another window or the browser map has the project.
- **New steps get real words, and the right stage, from the local model.** A function that joins the map with no AI call starts with its docstring or its name as its text ("Suggest"). With the local agent on and a model set up, it rewords such a step on your machine in a few everyday words, from the function's code and the step that calls it, when the machine is idle and on power. Then it checks which stage the step belongs in; if another stage fits better, the map asks you (**Move it** / **Keep it here**), and nothing moves without your yes. Words you wrote, or a refresh wrote since, and pinned stages are never touched; with no model the draft stays.
- **The map is there when you look, and the local agent works while you do.** Each agent's Yamori session (`yamori mcp`, for a mapped project) keeps the project's browser map available at `http://localhost:4820/`; it reads the project only on the first visit and calls no model while nobody looks. `yamori open` opens it (or serves it, when nothing does), `yamori serve --open` opens what it serves, and `list_stages` answers carry the `map` address for the agent to give you. Yamori's local agent now works only while a map of the project is on screen (a browser page, or the Project map or Your System panel in VS Code) and for 5 minutes after the last look; opening the map again catches up on what changed. The map's agent settings say so.
- **The map stays true to the code, with no extra AI.** Each time the map opens and after every settled save, Yamori fixes what it can by itself:
  - steps follow their functions to new lines, renamed files and moved code;
  - deleted files leave the map;
  - new code joins: functions a mapped step newly calls, and new commands beside mapped ones (such as `@app.command`). Their text comes from saved pseudocode, a docstring or the name;
  - stages whose code changed only in comments or names are current again without a model call;
  - edits made while the editor was closed are marked when the map opens.
  
  Agents' edits reach the map as they happen through a new edit hook (installed with the others), editor open or not. **Compare a branch** no longer lists docs, tests and config as missing from the map.
- **A new start for the map, and Yamori's geckos show the work while it maps.** Before mapping, the page says what Yamori will do in three steps (find the parts, map each part, open the map), with the places your code could start, about how many parts, the AI calls and tokens, and a large **Map my system** button, beside a field where a gecko rests next to the outline of a map. Pressing it wakes that field in place: the outline dissolves and the steps become a live checklist. Each gecko is one AI call at work (up to four at once) and goes to what that call works on: the stage or part on the map when it is drawn there (perched on its top edge, several in a row when several calls work on one part), otherwise a small tile in open space naming it ("Email helper › Answer") with the files that call reads, in turn. With no call a gecko rests; when a part appears on the map a resting one runs to it and glints. Under them on the **Map my system** card: "Finding the parts of your system…", then "Mapping parts: 2 of 8" and a bar. Tiles and resting geckos stay off cards, the panel and the timeline; with reduced motion nothing walks or cycles. Mapping AI calls now say what they work on (`about`: kind, part, stage, files), and the map's shell carries `mapping` (`phase`, `done`, `total`, `jobs`) while the whole system is being mapped.
- **What a plan decided, as for a commit.** A plan from an agent's own plan mode now shows what you asked, what the plan decided on its own that your request didn't say (with what you asked about it, the plan's own line and the agent's own words), and why the agent says it chose something, in its own words. Yamori reads them from the plan's session log (your messages, and the agent's reasoning and messages before the plan: Claude Code's thinking text where its log keeps it, Codex's reasoning summaries). One request to your AI CLI's quick model per plan lists them, in a trusted folder only; code keeps an item only when its plan line is in the plan and its quote in the agent's words. With no AI CLI, its own "I'll assume …" sentences show. In the map's plan view (VS Code's Your System and the browser map) and VS Code's Plan tab.


- **Lighter on the battery.** While every gecko on the map is resting, the map draws them 10 times a second instead of 60: they look the same, and VS Code and the browser map use far less CPU. A gecko at work is drawn every frame again at once, and a hidden map draws nothing.
- **A code index for agents.** `find` now searches every function in the project, not the map's first 500 files: a SQLite full-text index (`code.db` next to the project's store) built once and kept current by file size and time, so a search no longer reads or parses the project. Parsing runs on worker threads that end when idle, so a long agent session stays small. `find` answers drop the JSON line at the end (17% of an answer), leave out code already sent in the same session, and a file path alone returns the file's outline. New `yamori find "<question>"` gives the same answer in a shell. `yamori mcp` starts in about a third of the time and memory: it speaks MCP over its own small stdio layer and loads tools on their first call. New `yamori hook install claude|codex` puts Yamori inside the agent's own loop: after each grep, the functions the matches are in (the likeliest whole); after each read, who calls it and what it calls. On 36 benchmark questions that cost less than no Yamori on both agents (Codex −11% priced tokens, Claude Code −2 to −5% cost) with the same or better answers.
- **Plan mode reaches the browser map.** A plan made in an agent's own plan mode (`/plan` in Claude Code, Plan mode in Codex) now appears in the browser map (`yamori serve`) as it does in VS Code, read from the agent's session log on this computer and opened on its own canvas. In VS Code, the **Your System** tab now opens it too.
- **A gecko to each file your agents read.** On the map, each file Claude Code or Codex reads sends a small gecko, in its session's colour, to that file's part: it reads there a moment, then fades, read after read (at most three at once). Live only: not for reads from before the map saw the session, nor when you drag the history back. With reduced motion, the part glows a moment instead.
- The zoomable project map has a more compact toolbar, clearer branch comparisons, and dedicated zoom controls. Map health details wrap, and class diagrams fit beside their inspector or above it in narrower windows.
- **Know when Yamori updates.** When a newer `yamori` is published, a command at a terminal ends with one line saying so and how to update this copy (`npm i -g yamori@latest`, `brew upgrade yamori`, or the latest binary). Yamori asks the npm registry at most once a day and says it at most once a day; never with `--json` or `--quiet`, in scripts or CI, or for agents. `yamori config set updateCheck false` or `YAMORI_NO_UPDATE_CHECK=1` turns it off. In VS Code and Cursor, which update Yamori by themselves, the first start after an update names the new version and its main change, with **See what's new**.
- **Agent sessions on Windows no longer stop loading.** Windows can give a log file an id too large for Yamori to read back, and the agent session list then failed. Yamori now keeps those ids within range and repairs ones it saved before, without reading those logs again.

### 0.28.0 · 2026-11-29

- **Your System.** A new map of how your project works. Yamori finds the workflows on its own and lays them out as stage cards you can pan, zoom, and drag, with steps that open as you zoom in. Search forgives typos and word endings. Click a class to see what it is made of. **What changed** sums up each behavior change in one sentence, to approve or reject. Looking at the map never calls a model. The map needs VS Code 1.101 or newer. See [docs/stages.md](docs/stages.md).
- **Small, cheap updates.** After you save, only the stages whose code changed are updated, with one cheap-model call each. On a 6-file sample repo, the first map cost $0.003, a one-file update $0.001, and a rerun with no changes nothing.
- **Steer.** Say what should change. Yamori finds the stages, previews the edit, and applies it, undoes it, or hands it to your agent. Trusted workspaces only.
- **Chat in the terminal, plans from plan mode.** One Claude Code or Codex session per project knows the file and step you have open. Plans from `/plan` or Codex Plan mode appear on the Plan canvas.
- **Notes in Obsidian, if you want them.** They go to your project's vault, a vault you choose, or `.yamori/notes/`. Yamori rewrites only its own block and never overwrites a note.
- **Leaner tools for agents.** **Yamori: Connect Claude Code, Codex & Cursor** now sets up Cursor too. Agents see 14 tools, and `find` answers where or how something happens in one call.
- **Bigger projects stay on the code.** The file map keeps up to 500 files, source first, and resolves Python packages across a monorepo.
- **Fixes.** In Restricted Mode, Read says why step editing is off and offers **Trust this folder**. Code opened from the map goes to the column you already use instead of a new one.
- **New settings:** `yamori.map.layered`, `yamori.map.followEditor`, `yamori.stages.autoUpdate`, `yamori.chatInTerminal`, `yamori.chatAutoStart`, `yamori.agentPlanMode`.

### 0.27.1 · 2026-11-26

- **Saving updates changed pseudocode.** About two seconds after you save, Yamori rewrites only the blocks whose code changed and reuses the rest from the cache. You see removed steps in red and new steps in green without clicking **Update all**.
- **Visible progress.** Blocks being updated show a spinner in File Flow and in their card. Opening a changed block shows it under File Flow, so the graph stays in view.
- **Cost safety.** Rapid saves are combined into one update, and a newer save cancels an update in progress. Nothing runs automatically for files over 200 KB, during a git rebase or merge, or when it would exceed your daily token budget.
- **Setting.** `yamori.autoRefresh` is `changedBlocks` by default. Use `off` to update only when you click **Update all**, or `wholeFile` to rewrite every block after a change.

### 0.27.0 · 2026-11-25

- **Pseudocode generation uses fewer tokens.** In a pre-release comparison with Open VSX 0.26.19, generating pseudocode for a 302-line Python file used **59% fewer input tokens** (77,028 vs. 186,404, including cache reads and writes). Total tokens fell **51%**, and reported generation cost fell **36%** ($0.384 vs. $0.598). The benchmark used Sonnet for pseudocode, Haiku for the overview or gist, low effort, and refinement off.
- **Smaller updates.** Yamori reuses unchanged pseudocode and starts with the affected blocks and edited lines. File gist and card generation use a smaller prompt with bounded source context. Per-block estimates show how many tokens source and pseudocode would use with the selected model.
- **File Flow in Read.** See how blocks connect, hover to focus on direct dependencies, and open a card for its purpose, steps, and source links. Closing the card brings back the flow.
- **Review and edit beside the source.** See added and removed behavior in cached pseudocode and jump to the matching editor diff. Preview, apply, cancel, or undo an edit from a step.
- **Continue in the editor terminal.** Start a persistent Codex or Claude Code conversation from Read. The terminal displays your question, and Yamori passes the file and block context separately.

### 0.26.17 · 2026-11-22
- **Instant reopen:** explanations and their line links are stored on this computer, keyed by workspace, file path and content hash. Reopening an unchanged file shows the saved pseudocode with no model request. A git commit is kept as metadata and does not change the key.
- **Freshness:** a changed file, a different model or provider, or a new prompt or cache format is never shown as the current explanation. Unchanged blocks keep their pseudocode and their line links move with the code; changed blocks are regenerated when you update.
- **Cache controls:** `yamori.cache` turns saving off. **Yamori: Clear Cached Explanations** still clears it. Saved explanations and name flows stay under about 64 MB, dropping the least recently opened ones. Name-flow answers are cached the same way. The reading-order tour stays local and does not call a model.

### 0.26.16 · 2026-11-22
- **Refresh retries:** keep successful blocks fresh when reconciling mixed historical snapshots against identical current source and dependency context; preserve sub-block boundaries instead of widening them. Older unfinished blocks cannot invalidate completed batches again.
- **Visible batch progress:** show batch number, saved blocks and remaining work, with elapsed time for the whole refresh instead of restarting the timer per batch.

### 0.26.15 · 2026-11-22
- **Review lifecycle:** source changes and Stop cancel background review, retain cached text and mark review as stopped. Discarded results and setup failures always leave a terminal status; late completion cannot replace newer review state. Cancelled drafts no longer restart review just from switching levels.

### 0.26.14 · 2026-11-22
- **Preview validation:** inline formatting alone no longer turns ordinary prose into an unverified source name. Identifier-shaped names and explicit calls/member references still receive source checks; failed checks keep the saved preview without automatic retries.

### 0.26.13 · 2026-11-20
- **Planning reconnect:** a saved Codex thread owned by another writer is left alone; start a new read-only planning thread with saved context before sending one model turn. Other provider failures still stop without retrying inference.
- **Chat-to-plan continuity:** plan revisions receive bounded recent shared conversation, so requests referring to the previous chat carry their context across modes. Saved steps remain intact on failure.

### 0.26.12 · 2026-11-20
- **Selective source refresh:** match cached explanations to parsed current definitions and previously fresh source, remove obsolete blocks, preserve unchanged explanations, and update affected blocks in bounded batches. Successful batches are cached even when another fails fidelity review.
- **Precise dependencies:** invalidate actual callers, not every block; dependency signatures include reachable helpers and module context. Patch writers and reviewers receive affected source, with stable boundaries enforced locally. No project-specific exceptions or automatic generation on file changes.

### 0.26.11 · 2026-11-20
- **Visible implementation activity:** show newer Codex tool events and completion, provider retry notices and waiting states. Report long periods without new activity instead of silently looking frozen. Non-retryable provider errors stop with the saved plan intact. No automatic implementation retry.

### 0.26.10 · 2026-11-20
- **Action-first plans:** explain proposed work as “I’ll do this, so this happens” using everyday words, short sentences and concrete reasons. Explain source names by their role and preserve important constraints without turning proposals into compressed checklists. Applies to drafts and revisions without an extra model request.

### 0.26.9 · 2026-11-20
- **Single-pass planning:** use the selected model once by default; legacy auto is an alias. No paid starting-file ranking, automatic second draft or preview fallback. Validation preserves the saved plan for explicit retry.
- **Retained investigation:** source edits send changed-file notices instead of replacing the planning session. Keep the separate implementation permission boundary and remove duplicate plan context from its bounded handoff.
- **Workflow usage:** persist planning response usage and duration even when validation rejects it, and deduplicate shared call IDs in the display.

### 0.26.8 · 2026-11-20
- **Understandable change proposals:** drafts and revisions explain the current situation, proposed difference and concrete consequence before implementation names. Preserve meaningful constraints, distinguish intended refactoring from behavior changes, and check clarity in the existing request.

### 0.26.7 · 2026-11-20
- **Quiet chat:** working updates and command output stay in collapsed Activity instead of the conversation. Native session imports distinguish interim updates from answers, including previously imported updates.
- **Clear speakers:** blue user messages and green Yamori labels, with explicit names in the terminal and accessible fallback.

### 0.26.6 · 2026-11-19
- **Stable inline questions:** ignore selections and focus changes from embedded comment editors. Keep drafts when the source highlight collapses; dismiss explicitly or replace the selection instead. Add a visible Dismiss action.
- **Complete plan canvas:** render every affected file even before its map metadata arrives. Fit planning independently of the project map, with a readable initial zoom centred on the most affected file.

### 0.26.5 · 2026-11-19
- **Ask from a selection:** highlighting source code opens a native inline question field. Ask Yamori sends the question, file/range and frozen selected code to project chat. Deselecting dismisses an unsent field; context-menu and keyboard actions are also available. No AI request is made until Submit.

### 0.26.4 · 2026-11-19
- **Complete saved plans:** verify referenced source directly when the overview index is capped. Targeted tool reads can index a missing source file, and drafts with unverifiable steps keep the previous plan instead of silently saving a partial plan.
- **Current editor context:** chat, planning and work receive the current source tab, cursor, selected lines and a bounded unsaved excerpt. Retain the last source editor while Yamori has focus; exclude files outside the current project.
- **Commit evidence:** read-only git_history lets planning inspect local authorship before attributing a change to someone. Broader-plan requests can investigate missing scope.

### 0.26.3 · 2026-11-19
- **Live branch in focused chat:** redraw the conversation header when local Git HEAD changes, even if the plan and messages stay unchanged. Refresh local branch metadata on webview focus as well; no model call is needed.

### 0.26.2 · 2026-11-19
- **Clean conversation handoffs:** session titles derived from internal prompts use the actual user request instead. Picker labels and handoff messages never print Yamori context wrappers. Existing cached handoff labels are repaired locally without changing native sessions or removing chat history.

### 0.26.1 · 2026-11-19
- **Live replies:** Codex and Claude chat/work responses appear as provider text arrives, without a second AI request. JSON transport and private reasoning remain hidden; completion is still validated before saving the final reply.
- **Stable canvas:** streaming updates the reply in place, preserving the canvas, input and cursor. The canvas is the default, with a highlighted < > Focus chat control to expand the conversation and return.

### 0.26.0 · 2026-11-19
- **One project conversation:** Chat, Plan and Work share durable local history, including reviewed changes, execution activity and outcomes. Completed plans leave the canvas while the discussion remains. New plans preserve the transcript.
- **Native continuation:** coding and chat turns retain Codex/Claude Code session references. Continue from an existing local conversation, sync external updates on return, or reopen the same native session in an agent terminal. Copy/paste handoffs support web-only chats and other providers.
- **Focused chat:** use the conversation as the main view before and after a plan, with an explicit return to the canvas. Older messages can be loaded locally, and agents can retrieve complete earlier context using get_conversation.
- **AI-free branch indicator:** read Git HEAD directly, including worktrees and detached HEAD; refresh on local Git changes and focus without a model call.

### 0.25.1 · 2026-11-19
- **Autonomous planning access:** provide bundled read-only project tools in Restricted Mode, and start native planning sessions in the actual project folder. Preserve the initial request as later conversation grows; ask about missing intent rather than requesting project attachments.
- **Profiles, prompts and configuration:** discover Markdown, text, JSON, YAML, TOML and INI/CFG files; search and read them with source line numbers. Text context has no invented code definitions or dependency edges.
- **Branch evidence:** a read-only git_changes tool reports the current branch, changed paths and optional patches without fetching or modifying the repository.
- **Trust handoff:** approving an implementation in Restricted Mode opens Workspace Trust and resumes the approved plan after the user grants trust. MCP startup failures become access errors rather than repeated attachment requests.

### 0.25.0 · 2026-11-19
- **Approve & implement:** start a separate coding run with the selected Codex or Claude model and effort. The planning agent remains read-only until approval. Active steps and notes are passed to the coding agent; rejected and finished changes are excluded.
- **Completion cleanup:** successful implementations leave the canvas and are retained in local history, with a completion summary and token report. Errors, blocked operations, missing completion reports and cancellation retain the plan.
- **Execution activity:** see file/tool activity and provider-reported token usage, stop a run, and prevent duplicate approvals or late plan edits during implementation.

### 0.24.7 · 2026-11-19
- **Visible plan details:** selected changes render directly, without a hidden disclosure controlling their text. The inspector uses available window height above the terminal, with its own scroll area; file rejection follows the description.

### 0.24.6 · 2026-11-19
- **Recover invalid step links:** keep readable pseudocode and valid links when an AI returns duplicate, blank-line or out-of-range step links. Disabled links are reported and the notice is cached. No automatic second model request is needed.
- **Notebook numbering:** generation prompts explicitly use extracted code-view line marks rather than notebook JSON or cell-local numbers. Block ranges remain strictly validated.

### 0.24.5 · 2026-11-19
- **Reliable terminal input:** a wrapping prompt editor preserves multiline text, Unicode, selection and caret position without repeated terminal redraws. Enter sends; Shift+Enter adds a line.
- **Resizable planning terminal:** drag its top edge up or down, or focus it and use arrow keys. Double-click resets; the webview remembers the height and the inspector adjusts with it.

### 0.24.4 · 2026-11-19
- **Fresh planning context:** discover files after pulls before planning; scoped agent tools rescan too and retry discovery for previously unknown paths.
- **Notebook support:** map and explain notebook code cells, excluding outputs and execution metadata from prompts and source hashes. Source links open the notebook cell.
- **Efficient cached refresh:** incremental requests send affected source blocks, keep untouched cached sections, and add independent new functions without invalidating the rest of the file.
- **Cache consistency:** project-context updates no longer suggest regenerating unchanged code, and shutdown waits for pending cache writes.

### 0.24.3 · 2026-11-19
- **Paths on the plan canvas:** affected and proposed files show their project-relative locations, wrapping long paths.
- **Open affected source:** click an existing file to open it in the editor at the first affected line. Expanded change rows still open plan details; proposed new files are not created or opened as existing source.

### 0.24.2 · 2026-11-19
- **Readable plan details:** show the complete change description without a three-line clamp or yellow text box.
- **Stable inspector layout:** fixed file/change navigation and a separate scrolling body prevent actions from overlapping text. Change type remains visible as a small colored label.

### 0.24.1 · 2026-11-19
- **Plan inspector repair:** saved plans with token usage render their change descriptions, actions and pseudocode again.
- **Visible planning activity:** current agent action and expandable recent activity stay visible in the terminal.
- **Clear token accounting:** input, output and cached reads are shown separately, with pending usage and context estimates labeled. Revisions and pseudocode previews retain their reported usage.

### 0.24.0 · 2026-11-19
- **Direct planning:** open Plan from the editor title or the reader header, without navigating through the project guide.
- **Clearer navigation:** persistent plan actions, visible change picker, previous/next navigation and a labeled Close button.
- **Native Plan modes:** Codex uses native Plan collaboration mode; Claude keeps Plan mode when resuming. Codex clarification questions pause and resume the same turn inside Yamori.
- **One pseudocode preview:** green additions, yellow changes, and unchanged context together, with no repeated before section.
- **Clearer proposals:** short, concrete change descriptions explain inputs, results and essential programming context.
- **Proposed new files:** visible on the canvas without fictional source lines; details stay open through updates.
- **Efficient plan conversations:** retained provider sessions, focused plan patches and local pseudocode comparisons reuse previous investigation.

### 0.23.0
- **A knowledge server for your own agents.** One command registers it with Claude Code
  and Codex: the project map, Start here, search, tests, the glossary and pseudocode by
  outline, block or line, in every project, even with VS Code closed. It only registers
  the server; your settings and instruction files are not changed.
- **Agents share what they learn:** a file with no pseudocode can get it from the
  agent's own reading; Yamori validates it and shows it labelled, with no AI request.
- **Pseudocode is checked against its source** with fixed rules, no AI: invented names,
  numbers the source doesn't contain, and side effects left unsaid. The reader shows a
  note on an affected block; an agent's save with an invented name is refused with the
  cause (inspired by Skill-as-Pseudocode's deterministic verification).
- Optional `.yamori/` text copies of pseudocode (`yamori.pseudocodeMirror`, off by default).

### 0.22.0 · 2026-11-16
- **Search a name in the project guide.** A search box in the guide's header highlights
  every file that mentions a variable, function or term, with counts on the map and a
  side panel of matching lines.
- **Explain how it flows.** The selected AI traces the name across those files and
  answers as reader-style blocks: the same writing rules, styles and line links as
  explanations.

### 0.21.0 · 2026-11-16
- **Guided AI setup.** A setup screen shows which AI is installed and signed in, with
  one button each: Use, Sign in or Install. Claude Code bundled with Claude Desktop and
  Codex bundled with the ChatGPT app are found automatically.
- **Parallel parts.** Bigger files are explained by several requests at once, split
  locally into whole functions and classes: a 354-line file's draft went from 49.5 s to 17.4 s.
- **Background review** on a cheaper model (Sonnet under Opus, Codex's balanced model
  under its default). The draft is readable at once; improved blocks swap in later.
- AI notes start on their own, wait for setup instead of failing, and run in Restricted Mode.
- Refinement defaults to 1 step.

### 0.20.0 · 2026-11-16
- **Project guide**: Start here reading order by folder, a draggable folder-box map,
  AI notes and a project glossary, built with a tree-sitter repo map.
- The AI can look up project knowledge while writing (a read-only MCP server).
- Guided tours with the next file prepared ahead, project-name links, hovers and CodeLens.
- **Run a function with its tests** as a notebook cell, with an AI simulation fallback.
- Live progress, low effort by default, fast models for quick jobs, compact step links.
- Detail levels are now Overview and Logic.

### 0.19.4 · 2026-11-15
- Model responses are validated with compiled Ajv schemas.

### 0.19.3 · 2026-11-15
- Evaluator references are repaired, and drafts are kept when review cannot finish.

### 0.19.2 · 2026-11-14
- Drafts stream during review; redundant refinement passes stop early.

### 0.19.1 · 2026-11-14
- Discoverable on first install and usable in Restricted Mode.

### 0.19.0 · 2026-11-14
- Difficult blocks are refined with independent uncertainty and reading-cost reviews.

### 0.18.0 · 2026-11-14
- Explanations and drafts are cached locally, with selective refresh when source changes.

### 0.17.0 · 2026-11-14
- Redesign: a logic map, rich block editing and the pixel interface.

### 0.16.0 – 0.16.1 · 2026-11-14
- A file-aware one-click launcher in the editor toolbar and status bar, with Yamori branding.

### 0.15.0 · 2026-11-13
- Windows CLI discovery and Claude connection onboarding.

### 0.12.0 · 2026-11-13
- High-contrast Paper and Slate reading palettes.

### 0.11.0 · 2026-11-13
- Focused reading boxes and grounded algorithm explanations.

### 0.10.0 · 2026-11-13
- Denser pseudocode and a better reading layout.

### 0.9.0 · 2026-11-13
- First release: programming context, made explicit.
