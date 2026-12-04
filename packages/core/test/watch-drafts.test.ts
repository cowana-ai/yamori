// biome-ignore-all lint/suspicious/noExplicitAny: scripted model replies and untyped stores.
// W4 of the local agent (docs/specs/local-agent §3.4): ranking, labelled local drafts,
// Claude/Codex cards never overwritten, suggested edits (meaning changes flagged), dismissals
// remembered, and the Claude upgrade.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { rankCandidates } from '../src/watch/drafts.ts';
import { watchSettings } from '../src/watch/service.ts';
import { Watcher } from '../src/watch/watcher.ts';

const require = createRequire(import.meta.url);
require('./helpers/user-dir.cjs');
const { mapped } = require('./helpers/mapped.cjs');
const project = require('../src/project/graph.cjs');
const { available } = require('../src/stages/db.ts');
const skip = !available() && 'node:sqlite is not available in this runtime';

const runtime = {
  detect: async () => ({ kind: 'ollama' as const, url: 'http://127.0.0.1:1', model: 'scripted' }),
  probe: {
    platform: 'linux' as const,
    onAC: async () => true,
    cpu: async () => 0.1,
    loadavg: () => [0],
    cores: () => 8,
    freemem: () => 16e9,
  },
};
async function setup(replies: string[]) {
  const ctx = await mapped();
  const store = await project.storeDirFor(path.join(ctx.home, 'cache'), ctx.root);
  await project.updateStoreFile(store, 'graph', () => ctx.graph);
  const chat = async () => ({ content: replies.shift() ?? '{}', toolCalls: [] });
  const watcher = new Watcher({
    root: ctx.root,
    store,
    settings: watchSettings({ enabled: true }),
    runtime,
    queue: { chat: () => chat },
  });
  await watcher.start({ watch: false, drafts: false });
  await watcher.runtime.runtime();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { ctx, store, watcher };
}
const claudeCard = (ctx: any, file: string, title: string, startLine: number, endLine: number) => ({
  [file]: {
    logic: {
      hash: ctx.graph.files[file].hash,
      title: 'x',
      summary: 'x',
      sections: [{ title, startLine, endLine, pseudocode: 'FOR EACH step: run it' }],
    },
  },
});
const card = (start: number, end: number) =>
  JSON.stringify({
    purpose: 'Runs one step through the search tool.',
    steps: [
      { text: 'Call the search tool with the step', lines: [start, end] },
      { text: 'likely returns its answer', lines: [start, end] },
    ],
    inputs: null,
    returns: null,
  });

test('a function with no card gets a labelled local draft with real links; a Claude card is never touched', {
  skip,
}, async () => {
  const { ctx, store, watcher } = await setup([card(4, 6)]);
  try {
    const explanations = claudeCard(ctx, 'agent/actor.py', 'act', 4, 5);
    await project.updateStoreFile(store, 'explanations', () => explanations);
    const ranked = rankCandidates({ graph: ctx.graph, explanations, store: watcher.db });
    assert.ok(
      !ranked.some((item) => item.file === 'agent/actor.py' && item.symbol === 'act'),
      'a function with a Claude card is never queued',
    );
    assert.deepEqual(ranked[0], {
      file: 'agent/evaluator.py',
      symbol: 'evaluate',
      kind: 'draft',
      score: 104,
      why: ['no card', 'called from 1 place'],
    });
    assert.ok(!ranked.some((item) => item.symbol === 'run_step'), 'a two-line function is not worth a card');
    assert.equal(watcher.draftFunction('agent/actor.py', 'act'), false);
    const outdated = {
      'agent/actor.py': { logic: { ...(explanations['agent/actor.py'] as any).logic, hash: 'older' } },
    };
    assert.ok(
      !rankCandidates({ graph: ctx.graph, explanations: outdated, store: watcher.db }).some(
        (item) => item.symbol === 'act',
      ),
      'an out-of-date Claude card is still never overwritten',
    );

    const pick = await watcher.idleWork();
    assert.deepEqual(
      [pick?.file, pick?.symbol, pick?.kind],
      ['agent/evaluator.py', 'evaluate', 'draft'],
      'no card ranks first',
    );
    await watcher.queue.idle();
    const draft = watcher.db.draft(pick?.file ?? '', pick?.symbol ?? '');
    assert.equal(draft?.origin, 'local-draft', 'labelled "drafted locally"');
    assert.deepEqual(draft?.card.steps[0].lines, [4, 6]);
    for (const step of draft?.card.steps ?? [])
      if (step.lines)
        assert.ok(step.lines[0] >= draft!.start_line && step.lines[1] <= draft!.end_line, 'real links only');
    assert.deepEqual(JSON.parse(JSON.stringify(watcher.explanations())), explanations, 'the Claude card is unchanged');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('a meaning-changing suggestion is flagged, not applied; accepted ones apply; dismissals quiet a kind', {
  skip,
}, async () => {
  const suggestions = JSON.stringify({
    suggestions: [
      { kind: 'plainer', step: 1, text: 'Call the search tool, then retry on failure', changes_meaning: true },
      {
        kind: 'purpose',
        step: null,
        text: 'Used by act() to run each planned step through the search tool.',
        changes_meaning: false,
      },
      { kind: 'why', step: 9, text: 'out of range', changes_meaning: false },
    ],
  });
  const { ctx, watcher } = await setup([card(8, 9), suggestions]);
  try {
    assert.ok(watcher.draftFunction('agent/actor.py', 'run_step'));
    await watcher.queue.idle();
    assert.ok(watcher.improveDraft('agent/actor.py', 'run_step'));
    await watcher.queue.idle();
    const rows = watcher.db.suggestions('agent/actor.py', 'run_step');
    assert.deepEqual(
      rows.map((row) => [row.kind, row.status]),
      [
        ['plainer', 'flagged'],
        ['purpose', 'open'],
      ],
      'a step that does not exist is dropped',
    );
    const before = watcher.db.draft('agent/actor.py', 'run_step')?.card;
    assert.equal(watcher.settleSuggestion(rows[0]!.id, 'accept'), false, 'a flagged edit is not applied');
    assert.deepEqual(watcher.db.draft('agent/actor.py', 'run_step')?.card, before);
    assert.ok(watcher.settleSuggestion(rows[1]!.id, 'accept'));
    const after = watcher.db.draft('agent/actor.py', 'run_step')?.card;
    assert.equal(after.purpose, 'Used by act() to run each planned step through the search tool.');
    assert.deepEqual(
      after.steps.map((step: any) => step.lines),
      before.steps.map((step: any) => step.lines),
      'links are kept',
    );
    assert.ok(watcher.settleSuggestion(rows[0]!.id, 'dismiss'));
    assert.deepEqual(watcher.db.quietKinds(), []);
    for (const id of [1, 2].map((n) =>
      watcher.db.addSuggestion({
        file: 'agent/actor.py',
        symbol: 'run_step',
        kind: 'why',
        step: n,
        text: 'x',
        flagged: false,
      }),
    ))
      watcher.settleSuggestion(id, 'dismiss');
    assert.deepEqual(watcher.db.quietKinds(), ['why'], 'two dismissals and no accept: not proposed again');
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});

test('asking Claude to improve (stub) flips the origin and drops the label for good', { skip }, async () => {
  const { ctx, store, watcher } = await setup([card(8, 9), card(8, 9)]);
  try {
    assert.ok(watcher.draftFunction('agent/actor.py', 'run_step'));
    await watcher.queue.idle();
    // The stub: Claude writes the card (as Describe or save_pseudocode would).
    await project.updateStoreFile(store, 'explanations', () => claudeCard(ctx, 'agent/actor.py', 'run_step', 8, 9));
    assert.deepEqual(watcher.upgrades(), ['agent/actor.py#run_step']);
    assert.equal(watcher.db.draft('agent/actor.py', 'run_step')?.origin, 'claude');
    assert.equal(watcher.draftFunction('agent/actor.py', 'run_step'), false, 'the local agent never writes it again');
    assert.equal(
      watcher.db.saveDraft({
        file: 'agent/actor.py',
        symbol: 'run_step',
        start_line: 8,
        end_line: 9,
        hash: 'h',
        card: {},
      }),
      false,
    );
  } finally {
    watcher.stop();
    ctx.cleanup();
  }
});
