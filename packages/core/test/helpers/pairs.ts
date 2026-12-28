// Two features on one small project, made on the spot: the files as they were, what each side changes
// (committed, or only saved), and how the two meet. Many small pairs, none of them special.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import project from '../../src/project/graph.cjs';
import { worktreesNamed } from '../../src/project/worktrees.ts';
import { type Feature, Meets, type MeetsInput, type PairMeets } from '../../src/stages/worktree-meets.ts';
import { sh, write } from './worktree-repo.ts';

export type Edit = Record<string, string | null>;
export interface Pair {
  root: string;
  a: string;
  b: string;
  look(): Promise<PairMeets>;
  // The same, and then what the tests say of the two put together.
  tested(): Promise<PairMeets>;
  edit(where: 'root' | 'a' | 'b', edit: Edit, commit?: boolean): void;
  done(): void;
}
let indexer: unknown;
export function pair(files: Record<string, string>, one: Edit, other: Edit, { parts = {}, saved = false }: { parts?: Record<string, string>; saved?: boolean } = {}): Pair {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-pair-')));
  const root = path.join(base, 'main'), a = path.join(base, 'a'), b = path.join(base, 'b');
  fs.mkdirSync(root);
  sh(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['core.autocrlf', 'false'], ['maintenance.auto', 'false'], ['gc.auto', '0']]) sh(root, 'config', key as string, value as string);
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'As it was');
  sh(root, 'worktree', 'add', '-q', '-b', 'feat/a', a);
  sh(root, 'worktree', 'add', '-q', '-b', 'feat/b', b);
  const at = { root, a, b };
  const edit = (where: 'root' | 'a' | 'b', changes: Edit, commit = true) => {
    for (const [file, text] of Object.entries(changes)) {
      if (text === null) fs.rmSync(path.join(at[where], file));
      else write(at[where], file, text);
    }
    if (!commit) return;
    sh(at[where], 'add', '-A');
    sh(at[where], 'commit', '-q', '--allow-empty', '-m', 'A change');
  };
  edit('a', one, !saved);
  edit('b', other, !saved);
  indexer ??= new (project as unknown as { Indexer: new () => unknown }).Indexer();
  // Each folder is a part of the map, unless told otherwise.
  const partOf = (file: string) => parts[file] ?? file.replace(/\.\w+$/, '');
  const input: MeetsInput = {
    root,
    indexer,
    stepAt: (file, names) => (partOf(file) ? { part: partOf(file), stage: 'one', symbol: names[0] as string } : undefined),
    homeOf: () => undefined,
    landed: 'main',
  };
  const features = () => worktreesNamed(root, ['a', 'b']);
  const look = async () => (await Meets.of(input, await features()))[0] as PairMeets;
  return {
    ...at,
    edit,
    look,
    tested: async () => {
      const [a_, b_] = await features();
      return Meets.tested(input, a_ as Feature, b_ as Feature, await look());
    },
    done: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
