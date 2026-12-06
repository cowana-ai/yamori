import assert from 'node:assert/strict';
import { test } from 'node:test';
import project from '../src/project/graph.cjs';
import { ValueFlow } from '../src/stages/value-flow.ts';

async function setup(files: Record<string, string>, edges: { from: string; to: string; names: string[] }[] = []) {
  const indexer = new project.Indexer();
  const graph = {
    files: Object.fromEntries(
      await Promise.all(
        Object.entries(files).map(async ([file, text]) => [
          file,
          { ...(await indexer.extract(file, text)), language: file.endsWith('.py') ? 'python' : 'javascript' },
        ]),
      ),
    ),
    edges,
  };
  const read = async (file: string) => files[file] || '';
  const flow = new ValueFlow(indexer);
  async function open(file: string, symbol: string, name: string, line = 1) {
    const root = { file, symbol, line };
    const list = await flow.ask(graph, root, read, {});
    assert.equal(list.status, 'found');
    const match = ('candidates' in list ? list.candidates : [])?.find((row) => row.name === name);
    assert.ok(match, name + ' is in the value picker');
    const response = await flow.ask(graph, root, read, { target: match.target });
    assert.equal(response.status, 'found');
    const trace = 'trace' in response ? response.trace : undefined;
    assert.ok(trace);
    return { root, trace, target: match.target };
  }
  return { graph, read, flow, open };
}

test('value flow explains nullish precedence, object spreads, and exact source evidence', async () => {
  const file = 'render.mjs',
    text = [
      'export function render(doc, opts, renderer) {',
      '  const { theme } = opts;',
      '  const themeId = doc.canvas.theme ?? theme;',
      '  const base = { theme: themeId, brand: brands()[themeId] };',
      '  return renderer.job({ ...base });',
      '}',
    ].join('\n');
  const files = { [file]: text };
  const { flow, graph, read, open } = await setup(files);
  const { trace, root, target } = await open(file, 'render', 'themeId');
  assert.deepEqual(
    trace.origins.slice(0, 2).map((item) => item.condition),
    ['When doc.canvas.theme is present', 'When doc.canvas.theme is null or undefined'],
  );
  assert.ok(trace.origins.some((item) => item.title.includes('opts.theme')));
  assert.ok(trace.uses.some((item) => item.follow?.name === 'base.theme'));
  assert.ok(trace.uses.some((item) => item.title.includes('brands()') && item.follow?.name === 'base.brand'));
  assert.ok(trace.uses.some((item) => item.title.includes('renderer.job') && item.boundary && !item.follow));
  const evidence = trace.origins[0]?.evidence;
  assert.ok(evidence);
  const result = await flow.ask(graph, root, read, { evidence });
  assert.equal(result.status, 'found');
  assert.deepEqual(
    result.source?.lines.filter((item) => item.matched).map((item) => item.number),
    [3],
  );
  files[file] = text.replace('?? theme', '?? "light"');
  assert.equal((await flow.ask(graph, root, read, { target })).status, 'changed');
  assert.equal((await flow.ask(graph, root, read, { evidence })).status, 'changed');
});

test('value flow resolves a Python keyword through one direct import and stops at an ambiguous target', async () => {
  const files = {
    'script.py':
      'from checker import check_script\ndef check_text(ctx, text):\n    return check_script(text, wpm=ctx.settings.video.wpm)\n',
    'checker.py': 'def check_script(text, *, wpm):\n    return pace(text, wpm)\n',
    'unrelated.py': 'def check_script(text, wpm):\n    return 0\n',
  };
  const { open, flow, graph, read } = await setup(files, [
    { from: 'script.py', to: 'checker.py', names: ['check_script'] },
  ]);
  const { root, trace, target } = await open('script.py', 'check_text', 'ctx.settings.video.wpm', 2);
  assert.ok(trace.origins.some((item) => item.title === 'Read settings.video.wpm from ctx'));
  const use = trace.uses.find((item) => item.title === 'Pass into check_script() as wpm');
  assert.equal(use?.follow?.name, 'check_script › wpm');
  const next = await flow.ask(graph, root, read, { target: use?.follow?.target });
  assert.equal(next.trace?.site.file, 'checker.py');
  assert.ok(next.trace?.uses.some((item) => item.boundary?.includes('one call')));
  graph.edges.push({ from: 'script.py', to: 'unrelated.py', names: ['check_script'] });
  const ambiguous = await flow.ask(graph, root, read, { target });
  assert.ok(ambiguous.trace?.uses.some((item) => item.boundary?.includes('uniquely') && !item.follow));
});

test('value flow keeps shadowed bindings separate and lists guarded writes as alternatives', async () => {
  const file = 'theme.ts';
  const files = {
    [file]:
      'function choose(enabled: boolean) {\n  let theme = "dark";\n  if (enabled) { theme = "light"; }\n  if (enabled) { const theme = "other"; consume(theme); }\n  return theme;\n}\n',
  };
  const { open, flow, graph, read } = await setup(files);
  const { root, trace } = await open(file, 'choose', 'theme');
  assert.deepEqual(
    trace.origins.map((item) => item.title),
    ['Set to "dark"', 'Set to "light"'],
  );
  assert.ok(trace.origins[1]?.condition?.includes('enabled'));
  assert.ok(trace.uses.some((item) => item.follow?.name === 'Return value'));
  assert.ok(!trace.uses.some((item) => item.title.includes('consume')));
  const context = await flow.ask(graph, root, read, { start: 4, end: 4 });
  assert.equal(context.candidates?.[0]?.line, 4);
});

test('note references trace the exact argument to its upstream reader and respect a later reassignment', async () => {
  const files = {
    'invoices.py': [
      'def read_customers():',
      '    return read_file_safe("assets/customers/pricing.md")',
      '',
      'def customers_section(customers):',
      '    return customers.strip()',
      '',
      'def build_month_terms(title, customers=""):',
      '    return f"{title} {customers_section(customers)}"',
      '',
      'def build_from_local():',
      '    customers = read_customers()',
      '    customers = "fixed"',
      '    return build_month_terms("Plan", customers)',
      '',
      'def unrelated_read():',
      '    read_file_safe("unrelated.md")',
      '    return "fixed"',
      '',
      'def build_from_other():',
      '    customers = unrelated_read()',
      '    return build_month_terms("Plan", customers)',
      '',
      'def prepare_billing():',
      '    text = read_file_safe("terms.md")',
      '    return path, text',
      '',
      'def from_folder():',
      '    folder, terms = prepare_billing()',
      '    return build_month_terms("Plan", folder.name)',
      '',
      'def use_reader():',
      '    customers = read_customers()',
      '    return build_month_terms("Plan", customers)',
    ].join('\n'),
    'init.py': [
      'from invoices import build_month_terms, read_customers',
      'def init_month():',
      '    return build_month_terms("Plan", customers=read_customers())',
    ].join('\n'),
  };
  const { graph, read, flow } = await setup(files, [
    { from: 'init.py', to: 'invoices.py', names: ['build_month_terms', 'read_customers'] },
  ]);
  const init = { entry: { file: 'init.py', symbol: 'init_month', line: 2 }, name: 'build_month_terms', line: 3 };
  const selected = {
    entry: { file: 'invoices.py', symbol: 'build_month_terms', line: 7 },
    name: 'customers_section',
    line: 8,
  };
  const refs = await flow.noteReferences(graph, selected, read, async () => [init]);
  assert.deepEqual(refs, [
    {
      name: 'customers',
      binding: { file: 'invoices.py', line: 7, end: 7 },
      origins: [
        {
          file: 'invoices.py',
          symbol: 'read_customers',
          line: 1,
          returnSites: [{ file: 'invoices.py', line: 2, end: 2 }],
        },
      ],
      complete: true,
    },
  ]);
  const local = {
    entry: { file: 'invoices.py', symbol: 'build_from_local', line: 10 },
    name: 'build_month_terms',
    line: 13,
  };
  const overwritten = await flow.noteReferences(graph, local, read, async () => []);
  assert.deepEqual(overwritten, [
    { name: 'customers', binding: { file: 'invoices.py', line: 12, end: 12 }, origins: [], complete: true },
  ]);
  const other = {
    entry: { file: 'invoices.py', symbol: 'build_from_other', line: 19 },
    name: 'build_month_terms',
    line: 21,
  };
  const otherRefs = await flow.noteReferences(graph, other, read, async () => []);
  assert.deepEqual(
    otherRefs[0]?.origins,
    [{ file: 'invoices.py', symbol: 'unrelated_read', line: 15, returnSites: [] }],
    'a file read elsewhere in the producer does not become a source for the return value',
  );
  const fromFolder = {
    entry: { file: 'invoices.py', symbol: 'from_folder', line: 27 },
    name: 'build_month_terms',
    line: 29,
  };
  const folderRefs = await flow.noteReferences(graph, fromFolder, read, async () => []);
  assert.deepEqual(
    folderRefs[0]?.origins,
    [{ file: 'invoices.py', symbol: 'prepare_billing', line: 23, returnSites: [] }],
    'an unrelated tuple value does not inherit the file reference',
  );
  const localRead = {
    entry: { file: 'invoices.py', symbol: 'use_reader', line: 31 },
    name: 'build_month_terms',
    line: 33,
  };
  const localRefs = await flow.noteReferences(graph, localRead, read, async () => []);
  assert.deepEqual(
    localRefs[0]?.origins,
    refs[0]?.origins,
    'a local assignment from the reader keeps its file provenance',
  );
});
