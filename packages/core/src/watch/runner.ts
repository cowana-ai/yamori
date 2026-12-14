// The local agent for one project, in whichever host shows the map: the editor's extension,
// or the browser map (`yamori serve`, or an agent session's map host). It works while it is
// enabled, the folder is trusted and mapped, someone is looking at the map (viewers.ts), and
// this host holds the project's lease (lease.ts); otherwise it waits and looks again, so a
// host takes over when another stops. On each start it catches up on what changed while
// none ran (Watcher.catchUp).
import fs from 'node:fs';
import { dbPath } from '../stages/db.ts';
import { sqliteDriver } from '../stages/sqlite.ts';
import { type Holder, type Lease, mayHold, newLease } from './lease.ts';
import type { WatchSettings } from './service.ts';
import { Watcher, type WatcherOptions } from './watcher.ts';

// How often a waiting host looks again.
const LOOK_MS = 30_000;

export interface RunnerOptions extends Omit<WatcherOptions, 'settings' | 'lease' | 'onLeaseLost'> {
  holder: Holder;
  // Read on each look: a setting turned off stops the agent.
  settings: () => WatchSettings;
  // Restricted Mode (VS Code) or a host that cannot trust the folder: no local agent.
  trusted?: () => boolean;
  // Whether the project has a map to keep current (default: its .yamori/yamori.db).
  mapped?: () => boolean;
  // Whether someone is looking at the map here (Viewers.viewed); without it, always.
  viewed?: () => boolean;
  // Started (true) or stopped (false) here.
  onRunning?: (running: boolean) => void;
  lookMs?: number;
  Watcher?: new (options: WatcherOptions) => Watcher;
}

// Whether another host holds this project's lease, read without taking it.
function heldElsewhere(root: string, lease: Lease): boolean {
  const file = dbPath(root);
  const sqlite = sqliteDriver();
  if (!sqlite || !fs.existsSync(file)) return false;
  let db: InstanceType<typeof sqlite.DatabaseSync> | undefined;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    const row = db.prepare("SELECT value FROM watch_state WHERE key = 'watcher'").get() as
      | { value: string }
      | undefined;
    return !mayHold(row ? JSON.parse(row.value) : undefined, lease);
  } catch {
    // No watch_state yet: no local agent ever ran here.
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      /* Closing anyway. */
    }
  }
}

export class LocalAgentRunner {
  readonly root: string;
  readonly lease: Lease;
  private options: RunnerOptions;
  private watcher: Watcher | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;

  constructor(options: RunnerOptions) {
    this.options = options;
    this.root = options.root;
    this.lease = newLease(options.holder);
  }

  // The working watcher, when this host holds the project.
  current(): Watcher | undefined {
    return this.watcher;
  }

  start(): this {
    this.look();
    this.timer = setInterval(() => this.look(), this.options.lookMs ?? LOOK_MS);
    this.timer.unref?.();
    return this;
  }

  // Starts or stops the agent for what is true now.
  look(): void {
    if (this.stopped) return;
    const settings = this.options.settings();
    const mapped = this.options.mapped ?? (() => fs.existsSync(dbPath(this.root)));
    const wanted =
      settings.enabled &&
      this.options.trusted?.() !== false &&
      this.options.viewed?.() !== false &&
      sqliteDriver() !== undefined &&
      mapped();
    if (!wanted) {
      this.end();
      return;
    }
    if (this.watcher || heldElsewhere(this.root, this.lease)) return;
    const {
      holder: _holder,
      settings: _settings,
      trusted: _trusted,
      mapped: _mapped,
      viewed: _viewed,
      onRunning: _onRunning,
      lookMs: _lookMs,
      Watcher: Made = Watcher,
      ...rest
    } = this.options;
    let watcher: Watcher;
    try {
      watcher = new Made({
        ...rest,
        settings,
        lease: this.lease,
        onLeaseLost: () => {
          if (this.watcher !== watcher) return;
          this.watcher = undefined;
          this.options.onRunning?.(false);
        },
      });
    } catch (error) {
      this.options.log?.(`local agent: could not start (${(error as Error).message})`);
      return;
    }
    const started = watcher.start(this.options.watch === false ? { watch: false } : {});
    // Another host took the project between the look and the start: wait for it.
    if (watcher.holdsLease === false) {
      watcher.stop();
      return;
    }
    this.watcher = watcher;
    void started?.catch((error: Error) => this.options.log?.(`local agent: ${error.message}`));
    this.options.onRunning?.(true);
  }

  updateSettings(settings: WatchSettings): void {
    this.watcher?.updateSettings(settings);
    this.look();
  }

  private end(): void {
    if (!this.watcher) return;
    const watcher = this.watcher;
    this.watcher = undefined;
    watcher.stop();
    this.options.onRunning?.(false);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.end();
  }
}
