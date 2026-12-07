// "Your project's history" T3, the host side (src/timeline/requests.ts): a page posts the
// commits and sessions, then each commit's changed steps; a digest posts what the timeline
// says, with the session and a Redo snapshot, and once more when the model has worded the
// sentence (asked once). Throwaway Ledgerly repos only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { History } from '../src/history/capture.ts';
import type { StepInfo, StepMap } from '../src/history/evidence.ts';
import { Timeline, timelineRequest } from '../src/timeline/index.ts';

const indexer = new (createRequire(import.meta.url)('../src/project/graph.cjs').Indexer)();
const M = 60_000;
const T0 = Date.UTC(2026, 11, 4, 2, 9, 0);
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const ENV = (() => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_AUTHOR_NAME: 'Ada Okafor',
    GIT_AUTHOR_EMAIL: 'ada@ledgerly.example',
    GIT_COMMITTER_NAME: 'Ada Okafor',
    GIT_COMMITTER_EMAIL: 'ada@ledgerly.example',
  };
})();
const STEPS: StepInfo[] = [
  {
    id: 'billing/billing-plans/0',
    part: 'billing',
    stage: 'billing-plans',
    position: 0,
    file: 'src/billing/plans.ts',
    symbol: 'price',
    line: 2,
    what: 'Work out the price',
  },
];
const map: StepMap = {
  steps: (file) => STEPS.filter((item) => item.file === file),
  symbols: async (file, text) =>
    ((await indexer.extract(file, text)).defs ?? []).map((def: { name: string; start: number; end: number }) => ({
      name: def.name,
      start: def.start,
      end: def.end,
    })),
  dependents: () => [],
  partsOf: () => ['billing'],
  partName: () => 'Billing',
  stageName: () => 'Plans',
};
const git = (root: string, args: string[], at?: number) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: at ? { ...ENV, GIT_AUTHOR_DATE: `${at / 1000} +0000`, GIT_COMMITTER_DATE: `${at / 1000} +0000` } : ENV,
  });

test('a page posts commits and sessions, then their steps; a digest posts the card, the session and Redo, then the model words once', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-timeline-req-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'src/billing/plans.ts'),
    "export const YEARLY = ['pro'];\nexport function price(plan: string) {\n  return plan === 'team' ? 49 : 19;\n}\n",
  );
  fs.writeFileSync(path.join(root, 'README.md'), '# Ledgerly\n');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Start Ledgerly'], T0 - 60 * M);
  let clock = T0;
  const history = new History(root, { home: path.join(dir, 'home'), now: () => clock });
  await history.snapshot({ agent: 'claude', session: 'c3', turn: 0 });
  fs.writeFileSync(
    path.join(root, 'src/billing/plans.ts'),
    "export const YEARLY = ['pro', 'team'];\nexport function price(plan: string, yearly = false) {\n  const monthly = plan === 'team' ? 49 : 19;\n  return yearly ? monthly * 12 * 0.8 : monthly;\n}\n",
  );
  clock = T0 + 9 * M;
  const snap = await history.snapshot({ agent: 'claude', session: 'c3' });
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Yearly plans'], T0 + 41 * M);
  fs.writeFileSync(path.join(root, 'README.md'), '# Ledgerly\n\nYearly.\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'README'], T0 + 50 * M);
  const timeline = new Timeline(root, {
    history,
    map: () => map,
    wording: history.wording(),
    me: () => 'ada@ledgerly.example',
    now: () => NOW,
  });
  const posts: { type: string; payload: Record<string, unknown> }[] = [];
  const prompts: string[] = [];
  let worded: () => void = () => {};
  const second = new Promise<void>((resolve) => {
    worded = resolve;
  });
  const host = {
    timeline,
    words: history,
    now: () => NOW,
    post: (type: string, payload: Record<string, unknown>) => {
      posts.push({ type, payload });
      if (type === 'timelineDigest' && posts.filter((post) => post.type === 'timelineDigest').length === 2) worded();
    },
    model: async (prompt: string) => {
      prompts.push(prompt);
      const key = /COMMIT key=([0-9a-f]+)/.exec(prompt)?.[1];
      return JSON.stringify({
        sentences: [{ key, text: 'Customers can now pay yearly and get 20% off. Before, every plan was monthly.' }],
      });
    },
  };
  assert.equal(await timelineRequest({ type: 'agentView/other' }, host as never), false);
  assert.equal(await timelineRequest({ type: 'agentView/timeline' }, host as never), true);
  const [pagePost, cardsPost] = posts;
  assert.equal(pagePost?.type, 'timeline');
  const commits = (
    (pagePost as { payload: Record<string, unknown> }).payload.page as {
      commits: { sha: string; lane: string; session?: string; author: { initials: string } }[];
    }
  ).commits;
  assert.deepEqual(
    commits.map((commit) => [commit.lane, commit.session, commit.author.initials]),
    [
      ['you', undefined, 'AO'],
      ['claude', 'c3', 'AO'],
      ['you', undefined, 'AO'],
    ],
  );
  assert.deepEqual(pagePost?.payload.sessions, [
    {
      id: 'c3',
      agent: 'claude',
      title: '',
      start: T0,
      end: T0 + 9 * M,
      worktree: false,
      spans: [{ start: T0, end: T0 + 9 * M }],
      snapshots: 2,
    },
  ]);
  assert.equal(cardsPost?.type, 'timelineCards');
  const cards = cardsPost?.payload.cards as Record<string, { small: boolean; steps: { id: string; symbol: string }[] }>;
  assert.deepEqual(
    commits.map((commit) => cards[commit.sha]?.small),
    // README only: small; the yearly change; the first commit adds the step.
    [true, false, false],
  );
  assert.deepEqual(cards[commits[1]?.sha as string]?.steps, [
    {
      id: 'billing/billing-plans/0',
      part: 'billing',
      stage: 'billing-plans',
      file: 'src/billing/plans.ts',
      symbol: 'price',
    },
  ]);
  // The digest of the yearly commit: the card, its session, Redo from the snapshot it matched.
  await timelineRequest({ type: 'agentView/timelineDigest', sha: commits[1]?.sha }, host as never);
  const first = posts.filter((post) => post.type === 'timelineDigest')[0]?.payload as Record<string, unknown>;
  assert.equal(first.redo, snap.commit);
  assert.deepEqual(first.wording, { busy: true });
  assert.equal((first.session as { id: string }).id, 'c3');
  assert.equal(
    (first.digest as { sentence: { text: string } }).sentence.text,
    'Claude Code changed “Work out the price” in Billing › Plans.',
  );
  await second;
  const again = posts.filter((post) => post.type === 'timelineDigest')[1]?.payload as Record<string, unknown>;
  assert.equal(
    (again.digest as { sentence: { text: string } }).sentence.text,
    'Customers can now pay yearly and get 20% off. Before, every plan was monthly.',
  );
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0] ?? '', /README|Yearly plans|Ada/, 'only the cards');
  // Asked once: the next digest has the words and asks nothing.
  await timelineRequest({ type: 'agentView/timelineDigest', sha: commits[1]?.sha }, host as never);
  assert.equal(prompts.length, 1);
  assert.equal(posts.at(-1)?.payload.wording, undefined);
  // A commit it has not read: a plain error.
  await timelineRequest({ type: 'agentView/timelineDigest', sha: 'f'.repeat(40) }, host as never);
  assert.equal(posts.at(-1)?.payload.error, 'Yamori has not read this commit yet.');
});

test('U1: each commit has its subject, a step a commit adds says so, and the river can read another branch (a bad ref is refused)', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-timeline-ref-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '# Ledgerly\n');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Start Ledgerly'], T0 - 60 * M);
  git(root, ['checkout', '-q', '-b', 'feat/price']);
  fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), 'export function price(plan: string) {\n  return 19;\n}\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Add the price'], T0);
  git(root, ['checkout', '-q', 'main']);
  const posts: { type: string; payload: Record<string, unknown> }[] = [];
  const timeline = new Timeline(root, { map: () => map, me: () => 'ada@ledgerly.example', now: () => NOW });
  const host = {
    timeline,
    now: () => NOW,
    post: (type: string, payload: Record<string, unknown>) => posts.push({ type, payload }),
  };
  type Page = { commits: { sha: string; subject: string }[] };
  await timelineRequest({ type: 'agentView/timeline' }, host as never);
  assert.deepEqual(
    (posts[0]?.payload.page as Page | undefined)?.commits.map((commit) => commit.subject),
    ['Start Ledgerly'],
  );
  assert.deepEqual(posts[0]?.payload.branch, { name: 'main' });
  posts.length = 0;
  await timelineRequest({ type: 'agentView/timeline', ref: 'feat/price' } as never, host as never);
  const page = posts[0]?.payload.page as Page;
  assert.deepEqual(
    page.commits.map((commit) => commit.subject),
    ['Add the price', 'Start Ledgerly'],
  );
  assert.deepEqual(posts[0]?.payload.branch, { name: 'feat/price' }, 'the river says which branch it reads');
  assert.equal(posts[0]?.payload.ref, 'feat/price');
  const cards = posts.find((post) => post.type === 'timelineCards')?.payload.cards as Record<
    string,
    { steps: { added?: boolean }[] }
  >;
  assert.deepEqual(
    cards[page.commits[0]?.sha as string]?.steps.map((step) => step.added),
    [true],
    'the step is new in that commit',
  );
  await assert.rejects(
    timelineRequest({ type: 'agentView/timeline', ref: '--all' } as never, host as never),
    /not a branch/,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
