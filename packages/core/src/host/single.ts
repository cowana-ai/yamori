// One Yamori map host per project folder. A running host records itself (pid, port, folder)
// under Yamori's home, ~/.yamori/hosts/; a second start for the same folder finds it, checks
// it is alive and answers as that folder's host (GET /whoami), and opens that one instead.
// A record whose process is gone, or whose port answers for something else, does not count.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface HostRecord {
  pid: number;
  port: number;
  url: string;
  root: string;
  startedAt: number;
}
interface Options {
  home?: string;
  // How long a host may take to answer (ms).
  timeout?: number;
}

const homeOf = (options: Options) => options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
/** Where a folder's running host is recorded. */
export function hostFile(root: string, options: Options = {}): string {
  const key = crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
  return path.join(homeOf(options), 'hosts', `${path.basename(root)}-${key}.json`);
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Alive, but not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** What is recorded for this folder, whether or not it still runs. */
export function recordedHost(root: string, options: Options = {}): HostRecord | undefined {
  try {
    const record = JSON.parse(fs.readFileSync(hostFile(root, options), 'utf8')) as HostRecord;
    return record?.root === root ? record : undefined;
  } catch {
    return undefined;
  }
}

/** The folder's map address when its recorded host is alive (no request: for answers that
 * must stay quick, such as an agent's list_stages). */
export function mapAddress(root: string, options: Options = {}): string | undefined {
  const record = recordedHost(root, options);
  return record && alive(record.pid) ? record.url : undefined;
}

/** The host already open for this folder, if one is running and answers for it. */
export async function runningHost(root: string, options: Options = {}): Promise<HostRecord | undefined> {
  let record: HostRecord | undefined;
  try {
    record = JSON.parse(fs.readFileSync(hostFile(root, options), 'utf8'));
  } catch {
    return undefined;
  }
  if (!record || record.root !== root || record.pid === process.pid || !alive(record.pid)) return undefined;
  try {
    const response = await fetch(new URL('whoami', record.url), {
      signal: AbortSignal.timeout(options.timeout ?? 1500),
    });
    const who = (await response.json()) as { root?: string; pid?: number };
    return who.root === root && who.pid === record.pid ? record : undefined;
  } catch {
    return undefined;
  }
}

/** This process is the folder's host now. */
export function claimHost(record: HostRecord, options: Options = {}): void {
  const file = hostFile(record.root, options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
}

/** On exit: the record goes, if it is still this process's. */
export function releaseHost(root: string, options: Options = {}): void {
  const file = hostFile(root, options);
  try {
    if (JSON.parse(fs.readFileSync(file, 'utf8'))?.pid === process.pid) fs.rmSync(file, { force: true });
  } catch {
    /* Nothing recorded. */
  }
}
