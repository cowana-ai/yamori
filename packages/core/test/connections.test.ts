import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { Connections } from '../src/stages/connections.ts';
import { closeStageDb, dbPath } from '../src/stages/db.ts';
import { sqliteDriver } from '../src/stages/sqlite.ts';

test('connections cite both fallback sites, reuse local notes, and drop stale edges', {
  skip: !sqliteDriver(),
}, async () => {
  const driver = sqliteDriver();
  assert.ok(driver);
  const db = new driver.DatabaseSync(':memory:');
  const parser = new project.Indexer();
  const files: { [key: string]: string } = {
    'render.mjs': [
      'import { helper } from "./helper.mjs";',
      'export function render(doc, theme) {',
      '  const themeId = doc.canvas.theme ?? theme;',
      '  return helper(themeId);',
      '}',
    ].join('\n'),
    'design.mjs': [
      'export function exportDesign(doc, theme) {',
      '  const selected = doc.canvas.theme ?? theme;',
      '  return selected;',
      '}',
    ].join('\n'),
    'helper.mjs': 'export function helper(value) { return value; }',
    'comment.mjs': ['// const fake = doc.canvas.theme ?? theme;', 'export function other() { return; }'].join('\n'),
    'checks.py': [
      'from rules import check_script',
      'from parsing import parse_script as parse',
      '',
      'def check_text(text):',
      '    return check_script(parse(text))',
      '',
      'def custom_check(check_script, text):',
      '    return check_script(text)',
      '',
      'def wrapper(text):',
      '    return check_text(text)',
    ].join('\n'),
    'rules.py': 'def check_script(parsed):\n    return parsed',
    'parsing.py': 'def parse_script(text):\n    return text',
    'image.mjs': [
      'import { clientFor } from "./settings.ts";',
      '/** The client for a invoice. */',
      'function clientOf(invoice, opts = {}) {',
      '  if (opts.client !== undefined) return opts.client;',
      '  return clientFor(loadSettings(), parseInvoiceRef(invoice).ledger);',
      '}',
      'export function draw(invoice, opts) {',
      '  const client = clientOf(invoice, opts);',
      '  return client;',
      '}',
    ].join('\n'),
    'settings.ts': [
      '/** The client (billing account id) for a ledger. */',
      'export function clientFor(settings, ledger) { return settings.accounts[ledger]; }',
    ].join('\n'),
    'server.py': [
      'from prompts import register_mcp_prompts',
      '',
      'def create_mcp_server():',
      '    mcp = FastMCP()',
      '    register_mcp_prompts(mcp)',
      '    return mcp',
    ].join('\n'),
    'prompts.py': [
      'def register_mcp_prompts(mcp: FastMCP):',
      '    """Add the workflow prompts."""',
      '    @mcp.prompt()',
      '    def monthly_invoices_workflow():',
      '        return "Monthly invoices"',
      '    @mcp.prompt()',
      '    def invoice_run_workflow():',
      '        return "Invoice run"',
      '    def unregistered():',
      '        return "Do not expose"',
    ].join('\n'),
  };
  const scan = async () =>
    project.buildGraph(
      (
        await project.scanFiles(
          Object.entries(files).map(([rel, text]) => ({ rel, read: async () => text })),
          undefined,
          parser,
        )
      ).records,
    );
  const read = (file: string) => {
    const text = files[file];
    assert.ok(text);
    return text;
  };
  const anchor = { file: 'render.mjs', symbol: 'render', line: 2, end: 5 };
  try {
    const graph = await scan(),
      index = new Connections(db, parser);
    const links = await index.forStep(graph, anchor, read);
    assert.deepEqual(
      links.map((link) => [link.kind, link.related]),
      [
        ['fallback', 'design.mjs'],
        ['call', 'helper.mjs'],
        ['import', 'helper.mjs'],
      ],
    );
    const [fallback, helper, imported] = links;
    assert.ok(fallback && helper && imported);
    assert.deepEqual(
      (await index.forStep(graph, anchor, read, 'themeId')).map((edge) => edge.id),
      [fallback.id],
    );
    assert.deepEqual(await index.forStep(graph, anchor, read, 'otherValue'), []);
    const source = await index.evidence(fallback, graph, read);
    assert.deepEqual(
      source?.map((site) => site.lines.filter((line) => line.matched).map((line) => line.number)),
      [[3], [2]],
    );
    assert.deepEqual(
      (await index.evidence(imported, graph, read))?.[0]?.lines
        .filter((line) => line.matched)
        .map((line) => line.number),
      [1],
    );
    assert.deepEqual(
      (await index.evidence(helper, graph, read))?.map((site) => site.line),
      [4, 1],
    );
    const python = await index.forStep(graph, { file: 'checks.py', symbol: 'check_text', line: 4, end: 5 }, read);
    assert.deepEqual(
      python.filter((edge) => edge.kind === 'call' || edge.kind === 'caller').map((edge) => [edge.kind, edge.title]),
      [
        ['call', 'check_script'],
        ['call', 'parse_script'],
        ['caller', 'wrapper'],
      ],
    );
    assert.deepEqual(python.find((edge) => edge.title === 'parse_script')?.handoff, {
      inputs: ['text'],
      result: { kind: 'pass', name: 'check_script' },
    });
    assert.deepEqual(python.find((edge) => edge.title === 'check_script')?.handoff, {
      inputs: [],
      result: { kind: 'return' },
    });
    assert.equal(index.unannotated(graph, 'checks.py', (id) => id === fallback.id)?.kind, 'call');
    const selectedClient = await index.forStep(graph, { file: 'image.mjs', symbol: 'draw', line: 7, end: 10 }, read);
    await index.describeCalls(graph, selectedClient, read);
    const client = selectedClient.find((edge) => edge.title === 'clientOf');
    assert.deepEqual(client?.choice, {
      supplied: 'opts.client',
      otherwise: 'clientFor',
      scope: { subject: 'invoice', field: 'ledger' },
      lookup: {
        overview: 'The client (billing account id) for a ledger.',
        site: {
          file: 'settings.ts',
          hash: createHash('sha256').update(read('settings.ts')).digest('hex'),
          symbol: 'clientFor',
          line: 2,
          end: 2,
        },
      },
    });
    assert.equal(client?.overview, 'The client for a invoice.');
    assert.ok(client);
    assert.deepEqual(
      (await index.evidence(client, graph, read))?.map((site) => site.file),
      ['image.mjs', 'image.mjs', 'settings.ts'],
    );
    const changedLookup = (file: string) => (file === 'settings.ts' ? 'export function clientFor() {}' : read(file));
    await index.describeCalls(graph, selectedClient, changedLookup);
    assert.equal(client.choice?.lookup, undefined, 'stale documentation cannot explain the term');
    const creator = await index.forStep(
      graph,
      { file: 'server.py', symbol: 'create_mcp_server', line: 3, end: 6 },
      read,
    );
    const registration = await index.forStep(
      graph,
      { file: 'prompts.py', symbol: 'register_mcp_prompts', line: 1, end: 10 },
      read,
    );
    await index.describeCalls(graph, [...creator, ...registration], read);
    const going = creator.find((edge) => edge.kind === 'call' && edge.title === 'register_mcp_prompts');
    const coming = registration.find((edge) => edge.kind === 'caller' && edge.title === 'create_mcp_server');
    const work = { files: [], prompts: ['monthly_invoices_workflow', 'invoice_run_workflow'], tools: [] };
    assert.deepEqual(going?.work, work);
    assert.deepEqual(coming?.work, work);
    assert.equal(coming?.overview, 'Add the workflow prompts.');
    assert.equal(coming?.sites[1]?.line, 5);
    assert.ok(coming);
    assert.ok(
      (await index.evidence(coming, graph, read))?.[0]?.lines.some((line) => line.text.includes('@mcp.prompt()')),
    );
    const shadowed = await index.forStep(graph, { file: 'checks.py', symbol: 'custom_check', line: 7, end: 8 }, read);
    assert.ok(
      shadowed.every((edge) => edge.kind === 'import'),
      'a parameter hides an imported function of the same name',
    );
    assert.equal(index.unannotated(graph, 'render.mjs', () => false)?.id, fallback.id);
    index.saveNote(fallback.id, 'Review both export paths together when changing the fallback.');

    const reopened = new Connections(db, parser);
    const reverse = await reopened.forStep(
      graph,
      { file: 'design.mjs', symbol: 'exportDesign', line: 1, end: 4 },
      read,
    );
    assert.equal(reverse[0]?.note, 'Review both export paths together when changing the fallback.');
    assert.equal(
      reopened.unannotated(graph, 'design.mjs', () => false),
      undefined,
    );

    files['design.mjs'] = read('design.mjs').replace('?? theme', '?? "default"');
    assert.equal(
      await index.evidence(fallback, graph, read),
      undefined,
      'old citations are withheld even before a rescan',
    );
    const updated = await scan();
    assert.deepEqual(
      (await reopened.forStep(updated, anchor, read)).map((edge) => edge.kind),
      ['call', 'import'],
    );
  } finally {
    db.close();
  }
});
