// A watcher on node:fs.watch, as the stage map has always used: events arrive per
// change, or gathered for debounceMs. Throws like fs.watch when the folder is
// missing, so callers keep their own fallback.
import fs from 'node:fs';
import path from 'node:path';
import type { WatcherFactory } from './types.ts';

export const NOTHING = /$^/;

export const fsWatcher: WatcherFactory = {
  watch(dir, { ignore, debounceMs = 0, recursive = false }, onChange) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const handle = fs.watch(dir, { recursive }, (_event, name) => {
      const file = name ? path.join(dir, String(name)) : undefined;
      if (file && ignore.test(file)) return;
      if (!debounceMs) {
        onChange(file ? [file] : []);
        return;
      }
      if (file) pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const paths = [...pending];
        pending.clear();
        onChange(paths);
      }, debounceMs);
    });
    return {
      dispose() {
        clearTimeout(timer);
        handle.close();
      },
    };
  },
};
