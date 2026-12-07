'use strict';
// What's new (src/adapters/whats-new.js): the first start after VS Code updated Yamori says
// so once, with the release's first change from the shipped changelog; See what's new opens
// it. Nothing on a first install, nothing in tests, nothing again for the same version.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { whatsNew, newestChange } = require('../src/adapters/whats-new');

const CHANGELOG = [
  '# Changelog',
  '',
  '### 0.29.0 · 2026-12-08',
  '',
  '- **The local agent comes with every way you use Yamori.** The browser map and agents run it too.',
  '- **What a plan decided, as for a commit.** Next to a plan-mode plan.',
  '',
  '### 0.28.0 · 2026-11-29',
  '',
  '- **Your System.** A map of how your project works.',
].join('\n');

test('the release\'s first change, from the root changelog\'s own style', () => {
  assert.equal(newestChange(CHANGELOG, '0.29.0'), 'The local agent comes with every way you use Yamori');
  assert.equal(newestChange(CHANGELOG, '0.28.0'), 'Your System');
  assert.equal(newestChange(CHANGELOG, '0.30.0'), undefined);
  assert.equal(newestChange('### 0.29.0 · 2026-12-08\n\n- Plain words, no bold.', '0.29.0'), 'Plain words, no bold');
});

test('once after an update, with its first change; See what\'s new opens the changelog; not on a first install or in tests', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-whatsnew-'));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
  const state = new Map(), shown = [], opened = [];
  const api = {
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    Uri: { file: file => ({ fsPath: file }) },
    window: { showInformationMessage: async (message, ...actions) => { shown.push([message, ...actions]); return actions[0]; } },
    commands: { executeCommand: async (...args) => { opened.push(args); } },
  };
  const context = version => ({
    extensionMode: 1, extensionPath: dir, extension: { packageJSON: { version } },
    globalState: { get: key => state.get(key), update: async (key, value) => state.set(key, value) },
  });
  try {
    assert.equal(await whatsNew(context('0.28.0'), api), undefined, 'a first install: nothing');
    assert.equal(state.get('yamoriVersion'), '0.28.0');
    assert.equal(await whatsNew(context('0.29.0'), api), 'Yamori updated to 0.29.0: The local agent comes with every way you use Yamori.');
    assert.deepEqual(shown, [['Yamori updated to 0.29.0: The local agent comes with every way you use Yamori.', 'See what’s new']]);
    assert.equal(opened[0][0], 'markdown.showPreview');
    assert.equal(opened[0][1].fsPath, path.join(dir, 'CHANGELOG.md'));
    assert.equal(await whatsNew(context('0.29.0'), api), undefined, 'once');
    state.set('yamoriVersion', '0.28.0');
    assert.equal(await whatsNew({ ...context('0.29.0'), extensionMode: 3 }, api), undefined, 'tests: nothing');
    assert.equal(await whatsNew({ ...context('0.29.0'), extensionMode: undefined }, api), undefined);
    state.set('yamoriVersion', '0.30.0');
    assert.equal(await whatsNew(context('0.29.0'), api), undefined, 'a downgrade is no news');
    assert.equal(shown.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
