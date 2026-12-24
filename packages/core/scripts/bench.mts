// How fast the map keeps up as a project grows: made-up projects of several sizes, timed on a
// first read (cold), a read with nothing changed (warm) and a read after one edit.
//
//   npm run bench                       sizes 500 and 4000 code files
//   npm run bench -- --files 500,8000   other sizes
//   npm run bench -- --check            fail when a step grows much faster than the project
//
// scan and cold use the map's threads (facts-pool.ts); reopen is a read with nothing in memory
// and each file's results kept on disk (file-shards.ts), as when the map is opened again.
//
// --check compares each size with the smallest: work that grows with the project's size is
// fine; work that grows with its square (every function against every function) is not. The
// ratio, not the time, is checked, so a slow machine does not fail it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import project from '../src/project/graph.cjs';
import { EXCLUDED_DIRS } from '../src/shared/constants.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { factsPool } from '../src/stages/facts-pool.ts';
import { fileShards } from '../src/stages/file-shards.ts';
import { createTextCache } from '../src/stages/text-cache.ts';
import { computeWiring, newWiringMemo } from '../src/stages/wiring.ts';
import { makeProject } from '../test/helpers/made-up-project.ts';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const sizes = (option('files') || '500,4000')
  .split(',')
  .map(Number)
  .filter((n) => n > 0)
  .sort((a, b) => a - b);

type Row = {
  files: number;
  scanCold: number;
  scanAgain: number;
  graph: number;
  cold: number;
  reopen: number;
  warm: number;
  edit: number;
  ai: number;
  heapMb: number;
};
async function measure(files: number): Promise<Row> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `yamori-bench-${files}-`));
  try {
    makeProject(root, files);
    const time = async <T,>(work: () => Promise<T>): Promise<[T, number]> => {
      const at = performance.now();
      const out = await work();
      return [out, Math.round(performance.now() - at)];
    };
    const indexer = new project.Indexer();
    const rels: string[] = await project.listSourceFiles(root);
    const read = (rel: string) => fs.promises.readFile(path.join(root, rel), 'utf8');
    // As the browser map reads: many files parsed on other threads at once.
    const pool = factsPool();
    const [scanned, scanCold] = await time(() =>
      project.scanFiles(
        rels.map((rel) => ({ rel, read: () => read(rel) })),
        undefined,
        indexer,
        { extractMany: (items) => pool.extract(items) },
      ),
    );
    const graph = { ...project.buildGraph(scanned.records, {}), root: `file://${root}` };
    const [, scanAgain] = await time(() =>
      project.scanFiles(
        rels.map((rel) => ({ rel, read: () => read(rel) })),
        graph,
        indexer,
      ),
    );
    // The graph is made again after every edit.
    const [, graphMs] = await time(async () => project.buildGraph(scanned.records, {}));
    const folders = [...new Set(rels.filter((rel) => rel.includes('/')).map((rel) => rel.split('/')[0] as string))];
    const parts = folders.map((folder) => ({
      id: folder,
      folder,
      files: rels.filter((rel) => rel.startsWith(`${folder}/`)),
    }));
    const listed = listProjectFiles(root, { skip: [...EXCLUDED_DIRS, '.yamori'] });
    const edited = new Map<string, string>();
    const texts = createTextCache();
    // What each file holds, kept on disk as the map keeps it (file-shards.ts).
    const kept = path.join(root, '.bench-cache');
    const memoWithShards = () => Object.assign(newWiringMemo(), { shards: fileShards(kept, 'bench') });
    const input = {
      root,
      graph,
      parts,
      listFiles: () => listed,
      indexer,
      memo: memoWithShards(),
      pool,
      // As the map reads them: texts kept while their files are unchanged (text-cache.ts).
      readText: async (file: string) => edited.get(file) ?? texts.read(root, file),
    };
    const [wiring, cold] = await time(() => computeWiring(input));
    await input.memo.shards?.flush();
    // The map opened again: nothing in memory, each file's results read from disk.
    const [, reopen] = await time(() => computeWiring({ ...input, memo: memoWithShards() }));
    const [, warm] = await time(() => computeWiring(input));
    const target = rels.find((rel) => rel.endsWith('/m4.py')) as string;
    edited.set(target, `${fs.readFileSync(path.join(root, target), 'utf8')}\n\ndef added():\n    return 1\n`);
    const [, edit] = await time(() => computeWiring(input));
    return {
      files,
      scanCold,
      scanAgain,
      graph: graphMs,
      cold,
      reopen,
      warm,
      edit,
      ai: wiring.ai.length,
      heapMb: Math.round(process.memoryUsage().heapUsed / 1e6),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const rows: Row[] = [];
for (const files of sizes) rows.push(await measure(files));
const pad = (value: string | number, width: number) => String(value).padStart(width);
console.log(
  `${pad('files', 6)} ${pad('scan', 7)} ${pad('rescan', 7)} ${pad('graph', 7)} ${pad('cold', 7)} ${pad('reopen', 7)} ${pad('warm', 7)} ${pad('1 edit', 7)} ${pad('AI', 5)} ${pad('heap', 6)}`,
);
for (const row of rows)
  console.log(
    `${pad(row.files, 6)} ${pad(`${row.scanCold}ms`, 7)} ${pad(`${row.scanAgain}ms`, 7)} ${pad(`${row.graph}ms`, 7)} ${pad(`${row.cold}ms`, 7)} ${pad(`${row.reopen}ms`, 7)} ${pad(`${row.warm}ms`, 7)} ${pad(`${row.edit}ms`, 7)} ${pad(row.ai, 5)} ${pad(`${row.heapMb}MB`, 6)}`,
  );

if (flag('check') && rows.length >= 2) {
  // Each step may grow a little faster than the project (more links per file as it grows), never
  // near its square: at 8× the files, at most 12× the time (the square would be 64×; before the
  // lookups were indexed, a warm read took 27×).
  const small = rows[0] as Row;
  const failures: string[] = [];
  for (const row of rows.slice(1)) {
    const grow = row.files / small.files;
    const allowed = grow * 1.5;
    for (const step of ['scanCold', 'graph', 'cold', 'reopen', 'warm', 'edit'] as const) {
      const ratio = row[step] / Math.max(20, small[step]);
      if (ratio > allowed)
        failures.push(
          `${step}: ${row.files} files took ${ratio.toFixed(1)}× the time of ${small.files} (at most ${allowed.toFixed(1)}×)`,
        );
    }
  }
  if (failures.length) {
    console.error(`Grows too fast:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('Every step grows with the project, not with its square.');
}
factsPool().end();
