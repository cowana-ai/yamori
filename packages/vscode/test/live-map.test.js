// The extension follows each open project's events through openYamori(), once per project.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveMap } = require('../src/project/live-map');

test('the open map follows each project once, hands its events to the map, and stops on dispose', async () => {
  const opened = [],
    disposed = [],
    handed = [];
  let emit;
  const open = async (root) => {
    opened.push(root);
    return {
      events: {
        subscribe: (listener) => {
          emit = listener;
          return { dispose: () => disposed.push(root) };
        },
      },
      close: async () => {},
    };
  };
  const live = createLiveMap({ open, onEvent: (entry, event) => handed.push([entry.root.fsPath, event.kind]) });
  const entry = { root: { fsPath: '/work/shop' } };
  await live.follow(entry);
  await live.follow(entry);
  assert.deepEqual(opened, ['/work/shop'], 'one subscription per project');
  emit({ kind: 'note-added', workflowId: 'train', stageId: 'loop', source: 'mcp', seq: 3 });
  assert.deepEqual(handed, [['/work/shop', 'note-added']]);
  live.dispose();
  assert.deepEqual(disposed, ['/work/shop']);
});

test('a project that cannot be followed is logged and tried again next time', async () => {
  const warnings = [];
  let fail = true;
  const live = createLiveMap({
    open: async () => {
      if (fail) throw new Error('no sqlite');
      return { events: { subscribe: () => ({ dispose() {} }) }, close: async () => {} };
    },
    onEvent: () => {},
    logger: { warn: (msg) => warnings.push(msg) },
  });
  await live.follow({ root: { fsPath: '/a' } });
  assert.equal(warnings.length, 1);
  fail = false;
  await live.follow({ root: { fsPath: '/a' } });
  assert.equal(warnings.length, 1);
  live.dispose();
});
