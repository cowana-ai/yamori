// biome-ignore-all lint/suspicious/noExplicitAny: walking a lineage tree.
// Where each AI call's prompt comes from (stages/lineage.ts), traced back through the code with
// no AI: prompt files and the names that pick them, text kept in code and module constants, the
// values filled in (followed into the callers), a file read, the answer of another AI call, and
// the functions that build what is not unrolled. Python and TypeScript fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, type Wiring } from '../src/stages/wiring.ts';

const indexer = new project.Indexer();
async function wire(): Promise<{ wiring: Wiring; cleanup: () => void }> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-lineage-')));
  fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'lineage'), temp, { recursive: true });
  const graph = await project.scanFolder(temp, undefined, indexer);
  const wiring = await computeWiring({
    root: temp,
    graph,
    parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
    indexer,
    listFiles: () => listProjectFiles(temp, { skip: ['node_modules', '.git'] }),
  });
  return { wiring, cleanup: () => fs.rmSync(temp, { recursive: true, force: true }) };
}
const lineageOf = (wiring: Wiring, file: string, symbol: string) => {
  const site = wiring.ai.find((item) => item.site.file === file && item.site.symbol === symbol);
  return Object.values(wiring.lineage || {}).find(
    (one) => site && one.file === file && one.line >= site.site.line,
  ) as any;
};
const part = (lineage: any, name: string) => lineage.parts.find((one: any) => one.name === name)?.from;

test('Python: the system text is the prompt file its name picks; the user text is each named input, wrapped by a helper, followed to its source', async () => {
  const { wiring, cleanup } = await wire();
  try {
    const plan = lineageOf(wiring, 'py/write.py', 'plan');
    assert.deepEqual(
      plan.parts.map((one: any) => one.name),
      ['system', 'user'],
    );
    assert.deepEqual(part(plan, 'system'), {
      kind: 'prompt',
      files: ['py/prompts/planner.md'],
      via: 'load_prompt',
      file: 'py/write.py',
      line: 6,
    });
    const ask = part(plan, 'user');
    assert.equal(ask.text, 'Plan a short talk about ⟨topic⟩.');
    // topic: handed in by write, which is handed it by run: "tides".
    assert.equal(ask.fill[0].kind, 'caller');
    const write = ask.fill[0].callers.find((one: any) => one.symbol === 'write');
    assert.equal(write.from.callers[0].from.text, 'tides');

    const writer = lineageOf(wiring, 'py/write.py', 'write');
    assert.deepEqual(part(writer, 'system').files, ['py/prompts/writer.md']);
    const user = part(writer, 'user');
    assert.equal(user.kind, 'many', 'each input, made into one piece of text');
    assert.equal(user.each.by.symbol, 'wrap');
    assert.equal(user.each.text, '<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>');
    const inputs = Object.fromEntries(user.of.entries.map((entry: any) => [entry.name, entry.from]));
    assert.deepEqual(Object.keys(inputs), ['topic', 'notes', 'plan']);
    assert.equal(inputs.topic.callers[0].from.text, 'tides');
    assert.deepEqual(
      [inputs.notes.kind, inputs.notes.symbol],
      ['built', 'read_notes'],
      'built by a function: not unrolled',
    );
    // plan: handed in, or else the answer of the plan call (another AI call).
    assert.equal(inputs.plan.kind, 'ai');
    assert.equal(inputs.plan.symbol, 'plan');
    assert.ok(writer.nodes < 60 && writer.computed <= 3);
  } finally {
    cleanup();
  }
});

test('TypeScript: a system prompt in a module constant; a template kept as an arrow function, filled with a caller value and a file it reads', async () => {
  const { wiring, cleanup } = await wire();
  try {
    const lineage = lineageOf(wiring, 'ts/agent.ts', 'planSet');
    assert.equal(lineage.callee, 'complete');
    assert.deepEqual(
      lineage.parts.map((one: any) => one.name),
      ['system', 'user'],
    );
    assert.match(part(lineage, 'system').text, /^You plan one picture at a time/);
    const user = part(lineage, 'user');
    assert.equal(user.by.symbol, 'planInput');
    assert.match(user.text, /^Topic: ⟨topic⟩\n\n<rules>\n⟨rules⟩\n<\/rules>/);
    assert.deepEqual(
      user.fill[0].callers.map((one: any) => [one.symbol, one.from.text]),
      [['lesson', 'tides']],
    );
    assert.deepEqual([user.fill[1].kind, user.fill[1].pattern], ['file', '{dir}/rules.md']);
    // Saved with the wiring; the facts it was traced from are not.
    assert.ok(JSON.stringify(wiring).includes('"lineage"'));
    assert.ok(!JSON.stringify(wiring).includes('"facts"'));
  } finally {
    cleanup();
  }
});

test("Python: a field filled where its object is built, from the file a helper is handed (a piece of it); a field set later to another call's answer", async () => {
  const { wiring, cleanup } = await wire();
  try {
    const review = lineageOf(wiring, 'py/review.py', 'review');
    const user = part(review, 'user');
    assert.equal(user.kind, 'many');
    assert.equal(user.of.by.symbol, 'inputs', 'the dict its method returns');
    const inputs = Object.fromEntries(user.of.entries.map((entry: any) => [entry.name, entry.from]));
    // {k: v for k, v in job.inputs().items() if k not in {"draft"}}: the dict, without draft.
    assert.deepEqual(Object.keys(inputs), ['outline', 'guidance']);
    // outline = read(outline_file, …).split(…)[0].strip(), outline_file = folder / "outline.md".
    assert.deepEqual(
      [inputs.outline.kind, inputs.outline.pattern, inputs.outline.via],
      ['file', '{folder}/outline.md', 'read'],
    );
    // job.guidance = plan(…): the answer of the plan call.
    assert.deepEqual([inputs.guidance.kind, inputs.guidance.symbol], ['ai', 'plan']);
  } finally {
    cleanup();
  }
});

test('Python: a helper that builds its prompt and calls a model SDK; a long template filled by .format(…) is the template plus each value by its name', async () => {
  const { wiring, cleanup } = await wire();
  try {
    // The site is the helper's caller (start); its prompt is built inside the helper (outline).
    const outline = lineageOf(wiring, 'py/research.py', 'start');
    assert.equal(outline.callee, 'outline');
    const user = part(outline, 'user');
    assert.equal(user.kind, 'seq');
    assert.match(user.items[0].text, /^Plan a talk\.\n\nBrief:\n⟨brief⟩/);
    const named = Object.fromEntries(user.items[1].entries.map((entry: any) => [entry.name, entry.from]));
    assert.equal(named.brief.text, 'A short talk on tides.', 'what the caller hands in');
    // A fixed value by its name; a value no caller hands in: only its default.
    assert.deepEqual([named.depth.kind, named.depth.name, named.depth.value], ['constant', 'DEPTH', '3']);
    assert.equal(named.avoid.text, '<none>');
    // gather(notes_path): the file it is handed, named by what the caller hands in.
    assert.deepEqual(
      [named.research.kind, named.research.pattern, named.research.via],
      ['file', 'notes/tides.md', 'gather'],
    );
  } finally {
    cleanup();
  }
});

test("TypeScript: one call's answer becomes another's prompt, through a helper that parses it, a field of it, a piece of it and an unpacked object", async () => {
  const { wiring, cleanup } = await wire();
  try {
    // reply = await complete(…) (the planner) → parsePlan(reply) → r.plan ?? new Map() → plan.get('first')
    // → drawOne({ prompt: …, size: 'wide' }) → `Draw this, ${size}:\n${prompt}`.
    const draw = lineageOf(wiring, 'ts/draw.ts', 'drawOne');
    const user = part(draw, 'user');
    assert.equal(user.text, 'Draw this, ⟨size⟩:\n⟨prompt⟩');
    const [size, prompt] = user.fill;
    assert.deepEqual(
      size.callers.map((one: any) => one.from.text),
      ['wide'],
    );
    assert.deepEqual(
      prompt.callers.map((one: any) => [one.symbol, one.from.kind, one.from.symbol]),
      [['drawAll', 'ai', 'drawAll']],
    );
  } finally {
    cleanup();
  }
});
