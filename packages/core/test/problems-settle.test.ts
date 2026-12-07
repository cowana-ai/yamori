// Concerns crossed off (src/problems/settle.ts), on a temp Ledgerly git repo with a scripted
// session (example data): a decision whose line a later commit took out is settled, with
// that commit named; one still in the code goes to the local agent, which must cite a
// commit and a line of its diff; each concern is asked about once per HEAD.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { screenProblems } from '../src/problems/screen.ts';
import { type Concern, commitsSince, SettledStore, settleTask, settleWith } from '../src/problems/settle.ts';
import { AgentRules } from '../src/rules/files.ts';

const T0 = Date.parse('2026-12-06T09:00:00Z'),
  M = 60_000;
const OLD = "export const YEARLY = ['pro', 'team'];",
  NEW = "export const YEARLY = ['pro', 'team', 'starter'];";
const at = (id: string, n: number, step: Partial<AgentEvent>) =>
  ({
    id: `${id}:${n}`,
    sessionId: id,
    seq: n,
    ts: T0 + n * M,
    agent: 'claude',
    logRef: { file: `${id}.jsonl`, line: n },
    ...step,
  }) as AgentEvent;
const YEARLY = [
  at('c1', 1, { kind: 'prompt', text: 'Add a yearly plan for Pro and Team.' }),
  at('c1', 2, {
    kind: 'claim',
    text: "Legacy Starter isn't covered by the request. I'll assume it should be eligible too.",
  }),
  at('c1', 3, {
    kind: 'edit',
    file: 'src/billing/plans.ts',
    op: 'patch',
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, removed: [OLD], added: [NEW] }],
  }),
  at('c1', 4, { kind: 'claim', text: 'Done.' }),
  at('c1', 5, { kind: 'note', text: 'turn complete' }),
];

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-settle-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  const git = (args: string[], date?: string) =>
    execFileSync('git', args, {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Ada Okafor',
        GIT_AUTHOR_EMAIL: 'ada@example.com',
        GIT_COMMITTER_NAME: 'Ada Okafor',
        GIT_COMMITTER_EMAIL: 'ada@example.com',
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    }).toString();
  git(['init', '-q', '-b', 'main']);
  const write = (text: string) =>
    fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), `${text}\nexport const PRICE = 49;\n`);
  write(NEW);
  git(['add', '.']);
  git(['commit', '-q', '-m', 'Yearly plans'], '2026-12-06T09:10:00Z');
  const home = path.join(dir, 'home');
  const ctx = {
    root,
    home,
    watch: {
      sessions: () => [
        { id: 'c1', agent: 'claude', state: 'done', eventCount: YEARLY.length, lastEventAt: YEARLY.at(-1)?.ts ?? 0 },
      ],
      events: () => YEARLY,
    },
    rules: new AgentRules(root, { home, trusted: () => true }),
    now: () => T0 + 120 * M,
    reach: {},
  };
  return { dir, root, home, ctx, git, write, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a decision a later commit took out of the code is crossed off, naming that commit; one still there goes to the local agent', async () => {
  const r = repo();
  try {
    const handed: Concern[][] = [];
    const ctx = { ...r.ctx, settle: (concerns: Concern[]) => handed.push(concerns) };
    const [open] = (await screenProblems(ctx)).filter((item) => item.kind === 'assumed');
    assert.ok(open && !open.settled, 'still in the code: open');
    assert.equal(handed.at(-1)?.[0]?.id, open?.id, 'handed to the local agent');
    assert.deepEqual(handed.at(-1)?.[0]?.changes, [{ file: 'src/billing/plans.ts', added: [NEW], removed: [OLD] }]);
    // You (or a later session) take Starter out, and commit it.
    r.write(OLD);
    r.git(['commit', '-qam', 'Only Pro and Team can buy yearly'], '2026-12-06T11:00:00Z');
    const calls = handed.length;
    const [done] = (await screenProblems(ctx)).filter((item) => item.kind === 'assumed');
    assert.equal(done?.settled?.how, 'code');
    assert.equal(done?.settled?.subject, 'Only Pro and Team can buy yearly');
    assert.match(done?.settled?.commit ?? '', /^[0-9a-f]{40}$/);
    assert.equal(
      handed.slice(calls).some((list) => list.some((concern) => concern.id === done?.id)),
      false,
      'not handed over again',
    );
    // A day later it has left the list.
    assert.equal(
      (await screenProblems({ ...ctx, now: () => T0 + 120 * M + 25 * 3600_000 })).filter(
        (item) => item.kind === 'assumed',
      ).length,
      0,
    );
  } finally {
    r.cleanup();
  }
});

test('taken out but not committed yet, or never committed here: crossed off, saying which', async () => {
  const r = repo();
  try {
    r.write(OLD);
    const [done] = (await screenProblems(r.ctx)).filter((item) => item.kind === 'assumed');
    assert.deepEqual(
      [done?.settled?.how, done?.settled?.commit, done?.settled?.why],
      ['code', undefined, 'The code no longer has this (taken out, not committed yet).'],
    );
  } finally {
    r.cleanup();
  }
  // A change no commit here ever had (discarded, or on a branch that is not this one).
  const other = repo();
  try {
    other.git(['checkout', '-q', '--orphan', 'clean']);
    other.write(OLD);
    other.git(['add', '.']);
    other.git(['commit', '-qm', 'Plans'], '2026-12-06T09:00:00Z');
    other.git(['branch', '-q', '-D', 'main']);
    const [never] = (await screenProblems(other.ctx)).filter((item) => item.kind === 'assumed');
    assert.equal(never?.settled?.why, 'The code no longer has this: the change was never committed here.');
  } finally {
    other.cleanup();
  }
});

test('the local agent must cite a commit since the concern and a line of its diff; each concern is asked once per HEAD', async () => {
  const r = repo();
  try {
    r.write(`${NEW}\nexport const STARTER_YEARLY_NOTE = 'Starter is yearly only for legacy accounts';`);
    r.git(['commit', '-qam', 'Starter yearly is for legacy accounts only'], '2026-12-06T12:00:00Z');
    const commits = await commitsSince(r.root, T0);
    assert.deepEqual(
      commits.map((commit) => commit.subject),
      ['Starter yearly is for legacy accounts only', 'Yearly plans'],
    );
    assert.match(commits[0]?.diff ?? '', /FILE src\/billing\/plans\.ts\n\+export const STARTER_YEARLY_NOTE/);
    const concern: Concern = {
      id: 'p1',
      kind: 'assumed',
      sentence: 'Starter customers can now pay yearly.',
      changes: [{ file: 'src/billing/plans.ts', added: [NEW], removed: [OLD] }],
      since: T0,
    };
    const task = settleTask(concern, commits);
    assert.match(task.user, /CONCERN: Starter customers can now pay yearly\./);
    assert.match(task.user, /COMMIT [0-9a-f]{12} Starter yearly is for legacy accounts only/);
    const sha = commits[0]?.sha ?? '';
    const accept = task.accept as (value: unknown) => unknown;
    assert.deepEqual(
      accept({
        verdict: 'settled',
        commit: sha.slice(0, 7),
        why: 'Starter is now limited to legacy accounts.',
        line: "export const STARTER_YEARLY_NOTE = 'Starter is yearly only for legacy accounts';",
      }),
      {
        verdict: 'settled',
        commit: sha,
        subject: 'Starter yearly is for legacy accounts only',
        why: 'Starter is now limited to legacy accounts.',
      },
    );
    assert.equal(
      (
        accept({ verdict: 'settled', commit: sha.slice(0, 7), why: 'x', line: 'a line it made up' }) as {
          verdict: string;
        }
      ).verdict,
      'unsure',
      'no real line, no crossing off',
    );
    assert.equal(
      (
        accept({
          verdict: 'settled',
          commit: 'deadbeef',
          why: 'x',
          line: "export const STARTER_YEARLY_NOTE = 'Starter is yearly only for legacy accounts';",
        }) as { verdict: string }
      ).verdict,
      'unsure',
      'not one of these commits',
    );
    assert.equal(
      (
        accept({ verdict: 'open', commit: null, why: 'Starter can still pay yearly.', line: null }) as {
          verdict: string;
        }
      ).verdict,
      'open',
    );
    // Through the runner: settled once; asked once per HEAD.
    let asked = 0;
    const ask = async () => {
      asked++;
      return {
        verdict: 'settled' as const,
        commit: sha,
        subject: 'Starter yearly is for legacy accounts only',
        why: 'Starter is now limited to legacy accounts.',
      };
    };
    let changed = 0;
    await settleWith({ root: r.root, home: r.home }, [concern], ask, () => changed++);
    await settleWith({ root: r.root, home: r.home }, [concern], ask, () => changed++);
    assert.deepEqual([asked, changed], [1, 1]);
    assert.equal(new SettledStore(r.root, { home: r.home }).get('p1')?.how, 'agent');
    // Open at this HEAD: not asked again until the next commit.
    const later: Concern = { ...concern, id: 'p2' };
    let asks = 0;
    const no = async () => {
      asks++;
      return { verdict: 'open' as const, why: 'Starter can still pay yearly.' };
    };
    await settleWith({ root: r.root, home: r.home }, [later], no, () => {});
    await settleWith({ root: r.root, home: r.home }, [later], no, () => {});
    assert.equal(asks, 1);
    r.git(['commit', '-q', '--allow-empty', '-m', 'Bump'], '2026-12-06T13:00:00Z');
    await settleWith({ root: r.root, home: r.home }, [later], no, () => {});
    assert.equal(asks, 2, 'a new commit: asked again');
    // No commits since the concern: nothing to ask.
    const fresh: Concern = { ...concern, id: 'p3', since: Date.parse('2026-12-07T00:00:00Z') };
    await settleWith({ root: r.root, home: r.home }, [fresh], no, () => {});
    assert.equal(asks, 2);
  } finally {
    r.cleanup();
  }
});
