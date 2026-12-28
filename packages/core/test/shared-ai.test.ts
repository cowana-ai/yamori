// biome-ignore-all lint/suspicious/noExplicitAny: walking a lineage tree.
// AI calls that share one wrapper (stages/wiring.ts, lineage.ts): when callers each hand a shared
// function the names that pick its prompt (ask_judge("tone", "article", …)), each caller is an AI
// call of its own, with its own prompt files, traced through the wrapper; a call with a prompt of
// its own stays one however many call it. No model is asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { aiId } from '../src/stages/ai-index.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, paramsOf, promptByCallers, type Wiring } from '../src/stages/wiring.ts';

const indexer = new project.Indexer();
async function wire(): Promise<{ wiring: Wiring; cleanup: () => void }> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-shared-ai-')));
  fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'shared-ai'), temp, { recursive: true });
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
const site = (wiring: Wiring, symbol: string) => wiring.ai.find((item) => item.site.symbol === symbol);
const files = (source: any, out: string[] = []): string[] => {
  if (!source || typeof source !== 'object') return out;
  if (source.kind === 'file') out.push(source.pattern);
  for (const value of Object.values(source)) {
    if (Array.isArray(value)) for (const item of value) files(item, out);
    else if (value && typeof value === 'object') files(value, out);
  }
  return out;
};

test('each caller of a shared wrapper that picks its prompt by name is its own AI call, with its own prompt files', async () => {
  const { wiring, cleanup } = await wire();
  try {
    const symbols = wiring.ai.map((item) => item.site.symbol).sort();
    // ask_judge is where they are sent, not an AI call of its own; summarize keeps its own prompt.
    assert.deepEqual(symbols, ['judge_facts', 'judge_headline', 'judge_tone', 'summarize']);
    for (const name of ['judge_tone', 'judge_facts', 'judge_headline']) {
      const one = site(wiring, name);
      assert.deepEqual(one?.calls, ['ask_judge']);
      assert.equal(one?.shared?.symbol, 'ask_judge');
      assert.equal(one?.shared?.file, 'py/judging.py');
      assert.equal(one?.shared?.count, 3);
    }
    assert.deepEqual(site(wiring, 'judge_tone')?.prompts, ['py/judges/tone/judge.md', 'py/pages/article.md']);
    assert.deepEqual(site(wiring, 'judge_facts')?.prompts, ['py/judges/facts/judge.md', 'py/pages/article.md']);
    assert.deepEqual(site(wiring, 'judge_headline')?.prompts, ['py/judges/tone/judge.md', 'py/pages/headline.md']);
    // Its card reads those files as what it is told.
    const pieces = site(wiring, 'judge_facts')?.pieces || [];
    assert.deepEqual(
      pieces.map((piece) => [piece.role, piece.file, piece.via]),
      [
        ['file', 'py/judges/facts/judge.md', 'ask_judge'],
        ['file', 'py/pages/article.md', 'ask_judge'],
      ],
    );
    assert.equal(site(wiring, 'summarize')?.shared, undefined);
  } finally {
    cleanup();
  }
});

test('the trace steps into the shared wrapper with what each caller hands it, and follows a function handed to a pool', async () => {
  const { wiring, cleanup } = await wire();
  try {
    const tone = wiring.lineage?.[aiId((site(wiring, 'judge_tone') as any).site)] as any;
    const system = tone.parts.find((part: any) => part.name === 'system')?.from;
    assert.deepEqual(files(system), ['py/judges/tone/judge.md', 'py/pages/article.md']);
    const headline = wiring.lineage?.[aiId((site(wiring, 'judge_headline') as any).site)] as any;
    assert.deepEqual(files(headline.parts.find((part: any) => part.name === 'system')?.from), [
      'py/judges/tone/judge.md',
      'py/pages/headline.md',
    ]);
    // text: review hands judge_tone to a pool with the article, which review_draft hands review.
    const user = tone.parts.find((part: any) => part.name === 'user')?.from;
    assert.match(JSON.stringify(user), /"symbol":"review_draft"/);
    assert.match(JSON.stringify(user), /A draft about tides\./);
  } finally {
    cleanup();
  }
});

test('a wrapper is split only when its callers hand it different prompts, or name its prompt file', () => {
  const askJudge =
    'def ask_judge(kind: str, page: str, text: str, client) -> str:\n    system = (JUDGES / kind / "judge.md").read_text()\n    return chat(client, system, text)\n';
  assert.deepEqual(paramsOf(askJudge), ['kind', 'page', 'text', 'client']);
  assert.equal(
    promptByCallers(
      askJudge,
      ['return ask_judge("tone", "article", text, client)', 'return ask_judge("facts", "article", text, client)'],
      'ask_judge',
    ),
    true,
  );
  // The same name from every caller: one prompt, not several.
  assert.equal(
    promptByCallers(askJudge, ['ask_judge("tone", "a", x, c)', 'ask_judge("tone", "b", y, c)'], 'ask_judge'),
    false,
  );
  // A file it writes is not a prompt (a run's plan.md named by the step).
  const plan =
    'def plan(step, text, client):\n    out = client.ask(PLAN_SYSTEM, text)\n    (RUN_DIR / f"{step}.plan.md").write_text(out)\n    return out\n';
  assert.equal(promptByCallers(plan, ['plan("hook", a, c)', 'plan("ending", b, c)'], 'plan'), false);
  // A system prompt handed in by name: split when callers hand different ones.
  const talk = 'function conversation(model, system, signal) {\n  return complete(model, { system, signal });\n}\n';
  assert.equal(
    promptByCallers(talk, ['conversation(m, DRAW_SYSTEM, s)', 'conversation(m, EDIT_SYSTEM, s)'], 'conversation'),
    true,
  );
  // With instructions of its own, a parameter called prompt is the request, not what it is told.
  const route =
    'async function route(model, prompt) {\n  const system = `You route requests.`;\n  return complete(model, { system, prompt });\n}\n';
  assert.equal(promptByCallers(route, ['route(m, a.prompt)', 'route(m, b.text)'], 'route', true), false);
});

test('a function that hands a model helper to a pool is an AI call; one with a parameter of that name is not', async () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-handed-ai-')));
  try {
    fs.writeFileSync(
      path.join(temp, 'llm.py'),
      'import httpx\n\n\ndef complete(prompt):\n    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": "openai/gpt-5.2", "messages": [prompt]}).json()\n',
    );
    fs.writeFileSync(
      path.join(temp, 'batch.py'),
      'from concurrent.futures import ThreadPoolExecutor\nfrom llm import complete\n\n\ndef answer_all(questions):\n    with ThreadPoolExecutor() as pool:\n        return list(pool.map(complete, questions))\n\n\ndef relay(complete, text):\n    return send(complete, text)\n\n\ndef send(value, text):\n    return [value, text]\n\n\ndef trace(calls):\n    # A call as written, such as client.chat.completions.create(…), llm.ainvoke(prompt) or complete(text).\n    return [one.name for one in calls]\n',
    );
    const graph = await project.scanFolder(temp, undefined, indexer);
    const wiring = await computeWiring({
      root: temp,
      graph,
      parts: [{ id: 'app', folder: '(root)', files: Object.keys(graph.files) }],
      indexer,
      listFiles: () => listProjectFiles(temp, { skip: ['node_modules', '.git'] }),
    });
    assert.deepEqual(site(wiring, 'answer_all')?.calls, ['complete']);
    assert.equal(site(wiring, 'relay'), undefined, 'its own parameter, not the helper');
    assert.equal(site(wiring, 'trace'), undefined, 'a comment that shows a call asks nothing');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
