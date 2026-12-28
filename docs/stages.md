# Your System (system map)

**Your System** shows how the whole project works: its **parts** (each workflow, agent, server or tool), the few **steps** each part goes through, and how the parts work together. It is written in plain words; the code is there when you ask for it.

It is Yamori's one screen, the same in VS Code and in the browser (`yamori open`). In VS Code, open it with the gecko at the top right of an editor, **Yamori** in the status bar, **⌘⌥P** (**Ctrl+Alt+P** elsewhere), or a folder's menu → **Yamori: Open System Map**. From a file it opens at the step you are in ([reading guide](reading.md)).

## Map it

Open the map and click **Map my system**. It says up front about how many small AI calls and tokens that takes. You never pick entry points:

1. Without AI, Yamori looks in every folder (two levels deep, so `agents/email` and `agents/sales` count separately) for functions that could start something: a function nothing else in its file calls, that reaches the most of the project, runs at startup, or is named like a starter (`main`, `run_*`, `*_loop`, handlers).
2. One cheap AI call reads those candidates with the files' AI notes, decides which are real parts, names them, and says how they connect ("the web server starts the email helper"). It can only choose among the candidates, so it cannot invent code.
3. For each part, Yamori builds its call tree without AI: from where the part starts, what each function calls and defines inside itself (tools registered in a function, handlers), across files, with each function's docstring. Then a small team of cheap AI calls, at low reasoning effort:
   - a **planner** reads the part's README and call tree (no code) and splits the part into 3–8 stages in the order the work happens, with the functions that do each one. A part driven from outside (an MCP server's tools, a CLI's commands) is ordered by the workflow its docs and tool descriptions describe;
   - **step writers**, one per stage and in parallel, read only that stage's code (saved pseudocode where Yamori has it) and say what each function does, with up to four details that matter when steering: decisions and limits ("keeps at most 5 sources"), fallbacks ("if the AI call fails, keeps every source"), which AI or prompt it uses, what it reads and writes.

   - **sub-steps**, built from the call tree without AI: under each step, the functions it calls (two levels deep), so inner logic such as a ranking or a judge is on the map even when the planner lists only the function that calls it. Plumbing (logging, tracing, settings, helper folders such as `utils` and `config`) is left out.

   - **scripts**: a Python file (or notebook) that does its work in top-level code rather than in functions is split into sections at its comments (`# download the data`, `# training loop`), and those sections are its steps, in the order they run. A small part may have just one or two stages.

   Every key behavior has a kind: **Decides** (a rule or threshold), **AI** (asks a model, and what for), **Asks you** (waits for a person), **Writes** and **Reads** (files, folders, services), **Loops**, **Fallback**, **Stops on error**, **Limit**.

   What each function does is saved against a hash of its code, so mapping again or updating reuses every unchanged function without a call. At most 4 AI calls run at once (`yamori.parallelRequests`).

   On a 49-file agent project (153 functions, 62 steps): 36 seconds and $0.017 to map, against 114 seconds and $0.016 for one big call; mapping it again reused 51 functions' descriptions and cost $0.014.

Mapping again with the same files makes no AI call. When files are added or removed, the tab offers **Update the map**; parts whose code did not change are reused. **Map the system again** at the bottom redoes the parts.

## Read it

The map is a graph you can pan, zoom (scroll or + / −) and **Fit**. Drag any box to move it; its arrows follow, and it stays there (per graph) until **Reset layout**. **⤢ Enlarge** fills the panel with it (Esc or **Exit full view** to go back), **✕** closes it, and dragging its bottom edge makes it taller. In full view, whatever you click (a step, a file) opens beside the diagram, and the search bar comes along:

- **Parts** are boxes with what they do and their steps in order. Arrows say how parts work together ("asks to price each invoice"); dashed arrows are code one part uses from another.
- **Shared code** (for example a contracts package several parts import) is its own dashed box, linked to every part that uses it. Click it for its files and how they use each other.
- Parts with no links sit in a row underneath.

Click a part to open it below the map. It opens on **Steps**: every stage as a column, its steps top to bottom with what they call indented under them, and key behaviors on every box (◆ decisions and ⚠ stop conditions written out, badges for AI calls, files written, fallbacks and more). Code shows what it is: a **class** is a rounded, tinted box headed by its name in large highlighted type (`LayerNorm`, `CausalSelfAttention`, so a model's layers are easy to spot) that holds its methods (those in the same stage) as rows you can click, with what it is built from ("Built from LayerNorm · Block") and dashed **part of** arrows from the classes it is made of, so a model's architecture reads as blocks inside blocks. Click a class (it says **▦ Made of N parts · click to look inside**) to see **Inside** it: the parts its constructor creates, top to bottom in the order its main method runs them (`forward`/`call` in a model, otherwise the method that uses the most parts), from **Goes in** to **Comes out**. Each part is headed by its type in highlighted type, with plain words for what it does: the step's description, the class docstring, a built-in note for common layers (PyTorch, Keras, Flax: Embedding, Linear, Conv, norms, dropout, attention, pooling, RNNs) or else what it is made of. A part repeated in a loop (`ModuleList([Block() for _ in range(n)])`) is drawn as a stack marked **× n**; a shortcut (`x = x + part(x)`, `out += identity`) is a **+ shortcut** arrow; key math between parts (softmax, attention, the loss) shows as small ∑ boxes; parts the main method never uses are listed last. A part that is itself one of the project's classes shows its own parts inside it, with **Look inside** to open it on its own (**GPT › Block**). It works for any Python or JavaScript/TypeScript class, not only models, and is read from the code without AI. **What it calls** switches to the step's call path.

For Python, **Inside** draws how data moves through the main method, read from its code: arrows show what feeds each part, a value combined with another (`a + b`, a shortcut like `x = x + attn(x)`) gets a small **+ add** box where two paths join, a part called under an `if` says **◇ Only when …** with the condition from the code (the other branch gets its opposite), a part called in a loop says **↻ Runs for each …**, a loop over a list of parts is that part, repeated, and a part read rather than called (a weight) says so. Reading a value's size or shape (`x.size()`, `len(x)`) is not counted as using its data. Arrows that skip rows go round the boxes. Each part shows the arguments it was made with, worked out where the code allows: the constructor's locals and default arguments, the class's fields, module constants, and a field of another class in the part's files when only one has that name (`config.n_embd` → 768 from `GPTConfig`), so **Linear (768, 3072)** and **Block × 12**; the toolbar says which defaults it used, since a run can pass other values. Click a part for where it is made and used (links to the lines); **▶ Step through** follows the data one box at a time with a sentence for each, built from the graph. A box that holds a project class lists that class's own steps in the order they run, with their conditions. JavaScript and TypeScript classes show their parts in the order they are used, with dashed arrows since only the order is known. A method elsewhere is headed by its class, highlighted, and its name (**ƒ GPT.generate**); script sections say **§ script section**; plain functions have no label.

Click a box and the diagram becomes that step's path, read left to right with arrows: the steps that lead to it (from any stage), the step itself, and what it calls, each box labeled with its stage. Its behaviors are listed below (beside it in full view). Clicking along the path only selects that box, so the layout stays where it is; **Show the path of …** re-centers on the selected box when you want its own path, and **← Whole part** goes back.

The search bar above the diagram finds steps as you type, for example `refund rules`: it reads what each step does, its key behaviors, function and file names, forgives word endings and one typo, and knows a few verbs that mean the same thing (select, pick, choose). Matched words are marked on the boxes, matching steps are outlined, and the diagram centers on the best one and traces how the part gets there. **Enter** (or ↓) goes to the next match, **Shift+Enter** (or ↑) back, **Esc** or **Clear** ends the search. Which step calls which comes from the part's call tree, built without AI.

**Files** is the second tab.

A part mapped by an older version of Yamori says so, with **Map this part again**; the top of the tab offers **Upgrade all parts**. Functions whose code did not change keep their saved descriptions, so this is mostly the planner's cost.

Inside a part:

- **Files** (the part's second tab): one column per step of the part, in the order the work happens, then the code it uses from other folders. The columns are the part's own mapped steps, not a fixed list; each file sits under the step that runs most of its functions, and its color strip shows every step it serves. The helper files the steps use are folded into one box; click it to show them. Colors are steps. Click a file and its links light up.
- **A file** shows what it is for, which steps of which parts use it, its pseudocode block by block when Yamori already wrote it (no AI call; each block's line range opens Read there), what it uses and what uses it, and its functions.
- **Documents and data** sit on a part's diagram: files its steps only read on the left, files they write on the right, each with its format (MD, CSV, PDF, JSON…) and a path pattern such as `{billing_root}/{month}/terms.md`, where `{name}` is filled in when the code runs. Yamori finds them in each step's code and the helpers it calls, with no AI. Click one for the steps that read and write it, the code lines, and real files in the project that fit the pattern; a step's details list the files it reads and writes.
- **A step** shows **How it works** as a diagram: its steps left to right, what each calls stacked under it, every box with its behavior badges and up to three decisions or stop conditions written on it. Click a box for all of that step's behaviors, with links to the line, Read and your terminal agent. The same steps are also listed in full under **All steps and behaviors as a list**.
- Part boxes on the map count their key behaviors, for example "14 AI calls · 49 decisions · 19 writes".
- **A step card** also shows what the stage does, takes and gives, and how; **Show functions** lists the code behind it, with **Move to…** another step. **Rename**, **Merge with…** and **Keep as is** fix the grouping; updates keep your changes.

### Navigate the zoomable map

The map is zoomable. Its toolbar switches between **Map**, **List**, and **Map health**. Press `/` to search for a job, stage, or step. Use the breadcrumbs to move up a level and **Fit** at the bottom to frame the current level. **Map key** explains the status markers and keyboard controls. Choose **Compare** to see a branch or pull request against its base.

### How parts call each other

At the system level, lines under the boxes show which part calls which. Yamori reads them from the code, with no AI, in any language it parses (Python, JavaScript and TypeScript, Go, Java, Rust) and in config files:

- **A tool call:** one part offers a tool (an MCP server's `@tool`, `registerTool`), and another names it in its code or config, such as a `pipeline.yaml` step.
- **A request:** a server offers a route (`@app.get("/api/topics/{id}")`, `router.post`, `HandleFunc`), and another part asks for a path that fits it, template strings included.
- **A command:** a part runs another's command, script or package entry (`package.json` bin, `pyproject.toml` scripts, `Cargo.toml`, `cmd/`, Makefile targets), even when the command is built from a list.
- **A file handed over:** one part writes a file another reads.
- **Shared code:** one part imports another's package.

Hover or focus a part to see its lines whole, and a card that says, line by line, what it does with each other part and what each does with it, the other part named in the sentence ("asks **Report writer** to write the weekly report (and 2 more)", "**Web app** starts **Command-line tool** with its “cli” command"). The words are the map's own for the function the call reaches, else its docstring, else its name in words; the calls behind a row show when you hover it, and pointing at a row lights only its line. The card sits in the right-hand column, or on the side of the map the part is not on. Solid lines are tool calls and commands, dotted lines requests, dashed lines files handed over, and thin lines shared code. When several parts offer the same name and the code doesn't say which one is meant, the line is faded and listed as one of several, never guessed.

**Files a part reads.** A part's and a stage's file boxes include the non-code files its code names: prompts, style guides, Markdown, YAML and JSON config, and data one part writes for another, with the other parts that use each one. **Read it** opens the file in a panel docked beside the map. Markdown shows as Markdown. YAML shows as a readable page: the comment at its top as an introduction, plain settings as label and value rows, and each list of entries (questions, checks) as cards, led by the entry's long text with its short fields as tags and the comment above it as a note. **As written** shows the file itself, coloured as code is; a YAML file the page can't follow (anchors, several documents) opens that way. Other files show with line numbers. **Open in editor** opens it in VS Code, Cursor or VSCodium.

### Find a process with search

Type what you want to understand in the search bar, such as `images` or `send invoices`. The first result is the process: the path across parts that does it, for example **Web app → Server → Command-line tool → Picture service**. Pick it and a panel docks beside the map, like Compare:

- **The stops in order:** each says how it is reached, in the same plain words as its line on the map (the call itself on hover), and the files it reads and writes. On the map, the stops get numbers and the rest of the map dims.
- **AI on this path:** every place the path asks a model, with the model, the setting that names it (open it at its line in the config), the prompt file and whether it gets text or a picture back. "Likely" means the setting was matched by its name, not followed in the code.
- **In plain words:** a short account of the path, written by your AI CLI's quick model. Each number in it goes to its stop.

**Processes named by AI.** Once per shape of the project, your AI CLI's quick model names the processes people use it for, such as "Make the visuals". It works from the calls Yamori found, in the background, in a trusted folder only. They come first in search results, marked **Named by AI**. The model only names them and picks their stops. A stop that isn't on the map is dropped, and what calls into a process comes from the code. The answers are kept in `~/.yamori/processes`, outside the repo, so the same map or the same path is never asked twice. Without an AI CLI, or in an untrusted folder, no model is asked: search still draws the path, and the panel says why there is no account.

### Past agent sessions

Yamori keeps what your agents' logs on this computer already say (Claude Code, Codex, Grok, and Antigravity's editor and CLI): what each session was asked, what it said, the commands it ran with the end of their output, and the files it edited with the lines it changed. It is redacted and capped as it is read; no AI is used and nothing leaves the machine.

- **In search.** From three characters, a **Sessions** group comes after the changes: the day, the agent and the matched words marked. Pick one and the session opens in the panel beside the map.
- **Opening a session.** With Yamori history's snapshots, it opens as versions. An older session with none opens on what its log says: what you asked, the files it edited (with lines added and removed) and the map steps they hold, the commands that failed and the problems found in it. File diffs need snapshots, and the panel says so.
- **Where you are.** In a part, a stage or a step, the panel beside the map has **Past sessions here (N)**, folded: the sessions that edited or read it, newest first, with what each was asked, how many files it edited, the commands that failed and the problems found in it. An edit counts for a step when its lines fall in the step; an edit whose lines the log does not give, and a read, count for every step of the file.
- **On a commit's card.** When Yamori asks about a commit, the card says which agent session it came from (`Claude Code, asked to “…”`), matched the way the timeline matches them. No line when no session matches, or two do.
- **On an AI call's card.** **Changed in past sessions** lists up to three sessions that edited its prompt files.
- **Older sessions.** The live view reads the last 7 days (`yamori.agentWatch.backfillDays`). With `yamori.agentWatch.indexHistory` (on by default), every older session of the repo is read too, in the background, a slice at a time; a live session still shows within a moment. Agent settings shows one line while it reads (`Reading past agent sessions · 67 of 223`). Cursor's sessions are not read yet. In the browser map, `YAMORI_AGENT_INDEX_HISTORY=0` turns it off.
- **For agents.** The `past_sessions` MCP tool answers the same from the stored sessions, read-only (see [MCP](mcp.md)).

<a id="worktrees-agents-working-at-once"></a>

### See who is working, and where

When agents work on two or more features at once, each in its own git worktree, the map says who is working, and a press shows what each is changing. With one checkout, nothing is added.

- **At first look** the map is only the system: each part's name and, in one casual line, what it does. Who changes what is seen when you press a job. When git cannot join two of the jobs, the gecko says that before you press anything, the parts of the clash are marked, and **Send to agent** is under its words: see [when git cannot join them](#when-git-cannot-join-them).

- **One line above the map** has the work happening now, then what stopped earlier: under `Now`, live-alerts, still working; under `Earlier today`, one-ui, done. How each stands has a dot in its own colour, and the project's own folder is outlined and marked `base`. A mark on a feature says it comes out wrong with another, that git cannot join it with another, or that they meet and nobody can tell; point at it for with whom. Before each name is the gecko of the agent on it, the one its messages have in the chat and the agents have at the foot of the map: Claude, Codex, Grok, Antigravity and Cursor each have their own. Point at it for the agent's name. Under **Now** an agent is at work, or waits for you; under **Earlier today** (or **Earlier**, past midnight) it stopped in the last 12 hours with work still open. The name is the feature's folder; the main checkout goes by its branch. Which parts it is in is on the map and on its card. The line is always one row, with what waits for you first; what does not fit is behind `3 more`. A checkout nobody is known to be working in, or whose last work was longer ago than that (a day, for a question that waits for you), is not on the line or the map; for 7 days after its last work, search finds it by name. How a feature stands is one of four:
  - **still working**: its agent has not finished its turn;
  - **waiting for you**: it asked something, or was stopped, and has no answer yet;
  - **tests failed**: it stopped, and its last test run failed;
  - **done**: it stopped.
- **Press a job** (its row, its lane on the history, or search) and every part it changes lights up; the others step back, still readable. No box says that it is changing: that is what the light and the gecko are for.
  - **It changes one part**: Yamori's gecko sits on that part and says what is changing, `summer is changing how big orders get cheaper.`
  - **It changes several**: each lit part has a small gecko and its own change in one line, and the gecko beside its button says how many.
  - Until the words are written, a lit part says `Reading what changes here…`; when they cannot be, `Something changes here. Yamori cannot say what yet.`
- **Press a lit part** for its story beside the map, with the map where it was. **Before** and **After** are meant to be read alone; **How it runs** tells the same change as it happens. Something added says that the old thing still happens, and that the new thing was added. What was before is never made up: `Yamori cannot tell what was true before.` Press the part again to go inside it; `← summer`, × or Esc goes back to the job, and from there to the project.
- **Inside a part**, a stage or a step a feature is changing carries that feature's name, a quiet mark; two there are both named, and pressing the names compares what each does.
- **Where two features meet**, one uses a step the other is changing, also when they changed different files and git can merge them. When that gives a wrong result, Yamori's gecko says so beside its button before you press anything. First the result a person would notice, `The receipt is wrong. A $5 order would print as $500.`; **Why?** adds what each side now does. Both parts light up and say what they do now and what they did, `A $5 basket now comes out as 500` and `Receipt says $500`, and a line between them carries what one hands the other. The wrong result also has a mark, so it is never told by colour alone. When nobody can tell, it is not said at first look: it is on the card of each, under `Where it meets winter`, and **Show both sides** shows it on the map. See [where two features meet](#where-two-features-meet).
- **The card** of a job has the gecko of its agent, the agent's name and how it stands under the job's name, and two tabs, one open at a time, each with all the room under them, also in a short or a narrow window. The arrow keys go from one to the other.
- **How it changes** opens first. For a job that changes one part it is that part's Before and After; for several, a sentence for the whole and what to press. The rest is folded, a press away:
  - **More about this change**: the rest of the account, each part with its one line, and what its agent decided on its own, until you answer that. On a part's story it is the steps that change what the part does: `New` is a new step, `Changed` one that does something else now, with what it `Did` under it. Click a step and the map goes to it, with [How it works](#ai-calls-and-models) open beside it; `← summer`, × or Esc brings the card back. **Look inside this part** opens the part. A step that was only tidied, or that only supports another change, is left out.
  - **The clash with winter**, **What goes wrong with winter** or **Where it meets winter**: what is known of the two, what happens next, and the manager's plan when there is one.
  - **Before it is joined**: [what to look at](#before-it-is-joined), and which could go first.
  - **What the map has no part for** is told in sentences, never step by step: `What it is changing is not on the map yet.`
- **Chat** is the other tab: the feature's conversation, as in a messenger: what was asked on the right, what the agent answered on the left, oldest at the top, each with its time. It opens at the newest message and holds the newest 200, with the mail agents sent each other through Orca. A task another agent gave through Orca is under `Another agent`, without Orca's own instructions. It is only the messages; `Claude’s session: what it was asked and what it changed` after the last one opens that page for the agent's session. Under the messages you can [answer the agent](#answer-in-the-chat). A conversation is on the card of the feature whose files its agent changed, wherever it was started; one that changed several features is split between them, each with the part about it, and one that changed nothing stays with the folder it started in.
- **Opening a feature** takes the map out of the part or step it was in and shows the whole project.
- **Going back:** **The project** brings the whole project back. The same row again, or Esc, does too; × puts the card away.
- **With no job shown, click a part** and the map goes inside it; the stage and the step where two meet say so there. Click the names on it for the same words on a card: the result, why, what each of the two does there now and did before, and git's own answer: see [when git cannot join them](#when-git-cannot-join-them). Others that meet there are behind `1 more`.
- **The history** starts folded to a strip while two or more features are being worked on, and the agents' logs wait at their tab. Unfold it to see each feature as a lane from the commit it was cut from, with its sessions and its agent's own task list; the 4 most recent are shown, and two that git cannot merge yet are tied by a dashed line.
- **Drag an edge** to give the map more room or less: the top of the history, from a thin strip to most of the page, and the side of whatever is open beside the map (a feature, the agents' logs, Compare, a process, a file, an agent). In a narrow window that panel is under the map, and its top edge is dragged. Tab to an edge and the arrow keys move it, Home and End go to the ends. The map always keeps some of the page, the parts keep their places, and the sizes stay until the page is closed.

Nothing on this screen changes a file, and a message goes to an agent only when you [send it](#send-it-to-an-agent) or [answer in its chat](#answer-in-the-chat). VS Code and the browser show the same.

**Where it comes from.** Who changes what comes from git and the map, with no AI. How an agent stands comes from its own log or, when Orca manages the worktree and is running, from Orca. A permission prompt an agent shows only in its terminal is not in its log, so outside Orca it reads as still working.

How a feature changes the system is written by your AI CLI's quick model, when you open the feature, in a trusted folder only: from the steps it changed, what its commits say, and what is new in its documents and settings. It leaves out tests, tidying and anything that changes nothing about how the system behaves. A sentence that names a file, a function or a path is dropped. The card opens with the first, the one that matters most; the rest is under **More about this change**. It is written once for a set of changes, at most every ten minutes while an agent works, and kept in `~/.yamori/worktree-accounts`, outside the repo; the last one is shown while a newer one is written. Until there is one, and in a folder you do not trust, the card says what the commits say, else what is written on the changed steps in the code. When none of it can be said in ordinary words: `How it changes the system is not known yet.`

Before, After, How it runs and the one line on a lit part are written together, in one question for the whole job, by the same quick model, once its steps have their words. The model has to say what kind of change it is (added, replaced, new, or only inside), and its words have to agree with that: something added must say the old thing still happens, something replaced that it no longer does, and How it runs the same. An answer that does not is refused and asked for once more; after that the steps' own words stand. They are kept in `~/.yamori/worktree-stories`. The casual line of each part is written once for all parts, kept in `~/.yamori/part-lines`, and again only when a part changes; until then, and in a folder you do not trust, the part's own summary is there.

What a step did and what it does now are one sentence each, written by your AI CLI's quick model from that feature's own code: only for what you open, only in a trusted folder, and kept in `~/.yamori/worktree-words`, outside the repo. It also says whether someone who uses the program would notice the change by itself, which decides whether the card lists the step. A sentence that names a function or a file is dropped. Only steps in a part of the map are asked about, 40 at a time, each part's most-run ones first, and shown as they come; 180 steps in all. A step is asked about once, and again only when it changes again. A step with no sentence says what its author wrote on it in the code, if anything. Until there is a sentence, the step says `live-alerts is changing this`, not what it does in the project. While newer sentences are being written, the last ones are shown. A step that was only tidied keeps the project's sentence and is left out of the card.

Whether two can be merged is git's own answer (`git merge-tree`, git 2.38 or newer), asked for each two features that change the same file or the same part. Work that is not committed counts. Nothing is written to the repository for it: git's scratch objects go to a temp folder that is removed, and no branch, index or file is touched. With an older git, nothing is said about merging. That git can merge two says nothing of whether they fit: that is the next part.

#### Before it is joined

What to look at before a job is joined into the project is worked out from what Yamori already knows, with no AI, and folded on the job's card: `Git clash with main. Main and live-alerts changed the same lines, so git can’t merge them by itself.` It is there when git cannot join the job with the branch it left, when its last test run in its agents' logs failed, or when a file it changed is in a sensitive area: payments and billing, sign-in and security, the database, release and deploy, a shared API or shared state. For each it says what it means and what to check. The area is told from where the files are, so it can miss one that is named otherwise. When there is nothing to look at, nothing is said.

**Fix with agent** opens a message with every reason and what is asked about each, for you to [send to an agent](#send-it-to-an-agent): work only in this feature, run its tests, do not merge or push, and say what you need to decide. When nothing is wrong and something is only to be checked, it is **Check with agent**, and the message asks it to change nothing.

#### Which could land first

**Which could go first**, under **Before it is joined** on a job's card, opens the landing order. It lists the features that are not joined into the project yet, in the order they could be: **Ready to land** has no clash, no open meeting and no failed tests, and its agent is done. **Still checking** was not compared with every other one yet. **Needs a decision** meets another feature, waits for you, is still being worked on, or its agent decided something on its own. **Blocked** has a clash or failed tests, and says which one to land first when that helps. In a group, those with fewer clashes and meetings come first, then by name. Click one to see it on the map. It is a suggestion: Yamori lands nothing.

#### Send it to an agent

Where something needs an answer there is **Send to agent**: in the gecko's words for two jobs git cannot join, at first look and with one of them shown, so it needs no fold opened and no scrolling, also in a short window; under its words when a meeting is shown on the map; in the fold of a meeting on a job's card; and in the landing order. Beside a manager's plan the message is about the plan. Under **Before it is joined** it is **Fix with agent** or **Check with agent**, and under what its agent decided, **Ask agent about these**. It lists the agents open in Orca, each with the folder it is in and how it stands, with the one whose work it is about chosen. The message is filled in, and yours to change. **Send message** puts it in that agent's chat, with where to look in the code added, since an agent has to find it and the screen names no file. The same message goes to one agent once, however often it is pressed. When it could not be sent the reason is said and your words stay; **Copy message** is there when no agent is open. An agent in a terminal is listed, but Yamori does not write there. Only in a folder you trust.

#### Answer in the chat

At the bottom of a feature's **Chat** tab is a line to write in, when an agent's chat is open in Orca in that feature's folder. Enter sends, Shift+Enter starts a new line. It goes to that chat exactly as you typed it, with nothing added, and once however often it is pressed; an agent at work reads it after what it is doing. It shows among the messages once the agent has read it. With more than one chat open there, you choose which. When it could not be sent, or Orca did not say, the reason is shown and your words stay. A line says so instead when there is nobody to write to: the agent is in a terminal, where Yamori never types, no chat is open there, Orca is closed, or you have not trusted the folder.

<a id="where-two-features-meet"></a>

**Where two features meet.** Two open features meet when they change the same file or the same part, or when one changed a step and the new or changed code of the other calls it, reads a value it writes, or reaches it through a caller. Two that do not use each other's work do not meet, a use that was there before and that the feature did not touch is no meeting, two things that only have the same name are none, a tidy that leaves the behaviour the same is none, and a change that has landed leaves it. It is read from the code with no AI, in Python, JavaScript, TypeScript, Go, Java and Rust, from work that is not committed too: only the features' changed steps and the callers and readers of those. No box moves for it.

Whether a meeting is bad is asked in this order, on the two put together as git merges them:

1. **It can no longer be called**: the step was renamed or taken away, or needs something the other feature does not give it.
2. **The old result is still expected**: the step gives something else now (another amount, another kind of thing, a part that is gone, an answer that comes later or can be empty), or a value or a rule changed, and the other feature was written for the old one. When both were updated to the same new behaviour, it is not bad.
3. **The tests of the two together fail.** In a trusted folder, a few seconds after the last change, the tests that use the steps they meet on are run on both features put together: in a scratch copy in the temp folder, at most six test files and a minute, with `node --test`, Vitest, Jest, Mocha, pytest, unittest or `go test`, as the project does. A failure counts only when the same tests pass in each feature alone. Passing proves nothing, and nothing is said of it.

**What the gecko says** comes from the same code. To say a result, Yamori works the changed step and the step that uses it through on small made-up numbers, as they are now and as they were: a basket of $5, a trip of 5 minutes. When a step cannot be worked through that way, the gecko says what goes wrong without an example. It names parts by their names on the map, never a file or a function.

- **It goes wrong**: the result, both parts in the colour of a problem with a mark on the one that comes out wrong, and what is handed over on the line.
- **Nothing can tell**: `One job is changing how Prices works out the delivery cost. In another job, Checkout uses that. Yamori cannot tell whether that would make a result wrong.` No result is given. Both parts are lit, quieter, and each says its side. It is never said to be safe. A test that uses the step is no meeting by itself; it is one when it fails.
- **They fit**: nothing is said on the map or on the cards. The names on the stage where they meet still say it: `Two jobs fit together. One job changed how Prices works out the delivery cost, and Checkout already goes by the new way, in another job.`
- **The map has no part for it**: it is on the cards of the two, and no part is lit in its place.

**Why?** is about this one meeting: what the changed step does and what is different in what it hands over, what the other part does with that, and what you can take from it (`Yamori has not found a wrong result here, and it has not found that the two are safe together. There is nothing here to approve or reject.`). The lit parts say the same. What a step does is what the map says of that very step, or what its author wrote on it, never of the step around it; what is different is told only when all of the change reaches what is handed over. When that is not known the gecko says so and puts nothing else in its place. What else a feature changes in the same part is on its card, not here.

#### When git cannot join them

Git's answer is about joining the code, and is kept apart from whether a result is wrong. When git cannot join two open jobs, the gecko says it at first look, before any job is pressed: `summer and winter changed the same lines. Git cannot join them.` Under it is what is known of the result, since a clash alone does not make one wrong: `Yamori cannot tell whether a result is wrong.`, or `This alone does not mean a result is wrong.` when the two agree otherwise. The parts both change stand out with a mark, with no words. It is said and marked as soon as git has answered, while Yamori is `still comparing the two`. With one of the jobs shown the gecko still says it, once, after what that job is changing. × puts it away; when a manager's plan comes it is said again. Jobs that git can join say nothing here. With a wrong result at first look the gecko says it whole: `Two jobs clash: summer and winter changed the same lines in Prices. Git cannot join those lines by itself. This clash alone does not mean a result is wrong.`

- A part can have both: the meeting tints it, the clash is its own mark and border.
- A part is marked when it holds such a file, also when the lines themselves belong to another part that shares the file.
- Git also gives up when one feature removed what the other changed (`faster changed what no-trips removed here`), or on something without lines, such as a picture. Then it says that instead.
- A clash the map has no part for is on no part: the gecko adds `The map cannot show where.`, or `The map cannot show all of it.` when some of it is marked.
- When the clash is all there is between two features, the card says `Git cannot join the work of two jobs. Yamori found no other place where the two meet.`
- When git can join them there is no mark, and with a meeting: `Git can join these two jobs. That only means the code goes together, not that the result is right.`

What a manager is doing about it is in the gecko's words too. All of what happens next is in the fold of the clash on the card of each:

- **A manager is running both jobs.** When the two are tasks of one Orca run, the agent that gave them out is their manager. If its chat is open, Yamori tells it once which two jobs clash, where, and which lines git cannot join, and asks it to plan how they go together and to talk to you. It says `The manager is planning how the lines go together, and will bring the plan back here.`
- **Its plan is back.** That is said before you press anything. **Read the plan** opens it beside the map: what each job changed, what the plan keeps, and what you need to decide. It is the manager's text, with no file named. Nothing has been joined; you answer the manager in its chat.
- **It brings none.** That is said, with the manager's reason when it gave one. Yamori makes up no plan.
- **No manager is there.** Orca is closed, the jobs are not of one run, or that chat is closed: nobody is told, nobody is started, and it says `You have to choose how they go together.`

One clash is told once: the same two checkouts and the same lines, however often the map is opened or by how many Yamoris. It waits until those lines stood still for about 20 seconds, and other lines of the same two are told at most every ten minutes. When git can join them, nothing is told. Yamori joins nothing, changes no file and starts no agent; it tells no agent that does one of the two jobs, and only in a folder you trust. What was told is kept in `~/.yamori/clashes`.

**Next** goes on to another clash or wrong result, and the marks go with it to that one's two features.

With more than one wrong result, **Next** goes to the others, each under `Another place where two jobs meet`. Only the parts of the one being told are lit. × puts it and its picture away until something else goes wrong there; the card of each still has it. The gecko's button still opens the canvas notes, and its words step aside while they are open.

An answer is kept until the features' files, their commits, the branch they left or the map change. The map watches those, so a save, a commit or a merge shows within a second or two. Up to ten features are compared with each other.

Orca is read with its own `orca` command (`orca status`, then `orca worktree ps`, and `orca orchestration inbox` for the mail), only while Orca is running and a few seconds apart at most; Yamori never starts Orca, reads no terminal and changes nothing there. It says two things there: a message [you send](#send-it-to-an-agent) to an agent you chose (`orca agent list`, then `orca agent send`), and, by itself, a clash to the manager of two jobs [git cannot join](#when-git-cannot-join-them) (`orca agent send` to its open chat, then `orca agent read` for the plan). Set `YAMORI_ORCA_PATH` to another path for the command, or to nothing to never look.

### AI calls and models

Yamori finds every place the code asks an AI model and every machine-learning model it builds or loads, from the code and config, with no AI. There's no button for it: it comes up as you search.

- **As you type.** When the search matches an AI call or a model, the hit stays in the search popover. The list beside the map stays shut until you pick a result, so it does not sit behind the popover. A match can be a model name (`gemini`), a setting (`planner.model`), a prompt file, a stage, or what the map says a step does ("image", "judge"). The parts and stages that hold them light up with their count, and the rest step back. Clearing the search turns the lights off. "ai", "prompt" or "model" lists everything in the popover; picking that row opens the list.
- **On the map.** A part or stage that holds AI calls or models shows a mark such as **AI 14** or **ML 1**. Clicking it lists that part's.
- **Each AI call** in the list shows:
  - its stage and function, or **Not on the map** when no step holds it. That's only when no box reaches it, such as a call made from a tool or a server route the map doesn't show: an AI call a box reaches gets its own box (see [Keeping the map true to the code](#keeping-the-map-true-to-the-code-with-no-ai));
  - the model and the setting that names it, which opens the config at that line. A model written at the call itself (`model="openai/gpt-5.2"`, or handed to a helper as `ask(text, "openai/gpt-5.2")`) says **written in the code**;
  - whether it answers with text, a picture or JSON;
  - the prompt files it is told by, and the files pasted into its message, such as a list of questions or a checklist. The card names them all on one line under the model, **Told by … · Pasted in …**, before showing each in full. Only a file that is the same on every run is listed by its path; a path with a folder that changes per run (one per topic) is not taken for one file.
- **Each model** shows its framework, what it is made of, the files its weights are saved to and loaded from, where it is trained and on what data, and where it is asked.
- **Calls that share one function.** When several functions send their prompts through one shared function and each hands it its own names or prompt (`ask_judge("tone", "article", …)` and `ask_judge("facts", "article", …)`, where `ask_judge` reads `judges/<name>/judge.md`), each caller is an AI call of its own, with its own prompt files and model setting. Its card says **Sent through ask_judge, which 3 AI calls share** and shows the files that call is told, found by following its values into the shared function. A function with a prompt of its own stays one AI call, however many functions call it. A function handed to a pool or a thread (`pool.submit(judge_tone, text)`) is followed too, so the values it is given are traced to where they come from.

Click a row for its card. The map moves to its stage.

**An AI call's card**:
- **How it runs.** The run told in three to five sentences by your AI CLI's quick model, from what starts it to what becomes of its answer. Each sentence ends with the numbers of the steps it tells; clicking them shows those steps on the map. The account is asked when the card opens, in a trusted folder only, and kept in `~/.yamori/run-stories`, outside the repo, so the same run is asked about once. Under it, **Every step, numbered as on the map** lists the steps themselves, found in the code with no AI (open at once when there is no account):
  - what starts it (a command, a tool or a route), and the steps from there down to the call;
  - what the step that runs it does just before it, with the inputs it hands the call (**gives it its section**), by the names the call's prompt gives them;
  - the call itself, then what runs after it on the way back up, and the AI calls that take its answer (**takes its answer as its summary**).

  Only the call's own part counts: a helper borrowed from another part, or a function with no box, is left out. Each step opens its box on the map. While the card is open, the map numbers the same steps on their boxes in run order, wherever you are: on the parts, on a part's stages, or on a stage's steps. A step folded into another box is numbered on the box that holds it. The call's box is ringed, a line joins each box to the next (dashed where steps of other boxes run in between), and the other boxes step back. **Show the run on the map** opens the level that holds every step and fits them beside the card.
- **In short.** Three to six points, written by your AI CLI's quick model, on what the call is told to do and the rules it is given. Each point has marks that open the lines it comes from.
  - The model gets the instructions with numbered lines, and a point that cites a line not in them is dropped.
  - The summary is asked when the card opens, in a trusted folder only. It is kept in `~/.yamori/ai-calls`, outside the repo, by the text of the instructions, so it is asked again only when they change.
- **What it is told.** Every piece of the instructions in the order sent, system text first, as plain text. Each piece says which function sends it, and the slots filled in when it is sent show as marks. **Files pasted in** lists the files put into its message.
- **Folders from the code.** A path such as `{templates_dir}/outline.md` is worked out from the code that names the folder: the property, constant or `__file__` expression behind `templates_dir` (`PACKAGE_DIR / "templates"`, `Path(__file__).resolve().parents[1]`, `os.path.join(os.path.dirname(__file__), "prompts")`, `path.join(__dirname, "prompts")`). When the code can't say, because the folder comes from config, it's the folder named like the setting (`templates_dir`: a `templates` folder). A path that still fits more than one file names none, rather than guessing.
- **Default paths.** A file a function reads from a default when its caller gives none (`path = path or PROFILE_FILE`, or `def read_profile(path=PROFILE_FILE)`) is that default's file, worked out from the code.
- **Values a caller hands in.** A checklist or rules object a caller loads from a file and hands in (`checklist.text()`) is traced back to that file. Inside `if kind == "review":`, `kind` is `"review"`, so `checklists/{kind}.yaml` is `checklists/review.yaml` there.
  - Instructions written as code (template strings, joined strings, Python triple quotes or f-strings) read as the text they send.
  - A prompt file shows whole.
  - Long pieces fold after 40 lines.
- **Who calls it.** The functions in its file that call it, by what they do, and the parts that reach it, in plain words ("Reached from Command-line tool, which asks it to write the weekly report"); the names are on hover.
- **Files pasted in.** The files its code reads into the instructions. Each opens in the reader.
- **Latest saved copy.** If the program saves what it sends, the newest saved copy, with its date:
  - a run's `NN-step.prompt.md` and the reply saved beside it;
  - or a JSON file's `prompt` or `messages` field.

  The card says whether the call's own code saved it, the file is named for the call, or it may come from another AI call of the same program.

**A model's card**:
- its parts, with sizes and a plain line for common layers (`wte: Embedding(50304, 768)`, `h: Block ×12`), and which config's defaults the sizes come from;
- where it is built, its weights loaded and saved, where it is trained, and where it is asked, each with its line of code and the line that uses the answer.

How a prompt is found:
- **A prompt built by the caller and passed in.** Found through the callers.
- **A prompt file loaded by name.** `load_prompt("review")`, through a constant (`AGENT = "review"`), by a path (`render("stages/plan")`), or by a name chosen into a variable.
- **Text set on `self` or `this` and sent later.**
- **A helper in another file.** Followed two calls deep.

Docstrings, SQL, HTML, dictionary keys and compared words are never taken for prompts. ML models are found by their base class (PyTorch, Lightning, Keras, Flax, Equinox, Hugging Face) or the library that builds them (scikit-learn, XGBoost, LightGBM, CatBoost, statsmodels, Hugging Face, ONNX Runtime, Transformers.js, TensorFlow.js), through the imports. A model saved by one script and loaded by another is one model.

### Pseudocode two ways

Above it, **Where it sits** shows the step in the whole program, read from the calls with no AI: what starts it (a tool, a command, a route), the steps on the shortest way down to it (folded; "Every way to it" opens them and the other ways in), the function that calls it, the step itself, and where its result goes: the AI model it feeds there ("gemini-x · gets it in what draft_part sends") or back to its caller. A box goes to the function it names: its box on the map when it is a step, else how it works beside the map (the place stays). **Back** (the arrow, Esc, Alt+←, or **← Back to …** beside the breadcrumbs) returns to where it was opened from, one hop at a time, and then goes up a level as before.

A step's pseudocode reads two ways, switched at its top, and the map keeps your choice:

- **Plain** (the first): pseudocode in plain words that builds a picture of the step. It opens with **WHY**: the purpose it serves in the whole program, from the ways a person gets to it and what its result becomes. Then its ins: **CALLED BY** (who calls it and when, by what they do) and **GIVEN** (each input, what it concretely is and where it comes from, with an example when the callers show one). Then only what changes the outcome, indented under IF, OTHERWISE and FOR EACH: the decisions and what each way leads to, questions to an AI model, when it stops, what it repeats or saves. It ends with its outs: **RETURN** to whom, one line per part of what goes back ("state: paid, or waiting when money is still owed"). No line only reads or copies values, and no noun is left vague ("the checkout's order", not "the run"). To say what things are, the model is given where the step is, what the map says it does, who calls it and the lines where they do, what it calls, and the project's own types it is given. A line opens its code under it. While it is written, the view says what it is doing (reading who calls it, asking, thinking, writing) and for how long, shows the shape of the lines to come, and lets each line in as soon as the model has written it. Your AI CLI's quick model writes it from that, once per version of the code, only in a trusted folder; it is kept outside the repo (`~/.yamori/plain-pseudocode`) and needs no pseudocode written first.
- **Detailed, with code**: the walkthrough step by step, beside one column of the function's code (its shared indentation removed) with each step numbered where its code starts. Pointing at a step or choosing it lights its lines there. On a narrow panel the column steps aside and a step opens its code in the side pane, as before.

### Stages and steps in the order they run

Inside a part, the stages are laid out in **lanes**, in the order the code runs them; inside a stage, its steps are too. A lane starts where the work starts: a box holding a tool, a command or a route ("Starts when asked to write report · the “run” command"), or, with none, a box no other box calls ("run_all runs these, in order"). From there Yamori follows the calls in line order, and a call into another box puts that box next, with an arrow, then walks on from what was called. A lane too long for one row turns back on the next, so the arrow at the turn is a short one down. A box another tool or command starts is its own lane, under the first, and names the boxes of other lanes it uses rather than repeating them; a box nothing starts or runs sits on its own. A helper three or more boxes share (parse a file, load the settings), reached from inside a flow, does not make its box the next one. Boxes in lanes can be dragged like any box; the lane's frame, title and arrows follow them, and those places are kept apart from the grid's. A part or stage whose boxes do not call each other keeps the grid. It is read from the code, with no AI; a function handed to another as an argument (`run_job(write_tool, …)`) counts as called.

### Wrappers fold into what they wrap

A step that only hands the work to one bigger function of the program (a tool, a command, a settings helper around the function that does the work) is not a box of its own when that function is a step of the same stage: it is a small **via** tab on that step's box (`via ▷ run`), and the tab opens its code. A wrapper of a step in another stage keeps its box and says **hands the work to** that step, which a click shows. It shows no AI of its own: one dashed mark (`→ AI 5`) says how many AI calls the step it hands the work to reaches. A function is a wrapper when it is short, asks no model and builds no ML model of its own, has a couple of rules at most, hands back what that function returns, or what a runner it hands that function to returns (`return run_job(ctx, write_tool, topic)`), or returns nothing and does not decide on it (like a command that prints it), and calls nothing else of a similar size in the same language. It is read from the code, with no AI.

### Logic everywhere, and whole processes

Every function's logic is read from the code with no AI: its AI calls, its ML models, and its **rules**, the decisions the code makes itself. Rules are choices (an if/else or early return that picks between outcomes), lookup tables, limits and thresholds, checks that reject or stop, retries and repairs, and work run at the same time. Plain guards (nothing there, wrong type, file missing) are not rules. Calls are followed into the functions they reach, four calls deep, so a step that calls a helper that asks a model holds that AI call too.

**Flow, first.** How it works opens on **Flow**: the whole process on about one screen, in the order of the code, one small node each. An AI call says what it is asked ("Asks AI to write a short summary of one meeting"; without the quick model, what the code names its answer: "Asks AI for a reading list"), its model and how many parts it is sent, with a mark when it retries and how many checks guard it. Which model answers is only said when the code names one; else it depends on your setup, and that is what it says. A decision is a few plain words ("Skips text that is too long") and, where its outcomes are short, what each case leads to. Code never stands here: a check only a programmer needs (a list's length, an empty value, a type, a path) is counted at the end of its group as "+3 small checks", which opens All details. A check that stops it says so in plain words ("Stops with an error: …"). A file it saves, and the calls these happen in, are groups that fold. A runner around one call shares its header (`plan_all › one › plan_part`), with "for each of parts, at once" when it runs it in parallel. Helpers that only prepare things are left out, and choices that only move values around count as small checks too. Where there is no AI on the way, the functions that decide something are the groups. A node opens in place: an AI call why it is asked and what its answer is for, then its in, model and out. No two of its checks read the same: each that has words of its own is a line, the same message in two places is said once, and the small ones are one pill ("3 limit checks") that opens to what each looks at ("How many steps there are; the limit is 12"); a decision what it means, what happens in each case, the values the file gives the names in it ("max text 4,000") and the step it is part of, still without code. What is only in the code is said to be only in the code, never guessed. From there **See the exact rule** goes to that step in **All details**, which shows every step and each condition as it is written, and the file and line open the code. The choice of view stays.

- **On every box.** Parts, stages and steps show **AI 7** (hover for the models), **ML 1** and **186 rules**, counting what their code calls. A step's AI mark shows how it works; a part's or a stage's lists its AI calls.
- **On every pseudocode line.** A line shows where it asks a model (**AI** with the model), uses one (**ML**), decides (**decides**, **table**, **limit**, **check**, **retry**, **at once**), or calls a function that does more (**→ AI**, **→ 5 rules**, which shows how that function works). A rule opens its cases under the line. A name like `make_report()` carries a dot for each kind.
- **In the Rules tab.** **In the code** lists all of it in line order, each with its line.
- **In the Explain pane.** A function opened from its name shows **Logic inside**: its AI calls, rules and the calls that hold more, each opening in turn.
- **Search.** "rules" or "decisions" lights the boxes whose code decides.

**How it works** draws one process as a picture in the panel beside the map, top to bottom. Open it with one click from a step's **AI** mark, a **→** mark on a pseudocode line, **See how it works** on a step's page, an AI call in the list or its card, or by typing a function's name in the search ("make report"):

- **In short.** One sentence on what it does, written by your AI CLI's quick model, with **show** to light the step it comes from; the rest of the account on request.
- **Starts from**, **Uses** and **Leaves.** The programs and functions that start it, and the files it reads and writes as tiles with the newest real one and when it was written. A tile opens in the reader. **Uses** names the file the trace found for each read (a shared helper's `judges/{kind}/judge.md` is this call's own `judge.md`, not the newest of any judge's), and every file an AI call in it is told, wherever it is read (a checklist its caller loads).
- **Decisions as forks.** A choice or lookup table shows each case and where it leads. A case that names a prompt file opens it.
- **AI calls as cards.** The model and the setting that names it, each prompt as a page with its first lines (a prompt file opens in the reader; text written in the code opens the call's card), the files pasted in, and on the answer: its retries, the helper it asks through, and the checks that reject it, with their message.
- **Recorded in a run.** When the program saves what it sends (a run's `01-plan.prompt.md`), the call shows the message it was really sent: a bar of where its words go, then one row per part in the order sent: the instructions, each `<skill name="…">` or `<knowledge …>` file, each input (`<structure>`, `<notes>`), the task. Each row shows its size, every file its text came from in the order they appear (instructions made of `judge.md`, then `tests.md`, then the stage's file name all three), whole names that wrap rather than cut, and, once per role, the helpers that made its parts. Only the files that call is told count, so a sentence another program's prompt shares is not credited to it. A row opens just that part of the saved copy in the reader, with the whole file a click away. The copy belongs to the call whose own words are in it: text only it sends, and none that only another call sends; a copy named for another call (`03-review.prompt.md`, a reviewer's) is that call's. No AI is asked.
- **In, the model, out.** Every AI call is drawn as the same flow. With a saved copy it is labelled **Recorded in a run**, and its In shows each part as it was really sent, with its size; with none, **Traced from code**:
  - **In:** what it is sent, one row per part in the order sent (the system text, each named input, each tagged section of a template, each piece of a prompt joined from pieces, named by its own label such as "Tone" or its first words), with what that part's text comes from on its left;
  - **Model:** lines from every part converge on it, with how many values could not be followed;
  - **Out:** what comes back, as a card under the model, named and explained from the code alone, never from an answer it gave: its name (the input other AI calls take it as, such as `reading_list`, else the function's name without its verb: `propose_ideas` → ideas), one or two plain sentences on what that thing is, written once by your AI CLI's quick model from the call's code facts and the start of its instructions (kept in `~/.yamori/ai-answers`, trusted folders only; without it, the function's docstring or the prompt's opening sentence), its kind (a picture, JSON, Markdown or text), what its prompt asks it to send back in the prompt's own words ("Return a readable Markdown document…") and, when a run saved the answer next to the prompt it sent (`01-plan.reply.md`), the first lines of its last answer, which opens whole in the reader;
  - **Where it goes:** one row per destination, read left to right: the input this answer becomes → the AI call it goes into (which opens that call's process), named by the input it lands in even inside a group of inputs taken over in bulk; and the files it is saved as, before the next AI call, even one step up;
  - **If it goes wrong**, in plain words: whether it asks again, and the error it stops with.

  A chip on the left can be:
  - a prompt file (**1 of N** when a rule picks between files);
  - a file it reads, with the newest real one;
  - **another AI call's answer**, which opens that call's process (**Back** returns);
  - a value a caller hands in;
  - a setting;
  - a helper that builds it;
  - text written in the code, its gaps marked.

  A fixed value shows by its name (`MONTHLY_COUNT = 3`). A part built by a helper shows that helper and the real sources inside it (files, settings, other calls' answers), not every helper on the way. A fallback (`research or "<none>"`) shows only when there is nothing else. A part with nothing to show says why: no caller hands it in, too many steps, or it comes back to itself. When a template is filled by name (`.format(brief=…, k=…)`), each row that fills a gap shows as that gap, and a value handed in with no gap in the text is marked **not in the text**: it is never sent.

  Every chip opens what it names. Text written in the code opens in the reader as the text it makes, its gaps marked, with what fills each gap listed above it and the code a link away. A file the project doesn't have yet says so there, with where it is read. With a saved copy, each recorded part shows the same sources beside its real text (**←**), and the whole picture is a click away. Without either (a call in Go, Java or Rust, or one the trace can't follow), the call shows its prompt files and the inputs filled while it runs, as before. The order and the values are only known when it runs.

Where each part comes from is traced through the code with no AI, by rules about how code builds text, not by project. From the call's prompt arguments (`messages`, `system`, `prompt`, `contents`, `input`, …, or the first value a wrapper is handed), each value is followed back:
- to the last time it was set, with every branch kept;
- into the callers that hand it in (up to three);
- into the project functions that return it (a few calls deep);
- to where an object's field is set, where the object is built (`Ctx(outline=…)`) or later (`ctx.plan = plan(…)`);
- to module constants, including imported ones.

A model asked on a line of the function that asks it (`reply = await complete(…)`) is that call's answer, and so is what a helper makes out of it (`parsePlan(reply)`), a field of it, or a piece of it (`plan.get(part)`). An object unpacked into a function's parameters (`draw({ prompt })`) hands in its keys. Text keeps what is filled into it: f-strings, template literals, `+` chains, `.join`, `.format(name=…)`. A helper that only reads the file it is handed (`read(path)`) counts as reading that file, named from the argument (`dir / "structure.md"` → `{dir}/structure.md`). A helper handed no prompt that calls a model itself is followed inside. Each input has a small budget of steps, and what can't be followed is counted, never guessed. Python, JavaScript and TypeScript are traced.

Saved copies are found by rules, not by project: a file the code writes whose name says what it holds (`prompt`, `messages`, `request`, `reply`, `completion`, `conversation`, `transcript`), or a JSON file whose real copies hold a `prompt` or `messages` key. A copy is read as messages under `### system` / `### user` headings or a JSON `messages` list, else as one prompt; it is cut into parts where it wraps them in tags (`<structure>…</structure>`) or starts a capitals heading. A program that saves its prompts some other way (a logging library, a database, a tracing service) shows the traced picture.
- **Calls on the way to AI** are lanes that show what happens inside; **Start here** makes one the start. Helpers that only prepare things fold into a row of chips, and a chip opens what it does. A helper that makes a piece of text (it returns `f'<skill name="{name}">…'`) is shown even without rules, marked as a page with how many parts of the last prompts it made; opened, it shows its template with the gaps it fills marked, beside one it made last run. Work run at the same time says so first. **Back** returns the way you came.
- **Names.** A function nobody described gets a few words from the same quick model (in italics, marked **AI**). So does one whose only words are a comment in the code: that was written for developers, and stands only until the model has said it plainly. Everything the model explains here, a process, an AI call, its answer or a function in plain words, is asked for in one voice (`friendly.ts`): a friendly dev answering a founder, who says what a thing is, why it is there and what it changes, names which keywords or what is merged, and leaves out what the code doesn't show. Labels with words only a programmer knows are dropped. The model gets the process's outline as found in the code, numbered; a sentence or name pointing at a line that isn't there is dropped. The same answer gives each decision its few words and a sentence or two on what it means, marked **AI**; words with code in them, or with a number or a quote the rule itself doesn't have, are dropped, and what it calls a technical detail is counted as a small check. Without the model, a decision says only what can be said without code. It is asked when a process is shown, in a trusted folder only, and kept in `~/.yamori/process-stories`, outside the repo, so it is asked again only when the code changes.

Decisions are found in Python, JavaScript and TypeScript. Other languages show their AI calls and models.

**Keeping up with changing code.** Saves, outside edits, commits and checkouts reach these marks and pictures by themselves, with no AI. The map never waits: it shows what it worked out last while a new copy is made in the background, one run at a time, with the edits made meanwhile folded into the next. Each file's own results are kept by its text, so a run after an edit reads only the files that changed: about half a second after one edit and about a second after a 50-file commit on a 500-file project. Then the marks, the AI list and an open **How it works** catch up, keeping what you opened; its account isn't asked again for every edit and says so when it was written before the last change.

Open **Agents** in the toolbar to change this project’s provider, model ID, and speed preference for new step pseudocode. **Refresh** checks provider sign-in without making an AI request.

**Map health** shows how much code is mapped, which stages are current, and where explanations or source links need attention. **Open on the map** takes you to that job. Expand **How scoring works** to see what each score measures.

Open a class to see its methods and pseudocode above the diagram. Select a part to see where it is created and used. In a narrow panel, the details appear below the diagram.

A step opens on **Rules**. See the decisions, checks, settings, and effects that shape the outcome. JavaScript and TypeScript steps can show simple source-backed fallbacks and validation rules as condition and outcome pairs. Open **Pseudocode** for the execution walkthrough, including inputs, returns, and steps. Click a pseudocode line to see its source in a side panel, with matching source lines highlighted when a line link exists. Choose **Expand block** for the entire block or **Open in editor** to jump to the source line. The browser map detects VS Code, Cursor, or VSCodium. Click a linked function name to see its purpose, mapped details, and any saved pseudocode in the same panel. Press **Esc** to close the details and return to the name you selected. **Describe** writes only the selected function and highlights the source lines behind each step. Yamori reuses the walkthrough when that function’s source still matches, even after edits elsewhere in the file. When Yamori finds a literal Python rule list, expand a check to see its reported outcomes, branch conditions, and numeric limits where available. **Settings used** shows the settings referenced by the step and any literal number or boolean found in a nearby `config.json`. A run can supply other values.

Open **Value flow** on a mapped step. Pick a variable or field to see where it comes from, which conditions and fallbacks affect it, and where it is used. Select a card in **Comes from** or **Goes to** to highlight its source. Use **Follow** to trace a connected value, then use the breadcrumb to return. In a pseudocode line’s source preview, choose **Follow a value** to start with the values on those lines. **Show all values** returns to the full step. The browser map and VS Code use the same local analysis for Python, JavaScript, and TypeScript. Calls and expressions that cannot be traced reliably show where the analysis stops.

Yamori is the gecko on the map. Open a step or select its note icon on the canvas to see one linked piece of logic at a time. Each pin starts with what happens in plain language. Drag it by the grip to move it, use the arrows to browse other notes, or choose **Tell me more** for extra detail when there’s more to explain. Click an underlined variable or a file chip to see its source. Yamori previews matched text files in the note and links to the code that supplies the value. Choose **Show code** for the cited source. From **Value flow**, choose **Ask Yamori about** a value to narrow the notes to that value. **Agents → Canvas note activity** shows what Yamori has checked. Yamori writes notes on this device during editor idle time when power, memory, and CPU allow. Notes attach to verified source relationships and persist separately from your code.

Choose **Request a change** on the step or on an individual check. **Save for agent** adds a to-do to the stage notes. **Preview change** uses one model request and shows what it proposes. In the editor extension, you can apply the preview and undo it. **Pseudocode** keeps the linked explanation available in its own view.

## Chat, plan and change things in the terminal

**Yamori: Chat with Your Agent in the Terminal** opens the agent Yamori uses, in the VS Code terminal. So do a question about selected code, a note on a plan step, and approving a plan. It stays open while you work; with Claude Code the same conversation resumes after VS Code restarts.

The session is connected to Yamori and knows what you are looking at: the file, line and selected text in the editor, and the part, step or file you selected on the map (MCP `get_view`). So "why does this retry?" works without naming the file. It reads the map and your notes (`list_stages`, `get_stage`), puts plans on the map (`save_plan`), and can bring a part, step, file or plan into view in Yamori (`show_in_yamori`).

**Plan mode works too.** A plan made in the agent's own plan mode (`/plan` in Claude Code, Plan mode in Codex, Grok's plan mode, Antigravity's implementation plan) opens on the map by itself, in its plan view. This covers the session Yamori started and any other session of those agents in this project folder. The browser map (`yamori serve`) does the same. None of the agents calls `save_plan` in plan mode:
- Claude Code ends with `ExitPlanMode` carrying the plan, and Codex with a `<proposed_plan>` block.
- Grok writes `plan.md` in its session folder, then calls `exit_plan_mode`.
- Antigravity writes `implementation_plan.md` in the conversation's folder and asks you to review it. Its links into the project read as file paths, with their lines.

Yamori reads what is new in those sessions on this computer (`~/.claude/projects`, `~/.codex/sessions`, `~/.grok/sessions`, `~/.gemini/antigravity` and `~/.gemini/antigravity-cli`) every few seconds.

**Its steps.** One request to your AI CLI's quick model lists the plan's steps: one for each file the plan changes, creates or removes, with a short title of what changes there. A bullet that changes three files becomes three steps. A file named only as an example ("the way `paths.py` finds the folder") and sections about checks, branches and pull requests are not steps. The model only picks: it gets the map's files that match the names in the plan, each file it gives must be one the plan names, and Yamori finds the lines on the map (a line the plan gives, then the function it names, then the whole file). A file that is not on the map shows under **N changes not on the map** in the plan view, never as a new file. Yamori asks before the plan goes on the canvas (up to a minute), so its steps don't change after it appears, and keeps the answer in `~/.yamori/plans`, outside the repo. This runs in a trusted folder only. The plan view says **listed by AI** or **matched by file name** next to the step count.

With no AI CLI, or when it fails, Yamori reads the plan's Markdown without AI:
- each item that names a mapped file (`model.py`, `src/a.js:40-60`) becomes a step on the first one;
- items under a heading that names a file belong to that file;
- a function or class the item names (`Block.forward`, **GPTConfig**) gives the lines;
- a file the words beside it say is new ("New `cache.py`", "`cache.py` (new)") is a proposed file;
- items that say to leave code alone are kept but marked skipped;
- context, assumptions, verification and where-it-goes (branch, pull request) sections are not steps.

**What the plan decided, as for a commit.** Next to the plan's steps, Yamori shows what you asked, what the plan decided on its own that your request didn't say (each with what you asked about it, the plan's own line, and the agent's own words), and why the agent says it chose something, in its own words. It reads them from the plan's session log: your messages before the plan, and the agent's reasoning and messages on the way (Claude Code's thinking text where its log keeps it, Codex's reasoning summaries). One request to your AI CLI's quick model per plan lists them, in a trusted folder only, and Yamori keeps an item only when its plan line is in the plan and its quote in the agent's own words. The answer is kept in `~/.yamori/problems`, outside the repo. With no AI CLI, the agent's own "I'll assume …" sentences show instead. Facts, not verdicts: nothing is judged.

A plan the agent also saved with `save_plan` is not added twice. Turn this off with `yamori.agentPlanMode`.

**Approve & implement.** In VS Code, the plan view's button sends the approved plan to your agent in the terminal: it reads the steps and your notes, makes the changes, and runs the checks. Rejected, skipped and finished steps are left out. It needs a trusted folder. **Yamori: Open the Plan** (**⌘⌥⇧P**, **Ctrl+Alt+Shift+P** elsewhere) opens the plan view again. The browser map has no terminal, so there you tell your agent yourself.

## What changed

When an update finds that what a step does changed, it writes one plain sentence about it
(for example "Replies are now sent twice when the first try fails") to the change log in your
notes, under `Changes/`. There is nothing to approve or reject: the map moves on to the code as
it is, and the next change is compared with this version. Commits show in the timeline under the
map, and **Yamori asks** tells you about the ones that change how much of the program behaves
(see [Yamori asks](yamori-asks.md#yamori-asks)). Renames, formatting and refactors that keep
behavior are not written down.

## Notes and Obsidian

Notes connect to Obsidian with nothing to set up:

- If the project folder is inside an Obsidian vault, notes go there.
- Otherwise, if Obsidian is installed, they go to the vault Obsidian has open (or opened last), found in Obsidian's own list of vaults.
- Otherwise they go to `.yamori/notes/` in the project.

A repository has one folder in the vault, named after its main checkout, however many git worktrees it has. Each worktree has a map of its own branch, so only the main checkout writes that folder (in a bare repository, the worktree with the default branch checked out). A linked worktree keeps its notes in its own `.yamori/notes/`, out of git, and is never asked to move them; they go when the worktree goes. Folders that worktrees made in the vault before are left as they are.

When the notes folder changes (a vault set or chosen), the map asks first, and Yamori writes no notes until you answer: **Move notes** copies the notes you wrote in into the new folder (where both folders have your text in a note, both copies are kept), Yamori's own notes are rewritten there in place, two logs of the same day are joined into one, and the old folder is renamed, not deleted; **Keep where they are** leaves them and writes the new folder right away.

Notes update by themselves: when you open Yamori, save code, map, or ask your agent. The top of the Your System tab says where they are and when they last synced; click it for the folder, **Open in Obsidian** and **Show the folder**. **Update** also says what it did, including when nothing changed. `yamori.obsidian.vaultPath` picks a vault by hand; `yamori.obsidian.auto` turns the search off. VS Code shares the vault you pick with the browser map (`yamori open`, `yamori serve`) and your agents through `~/.yamori/config.json`, so they all write the same notes; without VS Code, set it with `yamori config set obsidianVault <folder>`.

In the vault, under `Yamori/<repo>/`:

- `System.md`: how the whole system works, a diagram of the parts and how they work together, and what happened lately. Rules you add here apply to every change.
- `<Part>/<Part>.md`: what the part does, a diagram of its steps, and what it works with.
- `<Part>/<Step>.md`: what the step does, takes and gives, how, its files, and its **History**: every change Yamori found, what you decided and why, and every request you made there. The code references are in a folded box.
- `Code/<path>.md`: one note per file the map uses, with what it is for, which steps use it, what it uses and what uses it, and its classes. Obsidian's graph view then shows the real structure of the project.
- `Inside/<Class>.md`: one note per class made of parts (up to 80, the map's own first), read from the code without AI, the same as **Inside** in the panel: a top-to-bottom Mermaid diagram of how data moves through it (parts with the arguments they were made with, joins as circles, conditions on the arrows), the flow step by step in sentences with links to the lines, its parts linking to their own Inside notes, and the classes it is part of. Part notes list the Inside notes of their classes. The notes follow the code: what classes are made of is read again in the background when the mapped files change (cached by their content), then the notes are written again.
- `Changes/YYYY-MM-DD.md`: what changed, what you asked for, what you decided, and why. Yamori only adds to it, between its markers; what you write below stays.

You do not have to write anything: Yamori records changes, decisions and requests by itself. Notes you add are kept and read by your agents.

Yamori rewrites only its own description, between `<!-- yamori:start -->` and `<!-- yamori:end -->`; everything under **Your notes** is yours and is never overwritten. Renaming a step in its note's front matter renames it in Yamori. Notes of steps that no longer exist move to `_archive/`; notes you created yourself are never touched. Writing and reading notes never calls AI.

## Updates and cost

Looking at what the map already holds calls no AI: it reads `.yamori/yamori.db`, the pseudocode cache and the notes. Plain words the map doesn't have yet (an AI call's summary, what a changed step does in a feature, a commit's card) are asked of your AI CLI's quick model when you open them, once per version of the code, in trusted folders only.

After you save a file, Yamori compares its content hash. Only steps with code in that file are marked as changed, about a third of a second after saves stop (8 s after the last save while an agent edits several files, so a function it moves between files is never caught half-way; at once when it says it is done); the map shows the change within about half a second. Once the project has been quiet for 45 seconds (or at once when an agent says it is done), each affected step gets one cheap AI call with the step and the before/after of its changed functions, never the whole system. A source excerpt of one function is sent only when that file has neither current pseudocode nor a current AI note. Nothing runs during a git rebase or merge.

- `yamori.stages.autoUpdate` (default on): turn off to wait for **Update**.
- **AI use** (top right) lists every call today: what it was for, model, input, cached and output tokens, and cost.

### Keeping the map true to the code, with no AI

Before any of that, Yamori fixes what it can by itself, each time the map opens and after every settled save:

- **Lines.** A step whose function moved within its file points at its new lines.
- **Moves and renames.** A step whose function left its file (a renamed module, a split) follows it, found by git's rename detection or by its unchanged code. Its stage is marked only if the code itself changed.
- **Gone files.** A deleted file no step uses leaves the map's file list.
- **Gone functions.** A box whose function is gone from the code (deleted, renamed or split in two) is replaced by the new functions of its file that a box now calls or hands over, in its place. With none, the box leaves the map. Only a function the map has read is ever taken off, and never because of a file that reads as empty.
- **New code joins.** Some new functions join a stage with no AI call:
  - A function a mapped step newly calls joins that step's stage, right after it. So does one the step hands to another call to run: `pool.submit(work, …)`, `Thread(target=work)`, `map(work, items)`, `partial(work)`, `.then(work)`. A handed-over name counts when the function is defined in that file or imported into it, and not when it's a parameter or a variable of the same name.
  - A new command or route beside mapped ones joins its nearest neighbour's stage. That covers a decorated function such as `@app.command`, or a public function in a workflow's entry file.
  - **Every AI call gets a box.** An AI call a mapped step reaches joins its stage under that step: when the step calls it or hands it over, and through private helpers that have no box of their own. That holds even if it existed when the map was made, and past the usual limits on how many functions join at once. One defined inside a box's lines is already shown in that box. When the map works out its AI calls again (after a change) and finds one without a box, it runs this catch-up once more, so a call split in two gets two boxes.

  The step's words come from the function's saved pseudocode, else its docstring, else its name. It keeps those words until an update of its stage rewrites them. Words you wrote, or a refresh wrote since, and pinned stages are never touched. Any other function that already existed when the map was made was left out on purpose and is never added. Private helpers, one- or two-liners and nested closures stay inside their caller's step.
- **Comment-only changes.** A stage whose steps changed only in comments, docstrings or a renamed local name or parameter is current again, with no AI call.
- **Edits made while the map was closed.** An agent or git changing files with the editor shut marks the right stages when the map opens.

**After an edit, only what it reaches is worked out again.** How the parts call each other, the AI calls, their traces and the logic marks are read again in the background a third of a second after each save, with no AI. The page then asks again for the AI list and the logic marks it holds; when neither changed, only a short tag comes back and nothing is drawn again. Each file's text is read from disk only after it changed (its size, times or inode moved), and what was worked out from it is kept. A file's AI calls and an AI call's trace are kept with every file and lookup they came from: a function's callers, the functions of a name, where a field is set, the part a file belongs to. They're used again only when each of those gives the same as before, so a result is never kept past a change that could alter it. A path traced into a prompt is kept with the files and names it was worked out from. On a project of about 500 code files one edit takes about 0.2 s to catch up; on a made-up one of 8,000, about 0.45 s. The browser map reads only the files that changed into its code graph; a new file reads the whole folder, so which files the map holds stays the folder read's to decide.

**Opening the map again reads what it kept.** What the map works out from each file's text (its code facts, file reads and writes, decisions, calls and flows) is kept on disk by the text's hash, in the map's folder for the project (outside the project). A map opened again, or a branch switched back, reads those instead of parsing the files. They're kept in a folder for the version of the code that wrote them, so a newer Yamori never reads an older one's. Files no text has used in two weeks, and older versions' folders, are removed. **A first read uses several cores**: the browser map and `yamori` parse many files at once on up to four threads (the VS Code extension parses on its own thread). **Every code file up to 10,000** is read, so a large codebase's wiring, AI calls and logic are complete; docs and data files fill what's left of 500 files, as before. On a project of about 500 code files, opening the map again takes about 0.5 s to rebuild its wiring instead of about 1.9 s.

With `yamori hook install` (or **Connect agents**), your agents' edits reach the map as they happen (every agent but Cursor), through the same steps, even with VS Code closed. A background worker does it, so the agent waits for nothing and gets no extra tokens.

**Compare a branch** lists what the branch changed that is not on the map. Docs, tests and config are never on the map, so they are counted in one line instead of being listed.

Changing the AI model or Yamori's prompts does not redo the map by itself.

## Agents (MCP)

**Yamori: Connect Claude Code, Codex, Grok, Cursor & Antigravity** registers Yamori's MCP server with Claude Code, Codex and Grok, with Cursor (`~/.cursor/mcp.json`) when Cursor is installed, and with Antigravity (`~/.gemini/config/mcp_config.json`, read by its editor and its CLI) when it is installed. Agents are shown fourteen tools, built to replace a search-then-read loop rather than add to it:

| Tool | What it returns | Cost |
|---|---|---|
| `find(query, limit?, code?)` | Where or how something happens, in one call: the best-matching functions, classes or script sections, each with file:lines, what it does, its part and step, and its source lines. A question in plain words or an exact name | no AI |
| `list_stages(workflow?, detail?)` | Without arguments: what the system does, its parts, how they call each other (from the code, such as "Server → Command-line tool: runs cli"), and the system notes. With a part: its steps in order, the parts that call it and the parts it calls | no AI |
| `get_stage(workflow?, stage, detail?)` | A step's functions (file:lines, what each does) and the system, part and step notes as constraints. From the code: who calls into the step, what it calls, the files it reads and writes with the other parts using them, where it asks a model (the model, the setting that names it, the prompt files it is told by), and how many AI calls and rules its code holds; `detail: "full"` lists each step's AI calls, rules and calls on the way to a model | no AI |
| `read_source(path, start_line?, end_line?, symbol?)` | Numbered source lines; `symbol` reads one function or class | no AI |
| `file_info`, `get_pseudocode`, `get_view`, `get_plan` | One file's definitions and links; its pseudocode; what you are looking at; the current plan | no AI |
| `pseudocode_guide` | How to write pseudocode Yamori will accept | no AI |
| `add_note(workflow?, stage, text)` | Appends to the step's notes | file IO |
| `save_plan`, `show_in_yamori`, `done()`, `save_pseudocode` | Plans onto the canvas, bring something into view, end of an editing run (each changed step updates once), pseudocode for files with none | file IO |

How parts call each other comes from the copy the map saved the last time it was open (`yamori open`, `yamori serve` or VS Code), so the tools stay read-only. A map not opened since this version gives no such lines.

`list_stages` and `get_stage` answer in brief text by default. `detail: "full"` returns every field as JSON, including behaviors and cached pseudocode. Long answers are cut at a line with a hint on how to ask for less. Read tools are marked read-only (`readOnlyHint`), so clients can run them without asking.

Older tools stay callable by name but are not listed: `what_changed`, `propose_change` (one cheap AI call, rate-limited), `search_name`, `find_symbol`, `search_pseudocode`, `project_map`, `start_here` and the git and conversation tools.

**Measuring it.** `scripts/bench-mcp/` runs the same read-only questions with Claude Code and Codex in three setups: without Yamori, with it, and told to start with `find`. Each answer is graded against expected file and function names, and the report gives tokens, time, tool calls and accuracy for each. It spends real tokens on your own sign-ins and is not part of `npm test`:
```bash
node scripts/bench-mcp/run.js --tasks my-tasks.json --reps 2
node scripts/bench-mcp/report.js
```

## Storage

**A click comes first.** What you press is answered before the work Yamori does on its own: reading past sessions, comparing features and looking for clashes go in short pieces and wait while a click is answered. Opening a feature's card reads its changed steps ahead, one at a time and on this computer only (no AI is asked), so pressing one shows it at once; a file is parsed once for all its steps, and a step says what is known while its part's calls are still being read.

`.yamori/yamori.db` (SQLite, git-ignored) holds the parts, their steps, how parts connect (with the calls between them, the AI calls with their prompts and the ML models that Yamori found in the code), file hashes, the review queue and the AI-use log. It is derived from code and can be deleted; your renames and merges are the only edits it keeps. The Your System tab needs the editor's built-in SQLite (VS Code 1.101 or newer).

Links from notes into the code use `vscode://cowana-ai.yamori/open?file=<path>&line=<n>`.
