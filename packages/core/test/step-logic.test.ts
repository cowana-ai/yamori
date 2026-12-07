import assert from 'node:assert/strict';
import { test } from 'node:test';
import project from '../src/project/graph.cjs';
import { inspectJavaScriptStep, inspectPythonStep } from '../src/stages/step-logic.ts';

test('step logic finds a literal registry, findings, numeric limits and settings without running code', async () => {
  const code = `LIMIT = 90
def _length(report):
    if report.words > LIMIT:
        yield finding(FAIL, "word-count", f"Too many words: {report.words}")
    else:
        yield finding(INFO, "word-count", "Within the limit")

def _empty(report):
    """Checks whether content exists."""
    yield finding(WARN, "empty", "Nothing to read.")

RULES = (_length, _empty)

def check(report, ctx):
    rate = ctx.settings.invoice.max_lines
    return [finding for rule in RULES for finding in rule(report)]

def list_rules():
    return [rule for rule in RULES]
`;
  const { parser } = await new project.Indexer().language('python');
  const tree = parser.parse(code);
  try {
    const line = (name: string) => code.split('\n').findIndex((text) => text.startsWith('def ' + name + '(')) + 1;
    const result = inspectPythonStep(tree.rootNode, 'checks.py', 'check', line('check'));
    assert.deepEqual(result.settings, ['invoice.max_lines']);
    assert.deepEqual(
      result.rules.map((rule) => rule.symbol),
      ['_length', '_empty'],
    );
    assert.deepEqual(result.rules[0]?.limits, [{ name: 'limit', value: '90' }]);
    assert.equal(result.rules[0]?.findings[0]?.when, 'report › words is greater than 90');
    assert.equal(result.rules[0]?.findings[1]?.when, undefined);
    assert.equal(result.rules[1]?.findings[0]?.level, 'Warning');
    assert.equal(result.rules[1]?.description, 'Checks whether content exists.');
    assert.deepEqual(inspectPythonStep(tree.rootNode, 'checks.py', 'list_rules', line('list_rules')).rules, []);
  } finally {
    tree.delete();
  }
});

test('JavaScript outcomes distinguish fallback precedence from input rejection', async () => {
  const { parser } = await new project.Indexer().language('javascript');
  const tree = parser.parse(`export function choose(doc, theme) {
  const themeId = doc.canvas.theme ?? theme;
  function unrelated() { const other = doc.color ?? theme; }
  return themeId;
}
export function validate(theme, ids) {
  if (theme) {
    if (!ids.includes(theme)) throw new ValidationError([]);
  }
}`);
  try {
    const [fallback, ...extra] = inspectJavaScriptStep(tree.rootNode, 'render.mjs', 'choose', 1);
    assert.equal(extra.length, 0);
    assert.deepEqual(fallback, {
      kind: 'Fallback',
      file: 'render.mjs',
      line: 2,
      cases: [
        { when: 'canvas theme has a value', outcome: 'Use canvas theme.' },
        { when: 'canvas theme has no value', outcome: 'Use the supplied theme.' },
      ],
    });
    const [rejection] = inspectJavaScriptStep(tree.rootNode, 'render.mjs', 'validate', 6);
    assert.equal(rejection?.kind, 'Validation');
    assert.equal(rejection?.cases[0]?.when, 'theme is set and outside the allowed list');
    assert.match(rejection?.cases[0]?.outcome || '', /ValidationError/);
  } finally {
    tree.delete();
  }
});
