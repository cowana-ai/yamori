// biome-ignore-all lint/suspicious/noExplicitAny: graph records and card shapes.
// The cards of the "AI & models" panel (stages/ai-cards.ts): what an AI call is told as the text
// a person reads (the strings its code sends, slots as ⟨name⟩), who calls it, the newest copy its
// run saved with the reply beside it; and how an ML model is made, saved, trained and asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { aiCallCard, latestSaved, mlModelCard, readableText } from '../src/stages/ai-cards.ts';
import { aiIndex } from '../src/stages/ai-index.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { StageDb } from '../src/stages/db.ts';
import { partLayers } from '../src/stages/layers.ts';
import { computeWiring } from '../src/stages/wiring.ts';
import { noSqlite } from './helpers/flow-map.ts';

const skip = noSqlite;
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'ai-models');
const indexer = new project.Indexer();

test('the text a call sends: template strings with slots, joined strings, triple quotes, format slots; keys and comments left out', () => {
  const js =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: JavaScript source is the input here.
    "const RULES = `You draw one picture.\\nUse only ${a.numbers.join(', ')}.`;\n// a comment, never text\nexport const input = (brief) => '<brief>\\n' + brief + '\\n</brief>\\n' + `Write the plan for ${brief.title}.`;\nconst opts = { role: 'system', json: true };";
  assert.equal(
    readableText(js, 'js'),
    'You draw one picture.\nUse only ⟨numbers⟩.\n\n<brief>\n⟨brief⟩\n</brief>\nWrite the plan for ⟨title⟩.',
  );
  const py =
    'SYSTEM = (\n    "You judge one picture. "\n    "Answer in JSON."\n)\nTASK = f"""Judge {part.name} against\nthe {rubric} rubric."""\nUSER = "Write about {topic} in {words} words.".format(topic=t, words=n)\nKIND = "image"';
  assert.equal(
    readableText(py, 'py'),
    'You judge one picture. Answer in JSON.\n\nJudge ⟨name⟩ against\nthe ⟨rubric⟩ rubric.\n\nWrite about ⟨topic⟩ in ⟨words⟩ words.',
  );
});

async function wired(name: string) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-cards-')));
  const root = path.join(temp, name);
  fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
  const graph: any = await project.scanFolder(root, undefined, indexer);
  const db = new StageDb(':memory:');
  db.run(
    'INSERT INTO workflows (id, entry_file, entry_symbol, generated_at, name, folder) VALUES (?, ?, ?, ?, ?, ?)',
    'app',
    'main',
    'main',
    'now',
    'App',
    '(root)',
  );
  const files = listProjectFiles(root, { skip: ['node_modules', '.git'] });
  const wiring = await computeWiring({
    root,
    graph,
    parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
    indexer,
    listFiles: () => files,
  });
  const readText = (file: string) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return undefined;
    }
  };
  return {
    root,
    graph,
    db,
    wiring,
    files,
    readText,
    cleanup: () => {
      db.close();
      fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

test("an AI call's card: its prompts as text in the order sent, who calls it, the files pasted in, the newest copy its run saved", {
  skip,
}, async () => {
  const ctx = await wired('llm-app');
  try {
    const card = (symbol: string) => {
      const entry = aiIndex(ctx.db, ctx.wiring).ai.find((item) => item.symbol === symbol) as any;
      return aiCallCard({
        db: ctx.db,
        wiring: ctx.wiring,
        id: entry.id,
        readText: ctx.readText,
        defsOf: (file) => ctx.graph.files[file]?.defs || [],
        root: ctx.root,
        files: () => ctx.files,
      }) as any;
    };
    const plan = card('plan');
    assert.deepEqual(
      plan.pieceList.map((piece: any) => [piece.role, piece.kind]),
      [
        ['system', 'code'],
        ['template', 'code'],
      ],
    );
    assert.match(plan.pieceList[0].text, /^You plan the pictures for one article\. .*never invent one\.$/s);
    assert.equal(
      plan.pieceList[1].text,
      '<brief>\n⟨brief⟩\n</brief>\n\n<rules>\n⟨rules⟩\n</rules>\n\nWrite the requests.',
    );
    assert.ok(plan.inputs.includes('style/rules.md'));
    // The prompt is built by its callers; the painter's card says who.
    const paint = card('paint');
    assert.deepEqual(
      paint.callers.map((item: any) => [item.name, item.depth]),
      [
        ['makePicture', 1],
        ['makeAndKeep', 1],
      ],
    );
    assert.match(
      paint.pieceList.map((piece: any) => piece.text).join('\n'),
      /What the picture must show:\n⟨request⟩[\s\S]*You draw one flat explainer picture/,
    );
    // Its saved copy: the run's visual.json, by its prompt field.
    assert.equal(paint.lastPrompts.length, 1);
    assert.deepEqual(
      [paint.lastPrompts[0].file, paint.lastPrompts[0].key, paint.lastPrompts[0].text, paint.lastPrompts[0].linked],
      ['runs/first/visual.json', 'prompt', 'You draw one flat explainer picture.', true],
    );
    // A prompt file whole, its slots marked.
    const pitch = card('write_pitch');
    assert.equal(pitch.pieceList[0].kind, 'file');
    assert.equal(
      pitch.pieceList[0].text,
      'You write the pitch for ⟨slug⟩.\n\nKeep the title under ⟨title_max_chars⟩ characters.\n',
    );
    assert.equal(
      aiCallCard({
        db: ctx.db,
        wiring: ctx.wiring,
        id: 'nope',
        readText: ctx.readText,
        defsOf: () => [],
        root: ctx.root,
        files: () => ctx.files,
      }),
      undefined,
    );
  } finally {
    ctx.cleanup();
  }
});

test('the newest saved copy: named for the call over another call’s, its reply beside it, messages as text', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-saved-')));
  try {
    const write = (file: string, text: string, age: number) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
      const at = new Date(Date.now() - age * 1000);
      fs.utimesSync(path.join(root, file), at, at);
    };
    write('runs/a/01-judge-image.prompt.md', 'judge the image', 300);
    write('runs/a/01-judge-image.reply.md', '{"verdict": "pass"}', 300);
    write('runs/b/01-judge-script.prompt.md', 'judge the script', 10);
    write('runs/b/02-judge-v3.prompt.md', 'judge V3', 100);
    const files = [
      'runs/a/01-judge-image.prompt.md',
      'runs/a/01-judge-image.reply.md',
      'runs/b/01-judge-script.prompt.md',
      'runs/b/02-judge-v3.prompt.md',
    ];
    const image = latestSaved({
      root,
      files,
      patterns: ['*.prompt.md'],
      words: ['judge', 'image'],
      rivals: [['judge', 'script']],
      linked: false,
    }) as any;
    assert.deepEqual(
      [image.file, image.named, image.reply?.text, image.copies],
      ['runs/a/01-judge-image.prompt.md', true, '{"verdict": "pass"}', 3],
      'named for this call, though older',
    );
    const other = latestSaved({
      root,
      files: files.filter((file) => !file.includes('judge-image')),
      patterns: ['*.prompt.md'],
      words: ['judge', 'picture'],
      rivals: [['judge', 'script']],
      linked: false,
    }) as any;
    assert.deepEqual(
      [other.file, other.named],
      ['runs/b/02-judge-v3.prompt.md', false],
      'the script judge’s copy is left to it; the rest may be anyone’s',
    );
    write(
      'saved/request.json',
      JSON.stringify({
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: [{ text: 'Draw it.' }, { image: 'b64' }] },
        ],
      }),
      5,
    );
    const json = latestSaved({
      root,
      files: ['saved/request.json'],
      patterns: ['request.json'],
      words: [],
      linked: true,
    }) as any;
    assert.equal(json.key, 'messages');
    assert.equal(json.text, '### system\nBe brief.\n\n### user\nDraw it.\n[image]');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an ML model's card: what it is made of with sizes and plain words, where it is built, saved, trained and asked, each with its line", {
  skip,
}, async () => {
  const ctx = await wired('torch-model');
  try {
    const entry = aiIndex(ctx.db, ctx.wiring).ml.find((item) => item.name === 'Net') as any;
    const layersOf = async (file: string, name: string) => {
      const classes = (ctx.graph.files[file]?.defs || [])
        .filter((def: any) => def.kind === 'class')
        .map((def: any) => ({ file, def }));
      return partLayers(classes, new Map([[file, ctx.readText(file)]]))[`${file}#${name}`];
    };
    const card = (await mlModelCard({
      db: ctx.db,
      wiring: ctx.wiring,
      id: entry.id,
      readText: ctx.readText,
      layersOf,
    })) as any;
    assert.deepEqual(
      card.layers.map((layer: any) => [layer.name, layer.type]),
      [
        ['blocks', 'Block'],
        ['head', 'Linear'],
      ],
    );
    assert.match(card.layers.find((layer: any) => layer.name === 'head').plain, /weighted sum/);
    assert.deepEqual(
      card.lines.built.map((line: any) => line.code),
      ['model = Net(NetConfig())', 'model = Net(NetConfig(n_layer=6))'],
    );
    assert.deepEqual(
      card.lines.weights.map((line: any) => [line.mode, line.file2, line.code]),
      [
        ['read', 'ckpt.pt', 'model.load_state_dict(torch.load("out/ckpt.pt"))'],
        ['write', 'ckpt.pt', 'torch.save(model.state_dict(), os.path.join("out", "ckpt.pt"))'],
      ],
    );
    assert.deepEqual(
      card.lines.trained.map((line: any) => [line.code, line.data]),
      [['loss.backward()', ['train.bin']]],
    );
    assert.deepEqual(
      card.lines.used.map((line: any) => line.code),
      ['y = model.generate(torch.zeros(1, 128), steps=10)'],
    );
  } finally {
    ctx.cleanup();
  }
});
