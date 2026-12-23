// Sending a problem back to the same agent session (src/problems/screen.ts), on a temp Ledgerly
// repo with a scripted session (example data). The message is written from the problem in
// plain words; the route is the live session, else resuming it by id, else a separate copy at
// its snapshot, else copying; nothing is sent without a send request (the click); a send and a
// dismiss are remembered outside the repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findAgentCli } from '../src/agentwatch/agent-clis.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { History } from '../src/history/capture.ts';
import { messageFor, problemRequest, routeFor, screenProblems } from '../src/problems/screen.ts';
import { AgentRules } from '../src/rules/files.ts';

const T0 = Date.parse('2026-12-06T09:00:00Z'),
  M = 60_000;
type Step = Partial<AgentEvent> & { kind: AgentEvent['kind'] };
const script = (id: string, steps: Step[], agent: AgentEvent['agent'] = 'claude'): AgentEvent[] =>
  steps.map(
    (step, n) =>
      ({
        id: `${id}:${n + 1}`,
        sessionId: id,
        seq: n + 1,
        ts: T0 + n * M,
        agent,
        logRef: { file: `${id}.jsonl`, line: n + 1 },
        ...step,
      }) as AgentEvent,
  );
// "Add a Family plan": it said it would add a refund test next, and did not.
const FAMILY = script('c1', [
  { kind: 'prompt', text: 'Add a Family plan at 49 a month.' },
  {
    kind: 'edit',
    file: 'src/billing/plans.ts',
    op: 'patch',
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, removed: ['a'], added: ['b'] }],
  },
  { kind: 'claim', text: "Family costs 49 a month now. I'll add a refund test for Family next." },
  { kind: 'note', text: 'turn complete' },
]);
const CLEAN = script('c2', [
  { kind: 'prompt', text: 'Round the yearly price.' },
  {
    kind: 'edit',
    file: 'src/billing/plans.ts',
    op: 'patch',
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, removed: ['b'], added: ['c'] }],
  },
  { kind: 'run', cmd: 'npm test', exit: 0, isTest: true, outputTail: '# pass 40\n# fail 0' },
  { kind: 'claim', text: 'Rounded; all tests pass.', flags: ['tests_pass'] },
  { kind: 'note', text: 'turn complete' },
]);

function world(sessions: { id: string; agent: string; state: string; events: AgentEvent[] }[]) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-send-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), 'export const x = 1;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const home = path.join(dir, 'home');
  const watch = {
    sessions: () =>
      sessions.map((item) => ({
        id: item.id,
        agent: item.agent,
        state: item.state,
        eventCount: item.events.length,
        lastEventAt: item.events.at(-1)?.ts ?? 0,
        partial: false,
      })),
    events: (id: string) => sessions.find((item) => item.id === id)?.events ?? [],
  };
  const rules = new AgentRules(root, { home, trusted: () => true });
  const terminals: { cwd: string; command: string; name: string }[] = [];
  const typed: { sessionId: string; text: string }[] = [];
  const redos: { sessionId: string; commit: string; reply: string }[] = [];
  return {
    dir,
    root,
    home,
    watch,
    rules,
    terminals,
    typed,
    redos,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('the message is plain words from the problem: what it said, then what to do; the live session also gets the rules (it does not re-read AGENTS.md)', () => {
  const problem = {
    id: 'p',
    kind: 'promise' as const,
    group: 'contradiction' as const,
    sentence: '',
    evidence: [],
    sessionId: 'c1',
    agent: 'claude' as const,
    ts: 0,
    facts: { quote: "I'll add a refund test for Family next", test: 'yes' },
  };
  assert.equal(messageFor(problem), 'You said you would add a refund test for Family. Add it now, then run the tests.');
  assert.equal(
    messageFor(problem, ['Use pytest, not unittest.', 'Ask before adding a package.']),
    'You said you would add a refund test for Family. Add it now, then run the tests.\n\nOur rules here: Use pytest, not unittest. Ask before adding a package.',
  );
  const claim = {
    ...problem,
    kind: 'claim' as const,
    facts: { claim: 'added-test', quote: 'I added a test for yearly refunds' },
  };
  assert.equal(
    messageFor(claim),
    'You said you added a test for yearly refunds, but no test was added. Add it now, then run the tests.',
  );
  const failed = {
    ...problem,
    kind: 'claim' as const,
    facts: { claim: 'tests-pass', quote: 'All tests pass.', cmd: 'npm test' },
  };
  assert.equal(
    messageFor(failed),
    'You said “All tests pass”, but your last test run (npm test) failed. Run the tests again, fix what fails, and show me the output.',
  );
});

test('the route: the live session when it can be reached; else resume it by id; else a separate copy at its snapshot; else copy', () => {
  const base = { agent: 'claude', sessionId: 'c1a0de00-0000-4000-8000-0000000000f7', agentName: 'Claude Code' };
  const live = routeFor({ ...base, state: 'live', reachable: true, cli: '/usr/local/bin/claude', terminal: true });
  assert.equal(live.how, 'live');
  assert.equal(live.subtitle, 'Into the live session: Claude Code is still running in Yamori’s terminal.');
  const resume = routeFor({ ...base, state: 'done', reachable: false, cli: '/usr/local/bin/claude', terminal: true });
  assert.deepEqual(
    [resume.how, resume.command],
    ['resume', "'/usr/local/bin/claude' --resume c1a0de00-0000-4000-8000-0000000000f7"],
  );
  assert.match(
    resume.subtitle,
    /^Into the same session: Yamori resumes it in a terminal \(claude --resume c1a0de00…\)\. It reads AGENTS\.md again, so the rules are not repeated\.$/,
  );
  const codex = routeFor({
    ...base,
    agent: 'codex',
    agentName: 'Codex',
    state: 'done',
    reachable: false,
    cli: '/opt/codex',
    terminal: true,
  });
  assert.equal(codex.command, "'/opt/codex' resume c1a0de00-0000-4000-8000-0000000000f7");
  // Cursor cannot resume a session by id: a separate copy at its snapshot, last resort.
  const copyAt = routeFor({
    ...base,
    agent: 'cursor',
    agentName: 'Cursor',
    state: 'done',
    reachable: false,
    cli: '/x/cursor-agent',
    terminal: true,
    snapshot: 'a'.repeat(40),
    snapshotTs: T0,
  });
  assert.equal(copyAt.how, 'worktree');
  assert.match(
    copyAt.subtitle,
    /^This session can’t be resumed, so Cursor starts in a separate copy of the project at its \d\d:\d\d snapshot\. Your folder stays as it is\.$/,
  );
  // No CLI, or still running somewhere Yamori cannot type into: copy.
  assert.equal(routeFor({ ...base, state: 'done', reachable: false, terminal: true }).how, 'copy');
  const elsewhere = routeFor({
    ...base,
    state: 'live',
    reachable: false,
    cli: '/usr/local/bin/claude',
    terminal: true,
  });
  assert.equal(elsewhere.how, 'copy');
  assert.match(elsewhere.subtitle, /still working in another window/);
  // The browser host opens no terminal: the command to run, to copy.
  const browser = routeFor({ ...base, state: 'done', reachable: false, cli: '/usr/local/bin/claude', terminal: false });
  assert.deepEqual([browser.how, browser.manual], ['resume', true]); // Grok resumes by id too; Antigravity's agy reaches its CLI's conversations (the message with -i),
  // not its editor's: one of those gets a copy at its snapshot, else the message to copy.
  const grok = routeFor({
    ...base,
    agent: 'grok',
    agentName: 'Grok',
    state: 'done',
    reachable: false,
    cli: '/h/.grok/bin/grok',
    terminal: true,
  });
  assert.equal(grok.command, "'/h/.grok/bin/grok' --resume c1a0de00-0000-4000-8000-0000000000f7");
  assert.match(grok.subtitle, /\(grok --resume c1a0de00…\)/);
  const agy = routeFor({
    ...base,
    agent: 'antigravity',
    agentName: 'Antigravity',
    state: 'done',
    reachable: false,
    cli: '/h/.local/bin/agy',
    terminal: true,
  });
  assert.equal(agy.command, "'/h/.local/bin/agy' --conversation c1a0de00-0000-4000-8000-0000000000f7 -i");
  assert.match(agy.subtitle, /\(agy --conversation c1a0de00…\)/);
  const editor = routeFor({
    ...base,
    agent: 'antigravity',
    agentName: 'Antigravity',
    state: 'done',
    reachable: false,
    cli: '/h/.local/bin/agy',
    terminal: true,
    resumable: false,
  });
  assert.equal(editor.how, 'copy');
});

test('the Grok and Antigravity CLIs: where their installers put them, else on PATH; none when not installed', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-clis-'));
  try {
    assert.equal(findAgentCli('grok', { env: { PATH: '' }, home }), undefined);
    const grok = path.join(home, '.grok', 'bin', 'grok');
    fs.mkdirSync(path.dirname(grok), { recursive: true });
    fs.writeFileSync(grok, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findAgentCli('grok', { env: { PATH: '' }, home }), grok);
    const bin = path.join(home, 'tools');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findAgentCli('antigravity', { env: { PATH: bin }, home }), path.join(bin, 'agy'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the panel's problems: newest first, at most five, each with its message and route; a clean session has none; nothing is sent until a send request", async () => {
  const w = world([
    { id: 'c1', agent: 'claude', state: 'done', events: FAMILY },
    { id: 'c2', agent: 'claude', state: 'done', events: CLEAN },
  ]);
  try {
    const ctx = {
      root: w.root,
      home: w.home,
      watch: w.watch,
      rules: w.rules,
      now: () => T0 + 10 * M,
      reach: { cli: async () => '/usr/local/bin/claude', terminal: true, live: () => false },
    };
    const listed = await screenProblems(ctx);
    assert.deepEqual(
      listed.map((problem) => [problem.kind, problem.sessionId]),
      [['promise', 'c1']],
      'the clean session has none',
    );
    const [problem] = listed as [Awaited<ReturnType<typeof screenProblems>>[number]];
    assert.equal(problem.agentName, 'Claude Code');
    assert.equal(problem.message, 'You said you would add a refund test for Family. Add it now, then run the tests.');
    assert.equal(problem.route.how, 'resume');
    assert.equal(problem.sent, undefined);
    assert.deepEqual([w.terminals, w.typed], [[], []], 'listing sends nothing');
    // Six problems: the five newest.
    const many = world(
      Array.from({ length: 6 }, (_, n) => ({
        id: `s${n}`,
        agent: 'claude',
        state: 'done',
        events: script(
          `s${n}`,
          FAMILY.map(({ id: _id, sessionId: _s, seq: _q, ts: _t, logRef: _l, agent: _a, ...step }) => step as Step),
        ).map((event) => ({ ...event, ts: event.ts + n * 3600_000 })),
      })),
    );
    try {
      const five = await screenProblems({
        ...ctx,
        root: many.root,
        home: many.home,
        watch: many.watch,
        rules: many.rules,
        now: () => T0 + 7 * 3600_000,
      });
      assert.deepEqual(
        five.map((item) => item.sessionId),
        ['s5', 's4', 's3', 's2', 's1'],
      );
    } finally {
      many.cleanup();
    }
  } finally {
    w.cleanup();
  }
});

test('Send goes where the route says (live, else resume, else a copy at the snapshot), once, on request; it is then one line; Dismiss is remembered', async () => {
  const w = world([{ id: 'c1', agent: 'claude', state: 'live', events: FAMILY }]);
  try {
    let reachable = true;
    const host = {
      root: w.root,
      home: w.home,
      watch: w.watch,
      rules: w.rules,
      now: () => T0 + 10 * M,
      reach: {
        cli: async () => '/usr/local/bin/claude',
        terminal: true,
        live: () => reachable,
        typeInto: async (sessionId: string, text: string) => {
          w.typed.push({ sessionId, text });
          return true;
        },
      },
      terminal: (cwd: string, command: string, name: string) => w.terminals.push({ cwd, command, name }),
      redo: async (sessionId: string, commit: string, reply: string) => {
        w.redos.push({ sessionId, commit, reply });
        return 'A copy is starting.';
      },
    };
    w.rules.add('Use pytest, not unittest.', 'repo', { source: 'click' });
    const [live] = await screenProblems(host);
    assert.equal(live?.route.how, 'live');
    assert.match(
      live?.message ?? '',
      /\n\nOur rules here: Use pytest, not unittest\.$/,
      'the live session gets the rules',
    );
    const sent = await problemRequest(
      { type: 'agentView/problemSend', id: live?.id, text: 'Add the Family refund test now.' },
      host,
    );
    assert.deepEqual(sent, { ok: true, how: 'live', notice: 'Sent to Claude Code, into the live session.' });
    assert.deepEqual(
      w.typed,
      [{ sessionId: 'c1', text: 'Add the Family refund test now.' }],
      'your words, as you edited them',
    );
    const after = await screenProblems(host);
    assert.deepEqual(
      after.map((item) => [item.id, item.sent?.to]),
      [[live?.id, 'live']],
      'one line now: sent',
    );
    assert.equal(after[0]?.sentLine, 'Sent to Claude Code, into the live session.');
    assert.deepEqual(
      (await problemRequest({ type: 'agentView/problemSend', id: live?.id, text: 'again' }, host))?.ok,
      false,
      'sent once',
    );
    // A finished session: resumed by id in a terminal, with no rules repeated.
    const done = world([
      {
        id: 'c9',
        agent: 'claude',
        state: 'done',
        events: script(
          'c9',
          FAMILY.map(({ id: _id, sessionId: _s, seq: _q, ts: _t, logRef: _l, agent: _a, ...step }) => step as Step),
        ),
      },
    ]);
    try {
      const host2 = {
        ...host,
        root: done.root,
        home: done.home,
        watch: done.watch,
        rules: done.rules,
        terminal: (cwd: string, command: string, name: string) => done.terminals.push({ cwd, command, name }),
      };
      const [problem] = await screenProblems(host2);
      assert.doesNotMatch(problem?.message ?? '', /rules here/);
      const result = await problemRequest(
        { type: 'agentView/problemSend', id: problem?.id, text: 'Add the Family refund test now.' },
        host2,
      );
      assert.equal(result?.notice, 'Sent to Claude Code, in the same session (resumed in a terminal).');
      assert.deepEqual(done.terminals, [
        {
          cwd: done.root,
          command: "'/usr/local/bin/claude' --resume c9 'Add the Family refund test now.'",
          name: 'Claude Code · c9',
        },
      ]);
      // Dismiss: gone, and still gone for a new reader.
      const dismissed = world([
        {
          id: 'c8',
          agent: 'claude',
          state: 'done',
          events: script(
            'c8',
            FAMILY.map(({ id: _id, sessionId: _s, seq: _q, ts: _t, logRef: _l, agent: _a, ...step }) => step as Step),
          ),
        },
      ]);
      try {
        const host3 = {
          ...host,
          root: dismissed.root,
          home: dismissed.home,
          watch: dismissed.watch,
          rules: dismissed.rules,
        };
        const [gone] = await screenProblems(host3);
        assert.deepEqual(await problemRequest({ type: 'agentView/problemDismiss', id: gone?.id }, host3), { ok: true });
        assert.deepEqual(await screenProblems(host3), []);
        assert.deepEqual(
          await screenProblems({ ...host3, rules: new AgentRules(dismissed.root, { home: dismissed.home }) }),
          [],
        );
      } finally {
        dismissed.cleanup();
      }
    } finally {
      done.cleanup();
    }
    // Copy instead is the webview's own: the host sends nothing for it.
    assert.equal(await problemRequest({ type: 'agentView/copy', text: 'x' }, host), undefined);
    reachable = false;
  } finally {
    w.cleanup();
  }
});

test('a session that cannot be resumed and has Yamori history: a separate copy at its last snapshot (the existing Redo)', async () => {
  const w = world([
    {
      id: 'u1',
      agent: 'cursor',
      state: 'done',
      events: script(
        'u1',
        FAMILY.map(({ id: _id, sessionId: _s, seq: _q, ts: _t, logRef: _l, agent: _a, ...step }) => step as Step),
        'cursor',
      ),
    },
  ]);
  try {
    let clock = T0;
    const history = new History(w.root, { home: w.home, now: () => clock });
    await history.snapshot({ agent: 'cursor', session: 'u1', turn: 0 });
    fs.writeFileSync(path.join(w.root, 'src/billing/plans.ts'), 'export const x = 2;\n');
    clock += M;
    const last = await history.snapshot({ agent: 'cursor', session: 'u1' });
    const redos: { sessionId: string; commit: string; reply: string }[] = [];
    const host = {
      root: w.root,
      home: w.home,
      watch: w.watch,
      rules: w.rules,
      history,
      now: () => T0 + 10 * M,
      reach: { cli: async () => '/x/cursor-agent', terminal: true, live: () => false },
      terminal: () => {},
      redo: async (sessionId: string, commit: string, reply: string) => {
        redos.push({ sessionId, commit, reply });
        return 'A copy is starting.';
      },
    };
    const [problem] = await screenProblems(host);
    assert.equal(problem?.route.how, 'worktree');
    assert.equal(problem?.canPutBack, true, 'Put it back (the existing Reject) has snapshots to work from');
    const result = await problemRequest(
      { type: 'agentView/problemSend', id: problem?.id, text: 'Add the refund test.' },
      host,
    );
    assert.deepEqual(redos, [{ sessionId: 'u1', commit: last.commit, reply: 'Add the refund test.' }]);
    assert.match(result?.notice ?? '', /^Sent to Cursor, in a separate copy at the \d\d:\d\d snapshot\./);
    // The browser opens no terminal: the copy is made and its command given; nothing is marked sent.
    const w2 = world([
      {
        id: 'u2',
        agent: 'cursor',
        state: 'done',
        events: script(
          'u2',
          FAMILY.map(({ id: _id, sessionId: _s, seq: _q, ts: _t, logRef: _l, agent: _a, ...step }) => step as Step),
          'cursor',
        ),
      },
    ]);
    try {
      const history2 = new History(w2.root, { home: w2.home, now: () => clock });
      await history2.snapshot({ agent: 'cursor', session: 'u2', turn: 0 });
      fs.writeFileSync(path.join(w2.root, 'src/billing/plans.ts'), 'export const x = 3;\n');
      clock += M;
      await history2.snapshot({ agent: 'cursor', session: 'u2' });
      const browser = {
        ...host,
        root: w2.root,
        home: w2.home,
        watch: w2.watch,
        rules: w2.rules,
        history: history2,
        reach: { ...host.reach, terminal: false },
        terminal: undefined,
      };
      const [item] = await screenProblems(browser);
      assert.deepEqual([item?.route.how, item?.route.manual], ['worktree', true]);
      assert.match(item?.route.subtitle ?? '', /gives you the command to start Cursor there/);
      const made = await problemRequest({ type: 'agentView/problemSend', id: item?.id, text: 'Add it.' }, browser);
      assert.deepEqual([made?.ok, made?.manual, made?.notice], [true, true, 'A copy is starting.']);
      assert.equal((await screenProblems(browser))[0]?.sent, undefined, 'the browser only made the copy: not sent');
    } finally {
      w2.cleanup();
    }
  } finally {
    w.cleanup();
  }
});
