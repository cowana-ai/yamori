// Where git keeps a checkout's data, read as files (no git process): the folder every worktree of
// a repository shares, the main checkout of a linked one, and the name and the owner of the notes
// they have in common.
import fs from 'node:fs';
import path from 'node:path';

export interface GitFolders {
  // The checkout `root` is in, its git folder, and the one every worktree shares.
  top: string;
  gitDir: string;
  common: string;
  linked: boolean;
}

/** Where the checkout around `root` keeps its git data; undefined outside a git checkout. */
export function gitFolders(root: string): GitFolders | undefined {
  let top = path.resolve(root);
  for (;;) {
    const dotGit = path.join(top, '.git');
    try {
      if (fs.statSync(dotGit).isDirectory()) return { top, gitDir: dotGit, common: dotGit, linked: false };
      const named = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim();
      if (!named) return undefined;
      const gitDir = path.resolve(top, named);
      let common = gitDir;
      try {
        common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
      } catch {
        /* A submodule: a git folder of its own, not a linked worktree. */
      }
      return { top, gitDir, common, linked: common !== gitDir };
    } catch {
      const up = path.dirname(top);
      if (up === top) return undefined;
      top = up;
    }
  }
}

/** The main checkout's folder that matches `root` (a subfolder stays that subfolder); `root`
 * itself when it is not in a linked worktree, or the repository is bare. */
export function mainCheckout(root: string): string {
  const folders = gitFolders(root);
  if (!folders?.linked || path.basename(folders.common) !== '.git') return path.resolve(root);
  let inside = '';
  try {
    inside = path.relative(fs.realpathSync(folders.top), fs.realpathSync(root));
  } catch {
    inside = path.relative(folders.top, path.resolve(root));
  }
  return path.join(path.dirname(folders.common), inside);
}

const headOf = (gitDir: string) => {
  try {
    return fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
  } catch {
    return '';
  }
};

/** The project's name, the same in every worktree of its repository: the main checkout's folder
 * (`shop` for `shop/.git`, `shop.git` and `shop/.bare`). A folder that is not a linked worktree
 * goes by its own name, in git or not. */
export function projectName(root: string): string {
  const folders = gitFolders(root);
  if (!folders?.linked) return path.basename(path.resolve(root));
  if (path.basename(folders.common) === '.git') return path.basename(mainCheckout(root));
  const bare = path.basename(folders.common).replace(/\.git$/, '');
  return bare && !bare.startsWith('.') ? bare : path.basename(path.dirname(folders.common));
}

/** Whether `root` writes the notes its repository's worktrees share. Each worktree has a map of its
 * own, so only one may: the main checkout. A bare repository has none; there it is the worktree
 * with the repository's default branch checked out. */
export function ownsSharedNotes(root: string): boolean {
  const folders = gitFolders(root);
  if (!folders?.linked) return true;
  if (path.basename(folders.common) === '.git') return false;
  const branch = headOf(folders.common);
  return branch.startsWith('ref: ') && branch === headOf(folders.gitDir);
}
