// The managed rules block in AGENTS.md (src/rules/block.ts): pure functions on strings.
// Example data: Ledgerly. Everything outside the markers is never touched; broken markers
// refuse; every change has an exact inverse; the block is capped; hand edits survive.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addRule,
  claudeImport,
  deleteRule,
  END,
  editRule,
  MAX_BYTES,
  MAX_LINES,
  moveRule,
  readRules,
  reconcile,
  START,
  undoChange,
} from '../src/rules/block.ts';

const block = (lines: string[], eol = '\n') => [START, ...lines, END].join(eol);
const BEFORE = '# Ledgerly\n\nBilling for small teams.\n\n';
const AFTER = '\n\n## Notes\nKeep the tax tables in sync.\n';
const BASE = block(['## Rules for agents', '', '- Use pytest, not unittest. <!--y:a1b2-->']);
// Text around the block in every shape that must survive byte for byte.
const FIXTURES: Record<string, string> = {
  before: BEFORE + BASE + '\n',
  after: BASE + AFTER,
  both: BEFORE + BASE + AFTER,
  crlf: (BEFORE + BASE + AFTER).replace(/\n/g, '\r\n'),
  'no trailing newline': BEFORE + BASE,
  unicode: '# Ledgerly — счета 🧾\n\nПлатежи.\n\n' + BASE + '\n\n終わり ✓',
};
const outside = (text: string) => {
  const a = text.indexOf(START),
    b = text.indexOf(END) + END.length;
  return [text.slice(0, a), text.slice(b)];
};
const rulesIn = (text: string | undefined) => {
  const read = readRules(text);
  assert.ok(read.ok);
  return read.rules;
};
const ok = <T extends { ok: boolean }>(result: T) => {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as T & { ok: true; text: string; diff: string };
};

test('1. idempotent: adding the same rule twice, or the same write twice, gives byte-identical output', () => {
  const once = ok(addRule(BEFORE, { text: 'Ask before adding a package.' }, 'repo'));
  const twice = addRule(once.text, { text: 'Ask before adding a package.' }, 'repo');
  assert.equal(twice.ok, true);
  assert.equal((twice as { text: string }).text, once.text, 'the second add changes nothing');
  assert.equal((twice as { existing?: boolean }).existing, true);
  assert.equal(
    ok(addRule(BEFORE, { text: 'Ask before adding a package.' }, 'repo')).text,
    once.text,
    'the same write again: the same bytes',
  );
  // Reading and writing back a block it wrote changes nothing.
  const edited = ok(editRule(once.text, rulesIn(once.text)[0]?.id as string, 'Ask before adding a package.'));
  assert.equal(edited.text, once.text);
});

test('2. never edits outside the markers: text before, after, CRLF, no trailing newline, unicode', () => {
  for (const [name, text] of Object.entries(FIXTURES)) {
    const [head, tail] = outside(text);
    const added = ok(addRule(text, { text: 'Never touch migrations/.' }, 'repo'));
    const id = rulesIn(added.text).find((rule) => rule.text === 'Never touch migrations/.')?.id as string;
    const steps = [
      added.text,
      ok(addRule(added.text, { text: 'Run the billing tests after every edit.' }, { folder: 'src/billing/' })).text,
      ok(editRule(added.text, id, 'Never touch db/migrations/.')).text,
      ok(moveRule(added.text, id, { folder: 'db/' })).text,
      ok(deleteRule(added.text, id)).text,
    ];
    for (const after of steps) assert.deepEqual(outside(after), [head, tail], name);
    if (name === 'crlf') assert.ok(!/[^\r]\n/.test(added.text), 'CRLF inside the block too');
  }
});

test('3. no file: AGENTS.md is only the block; a file without markers gets the block at its end and nothing else changes', () => {
  const fresh = ok(addRule(undefined, { text: 'Ask before adding a package.' }, 'repo'));
  assert.ok(fresh.text.startsWith(START) && fresh.text.trimEnd().endsWith(END));
  assert.match(
    fresh.text,
    /^<!-- yamori:rules start -->\n## Rules for agents\n\n- Ask before adding a package\. <!--y:[0-9a-f]{4}-->\n<!-- yamori:rules end -->\n$/,
  );
  for (const text of ['# Ledgerly\n', '# Ledgerly', '']) {
    const added = ok(addRule(text, { text: 'Ask before adding a package.' }, 'repo'));
    assert.ok(added.text.startsWith(text), 'everything that was there stays, in front');
    assert.equal(added.text.slice(text.length).trimStart().startsWith(START), true);
  }
  assert.match(
    fresh.diff,
    /^--- \/dev\/null\n\+\+\+ b\/AGENTS\.md\n@@ -0,0 \+1,5 @@\n\+<!-- yamori:rules start -->/,
    'a unified diff (a new file)',
  );
  const second = ok(addRule(fresh.text, { text: 'Use pytest, not unittest.' }, 'repo'));
  assert.match(
    second.diff,
    /^--- a\/AGENTS\.md\n\+\+\+ b\/AGENTS\.md\n@@ -2,4 \+2,5 @@\n ## Rules for agents\n \n - Ask before adding a package\. <!--y:[0-9a-f]{4}-->\n\+- Use pytest, not unittest\. <!--y:[0-9a-f]{4}-->\n <!-- yamori:rules end -->\n$/,
  );
});

test('4. broken markers (one missing, duplicated, in the wrong order) refuse to write and leave the text as it was', () => {
  const broken = [
    BEFORE + START + '\n- A rule.\n',
    BEFORE + '- A rule.\n' + END + '\n',
    BASE + '\n' + BASE + '\n',
    END + '\n- A rule.\n' + START + '\n',
  ];
  for (const text of broken) {
    for (const result of [
      addRule(text, { text: 'Use pytest.' }, 'repo'),
      deleteRule(text, 'a1b2'),
      editRule(text, 'a1b2', 'x'),
    ]) {
      assert.equal(result.ok, false);
      assert.match((result as { error: string }).error, /markers/);
      assert.equal(result.text, text, 'unchanged');
    }
    assert.equal(readRules(text).ok, false);
  }
});

test('5. undo: every change has an inverse that restores the exact bytes; after a hand edit it refuses and says why', () => {
  for (const text of Object.values(FIXTURES)) {
    const added = ok(addRule(text, { text: 'Ask before adding a package.' }, 'repo'));
    const back = undoChange(added.text, added.undo);
    assert.deepEqual(back, { ok: true, text });
    const removed = ok(deleteRule(text, 'a1b2'));
    assert.deepEqual(undoChange(removed.text, removed.undo), { ok: true, text });
  }
  const fresh = ok(addRule(undefined, { text: 'Ask before adding a package.' }, 'repo'));
  assert.deepEqual(undoChange(fresh.text, fresh.undo), { ok: true, text: undefined }, 'a file it created goes away');
  const added = ok(addRule(FIXTURES.both as string, { text: 'Ask before adding a package.' }, 'repo'));
  const refused = undoChange(added.text.replace('Billing for small teams.', 'Billing for teams.'), added.undo);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /changed since/);
});

test('6. dedupe: the same text (trimmed, any case) or the same id is not added again; the existing rule comes back', () => {
  const text = FIXTURES.both as string;
  for (const again of ['  use PYTEST, not unittest.  ', 'Use pytest, not unittest.']) {
    const result = ok(addRule(text, { text: again }, 'repo'));
    assert.equal(result.text, text);
    assert.equal(result.rule?.id, 'a1b2');
    assert.equal(result.existing, true);
  }
  const byId = ok(addRule(text, { text: 'Something else.', id: 'a1b2' }, 'repo'));
  assert.equal(byId.text, text);
  assert.equal(byId.rule?.text, 'Use pytest, not unittest.');
});

test('7. the block is capped: the 41st line or 4 KB refuses and names an unpinned rule that could go; pinned rules are never named', () => {
  let text: string | undefined;
  // The heading takes two lines; 38 rules fill 40.
  for (let n = 0; n < MAX_LINES - 2; n++) text = ok(addRule(text, { text: `Rule number ${n}.` }, 'repo')).text;
  assert.equal(rulesIn(text as string).length, MAX_LINES - 2);
  const ids = rulesIn(text as string).map((rule) => rule.id);
  const pinned = new Set([ids[0] as string]);
  const full = addRule(text, { text: 'One rule too many.' }, 'repo', { pinned: (id) => pinned.has(id) });
  assert.equal(full.ok, false);
  assert.match((full as { error: string }).error, /full/);
  assert.equal(
    (full as { droppable?: { id: string } }).droppable?.id,
    ids[1],
    'the oldest unpinned rule, never the pinned one',
  );
  assert.equal(full.text, text);
  // 4 KB: a few long rules.
  let big: string | undefined;
  const long = (n: number) =>
    `Rule ${n}: ${'keep the invoice totals in cents and never round them before the tax step. '.repeat(10)}`;
  let refused: { ok: false; error: string } | undefined;
  for (let n = 0; n < 20 && !refused; n++) {
    const result = addRule(big, { text: long(n) }, 'repo');
    if (result.ok) big = result.text;
    else refused = result as { ok: false; error: string };
  }
  assert.ok(refused, 'refused before 20 long rules');
  assert.ok(Buffer.byteLength(big as string) <= MAX_BYTES + 200);
  assert.match((refused as { error: string }).error, /4 KB/);
});

test('8. hand edits: a line you added in the block survives the next write with an id; a reworded rule keeps its id; a deleted one is a tombstone', () => {
  const text =
    block([
      '## Rules for agents',
      '',
      '- Use pytest, not unittest. <!--y:a1b2-->',
      '- Keep amounts in cents.',
      'Prefer small pull requests.',
    ]) + '\n';
  const read = readRules(text);
  assert.ok(read.ok);
  assert.deepEqual(
    read.rules.map((rule) => [rule.text, rule.hand]),
    [
      ['Use pytest, not unittest.', false],
      ['Keep amounts in cents.', true],
      ['Prefer small pull requests.', true],
    ],
  );
  const next = ok(addRule(text, { text: 'Ask before adding a package.' }, 'repo'));
  const after = rulesIn(next.text);
  assert.deepEqual(
    after.map((rule) => rule.text),
    [
      'Use pytest, not unittest.',
      'Keep amounts in cents.',
      'Prefer small pull requests.',
      'Ask before adding a package.',
    ],
  );
  assert.ok(
    after.every((rule) => /^[0-9a-f]{4}$/.test(rule.id) && !rule.hand),
    'every line has an id now',
  );
  // Reworded by hand, same id: it is the same rule.
  const reworded = next.text.replace('Use pytest, not unittest.', 'Write tests with pytest, never unittest.');
  assert.equal(rulesIn(reworded).find((rule) => rule.id === 'a1b2')?.text, 'Write tests with pytest, never unittest.');
  // Deleted by hand: a tombstone; a suggestion does not bring it back; your click does.
  const known = {
    rules: Object.fromEntries(after.map((rule) => [rule.id, { text: rule.text, created: 1 }])),
    tombstones: [],
  };
  const deleted = next.text.replace(/- Keep amounts in cents\. <!--y:[0-9a-f]{4}-->\n/, '');
  const side = reconcile(rulesIn(deleted), known, 5);
  assert.deepEqual(
    side.tombstones.map((stone) => stone.text),
    ['Keep amounts in cents.'],
  );
  const suggested = addRule(deleted, { text: 'keep amounts in cents.' }, 'repo', {
    tombstoned: side.tombstones,
    source: 'suggestion',
  });
  assert.equal(suggested.ok, false);
  assert.match((suggested as { error: string }).error, /deleted/);
  assert.equal(
    ok(addRule(deleted, { text: 'Keep amounts in cents.' }, 'repo', { tombstoned: side.tombstones, source: 'click' }))
      .ok,
    true,
  );
});

test('9. scope: a part rule goes under its "When working in" heading, a whole-repo rule above the headings; moving keeps the id', () => {
  let text = ok(
    addRule(undefined, { text: 'Run the billing tests after every edit.' }, { folder: 'src/billing' }),
  ).text;
  text = ok(addRule(text, { text: 'Ask before adding a package.' }, 'repo')).text;
  text = ok(addRule(text, { text: 'Never touch the refund rounding.' }, { folder: 'src/billing/' })).text;
  const lines = text.split('\n');
  assert.deepEqual(
    lines.slice(1, -2).map((line) => line.replace(/ <!--y:[0-9a-f]{4}-->$/, '')),
    [
      '## Rules for agents',
      '',
      '- Ask before adding a package.',
      '',
      '### When working in src/billing/',
      '- Run the billing tests after every edit.',
      '- Never touch the refund rounding.',
    ],
  );
  const rules = rulesIn(text);
  assert.deepEqual(
    rules.map((rule) => (rule.scope === 'repo' ? 'repo' : rule.scope.folder)),
    ['repo', 'src/billing/', 'src/billing/'],
  );
  const id = rules[2]?.id as string;
  const moved = ok(moveRule(text, id, 'repo'));
  const after = rulesIn(moved.text).find((rule) => rule.id === id);
  assert.deepEqual([after?.text, after?.scope], ['Never touch the refund rounding.', 'repo']);
});

test('10. CLAUDE.md: the import is added once; not again if there; never created; left alone when it imports already', () => {
  const added = claudeImport('# Ledgerly\n\nUse the Ledgerly style guide.\n');
  assert.equal(added.action, 'add');
  assert.equal((added as { text: string }).text, '# Ledgerly\n\nUse the Ledgerly style guide.\n\n@AGENTS.md\n');
  assert.match((added as { diff: string }).diff, /\+@AGENTS\.md/);
  assert.equal(claudeImport((added as { text: string }).text).action, 'none', 'once');
  assert.equal(claudeImport('See @AGENTS.md for the rules.\n').action, 'none', 'an import anywhere counts');
  const absent = claudeImport(undefined);
  assert.deepEqual(absent, { action: 'offer', text: '@AGENTS.md\n' }, 'nothing created: offered');
  assert.equal(claudeImport('# Ledgerly\r\nNotes.').action, 'add');
  assert.equal(
    (claudeImport('# Ledgerly\r\nNotes.') as { text: string }).text,
    '# Ledgerly\r\nNotes.\r\n\r\n@AGENTS.md\r\n',
    'its own line endings',
  );
});
