// The map's first read uses every core and its next opening reads what it kept on disk; both must
// give exactly what a read on one thread with nothing kept gives. A large codebase is read whole.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { EXCLUDED_DIRS } from '../src/shared/constants.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { FactsPool } from '../src/stages/facts-pool.ts';
import { fileShards } from '../src/stages/file-shards.ts';
import { computeWiring, newWiringMemo } from '../src/stages/wiring.ts';
import { makeProject } from './helpers/made-up-project.ts';

const shown = (wiring: { hash: string } & Record<string, unknown>) => {
  const { hash: _hash, ...rest } = wiring;
  return JSON.stringify(rest);
};
const graphShown = (graph: Record<string, unknown>) => {
  const { scannedAt: _at, ...rest } = graph;
  return JSON.stringify(rest);
};

test('threads and kept files give the same code graph and wiring as one thread with nothing kept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-threads-'));
  const pool = new FactsPool();
  try {
    makeProject(root, 160);
    const one = await project.scanFolder(root, undefined, new project.Indexer());
    const many = await project.scanFolder(root, undefined, new project.Indexer(), undefined, {
      extractMany: (items) => pool.extract(items),
    });
    assert.equal(graphShown(many), graphShown(one), 'the code graph');
    assert.ok(pool.threaded, 'threads started from the source');

    const rels = Object.keys(one.files);
    const folders = [...new Set(rels.filter((rel) => rel.includes('/')).map((rel) => rel.split('/')[0] as string))];
    const parts = folders.map((folder) => ({
      id: folder,
      folder,
      files: rels.filter((rel) => rel.startsWith(`${folder}/`)),
    }));
    const files = listProjectFiles(root, { skip: [...EXCLUDED_DIRS, '.yamori'] });
    const base = { root, graph: one, parts, listFiles: () => files, indexer: new project.Indexer() };
    const plain = await computeWiring(base);
    const threaded = await computeWiring({ ...base, pool });
    assert.equal(shown(threaded), shown(plain), 'the wiring worked out on threads');

    // Kept on disk by one read, read back by the next (a map opened again), with no parse.
    const cache = path.join(root, '.cache');
    const first = Object.assign(newWiringMemo(), { shards: fileShards(cache, 'test') });
    await computeWiring({ ...base, memo: first });
    await first.shards?.flush();
    const reopened = Object.assign(newWiringMemo(), { shards: fileShards(cache, 'test') });
    let parsed = 0;
    const counting = new project.Indexer();
    const language = counting.language.bind(counting);
    counting.language = (grammar: string) => {
      parsed++;
      return language(grammar);
    };
    const again = await computeWiring({ ...base, indexer: counting, memo: reopened });
    assert.equal(shown(again), shown(plain), 'the wiring read from kept files');
    assert.equal(parsed, 0, 'no file parsed again');
    // Another version's kept files are never read, and a prune removes them.
    const other = Object.assign(newWiringMemo(), { shards: fileShards(cache, 'other') });
    await computeWiring({ ...base, indexer: counting, memo: other });
    assert.ok(parsed > 0, "another version's reads parse again");
    assert.ok((await fileShards(cache, 'other').prune()) >= 1, "the old version's folder goes");
    assert.deepEqual(fs.readdirSync(path.join(cache, 'wiring-files')), ['other']);
  } finally {
    pool.end();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a folder read takes every code file up to the cap, then docs and data files up to the old total', () => {
  const code = Array.from({ length: 620 }, (_, at) => `src/m${String(at).padStart(3, '0')}.py`);
  const docs = Array.from({ length: 50 }, (_, at) => `docs/d${at}.md`);
  const large = project.scanSelection([...docs, ...code]);
  assert.equal(large.files.length, 620, 'every code file, past the old 500');
  assert.ok(large.files.every((file) => file.endsWith('.py')));
  assert.equal(large.limited, true, 'the docs left out are said');
  const small = project.scanSelection([...docs, ...code.slice(0, 120)]);
  assert.equal(small.files.length, 170, 'a small project: all of it');
  assert.equal(small.limited, false);
  const mixed = project.scanSelection([
    ...Array.from({ length: 600 }, (_, at) => `notes/n${at}.md`),
    ...code.slice(0, 450),
  ]);
  assert.deepEqual(
    [mixed.files.filter((file) => file.endsWith('.py')).length, mixed.files.length],
    [450, 500],
    'docs fill what code leaves of 500',
  );
});
