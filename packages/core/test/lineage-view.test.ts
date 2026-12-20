// biome-ignore-all lint/suspicious/noExplicitAny: building lineages by hand.
// Where an AI call's prompt comes from, flattened for the map (stages/lineage-view.ts): one row per
// part in the order sent, each with what its text comes from; tagged templates split by tag; a
// choice between ways of building a part kept as one row; labels and joins not shown as text.
import assert from 'node:assert/strict';
import test from 'node:test';
import { codeText } from '../src/stages/ai-cards.ts';
import type { Lineage, Source } from '../src/stages/lineage.ts';
import { lineageView, tagSections, usedBy } from '../src/stages/lineage-view.ts';

const at = { file: 'app/ask.py', line: 3 };
const text = (value: string, fill: Source[] = [], by?: { symbol: string; key: string }): Source => ({
  kind: 'text',
  text: value,
  fill,
  ...at,
  ...(by ? { by } : {}),
});
const lineage = (parts: { name: string; from: Source }[]): Lineage => ({
  id: 'a1',
  file: at.file,
  line: 9,
  callee: 'ask',
  parts,
  nodes: 10,
  computed: 0,
});
const kinds = (row: any) => row.chips.map((chip: any) => chip.kind);

test('tagSections: the gaps inside each tag, and those outside any', () => {
  assert.deepEqual(tagSections('Topic: ⟨topic⟩\n<rules>\n⟨rules⟩\n</rules>\n<notes>⟨a⟩ and ⟨b⟩</notes>'), {
    sections: [
      { name: 'rules', slots: [1] },
      { name: 'notes', slots: [2, 3] },
    ],
    outside: [0],
  });
  assert.equal(tagSections('No tags, just ⟨x⟩.'), undefined);
  assert.equal(tagSections('<br> has no gap inside'), undefined);
});

test("rows: named inputs with the helper that wraps each; another call's answer; a prompt file's part", () => {
  const wrap = { symbol: 'wrap', key: 'app/p.py#wrap@1' };
  const view = lineageView(
    lineage([
      {
        name: 'system',
        from: { kind: 'prompt', files: ['prompts/a.md', 'prompts/b.md'], field: 'system', via: 'load', ...at },
      },
      {
        name: 'user',
        from: {
          kind: 'many',
          of: {
            kind: 'parts',
            entries: [
              { name: 'outline', from: { kind: 'file', pattern: '{dir}/outline.md', via: 'read', ...at } },
              {
                name: 'plan',
                from: {
                  kind: 'either',
                  options: [
                    { kind: 'ai', id: 'p1', symbol: 'plan', key: 'app/p.py#plan@4', ...at },
                    { kind: 'computed', code: 'given', ...at },
                  ],
                },
              },
              {
                name: 'notes',
                from: {
                  kind: 'seq',
                  items: [text('⟨head⟩\\n⟨body⟩', [{ kind: 'computed', code: 'n.url', ...at }])],
                  by: { symbol: 'notes_block', key: 'app/n.py#notes_block@2' },
                },
              },
            ],
            ...at,
          },
          each: text('<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>', [], wrap),
          ...at,
        },
      },
    ]),
    (pattern) => (pattern === 'outline.md' ? { file: 'talks/one/outline.md', at: '2026-12-18T10:00:00Z' } : undefined),
  );
  assert.deepEqual(
    view.rows.map((row) => [row.role, row.name]),
    [
      ['system', 'system'],
      ['user', 'outline'],
      ['user', 'plan'],
      ['user', 'notes'],
    ],
  );
  const [system, outline, plan, notes] = view.rows as any[];
  assert.deepEqual(system.chips[0].files, ['prompts/a.md', 'prompts/b.md']);
  assert.equal(outline.wrap.symbol, 'wrap');
  assert.equal(outline.each, true);
  // The newest real file for a pattern whose folders are named while it runs.
  assert.equal(outline.chips[0].example.file, 'talks/one/outline.md');
  // Code it works out is shown only when there is nothing better.
  assert.deepEqual(kinds(plan), ['ai']);
  // Made by a helper: the helper, not the code inside it.
  assert.deepEqual(
    notes.chips.map((chip: any) => [chip.kind, chip.symbol]),
    [['built', 'notes_block']],
  );
});

test('rows: a tagged template becomes a row per tag; a section added only sometimes too; the text outside keeps its own', () => {
  const maybe: Source = {
    kind: 'either',
    options: [text('<notes>\n⟨notes⟩\n</notes>\n\n', [{ kind: 'file', pattern: 'notes/⟨topic⟩.md', ...at }]), text('')],
  };
  const view = lineageView(
    lineage([
      { name: 'system', from: text('You plan one picture at a time for a lesson.') },
      {
        name: 'user',
        from: text(
          'Topic: ⟨topic⟩\n<style>\n⟨style⟩\n</style>\n⟨value⟩Plan one picture for each part.',
          [
            {
              kind: 'caller',
              param: 'topic',
              symbol: 'plan',
              callers: [{ symbol: 'lesson', key: 'app/l.py#lesson@1', ...at, from: text('tides') }],
            },
            { kind: 'file', pattern: '{root}/style.md', via: 'read', ...at },
            maybe,
          ],
          { symbol: 'plan_input', key: 'app/p.py#plan_input@1' },
        ),
      },
    ]),
  );
  assert.deepEqual(
    view.rows.map((row) => [row.role, row.name, kinds(row).join(',')]),
    [
      ['system', 'instructions', 'text'],
      ['user', 'style', 'file'],
      ['user', 'notes', 'file'],
      ['user', 'Topic', 'caller,text'],
    ],
  );
  assert.equal(view.rows[1]?.from?.symbol, 'plan_input');
});

test('rows: the same part built two ways is one row with what each uses; labels and joins are not text; what is cut is counted', () => {
  const view = lineageView(
    lineage([
      {
        name: 'user',
        from: {
          kind: 'either',
          options: [
            {
              kind: 'parts',
              entries: [{ name: 'draft', from: { kind: 'built', symbol: 'draft_text', key: 'k1', ...at } }],
              ...at,
            },
            {
              kind: 'parts',
              entries: [
                { name: 'draft', from: { kind: 'config', key: 'settings.draft', ...at } },
                { name: 'kind', from: text('image/png') },
              ],
              ...at,
            },
          ],
        },
      },
      { name: 'extra', from: { kind: 'cut' } },
    ]),
  );
  assert.deepEqual(
    view.rows.map((row) => [row.name, kinds(row).join(',')]),
    [
      ['draft', 'config,built'],
      ['kind', 'text'],
    ].map(([name, chips]) => [name, name === 'kind' ? 'constant' : chips]),
  );
  assert.equal(view.unresolved, 1);
});

test("usedBy: the calls whose prompt takes this call's answer, and as which part", () => {
  const planner = lineage([{ name: 'user', from: text('Plan the pictures for this talk.') }]);
  const drawer = {
    ...lineage([
      {
        name: 'prompt',
        from: {
          kind: 'parts',
          entries: [{ name: 'what_to_draw', from: { kind: 'ai', id: 'a1', symbol: 'plan', key: 'k', ...at } }],
          ...at,
        },
      },
    ]),
    id: 'a2',
  };
  assert.deepEqual(usedBy({ a1: planner, a2: drawer }, 'a1'), [{ id: 'a2', part: 'what_to_draw' }]);
  assert.deepEqual(usedBy({ a1: planner, a2: drawer }, 'a2'), []);
  // Inside a group of inputs taken over in bulk ("more inputs"): the input it lands in.
  const writer = {
    ...lineage([
      {
        name: 'user',
        from: {
          kind: 'parts',
          entries: [
            {
              name: '…',
              from: {
                kind: 'parts',
                entries: [{ name: 'outline', from: { kind: 'ai', id: 'a1', symbol: 'plan', key: 'k', ...at } }],
                ...at,
              },
            },
          ],
          ...at,
        },
      },
    ]),
    id: 'a3',
  };
  assert.deepEqual(usedBy({ a1: planner, a3: writer }, 'a1'), [{ id: 'a3', part: 'outline' }]);
});

test('codeText: a prompt kept in code reads as the text it makes, not the code', () => {
  const files: Record<string, string> = {
    'app/prompts.ts': 'export const RULES = `You draw one picture.\nKeep it to one idea.`;\nexport const OTHER = 1;',
    'app/ask.py': 'SYSTEM = (\n    "You plan a talk. "\n    f"Use {style}."\n)\n',
  };
  const read = codeText((file) => files[file]);
  assert.equal(read('app/prompts.ts', 1, 2), 'You draw one picture.\nKeep it to one idea.');
  assert.equal(read('app/ask.py', 1, 4), 'You plan a talk. Use ⟨style⟩.');
  assert.equal(read('notes.md', 1, 1), undefined, 'not code: nothing to read out of it');
});

test('rows: a piece of a prompt is named by its own label, else by its first words; the first is the instructions', () => {
  const view = lineageView(
    lineage([
      {
        name: 'prompt',
        from: {
          kind: 'seq',
          items: [
            text('You are making one picture for a lesson about tides.'),
            text('Tone: ⟨label⟩. Use these colors: ⟨colors⟩.', [{ kind: 'config', key: 'settings.tone', ...at }]),
            text('Attached images show the look only, never the layout.'),
            text('What it must show:\n⟨prompt⟩', [{ kind: 'ai', id: 'p1', symbol: 'plan', key: 'k', ...at }]),
          ],
        },
      },
    ]),
  );
  assert.deepEqual(
    view.rows.map((row) => row.name),
    ['instructions', 'Tone', 'Attached images show the look…', 'What it must show'],
  );
  assert.deepEqual(kinds(view.rows[3]), ['ai', 'text']);
});

test('rows: fixed values by name; inside a helper only where its text comes from; a fallback beside a real source; why a part has none', () => {
  const brief: Source = {
    kind: 'text',
    text: '# Month ⟨month⟩\n⟨audience⟩',
    by: { symbol: 'build_brief', key: 'b' },
    fill: [
      { kind: 'config', key: 'settings.name', ...at },
      { kind: 'built', symbol: 'intro_block', key: 'a', ...at },
      { kind: 'text', text: '- None yet', fill: [], ...at },
    ],
    ...at,
  };
  const view = lineageView(
    lineage([
      {
        name: 'prompt',
        from: {
          kind: 'parts',
          entries: [
            { name: 'brief', from: brief },
            {
              name: 'research',
              from: {
                kind: 'either',
                options: [{ kind: 'built', symbol: 'read_safe', key: 'r', ...at }, text('<none>')],
              },
            },
            { name: 'k', from: { kind: 'constant', name: 'ANGLES', value: '3', ...at } },
            { name: 'avoid', from: text('<none>') },
            { name: 'skip', from: { kind: 'cut', why: 'default' } },
          ],
          ...at,
        },
      },
    ]),
  );
  const rows = Object.fromEntries(view.rows.map((row) => [row.name, row]));
  assert.deepEqual(
    rows.brief?.chips.map((chip) => chip.kind),
    ['config', 'built'],
  );
  assert.deepEqual(
    rows.research?.chips.map((chip) => chip.kind),
    ['built'],
    'not "<none>" beside it',
  );
  assert.deepEqual(rows.k?.chips, [{ kind: 'constant', name: 'ANGLES', value: '3', ...at }]);
  assert.deepEqual(
    rows.avoid?.chips.map((chip) => chip.kind === 'constant' && chip.value),
    ['"<none>"'],
  );
  assert.deepEqual([rows.skip?.chips.length, rows.skip?.why], [0, 'default']);
});
