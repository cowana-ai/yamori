// What the wiring works out from one file's text alone (its code facts, its file reads and writes,
// its decisions, calls and flows), kept on disk by the text's hash so a map opened again, or a
// branch switched back, reads it instead of parsing the file again. One small file per text, in a
// folder named for the version that wrote it: anything another version wrote is never read. A
// text seen again only updates its file's time; files no text has used for a while are removed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';

// How long a kept file may go unused before a prune removes it.
const UNUSED_MS = 14 * 24 * 60 * 60 * 1000;

export type FileShards = {
  /** What was kept for a text by its hash, read as the file's extension says (parser, language). */
  get(hash: string, file: string): Record<string, unknown> | undefined;
  /** Keeps it for that text, on disk in the background. */
  put(hash: string, file: string, value: Record<string, unknown>): void;
  /** Waits for what put is still writing. */
  flush(): Promise<void>;
  /** Removes kept files no text has used in UNUSED_MS (or `olderThan`). */
  prune(olderThan?: number): Promise<number>;
};

export function fileShards(dir: string, version: string): FileShards {
  const home = path.join(dir, 'wiring-files', version.replace(/[^\w.-]/g, '_'));
  const pending = new Set<Promise<void>>();
  // The kept file for a text: its hash (made safe for a file name) with the file's extension, since
  // the parser and the language follow the extension.
  const where = (hash: string, file: string) => {
    const name = hash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const ext = path.extname(file).toLowerCase().replace(/[^a-z0-9]/g, '') || 'none';
    return path.join(home, name.slice(0, 2), `${name.slice(2)}.${ext}.bin`);
  };
  return {
    get(hash, file) {
      const at = where(hash, file);
      try {
        const value = v8.deserialize(fs.readFileSync(at)) as Record<string, unknown>;
        // Used again: kept from the next prune.
        const now = new Date();
        fs.utimes(at, now, now, () => {});
        return value && typeof value === 'object' ? value : undefined;
      } catch {
        return undefined;
      }
    },
    put(hash, file, value) {
      const at = where(hash, file);
      let data: Buffer;
      try {
        data = v8.serialize(value);
      } catch {
        return;
      }
      const work = (async () => {
        try {
          await fs.promises.mkdir(path.dirname(at), { recursive: true });
          // Written beside it, then moved in place: a reader never sees half a file.
          const temp = `${at}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
          await fs.promises.writeFile(temp, data);
          await fs.promises.rename(temp, at);
        } catch {
          // A cache: the next read works it out again.
        }
      })();
      pending.add(work);
      void work.finally(() => pending.delete(work));
    },
    async flush() {
      await Promise.all([...pending]);
    },
    async prune(olderThan = UNUSED_MS) {
      let removed = 0;
      const cutoff = Date.now() - olderThan;
      const base = path.join(dir, 'wiring-files');
      let versions: string[] = [];
      try {
        versions = await fs.promises.readdir(base);
      } catch {
        return 0;
      }
      for (const name of versions) {
        const folder = path.join(base, name);
        // Another version's folder: removed whole, nothing reads it.
        if (path.join(base, name) !== home) {
          await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {});
          removed++;
          continue;
        }
        for (const shard of await fs.promises.readdir(folder).catch(() => [] as string[])) {
          for (const kept of await fs.promises.readdir(path.join(folder, shard)).catch(() => [] as string[])) {
            const file = path.join(folder, shard, kept);
            const stat = await fs.promises.stat(file).catch(() => undefined);
            if (stat && stat.mtimeMs < cutoff) {
              await fs.promises.rm(file, { force: true }).catch(() => {});
              removed++;
            }
          }
        }
      }
      return removed;
    },
  };
}

// What wrote the kept files: the code that works out what a file holds. Its source files are
// hashed (the one bundle file, in a build), so a change to that code never reads what older code
// kept, even before its version number moves.
let stamp: string | undefined;
export function codeStamp(): string {
  if (stamp) return stamp;
  const hash = crypto.createHash('sha1');
  let read = 0;
  try {
    // An ES module's own address; in a CommonJS bundle (the VS Code extension) the bundle's file.
    const here = import.meta.url || (typeof __filename === 'string' ? pathToFileURL(__filename).href : '');
    const near = ['wiring.ts', 'logic.ts', 'flows.ts', 'datafiles.ts', 'wiring-rules.ts'].map((name) => fileURLToPath(new URL(`./${name}`, here)));
    for (const file of [...near, fileURLToPath(here)]) {
      try {
        hash.update(fs.readFileSync(file));
        read++;
      } catch {
        // Not beside it: a build holds them all in its own file.
      }
    }
  } catch {
    // No file to read (a single-file binary): the version alone says what wrote them.
  }
  stamp = read ? hash.digest('hex').slice(0, 12) : 'none';
  return stamp;
}
