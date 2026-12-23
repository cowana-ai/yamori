// biome-ignore-all lint/suspicious/noExplicitAny: a hand-made wiring.
// What a model was really sent (stages/prompt-anatomy.ts): a run's saved copy of a prompt cut into
// the parts it was made of, each with the file its text came from and the helper that makes it;
// the copy that belongs to a call found by the call's own words. No model is asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { aiId } from '../src/stages/ai-index.ts';
import { processFor } from '../src/stages/process.ts';
import {
  anatomyOf,
  helpersAround,
  makesOf,
  promptBlocks,
  savedPromptFor,
  traceFromCode,
} from '../src/stages/prompt-anatomy.ts';
import { flowMap, noSqlite } from './helpers/flow-map.ts';

const SAVED = [
  '### system',
  '',
  'You plan one picture at a time.',
  '',
  '<skill name="tone">',
  '# Tone',
  'Warm and plain.',
  '</skill>',
  '',
  '### user',
  '',
  '<structure>',
  '### Part one',
  'A city at night.',
  '</structure>',
  '',
  '[image]',
  '',
  '## TASK',
  'Return the plan as JSON.',
].join('\n');

test('a saved prompt cut into its roles and parts: text, tags (a heading inside one stays in it), images, a capitals heading', () => {
  const cut = promptBlocks(SAVED);
  assert.deepEqual(
    cut.roles.map((role) => role.role),
    ['system', 'user'],
  );
  assert.deepEqual(
    cut.blocks.map((block) => [
      block.role,
      block.kind,
      block.tag || block.heading || '',
      block.name || '',
      block.line,
      block.end,
    ]),
    [
      ['system', 'text', '', '', 3, 3],
      ['system', 'tag', 'skill', 'tone', 5, 8],
      ['user', 'tag', 'structure', '', 12, 15],
      ['user', 'image', '', '', 17, 17],
      ['user', 'text', 'TASK', '', 19, 20],
    ],
  );
  assert.deepEqual(cut.blocks[1]?.sample, ['# Tone', 'Warm and plain.'], 'its first lines, without the tags');
  assert.equal(cut.blocks[2]?.words, 7, 'the words inside the tags');
  // Without role headings it is one prompt.
  assert.deepEqual(
    promptBlocks('Say hi.\n<name>\nAda\n</name>').blocks.map((block) => [block.role, block.kind]),
    [
      ['prompt', 'text'],
      ['prompt', 'tag'],
    ],
  );
});

test('what a helper makes: the text it returns with its gaps marked; data, calls and fixed words are not one', () => {
  const py = [
    'def skill_block(name, paths):',
    '    body = (paths / name / "SKILL.md").read_text()',
    `    return f'<skill name="{name}">\\n{body.strip()}\\n</skill>'`,
  ].join('\n');
  assert.equal(makesOf('p.py', py, 1, 3), '<skill name="⟨name⟩">\n⟨body⟩\n</skill>');
  const read = [
    'def knowledge(name, path):',
    '    return f"<knowledge name=\\"{name}\\">\\n{path.read_text().strip()}\\n</knowledge>"',
  ].join('\n');
  assert.equal(
    makesOf('k.py', read, 1, 2),
    '<knowledge name="⟨name⟩">\n⟨file text⟩\n</knowledge>',
    'a file read is its file text',
  );
  const js = 'const block = (tag, text) => `<${tag}>\\n${text.trim()}\\n</${tag}>`;';
  assert.equal(makesOf('b.ts', js, 1, 1), '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>', 'an arrow function that is one expression');
  assert.equal(
    makesOf('v.py', 'def task_vars(x):\n    return {"short": f"{x}s", "say": "The prompt: " + x}', 1, 2),
    undefined,
    'a dict is data',
  );
  assert.equal(
    makesOf('n.py', 'def agent(part):\n    return "intro-writer" if part == "INTRO" else "body-writer"', 1, 2),
    undefined,
    'names, no gaps',
  );
  assert.equal(makesOf('c.py', 'def go(x):\n    return run(f"{x}")', 1, 2), undefined, 'a call');
});

// A project with two calls and their runs: the planner told by plan.md, the drawer by its own words.
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-anatomy-'));
  const write = (file: string, text: string, at?: number) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
    if (at) fs.utimesSync(path.join(root, file), at, at);
  };
  write('art/prompts/plan.md', 'Plan one picture about {topic}.\nKeep every picture to one idea and no text.\n');
  write(
    'art/prompts.ts',
    'export function styleBlock(name: string, text: string) {\n  return `<style name="${name}">\\n${text.trim()}\\n</style>`;\n}\n',
  );
  write('art/styles/night/STYLE.md', '# Night\nDeep blue skies and a single warm light.\n');
  write(
    'art/handler.ts',
    `${'\n'.repeat(20)}export async function drawOne(plan: string) {\n  const client = new OpenAI();\n  const prompt = \`Draw this picture in flat colours with soft edges: \${plan}\`;\n  return client.images.generate({ prompt });\n}\n`,
  );
  const plan = [
    '### system',
    '',
    'Plan one picture about cities at night.',
    'Keep every picture to one idea and no text.',
    '',
    '<style name="night">',
    '# Night',
    'Deep blue skies and a single warm light.',
    '</style>',
    '',
    '### user',
    '',
    '<topic>',
    'cities at night',
    '</topic>',
    '',
    '## TASK',
    'Return the plan as JSON.',
  ].join('\n');
  write('runs/r1/01-plan.prompt.md', plan, 1_800_000_000);
  write(
    'runs/r1/02-draw.prompt.md',
    '### user\n\nDraw this picture in flat colours with soft edges: a city at night\n',
    1_800_000_100,
  );
  // Newest of all, but named for the drawer and holding the planner's words only by quoting them.
  write('runs/r2/03-draw-retry.prompt.md', `${plan}\n`, 1_800_000_200);
  const files = [
    'art/prompts/plan.md',
    'art/prompts.ts',
    'art/styles/night/STYLE.md',
    'art/handler.ts',
    'runs/r1/01-plan.prompt.md',
    'runs/r1/02-draw.prompt.md',
    'runs/r2/03-draw-retry.prompt.md',
  ];
  const readText = (file: string) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return undefined;
    }
  };
  return { root, files, readText, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("a call's copy: the newest holding its own words, not another call's, not one named for another call", () => {
  const { root, files, done } = project();
  try {
    const planner = [{ runs: ['Keep every picture to one idea and no text.'], shared: false }];
    const drawer = [{ runs: ['Draw this picture in flat colours with soft edges:'], shared: false }];
    const drawsNamed = (file: string) => /draw/.test(file);
    assert.equal(
      savedPromptFor({ root, files, patterns: ['*.prompt.md'], own: planner, rivals: [drawer], others: drawsNamed })
        ?.file,
      'runs/r1/01-plan.prompt.md',
    );
    assert.equal(
      savedPromptFor({ root, files, patterns: ['*.prompt.md'], own: planner, rivals: [drawer] })?.file,
      'runs/r2/03-draw-retry.prompt.md',
      'without the names, the newest holding its words',
    );
    assert.equal(
      savedPromptFor({ root, files, patterns: ['*.prompt.md'], own: drawer, rivals: [planner] })?.file,
      'runs/r1/02-draw.prompt.md',
      "the planner's own words make the newest the planner's",
    );
    assert.equal(
      savedPromptFor({ root, files, patterns: ['*.reply.md'], own: drawer, rivals: [] }),
      undefined,
      'replies are not what it was sent',
    );
  } finally {
    done();
  }
});

test('each part says where its text came from (a filled-in template too) and which helper makes it', () => {
  const { root, files, readText, done } = project();
  try {
    const text = readText('runs/r1/01-plan.prompt.md') as string;
    const got = anatomyOf({ file: 'runs/r1/01-plan.prompt.md', at: '2027-01-15T08:00:00.000Z', text }, 'text', {
      root,
      files,
      readText,
      near: ['art/handler.ts'],
      known: ['art/prompts/plan.md'],
      skip: ['*.prompt.md'],
      helpers: [
        { key: 'art/prompts.ts#styleBlock@1', symbol: 'styleBlock', text: '<style name="⟨name⟩">\n⟨text⟩\n</style>' },
        { key: 'x#anyTag@1', symbol: 'anyTag', text: '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>' },
      ],
    });
    assert.deepEqual(
      got.blocks.map((block) => [
        block.kind,
        block.name || block.tag || block.heading || '',
        block.source?.file || '',
        block.by?.symbol || '',
      ]),
      [
        ['text', '', 'art/prompts/plan.md', ''],
        ['tag', 'night', 'art/styles/night/STYLE.md', 'styleBlock'],
        ['tag', 'topic', '', 'anyTag'],
        ['text', 'TASK', '', ''],
      ],
      'the plan file by its filled-in first line; the style by its folder; the most fitting template makes each tag',
    );
    assert.equal(got.blocks[0]?.source?.line, 1);
  } finally {
    done();
  }
});

test("a part made of several of the call's files lists each, in order; another program's file is not its source", () => {
  const files: Record<string, string> = {
    'judges/tone/judge.md':
      '# The tone judge\n\nYou read a draft as a busy reader would and say where it loses them.\n',
    'judges/tone/tests.md': '## How to test a section\n\nQuote the sentence that loses the reader before you answer.\n',
    'pages/article.md': 'An article is read top to bottom, once, on a phone.\n',
    // Only the questions for this kind of part are sent, as "- id: question".
    'judges/tone/questions.yaml':
      '# Asked of every section; titles get their own.\nquestions:\n  - id: title_clear\n    question: "Does the title name the one thing the article is about?"\n  - id: warm\n    question: "Does every paragraph sound like a person talking to one reader?"\n',
    // Another program's prompt that happens to share a sentence.
    'other/reply-rules.md': 'Answer with JSON only: a list of issues, each with a quote.\n',
  };
  const text = [
    '### system',
    '# The tone judge',
    '',
    'You read a draft as a busy reader would and say where it loses them.',
    '',
    '## How to test a section',
    '',
    'Quote the sentence that loses the reader before you answer.',
    '',
    'An article is read top to bottom, once, on a phone.',
    '### user',
    '<questions>',
    '- warm: Does every paragraph sound like a person talking to one reader?',
    '</questions>',
    '',
    'Answer with JSON only: a list of issues, each with a quote.',
  ].join('\n');
  const own = ['judges/tone/judge.md', 'judges/tone/tests.md', 'pages/article.md', 'judges/tone/questions.yaml'];
  const got = anatomyOf({ file: 'runs/r1/01-tone.prompt.md', at: '2027-01-15T08:00:00.000Z', text }, 'text', {
    root: '/nowhere',
    files: [...Object.keys(files), 'runs/r1/01-tone.prompt.md'],
    readText: (file) => files[file],
    near: ['judging.py'],
    own,
    known: own,
    skip: ['*.prompt.md'],
    helpers: [],
  });
  const sources = (block: any) => (block.sources || (block.source ? [block.source] : [])).map((one: any) => one.file);
  assert.deepEqual(
    got.blocks.map((block) => [block.role, block.tag || block.kind, sources(block)]),
    [
      ['system', 'text', ['judges/tone/judge.md', 'judges/tone/tests.md', 'pages/article.md']],
      ['user', 'questions', ['judges/tone/questions.yaml']],
      ['user', 'text', []],
    ],
    "three files in one part, each named; a YAML file by its values, not its comments; no other program's file",
  );
});

test('a process shows what each helper makes and what each AI call got last run, with the helper that made each part', {
  skip: noSqlite,
}, () => {
  const { db, wiring } = flowMap();
  const { root, files, readText, done } = project();
  try {
    const plan = aiId(wiring.ai[0].site),
      draw = aiId(wiring.ai[1].site);
    wiring.ai[0].pieces = [{ file: 'art/prompts/plan.md', role: 'file', line: 1, end: 0, slots: ['topic'] }];
    wiring.ai[1].pieces = [{ file: 'art/handler.ts', role: 'template', line: 23, end: 23, slots: ['plan'] }];
    wiring.saved = [{ pattern: '*.prompt.md', part: 'art', writers: [] }];
    wiring.logic = [
      {
        key: 'art/tools.ts#makeSetTool@1',
        file: 'art/tools.ts',
        symbol: 'makeSetTool',
        line: 1,
        end: 9,
        part: 'art',
        calls: [
          { key: 'art/handler.ts#planSet@11', line: 4 },
          { key: 'art/handler.ts#drawOne@21', line: 5 },
        ],
      },
      {
        key: 'art/handler.ts#planSet@11',
        file: 'art/handler.ts',
        symbol: 'planSet',
        line: 11,
        end: 19,
        part: 'art',
        ai: [{ id: plan, line: 14 }],
        calls: [{ key: 'art/prompts.ts#styleBlock@1', line: 13 }],
      },
      {
        key: 'art/prompts.ts#styleBlock@1',
        file: 'art/prompts.ts',
        symbol: 'styleBlock',
        line: 1,
        end: 3,
        part: 'art',
      },
      {
        key: 'art/handler.ts#drawOne@21',
        file: 'art/handler.ts',
        symbol: 'drawOne',
        line: 21,
        end: 26,
        part: 'art',
        ai: [{ id: draw, line: 25 }],
      },
    ];
    const found = processFor(
      { db, wiring, root, readText, files: () => files },
      { file: 'art/tools.ts', symbol: 'makeSetTool' },
    ) as any;
    const planSet = found.steps.find((step: any) => step.symbol === 'planSet');
    const helper = planSet.steps.find((step: any) => step.kind === 'call');
    assert.equal(helper.symbol, 'styleBlock', 'a helper with no rules is shown: it makes a piece of text');
    assert.equal(helper.makes, '<style name="⟨name⟩">\n⟨text⟩\n</style>');
    const asked = planSet.steps.find((step: any) => step.kind === 'ai');
    // The newest copy (03-draw-retry) holds the planner's words but is named for the drawer.
    assert.equal(asked.got.file, 'runs/r1/01-plan.prompt.md');
    assert.deepEqual(
      asked.got.blocks.map((block: any) => block.by?.symbol || ''),
      ['', 'styleBlock', '', ''],
    );
    const drawStep = found.steps
      .find((step: any) => step.symbol === 'drawOne')
      .steps.find((step: any) => step.kind === 'ai');
    assert.equal(drawStep.got.file, 'runs/r1/02-draw.prompt.md');
    // With no saved copies at all, each call is traced from its code instead.
    wiring.saved = [];
    const traced = processFor(
      { db, wiring, root, readText, files: () => files },
      { file: 'art/tools.ts', symbol: 'makeSetTool' },
    ) as any;
    const plain = traced.steps
      .find((step: any) => step.symbol === 'planSet')
      .steps.find((step: any) => step.kind === 'ai');
    assert.equal(plain.got, undefined);
    assert.deepEqual(
      plain.traced.parts.map((part: any) => [part.kind, part.label]),
      [['text', 'plan.md']],
    );
  } finally {
    done();
  }
});

test('traced from code, for a call no run saved: its prompt files split at the task, the files their front matter lists with the helper that wraps them, the files pasted in, the inputs filled while it runs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-trace-'));
  try {
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    };
    write(
      'agents/intro.md',
      '---\nskills: tone\nknowledge:\n  - format\n---\nYou write the intro.\nBe brief.\n\n## TASK\nWrite about {topic} in {words} words.\n',
    );
    write('agents/body.md', 'You write a body part.\n');
    write('skills/tone/SKILL.md', '---\nname: tone\n---\n# Tone\nWarm and plain.\n');
    write('knowledge/format.md', '# Format\nOne idea per line.\n');
    write('style.md', 'Flat colours.\n');
    const files = ['agents/intro.md', 'agents/body.md', 'skills/tone/SKILL.md', 'knowledge/format.md', 'style.md'];
    const readText = (file: string) => {
      try {
        return fs.readFileSync(path.join(root, file), 'utf8');
      } catch {
        return undefined;
      }
    };
    const pieces = ['agents/intro.md', 'agents/body.md'].map((file) => ({
      file,
      role: 'file',
      line: 1,
      end: 0,
      kind: 'file' as const,
      text: readText(file) as string,
    }));
    const traced = traceFromCode({
      pieces,
      inputs: ['style.md', 'notes.md'],
      readText,
      files,
      helpers: [
        { key: 'p#skill@1', symbol: 'skill', text: '<skill name="⟨name⟩">\n⟨body⟩\n</skill>' },
        { key: 'p#knowledge@5', symbol: 'knowledge', text: '<knowledge name="⟨name⟩">\n⟨file text⟩\n</knowledge>' },
        { key: 'p#block@9', symbol: 'block', text: '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>' },
      ],
    }) as any;
    assert.deepEqual(
      traced.parts.map((part: any) => [
        part.kind,
        part.label,
        part.file || '',
        part.words ?? '',
        part.by?.symbol || '',
        part.alt || 0,
      ]),
      [
        ['text', 'intro.md', 'agents/intro.md', 6, '', 2],
        ['text', 'body.md', 'agents/body.md', 5, '', 2],
        ['ref', 'skill · tone', 'skills/tone/SKILL.md', 5, 'skill', 0],
        ['ref', 'knowledge · format', 'knowledge/format.md', 6, 'knowledge', 0],
        ['input', 'style.md', 'style.md', 2, '', 0],
        ['input', 'notes.md', '', '', '', 0],
        ['gap', '<⟨tag⟩>', '', '', 'block', 0],
        ['task', 'Task · intro.md', 'agents/intro.md', 8, '', 2],
      ],
      'two prompt files (a rule picks one); a pasted file named while it runs has no size',
    );
    assert.deepEqual(traced.parts.at(-1).slots, ['topic', 'words'], 'the gaps its task fills');
    assert.deepEqual(
      [traced.parts[0].line, traced.parts.at(-1).line],
      [6, 9],
      'lines in the file, front matter counted',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the helpers around an AI call that make text: its function and what it calls, three calls deep', () => {
  const texts: Record<string, string> = {
    'p.py':
      'def go():\n    return ask(build())\n\ndef build():\n    return f"<{tag}>\\n{text}\\n</{tag}>"\n\ndef count():\n    return 3\n',
  };
  const logic = [
    {
      key: 'p.py#go@1',
      file: 'p.py',
      symbol: 'go',
      line: 1,
      end: 2,
      ai: [{ id: 'a1' }],
      calls: [{ key: 'p.py#build@4' }, { key: 'p.py#count@7' }],
    },
    { key: 'p.py#build@4', file: 'p.py', symbol: 'build', line: 4, end: 5 },
    { key: 'p.py#count@7', file: 'p.py', symbol: 'count', line: 7, end: 8 },
  ];
  assert.deepEqual(
    helpersAround(logic, 'a1', (file) => texts[file]),
    [{ key: 'p.py#build@4', symbol: 'build', text: '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>' }],
  );
  assert.deepEqual(
    helpersAround(logic, 'none', (file) => texts[file]),
    [],
  );
});
