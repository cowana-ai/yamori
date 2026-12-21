// biome-ignore-all lint/suspicious/noExplicitAny: map rows are untyped.
// The map keeps up with code that changes fast (stages/reconcile.ts, wiring.ts, ai-index.ts):
// a made-up project with three AI calls, each replaying a common refactor, then checking the
// AI calls the map lists (with their prompt files) and the boxes that hold them. No model
// is asked: the map is made once from a fixed answer, the way a refresh would make it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const project = require('../src/project/graph.cjs');
const { available, openStageDb, closeStageDb, dbPath } = require('../src/stages/db.ts');
const { createRun } = require('../src/stages/budget.ts');
const stages = require('../src/stages/generate.ts');
const { reconcileMap } = await import('../src/stages/reconcile.ts');
const { computeWiring } = await import('../src/stages/wiring.ts');
const { aiIndex } = await import('../src/stages/ai-index.ts');
const { processFor } = await import('../src/stages/process.ts');
const { listProjectFiles } = await import('../src/stages/datafiles.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';
const indexer = new project.Indexer();

// One AI call per file, each told by its own prompt file.
const call = (name: string, doc: string, prompt: string, model: string, input = 'text') =>
  [
    'from app.llm import client',
    'from app.settings import PROMPTS',
    '',
    '',
    `def ${name}(${input}):`,
    `    """${doc}"""`,
    `    system = (PROMPTS / ${prompt}).read_text()`,
    `    reply = client.chat.completions.create(model="${model}", messages=[{"role": "system", "content": system}, {"role": "user", "content": ${input}}])`,
    '    return reply.choices[0].message.content',
    '',
  ].join('\n');
const BASE: Record<string, string> = {
  'app/__init__.py': '',
  'app/llm.py': 'from openai import OpenAI\n\nclient = OpenAI()\n',
  'app/settings.py': 'from pathlib import Path\n\nPROMPTS = Path(__file__).parent.parent / "prompts"\n',
  'app/main.py': [
    'from app.plan import plan_issue',
    'from app.write import write_issue',
    'from app.review import review_issue',
    '',
    '',
    'def run_issue(topic):',
    '    """Make one newsletter issue from a topic."""',
    '    outline = plan_issue(topic)',
    '    draft = write_issue(outline)',
    '    return review_issue(draft)',
    '',
  ].join('\n'),
  'app/plan.py': call('plan_issue', 'Plan the sections of an issue.', '"plan.md"', 'openai/gpt-5.2', 'topic'),
  'app/write.py': call(
    'write_issue',
    'Write the issue from its plan.',
    '"write.md"',
    'anthropic/claude-sonnet-5',
    'outline',
  ),
  'app/review.py': call(
    'review_issue',
    'Review the draft before it goes out.',
    '"review.md"',
    'google/gemini-4-pro',
    'draft',
  ),
  'prompts/plan.md': 'You plan a newsletter issue: five sections, one idea each.\n',
  'prompts/write.md': 'You write a newsletter issue from its plan, in a warm style.\n',
  'prompts/review.md': 'You review a newsletter draft for facts and tone.\n',
};
const STAGES = {
  stages: [
    {
      id: 'plan',
      name: 'Plan the issue',
      gist: 'Plan it.',
      input: 'topic',
      output: 'outline',
      steps: [
        { file: 'app/main.py', symbol: 'run_issue' },
        { file: 'app/plan.py', symbol: 'plan_issue' },
      ],
    },
    {
      id: 'write',
      name: 'Write the issue',
      gist: 'Write it.',
      input: 'outline',
      output: 'draft',
      steps: [{ file: 'app/write.py', symbol: 'write_issue' }],
    },
    {
      id: 'review',
      name: 'Review the draft',
      gist: 'Check it.',
      input: 'draft',
      output: 'issue',
      steps: [{ file: 'app/review.py', symbol: 'review_issue' }],
    },
  ],
};

type Ctx = { root: string; db: any; graph: any; base: Record<string, string>; cleanup: () => void };
const write = (ctx: Ctx, files: Record<string, string | null>) => {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(ctx.root, rel);
    if (text === null) fs.rmSync(file, { force: true });
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  }
};
async function newsletter(): Promise<Ctx> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-replay-')));
  const root = path.join(temp, 'repo');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ctx: Ctx = { root, db: undefined, graph: undefined, base: { ...BASE }, cleanup: () => {} };
  write(ctx, BASE);
  const graph = await project.scanFolder(root, undefined, indexer);
  const db = openStageDb(dbPath(root));
  const request = async () => ({ raw: JSON.stringify(STAGES), usage: { input: 10, output: 10 } });
  await stages.generateWorkflow({
    db,
    graph,
    notes: { files: {} },
    explanations: {},
    entryFile: 'app/main.py',
    entrySymbol: 'run_issue',
    request,
    run: createRun(db),
    provider: 'claude',
    model: 'm',
  });
  Object.assign(ctx, {
    db,
    graph,
    cleanup: () => {
      closeStageDb(dbPath(root));
      fs.rmSync(temp, { recursive: true, force: true });
    },
  });
  return ctx;
}
// The code changes; the map catches up as it does after a save: the code read again, the
// AI calls worked out, then catch-up with them. A function "existed when the map was made"
// when the project's first version defined it (git's answer, here without git).
async function change(ctx: Ctx, files: Record<string, string | null>) {
  write(ctx, files);
  const graph = await project.scanFolder(ctx.root, undefined, indexer);
  ctx.graph = graph;
  const part = ctx.db.workflows()[0];
  const wiring = await computeWiring({
    root: ctx.root,
    graph,
    parts: [{ id: part.id, folder: '(root)', files: ctx.db.files(part.id).map((row: any) => row.path) }],
    indexer,
    listFiles: () => listProjectFiles(ctx.root, { skip: ['.git', '.yamori'] }),
  });
  for (const [rel, text] of Object.entries(files))
    stages.fileChanged(
      ctx.db,
      rel,
      graph.files[rel]?.hash || 'removed',
      stages.codeOf(graph.files[rel], text ?? undefined),
    );
  const aiCalls = new Set<string>(
    wiring.ai.flatMap((site: any) => (site.site.symbol ? [`${site.site.file}#${site.site.symbol}`] : [])),
  );
  const result = await reconcileMap({
    db: ctx.db,
    graph,
    readText: (file: string) => {
      try {
        return fs.readFileSync(path.join(ctx.root, file), 'utf8');
      } catch {
        return undefined;
      }
    },
    exists: (file: string) => fs.existsSync(path.join(ctx.root, file)),
    existedAtBase: async (_workflow: string, file: string, symbol: string) =>
      new RegExp(`def ${symbol}\\b`).test(ctx.base[file] || ''),
    aiCalls,
  });
  const index = aiIndex(ctx.db, wiring);
  // Each AI call: its function, prompt files, models and the stage that holds it.
  const calls = Object.fromEntries(
    index.ai.map((entry: any) => [
      entry.symbol,
      {
        prompts: entry.prompts,
        models: entry.models.map((model: any) => model.value),
        stage: entry.stage ?? 'not on the map',
      },
    ]),
  );
  const boxes = (stage: string) => ctx.db.steps(part.id, stage).map((step: any) => step.symbol);
  return { wiring, result, calls, boxes, part: part.id };
}

test('the made-up project: three AI calls, each in its own stage with its own prompt', { skip }, async () => {
  const ctx = await newsletter();
  try {
    const { calls } = await change(ctx, {});
    assert.deepEqual(calls, {
      plan_issue: { prompts: ['prompts/plan.md'], models: ['openai/gpt-5.2'], stage: 'plan' },
      write_issue: { prompts: ['prompts/write.md'], models: ['anthropic/claude-sonnet-5'], stage: 'write' },
      review_issue: { prompts: ['prompts/review.md'], models: ['google/gemini-4-pro'], stage: 'review' },
    });
  } finally {
    ctx.cleanup();
  }
});

test('replay: one AI call split in two, handed to a pool', { skip }, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const { calls, boxes } = await change(ctx, {
      'app/review.py': [
        call('review_facts', 'Check every fact in the draft.', '"review-facts.md"', 'google/gemini-4-pro', 'draft'),
        '',
        call('review_tone', 'Check the draft sounds like us.', '"review-tone.md"', 'google/gemini-4-flash', 'draft')
          .split('\n')
          .slice(3)
          .join('\n'),
      ].join('\n'),
      'app/main.py': [
        'from concurrent.futures import ThreadPoolExecutor',
        'from app.plan import plan_issue',
        'from app.write import write_issue',
        'from app.review import review_facts, review_tone',
        '',
        '',
        'def run_issue(topic):',
        '    """Make one newsletter issue from a topic."""',
        '    outline = plan_issue(topic)',
        '    draft = write_issue(outline)',
        '    with ThreadPoolExecutor() as pool:',
        '        facts, tone = pool.submit(review_facts, draft), pool.submit(review_tone, draft)',
        '    return facts.result(), tone.result()',
        '',
      ].join('\n'),
      'prompts/review.md': null,
      'prompts/review-facts.md': 'You check every fact in a newsletter draft.\n',
      'prompts/review-tone.md': 'You check a newsletter draft sounds warm and plain.\n',
    });
    assert.deepEqual(calls.review_facts, {
      prompts: ['prompts/review-facts.md'],
      models: ['google/gemini-4-pro'],
      stage: 'review',
    });
    assert.deepEqual(calls.review_tone, {
      prompts: ['prompts/review-tone.md'],
      models: ['google/gemini-4-flash'],
      stage: 'review',
    });
    assert.equal(calls.review_issue, undefined, 'the old call is gone');
    assert.deepEqual(boxes('review'), ['review_facts', 'review_tone'], "the two take the old box's place");
  } finally {
    ctx.cleanup();
  }
});

test('replay: a shared helper pulled out of three AI calls', { skip }, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const asks = (name: string, doc: string, prompt: string, model: string, input: string) =>
      [
        'from app.llm import ask',
        'from app.settings import PROMPTS',
        '',
        '',
        `def ${name}(${input}):`,
        `    """${doc}"""`,
        `    return ask((PROMPTS / ${prompt}).read_text(), ${input}, "${model}")`,
        '',
      ].join('\n');
    const { calls, boxes } = await change(ctx, {
      'app/llm.py': [
        'from openai import OpenAI',
        '',
        'client = OpenAI()',
        '',
        '',
        'def ask(system, text, model):',
        '    """Ask a model, with its instructions and the text."""',
        '    reply = client.chat.completions.create(model=model, messages=[{"role": "system", "content": system}, {"role": "user", "content": text}])',
        '    return reply.choices[0].message.content',
        '',
      ].join('\n'),
      'app/plan.py': asks('plan_issue', 'Plan the sections of an issue.', '"plan.md"', 'openai/gpt-5.2', 'topic'),
      'app/write.py': asks(
        'write_issue',
        'Write the issue from its plan.',
        '"write.md"',
        'anthropic/claude-sonnet-5',
        'outline',
      ),
      'app/review.py': asks(
        'review_issue',
        'Review the draft before it goes out.',
        '"review.md"',
        'google/gemini-4-pro',
        'draft',
      ),
    });
    assert.deepEqual(calls, {
      plan_issue: { prompts: ['prompts/plan.md'], models: ['openai/gpt-5.2'], stage: 'plan' },
      write_issue: { prompts: ['prompts/write.md'], models: ['anthropic/claude-sonnet-5'], stage: 'write' },
      review_issue: { prompts: ['prompts/review.md'], models: ['google/gemini-4-pro'], stage: 'review' },
    });
    assert.deepEqual([boxes('write'), boxes('review')], [['write_issue'], ['review_issue']], 'each call keeps its box');
  } finally {
    ctx.cleanup();
  }
});

test('replay: prompts moved into folders, one rewritten with a gap, one written into the code', { skip }, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const { calls, wiring } = await change(ctx, {
      'prompts/plan.md': null,
      'prompts/plan/system.md': 'You plan a newsletter issue: five sections, one idea each.\n',
      'app/plan.py': call(
        'plan_issue',
        'Plan the sections of an issue.',
        '"plan" / "system.md"',
        'openai/gpt-5.2',
        'topic',
      ),
      'prompts/write.md': 'You write a newsletter issue from its plan. Write in a {tone} style.\n',
      'app/write.py': call(
        'write_issue',
        'Write the issue from its plan.',
        '"write.md"',
        'anthropic/claude-sonnet-5',
        'outline',
      ).replace('.read_text()', '.read_text().format(tone="warm")'),
      'prompts/review.md': null,
      'app/review.py': [
        'from app.llm import client',
        '',
        'REVIEW = """You review a newsletter draft before it goes out to readers.',
        'Check every number, name and date against what the draft says its sources are,',
        'and flag any sentence that sounds unlike a warm, plain-spoken newsletter.',
        'Answer with a list of problems, one per line, or "none"."""',
        '',
        '',
        'def review_issue(draft):',
        '    """Review the draft before it goes out."""',
        '    reply = client.chat.completions.create(model="google/gemini-4-pro", messages=[{"role": "system", "content": REVIEW}, {"role": "user", "content": draft}])',
        '    return reply.choices[0].message.content',
        '',
      ].join('\n'),
    });
    assert.deepEqual(calls.plan_issue.prompts, ['prompts/plan/system.md'], 'the moved file');
    const told = (symbol: string) => wiring.ai.find((site: any) => site.site.symbol === symbol)?.pieces || [];
    assert.ok(
      told('write_issue').some((piece: any) => piece.file === 'prompts/write.md' && piece.slots.includes('tone')),
      JSON.stringify(told('write_issue')),
    );
    assert.deepEqual(calls.review_issue.prompts, [], 'no prompt file now: the text in the code');
    assert.ok(
      told('review_issue').some((piece: any) => piece.file === 'app/review.py' && piece.symbol === 'REVIEW'),
      JSON.stringify(told('review_issue')),
    );
    assert.deepEqual(
      Object.values(calls).map((entry: any) => entry.stage),
      ['plan', 'write', 'review'],
    );
  } finally {
    ctx.cleanup();
  }
});

test('replay: an AI call renamed, and one deleted', { skip }, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const { calls, boxes } = await change(ctx, {
      'app/write.py': call(
        'draft_issue',
        'Write a first draft of the issue from its plan.',
        '"write.md"',
        'anthropic/claude-sonnet-5',
        'outline',
      ),
      'app/review.py': null,
      'prompts/review.md': null,
      'app/main.py': [
        'from app.plan import plan_issue',
        'from app.write import draft_issue',
        '',
        '',
        'def run_issue(topic):',
        '    """Make one newsletter issue from a topic."""',
        '    return draft_issue(plan_issue(topic))',
        '',
      ].join('\n'),
    });
    assert.deepEqual(Object.keys(calls).sort(), ['draft_issue', 'plan_issue']);
    assert.equal(calls.draft_issue.stage, 'write', "the renamed call takes its old box's place");
    assert.deepEqual(boxes('write'), ['draft_issue']);
    assert.deepEqual(boxes('review'), [], "the deleted call's box is gone");
  } finally {
    ctx.cleanup();
  }
});

test('replay: a prompt behind a setting, questions put into the message, a checklist the caller loads', {
  skip,
}, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const { calls, wiring } = await change(ctx, {
      'app/settings.py': [
        'from pathlib import Path',
        '',
        'PACKAGE_DIR = Path(__file__).resolve().parent',
        'PROMPTS = PACKAGE_DIR.parent / "prompts"',
        '',
        '',
        'class Settings:',
        '    checklist_root: Path',
        '',
        '    @property',
        '    def templates_dir(self) -> Path:',
        '        return PACKAGE_DIR / "templates"',
        '',
        '    @property',
        '    def checklists_dir(self) -> Path:',
        '        return self.checklist_root / "checklists"',
        '',
      ].join('\n'),
      'app/checklists.py': [
        'import yaml',
        '',
        '',
        'class Checklist:',
        '    def __init__(self, items):',
        '        self.items = items',
        '',
        '    def text(self):',
        '        return "\\n".join(self.items)',
        '',
        '',
        'def load_checklist(folder, kind):',
        '    """Load the checks for one kind of work."""',
        '    path = folder / f"{kind}.yaml"',
        '    data = yaml.safe_load(path.read_text())',
        '    checklist = Checklist(data["checks"])',
        '    return checklist',
        '',
      ].join('\n'),
      'app/review.py': [
        'from app.llm import client',
        'from app.settings import PROMPTS, Settings',
        '',
        '',
        'def review_issue(draft, checklist, settings: Settings):',
        '    """Review the draft before it goes out."""',
        '    system = (settings.templates_dir / "review.md").read_text()',
        '    questions = (PROMPTS / "questions.yaml").read_text()',
        '    user = f"<draft>{draft}</draft><checks>{checklist.text()}</checks><questions>{questions}</questions>"',
        '    reply = client.chat.completions.create(model="google/gemini-4-pro", messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])',
        '    return reply.choices[0].message.content',
        '',
      ].join('\n'),
      'app/main.py': [
        'from app.checklists import load_checklist',
        'from app.plan import plan_issue',
        'from app.review import review_issue',
        'from app.settings import Settings',
        'from app.write import write_issue',
        '',
        '',
        'def run_issue(topic, kind, settings: Settings):',
        '    """Make one newsletter issue from a topic."""',
        '    checklist = load_checklist(settings.checklists_dir, kind)',
        '    draft = write_issue(plan_issue(topic))',
        '    if kind == "review":',
        '        return review_issue(draft, checklist, settings)',
        '    return draft',
        '',
      ].join('\n'),
      'prompts/review.md': null,
      'app/templates/review.md': 'You review a newsletter draft before it goes out.\n',
      'prompts/questions.yaml': 'questions:\n  - Is every fact sourced?\n',
      'assets/checklists/review.yaml': 'checks:\n  - No claim without a source\n',
      'assets/checklists/plan.yaml': 'checks:\n  - Five sections\n',
      // A topic's own review.md, written later: never taken for the stage's.
      'topics/tides/review.md': 'Notes on reviewing the tides issue.\n',
    });
    const site = wiring.ai.find((one: any) => one.site.symbol === 'review_issue');
    assert.deepEqual(
      calls.review_issue.prompts,
      ['app/templates/review.md'],
      'its instructions: the template from its setting, not the newer topic file',
    );
    assert.deepEqual(
      [...(site?.inputs || [])].sort(),
      ['assets/checklists/review.yaml', 'prompts/questions.yaml'],
      'pasted into its message: the questions and the checklist for "review"',
    );
    // How it works uses the same files: the template its setting names, not the newer topic file of that
    // name, and the checklist its caller loads.
    const id = aiIndex(ctx.db, wiring).ai.find((entry: any) => entry.symbol === 'review_issue')?.id as string;
    const steps =
      processFor(
        {
          db: ctx.db,
          wiring,
          root: ctx.root,
          readText: (file: string) => fs.readFileSync(path.join(ctx.root, file), 'utf8'),
          files: () => listProjectFiles(ctx.root, { skip: ['.git', '.yamori'] }),
        },
        { id },
      )?.steps || [];
    const used = new Set<string>();
    const walk = (list: any[]) => {
      for (const step of list) {
        if (step.kind === 'read' && step.latest) used.add(step.latest.file);
        if (step.kind === 'ai') for (const one of step.told || []) used.add(one.file);
        if (step.steps) walk(step.steps);
      }
    };
    walk(steps);
    assert.deepEqual([...used].sort(), [
      'app/templates/review.md',
      'assets/checklists/review.yaml',
      'prompts/questions.yaml',
    ]);
  } finally {
    ctx.cleanup();
  }
});

test('replay: files read through a default path, when the caller gives none', { skip }, async () => {
  const ctx = await newsletter();
  try {
    await change(ctx, {});
    const { wiring } = await change(ctx, {
      'app/profiles.py': [
        'from pathlib import Path',
        '',
        'PROFILE_FILE = Path(__file__).resolve().parent.parent / "assets" / "reader" / "profile.md"',
        'STYLE_FILE = Path(__file__).resolve().parent.parent / "assets" / "house" / "style.md"',
        '',
        '',
        'def read_profile(path=None):',
        '    """The reader profile, from the default file unless given another."""',
        '    path = path or PROFILE_FILE',
        '    return path.read_text()',
        '',
        '',
        'def read_style(path=STYLE_FILE):',
        '    return path.read_text()',
        '',
      ].join('\n'),
      'app/review.py': [
        'from app.llm import client',
        'from app.profiles import read_profile, read_style',
        'from app.settings import PROMPTS',
        '',
        '',
        'def review_issue(draft):',
        '    """Review the draft before it goes out."""',
        '    system = (PROMPTS / "review.md").read_text()',
        '    user = f"<reader>{read_profile()}</reader><style>{read_style()}</style><draft>{draft}</draft>"',
        '    reply = client.chat.completions.create(model="google/gemini-4-pro", messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])',
        '    return reply.choices[0].message.content',
        '',
      ].join('\n'),
      'assets/reader/profile.md': 'Readers are busy engineers.\n',
      'assets/house/style.md': 'Short sentences.\n',
    });
    const site = wiring.ai.find((one: any) => one.site.symbol === 'review_issue');
    assert.deepEqual(
      [...(site?.inputs || [])].sort(),
      ['assets/house/style.md', 'assets/reader/profile.md'],
      'path = path or PROFILE_FILE, and path=STYLE_FILE',
    );
  } finally {
    ctx.cleanup();
  }
});
