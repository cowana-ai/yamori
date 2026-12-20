// biome-ignore-all lint/suspicious/noExplicitAny: model answers and a hand-made wiring.
// Processes named by a model and a path's account (stages/processes.ts): what the model reads,
// that only ids on the map survive, search matching, a saved process drawn with what calls into
// it, and the cache outside the repo (asked once, kept only when answered). No real model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { flowAlong, flowFor } from '../src/stages/flow.ts';
import {
  matchProcesses,
  type Process,
  parseProcesses,
  parseStory,
  pathStory,
  projectProcesses,
  savedProcesses,
  storyTask,
  systemDigest,
} from '../src/stages/processes.ts';
import { flowMap, noSqlite as skip } from './helpers/flow-map.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-processes-'));
const idOf = (digest: ReturnType<typeof systemDigest>, part: string, stage: string) =>
  [...digest.stages].find(([, stop]) => stop.part === part && stop.stage === stage)?.[0] as string;
const fileId = (digest: ReturnType<typeof systemDigest>, file: string) =>
  [...digest.files].find(([, path]) => path === file)?.[0] as string;

test('the digest: stages with where they ask AI, calls between stages, files more than one stage uses', {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  try {
    // A file of one run (dated folder) is not a project file.
    wiring.assets.push({
      id: 'd',
      path: 'runs/20261215-220513/out.md',
      kind: 'text',
      readers: [],
      writers: [{ part: 'art', file: 'art/handler.ts', line: 21, symbol: 'drawOne' }],
      users: [],
    });
    const digest = systemDigest(db, wiring);
    const make = idOf(digest, 'art', 'make');
    const loop = idOf(digest, 'cli', 'loop');
    assert.match(
      digest.text,
      new RegExp(
        `${make} Picture service · Make the pictures: g \\[asks AI, makes pictures: openai/gpt-5\\.2, openai/gpt-image-1\\]`,
      ),
    );
    assert.match(digest.text, new RegExp(`${loop} → ${make}: asks it to make set \\(tool: make_set\\)`));
    // A call whose end is in no stage names the part (the command lands in cli/main.py).
    assert.match(
      digest.text,
      new RegExp(
        `${idOf(digest, 'server', 'run')} → Command-line tool: starts it with its “cli” command \\(command: cli\\)`,
      ),
    );
    assert.match(digest.text, /F\d+ style\/visuals\.md \(text\): read by S\d+, S\d+/);
    assert.ok(!digest.text.includes('runs/2026'), 'run files are left out');
    assert.ok(!digest.text.includes('structure.md'), 'a pattern is not a project file');
    assert.equal(systemDigest(db, wiring).hash, digest.hash, 'the same map, the same hash');
  } finally {
    db.close();
  }
});

test('the model only names and picks: unknown and repeated stops, unknown files and one-stop processes are dropped', {
  skip,
}, () => {
  const { db, wiring } = flowMap();
  try {
    const digest = systemDigest(db, wiring);
    const [make, judge, loop] = [
      idOf(digest, 'art', 'make'),
      idOf(digest, 'review', 'judge'),
      idOf(digest, 'cli', 'loop'),
    ];
    const answer = {
      processes: [
        {
          name: 'Make the pictures',
          story: 'A tool asks for pictures.',
          words: ['images', 'drawings'],
          stops: [loop, make, 'S99', make, judge],
          inputs: [fileId(digest, 'style/visuals.md'), 'F99'],
          outputs: [],
        },
        { name: 'Only one stop', story: '', words: [], stops: [make, 'S98'], inputs: [], outputs: [] },
        { name: '', story: 'No name', words: [], stops: [loop, make], inputs: [], outputs: [] },
      ],
    };
    const list = parseProcesses(JSON.stringify(answer), digest);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0]?.stops, [
      { part: 'cli', stage: 'loop' },
      { part: 'art', stage: 'make' },
      { part: 'review', stage: 'judge' },
    ]);
    assert.deepEqual(list[0]?.inputs, ['style/visuals.md']);
    assert.match(list[0]?.id || '', /^make-the-pictures-[0-9a-f]{6}$/);
    assert.deepEqual(parseProcesses('not json', digest), []);
  } finally {
    db.close();
  }
});

test('a search finds a process by its name and words first, by its story only when nothing else matches', () => {
  const process = (name: string, words: string[], story: string): Process => ({
    id: name,
    name,
    story,
    words,
    stops: [],
    inputs: [],
    outputs: [],
  });
  const list = [
    process('Make the pictures', ['images', 'drawings'], 'Draws them.'),
    process('Show the deck', ['slides'], 'Shows the images on slides.'),
    process('Write the script', ['script'], 'Writes it.'),
  ];
  assert.deepEqual(
    matchProcesses('images', list).map((hit) => hit.process.name),
    ['Make the pictures'],
    'the deck only mentions images in its story',
  );
  assert.deepEqual(
    matchProcesses('shows', list).map((hit) => hit.process.name),
    ['Show the deck'],
  );
  assert.deepEqual(matchProcesses('zebra', list), []);
});

test('a saved process is drawn with what the code shows calls into it, each stop with its AI calls', { skip }, () => {
  const { db, wiring } = flowMap();
  try {
    const flow = flowAlong(
      [
        { part: 'art', stage: 'make' },
        { part: 'review', stage: 'judge' },
        { part: 'nowhere', stage: 'gone' },
      ],
      { db, wiring, process: { id: 'p', name: 'Make the pictures' }, story: 'A story [1].' },
    ) as any;
    assert.deepEqual(
      flow.hops.map((hop: any) => [hop.role, hop.part, hop.stage, hop.via?.label]),
      [
        ['start', 'web', 'ask', undefined],
        ['on the way', 'server', 'run', 'requests POST /api/visuals'],
        ['on the way', 'cli', 'loop', 'runs cli'],
        ['then', 'art', 'make', 'calls tool make_set'],
        // No call from the picture service: the review is reached from the tool before it.
        ['then', 'review', 'judge', 'calls tool review'],
      ],
    );
    assert.equal(flow.hops[4].via.from.part, 'cli');
    assert.deepEqual(
      flow.hops[3].ai.map((item: any) => item.symbol),
      ['planSet', 'drawOne'],
    );
    assert.deepEqual(
      [flow.process, flow.story, flow.q],
      [{ id: 'p', name: 'Make the pictures' }, 'A story [1].', 'Make the pictures'],
    );
    assert.equal(
      flowAlong([{ part: 'nowhere', stage: 'gone' }], { db, wiring, process: { id: 'p', name: 'x' } }),
      undefined,
    );
  } finally {
    db.close();
  }
});

test("a path's account: the stops as the model reads them, and only stops that exist cited", { skip }, () => {
  const { db, wiring } = flowMap();
  try {
    const flow = flowFor('how are images made', { db, wiring }) as any;
    const { prompt } = storyTask(flow);
    assert.match(prompt, /\[1\] Web app · Ask for visuals \(starts it\)/);
    assert.match(
      prompt,
      /\[4\] Picture service · Make the pictures \(where it happens\)\n {4}reached by: Command-line tool asks it to make set/,
    );
    assert.match(
      prompt,
      /asks AI: Sends a prompt to the image model \(Calls the image model\.\); model openai\/gpt-image-1 \(chosen by the setting art\.model\); gets a picture back/,
    );
    assert.match(
      prompt,
      /model m-image \(chosen by the setting judges\.image\.model\), likely; prompt in judge-image\.md/,
    );
    assert.equal(
      parseStory(JSON.stringify({ story: 'It starts in the app [1], runs [2, 3] and [9] then draws [4–5].' }), flow),
      'It starts in the app [1], runs [2][3] and then draws [4][5].',
    );
    assert.equal(parseStory('{"story": "  "}', flow), undefined);
    assert.equal(parseStory('nope', flow), undefined);
  } finally {
    db.close();
  }
});

test('answers are kept outside the repo: asked once, reused; nothing kept when the model fails or is slow', {
  skip,
}, async () => {
  const { db, wiring } = flowMap();
  const home = temp();
  const root = temp();
  try {
    const digest = systemDigest(db, wiring);
    let asked = 0;
    const answer = JSON.stringify({
      processes: [
        {
          name: 'Make the pictures',
          story: 'Draws them.',
          words: ['images'],
          stops: [idOf(digest, 'cli', 'loop'), idOf(digest, 'art', 'make')],
          inputs: [],
          outputs: [],
        },
      ],
    });
    const ask = async () => {
      asked++;
      return answer;
    };
    assert.equal(
      await projectProcesses({ root, db, wiring, home }),
      undefined,
      'no model, nothing saved: no answer yet',
    );
    assert.equal(
      await projectProcesses({ root, db, wiring, home, ask: async () => Promise.reject(new Error('no CLI')) }),
      undefined,
    );
    // A model that answers too late. A real one keeps Node running (the CLI's process); this
    // one keeps a timer, or Node 22 ends the test file while it waits.
    let late: ReturnType<typeof setTimeout> | undefined;
    const tooSlow = () =>
      new Promise<string>((resolve) => {
        late = setTimeout(() => resolve(answer), 5_000);
      });
    assert.equal(
      await projectProcesses({ root, db, wiring, home, ask: tooSlow, timeoutMs: 20 }),
      undefined,
      'too slow',
    );
    clearTimeout(late);
    assert.equal(savedProcesses(root, db, wiring, home).list, undefined, 'nothing kept');
    const first = await projectProcesses({ root, db, wiring, home, ask });
    const again = await projectProcesses({ root, db, wiring, home, ask });
    assert.deepEqual(
      [asked, first?.map((item) => item.name), again?.map((item) => item.name)],
      [1, ['Make the pictures'], ['Make the pictures']],
    );
    assert.deepEqual(savedProcesses(root, db, wiring, home).list?.length, 1);
    assert.ok(
      fs.readdirSync(path.join(home, 'processes')).length === 1 && !fs.existsSync(path.join(root, '.yamori')),
      'outside the repo',
    );

    const flow = flowFor('images', { db, wiring }) as any;
    let stories = 0;
    const tell = async () => {
      stories++;
      return JSON.stringify({ story: 'It runs [1] to [4].' });
    };
    assert.equal(await pathStory({ root, flow, home, ask: tell }), 'It runs [1] to [4].');
    assert.equal(await pathStory({ root, flow, home, ask: tell }), 'It runs [1] to [4].');
    assert.equal(stories, 1, 'the same stops are asked once');
    assert.equal(
      await pathStory({ root, flow: { ...flow, story: 'Saved.' }, home, ask: tell }),
      'Saved.',
      "a saved process's own story",
    );
    assert.equal(
      await pathStory({
        root,
        flow: flowFor('image', { db, wiring, focus: { part: 'art', stage: 'sketch' } }) as any,
        home,
      }),
      undefined,
      'no model, never asked before',
    );
  } finally {
    db.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
