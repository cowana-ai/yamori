// When the local agent may run (local agent spec §4): only on AC power and when the
// machine is not busy. Busy is any of: CPU over 60% across a 5 s sample, the 1-minute
// load over 0.6 × cores, or less free memory than the model needs (at least the 4 GB
// cap). A closed gate defers work; it never drops it. Values are deliberately
// conservative: a wrong "busy" costs a delay, a wrong "free" costs the user's machine.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type GateReason = 'battery' | 'cpu' | 'load' | 'memory';
export interface GateResult {
  ok: boolean;
  reason?: GateReason;
  detail?: string;
}
export interface GateProbe {
  platform: NodeJS.Platform;
  // Whether the machine runs on AC power; undefined when it cannot tell (desktops).
  onAC(): Promise<boolean | undefined>;
  // Share of CPU in use across all cores over sampleMs, 0..1.
  cpu(sampleMs: number): Promise<number>;
  loadavg(): number[];
  cores(): number;
  freemem(): number | Promise<number>;
  // Darwin kernel memory pressure (1 normal, 2 warning, 4 critical).
  memoryPressure?(): Promise<number>;
}
export interface GateOptions {
  cpuLimit?: number;
  cpuSampleMs?: number;
  loadFactor?: number;
  memoryCap?: number;
  // Memory the model needs loaded; the gate wants the larger of this and memoryCap free.
  modelMemory?: number;
}

const GB = 1e9;
const run = (file: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(file, args, { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout))),
  );

// AC power: pmset on macOS, /sys/class/power_supply on Linux, Win32_Battery on Windows.
export async function onACPower(platform: NodeJS.Platform = process.platform): Promise<boolean | undefined> {
  if (platform === 'darwin') {
    const text = await run('/usr/bin/pmset', ['-g', 'batt']);
    if (/AC Power/.test(text)) return true;
    if (/Battery Power/.test(text)) return false;
    return undefined;
  }
  if (platform === 'linux') {
    const base = '/sys/class/power_supply';
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(base);
    } catch {
      return undefined;
    }
    let battery = false;
    for (const name of entries) {
      const read = (file: string) => {
        try {
          return fs.readFileSync(path.join(base, name, file), 'utf8').trim();
        } catch {
          return '';
        }
      };
      const type = read('type');
      if (type === 'Mains' && read('online') === '1') return true;
      if (type === 'Battery') {
        battery = true;
        if (read('status') === 'Discharging') return false;
      }
    }
    return battery ? true : undefined;
  }
  if (platform === 'win32') {
    const text = await run('powershell.exe', [
      '-NoProfile',
      '-Command',
      '(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus',
    ]);
    const status = Number(text.trim());
    // 1 is "discharging"; no battery at all is a desktop on mains.
    return text.trim() === '' ? undefined : status !== 1;
  }
  return undefined;
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

// Memory macOS could give a new process. os.freemem() counts only pages nobody touched, so
// inactive, purgeable and speculative pages (vm_stat) count as free too. macOS also makes room
// by compressing memory and dropping cached files, which that count leaves out: on a 16 GB Mac
// in normal use it rarely reaches 5 GB. The kernel's own share of available memory
// (kern.memorystatus_level, what `memory_pressure` prints as free) counts them, and it is used
// only while the kernel says pressure is normal; under warning or critical the page count stands.
export function darwinAvailable(input: {
  vmStat: string;
  level?: number;
  pressure?: number;
  total: number;
  freemem: number;
}): number {
  const { vmStat, level, pressure, total, freemem } = input;
  const size = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]) || 16384;
  const pages = (name: string) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(vmStat)?.[1]) || 0;
  const counted = (pages('free') + pages('inactive') + pages('purgeable') + pages('speculative')) * size;
  const strict = counted > 0 ? counted : freemem;
  const kernel = pressure === 1 && level !== undefined && level > 0 && level <= 100 ? (level / 100) * total : 0;
  return Math.max(strict, kernel);
}

export async function availableMemory(
  platform: NodeJS.Platform = process.platform,
  read: (file: string, args: string[]) => Promise<string> = run,
): Promise<number> {
  if (platform !== 'darwin') return os.freemem();
  const [vmStat, kernel] = await Promise.all([
    read('/usr/bin/vm_stat', []),
    // One line each; a name the system lacks fails the call and leaves the page count.
    read('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level']),
  ]);
  const [level, pressure] = kernel.trim().split(/\s+/).map(Number);
  return darwinAvailable({ vmStat, level, pressure, total: os.totalmem(), freemem: os.freemem() });
}

export const systemProbe: GateProbe = {
  platform: process.platform,
  onAC: () => onACPower(process.platform),
  cpu: (sampleMs) =>
    new Promise((resolve) => {
      const start = cpuTimes();
      setTimeout(() => {
        const end = cpuTimes();
        const total = end.total - start.total;
        resolve(total > 0 ? 1 - (end.idle - start.idle) / total : 0);
      }, sampleMs).unref?.();
    }),
  loadavg: () => os.loadavg(),
  cores: () => Math.max(1, os.availableParallelism?.() ?? os.cpus().length),
  freemem: () => availableMemory(process.platform),
  memoryPressure: async () => Number(await run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])),
};

// One check, cheapest first. Unknown power counts as AC (desktops have no battery).
export async function checkGates(probe: GateProbe = systemProbe, options: GateOptions = {}): Promise<GateResult> {
  const { cpuLimit = 0.6, cpuSampleMs = 5000, loadFactor = 0.6, memoryCap = 4 * GB, modelMemory = 0 } = options;
  if ((await probe.onAC()) === false) return { ok: false, reason: 'battery', detail: 'on battery' };
  const need = Math.max(memoryCap, modelMemory);
  const free = await probe.freemem();
  if (free < need)
    return {
      ok: false,
      reason: 'memory',
      detail: `${(free / GB).toFixed(1)} GB free, needs ${(need / GB).toFixed(1)} GB`,
    };
  if (probe.platform !== 'win32') {
    const load = probe.loadavg()[0] ?? 0;
    if (load > loadFactor * probe.cores()) return { ok: false, reason: 'load', detail: `load ${load.toFixed(2)}` };
  }
  const cpu = await probe.cpu(cpuSampleMs);
  if (cpu > cpuLimit) return { ok: false, reason: 'cpu', detail: `CPU ${Math.round(cpu * 100)}%` };
  return { ok: true };
}
