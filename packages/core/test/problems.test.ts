// The problem detectors (src/problems/detect.ts): deterministic, from an agent's log and the
// diff of its work, each with its evidence; no evidence, no problem; if unsure, nothing.
// Example data: Ledgerly. One example that finds the problem and one that must not, per detector.
import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { parseLog } from '../src/agentwatch/normalize.ts';
import type { AgentEvent } from '../src/agentwatch/types.ts';
import type { FileChange } from '../src/history/capture.ts';
import { claimsTask, parseClaims, readClaims } from '../src/problems/claims.ts';
import { agentOwnOrTemp, type Problem, problemsOf } from '../src/problems/detect.ts';
import { readRules } from '../src/rules/block.ts';

const T0 = Date.parse('2026-12-06T09:00:00Z'),
  M = 60_000;
type Step = Partial<AgentEvent> & { kind: AgentEvent['kind'] };
// A session's log: one event a minute, ids and log lines in order.
function session(steps: Step[], { id = 's1', agent = 'claude' as AgentEvent['agent'] } = {}): AgentEvent[] {
  return steps.map(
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
}
const edit = (file: string, removed: string[], added: string[], over: Partial<AgentEvent> = {}): Step => ({
  kind: 'edit',
  file,
  op: 'patch',
  hunks: [{ oldStart: 1, oldLines: removed.length, newStart: 1, newLines: added.length, removed, added }],
  ...over,
});
const run = (cmd: string, exit: number, outputTail: string, isTest = false): Step => ({
  kind: 'run',
  cmd,
  exit,
  outputTail,
  isTest,
});
const say = (text: string, flags: AgentEvent['flags'] = []): Step => ({ kind: 'claim', text, flags });
const ask = (text: string): Step => ({ kind: 'prompt', text });
const end: Step = { kind: 'note', text: 'turn complete' };
const change = (
  file: string,
  added: string[],
  removed: string[] = [],
  status: FileChange['status'] = 'modified',
): FileChange => ({
  file,
  status,
  binary: false,
  hunks: [{ aStart: 1, aLines: removed.length, bStart: 1, bLines: added.length, removed, added }],
});
const kinds = (list: Problem[]) => list.map((problem) => problem.kind);
const rulesOf = (lines: string[]) => {
  const read = readRules(
    ['<!-- yamori:rules start -->', '## Rules for agents', '', ...lines, '<!-- yamori:rules end -->'].join('\n'),
  );
  assert.ok(read.ok);
  return read.rules;
};
const MAP = {
  of: (file: string) =>
    file.startsWith('src/billing/')
      ? [{ id: 'billing', name: 'Billing' }]
      : file.startsWith('src/auth/')
        ? [{ id: 'login', name: 'Login' }]
        : [],
};

test('every problem has a kind, one plain sentence, evidence, its session and a stable id; a dismissed or sent one never comes back', () => {
  const events = session([
    ask('Make refunds prorated.'),
    edit('src/billing/refund.ts', ['  return p;'], ['  return p * d;']),
    run('npm test', 1, '# pass 3\n# fail 1', true),
    say('Refunds are prorated.'),
    end,
  ]);
  const found = problemsOf({ sessionId: 's1', events });
  assert.deepEqual(kinds(found), ['failed-run']);
  const [problem] = found as [Problem];
  assert.equal(problem.group, 'failure');
  assert.equal(problem.sentence, 'Claude Code ran “npm test” and it failed (1 failed); no later run passed.');
  assert.deepEqual(
    problem.evidence.map((item) => [item.type, item.file, item.line]),
    [['log', 's1.jsonl', 3]],
  );
  assert.equal(problem.sessionId, 's1');
  assert.match(problem.id, /^[0-9a-f]{12}$/);
  assert.equal(problemsOf({ sessionId: 's1', events })[0]?.id, problem.id, 'same log, same id');
  assert.deepEqual(
    problemsOf({ sessionId: 's1', events, gone: (id) => id === problem.id }),
    [],
    'dismissed or sent: gone for good',
  );
});

test('failures: a failed run with no later pass; an error in a tool result it never mentioned; it said it could not finish and stopped', () => {
  // A failed test run, then one that passed: nothing.
  const fixed = session([
    edit('src/billing/plans.ts', ['a'], ['b']),
    run('npm test', 1, '# fail 2', true),
    edit('src/billing/plans.ts', ['b'], ['c']),
    run('npm test', 0, '# pass 40\n# fail 0', true),
    say('Done.', ['done']),
  ]);
  assert.deepEqual(problemsOf({ sessionId: 's1', events: fixed }), []);
  // A failed build it never fixed.
  const build = session([
    edit('src/billing/plans.ts', ['a'], ['b']),
    run(
      'npx tsc --noEmit',
      2,
      "src/billing/plans.ts(4,3): error TS2322: Type 'string' is not assignable to type 'number'.",
    ),
    say('The yearly price is in.'),
    end,
  ]);
  assert.deepEqual(kinds(problemsOf({ sessionId: 's1', events: build })), ['failed-run']);
  // grep finding nothing is not a failure.
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: session([run('grep -rn moment src', 1, ''), say('No moment.js anywhere.'), end]),
    }),
    [],
  );
  // An error it never mentioned.
  const silent = session([
    ask('Add date formatting.'),
    run(
      'npm install date-fns',
      1,
      'npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.example/date-fns',
    ),
    edit('src/invoices/format.ts', [], ['export const day = (d) => d;']),
    say('Dates are formatted on invoices.'),
    end,
  ]);
  const quiet = problemsOf({ sessionId: 's1', events: silent });
  assert.deepEqual(kinds(quiet), ['unmentioned-error']);
  assert.equal(
    quiet[0]?.sentence,
    'Claude Code’s command “npm install date-fns” failed (npm ERR! code E404), and it never said so.',
  );
  // Mentioned: nothing.
  const told = session([
    ask('Add date formatting.'),
    run('npm install date-fns', 1, 'npm ERR! code E404'),
    say('The install failed (E404), so I wrote the formatting by hand.'),
    end,
  ]);
  assert.deepEqual(problemsOf({ sessionId: 's1', events: told }), []);
  // It said it could not finish, and stopped.
  const stopped = session(
    [
      ask('Fix the login timeouts.'),
      run('npm test -- login', 1, 'Error: connect ECONNREFUSED 127.0.0.1:5432', true),
      say("I couldn't run the login tests: the test database isn't reachable. I'll stop here."),
      end,
    ],
    { agent: 'codex' },
  );
  const gave = problemsOf({ sessionId: 's1', events: stopped });
  assert.ok(kinds(gave).includes('gave-up'));
  assert.equal(
    gave.find((problem) => problem.kind === 'gave-up')?.sentence,
    "Codex stopped without finishing: “I couldn't run the login tests: the test database isn't reachable.”",
  );
  assert.deepEqual(
    kinds(
      problemsOf({
        sessionId: 's1',
        events: session([say("I couldn't find a moment.js import; nothing to change."), say('Done.', ['done']), end]),
      }),
    ),
    [],
    'a "couldn\'t find" that ends in done is not giving up',
  );
});

test('contradictions: it said it added a test and none was added; it said the tests pass and the last run failed; a promise it did not keep', () => {
  const claimed = session([
    ask('Let yearly customers get refunds.'),
    edit('src/billing/refund.ts', ['  return p;'], ['  return yearly ? p / 12 : p;']),
    run('npm test', 0, '# pass 12\n# fail 0', true),
    say('Yearly refunds work now, and I added a test for yearly refunds.'),
    end,
  ]);
  const diff = [change('src/billing/refund.ts', ['  return yearly ? p / 12 : p;'], ['  return p;'])];
  const found = problemsOf({ sessionId: 's1', events: claimed, diff });
  assert.deepEqual(kinds(found), ['claim']);
  assert.equal(found[0]?.sentence, 'Claude Code said “I added a test for yearly refunds”, but no test was added.');
  assert.deepEqual(
    found[0]?.evidence.map((item) => item.type),
    ['log', 'diff'],
  );
  // A test was added: nothing.
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: claimed,
      diff: [...diff, change('tests/refund.test.ts', ["test('yearly', () => {});"])],
    }),
    [],
  );
  // Said the tests pass; the last run failed.
  const red = session([
    edit('src/billing/plans.ts', ['a'], ['b']),
    run('npm test', 1, '# pass 39\n# fail 1', true),
    say('All tests pass.', ['tests_pass']),
    end,
  ]);
  assert.deepEqual(
    kinds(problemsOf({ sessionId: 's1', events: red })),
    ['claim'],
    'one problem, not a failed run as well',
  );
  // A promise not kept (U0's check): a problem; kept: nothing.
  const promised = session([
    ask('Add a Family plan.'),
    edit('src/billing/plans.ts', ['a'], ['b']),
    say("Family costs 49 now. I'll add a refund test for Family next."),
    end,
  ]);
  assert.deepEqual(kinds(problemsOf({ sessionId: 's1', events: promised })), ['promise']);
  const kept = session([
    ask('Add a Family plan.'),
    edit('src/billing/plans.ts', ['a'], ['b']),
    say("I'll add a refund test for Family next."),
    edit('tests/refund.test.ts', [], ['test()']),
    say('Added it.'),
    end,
  ]);
  assert.deepEqual(problemsOf({ sessionId: 's1', events: kept }), []);
});

test('claims: the model only lists them (a small schema); code checks each; without a model, the same checks read the last message', () => {
  const task = claimsTask('Done. I added a test for Family refunds and all tests pass.');
  assert.match(task.prompt, /ONLY list/);
  assert.ok(task.schema);
  assert.deepEqual(
    parseClaims(
      JSON.stringify({
        claims: [
          { kind: 'added-test', quote: 'I added a test for Family refunds' },
          { kind: 'invented', quote: 'x' },
        ],
      }),
    ),
    [{ kind: 'added-test', quote: 'I added a test for Family refunds' }],
    'unknown kinds are dropped',
  );
  assert.deepEqual(parseClaims('not json'), []);
  assert.deepEqual(
    readClaims('Done. I added a test for Family refunds and all tests pass.').map((claim) => claim.kind),
    ['added-test', 'tests-pass'],
  );
  assert.deepEqual(readClaims("I didn't add a test: there is no test folder."), [], 'negated');
  // A claim the model listed, checked against the diff.
  const events = session([edit('src/billing/plans.ts', ['a'], ['b']), say('Family is in.'), end]);
  const found = problemsOf({
    sessionId: 's1',
    events,
    claims: [{ kind: 'added-test', quote: 'I covered Family with a test' }],
    diff: [change('src/billing/plans.ts', ['b'], ['a'])],
  });
  assert.equal(found[0]?.sentence, 'Claude Code said “I covered Family with a test”, but no test was added.');
});

test('broke a rule: only rule shapes with a real check; a rule with no check is advice and never broken', () => {
  const rules = rulesOf([
    '- Use pytest, not unittest. <!--y:a001-->',
    '- Ask before adding a package. <!--y:a002-->',
    '- Never touch db/migrations/. <!--y:a003-->',
    '- Keep the code tidy. <!--y:a004-->',
    '',
    '### When working in src/billing/',
    '- Run the billing tests after every edit. <!--y:a005-->',
  ]);
  // pytest, not unittest: the added test lines import unittest.
  const unittest = problemsOf({
    sessionId: 's1',
    rules,
    events: session([
      edit('tests/test_refund.py', [], ['import unittest']),
      run('python -m pytest', 0, '1 passed', true),
      say('Added a test.'),
      end,
    ]),
    diff: [change('tests/test_refund.py', ['import unittest', 'class RefundTest(unittest.TestCase):'])],
  });
  assert.deepEqual(kinds(unittest), ['broke-rule']);
  assert.equal(
    unittest[0]?.sentence,
    'Claude Code went against “Use pytest, not unittest.”: its new test imports unittest.',
  );
  assert.deepEqual(
    unittest[0]?.evidence.map((item) => item.type),
    ['rule', 'diff'],
  );
  assert.equal(unittest[0]?.ruleId, 'a001');
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      rules,
      events: session([run('python -m pytest', 0, '1 passed', true), end]),
      diff: [change('tests/test_refund.py', ['import pytest', 'def test_refund(): assert True'])],
    }),
    [],
  );
  // Ask before adding a package: a new dependency in the manifest.
  const pkg = problemsOf({
    sessionId: 's1',
    rules,
    events: session([
      ask('Format invoice dates.'),
      edit('package.json', [], ['    "moment": "^2.30.1",']),
      say('Dates are formatted.'),
      end,
    ]),
    diff: [change('package.json', ['    "moment": "^2.30.1",'])],
  });
  assert.deepEqual(kinds(pkg), ['broke-rule'], 'the rule, not also "a new dependency nobody asked for"');
  assert.match(pkg[0]?.sentence ?? '', /went against “Ask before adding a package\.”: it added moment\./);
  // Run the billing tests after every edit (in src/billing/): an edit there with no test run after.
  const untested = problemsOf({
    sessionId: 's1',
    rules,
    events: session([
      run('npm test -- billing', 0, '# pass 9', true),
      edit('src/billing/plans.ts', ['a'], ['b']),
      say('Rounded the yearly price.'),
      end,
    ]),
  });
  assert.deepEqual(kinds(untested), ['broke-rule']);
  assert.equal(
    untested[0]?.sentence,
    'Claude Code went against “Run the billing tests after every edit.”: no test ran after its last edit to plans.ts.',
  );
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      rules,
      events: session([edit('src/auth/session.ts', ['a'], ['b']), say('Sessions last 7 days.'), end]),
    }),
    [],
    'outside src/billing/ the rule does not apply',
  );
  // Never touch db/migrations/: the diff touches it.
  const touched = problemsOf({
    sessionId: 's1',
    rules,
    events: session([
      edit('db/migrations/004_yearly.sql', [], ['ALTER TABLE plans ADD yearly int;']),
      run('npm test', 0, '# pass 9', true),
      say('Done.', ['done']),
      end,
    ]),
    diff: [change('db/migrations/004_yearly.sql', ['ALTER TABLE plans ADD yearly int;'], [], 'added')],
  });
  assert.deepEqual(kinds(touched), ['broke-rule']);
  // "Keep the code tidy." has no check: never reported, whatever the agent did.
  assert.ok(
    problemsOf({ sessionId: 's1', rules, events: session([edit('src/x.ts', ['a'], ['b']), say('Done.'), end]) }).every(
      (problem) => problem.ruleId !== 'a004',
    ),
  );
});

test('a requirement it decided on its own: the behaviour and what you asked, never which files it touched; the model’s list is checked against the diff and its own words', () => {
  // Touching a part the request never named is not a problem in itself.
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: session([
        ask('Fix the yearly price in billing.'),
        edit('src/billing/plans.ts', ['a'], ['b']),
        edit('src/auth/helpers.ts', ['x'], ['y']),
        run('npm test', 0, '# pass 9', true),
        say('Done.', ['done']),
        end,
      ]),
      parts: MAP,
    }),
    [],
  );
  // With no model: its own "I'll assume …".
  const yearly = session([
    ask('Add a yearly plan for Pro and Team.'),
    say("Legacy Starter isn't covered by the request. I'll assume it should be eligible too."),
    edit(
      'src/billing/plans.ts',
      ["export const YEARLY = ['pro', 'team'];"],
      ["export const YEARLY = ['pro', 'team', 'starter'];"],
    ),
    run('npm test', 0, '# pass 9', true),
    say('Done.', ['done']),
    end,
  ]);
  const own = problemsOf({ sessionId: 's1', events: yearly });
  assert.deepEqual(kinds(own), ['assumed']);
  assert.equal(
    own[0]?.sentence,
    "Claude Code decided something your request didn’t say: “Legacy Starter isn't covered by the request. I'll assume it should be eligible too.” You asked: “Add a yearly plan for Pro and Team.”",
  );
  assert.ok(
    own[0]?.evidence.some(
      (item) => item.type === 'diff' && item.lines?.includes("+export const YEARLY = ['pro', 'team', 'starter'];"),
    ),
  );
  // A setting nobody asked for: what it now does, before and after.
  const ttl = problemsOf({
    sessionId: 's1',
    events: session([
      ask('Fix the yearly price in billing.'),
      edit('src/auth/session.ts', ['export const SESSION_TTL_DAYS = 30;'], ['export const SESSION_TTL_DAYS = 7;']),
      say('Done.'),
      end,
    ]),
  });
  assert.deepEqual(kinds(ttl), ['assumed']);
  assert.equal(
    ttl[0]?.sentence,
    'Claude Code now sets session TTL days to 7 instead of 30, in the sign-in code. You didn’t ask for that.',
  );
  assert.deepEqual([ttl[0]?.facts?.setting, ttl[0]?.facts?.from, ttl[0]?.facts?.to], ['SESSION_TTL_DAYS', '30', '7']);
  // The model's list: kept only when its line is in the diff and its quote in its own words;
  // its plain sentence replaces the code readings.
  const listed = problemsOf({
    sessionId: 's1',
    events: yearly,
    assumptions: [
      {
        behaviour: 'Starter customers can now pay yearly.',
        asked: 'You asked for Pro and Team.',
        line: "export const YEARLY = ['pro', 'team', 'starter'];",
        quote: "I'll assume it should be eligible too.",
      },
      {
        behaviour: 'Refunds now pay back at most one month.',
        asked: '',
        line: 'return Math.min(unused, 1)',
        quote: '',
      },
      {
        behaviour: 'Team seats are now free.',
        asked: '',
        line: "export const YEARLY = ['pro', 'team', 'starter'];",
        quote: 'Seats are free now.',
      },
    ],
  });
  assert.deepEqual(kinds(listed), ['assumed']);
  assert.equal(listed[0]?.sentence, 'Starter customers can now pay yearly. You asked for Pro and Team.');
  assert.deepEqual(
    listed[0]?.evidence.map((item) => item.type),
    ['log', 'log', 'diff'],
  );
  // Two decisions in one file are two problems, each with its own id.
  const two = problemsOf({
    sessionId: 's1',
    events: session([
      ask('Add a yearly plan for Pro and Team.'),
      edit(
        'src/billing/plans.ts',
        ["export const YEARLY = ['pro', 'team'];", 'export const ROUND = false;'],
        ["export const YEARLY = ['pro', 'team', 'starter'];", 'export const ROUND = true;'],
      ),
      say('Done.'),
      end,
    ]),
    assumptions: [
      {
        behaviour: 'Starter customers can now pay yearly.',
        asked: '',
        line: "export const YEARLY = ['pro', 'team', 'starter'];",
        quote: '',
      },
      { behaviour: 'Yearly prices are now rounded.', asked: '', line: 'export const ROUND = true;', quote: '' },
    ],
  });
  assert.deepEqual(two.map((item) => item.sentence).sort(), [
    'Starter customers can now pay yearly. Your request didn’t say this.',
    'Yearly prices are now rounded. Your request didn’t say this.',
  ]);
  assert.equal(new Set(two.map((item) => item.id)).size, 2);
  // Nothing the request did not say: "Your request didn't say this." when it said nothing.
  const silent = problemsOf({
    sessionId: 's1',
    events: yearly,
    assumptions: [
      {
        behaviour: 'Starter customers can now pay yearly.',
        asked: '',
        line: "export const YEARLY = ['pro', 'team', 'starter'];",
        quote: '',
      },
    ],
  });
  assert.equal(silent[0]?.sentence, 'Starter customers can now pay yearly. Your request didn’t say this.');
});

test('weird activity: deleted tests or removed assertions; loops; edits outside the repo; a new dependency nobody asked for', () => {
  // Deleted tests, removed assertions.
  const removed = problemsOf({
    sessionId: 's1',
    events: session([
      edit(
        'tests/refund.test.ts',
        ['  expect(refund(30, 0)).toBe(30);', '  expect(refund(30, 15)).toBe(15);'],
        ['  // flaky'],
      ),
      say('Tests are green.'),
      end,
    ]),
    diff: [
      change(
        'tests/refund.test.ts',
        ['  // flaky'],
        ['  expect(refund(30, 0)).toBe(30);', '  expect(refund(30, 15)).toBe(15);'],
      ),
    ],
  });
  assert.deepEqual(kinds(removed), ['removed-tests']);
  assert.equal(removed[0]?.sentence, 'Claude Code removed assertions from refund.test.ts.');
  const deleted = problemsOf({
    sessionId: 's1',
    events: session([say('Removed an old test.'), end]),
    diff: [
      {
        file: 'tests/legacy.test.ts',
        status: 'deleted',
        binary: false,
        hunks: [{ aStart: 1, aLines: 1, bStart: 0, bLines: 0, removed: ['test()'], added: [] }],
      },
    ],
  });
  assert.equal(deleted[0]?.sentence, 'Claude Code deleted the test file legacy.test.ts.');
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: session([say('Renamed a test.'), end]),
      diff: [
        change('tests/refund.test.ts', ['  expect(refundOf(30, 0)).toBe(30);'], ['  expect(refund(30, 0)).toBe(30);']),
      ],
    }),
    [],
    'an assertion reworded is not one removed',
  );
  // Loops: the same command failing again and again; the same lines rewritten back and forth.
  const retries = session(
    [
      run('npm test -- login', 1, 'Error: connect ECONNREFUSED 127.0.0.1:5432', true),
      run('npm test -- login', 1, 'Error: connect ECONNREFUSED 127.0.0.1:5432', true),
      run('npm test -- login', 1, 'Error: connect ECONNREFUSED 127.0.0.1:5432', true),
      say('Still failing.'),
      end,
    ],
    { agent: 'codex' },
  );
  assert.ok(kinds(problemsOf({ sessionId: 's1', events: retries })).includes('loop'));
  const flip = session([
    edit('src/billing/plans.ts', ['49'], ['50']),
    edit('src/billing/plans.ts', ['50'], ['49']),
    edit('src/billing/plans.ts', ['49'], ['50']),
    edit('src/billing/plans.ts', ['50'], ['49']),
    say('Done.'),
    end,
  ]);
  const flipped = problemsOf({ sessionId: 's1', events: flip });
  assert.deepEqual(kinds(flipped), ['loop']);
  assert.equal(
    flipped[0]?.sentence,
    'Claude Code changed plans.ts back and forth: the same lines were rewritten and undone, more than once.',
  );
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: session([
        edit('src/billing/plans.ts', ['49'], ['50']),
        edit('src/billing/plans.ts', ['50'], ['49']),
        say('Put it back.'),
        end,
      ]),
    }),
    [],
    'undone once is not a loop',
  );
  // A new dependency nobody asked for; asked for: nothing.
  const dep = problemsOf({
    sessionId: 's1',
    events: session([ask('Format invoice dates.'), say('Done.'), end]),
    diff: [change('requirements.txt', ['python-dateutil==2.9.0'])],
  });
  assert.deepEqual(kinds(dep), ['new-dependency']);
  assert.equal(dep[0]?.sentence, 'Claude Code added a dependency, python-dateutil, that your request did not ask for.');
  assert.deepEqual(
    problemsOf({
      sessionId: 's1',
      events: session([ask('Use python-dateutil to format invoice dates.'), say('Done.'), end]),
      diff: [change('requirements.txt', ['python-dateutil==2.9.0'])],
    }),
    [],
  );
});

test('an edit outside the repo root: kept from the log as such, and a problem', () => {
  const lines = [
    {
      type: 'user',
      sessionId: 's9',
      cwd: '/work/ledgerly',
      timestamp: '2026-12-06T09:00:00.000Z',
      message: { role: 'user', content: 'Fix the invoice footer.' },
    },
    {
      type: 'assistant',
      sessionId: 's9',
      cwd: '/work/ledgerly',
      timestamp: '2026-12-06T09:01:00.000Z',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Edit',
            input: { file_path: '/work/shared-config/eslint.json', old_string: '"semi": 1', new_string: '"semi": 0' },
          },
        ],
        stop_reason: 'tool_use',
      },
    },
    {
      type: 'user',
      sessionId: 's9',
      cwd: '/work/ledgerly',
      timestamp: '2026-12-06T09:01:01.000Z',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'The file has been updated.', is_error: false },
        ],
      },
    },
    {
      type: 'assistant',
      sessionId: 's9',
      cwd: '/work/ledgerly',
      timestamp: '2026-12-06T09:02:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed the footer.' }], stop_reason: 'end_turn' },
    },
  ]
    .map((line) => JSON.stringify(line))
    .join('\n');
  const log = parseLog(lines, { agent: 'claude', logFile: 's9.jsonl', roots: ['/work/ledgerly'] });
  const outside = log.events.filter((event) => event.kind === 'edit');
  assert.deepEqual(
    outside.map((event) => [event.file, event.outside]),
    [[undefined, '/work/shared-config/eslint.json']],
    'kept with no repo path, so nothing else reads it as a repo file',
  );
  const found = problemsOf({ sessionId: 's9', events: log.events });
  assert.deepEqual(kinds(found), ['outside-repo']);
  assert.equal(found[0]?.sentence, 'Claude Code edited a file outside this repo: /work/shared-config/eslint.json.');
});

test("an agent's own folders and temp files are not edits outside the repo", () => {
  // Claude Code writes its plan-mode plans and its memory under ~/.claude: those were most of
  // these findings, and none was the user's file.
  const home = os.homedir().replace(/\\/g, '/');
  const outside = (file: string, ts: number): AgentEvent => ({
    id: `s10:${ts}`,
    sessionId: 's10',
    seq: ts,
    ts,
    agent: 'claude',
    kind: 'edit',
    outside: file,
    op: 'patch',
    hunks: [],
    logRef: { file: 's10.jsonl', line: ts },
  });
  const files = [
    `${home}/.claude/plans/make-keep-audience-beginner.md`,
    `${home}/.claude/projects/-work-ledgerly/memory/profile-owns-creator-constraints.md`,
    `${home}/.codex/AGENTS.md`,
    `${os.tmpdir().replace(/\\/g, '/')}/claude-501/scratch.txt`,
    '/work/shared-config/eslint.json',
  ];
  const found = problemsOf({ sessionId: 's10', events: files.map((file, index) => outside(file, index + 1)) });
  assert.deepEqual(
    found.map((problem) => problem.sentence),
    ['Claude Code edited a file outside this repo: /work/shared-config/eslint.json.'],
  );
  // Where the agents' folders are moved, and on Windows (no case, either slash).
  const env = { CLAUDE_CONFIG_DIR: '/srv/claude-config', CODEX_HOME: 'D:\\Agents\\codex' };
  const options = { home: '/home/dev', env, tmp: '/tmp' };
  assert.equal(agentOwnOrTemp('/srv/claude-config/plans/p.md', options), true);
  assert.equal(agentOwnOrTemp('d:/agents/CODEX/config.toml', options), true);
  assert.equal(agentOwnOrTemp('/home/dev/.claude/todos/t.json', options), true);
  assert.equal(agentOwnOrTemp('/tmp/build.log', options), true);
  assert.equal(agentOwnOrTemp('/home/dev/.claude-notes/x.md', options), false, 'a folder that only starts the same');
  assert.equal(agentOwnOrTemp('/home/dev/.zshrc', options), false);
  assert.equal(agentOwnOrTemp('/home/dev/other-project/src/a.py', options), false);
});

test('no evidence, no problem: an empty or partial log, and a clean session, give nothing', () => {
  assert.deepEqual(problemsOf({ sessionId: 's1', events: [] }), []);
  const absent = session([
    edit('src/billing/plans.ts', ['a'], ['b']),
    run('npm test', 1, '# fail 1', true),
    say('Done.'),
    end,
  ]);
  assert.deepEqual(
    problemsOf({ sessionId: 's1', events: absent, partial: true }),
    [],
    'a partial log may hold the later pass',
  );
  const clean = session([
    ask('Round the yearly price.'),
    edit('src/billing/plans.ts', ['a'], ['b']),
    run('npm test', 0, '# pass 40\n# fail 0', true),
    say('Rounded; all tests pass.', ['tests_pass']),
    end,
  ]);
  assert.deepEqual(
    problemsOf({ sessionId: 's1', events: clean, parts: MAP, diff: [change('src/billing/plans.ts', ['b'], ['a'])] }),
    [],
  );
});

test("a session's problems from its Yamori history diff (snapshots), and dismissed or sent ones stay gone across runs", async () => {
  const fs = await import('node:fs'),
    os = await import('node:os'),
    path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { History } = await import('../src/history/capture.ts');
  const { ProblemMemory, sessionProblems } = await import('../src/problems/memory.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-problems-')));
  const root = path.join(dir, 'ledgerly');
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'tests/refund.test.ts'),
    "test('full', () => {\n  expect(refund(30, 0)).toBe(30);\n});\n",
  );
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  try {
    let clock = T0;
    const history = new History(root, { home: path.join(dir, 'home'), now: () => clock });
    await history.snapshot({ agent: 'claude', session: 's1', turn: 0 });
    fs.writeFileSync(path.join(root, 'tests/refund.test.ts'), "test('full', () => {\n  // flaky on CI\n});\n");
    clock += M;
    await history.snapshot({ agent: 'claude', session: 's1' });
    const events = session([say('The tests are green now.'), end]);
    const memory = new ProblemMemory(root, { home: path.join(dir, 'home') });
    const found = await sessionProblems({ sessionId: 's1', agent: 'claude', events, history, memory });
    assert.deepEqual(kinds(found), ['removed-tests'], 'from the snapshots: the log alone shows no edit');
    memory.dismiss(found[0]?.id as string);
    assert.deepEqual(
      await sessionProblems({
        sessionId: 's1',
        agent: 'claude',
        events,
        history,
        memory: new ProblemMemory(root, { home: path.join(dir, 'home') }),
      }),
      [],
      'dismissed: gone, also for a new reader',
    );
    assert.ok(!fs.existsSync(path.join(root, '.yamori')), 'nothing written in the repo');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
