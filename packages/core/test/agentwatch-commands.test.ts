// Which shell commands run tests, and what their output says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isTestCommand, parseTestOutput, simpleCommands, testTargets } from '../src/agentwatch/parsers/commands.ts';

const TESTS = [
  'pytest',
  'pytest -q tests/test_billing.py::test_refund',
  'python -m pytest -x',
  'python3 -m unittest discover',
  'npm test',
  'npm run test',
  'npm run -s test',
  'npm test --workspace yamori',
  'pnpm test',
  'yarn test',
  'bun test',
  'pnpm vitest run',
  'yarn jest --ci',
  'npx jest src',
  'npx vitest run',
  'npx mocha',
  'node --test',
  'node --test --test-name-pattern="refund" test/a.test.js',
  'go test ./...',
  'cargo test',
  'make test',
  'cd packages/core && npm test 2>&1 | tail -20',
  'timeout 300 node --test test/x.test.js',
  'CI=1 npm test',
  'uv run pytest',
  '.venv/bin/pytest -q',
  "npm run -s check && node --test 2>&1 | grep -E '^(✖|ℹ (tests|pass|fail))'",
  "python3 - <<'EOF'\nprint('setup')\nEOF\nnode --test test/a.test.js",
];
const NOT_TESTS = [
  'cat tests/test_billing.py',
  'git commit -m "make npm test pass"',
  "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['pytest'])\nEOF",
  "rg 'node --test' package.json",
  'ls test/',
  'npm install',
  'npm run build',
  'grep -n pytest README.md',
  'echo "run pytest later"',
  'node scripts/gen.mjs',
];

test('isTestCommand: test runners, also inside compound commands', () => {
  for (const cmd of TESTS) assert.equal(isTestCommand(cmd), true, cmd);
});

test('isTestCommand: reading, quoting or mentioning a runner is not a run', () => {
  for (const cmd of NOT_TESTS) assert.equal(isTestCommand(cmd), false, cmd);
});

test('simpleCommands blanks heredoc bodies and strings before splitting', () => {
  assert.deepEqual(simpleCommands("cat > a <<'EOF'\nx && pytest\nEOF\necho 'a;b' && ls"), [
    'cat > a <<HEREDOC',
    "echo ''",
    'ls',
  ]);
});

test('parseTestOutput: counts from each framework, summed over summaries', () => {
  assert.deepEqual(parseTestOutput('ℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\n'), {
    passed: 2,
    failed: 1,
    skipped: 0,
    failMarker: true,
  });
  assert.deepEqual(parseTestOutput('# pass 5\n# fail 0\n# pass 3\n# fail 0\n'), {
    passed: 8,
    failed: 0,
    failMarker: false,
  });
  assert.deepEqual(parseTestOutput('=========== 3 passed, 1 failed, 2 skipped in 0.12s ===========\n'), {
    passed: 3,
    failed: 1,
    skipped: 2,
    failMarker: true,
  });
  assert.deepEqual(parseTestOutput('============ 4 passed in 0.02s ============'), { passed: 4, failMarker: false });
  assert.deepEqual(parseTestOutput('Tests:       1 failed, 4 passed, 5 total\n'), {
    passed: 4,
    failed: 1,
    failMarker: true,
  });
  assert.deepEqual(parseTestOutput(' Tests  2 failed | 10 passed (12)\n'), { passed: 10, failed: 2, failMarker: true });
  assert.deepEqual(parseTestOutput('  4 passing (12ms)\n  1 failing\n'), { passed: 4, failed: 1, failMarker: true });
  assert.deepEqual(parseTestOutput('Ran 5 tests in 0.010s\n\nFAILED (failures=1, errors=1)\n'), {
    passed: 3,
    failed: 2,
    failMarker: true,
  });
  assert.deepEqual(parseTestOutput('Ran 2 tests in 0.001s\n\nOK\n'), { passed: 2, failed: 0, failMarker: false });
  assert.deepEqual(parseTestOutput('test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured\n'), {
    passed: 3,
    failed: 0,
    skipped: 1,
    failMarker: false,
  });
  assert.deepEqual(parseTestOutput('--- FAIL: TestRefund (0.00s)\nFAIL\n'), { failMarker: true });
  assert.deepEqual(parseTestOutput('built in 2s\n'), { failMarker: false });
});

test('testTargets: the paths and names a test command narrows to; none for the whole suite', () => {
  const cases: [string, string[]][] = [
    ['npm test', []],
    ['pytest -q 2>&1 | tail -3', []],
    ['pnpm vitest run', []],
    ['pytest -q tests/test_refund.py::test_partial -k yearly', ['tests/test_refund.py::test_partial', 'yearly']],
    ['npm test -- plans', ['plans']],
    ['npx jest src/checkout.test.ts --reporter dot', ['src/checkout.test.ts']],
    ['go test ./auth/...', ['./auth/...']],
    ['cargo test login', ['login']],
    ['pytest -c pytest.ini -m slow', []],
    ['pytest -k "refund and yearly"', []],
    ['git status && npm test -- login', ['login']],
  ];
  for (const [cmd, want] of cases) assert.deepEqual(testTargets(cmd), want, cmd);
});
