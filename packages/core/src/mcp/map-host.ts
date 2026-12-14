// An agent's Yamori session keeps the project's map available in the browser, so the person
// can look whenever they like without starting anything: if no Yamori serves the folder's map
// yet, this session starts one (the browser map, `yamori serve`'s page) in its lazy mode. It
// takes the address at once and reads the project only on the first visit; Yamori's local
// agent works there only while someone looks (watch/viewers.ts). The host stops with this
// session; another session, `yamori serve` or `yamori open` takes over the address after it.
// Only for a mapped project (an agent may run in any folder), and for now only from Yamori's
// source checkout, as `yamori serve`.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logDir, mapHostScript } from '../paths.ts';
import { dbPath } from '../stages/db.ts';

// How often a session looks whether the folder still has a map host.
const LOOK_MS = 30_000;

export interface MapHostOptions {
  root: string;
  log?: (message: string) => void;
  lookMs?: number;
  // For tests: where the host's own lines go (default: ~/.yamori/logs/map-host.log).
  logFile?: string;
}

export function keepMapAvailable(options: MapHostOptions): { stop(): void } {
  const script = mapHostScript();
  if (!script) return { stop: () => {} };
  let child: ChildProcess | undefined;
  let stopped = false;
  const look = async () => {
    if (stopped || child) return;
    if (!fs.existsSync(dbPath(options.root))) return;
    const { runningHost } = await import('../host/single.ts');
    if (stopped || child || (await runningHost(options.root))) return;
    const file = options.logFile ?? path.join(logDir(), 'map-host.log');
    let out: number | 'ignore' = 'ignore';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      out = fs.openSync(file, 'a');
    } catch {
      /* No log: the host still runs. */
    }
    const strip = (process.features as { typescript?: unknown }).typescript ? [] : ['--experimental-strip-types'];
    // Its stdout never reaches this session's: that is the MCP channel.
    const started = spawn(process.execPath, [...strip, script, options.root, '--lazy'], {
      stdio: ['ignore', out, out, 'ipc'],
      env: { ...process.env, NO_COLOR: '1' },
      windowsHide: true,
    });
    if (typeof out === 'number') fs.closeSync(out);
    child = started;
    options.log?.(`map host for ${path.basename(options.root)} started (pid ${started.pid})`);
    started.on('error', () => {
      if (child === started) child = undefined;
    });
    started.on('exit', () => {
      if (child === started) child = undefined;
    });
  };
  const timer = setInterval(() => void look().catch(() => undefined), options.lookMs ?? LOOK_MS);
  timer.unref?.();
  void look().catch(() => undefined);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    child?.kill();
    child = undefined;
  };
  process.once('exit', stop);
  return { stop };
}
