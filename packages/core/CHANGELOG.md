# yamori

## 0.3.8

### Patch Changes

- 766babe: **A plan from Claude Code's plan mode reaches the map after a `cd`.** The map reads plans from Claude Code's session log, but it only took a plan written while Claude's shell sat in the project's top folder. Once Claude had moved into a subfolder (`cd server/api`), its plan was skipped and never reached the Plan canvas. Plans from any folder inside the project now count, except a git worktree or nested repository inside it, which has a map of its own. This applies in VS Code and in the browser map.
  
  **A Yamori MCP server that an update replaced says to restart it.** After `npm install -g yamori` replaced the package under a running `yamori mcp`, every call failed with "busy … Cannot find module", and `yamori doctor`, which checks the new install, said all was well. Such a call now answers with the new error code `restart_needed`, both versions, and how to restart the server.
  
  **Agents learn that plan-mode plans show by themselves.** The MCP server's instructions, and the editor profile's rules, now say that a plan finished in the agent's own plan mode appears on Yamori's map with no tool call, so an agent no longer looks for a tool to show it. The instructions budget goes from 80 to 100 tokens (95 used).

## 0.3.7

### Patch Changes

- c96267a: **The local agent's jobs fail far less often.** A small model does not always stop on its own: it asked for the same lines again and again until it ran out of steps ("No answer within 8 steps"), read until the request no longer fit the model's context (HTTP 400), or ended with text that was not the JSON asked for. Now the loop makes it answer in those cases. When it repeats a read, nears three quarters of the context, uses all its steps or its time, or gives an invalid answer, Yamori asks once more without tools. That message holds the task and what the tools already read, with the answer's format enforced by the server. A read asked for twice is not run again. When the server refuses a request, the log now keeps its reason, for example `HTTP 400: request (8505 tokens) exceeds the available context size (8192 tokens)`, not just `HTTP 400`.

## 0.3.6

### Patch Changes

- efa725d: **Restarting the map no longer breaks Yamori history for a long agent session.** A map that starts while an agent session is under way saves a "before" snapshot of that session, numbered turn 0. When the session already had snapshots from an earlier map, turn 0 existed, so the save tried 1, 2, 3 and so on. It gave up after 50, and printed `history: Command failed: git … update-ref … cannot lock ref '…/49': reference already exists`. Now the first snapshot after a restart takes the session's next turn number. A session seen for the first time still gets its "before".

## 0.3.5

### Patch Changes

- 7a910c5: **The map no longer reports an agent's own files as edits outside the repo.** The agent panel said "Claude Code edited a file outside this repo" for every file an agent wrote outside the project. That included Claude Code's own plan files (`~/.claude/plans`) and memory (`~/.claude/projects/…/memory`). In one project, all 14 such findings were Claude Code's own files. Edits in the agents' own folders (`~/.claude` and `~/.codex`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point) and in the system's temp folders are left out now. An edit to another project or to a file such as `~/.zshrc` is still reported.
- 404a06c: **Yamori history says what it saved in one line.** While the map reads agent logs, Yamori saves a snapshot of the project after each agent turn. It used to print a line per snapshot, such as `history: refs/yamori/s/claude-…/7 b10d6149`, so a busy session filled the `yamori open` terminal and VS Code's Yamori output. Now one line comes once the snapshots stop for 10 seconds, such as `history: saved 17 snapshots of agent turns (1 Claude Code session)`. A snapshot that fails is still reported at once.

## 0.3.4

### Patch Changes

- 806535e: **The map shows what your agents did without asking first.** The browser map (`yamori open`, `yamori serve`) never read agents' session logs, and the command line had no way to turn that on. Now it reads this folder's Claude Code and Codex logs on this machine by default and says so once in the terminal. `--no-agents` leaves them unread. In VS Code, `yamori.agentWatch.enabled` is now on by default for trusted folders. The first time Yamori reads a repo's logs, it says so once, with **Never for this repo**. Turning the setting off stops it and goes back to asking per repo. Logs stay on this machine. Your AI CLI gets a session's requests and changes only while the map's agents panel is open, as before.

## 0.3.3

### Patch Changes

- d2ac4c1: **The local agent works on battery while the battery is at 50% or more.** It used to wait for AC power at any charge, so a laptop at 94% logged "local agent waits: on battery" every minute. Now it waits on battery only below 50%, or when it can't read the charge. It waits in Low Power Mode on battery or on AC (macOS's Low Power Mode, or a low-power profile on Linux). The map's agent settings and canvas-note status say what holds it, such as "Waiting · on battery at 42% (runs from 50%)" or "Waiting · Low Power Mode is on", not always "Waiting for AC power".

## 0.3.2

### Patch Changes

- 1962a77: **The local agent waits with one retry a minute, however much work piles up.** When memory, CPU or power kept the local agent waiting, each job that arrived during the wait checked the machine again and started a new once-a-minute retry, and the old retry was never cancelled. A busy agent session left many retries running side by side, until the map restarted. On one Mac, 18 of them each logged "local agent waits" every minute. Now jobs that arrive during a wait join it, and a single retry looks again once a minute.
- 31799d7: **A plan from Claude Code's or Codex's plan mode lands on the map step by step, as the plan says.** The map placed these plans by matching file names in the plan's Markdown. Each bullet became one step on the first file it named, so a bullet that changed three files showed one. A file named only as an example ("like `trace.py` finds the folder") became a step, and the word "new" anywhere in a bullet ("a new branch", "someone new to the topic") made a file new. On a real plan that names about 20 files, the map drew 9 steps: 5 right, 4 wrong, and 8 mapped files missing.
  
  Now one request to your AI CLI's quick model lists the steps: one for each file the plan changes, creates or removes, with a short title of what changes there. The model picks from the map's files that match names in the plan, and Yamori checks each one and finds its lines on the map. Files that aren't on the map are listed under "N changes not on the map", not drawn as new files. The plan appears once its steps are listed (up to a minute), and the answer is kept in `~/.yamori/plans`. The plan view says whether AI listed the steps or file names matched them.
  
  With no AI CLI, the Markdown is still read, with two fixes: a file is new only when the words beside it say so, and sections about branches and pull requests are not steps.

## 0.3.1

### Patch Changes

- 388df66: **The local agent no longer waits for memory a Mac already has.** On macOS the local agent counted only free, inactive, purgeable and speculative memory pages. macOS makes room by compressing memory and dropping cached files, which that count leaves out. On a 16 GB Mac in normal use the count stayed between 2 and 4.5 GB, so the agent kept logging "waits: 3.4 GB free, needs 5.0 GB" while macOS reported normal memory pressure and close to half its memory available. While memory pressure is normal, the agent now uses macOS's own measure of available memory (the share `memory_pressure` prints as free). Under warning or critical pressure the page count still applies.
  
  **A loaded model is no longer counted against itself.** After a job, Yamori's model server stays loaded for 10 minutes, and its memory no longer counts as free. The next job still asked for the model's full 5 GB on top, so it waited until the server stopped. While the server is loaded, a job now asks for 0.75 GB of headroom.

## 0.3.0

### Minor Changes

- 1860c48: **The map in your browser works from npm.** `yamori serve`, `yamori open` and the map an agent's session keeps available now work from `npm install -g yamori`, not only from the Yamori source checkout: the package carries the map page (`dist/map-host.mjs`, built from the extension's own page, and its KaTeX). A plain install no longer answers `yamori open` with "runs from the Yamori source checkout", and `yamori serve` sets up the local agent on its first start as the extension does. The copies of core inside the extension and the single-file binary still don't serve the map, and now say so plainly.
  
  **The start screen's gecko no longer throws in a browser.** On the **Map my system** screen, the waiting gecko measured the map outline with an array method a browser's element list doesn't have, so it failed quietly in VS Code and the browser map; it now keeps off the outline as meant. Saving a step's description also reads the edited text from the page again.

## 0.2.0

### Minor Changes

- 2124cc6: **The command line reads like a finished tool.** `yamori --help` groups commands by what you want to do (understand your project, connect your agents, the local agent, setup), with one-line summaries, short choices and defaults, and examples to copy; every command's own page has its usage, examples and the global options. Errors share one format, a red ✗ with the hint and the help page to read dimmed under it. `yamori doctor` shows sections with aligned columns, paths under your home as `~`, an AI CLI you don't have as neutral rather than a warning, and a summary line. Explaining, mapping and downloading show a spinner or a progress bar that redraws in place at a terminal, and plain lines elsewhere. `yamori find` at a terminal shows each hit with its code syntax-colored (Python, JS/TS, Go, Rust, Ruby, shell and the C family) under a line-number gutter; agents and pipes get exactly the text they got before. `yamori serve` opens with a short banner (address, project, data), `yamori watch status` and `yamori config get` list their values in columns, and a stage's input and output read as labelled rows. Output stays plain, within the terminal's width, when piped, with `--no-color` or `NO_COLOR`, and `--json` is unchanged.
- 0c579c8: **A code index for agents.** `find` now searches every function in the project, not the map's first 500 files: a SQLite full-text index (`code.db` next to the project's store) built once and kept current by file size and time, so a search no longer reads or parses the project. Parsing runs on worker threads that end when idle, so a long agent session stays small. `find` answers drop the JSON line at the end (17% of an answer), leave out code already sent in the same session, and a file path alone returns the file's outline. New `yamori find "<question>"` gives the same answer in a shell. `yamori mcp` starts in about a third of the time and memory: it speaks MCP over its own small stdio layer and loads tools on their first call. New `yamori hook install claude|codex` puts Yamori inside the agent's own loop: after each grep, the functions the matches are in (the likeliest whole); after each read, who calls it and what it calls. On 36 benchmark questions that cost less than no Yamori on both agents (Codex −11% priced tokens, Claude Code −2 to −5% cost) with the same or better answers.
- f4045db: **Connecting an agent adds Yamori's hooks.** `yamori mcp install claude|codex` and the extension's **Connect Claude Code, Codex & Cursor** now also add Yamori's grep and read hooks (to `~/.claude/settings.json` and `~/.codex/hooks.json`, next to your own), the part of Yamori that measurably saves agents tokens. `--no-hooks`, or the new `yamori.agentHooks` setting, registers the server only; disconnecting removes both. Codex asks you to trust a new hook once, in `/hooks`.
- b79180b: **Hooks send less when the agent doesn't use them.** Search answers stay in full until the agent reads code an answer already sent; from then on that session gets names and lines only. Read answers name callers and callees without their code, and a session gets at most 6,000 characters. Calls an agent runs side by side now share one budget. Side by side on 36 questions: Claude Code's extra cost with the hooks went from +4% to even (25% fewer tool calls, 5% faster), Codex keeps 3% fewer priced tokens, answers unchanged.
- 51c46e3: **The local agent catches up when it starts.** Changes made while neither the editor nor the browser map was open, say while Claude Code or Codex edited the project, are handled as soon as one opens: each mapped file that differs from what the local agent last saw is marked as a save would be (stale stages, stale local drafts, note updates and questions), and the commits made meanwhile are recorded under the newest one that touched each file.
- 208482d: Enable the local agent in trusted mapped workspaces. It comes with Yamori: on Yamori's first start in a trusted workspace, its runtime and model download by themselves (verified, with progress you can cancel); Yamori asks first only where the model could not run. Existing local servers can still be used.
- 5ff30e5: **The local agent comes with the browser map too.** Besides the editor, the browser map (`yamori serve`) now runs Yamori's local agent for its project. One works on a project at a time, however many are open: the editor's first, then the browser map's, and the next takes over when one stops. Agents' own Yamori sessions (`yamori mcp`) do not run it. From a terminal, `yamori serve` sets up the local model the first time, as the extension does: where it can run, the download starts by itself with progress, and Ctrl-C skips it; elsewhere Yamori asks first. What the first start settled is kept in `~/.yamori/config.json`, so this machine downloads or asks once, whether the editor or the terminal comes first. `{"localAgent": {"enabled": false}}` there turns it off outside VS Code, and VS Code's own `yamori.watcher.enabled` and `yamori.watcher.model` (user settings) are copied there, so turning it off in VS Code turns it off everywhere. The map's agent settings say where the local agent runs when another window or the browser map has the project.
- ed1c327: **New steps get real words, and the right stage, from the local model.** A function that joins the map with no AI call starts with its docstring or its name as its text ("Suggest"). With the local agent on and a model set up, it rewords such a step on your machine in a few everyday words, from the function's code and the step that calls it, when the machine is idle and on power. Then it checks which stage the step belongs in; if another stage fits better, the map asks you (**Move it** / **Keep it here**), and nothing moves without your yes. Words you wrote, or a refresh wrote since, and pinned stages are never touched; with no model the draft stays.
- 00265e2: **The map is there when you look, and the local agent works while you do.** Each agent's Yamori session (`yamori mcp`, for a mapped project) keeps the project's browser map available at `http://localhost:4820/`; it reads the project only on the first visit and calls no model while nobody looks. `yamori open` opens it (or serves it, when nothing does), `yamori serve --open` opens what it serves, and `list_stages` answers carry the `map` address for the agent to give you. Yamori's local agent now works only while a map of the project is on screen (a browser page, or the Project map or Your System panel in VS Code) and for 5 minutes after the last look; opening the map again catches up on what changed. The map's agent settings say so.
- 8fdd3c3: **The map stays true to the code, with no extra AI.** Each time the map opens and after every settled save, Yamori fixes what it can by itself:
  - steps follow their functions to new lines, renamed files and moved code;
  - deleted files leave the map;
  - new code joins: functions a mapped step newly calls, and new commands beside mapped ones (such as `@app.command`). Their text comes from saved pseudocode, a docstring or the name;
  - stages whose code changed only in comments or names are current again without a model call;
  - edits made while the editor was closed are marked when the map opens.
  
  Agents' edits reach the map as they happen through a new edit hook (installed with the others), editor open or not. **Compare a branch** no longer lists docs, tests and config as missing from the map.
- bedec04: **A new start for the map, and Yamori's geckos show the work while it maps.** Before mapping, the page says what Yamori will do in three steps (find the parts, map each part, open the map), with the places your code could start, about how many parts, the AI calls and tokens, and a large **Map my system** button, beside a field where a gecko rests next to the outline of a map. Pressing it wakes that field in place: the outline dissolves and the steps become a live checklist. Each gecko is one AI call at work (up to four at once) and goes to what that call works on: the stage or part on the map when it is drawn there (perched on its top edge, several in a row when several calls work on one part), otherwise a small tile in open space naming it ("Email helper › Answer") with the files that call reads, in turn. With no call a gecko rests; when a part appears on the map a resting one runs to it and glints. Under them on the **Map my system** card: "Finding the parts of your system…", then "Mapping parts: 2 of 8" and a bar. Tiles and resting geckos stay off cards, the panel and the timeline; with reduced motion nothing walks or cycles. Mapping AI calls now say what they work on (`about`: kind, part, stage, files), and the map's shell carries `mapping` (`phase`, `done`, `total`, `jobs`) while the whole system is being mapped.
- b5bdf96: **What a plan decided, as for a commit.** A plan from an agent's own plan mode now shows what you asked, what the plan decided on its own that your request didn't say (with what you asked about it, the plan's own line and the agent's own words), and why the agent says it chose something, in its own words. Yamori reads them from the plan's session log (your messages, and the agent's reasoning and messages before the plan: Claude Code's thinking text where its log keeps it, Codex's reasoning summaries). One request to your AI CLI's quick model per plan lists them, in a trusted folder only; code keeps an item only when its plan line is in the plan and its quote in the agent's words. With no AI CLI, its own "I'll assume …" sentences show. In the map's plan view (VS Code's Your System and the browser map) and VS Code's Plan tab.
- 17e8883: **Know when Yamori updates.** When a newer `yamori` is published, a command at a terminal ends with one line saying so and how to update this copy (`npm i -g yamori@latest`, `brew upgrade yamori`, or the latest binary). Yamori asks the npm registry at most once a day and says it at most once a day; never with `--json` or `--quiet`, in scripts or CI, or for agents. `yamori config set updateCheck false` or `YAMORI_NO_UPDATE_CHECK=1` turns it off. In VS Code and Cursor, which update Yamori by themselves, the first start after an update names the new version and its main change, with **See what's new**.

### Patch Changes

- 33849f4: **Old session lines are no longer taken for live ones at start.** When Yamori began watching a repo, the fallback poll or a folder watch could reach a log before the backfill read it: its old lines then counted as just happening, and the watch could say it was ready before they were read. The backfill now reads its logs first; the poll and folder watches pick up only what changes after.
- 37070c7: **Plan mode reaches the browser map.** A plan made in an agent's own plan mode (`/plan` in Claude Code, Plan mode in Codex) now appears in the browser map (`yamori serve`) as it does in VS Code, read from the agent's session log on this computer and opened on its own canvas. In VS Code, the **Your System** tab now opens it too.
- d30a109: **Agent sessions on Windows no longer stop loading.** Windows can give a log file an id too large for Yamori to read back, and the agent session list then failed. Yamori now keeps those ids within range and repairs ones it saved before, without reading those logs again.

## 0.1.0

First release of Yamori's core on npm.

- `npx yamori mcp`: an MCP server for Claude Code, Codex, Cursor or any agent, with seven lean tools (`find`, `explain_file`, `list_stages`, `get_stage`, `what_changed`, `add_note`, `propose_change`) whose answers fit a token budget. `--tools editor` keeps the extension's full set.
- `yamori` CLI: `explain`, `stages`, `stages generate`, `changes`, `config`, `doctor` and `mcp install <claude|codex|cursor>`, with `--json` output and exit codes for scripts.
- `openYamori()`: the typed API the extension and the CLI share. Reads never call a model; generating pseudocode or a stage map asks first.
