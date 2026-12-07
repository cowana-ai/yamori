// A commit's step cards before and after (DESIGN.md v5): the hunks of its diff against the
// first parent mapped to the map's steps, and each touched step's card (its code and the
// module-level data it reads, normalised as the history evidence does; history/data.ts) at
// the parent and at the commit. A change to data (a dict of plans, a YEARLY list) changes
// the cards of the steps that read it, in its own file or one that imports it. A commit
// that changes no card is small. Read-only: `git diff` and `git cat-file`.
import { parseDiff } from '../history/capture.ts';
import { type DataBlock, dataBlocks, readerFiles, type StepCard, stepCards, stepSymbols } from '../history/data.ts';
import type { StepMap } from '../history/evidence.ts';
import { catFile, EMPTY_TREE, git } from './git.ts';
import type { CardChange, CommitCards, TimelineCommit } from './types.ts';

const CODE = /\.(?:py|pyi|js|jsx|mjs|cjs|ts|tsx|mts|cts|go|rs|java|kt|rb|php|cs|swift|scala)$/i;
const DATA_FILES = 200;
type Side = { text?: string; symbols: Awaited<ReturnType<StepMap['symbols']>>; data: DataBlock[] };

/** The step cards a commit changed, against its first parent. */
export async function commitCards(root: string, commit: TimelineCommit, map: StepMap): Promise<CommitCards> {
  const parent = commit.parents[0] ?? EMPTY_TREE;
  // The map's paths are today's; a rename reads the old name before. Files with steps, and
  // (for their data) up to DATA_FILES other code files.
  const entries = [
    ...commit.paths.filter((entry) => map.steps(entry.path).length),
    ...commit.paths.filter((entry) => !map.steps(entry.path).length && CODE.test(entry.path)).slice(0, DATA_FILES),
  ];
  const touched = new Set(entries.map((entry) => entry.path));
  const texts = await catFile(
    root,
    entries.flatMap((entry) => [
      entry.status === 'A' ? `${EMPTY_TREE}:x` : `${parent}:${entry.from ?? entry.path}`,
      entry.status === 'D' ? `${EMPTY_TREE}:x` : `${commit.sha}:${entry.path}`,
    ]),
  );
  const side = async (file: string, text: string | undefined): Promise<Side> => {
    if (text === undefined) return { symbols: [], data: [] };
    const symbols = await map.symbols(file, text);
    return { text, symbols, data: dataBlocks(file, text, symbols, stepSymbols(map, file)) };
  };
  // Each changed file at both ends, and the data that changed in it.
  const sides = new Map<string, [Side, Side]>();
  const changed: { file: string; name: string }[] = [];
  for (const [index, entry] of entries.entries()) {
    const [a, b] = await Promise.all([
      side(entry.from ?? entry.path, texts[index * 2]),
      side(entry.path, texts[index * 2 + 1]),
    ]);
    sides.set(entry.path, [a, b]);
    const before = new Map(a.data.map((block) => [block.name, block.card]));
    const after = new Map(b.data.map((block) => [block.name, block.card]));
    for (const name of new Set([...before.keys(), ...after.keys()]))
      if (before.get(name) !== after.get(name)) changed.push({ file: entry.path, name });
  }
  // Files the commit left alone whose steps may read that data (the same text at both ends).
  const readers = await readerFiles(
    map,
    touched,
    changed,
    async (file) => (await catFile(root, [`${commit.sha}:${file}`]))[0],
  );
  for (const file of readers) {
    const text = (await catFile(root, [`${commit.sha}:${file}`]))[0];
    const same = await side(file, text);
    sides.set(file, [same, same]);
  }
  const stepFiles = [...sides.keys()].filter((file) => map.steps(file).length);
  if (!stepFiles.length) return { sha: commit.sha, parent, small: true, steps: [] };
  const diff = parseDiff(
    await git(root, [
      'diff',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      '-M',
      parent,
      commit.sha,
      '--',
      ...entries.flatMap((entry) => [entry.path, ...(entry.from ? [entry.from] : [])]),
    ]),
  );
  const hunksOf = (file: string) => diff.find((change) => change.file === file)?.hunks ?? [];
  const inside = (
    hunk: { aStart: number; aLines: number; bStart: number; bLines: number },
    a?: { start: number; end: number },
    b?: { start: number; end: number },
  ) =>
    (b && hunk.bStart <= b.end && hunk.bStart + Math.max(hunk.bLines, 1) - 1 >= b.start) ||
    (a && hunk.aStart <= a.end && hunk.aStart + Math.max(hunk.aLines, 1) - 1 >= a.start);
  const dataBefore = [...sides.values()].flatMap(([a]) => a.data);
  const dataAfter = [...sides.values()].flatMap(([, b]) => b.data);
  const steps: CardChange[] = [];
  for (const file of stepFiles) {
    const [a, b] = sides.get(file) as [Side, Side];
    const infos = map.steps(file);
    const entry = entries.find((item) => item.path === file);
    const x: Map<string, StepCard> =
      a.text === undefined ? new Map() : stepCards(entry?.from ?? file, a.text, a.symbols, infos, dataBefore);
    const y: Map<string, StepCard> =
      b.text === undefined ? new Map() : stepCards(file, b.text, b.symbols, infos, dataAfter);
    for (const step of infos) {
      const before = x.get(step.id);
      const after = y.get(step.id);
      if (!before && !after) continue;
      if (before?.card === after?.card) continue;
      // Hunks inside the step, and inside the data it reads.
      const own = hunksOf(file).filter((hunk) => inside(hunk, before, after));
      const data = [...(before?.data ?? []), ...(after?.data ?? [])].flatMap((block) =>
        hunksOf(block.file).filter((hunk) =>
          inside(
            hunk,
            before?.data.find((other) => other.file === block.file && other.name === block.name),
            after?.data.find((other) => other.file === block.file && other.name === block.name),
          ),
        ),
      );
      steps.push({
        stepId: step.id,
        part: step.part,
        stage: step.stage,
        what: step.what,
        file,
        ...(before ? { before: before.card } : {}),
        ...(after ? { after: after.card } : {}),
        hunks: [...new Set([...own, ...data])].map(({ aStart, aLines, bStart, bLines }) => ({
          aStart,
          aLines,
          bStart,
          bLines,
        })),
      });
    }
  }
  steps.sort((p, q) => p.stepId.localeCompare(q.stepId));
  return { sha: commit.sha, parent, small: steps.length === 0, steps };
}
