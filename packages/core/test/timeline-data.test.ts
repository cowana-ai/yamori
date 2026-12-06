// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the fixtures are TypeScript source with template literals.
// "Your project's history" T1 (src/timeline/): commits on the first-parent line, a page at a
// time, matched to agent sessions by snapshots, trailers or time and paths (with the reason
// and evidence), and the step cards each commit changed. Throwaway Ledgerly repos only; the
// timeline itself never writes to the repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { History } from '../src/history/capture.ts';
import type { StepInfo, StepMap } from '../src/history/evidence.ts';
import { git as readGit } from '../src/timeline/git.ts';
import { Timeline } from '../src/timeline/index.ts';

const require = createRequire(import.meta.url);
const project = require('../src/project/graph.cjs');
const indexer = new project.Indexer();
const M = 60_000,
  H = 60 * M,
  DAY = 24 * H;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const ENV = (() => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_AUTHOR_NAME: 'Ada',
    GIT_AUTHOR_EMAIL: 'ada@ledgerly.example',
    GIT_COMMITTER_NAME: 'Ada',
    GIT_COMMITTER_EMAIL: 'ada@ledgerly.example',
  };
})();
const FILES: Record<string, string> = {
  'src/billing/plans.ts':
    "export const YEARLY = ['pro', 'team'];\n\nexport function price(plan: string) {\n  return plan === 'team' ? 49 : 19;\n}\n",
  'src/checkout/checkout.ts':
    "import { price } from '../billing/plans';\n\nexport function checkout(plan: string) {\n  return { plan, total: price(plan) };\n}\n",
  'src/refunds/refund.ts':
    'export function refund(paid: number, days: number) {\n  return paid * (1 - days / 30);\n}\n',
  'src/emails/welcome.ts': 'export function welcomeEmail(name: string) {\n  return `Welcome, ${name}!`;\n}\n',
  'README.md': '# Ledgerly\n',
  '.gitignore': 'node_modules/\n',
};
const step = (id: string, file: string, symbol: string, line: number, what: string): StepInfo => {
  const [part, stage, position] = id.split('/') as [string, string, string];
  return { id, part, stage, position: Number(position), file, symbol, line, what };
};
let STEPS: StepInfo[] = [
  step('billing/plans/0', 'src/billing/plans.ts', 'price', 3, 'Works out the price'),
  step('billing/checkout/0', 'src/checkout/checkout.ts', 'checkout', 3, 'Charges the card'),
  step('billing/refunds/0', 'src/refunds/refund.ts', 'refund', 1, 'Works out the refund'),
  step('emails/welcome/0', 'src/emails/welcome.ts', 'welcomeEmail', 1, 'Writes the welcome email'),
];
const map: StepMap = {
  steps: (file) => STEPS.filter((item) => item.file === file),
  files: () => [...new Set(STEPS.map((item) => item.file))],
  symbols: async (file, text) =>
    ((await indexer.extract(file, text)).defs ?? []).map(
      (def: { name: string; kind: string; start: number; end: number }) => ({
        name: def.name,
        kind: def.kind,
        start: def.start,
        end: def.end,
      }),
    ),
  dependents: () => [],
  partsOf: (file) => [...new Set(STEPS.filter((item) => item.file === file).map((item) => item.part))],
  partName: (part) => part,
  stageName: (_part, stage) => stage,
};

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-timeline-')));
const run = (cwd: string, args: string[], at?: number, input?: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    input,
    env: at
      ? {
          ...ENV,
          GIT_AUTHOR_DATE: `${Math.floor(at / 1000)} +0000`,
          GIT_COMMITTER_DATE: `${Math.floor(at / 1000)} +0000`,
        }
      : ENV,
  });
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const commit = (root: string, at: number, message: string, paths: string[] = ['-A']) => {
  run(root, ['add', ...paths]);
  run(root, ['commit', '-q', '-m', message], at);
  return run(root, ['rev-parse', 'HEAD']).trim();
};
function repo() {
  const dir = temp(),
    root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  run(root, ['init', '-q', '-b', 'main']);
  write(root, FILES);
  commit(root, T0, 'Start Ledgerly');
  let clock = T0;
  const history = new History(root, { home: path.join(dir, 'home'), now: () => clock });
  return { dir, root, history, at: (ms: number) => (clock = ms) };
}
// The log tailer's sessions: edits (and a prompt) at times inside the session.
interface FakeSession {
  id: string;
  agent: string;
  start: number;
  end: number;
  edits?: string[];
  cwd?: string;
}
function source(sessions: FakeSession[]) {
  return {
    sessions: () =>
      sessions.map((session) => ({
        id: session.id,
        agent: session.agent,
        title: `Work ${session.id}`,
        cwd: session.cwd ?? '',
        startedAt: session.start,
        lastEventAt: session.end,
      })),
    events: (id: string): AgentEvent[] => {
      const session = sessions.find((item) => item.id === id) as FakeSession;
      const event = (seq: number, kind: AgentEvent['kind'], over: Partial<AgentEvent>) =>
        ({
          id: `${id}:${seq}`,
          sessionId: id,
          seq,
          agent: session.agent,
          kind,
          logRef: { file: `${id}.jsonl`, line: seq },
          ...over,
        }) as AgentEvent;
      return [
        event(1, 'prompt', { ts: session.start, text: 'Add a yearly plan for Pro and Team.' }),
        ...(session.edits ?? []).map((file, n) => event(n + 2, 'edit', { ts: session.start + (n + 1) * M, file })),
        event(99, 'claim', { ts: session.end, text: 'Done.' }),
      ];
    },
  };
}
const fingerprint = (root: string) => ({
  head: run(root, ['rev-parse', 'HEAD']).trim(),
  refs: run(root, ['for-each-ref', '--format=%(refname) %(objectname)']),
  index: crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(root, '.git', 'index')))
    .digest('hex'),
  status: execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    env: { ...ENV, GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
  }),
});

test('rule 1: a commit whose tree equals a snapshot matches its session, even an hour later; a squash too', async () => {
  const { root, history, at } = repo();
  at(T0 + H);
  await history.snapshot({ agent: 'claude', session: 's1', turn: 0 });
  write(root, { 'src/billing/plans.ts': FILES['src/billing/plans.ts']?.replace('19', '15') as string });
  at(T0 + H + 5 * M);
  await history.snapshot({ agent: 'claude', session: 's1' });
  write(root, {
    'src/emails/welcome.ts': 'export function welcomeEmail(name: string) {\n  return `Hi, ${name}!`;\n}\n',
  });
  at(T0 + H + 10 * M);
  const last = await history.snapshot({ agent: 'claude', session: 's1' });
  // Both turns in one commit, two hours later (outside the time window).
  const sha = commit(root, T0 + 3 * H, 'Cheaper starter plan and a friendlier email');
  const timeline = new Timeline(root, { sessions: source([]), history, now: () => NOW });
  const page = await timeline.page();
  const found = page.commits.find((item) => item.sha === sha);
  assert.deepEqual(found?.match, {
    session: 's1',
    agent: 'claude',
    rule: 'snapshot',
    evidence: { snapshot: last.commit, tree: 'equal' },
  });
  assert.equal(
    page.commits.find((item) => item.subject === 'Start Ledgerly')?.match,
    undefined,
    'the start has no session',
  );
});

test('rule 1: a rebased commit contains the session’s snapshot (same content for every path it changed) and matches', async () => {
  const { root, history, at } = repo();
  at(T0 + H);
  await history.snapshot({ agent: 'codex', session: 'x1', turn: 0 });
  write(root, {
    'src/refunds/refund.ts': 'export function refund(paid: number, days: number) {\n  return paid * (days / 30);\n}\n',
  });
  at(T0 + H + 5 * M);
  const done = await history.snapshot({ agent: 'codex', session: 'x1' });
  // Someone else's README change lands first; the refund work goes on top of it.
  write(root, { 'README.md': '# Ledgerly\n\nBilling for small teams.\n' });
  const readme = commit(root, T0 + 4 * H, 'Describe Ledgerly', ['README.md']);
  const refund = commit(root, T0 + 5 * H, 'Refunds by days left');
  const timeline = new Timeline(root, { history, now: () => NOW });
  const page = await timeline.page();
  assert.deepEqual(page.commits.find((item) => item.sha === refund)?.match, {
    session: 'x1',
    agent: 'codex',
    rule: 'snapshot',
    evidence: { snapshot: done.commit, tree: 'contains' },
  });
  assert.equal(
    page.commits.find((item) => item.sha === readme)?.match,
    undefined,
    'it did not change what the session changed',
  );
});

test('rule 1: a Yamori-Session trailer names the session', async () => {
  const { root, history, at } = repo();
  at(T0 + H);
  await history.snapshot({ agent: 'claude', session: 's7', turn: 0 });
  write(root, { 'README.md': '# Ledgerly\n\nYearly plans.\n' });
  run(root, ['add', '-A']);
  run(root, ['commit', '-q', '-m', 'Mention yearly plans\n\nYamori-Session: s7'], T0 + 9 * H);
  const page = await new Timeline(root, { history, now: () => NOW }).page();
  assert.deepEqual(page.commits[0]?.match, {
    session: 's7',
    agent: 'claude',
    rule: 'snapshot',
    evidence: { trailer: 'Yamori-Session: s7' },
  });
});

test('rule 2: an agent trailer and that agent’s one session around the commit; two such sessions match none', async () => {
  const { root } = repo();
  write(root, { 'README.md': '# Ledgerly\n\nInvoices.\n' });
  run(root, ['add', '-A']);
  run(
    root,
    ['commit', '-q', '-m', 'Invoices\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'],
    T0 + 2 * H + 10 * M,
  );
  const one = [{ id: 'c1', agent: 'claude', start: T0 + H, end: T0 + 2 * H, edits: ['src/billing/plans.ts'] }];
  const page = await new Timeline(root, { sessions: source(one), now: () => NOW }).page();
  assert.deepEqual(page.commits[0]?.match, {
    session: 'c1',
    agent: 'claude',
    rule: 'trailer',
    evidence: {
      trailer: 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
      window: { start: T0 + H, end: T0 + 2 * H + 30 * M },
      paths: { edited: 0, changed: 1 },
    },
  });
  const two = [...one, { id: 'c2', agent: 'claude', start: T0 + 90 * M, end: T0 + 2 * H + 5 * M }];
  const both = await new Timeline(root, { sessions: source(two), now: () => NOW }).page();
  assert.equal(both.commits[0]?.match, undefined);
  assert.deepEqual(both.commits[0]?.unmatched, { ambiguous: { rule: 'trailer', sessions: ['c1', 'c2'] } });
  // A Codex session at the same time does not count for a Claude trailer.
  const codex = [{ id: 'x1', agent: 'codex', start: T0 + H, end: T0 + 2 * H }];
  assert.equal(
    (await new Timeline(root, { sessions: source(codex), now: () => NOW }).page()).commits[0]?.match,
    undefined,
  );
});

test('rule 3: within 30 min after the session and 60% of its paths edited; less, later or two sessions match none', async () => {
  const { root } = repo();
  write(root, {
    'src/billing/plans.ts': FILES['src/billing/plans.ts']?.replace('49', '45') as string,
    'src/checkout/checkout.ts': FILES['src/checkout/checkout.ts']?.replace('total', 'amount') as string,
    'README.md': '# Ledgerly\n\nPrices.\n',
  });
  const sha = commit(root, T0 + 2 * H + 20 * M, 'Prices');
  const session = {
    id: 'x2',
    agent: 'codex',
    start: T0 + H,
    end: T0 + 2 * H,
    edits: ['src/billing/plans.ts', 'src/checkout/checkout.ts'],
  };
  const page = await new Timeline(root, { sessions: source([session]), now: () => NOW }).page();
  assert.deepEqual(page.commits.find((item) => item.sha === sha)?.match, {
    session: 'x2',
    agent: 'codex',
    rule: 'time-paths',
    evidence: { window: { start: T0 + H, end: T0 + 2 * H + 30 * M }, paths: { edited: 2, changed: 3 } },
  });
  // One path of three: not enough.
  const few = { ...session, edits: ['src/billing/plans.ts'] };
  assert.equal(
    (await new Timeline(root, { sessions: source([few]), now: () => NOW }).page()).commits[0]?.match,
    undefined,
  );
  // Ended 31 minutes before the commit: outside the window.
  const early = { ...session, end: T0 + 2 * H + 20 * M - 31 * M };
  assert.equal(
    (await new Timeline(root, { sessions: source([early]), now: () => NOW }).page()).commits[0]?.match,
    undefined,
  );
  // Two sessions edited the same paths in the window: ambiguous, no match.
  const twin = { ...session, id: 'c3', agent: 'claude', start: T0 + 90 * M };
  const both = await new Timeline(root, { sessions: source([session, twin]), now: () => NOW }).page();
  assert.equal(both.commits[0]?.match, undefined);
  assert.deepEqual(both.commits[0]?.unmatched, { ambiguous: { rule: 'time-paths', sessions: ['c3', 'x2'] } });
  // No log at all: no match and nothing ambiguous.
  const none = await new Timeline(root, { now: () => NOW }).page();
  assert.equal(none.commits[0]?.match, undefined);
  assert.equal(none.commits[0]?.unmatched, undefined);
});

test('merges diff against the first parent; side-branch commits stay off the line; renames keep where they came from', async () => {
  const { root } = repo();
  run(root, ['checkout', '-q', '-b', 'side']);
  write(root, {
    'src/emails/welcome.ts': 'export function welcomeEmail(name: string) {\n  return `Welcome aboard, ${name}!`;\n}\n',
  });
  const side = commit(root, T0 + H, 'Warmer welcome');
  run(root, ['checkout', '-q', 'main']);
  write(root, { 'README.md': '# Ledgerly\n\nTeams.\n' });
  commit(root, T0 + 2 * H, 'Teams');
  run(root, ['merge', '-q', '--no-ff', '-m', 'Merge side', 'side'], T0 + 3 * H);
  run(root, ['mv', 'src/refunds/refund.ts', 'src/refunds/refunds.ts']);
  const moved = commit(root, T0 + 4 * H, 'Rename refunds');
  const page = await new Timeline(root, { now: () => NOW }).page();
  assert.deepEqual(
    page.commits.map((item) => item.subject),
    ['Rename refunds', 'Merge side', 'Teams', 'Start Ledgerly'],
  );
  assert.ok(!page.commits.some((item) => item.sha === side), 'first-parent line only');
  const merge = page.commits[1];
  assert.equal(merge?.merge, true);
  assert.deepEqual(merge?.paths, [{ status: 'M', path: 'src/emails/welcome.ts' }], 'what the merge brought in');
  assert.deepEqual(page.commits.find((item) => item.sha === moved)?.paths, [
    { status: 'R', path: 'src/refunds/refunds.ts', from: 'src/refunds/refund.ts' },
  ]);
  assert.deepEqual(page.commits[3]?.author, { name: 'Ada', email: 'ada@ledgerly.example' });
  assert.equal(page.commits[3]?.commitTime, T0);
});

test('step cards: before and after for each changed step; formatting, comments and files with no steps are small; a rename reads the old name', async () => {
  const { root } = repo();
  STEPS = STEPS.map((item) => (item.id === 'billing/refunds/0' ? { ...item, file: 'src/refunds/refunds.ts' } : item));
  try {
    write(root, {
      'src/billing/plans.ts':
        "export const YEARLY = ['pro', 'team'];\n\nexport function price(plan: string, yearly = false) {\n  const monthly = plan === 'team' ? 49 : 19;\n  return yearly ? monthly * 12 * 0.8 : monthly;\n}\n",
    });
    const priced = commit(root, T0 + H, 'Yearly price');
    write(root, {
      'src/billing/plans.ts':
        "export const YEARLY = ['pro', 'team'];\n\n// The price per period.\nexport function price(plan: string, yearly = false) {\n  const monthly   = plan === 'team' ? 49 : 19;\n  return yearly ? monthly * 12 * 0.8 : monthly;\n}\n",
    });
    const comment = commit(root, T0 + 2 * H, 'Comment the price');
    write(root, { 'README.md': '# Ledgerly\n\nYearly.\n' });
    const readme = commit(root, T0 + 3 * H, 'Readme');
    run(root, ['mv', 'src/refunds/refund.ts', 'src/refunds/refunds.ts']);
    const moved = commit(root, T0 + 4 * H, 'Rename refunds');
    write(root, {
      'src/refunds/refunds.ts':
        'export function refund(paid: number, days: number) {\n  return paid * (days / 30);\n}\n',
    });
    const fixed = commit(root, T0 + 5 * H, 'Refund by days left');
    const timeline = new Timeline(root, { map: () => map, now: () => NOW });
    const { commits } = await timeline.page();
    const cards = async (sha: string) => timeline.cards(commits.find((item) => item.sha === sha) as never);
    const yearly = await cards(priced);
    assert.equal(yearly?.small, false);
    assert.deepEqual(
      yearly?.steps.map((item) => [item.stepId, item.part, item.what, item.hunks.length > 0]),
      [['billing/plans/0', 'billing', 'Works out the price', true]],
    );
    assert.match(yearly?.steps[0]?.before ?? '', /return plan === 'team' \? 49 : 19;/);
    assert.match(yearly?.steps[0]?.after ?? '', /monthly \* 12 \* 0\.8/);
    assert.equal(yearly?.parent, commits.find((item) => item.subject === 'Start Ledgerly')?.sha);
    for (const sha of [comment, readme, moved]) assert.deepEqual((await cards(sha))?.steps, [], 'small');
    assert.equal((await cards(moved))?.small, true);
    const refund = await cards(fixed);
    assert.deepEqual(
      refund?.steps.map((item) => item.stepId),
      ['billing/refunds/0'],
    );
    assert.equal(await cards(fixed), refund, 'cached by sha');
    assert.equal(await new Timeline(root, { now: () => NOW }).cards(commits[0] as never), undefined, 'no map yet');
  } finally {
    STEPS = STEPS.map((item) => (item.id === 'billing/refunds/0' ? { ...item, file: 'src/refunds/refund.ts' } : item));
  }
});

test('step cards: a commit that only changes module-level data (a dict of plans) lights the steps that read it, in another file too', async () => {
  const { root } = repo();
  const credit = step('billing/credit/0', 'src/refunds/credit.ts', 'credit', 3, 'Gives back half a month');
  STEPS = [...STEPS, credit];
  try {
    write(root, {
      'src/billing/catalog.ts': 'export const PLANS = {\n  pro: 19,\n  team: 49,\n};\n\nexport const UNUSED = 1;\n',
      'src/refunds/credit.ts':
        "import { PLANS } from '../billing/catalog';\n\nexport function credit(plan: string) {\n  return PLANS[plan] / 2;\n}\n",
    });
    commit(root, T0 + H, 'Catalog and credit');
    write(root, {
      'src/billing/catalog.ts':
        'export const PLANS = {\n  pro: 19,\n  team: 49,\n  family: 49,\n};\n\nexport const UNUSED = 1;\n',
    });
    const family = commit(root, T0 + 2 * H, 'Family plan');
    write(root, {
      'src/billing/catalog.ts':
        'export const PLANS = {\n  pro: 19,\n  team: 49,\n  family: 49,\n};\n\nexport const UNUSED = 2;\n',
    });
    const unused = commit(root, T0 + 3 * H, 'Unused');
    const timeline = new Timeline(root, { map: () => map, now: () => NOW });
    const { commits } = await timeline.page();
    const cards = async (sha: string) => timeline.cards(commits.find((item) => item.sha === sha) as never);
    const lit = await cards(family);
    assert.equal(lit?.small, false);
    assert.deepEqual(
      lit?.steps.map((item) => [item.stepId, item.file]),
      [['billing/credit/0', 'src/refunds/credit.ts']],
    );
    assert.match(lit?.steps[0]?.after ?? '', /family: 49/);
    assert.ok((lit?.steps[0]?.hunks.length ?? 0) > 0, 'the data hunk');
    assert.equal((await cards(unused))?.small, true, 'data nobody reads');
  } finally {
    STEPS = STEPS.filter((item) => item.id !== credit.id);
  }
});

test('2,000 commits: the first page (the last 30 days) is read and matched in under 300 ms; later pages cover the rest once', async (t) => {
  const dir = temp(),
    root = path.join(dir, 'ledgerly');
  fs.mkdirSync(root);
  run(root, ['init', '-q', '-b', 'main']);
  // 2,000 commits over 200 days, through fast-import (the test's own repo).
  const start = NOW - 200 * DAY;
  const lines: string[] = [];
  for (let n = 0; n < 2000; n++) {
    const at = Math.floor((start + n * 2.4 * H) / 1000);
    const text = `export const VALUE_${n} = ${n};\n`;
    const message = `Change ${n}`;
    lines.push(
      'commit refs/heads/main',
      `mark :${n + 1}`,
      `author Ada <ada@ledgerly.example> ${at} +0000`,
      `committer Ada <ada@ledgerly.example> ${at} +0000`,
      `data ${Buffer.byteLength(message)}`,
      message,
      ...(n ? [`from :${n}`] : []),
      `M 100644 inline src/values/v${n % 50}.ts`,
      `data ${Buffer.byteLength(text)}`,
      text,
    );
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: `${lines.join('\n')}\n`, env: ENV });
  const sessions = Array.from({ length: 20 }, (_, n) => ({
    id: `s${n}`,
    agent: n % 2 ? 'codex' : 'claude',
    start: NOW - (n + 1) * DAY,
    end: NOW - (n + 1) * DAY + H,
    edits: [`src/values/v${n}.ts`],
  }));
  const timeline = new Timeline(root, { sessions: source(sessions), now: () => NOW });
  await timeline.page(); // warm up node and git once
  const fresh = new Timeline(root, { sessions: source(sessions), now: () => NOW });
  const began = performance.now();
  const first = await fresh.page();
  const took = performance.now() - began;
  t.diagnostic(`first page: ${first.commits.length} commits in ${took.toFixed(0)} ms`);
  assert.ok(took < 300, `first page took ${took.toFixed(0)} ms`);
  assert.ok(
    first.commits.every((item) => item.commitTime >= NOW - 30 * DAY - 1000),
    'the last 30 days',
  );
  // One every 2.4 hours: 300 in the last 30 days (the newest is 2.4 hours old).
  assert.equal(first.commits.length, 300);
  assert.ok(first.more);
  const seen = new Set(first.commits.map((item) => item.sha));
  let cursor: string | undefined = first.more;
  let pages = 1;
  while (cursor) {
    const next = await fresh.page(cursor);
    for (const item of next.commits) {
      assert.ok(!seen.has(item.sha), 'no commit twice');
      seen.add(item.sha);
    }
    cursor = next.more;
    pages++;
  }
  assert.equal(seen.size, 2000);
  assert.equal(pages, 7);
  // A capped page continues from where it stopped.
  const capped = await fresh.page(undefined, { max: 50 });
  assert.equal(capped.commits.length, 50);
  const rest = await fresh.page(capped.more, { max: 50 });
  assert.equal(rest.commits[0]?.subject, `Change ${1999 - 50}`);
});

test('same repo, logs and snapshots, same output; and the timeline never writes to the repo', async () => {
  const { root, history, at } = repo();
  at(T0 + H);
  await history.snapshot({ agent: 'claude', session: 's1', turn: 0 });
  write(root, { 'src/billing/plans.ts': FILES['src/billing/plans.ts']?.replace('19', '17') as string });
  at(T0 + H + 5 * M);
  await history.snapshot({ agent: 'claude', session: 's1' });
  commit(root, T0 + 2 * H, 'Cheaper');
  write(root, { 'README.md': '# Ledgerly\n\nDirty.\n' });
  const before = fingerprint(root);
  const sessions = source([{ id: 'x1', agent: 'codex', start: T0 + H, end: T0 + 3 * H, edits: ['README.md'] }]);
  const one = new Timeline(root, { sessions, history, map: () => map, now: () => NOW });
  const two = new Timeline(root, { sessions, history, map: () => map, now: () => NOW });
  const [a, b] = [await one.page(), await two.page()];
  assert.deepEqual(a, b);
  assert.deepEqual(await one.cards(a.commits[0] as never), await two.cards(b.commits[0] as never));
  assert.deepEqual(fingerprint(root), before);
  await assert.rejects(readGit(root, ['commit', '-m', 'x']), /not read-only/);
  await assert.rejects(readGit(root, ['update-ref', 'refs/heads/x', 'HEAD']), /not read-only/);
});

test('sessions: a folder stored as "~/…" or "." is the project (not a worktree); another folder is; resumed sessions split at gaps over 30 min', async () => {
  const { timelineSessions } = await import('../src/timeline/sessions.ts');
  const { root } = repo();
  const home = os.homedir();
  const inHome = root.startsWith(`${home}/`) ? `~${root.slice(home.length)}` : root;
  const source = (cwd: string, times: number[]) => ({
    sessions: () => [{ id: 's', agent: 'claude', title: 't', cwd, startedAt: times[0], lastEventAt: times.at(-1) }],
    events: () =>
      times.map(
        (ts, n) =>
          ({
            id: `s:${n}`,
            sessionId: 's',
            seq: n,
            agent: 'claude',
            ts,
            kind: 'claim',
            text: 'x',
            logRef: { file: 's.jsonl', line: n + 1 },
          }) as never,
      ),
  });
  const times = [T0, T0 + 10 * M, T0 + 35 * M, T0 + 3 * DAY, T0 + 3 * DAY + 20 * M];
  for (const cwd of [root, '.', inHome]) {
    const [session] = timelineSessions(root, source(cwd, times));
    assert.equal(session?.worktree, false, cwd);
  }
  assert.equal(timelineSessions(root, source(path.join(path.dirname(root), 'ledgerly-wt'), times))[0]?.worktree, true);
  assert.deepEqual(timelineSessions(root, source(root, times))[0]?.spans, [
    { start: T0, end: T0 + 35 * M },
    { start: T0 + 3 * DAY, end: T0 + 3 * DAY + 20 * M },
  ]);
});

test('"You": the git email from config files (the repo over the global ones, a linked worktree’s common config), read without git', async () => {
  const { userEmail } = await import('../src/timeline/git.ts');
  const { root, dir } = repo();
  const home = path.join(dir, 'fake-home');
  fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
  const env = { HOME: home } as NodeJS.ProcessEnv;
  assert.equal(userEmail(root, env), undefined, 'no email anywhere');
  fs.writeFileSync(path.join(home, '.config', 'git', 'config'), '[user]\n\temail = Ada@Ledgerly.example\n');
  assert.equal(userEmail(root, env), 'ada@ledgerly.example', 'the global config, lower case');
  fs.writeFileSync(
    path.join(home, '.gitconfig'),
    '[core]\n\teditor = vim\n[user]\n  name = Ada\n  email = "ada@home.example" ; a comment\n',
  );
  assert.equal(userEmail(root, env), 'ada@home.example', '~/.gitconfig before the XDG one');
  fs.appendFileSync(path.join(root, '.git', 'config'), '[user]\n\temail = ada@work.example\n');
  assert.equal(userEmail(root, env), 'ada@work.example', 'the repository’s own config first');
  const linked = path.join(dir, 'ledgerly-wt');
  run(root, ['worktree', 'add', '-q', '--detach', linked, 'HEAD']);
  assert.equal(userEmail(linked, env), 'ada@work.example', 'a linked worktree reads the common config');
  const timeline = new Timeline(root, { me: () => 'ben@ledgerly.example', now: () => NOW });
  assert.equal(timeline.me(), 'ben@ledgerly.example');
});

test('the branch: read from HEAD as a file (a name, a detached commit, a linked worktree’s own HEAD); sessions from another branch stay out unless their work landed here', async () => {
  const { currentBranch } = await import('../src/timeline/git.ts');
  const { timelineRequest } = await import('../src/timeline/requests.ts');
  const { root, dir } = repo();
  assert.deepEqual(currentBranch(root), { name: 'main' });
  const linked = path.join(dir, 'ledgerly-wt');
  run(root, ['worktree', 'add', '-q', '-b', 'feat/yearly', linked]);
  assert.deepEqual(currentBranch(linked), { name: 'feat/yearly' });
  run(root, ['checkout', '-q', '--detach']);
  assert.deepEqual(currentBranch(root), { detached: run(root, ['rev-parse', 'HEAD']).trim() });
  run(root, ['checkout', '-q', 'main']);
  // A commit on main from a session that worked on feat/refunds (its pull request merged).
  write(root, {
    'src/refunds/refund.ts': 'export function refund(paid: number, days: number) {\n  return paid * (days / 30);\n}\n',
  });
  commit(root, T0 + 2 * H, 'Refunds by days left');
  const rows = [
    {
      id: 'merged',
      agent: 'codex',
      title: 'refunds',
      branch: 'feat/refunds',
      startedAt: T0 + 2 * H - 20 * M,
      lastEventAt: T0 + 2 * H - 5 * M,
      edits: ['src/refunds/refund.ts'],
    },
    {
      id: 'elsewhere',
      agent: 'claude',
      title: 'other',
      branch: 'feat/other',
      startedAt: T0 + 3 * H,
      lastEventAt: T0 + 4 * H,
      edits: ['README.md'],
    },
    {
      id: 'here',
      agent: 'claude',
      title: 'here',
      branch: 'main',
      startedAt: T0 + 5 * H,
      lastEventAt: T0 + 6 * H,
      edits: ['README.md'],
    },
    {
      id: 'unknown',
      agent: 'claude',
      title: 'no branch',
      startedAt: T0 + 7 * H,
      lastEventAt: T0 + 8 * H,
      edits: ['README.md'],
    },
  ];
  const sessions = {
    sessions: () => rows.map(({ edits: _edits, ...row }) => row),
    events: (id: string) => {
      const row = rows.find((item) => item.id === id) as (typeof rows)[number];
      return row.edits.map(
        (file, n) =>
          ({
            id: `${id}:${n}`,
            sessionId: id,
            seq: n,
            agent: row.agent,
            ts: row.startedAt + (n + 1) * M,
            kind: 'edit',
            file,
            logRef: { file: `${id}.jsonl`, line: n + 1 },
          }) as never,
      );
    },
  };
  const posts: { type: string; payload: Record<string, unknown> }[] = [];
  const timeline = new Timeline(root, { sessions, now: () => NOW });
  await timelineRequest({ type: 'agentView/timeline' }, {
    timeline,
    post: (type: string, payload: Record<string, unknown>) => posts.push({ type, payload }),
  } as never);
  const sent = posts.find((post) => post.type === 'timeline')?.payload as {
    branch: unknown;
    sessions: { id: string }[];
  };
  assert.deepEqual(sent.branch, { name: 'main' });
  assert.deepEqual(
    sent.sessions.map((session) => session.id).sort(),
    ['here', 'merged', 'unknown'],
    'feat/other stays out; feat/refunds is in, its work is on main',
  );
});
