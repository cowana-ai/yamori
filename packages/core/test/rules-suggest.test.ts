// The suggested rule and the rules view's requests (DESIGN v8 U4), on a temp Ledgerly repo with
// scripted sessions (example data). A suggestion appears after a send and when the same
// correction shows up in a later session, at most one at a time; nothing is written until a
// click; the first rule needs the sheet's yes; Add writes the exact diff the sheet showed and
// Undo restores the bytes; an edit changes only its line; a hand edit shows on the next read;
// Restricted Mode writes nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import { problemRequest, screenProblems } from '../src/problems/screen.ts';
import { correctionKey, parseRule, ruleFromMessage } from '../src/problems/suggest.ts';
import { AgentRules } from '../src/rules/files.ts';
import { partFolders, rulesRequest } from '../src/rules/requests.ts';

const T0 = Date.parse('2026-12-06T09:00:00Z'),
  M = 60_000;
type Step = Partial<AgentEvent> & { kind: AgentEvent['kind'] };
const script = (id: string, start: number, steps: Step[]): AgentEvent[] =>
  steps.map(
    (step, n) =>
      ({
        id: `${id}:${n + 1}`,
        sessionId: id,
        seq: n + 1,
        ts: start + n * M,
        agent: 'claude',
        logRef: { file: `${id}.jsonl`, line: n + 1 },
        ...step,
      }) as AgentEvent,
  );
// It said it would add a refund test, and did not (twice, in two sessions).
const promised = (id: string, start: number, plan: string) =>
  script(id, start, [
    { kind: 'prompt', text: `Add a ${plan} plan.` },
    {
      kind: 'edit',
      file: 'src/billing/plans.ts',
      op: 'patch',
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, removed: ['a'], added: ['b'] }],
    },
    { kind: 'claim', text: `${plan} is in. I'll add a refund test for ${plan} next.` },
    { kind: 'note', text: 'turn complete' },
  ]);

function world(sessions: { id: string; events: AgentEvent[] }[], { trusted = true, claude = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-rules-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'src/billing'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/billing/plans.ts'), 'export const x = 1;\n');
  if (claude) fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Ledgerly\n\nUse npm, not yarn.\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const home = path.join(dir, 'home');
  let allowed = trusted;
  const watch = {
    sessions: () =>
      sessions.map((item) => ({
        id: item.id,
        agent: 'claude',
        state: 'done',
        eventCount: item.events.length,
        lastEventAt: item.events.at(-1)?.ts ?? 0,
      })),
    events: (id: string) => sessions.find((item) => item.id === id)?.events ?? [],
  };
  const terminals: string[] = [];
  const host = {
    root,
    home,
    watch,
    rules: new AgentRules(root, { home, trusted: () => allowed }),
    now: () => T0 + 600 * M,
    reach: { cli: async () => '/usr/local/bin/claude', terminal: true, live: () => false },
    terminal: (_cwd: string, command: string) => terminals.push(command),
  };
  const rulesHost = { root, home, trusted: () => allowed, now: () => T0 + 600 * M };
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(root, name), 'utf8');
    } catch {
      return undefined;
    }
  };
  return {
    root,
    home,
    host,
    rulesHost,
    read,
    terminals,
    trust: (on: boolean) => {
      allowed = on;
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('the words: the model’s one short sentence, else your own sentence from the Send box, trimmed', () => {
  assert.equal(
    ruleFromMessage('You said you would add a refund test for Family. Add it now, then run the tests.'),
    'Add it, then run the tests.',
  );
  assert.equal(
    ruleFromMessage(
      'Use date-fns, not moment.js. I asked for that before.\n\nOur rules here: Ask before adding a package.',
    ),
    'Use date-fns, not moment.js.',
    'your sentence, not the rules a live session was sent',
  );
  assert.equal(ruleFromMessage('why did you do that?'), '');
  assert.equal(
    parseRule('{"rule":"Add the tests you promise before you stop"}'),
    'Add the tests you promise before you stop.',
  );
  assert.equal(parseRule('{"rule":"Add tests. Then run them. Always."}'), undefined, 'one sentence only');
  assert.equal(parseRule('not json'), undefined);
  assert.equal(correctionKey({ kind: 'promise', facts: { quote: 'x', test: 'yes' } }), 'promise:test');
  assert.equal(correctionKey({ kind: 'claim', facts: { claim: 'tests-pass', quote: 'x' } }), 'claim:tests-pass');
});

test('a suggestion appears after a send, worded from your message (then the model’s words); nothing is written', async () => {
  const w = world([{ id: 'c1', events: promised('c1', T0, 'Family') }]);
  try {
    const [item] = await screenProblems(w.host);
    assert.equal(item?.suggestion, undefined, 'nothing before a send');
    let arrived: () => void = () => {};
    const worded = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const host = {
      ...w.host,
      model: async () => '{"rule":"Add the tests you say you will add before you stop."}',
      changed: () => arrived(),
    };
    const sent = await problemRequest(
      {
        type: 'agentView/problemSend',
        id: item?.id,
        text: 'Add the Family refund test now, then run the refund tests.',
      },
      { ...host, model: undefined },
    );
    assert.equal(sent?.ok, true);
    const [after] = await screenProblems(w.host);
    assert.deepEqual(
      [after?.sentLine, after?.suggestion?.words, after?.suggestion?.by, after?.suggestion?.again],
      [
        'Sent to Claude Code, in the same session (resumed in a terminal).',
        'Add the Family refund test, then run the refund tests.',
        'you',
        false,
      ],
    );
    assert.equal(after?.suggestion?.source.sessionId, 'c1');
    assert.equal(w.read('AGENTS.md'), undefined, 'nothing written');
    assert.equal(w.read('CLAUDE.md'), '# Ledgerly\n\nUse npm, not yarn.\n');
    // With a model: its words once it answers (the host posts the panel again).
    const w2 = world([{ id: 'c1', events: promised('c1', T0, 'Family') }]);
    try {
      const [one] = await screenProblems({ ...w2.host });
      await problemRequest(
        { type: 'agentView/problemSend', id: one?.id, text: 'Add it now.' },
        { ...host, ...w2.host, model: host.model, changed: host.changed },
      );
      await worded;
      const [two] = await screenProblems(w2.host);
      assert.deepEqual(
        [two?.suggestion?.words, two?.suggestion?.by],
        ['Add the tests you say you will add before you stop.', 'model'],
      );
    } finally {
      w2.cleanup();
    }
  } finally {
    w.cleanup();
  }
});

test('the same correction in a later session: the suggestion moves to it (one at a time); dismissed, it does not come back; a rule already there or deleted is not suggested', async () => {
  const w = world([{ id: 'c1', events: promised('c1', T0, 'Family') }]);
  try {
    const [first] = await screenProblems(w.host);
    await problemRequest(
      { type: 'agentView/problemSend', id: first?.id, text: 'Add the refund tests you promise before you stop.' },
      w.host,
    );
    // A later session (after the send) makes the same promise and does not keep it.
    const sessions = [
      { id: 'c1', events: promised('c1', T0, 'Family') },
      { id: 'c3', events: promised('c3', T0 + 650 * M, 'Student') },
    ];
    const host = {
      ...w.host,
      watch: {
        ...w.host.watch,
        sessions: () =>
          sessions.map((item) => ({
            id: item.id,
            agent: 'claude',
            state: 'done',
            eventCount: item.events.length,
            lastEventAt: item.events.at(-1)?.ts ?? 0,
          })),
        events: (id: string) => sessions.find((item) => item.id === id)?.events ?? [],
      },
    };
    const items = await screenProblems(host);
    assert.deepEqual(
      items.map((item) => item.sessionId),
      ['c3', 'c1'],
    );
    assert.deepEqual(
      items.map((item) => !!item.suggestion),
      [true, false],
      'one suggestion at a time, on the newest',
    );
    assert.deepEqual(
      [items[0]?.suggestion?.words, items[0]?.suggestion?.again],
      ['Add the refund tests you promise before you stop.', true],
    );
    // Dismissed: not shown again, anywhere.
    await rulesRequest(
      { type: 'agentView/suggestionDismiss', text: 'Add the refund tests you promise before you stop.' },
      w.rulesHost,
    );
    assert.deepEqual(
      (await screenProblems(host)).map((item) => !!item.suggestion),
      [false, false],
    );
    assert.equal(w.read('AGENTS.md'), undefined);
  } finally {
    w.cleanup();
  }
  // Already a rule (or a rule you deleted): no suggestion.
  const v = world([{ id: 'c1', events: promised('c1', T0, 'Family') }]);
  try {
    const [first] = await screenProblems(v.host);
    await problemRequest(
      { type: 'agentView/problemSend', id: first?.id, text: 'Add the refund tests you promise.' },
      v.host,
    );
    assert.ok((await screenProblems(v.host))[0]?.suggestion);
    const added = await rulesRequest(
      { type: 'agentView/ruleAdd', text: 'Add the refund tests you promise.', scope: 'repo', confirm: true },
      v.rulesHost,
    );
    assert.equal(added?.ok, true);
    assert.equal((await screenProblems(v.host))[0]?.suggestion, undefined, 'it is a rule now');
    await rulesRequest({ type: 'agentView/ruleDelete', id: added?.view.rules[0]?.id }, v.rulesHost);
    assert.equal((await screenProblems(v.host))[0]?.suggestion, undefined, 'you deleted it: not suggested again');
  } finally {
    v.cleanup();
  }
});

test('Add to rules: the first time only after the sheet’s yes; it writes exactly the diff the sheet showed (and the CLAUDE.md import); Undo puts back the bytes; Not now writes nothing', async () => {
  const w = world([]);
  try {
    const scope = { folder: 'src/billing/' };
    const preview = await rulesRequest(
      { type: 'agentView/rulePreview', text: 'Run the billing tests after every edit.', scope },
      w.rulesHost,
    );
    assert.equal(preview?.ok, true);
    assert.equal(preview?.claude, 'add');
    assert.match(preview?.diff ?? '', /^--- \/dev\/null\n\+\+\+ b\/AGENTS\.md\n/);
    assert.match(
      preview?.diff ?? '',
      /\+### When working in src\/billing\/\n\+- Run the billing tests after every edit\. <!--y:[0-9a-f]{4}-->/,
    );
    assert.match(preview?.diff ?? '', /\+\+\+ b\/CLAUDE\.md[\s\S]*\+@AGENTS\.md/);
    assert.equal(w.read('AGENTS.md'), undefined, 'a preview writes nothing');
    assert.equal(preview?.view.confirmed, false);
    // Not now is the page closing the sheet: no request. A write without the yes is refused.
    const early = await rulesRequest(
      { type: 'agentView/ruleAdd', text: 'Run the billing tests after every edit.', scope },
      w.rulesHost,
    );
    assert.deepEqual([early?.ok, early?.needsConfirm, w.read('AGENTS.md')], [false, true, undefined]);
    // The sheet sends the diff it showed: a file changed since is refused, with the new diff.
    fs.writeFileSync(path.join(w.root, 'AGENTS.md'), '# Agents\n');
    const stale = await rulesRequest(
      {
        type: 'agentView/ruleAdd',
        text: 'Run the billing tests after every edit.',
        scope,
        confirm: true,
        expect: preview?.diff,
      },
      w.rulesHost,
    );
    assert.deepEqual([stale?.ok, w.read('AGENTS.md')], [false, '# Agents\n']);
    assert.match(stale?.diff ?? '', /^--- a\/AGENTS\.md/);
    fs.rmSync(path.join(w.root, 'AGENTS.md'));
    const added = await rulesRequest(
      {
        type: 'agentView/ruleAdd',
        text: 'Run the billing tests after every edit.',
        scope,
        confirm: true,
        expect: preview?.diff,
      },
      w.rulesHost,
    );
    assert.equal(added?.ok, true);
    assert.equal(added?.diff, preview?.diff, 'exactly the diff shown');
    assert.equal(added?.notice, 'Added to AGENTS.md, and @AGENTS.md to CLAUDE.md.');
    assert.match(
      w.read('AGENTS.md') ?? '',
      /<!-- yamori:rules start -->[\s\S]*Run the billing tests after every edit\.[\s\S]*<!-- yamori:rules end -->/,
    );
    assert.equal(w.read('CLAUDE.md'), '# Ledgerly\n\nUse npm, not yarn.\n\n@AGENTS.md\n');
    assert.equal(added?.view.confirmed, true);
    // After that: one click adds (no sheet).
    const second = await rulesRequest(
      { type: 'agentView/ruleAdd', text: 'Ask before adding a package.', scope: 'repo' },
      w.rulesHost,
    );
    assert.deepEqual([second?.ok, second?.notice], [true, 'Added to AGENTS.md.']);
    const between = w.read('AGENTS.md');
    await rulesRequest({ type: 'agentView/ruleUndo', undo: second?.undo }, w.rulesHost);
    assert.doesNotMatch(w.read('AGENTS.md') ?? '', /Ask before adding a package/);
    assert.notEqual(w.read('AGENTS.md'), between);
    const undone = await rulesRequest({ type: 'agentView/ruleUndo', undo: added?.undo }, w.rulesHost);
    assert.deepEqual([undone?.ok, undone?.notice], [true, 'Put back as it was.']);
    assert.equal(w.read('AGENTS.md'), undefined, 'the file it made is gone');
    assert.equal(w.read('CLAUDE.md'), '# Ledgerly\n\nUse npm, not yarn.\n', 'the exact bytes');
    // No CLAUDE.md: none is made (the view says Claude Code does not read AGENTS.md here).
    const bare = world([], { claude: false });
    try {
      const made = await rulesRequest(
        { type: 'agentView/ruleAdd', text: 'Use pytest, not unittest.', scope: 'repo', confirm: true },
        bare.rulesHost,
      );
      assert.deepEqual([made?.ok, made?.view.claude, bare.read('CLAUDE.md')], [true, 'offer', undefined]);
    } finally {
      bare.cleanup();
    }
  } finally {
    w.cleanup();
  }
});

test('the rules view: an edit changes only its line; Delete and Move; a pin; where each came from; a hand edit shows on the next read; Restricted Mode writes nothing', async () => {
  const w = world([]);
  try {
    const add = (text: string, scope: unknown, source?: object) =>
      rulesRequest(
        { type: 'agentView/ruleAdd', text, scope, confirm: true, ...(source ? { source } : {}) },
        w.rulesHost,
      );
    await add('Ask before adding a package.', 'repo');
    await add(
      'Run the billing tests after every edit.',
      { folder: 'src/billing/' },
      { sessionId: 'c1', agent: 'claude', ts: T0 + 30 * M, message: 'Run them.' },
    );
    const third = await add('Use date-fns, not moment.js.', 'repo');
    const view = third?.view;
    assert.deepEqual(
      view?.rules.map((rule) => [rule.text, rule.by]),
      [
        ['Ask before adding a package.', 'you'],
        ['Use date-fns, not moment.js.', 'you'],
        ['Run the billing tests after every edit.', 'message'],
      ],
    );
    const billing = view?.rules[2];
    assert.deepEqual(
      billing?.source,
      { sessionId: 'c1', agent: 'claude', agentName: 'Claude Code', ts: T0 + 30 * M },
      'the river’s moment',
    );
    // An edit: only that line changes.
    const before = w.read('AGENTS.md') ?? '';
    const edited = await rulesRequest(
      { type: 'agentView/ruleEdit', id: view?.rules[1]?.id, text: 'Use date-fns for dates, not moment.js.' },
      w.rulesHost,
    );
    const after = w.read('AGENTS.md') ?? '';
    const changed = before.split('\n').filter((line, i) => after.split('\n')[i] !== line);
    assert.equal(edited?.notice, 'Changed in AGENTS.md.');
    assert.equal(changed.length, 1);
    assert.match(changed[0] ?? '', /Use date-fns, not moment\.js\./);
    assert.equal(after.split('\n').length, before.split('\n').length);
    assert.equal(edited?.view.rules[1]?.id, view?.rules[1]?.id, 'same rule, same id');
    // Move, pin, delete.
    const moved = await rulesRequest({ type: 'agentView/ruleMove', id: billing?.id, scope: 'repo' }, w.rulesHost);
    assert.deepEqual(
      [moved?.notice, moved?.view.rules.find((rule) => rule.id === billing?.id)?.scope],
      ['Moved to the whole repo.', 'repo'],
    );
    const pinned = await rulesRequest({ type: 'agentView/rulePin', id: billing?.id, on: true }, w.rulesHost);
    assert.equal(pinned?.view.rules.find((rule) => rule.id === billing?.id)?.pinned, true);
    const deleted = await rulesRequest({ type: 'agentView/ruleDelete', id: view?.rules[0]?.id }, w.rulesHost);
    assert.equal(
      deleted?.view.rules.some((rule) => rule.text === 'Ask before adding a package.'),
      false,
    );
    // A hand edit in the file shows on the next read.
    fs.writeFileSync(
      path.join(w.root, 'AGENTS.md'),
      (w.read('AGENTS.md') ?? '').replace('Use date-fns for dates', 'Use date-fns for every date'),
    );
    const fresh = await rulesRequest({ type: 'agentView/rules' }, w.rulesHost);
    assert.ok(fresh?.view.rules.some((rule) => rule.text === 'Use date-fns for every date, not moment.js.'));
    // Restricted Mode: the view reads; nothing is written.
    w.trust(false);
    const bytes = w.read('AGENTS.md');
    const refused = await Promise.all([
      rulesRequest(
        { type: 'agentView/ruleAdd', text: 'Never touch migrations/.', scope: 'repo', confirm: true },
        w.rulesHost,
      ),
      rulesRequest({ type: 'agentView/ruleEdit', id: billing?.id, text: 'Something else.' }, w.rulesHost),
      rulesRequest({ type: 'agentView/ruleDelete', id: billing?.id }, w.rulesHost),
      rulesRequest({ type: 'agentView/rulePin', id: billing?.id, on: false }, w.rulesHost),
    ]);
    assert.deepEqual(
      refused.map((answer) => answer?.ok),
      [false, false, false, false],
    );
    assert.match(refused[0]?.notice ?? '', /Restricted Mode/);
    assert.equal(w.read('AGENTS.md'), bytes);
    assert.equal(refused[3]?.view.trusted, false);
    assert.equal(refused[3]?.view.rules.find((rule) => rule.id === billing?.id)?.pinned, true);
  } finally {
    w.cleanup();
  }
});

test('each part’s folder: their common folder, else the one most of its files are in', () => {
  const files: Record<string, string[]> = {
    'src/billing/plans.ts': ['billing'],
    'src/billing/refunds/refund.ts': ['billing'],
    'src/login/session.ts': ['login'],
    'src/emails/welcome.ts': ['emails', 'billing'],
    'README.md': ['docs'],
  };
  const parts = partFolders({
    files: () => Object.keys(files),
    partsOf: (file) => files[file] ?? [],
    partName: (id) => id[0]?.toUpperCase() + id.slice(1),
  });
  assert.deepEqual(parts.login, { name: 'Login', folder: 'src/login/', dirs: ['src/login/'] });
  assert.deepEqual(
    parts.billing?.folder,
    'src/billing/',
    'src/ holds other parts too: the folder most of its files are in',
  );
  const alone = partFolders({
    files: () => ['src/billing/a.ts', 'src/billing/refunds/b.ts'],
    partsOf: () => ['billing'],
    partName: () => 'Billing',
  });
  assert.equal(alone.billing?.folder, 'src/billing/', 'their common folder');
  assert.deepEqual(parts.docs, { name: 'Docs', dirs: [''] }, 'at the root: no folder of its own');
});
