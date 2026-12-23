---
"yamori": patch
"yamori-vscode": patch
---

**Where each AI call's prompt comes from, traced through the code.** How it works and an AI call's card now show, for each part of what a call is sent (the system text, each named input, each tagged section of a template, the task), what its text comes from:
- a prompt file;
- a file it reads, with the newest real one;
- another AI call's answer, which opens that call's process with Back;
- a value a caller hands in;
- a setting;
- a helper that builds it;
- text written in the code.

The rows end in the model it all goes to. With a run's saved copy, each recorded part shows its sources beside its real text, and the whole picture is a click away. It is read from the code with no AI and nothing installed, by rules about how code builds text: values followed to where they are set, into the callers that hand them in, the functions that return them and the objects whose fields hold them; a helper that reads the file it is handed counts as reading that file; a model SDK called inside a helper is followed inside; `.format(name=…)` values are named inputs. Python, JavaScript and TypeScript are traced.

The call is drawn as a flow: **In** (each part, with its sources), lines converging on the **Model**, and **Out**: what comes back, then where it goes (the AI calls that use it and as which part, the files it is saved to) and, in plain words, what happens if it goes wrong. Text written in the code opens in the reader as the text it makes, not as code; a file the project doesn't have yet says so. Markdown in the reader is coloured: headings, bullets, bold, code, quotes, front matter, and a prompt's `<tags>` and gaps.

Fixed values show by name (`MONTHLY_COUNT = 3`), a part built by a helper shows that helper and the real sources inside it, and a part with nothing to show says why. In a template filled by name, rows that fill a gap show as that gap, values with no gap are marked "not in the text", and the reader lists what fills each gap.

A call whose run saved what it sent is drawn the same way: In lists each part as it was really sent, with its size and real text, and with where its text comes from beside it; only the badge says "Recorded in a run". A dict copied without some keys (`{k: v for k, v in d.items() if k not in {…}}`) is followed as that dict.

**Wrappers fold into what they wrap.** A step that only hands the work to a bigger step of the same stage (a tool or a command around the function that does it) is a small "via" tab on that step's box instead of a box of its own; one around a step of another stage says where the work goes. Read from the code: short, no AI of its own, hands back what that function returns.

**What an AI call sends back.** The Out card quotes what the prompt asks for ("Return a readable Markdown document…") and, when a run saved the answer beside its prompt, shows the start of the last real answer, which opens whole in the reader. "Where it goes" reads as rows: the input the answer becomes → the AI call it goes into, named by the input it lands in. Its title names the answer the way the code does ("A reading list"), and one or two plain sentences say what that is, written once by your AI CLI's quick model from the call's code and instructions only (never a saved answer; the docstring or the prompt's opening sentence without it).

**How it works opens on a one-screen Flow.** The process in the order of the code, one small node each: AI calls (model, what they make, from how many parts, retries and checks), decisions with their branches, checks in plain words, files saved; calls as foldable groups, a runner around one call sharing its header with its loop. A node opens its detail in place; "All details" shows everything as before.

**Stages and steps in the order they run.** A part's stages, and a stage's steps, are laid out in lanes: each starts where the work starts (a tool, a command, a route, or the box nothing calls), lists the boxes it runs in the order of the code with arrows between them, and names what else it uses. Boxes another tool or command starts sit apart, labelled with what starts them. A function handed to another as an argument, imported from another file, now counts as called.

**Wrappers around a runner fold too.** A tool that hands its work to a runner and returns what the runner gives (`return run_job(ctx, write_tool, topic)`) folds into the step it hands over, like a direct wrapper; a command folded into the same step joins that step's lane, so the lane says both what starts it (`tool …`, `command …`). A wrapper that keeps its box shows no AI of its own, only a dashed mark saying how many AI calls the step it hands the work to reaches.

**Pseudocode two ways.** A step's pseudocode opens **Plain**: pseudocode in plain words that opens with its ins (CALLED BY, GIVEN: each input concretely, with an example) and ends with its outs (RETURN to whom, part by part), with only what changes the outcome between (IF / OTHERWISE / FOR EACH, indented), naming things by what they are in the program from its callers, the lines where they call it and the types it is given; a line opens its code under it. Written once per version of the code by the AI CLI's quick model (trusted folders only, kept outside the repo). **Detailed, with code** shows the walkthrough beside one column of the function's code; pointing at a step lights its lines. The choice stays.

**Plain pseudocode comes in as it is written.** While the AI CLI writes it, the view says what it is doing (reading who calls it, asking, thinking, writing) with the seconds so far, shows the shape of the lines to come, and lets each line in as soon as it is written; the last one carries a caret. Lines already shown do not come in again, and motion is off for readers who ask for less.

**Where it sits, and why.** Above a step's pseudocode, a strip read from the calls shows what starts it, the steps down to it, its caller, and the AI model its result feeds; a box goes to the function it names, and Back (the arrow, Esc) returns to where it was opened from, hop by hop (map/where, no AI). Plain pseudocode is told the same and opens with a WHY line: the purpose the step serves in the whole program.
