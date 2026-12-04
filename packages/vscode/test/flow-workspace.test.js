'use strict';
// Flow tests that exercise the extension's reader workspace (project/reader-workspace.js),
// split from core's flow tests in C4.

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Indexer } = require('yamori/internal/project/graph.cjs');
const { blockRecords, blockEdges, blockBehavior, blockSteps, scaffold, unchangedChecks, reuseChecks } = require('../src/project/reader-workspace');
const { compactSource, generate, gistPrompt, GIST_SCHEMA, hardReviewBlocks, parseResult, promptFor, refreshPrompt, requestSchema, reviewDraft, reviewSchema } = require('yamori/internal/engine/engine.cjs');

const source = text => ({ name: 'sample.py', uri: 'file:///sample.py', language: 'python', startLine: 1, text });

test('Flow edges derive from local calls and review diffs ignore formatting', async () => {
  const snapshot = source('def helper():\n    return 1\n\ndef caller():\n    return helper()\n');
  const syntax = await new Indexer().extract(snapshot.name, snapshot.text);
  const sections = scaffold(snapshot, syntax);
  const rows = blockRecords(snapshot, sections, syntax);
  assert.deepEqual(blockEdges(sections, rows, syntax, snapshot), [{ from: 0, to: 1, kind: 'call', name: 'helper', weight: 1 }]);
  const original = { ...sections[0], pseudocode: 'Return **one**.' };
  const reviewed = { [rows[0].identity]: { steps: blockSteps(original).map(step => step.text) } };
  assert.equal(blockBehavior(rows[0], { ...original, pseudocode: ' Return one. ' }, reviewed), undefined);
  assert.deepEqual(blockBehavior(rows[0], { ...original, pseudocode: 'Return two.' }, reviewed),
    { kind: 'touched', base: 'review', was: 'Return **one**.', now: 'Return two.',
      steps: [{ kind: 'touched', before: 'Return **one**.', after: 'Return two.', pseudocodeLine: 1 }] });
});

test('Flow preserves an unchanged edge check and rebases its source link', () => {
  const body = ['def first():', '    if missing:', '        return 0', ...Array.from({ length: 10 }, (_, i) => '    value' + i + ' = 1'), '    return 1'].join('\n');
  const old = { title: 'First', startLine: 1, endLine: 14, pseudocode: 'PURPOSE: Return a value.\nINPUTS: A flag.\nRETURNS: A value.\nSTEPS:\n- Return the result.\nEDGE CASES:\n✓ Missing -> Stop early.', lineMap: [{pseudocodeLine:7,startLine:2,endLine:3}] };
  const next = { ...old, endLine: 15, pseudocode: old.pseudocode.split('\nEDGE CASES:')[0], lineMap: [] };
  const checks = unchangedChecks({ source: source(body), section: old }, next, source(body.replace('    if missing:', '    initialize()\n    if missing:')));
  assert.deepEqual(checks, [{ text: '✓ Missing -> Stop early.', startLine: 3, endLine: 4 }]);
  assert.equal(reuseChecks(next, checks).lineMap[0].startLine, 3);
});
