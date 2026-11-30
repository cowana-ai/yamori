'use strict';
// The local agent in the editor (docs/specs/local-agent): settings default off, and the
// setup command downloads only after the button that names the size.
const test = require('node:test'), assert = require('node:assert/strict');
const { readSettings, setup } = require('../src/watcher');

function fakeApi(values = {}, answers = []) {
  const shown = [];
  return {
    shown,
    workspace: { getConfiguration: () => ({ get: key => values[key] }) },
    window: {
      showInformationMessage: async (message, ...items) => { shown.push({ message, items }); return answers.shift(); },
      showWarningMessage: async message => { shown.push({ message, warning: true }); },
      withProgress: async (_options, run) => run({ report() {} }, { onCancellationRequested() {} })
    },
    ProgressLocation: { Notification: 15 }
  };
}
const lite = async () => ({ kind: 'lite', reason: 'Qwen3-4B Instruct (Q4_K_M) is not downloaded.' });

test('watcher settings are off by default and read from yamori.watcher.*', () => {
  assert.deepEqual(readSettings(fakeApi()), { enabled: false, showActivity: true, model: 'qwen3-4b', endpoint: 'auto', mutationN: 5, mutantCap: 40, maxSteps: 8 });
  assert.equal(readSettings(fakeApi({ enabled: true, maxSteps: 4 })).maxSteps, 4);
});

test('setup offers the model with its size and downloads only when you agree', async () => {
  const downloads = [];
  const download = async (name, options) => { downloads.push({ name, consent: options.consent }); options.onProgress(1, 2); };
  const declined = fakeApi({}, ['Not now']);
  await setup(declined, { detect: lite, download });
  assert.match(declined.shown[0].message, /2\.5 GB from huggingface\.co, checked against its sha256/);
  assert.deepEqual(declined.shown[0].items, ['Download 2.5 GB', 'Not now']);
  assert.deepEqual(downloads, [], 'no OK, no download');

  const agreed = fakeApi({}, ['Download 2.5 GB']);
  await setup(agreed, { detect: lite, download });
  assert.deepEqual(downloads, [{ name: 'qwen3-4b', consent: true }]);

  const running = fakeApi({ enabled: true });
  await setup(running, { detect: async () => ({ kind: 'ollama', model: 'qwen3:4b' }), download });
  assert.match(running.shown[0].message, /Ollama with qwen3:4b\. Code stays on this machine\.$/);
  assert.equal(downloads.length, 1);
});
