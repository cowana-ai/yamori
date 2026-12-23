'use strict';
// The map reader's YAML (views/yaml.js): a readable page for a person, the file as written on
// request, and as written whenever the readable view can't follow the file.
const test = require('node:test'), assert = require('node:assert/strict');
const { fakeDocument } = require('./helpers/fake-dom');
const { yamlNodes, yamlSource } = require('../src/views/yaml');

const doc = fakeDocument();
function h(tag, attrs, ...children) {
  const el = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) if (value !== undefined) el.setAttribute(key, value);
  for (const child of children.flat(Infinity)) if (child !== undefined && child !== null && child !== '') el.append(typeof child === 'object' ? child : doc.createTextNode(String(child)));
  return el;
}
const prose = value => [h('p', {}, value)];
const text = node => (node && 'text' in node && !node.tagName ? node.text : (node?.children || []).map(text).join(''));
const all = (nodes, cls) => nodes.flatMap(function walk(node) { return [...(String(node.getAttribute?.('class') || '').split(' ').includes(cls) ? [node] : []), ...(node.children || []).filter(child => child?.tagName).flatMap(walk)]; });

const CHECKLIST = [
  '# The checks a reviewer asks of every chapter.',
  '#',
  '# Every check is a yes or no question.',
  'kind: chapter',
  'needs: [outline.md, notes.md]',
  'checks:',
  '  # The opening matters most.',
  '  - id: clear_opening',
  '    asked_of: [chapter, ending]',
  '    question: "Does the first paragraph say what the chapter is about, and why a reader would care, before any detail?"',
  "  - {id: short_words, severity: should,",
  "     question: 'Are the words plain, the kind a reader doesn''t stop at, with nothing a friend wouldn''t say out loud?'}",
  '  - id: no_filler',
  '    severity: must',
  '    question: Is every sentence there for a reason, with no line that only repeats',
  '      the one before it or announces what comes next?',
  'limits:',
  '  words: 1200',
  '  tone: |',
  '    Warm.',
  '    Never cute.',
].join('\n');

test('a list of entries reads as cards: the long text leads, short fields are tags, a comment above is a note', () => {
  const nodes = yamlNodes(CHECKLIST, h, prose);
  assert.ok(nodes, 'readable');
  assert.match(text(all(nodes, 'bn-yaml-intro')[0]), /The checks a reviewer asks of every chapter\.Every check is a yes or no question\./);
  assert.deepEqual(all(nodes, 'bn-yaml-facts')[0].children.map(text), ['kind', 'chapter', 'needs', 'outline.md, notes.md']);
  assert.match(text(all(nodes, 'bn-yaml-head')[0]), /^checks3$/);
  const cards = all(nodes, 'bn-yaml-card');
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map(card => text(all([card], 'bn-yaml-name')[0])), ['clear_opening', 'short_words', 'no_filler']);
  assert.match(text(all([cards[0]], 'bn-yaml-note')[0]), /The opening matters most/);
  assert.match(text(all([cards[0]], 'bn-yaml-text')[0]), /^Does the first paragraph say/);
  assert.equal(text(all([cards[0]], 'bn-yaml-tag')[0]), 'asked of chapter, ending');
  // Inline {…} over two lines, a quoted value with '' in it, and plain text run on to the next line.
  assert.match(text(cards[1]), /Are the words plain, the kind a reader doesn't stop at/);
  assert.equal(text(all([cards[1]], 'bn-yaml-tag')[0]), 'severity should');
  assert.match(text(all([cards[2]], 'bn-yaml-text')[0]), /repeats the one before it or announces what comes next\?$/);
  // A mapping inside: its own rows; | keeps its lines.
  const limits = all(nodes, 'bn-yaml-section').find(section => text(all([section], 'bn-yaml-title')[0]) === 'limits');
  assert.match(text(limits), /^limitswords1200toneWarm\.\nNever cute\.$/);
});

test('a file the readable view cannot follow opens as written', () => {
  assert.equal(yamlNodes('base: &base\n  a: 1\nother:\n  <<: *base\n', h, prose), null, 'anchors');
  assert.equal(yamlNodes('a: 1\n---\nb: 2\n', h, prose), null, 'two documents');
  assert.equal(yamlNodes('# only a comment\n', h, prose), null, 'nothing to show');
});

test('as written: keys, text, numbers and comments marked as code is', () => {
  const view = yamlSource('checks:\n  - id: clear  # first\n    count: 3\n    text: "Say it"\n', h);
  const marked = cls => all([view], cls).map(text);
  assert.deepEqual(marked('y-key'), ['checks', 'id', 'count', 'text']);
  assert.deepEqual(marked('y-num'), ['3']);
  assert.deepEqual(marked('y-str'), ['"Say it"']);
  assert.deepEqual(marked('y-com'), ['# first']);
  assert.equal(all([view], 'bn-source-row').length, 5);
});
