// Worktrees' work put together without touching any of it: each one's files as they are now (what is
// not committed too), the commit it left, and what git's own merge of two of them comes to, all read
// from git objects. As in worktree-merge.ts nothing is written to the repository: new objects go to a
// temp folder with the repository's own beside them. The combined files can be written out to a scratch
// folder, to run its tests there (worktree-tests.ts).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catFile } from '../timeline/git.ts';
import { type MergeAnswer, mergeTree, run, snapshot, type Tree } from './worktree-merge.ts';
import { gitFolders } from './worktrees.ts';

export interface Merged extends MergeAnswer {
  // The files git could not combine.
  files: string[];
}
// A file as git keeps it, by its id: it never changes.
const TEXTS = new Map<string, string | undefined>();
let held = 0;
const MOST = 48 * 1024 * 1024;
const keep = (id: string, text: string | undefined) => {
  if (TEXTS.has(id)) return;
  TEXTS.set(id, text);
  held += text?.length ?? 0;
  for (const [old, one] of TEXTS) {
    if (held <= MOST) break;
    TEXTS.delete(old);
    held -= one?.length ?? 0;
  }
};

export class Bench {
  private readonly root: string;
  private readonly temp: string;
  private readonly env: Record<string, string>;
  private readonly commits = new Map<Tree, Promise<string | undefined>>();
  private readonly lists = new Map<string, Promise<Map<string, string>>>();
  private constructor(root: string, common: string) {
    this.root = root;
    this.temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-meet-')));
    fs.mkdirSync(path.join(this.temp, 'objects'));
    this.env = { GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(common, 'objects'), GIT_OBJECT_DIRECTORY: path.join(this.temp, 'objects') };
  }
  static open(root: string): Bench | undefined {
    const common = gitFolders(root)?.common;
    return common ? new Bench(root, common) : undefined;
  }
  /** A worktree's files as they are now, as a commit. */
  commitOf(tree: Tree): Promise<string | undefined> {
    const known = this.commits.get(tree) ?? snapshot(tree, this.temp, this.env, this.commits.size);
    this.commits.set(tree, known);
    return known;
  }
  async idOf(ref: string): Promise<string | undefined> {
    return (await run(this.root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], this.env)).out.trim() || undefined;
  }
  /** What git makes of the two; undefined when it gave no answer. */
  async merge(one: string, other: string): Promise<Merged | undefined> {
    const found = await mergeTree(this.root, one, other, this.env);
    return found && { ...found, files: found.clashes.map((clash) => clash.file) };
  }
  async common(one: string, other: string): Promise<string | undefined> {
    return (await run(this.root, ['merge-base', one, other], this.env)).out.trim() || undefined;
  }
  /** The files of a commit or a tree, each with the id of its text. */
  list(of: string): Promise<Map<string, string>> {
    const known =
      this.lists.get(of) ??
      run(this.root, ['ls-tree', '-r', '-z', of], this.env).then(({ out }) => {
        const files = new Map<string, string>();
        for (const row of out.split('\0')) {
          const [about = '', file] = row.split('\t');
          const [mode, , id] = about.split(' ');
          // A plain file: not a link, and not another repository.
          if (file && id && mode?.startsWith('100')) files.set(file, id);
        }
        return files;
      });
    this.lists.set(of, known);
    return known;
  }
  /** Reads these texts in one go, so that text() has them. */
  async fetch(ids: Iterable<string>): Promise<void> {
    const wanted = [...new Set(ids)].filter((id) => !TEXTS.has(id));
    if (!wanted.length) return;
    const texts = await catFile(this.root, wanted, this.env).catch(() => []);
    wanted.forEach((id, at) => { if (texts[at] !== undefined) keep(id, texts[at]); });
  }
  text(id: string): string | undefined {
    if (TEXTS.has(id)) return TEXTS.get(id);
    let text: string | undefined;
    try {
      text = execFileSync('git', ['cat-file', 'blob', id], { cwd: this.root, encoding: 'utf8', env: { ...process.env, ...this.env }, windowsHide: true, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
    keep(id, text);
    return text;
  }
  /** The files of a commit or a tree that have one of these words in them. */
  async holding(of: string, words: string[]): Promise<string[]> {
    if (!words.length) return [];
    const { out } = await run(this.root, ['grep', '-l', '-z', '-w', '-F', '--full-name', ...words.flatMap((word) => ['-e', word]), of], this.env);
    return out.split('\0').filter(Boolean).map((file) => (file.startsWith(`${of}:`) ? file.slice(of.length + 1) : file));
  }
  /** Writes the files of a commit or a tree to a folder of its own. */
  async writeOut(of: string, to: string): Promise<boolean> {
    const env = { ...this.env, GIT_INDEX_FILE: path.join(this.temp, `out-${of}`), GIT_LFS_SKIP_SMUDGE: '1' };
    if ((await run(this.root, ['read-tree', of], env)).code) return false;
    return !(await run(this.root, ['checkout-index', '-a', '-f', `--prefix=${to.replace(/\\/g, '/')}/`], env)).code;
  }
  close(): void {
    try {
      fs.rmSync(this.temp, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Left for the system to clear. */
    }
  }
}
