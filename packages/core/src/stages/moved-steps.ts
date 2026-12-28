// Where a function of another checkout is on this map, when its file has another name here: the checkout is on
// an older or newer commit, and the code was moved between the two. Git says which file became which; a function
// that went on to a file of its own is found by its name, when exactly one step of the map has it. Nothing is
// guessed: a name two files have, or a short one, is no place.
import path from 'node:path';
import { git } from '../timeline/git.ts';

export type MapStep = { file: string; symbol: string; part: string; stage: string; what?: string };
// A shorter name says too little of what it is.
const LEAST = 6;
const nameOf = (symbol: string) => symbol.split(/[>.]/).at(-1)?.split('@')[0] ?? symbol;

/** What each file of `from` is called in `to`, for those that were moved. */
export async function movedFiles(root: string, from: string, to = 'HEAD'): Promise<Map<string, string>> {
  const out = await git(root, ['diff', '-M50%', '--diff-filter=RD', '--name-status', '-z', from, to]).catch(() => '');
  const fields = out.split('\0');
  const moved = new Map<string, string>();
  for (let at = 0; at < fields.length; ) {
    const status = fields[at++];
    if (!status) break;
    const before = fields[at++] ?? '';
    // Gone from there, with nothing it became: its functions may still be found by their names.
    moved.set(before, status.startsWith('R') ? (fields[at++] ?? '') : '');
  }
  return moved;
}

/** The step of the map that a function of a moved file is now. */
export function movedStep(steps: MapStep[], moved: Map<string, string>): (file: string, symbol: string) => MapStep | undefined {
  const at = new Map<string, MapStep>();
  const named = new Map<string, MapStep | null>();
  for (const step of steps) {
    const key = `${step.file}#${step.symbol}`;
    if (at.has(key)) continue;
    at.set(key, step);
    const name = `${nameOf(step.symbol)}${path.extname(step.file).replace(/^\.[cm]?[jt]sx?$/, '.js')}`;
    named.set(name, named.has(name) ? null : step);
  }
  return (file, symbol) => {
    const now = moved.get(file);
    if (now === undefined) return undefined;
    const name = nameOf(symbol);
    return at.get(`${now}#${symbol}`) ?? (name.length >= LEAST ? (named.get(`${name}${path.extname(file).replace(/^\.[cm]?[jt]sx?$/, '.js')}`) ?? undefined) : undefined);
  };
}
