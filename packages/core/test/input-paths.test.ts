import assert from 'node:assert/strict';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { inputPaths } from '../src/stages/input-paths.ts';
import { highlightBrief, highlightTask } from '../src/stages/path-highlights.ts';

test('recovers alternate inputs and literal dispatch from source independently of step descriptions', async () => {
  const indexer = new project.Indexer();
  const records: Record<string, any> = {};
  const put = async (file: string, source: string) => {
    records[file] = await indexer.extract(file, source);
  };
  await put('dispatch.py', 'def submit(template):\n    return call("compose", {"template": template})');
  await put(
    'handler.py',
    [
      '@api.tool()',
      'def compose(template=""):',
      '    """With a template, the layout comes from your file."""',
      '    layout = standard_layout()',
      '    if template.strip():',
      '        layout = read_layout(template)',
      '    return layout',
    ].join('\n'),
  );
  const steps = [{ file: 'handler.py', symbol: 'compose', stage_id: 'layout' }];
  const [choice] = inputPaths({ files: records }, steps);
  assert.equal(choice?.input, 'template');
  assert.equal(choice?.references[0]?.symbol, 'submit');
  assert.equal(choice?.evidence[0]?.description, 'With a template, the layout comes from your file.');
  assert.deepEqual(records['handler.py'].inputPaths.find((f: any) => f.kind === 'guard').defaultSource, {
    value: 'layout',
    expression: 'standard_layout()',
    line: 4,
  });
  assert.deepEqual(inputPaths({ files: { ...records, 'other.py': records['handler.py'] } }, steps)[0]?.references, []);
  await put(
    'mode.ts',
    [
      'export function format(options: Options) {',
      '  // if (options.fast) return fake();',
      '  if (options.mode === "compact") { return compact(); } else { return full(); }',
      '}',
    ].join('\n'),
  );
  const [mode] = inputPaths({ files: records }, [{ file: 'mode.ts', symbol: 'format', stage_id: 'output' }]);
  assert.equal(mode?.input, 'options.mode');
  assert.equal(mode?.evidence[0]?.otherwise, 'return full();');
  assert.equal(mode?.evidence.length, 1);
  const plain = highlightBrief([mode], 'output');
  const familiar = highlightBrief([mode], 'output', new Set([JSON.stringify(['output', 'mode.ts', 'format'])]));
  assert.notEqual(familiar.signature, plain.signature, 'a changed mark invalidates the affected summary');
  const before = JSON.parse(highlightTask(plain.choices).user)[0];
  const after = JSON.parse(highlightTask(familiar.choices).user)[0];
  assert.equal(before.readerMarkedStepsUnderstood, undefined);
  assert.equal(after.readerMarkedStepsUnderstood, true);
  assert.deepEqual(before.facts, after.facts, 'personalization preserves all the source evidence');
});

test('upgrades old indexes, reuses unchanged files and removes a decision when its guard disappears', async () => {
  const parser = new project.Indexer();
  let source = 'def render(template):\n    if template.strip():\n        return template\n    return "standard"';
  const files = [{ rel: 'render.py', read: async () => source }];
  const first = await project.scanFiles(files, undefined, parser);
  const outdated = {
    files: first.records as Record<string, { inputPaths?: unknown }>,
    version: project.GRAPH_VERSION - 1,
  };
  delete outdated.files['render.py']!.inputPaths;
  const updated = await project.scanFiles(files, outdated, parser);
  assert.equal(updated.parsed, 1);
  const current = { files: updated.records, version: project.GRAPH_VERSION };
  assert.equal(inputPaths(current, [], '(root)')[0]?.input, 'template');
  assert.equal((await project.scanFiles(files, current, parser)).reused, 1);
  source = 'def render(template):\n    return template';
  const edited = await project.scanFiles(files, current, parser);
  assert.deepEqual(inputPaths({ files: edited.records }, [], '(root)'), []);
});
