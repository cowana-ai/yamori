// Shell commands in agent logs: which ones run tests, and what their output says.
// Pure string work, shared by every parser and later by the rules.

// Test runners v1 knows. Python: pytest, unittest. JavaScript/TypeScript: jest, vitest,
// mocha, node:test, and package-manager test scripts. Go, Rust and make are recognised
// as test runs too, though no rule reads their files yet.
const RUNNERS: RegExp[] = [
  /^(?:python3?(?:\.\d+)?\s+-m\s+)?pytest\b/,
  /^py\.test\b/,
  /^python3?(?:\.\d+)?\s+-m\s+unittest\b/,
  /^(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run\s+(?:-\S+\s+)*)?test(?::\S+)?(?:\s|$)/,
  /^(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*t(?:\s|$)/,
  /^(?:npx|pnpx|bunx|yarn\s+dlx|pnpm\s+(?:exec|dlx))\s+(?:-\S+\s+)*(?:jest|vitest|mocha)\b/,
  /^(?:pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:jest|vitest|mocha)\b/,
  /^(?:jest|vitest|mocha)\b/,
  /^(?:node|bun|deno)\s+(?:-\S+\s+)*--test\b/,
  /^deno\s+test\b/,
  /^go\s+test\b/,
  /^cargo\s+(?:\+\S+\s+)?(?:test|nextest)\b/,
  /^make\s+(?:-\S+\s+)*(?:test|check)\b/,
  /^tox\b/,
  /^nox\b/,
];
// Words that may come before the runner in one simple command.
const PREFIX =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)|timeout(?:\s+-\S+)*\s+\S+|env|time|command|exec|nice|caffeinate|xvfb-run|(?:uv|poetry|pipenv|hatch|rye|pdm)\s+run)\s+|(?:\.venv|venv)\/bin\/)+/;

// The command with heredoc bodies and quoted strings blanked: `git commit -m "npm test"`
// and a Python script that mentions pytest do not run tests.
export function shellSkeleton(cmd: string): string {
  let text = cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, '<<HEREDOC');
  text = text.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return text;
}

/** The simple commands of a command line, split on ;, &&, ||, | and newlines. */
export function simpleCommands(cmd: string): string[] {
  return shellSkeleton(cmd)
    .split(/\n|;|&&|\|\||\|/)
    .map((part) => part.replace(/^[\s({]+|[\s)}]+$/g, '').trim())
    .filter(Boolean);
}

// The runner a simple command starts with, and the words after it.
function runnerOf(simple: string): { runner: string; rest: string } | undefined {
  let text = simple.replace(/^(?:cd|pushd)\s+\S+\s*$/, '');
  text = text.replace(PREFIX, '');
  text = text.replace(/^(?:\.?\/)?(?:[\w.-]+\/)*bin\//, '');
  for (const runner of RUNNERS) {
    const match = runner.exec(text);
    if (match) return { runner: match[0].trim(), rest: text.slice(match[0].length).trim() };
  }
  return undefined;
}

// Flags whose value is not a test to run (a config file, a reporter, a count).
const VALUE_FLAGS =
  /^(?:-c|--config|--rootdir|-p|--reporter|--project|--maxfail|-n|--workers|--timeout|--cov|--cov-report|--shard|-j|--jobs|-m)$/;
const NAME_FLAGS = /^(?:-k|-t|--grep|--testNamePattern|--test-name-pattern|-run|--test-name|--filter)$/;
const SOURCE = /\.(?:py|js|jsx|mjs|cjs|ts|tsx|mts|cts|go|rs|rb|java|kt)(?:::\S*)?$/;

/**
 * What a test command narrows the run to: test paths and name filters, as written
 * (`pytest tests/test_a.py -k refund` → tests/test_a.py, refund; `npm test -- plans` →
 * plans). Empty when it runs the whole suite, or when Yamori cannot tell.
 */
export function testTargets(cmd: string): string[] {
  const out: string[] = [];
  for (const simple of simpleCommands(cmd)) {
    const found = runnerOf(simple);
    if (!found) continue;
    const words = found.rest.split(/\s+/).filter(Boolean);
    const named = /^(?:cargo|go)\b/.test(found.runner);
    let passed = false;
    for (let index = 0; index < words.length; index++) {
      const word = words[index] as string;
      if (word === '--') passed = true;
      else if (NAME_FLAGS.test(word)) out.push(...(words[index + 1] ? [words[++index] as string] : []));
      else if (VALUE_FLAGS.test(word)) index++;
      else if (/^--?[\w-]+=/.test(word)) {
        if (/^--?(?:grep|testNamePattern|test-name-pattern|run|filter)=/.test(word))
          out.push(word.replace(/^[^=]*=/, ''));
      } else if (word.startsWith('-') || /[<>&|]/.test(word) || ['run', 'watch'].includes(word)) continue;
      else if (word.includes('/') || SOURCE.test(word) || ((passed || named) && /^[\w.:-]+$/.test(word)))
        out.push(word);
    }
  }
  // A filter in quotes (blanked by the skeleton) cannot be read: count it as the whole suite.
  return out.some((target) => !/\w/.test(target)) ? [] : out;
}

/** Whether a shell command runs a test suite (any of its simple commands). */
export function isTestCommand(cmd: string): boolean {
  return simpleCommands(cmd).some(runnerOf);
}

export interface TestCounts {
  passed?: number;
  failed?: number;
  skipped?: number;
  // The output says something failed (a failure line, an error summary), counts or not.
  failMarker: boolean;
}

const add = (counts: TestCounts, key: 'passed' | 'failed' | 'skipped', value: string | undefined) => {
  if (value === undefined) return;
  counts[key] = (counts[key] ?? 0) + Number(value);
};

/**
 * Pass, fail and skip counts in a test run's output, summed over every summary it
 * prints (a workspace run prints one per package). Unknown output gives no counts.
 */
export function parseTestOutput(output: string): TestCounts {
  const counts: TestCounts = { failMarker: false };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes.
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  // node:test (spec and tap): "ℹ pass 5" / "# pass 5".
  for (const match of text.matchAll(/^[ℹ#]\s+(pass|fail|skipped|cancelled)\s+(\d+)\s*$/gm)) {
    const [, word, value] = match;
    if (word === 'pass') add(counts, 'passed', value);
    else if (word === 'skipped') add(counts, 'skipped', value);
    else add(counts, 'failed', value);
  }
  // pytest: "==== 3 passed, 1 failed, 2 skipped in 0.12s ====" (also errors, xfailed).
  for (const match of text.matchAll(/^=+ (.*\b(?:passed|failed|error|errors)\b.*) in [\d.]+s.*=+\s*$/gm)) {
    const line = match[1] ?? '';
    add(counts, 'passed', /(\d+) passed/.exec(line)?.[1]);
    add(counts, 'failed', /(\d+) failed/.exec(line)?.[1]);
    add(counts, 'failed', /(\d+) errors?\b/.exec(line)?.[1]);
    add(counts, 'skipped', /(\d+) skipped/.exec(line)?.[1]);
  }
  // pytest -q: "1 failed, 11 passed in 0.40s" (no rule of = around it).
  if (counts.passed === undefined && counts.failed === undefined)
    for (const match of text.matchAll(
      /^((?:\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)(?:, )?)+) in [\d.]+s\s*$/gm,
    )) {
      const line = match[1] ?? '';
      add(counts, 'passed', /(\d+) passed/.exec(line)?.[1]);
      add(counts, 'failed', /(\d+) failed/.exec(line)?.[1]);
      add(counts, 'failed', /(\d+) errors?\b/.exec(line)?.[1]);
      add(counts, 'skipped', /(\d+) skipped/.exec(line)?.[1]);
    }
  // jest: "Tests:       1 failed, 4 passed, 5 total".
  for (const match of text.matchAll(/^Tests:\s+(.*\d+ total)\s*$/gm)) {
    const line = match[1] ?? '';
    add(counts, 'passed', /(\d+) passed/.exec(line)?.[1]);
    add(counts, 'failed', /(\d+) failed/.exec(line)?.[1]);
    add(counts, 'skipped', /(\d+) skipped/.exec(line)?.[1]);
  }
  // vitest: " Tests  1 failed | 4 passed (5)".
  for (const match of text.matchAll(/^\s*Tests\s{2,}(.*)\(\d+\)\s*$/gm)) {
    const line = match[1] ?? '';
    add(counts, 'passed', /(\d+) passed/.exec(line)?.[1]);
    add(counts, 'failed', /(\d+) failed/.exec(line)?.[1]);
    add(counts, 'skipped', /(\d+) skipped/.exec(line)?.[1]);
  }
  // mocha: "  4 passing (12ms)", "  1 failing", "  2 pending".
  add(counts, 'passed', /^\s+(\d+) passing\b/m.exec(text)?.[1]);
  add(counts, 'failed', /^\s+(\d+) failing\b/m.exec(text)?.[1]);
  add(counts, 'skipped', /^\s+(\d+) pending\b/m.exec(text)?.[1]);
  // unittest: "Ran 5 tests in 0.01s" then "OK" or "FAILED (failures=1, errors=2)".
  const ran = /^Ran (\d+) tests? in /m.exec(text);
  if (ran) {
    const failed = /^FAILED \((.*)\)\s*$/m.exec(text)?.[1];
    const bad = failed
      ? [...failed.matchAll(/(?:failures|errors)=(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0)
      : 0;
    add(counts, 'failed', String(bad));
    add(counts, 'passed', String(Number(ran[1]) - bad));
  }
  // cargo: "test result: ok. 3 passed; 0 failed; 1 ignored".
  for (const match of text.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/gm)) {
    add(counts, 'passed', match[1]);
    add(counts, 'failed', match[2]);
    add(counts, 'skipped', match[3]);
  }
  counts.failMarker =
    (counts.failed ?? 0) > 0 ||
    /^(?:FAIL|FAILED|not ok \d+|✖ |--- FAIL|ERROR:|E\s{3})/m.test(text) ||
    /^=+ .*\bfailed\b.* in [\d.]+s/m.test(text);
  return counts;
}

const counted = new WeakMap<object, { output: string; counts: Readonly<TestCounts> }>();
/** What a run's output counts. Read once per run: a long session asks this of every run for every report. */
export function countsOf(run: { outputTail?: string }): Readonly<TestCounts> {
  const output = run.outputTail ?? '';
  const known = counted.get(run);
  if (known?.output === output) return known.counts;
  const counts = parseTestOutput(output);
  counted.set(run, { output, counts });
  return counts;
}
