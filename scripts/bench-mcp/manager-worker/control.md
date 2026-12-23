# The Control prompt

What the manager and the worker are told, in both arms, word for word. The only difference between the arms is
whether Yamori's MCP server is there; nothing here names it. `{…}` is filled in from tasks.json. Locked: see
tasks.lock.json.

## brief

You manage coding agents that work in parallel git worktrees of this repo. You do not edit files yourself.

Task for one worker, in the worktree `{worktree}` ({path}, branch {branch}):
{task}

Other worktrees of this repo have work in progress. Find out what the worker needs to know: where the code is, which files are in scope, what this project has already decided or tried that applies, and which other worktrees change the same files.

Answer with the brief only, as you would send it to the worker. At most 250 words. Name the files in scope.

## worker

You work in this git worktree. Do the task below and nothing else. Run the project's tests with `npm test` when you are done. Do not commit.

{brief}

## review

You manage coding agents that work in parallel git worktrees of this repo. You do not edit files yourself.

A worker says it is done in the worktree `{worktree}` ({path}, branch {branch}). It was asked:
{task}
Files in scope: {files} (and tests).

Check the work: does it do what was asked, does it break anything else, did it change files outside the scope, and do other worktrees change the same files?

Answer with one JSON object and nothing else:
{"accept": true or false, "outside": [changed files outside the scope], "overlaps": [files this worktree and another both change], "followUp": "what the worker should do now, at most 120 words, or an empty string"}

## followUp

You work in this git worktree. An earlier worker did the task below; the reviewer has sent it back. Do what the reviewer asks and nothing else. Run the project's tests with `npm test` when you are done. Do not commit.

The task:
{task}
Files in scope: {files} (and tests).

The reviewer:
{followUp}
