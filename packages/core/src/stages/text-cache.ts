// A project's file texts kept between reads while each file is unchanged on disk: the same size,
// modification and change times, and inode. A file is read again only after it changed, so reading
// the whole project after one edit reads one file. The change time moves on every write and no tool
// sets it back (unlike the modification time, which `cp -p` or `touch -d` can); the inode catches a
// file replaced by another. Past `limit` characters kept, the cache starts over.
import fs from 'node:fs';
import path from 'node:path';

type Kept = { size: number; mtimeMs: number; ctimeMs: number; ino: number; text: string };

export function createTextCache(limit = 64 * 1024 * 1024) {
  const kept = new Map<string, Kept>();
  let size = 0;
  return {
    /** The text of `file` (relative to `root`, / separated), or undefined when it can't be read. */
    read(root: string, file: string): string | undefined {
      const full = path.join(root, ...file.split('/'));
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        kept.delete(file);
        return undefined;
      }
      const before = kept.get(file);
      if (before && before.size === stat.size && before.mtimeMs === stat.mtimeMs && before.ctimeMs === stat.ctimeMs && before.ino === stat.ino) return before.text;
      try {
        const text = fs.readFileSync(full, 'utf8');
        size += text.length - (before?.text.length || 0);
        if (size > limit) {
          kept.clear();
          size = text.length;
        }
        kept.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: stat.ino, text });
        return text;
      } catch {
        kept.delete(file);
        return undefined;
      }
    },
    /** How many files are kept (for tests). */
    get size() {
      return kept.size;
    },
  };
}
