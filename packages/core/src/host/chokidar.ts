import { watch } from 'chokidar';
import type { WatcherFactory } from './types.ts';

// The Node host's watcher (the CLI and the MCP server): chokidar over a whole
// project, skipping ignored folders, changes gathered for debounceMs (300 by default).
export const chokidarWatcher: WatcherFactory = {
  watch(dir, { ignore, debounceMs = 300 }, onChange) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const watcher = watch(dir, { ignored: (file: string) => ignore.test(file), ignoreInitial: true, persistent: true });
    const changed = (file: string) => {
      pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const paths = [...pending];
        pending.clear();
        onChange(paths);
      }, debounceMs);
    };
    watcher
      .on('add', changed)
      .on('change', changed)
      .on('unlink', changed)
      .on('error', () => {});
    return {
      dispose() {
        clearTimeout(timer);
        void watcher.close();
      },
    };
  },
};
