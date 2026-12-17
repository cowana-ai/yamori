// biome-ignore-all lint/suspicious/noExplicitAny: a small map and a hand-made wiring.
// A small map with its wiring, for the tests of search paths and processes (flow.ts, processes.ts).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { StageDb, available } = require('../../src/stages/db.ts');
export const noSqlite = !available() && 'node:sqlite is not available in this runtime';

// Four parts: a screen that asks a server, which runs a command-line tool, which calls a
// picture service's tool; and a reviewer reading the same style files.
// `file`: a database file instead of memory, for tools that open the map themselves.
export function flowMap(file = ':memory:') {
  const db = new StageDb(file);
  const part = (id: string, name: string, stages: [string, string, [string, string, string, any[]?][]][]) => {
    db.run(
      'INSERT INTO workflows (id, entry_file, entry_symbol, generated_at, name, folder) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      id + '/main',
      'main',
      'now',
      name,
      id,
    );
    stages.forEach(([stage, stageName, steps], position) => {
      db.run(
        'INSERT INTO stages (workflow_id, id, position, name, gist, input, output, pinned, stale) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)',
        id,
        stage,
        position,
        stageName,
        'g',
        'i',
        'o',
      );
      for (const [index, [file, symbol, what, details = []]] of steps.entries())
        db.run(
          'INSERT INTO steps (workflow_id, stage_id, position, file, symbol, line_start, line_end, what, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id,
          stage,
          index,
          file,
          symbol,
          index * 10 + 1,
          index * 10 + 9,
          what,
          JSON.stringify(details),
        );
    });
  };
  part('web', 'Web app', [
    ['ask', 'Ask for visuals', [['web/visuals.ts', 'requestVisuals', 'Asks the server to make the visuals']]],
    ['other', 'Settings', [['web/settings.ts', 'save', 'Saves settings']]],
  ]);
  part('server', 'Server', [
    ['run', 'Run a stage', [['server/jobs.py', 'run_stage', 'Runs the command-line tool for a stage']]],
    [
      'notes',
      'Edit notes',
      [['server/notes.py', 'edit', 'Has the AI rewrite a note', [{ kind: 'ai', text: 'Has the AI rewrite a note.' }]]],
    ],
  ]);
  part('cli', 'Command-line tool', [
    ['loop', 'Run the stage loop', [['cli/runner.py', 'step', 'Calls the next stage tool']]],
  ]);
  part('art', 'Picture service', [
    // A long stage full of picture words, which nothing outside calls.
    [
      'sketch',
      'Sketch by hand',
      [
        ['art/sketch.ts', 's1', 'Draws an image sketch'],
        ['art/sketch.ts', 's2', 'Draws another image'],
        ['art/sketch.ts', 's3', 'Picture image draft'],
        ['art/sketch.ts', 's4', 'Image again'],
      ],
    ],
    [
      'make',
      'Make the pictures',
      [
        ['art/tools.ts', 'makeSetTool', 'Starts drawing the set'],
        [
          'art/handler.ts',
          'planSet',
          'Plans a prompt for each part',
          [{ kind: 'ai', text: 'An AI model writes one prompt per part.' }],
        ],
        [
          'art/handler.ts',
          'drawOne',
          'Sends a prompt to the image model',
          [{ kind: 'ai', text: 'Calls the image model.' }],
        ],
      ],
    ],
  ]);
  part('review', 'Reviewer', [
    ['read', 'Read the rules', [['review/rules.py', 'load_rules', 'Reads the style files']]],
    [
      'judge',
      'Judge the parts',
      [
        ['review/judge.py', 'judge_script', 'Judges the script'],
        ['review/judge.py', 'judge_image', 'Judges one image against the rules'],
      ],
    ],
  ]);
  const site = (part: string, file: string, line: number, symbol?: string) => ({
    part,
    file,
    line,
    ...(symbol ? { symbol } : {}),
  });
  const link = (kind: string, name: string, from: any, to: any) => ({
    id: name,
    kind,
    name,
    from,
    to,
    confidence: 'exact',
    evidence: '',
  });
  const model = (value: string, key: string, part: string) => ({
    value,
    key,
    keys: key.split('.'),
    site: site(part, part + '/config.json', 2),
    source: 'config',
  });
  const wiring: any = {
    offers: [{ kind: 'tool', name: 'make_set', site: site('art', 'art/tools.ts', 1, 'makeSetTool'), rule: 'tool' }],
    links: [
      link(
        'route',
        'POST /api/visuals',
        site('web', 'web/visuals.ts', 2, 'requestVisuals'),
        site('server', 'server/jobs.py', 2, 'run_stage'),
      ),
      link(
        'route',
        'GET /api/settings',
        site('web', 'web/settings.ts', 2, 'save'),
        site('server', 'server/notes.py', 2, 'edit'),
      ),
      link('command', 'cli', site('server', 'server/jobs.py', 3, 'run_stage'), site('cli', 'cli/main.py', 1, 'main')),
      link('tool', 'make_set', site('cli', 'cli/runner.py', 2, 'step'), site('art', 'art/tools.ts', 1, 'makeSetTool')),
      link(
        'tool',
        'review',
        site('cli', 'cli/runner.py', 3, 'step'),
        site('review', 'review/rules.py', 1, 'load_rules'),
      ),
    ],
    ai: [
      {
        site: site('art', 'art/handler.ts', 11, 'planSet'),
        via: 'helper',
        calls: ['complete'],
        models: [model('openai/gpt-5.2', 'planner.model', 'art')],
        modelsBy: 'code',
        prompts: ['art/plan_prompt.ts'],
        output: 'text',
      },
      {
        site: site('art', 'art/handler.ts', 21, 'drawOne'),
        via: 'helper',
        calls: ['generateImage'],
        models: [model('openai/gpt-image-1', 'art.model', 'art')],
        modelsBy: 'code',
        prompts: [],
        output: 'image',
      },
      {
        site: site('review', 'review/judge.py', 1, 'judge_script'),
        via: 'helper',
        calls: ['chat'],
        models: [model('m-script', 'judges.script.model', 'review')],
        modelsBy: 'name',
        prompts: ['review/judge-script.md'],
        output: 'text',
      },
      {
        site: site('review', 'review/judge.py', 11, 'judge_image'),
        via: 'helper',
        calls: ['chat'],
        models: [model('m-image', 'judges.image.model', 'review')],
        modelsBy: 'name',
        prompts: ['review/judge-image.md'],
        output: 'text',
      },
    ],
    assets: [
      {
        id: 'a',
        path: 'style/visuals.md',
        kind: 'text',
        readers: [],
        writers: [],
        users: [site('art', 'art/handler.ts', 12, 'planSet'), site('review', 'review/rules.py', 2, 'load_rules')],
      },
      {
        id: 'b',
        path: 'style/rubric.yaml',
        kind: 'config',
        readers: [],
        writers: [],
        users: [site('art', 'art/handler.ts', 13, 'planSet'), site('review', 'review/judge.py', 12, 'judge_image')],
      },
      {
        id: 'c',
        pattern: 'structure.md',
        kind: 'runtime',
        readers: [site('art', 'art/handler.ts', 14, 'planSet')],
        writers: [],
        users: [],
      },
    ],
    partLinks: [],
    models: [],
  };
  return { db, wiring };
}

