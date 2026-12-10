// biome-ignore-all lint/suspicious/noExplicitAny: a scripted terminal and setup plan.
// The local agent's first start from the CLI (`yamori serve`), as the
// extension's: where the model can run it sets itself up (Ctrl-C skips the download), elsewhere
// it asks first; once per model on this machine, kept in ~/.yamori/config.json so the extension
// and the CLI share it; nothing without a terminal; a failed download is tried again next time.
// A temp Yamori home and scripted downloads only: nothing is fetched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.YAMORI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-first-start-'));
const { localAgentFirstStart } = await import('../src/cli/watch.ts');
const { cleanGlobalConfig, readGlobalConfig, writeGlobalConfig } = await import('../src/config/global-config.ts');
const { setupSettled } = await import('../src/watch/setup.ts');
const { DEFAULT_MODEL } = await import('../src/watch/models.ts');

const plan = {
  runtime: { kind: 'lite' as const, reason: 'no model yet' },
  modelDownload: { id: DEFAULT_MODEL, label: 'Qwen', bytes: 3e9, memory: 5e9 },
} as any;
function terminal({ interactive = true, answer = '' } = {}) {
  const notes: string[] = [],
    asked: string[] = [];
  return {
    notes,
    asked,
    io: {
      json: false,
      quiet: false,
      color: false,
      interactive,
      out: (text: string) => notes.push(text),
      note: (text: string) => notes.push(text),
      value: () => {},
      bold: (text: string) => text,
      dim: (text: string) => text,
      style: { mark: () => '✓', dim: (text: string) => text, code: (text: string) => text },
      // Progress as plain lines: what it started, how far, how it ended.
      progress: (text: string) => {
        notes.push(`${text}…`);
        return {
          text: () => {},
          bar: (received: number, total: number) => notes.push(`${Math.floor((received * 100) / total)}%`),
          done: (said?: string) => notes.push(said ?? text),
          fail: (said?: string) => {
            if (said) notes.push(said);
          },
        };
      },
      ask: async (question: string) => {
        asked.push(question);
        return answer;
      },
    } as any,
  };
}
const reset = (localAgent?: object) => writeGlobalConfig({ localAgent: localAgent as never });

test('where the model can run: it sets itself up, without a question, once per model', async () => {
  reset();
  const { io, asked, notes } = terminal();
  let installs = 0;
  const outcome = await localAgentFirstStart(io, {
    plan: async () => plan,
    fits: () => true,
    install: async (_plan, options) => {
      installs++;
      options.onProgress?.(3e9, 3e9);
    },
  });
  assert.equal(outcome, 'done');
  assert.equal(installs, 1);
  assert.deepEqual(asked, []);
  assert.ok(notes.some((line) => /Setting up Yamori's local agent: Qwen \(3\.0 GB\).*Ctrl-C skips/.test(line)));
  assert.equal(setupSettled(DEFAULT_MODEL), 'done');
  // The next start (this host or the editor) does nothing.
  assert.equal(
    await localAgentFirstStart(terminal().io, {
      plan: async () => assert.fail('no second plan'),
    }),
    undefined,
  );
});

test('Ctrl-C skips the download and is remembered; a failed download is tried again next time', async () => {
  reset();
  const listeners = process.listenerCount('SIGINT');
  const cancelled = await localAgentFirstStart(terminal().io, {
    plan: async () => plan,
    fits: () => true,
    install: (_plan, options) =>
      new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        process.emit('SIGINT');
      }),
  });
  assert.equal(cancelled, 'cancelled');
  assert.equal(setupSettled(DEFAULT_MODEL), 'cancelled');
  assert.equal(process.listenerCount('SIGINT'), listeners, 'Ctrl-C works as usual again afterwards');

  reset();
  const { io, notes } = terminal();
  const failed = await localAgentFirstStart(io, {
    plan: async () => plan,
    fits: () => true,
    install: async () => {
      throw new Error('the download was cut off');
    },
  });
  assert.equal(failed, 'failed');
  assert.equal(setupSettled(DEFAULT_MODEL), undefined);
  assert.ok(notes.some((line) => /the download was cut off.*tries again next time/.test(line)));
});

test('where it may not run it asks first; no terminal, turned off or nothing to download: no download', async () => {
  reset();
  const declined = terminal({ answer: 'n' });
  assert.equal(
    await localAgentFirstStart(declined.io, {
      plan: async () => plan,
      fits: () => false,
      install: async () => assert.fail('no download without a yes'),
    }),
    'declined',
  );
  assert.match(declined.asked[0] ?? '', /short of memory or disk.*\[y\/N\]/);
  assert.equal(setupSettled(DEFAULT_MODEL), 'asked', 'asked once');

  reset();
  const piped = terminal({ interactive: false });
  assert.equal(
    await localAgentFirstStart(piped.io, {
      plan: async () => plan,
      install: async () => assert.fail('no download without a terminal'),
    }),
    undefined,
  );
  assert.ok(piped.notes.some((line) => /yamori watch setup/.test(line)));
  assert.equal(setupSettled(DEFAULT_MODEL), undefined);

  reset({ enabled: false });
  assert.equal(await localAgentFirstStart(terminal().io, { plan: async () => assert.fail('off') }), undefined);

  reset();
  assert.equal(await localAgentFirstStart(terminal().io, { plan: async () => ({ runtime: plan.runtime }) }), 'ready');
  assert.equal(setupSettled(DEFAULT_MODEL), 'ready');
});

test("~/.yamori/config.json keeps what each model's first start settled, and drops anything else", () => {
  assert.deepEqual(
    cleanGlobalConfig({
      localAgent: { model: 'qwen3.5-4b', setup: { 'qwen3.5-4b': 'done', 'qwen3-8b': 'maybe', '../x': 'done' } },
    }).localAgent,
    { model: 'qwen3.5-4b', setup: { 'qwen3.5-4b': 'done' } },
  );
  reset({ enabled: true, setup: { 'qwen3.5-4b': 'cancelled' } });
  assert.deepEqual(readGlobalConfig().localAgent, { enabled: true, setup: { 'qwen3.5-4b': 'cancelled' } });
});
