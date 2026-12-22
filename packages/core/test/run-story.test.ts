// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made run.
// How one AI call runs, told in a few sentences by the cheap model (stages/run-story.ts): the task lists the
// run's steps in order with what each hands the call; the answer keeps sentences that point at real steps;
// the account is kept outside the repo, so the same run is never asked about twice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AiRun, RunStop } from '../src/stages/ai-run.ts';
import { cachedRunStory, parseRunStory, runStory, runStoryTask } from '../src/stages/run-story.ts';

const stop = (
  role: RunStop['role'],
  symbol: string,
  stageName: string,
  what: string,
  extra: Partial<RunStop> = {},
): RunStop => ({
  role,
  symbol,
  file: `app/${symbol}.py`,
  line: 1,
  part: 'app',
  partName: 'Reports',
  stage: stageName.toLowerCase(),
  stageName,
  ref: `app/${symbol}.py#${symbol}`,
  what,
  ...extra,
});
const run: AiRun = {
  stops: [
    stop('way', 'report_cmd', 'Start', 'Makes a report from the command line', {
      entry: { kind: 'command', name: 'report' },
    }),
    stop('before', 'load_notes', 'Gather', 'Reads the notes', { gives: ['meeting_notes'] }),
    stop('call', 'draft_summary', 'Write', 'Drafts a summary'),
    stop('after', 'polish_summary', 'Write', 'Polishes the summary', { ai: true, takes: 'summary' }),
    stop('after', 'save_report', 'Finish', 'Saves the report'),
  ],
  also: [{ kind: 'tool', name: 'make_report' }],
};
const call = {
  does: 'Has the AI draft a summary of the notes',
  models: ['openai/gpt-x'],
  output: 'text',
  json: true,
  told: ['prompts/summary.md'],
  pasted: ['style/tone.md'],
};

test('the task: every step in run order with its part and stage, what it hands the call, and the call with its model and files', () => {
  const { prompt } = runStoryTask(run, call);
  assert.match(
    prompt,
    /\[1\] starts it, from the command "report" · Reports › Start: Makes a report from the command line/,
  );
  assert.match(
    prompt,
    /\[2\] runs just before the call · Reports › Gather: Reads the notes; hands the call its meeting notes/,
  );
  assert.match(
    prompt,
    /\[3\] THE AI CALL · Reports › Write: Has the AI draft a summary of the notes; asks gpt-x for JSON; its instructions: summary\.md; files pasted into its message: tone\.md/,
  );
  assert.match(
    prompt,
    /\[4\] runs after it · Reports › Write: Polishes the summary; takes the call's answer as its summary; asks an AI model too/,
  );
  assert.match(prompt, /It is also started by the tool "make_report"\./);
  assert.match(prompt, /never write function, variable or file names/);
});

test('the answer: sentences that point at steps of the run, names read as words, at least two', () => {
  const story = parseRunStory(
    JSON.stringify({
      story: [
        { text: 'The `report` command starts it and the notes are read.', steps: [2, 1, 1] },
        { text: 'The AI writes a **summary** from the meeting_notes.', steps: [3, 9] },
        { text: 'Points at nothing.', steps: [12] },
        { text: '', steps: [4] },
      ],
    }),
    run.stops.length,
  );
  assert.deepEqual(story, [
    { text: 'The report command starts it and the notes are read.', steps: [1, 2] },
    { text: 'The AI writes a summary from the meeting notes.', steps: [3] },
  ]);
  assert.equal(
    parseRunStory('{"story": [{"text": "Only one.", "steps": [1]}]}', 5),
    undefined,
    'one sentence tells no run',
  );
  assert.equal(parseRunStory('not json', 5), undefined);
});

test('kept outside the repo: asked once, then read back with no model; nothing asked without a model or for a short run', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-run-story-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-run-root-'));
  try {
    let asked = 0;
    const answer = JSON.stringify({
      story: [
        { text: 'A command starts it.', steps: [1] },
        { text: 'The AI drafts the summary.', steps: [3] },
      ],
    });
    const ask = async () => {
      asked++;
      return answer;
    };
    assert.equal(cachedRunStory(root, run, call, home), undefined);
    assert.equal(await runStory({ root, run, call, home }), undefined, 'no model, nothing written');
    const first = await runStory({ root, run, call, ask, home });
    assert.equal(first?.length, 2);
    assert.deepEqual(await runStory({ root, run, call, ask, home }), first);
    assert.deepEqual(cachedRunStory(root, run, call, home), first);
    assert.equal(asked, 1, 'the same run is asked once');
    assert.ok(!fs.readdirSync(root).length, 'nothing written in the project');
    const short: AiRun = { stops: run.stops.slice(1, 3) };
    assert.equal(await runStory({ root, run: short, call, ask, home }), undefined);
    assert.equal(asked, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
