# Yamori asks, trust marks and Yamori at work

Yamori keeps the map true to your code with no model, and asks your AI CLI's quick model only
for words: a commit's behaviour change in plain sentences, a process's story, an AI call's
summary. Those calls go one at a time, only in a folder you trust.

## Yamori asks

**Yamori asks**, in the top bar, tells you what a commit changed in how your program
behaves, in a few plain sentences, without naming code. Each commit gets one card: yours,
a teammate's, or a merged pull request. At most 3 cards wait at a time.

A commit gets a card only when its change matters to the rest of the program. Yamori reads
the commit with no model and keeps a change in a function when both of these hold:

- **It changes what the function does.** Changes to comments only, or renames only, don't
  count.
- **It reaches far enough.** At least 10 functions run it, or functions in two other parts
  do.

For each change that counts, Yamori reads:

- **Where it reaches:** the parts and stages whose functions run it, and the AI calls it
  makes or whose prompt it feeds.
- **Its decisions before and after:** new rules, rules that are gone, and limits that
  changed.

To change the 10, open the map's settings (the gear) and edit **Yamori asks**. The new
number applies from the next commit.

The card says whose commit it is, when, and its subject, and which agent session the commit
came from when one matches. Then your AI CLI's quick model writes 2 to 4 casual sentences,
like a teammate's quick note, about what the program now does, decides, stops on or sends to
an AI differently. It may end with one short question about what you meant, but only when
something looks worth checking: parts that now behave differently from each other, a
decision that now stops or skips work, or an AI call that now gets different input. Words
with function, file or variable names, headers or lists are refused, and the model is asked
once more. The words are asked for only while the Yamori asks box is open. Until they are
written, or in a folder you haven't trusted, the card shows a plain sentence built from what
Yamori read. The words are written once per commit and kept outside your repo.

Under the words, chips name the parts the change touches (each opens that part on the map),
how many functions run it, and the AI calls it reaches (each opens how that call works).
**See the code**, closed by default, lists each changed function with its rules before and
after, what changed in its code, and the changed lines.

**Looks right** or **Dismiss** clears the card. **Ask my agent** types the card's words and
the commit into your agent's prompt.

Commits are read when the map opens and whenever git records a commit, a merge or a pull. On
the first look Yamori reads the last week's commits, up to 5, and after that the ones since it
last looked.

Older versions of Yamori kept other questions here (about a changed function in code terms,
a plan step, or which stage a step belongs in). They stay in `.yamori/yamori.db` but are no
longer shown or asked.

## Trust on the map

Every save, and each time the map opens, marks the bins whose code changed, at once and with
no model: the stages using a changed file are stale (a pinned stage never is). A job, stage or
step whose code changed after the map last read it says **code changed** and when: the time
today, "yesterday" and the time, or the day before that. Hover a job's line to see how many of
its stages changed. Boxes whose code the map has read show nothing, and sibling jobs that
don't use the file stay unmarked.

The mark goes as soon as the map has read that version of the file, or the file is back to
the version the map has. Files changed while the map was closed (an agent, or a pull) are
marked when it opens.

## Yamori at work

When Yamori works, the gecko on its button walks out to the bin the job is about and works
there: it reads (sways, tongue out) or writes along the bin's description, then glows mint
when it is done and walks back. Its jobs:

- **Your AI CLI writing words for the map**, one call at a time: Yamori asks' words, a
  process or a path in plain words, what an AI call is told or sends back, the decisions on a
  stage, the names of the processes. The gecko works on the bin the words are about.
- **Reading past agent sessions** (`yamori.agentWatch.indexHistory`): it reads on the stage
  the session it just read worked in most.

Pointing at the gecko opens what it is doing. Reduced motion (the OS or
`workbench.reduceMotion`) keeps it on its button.
