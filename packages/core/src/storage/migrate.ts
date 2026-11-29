// The pseudocode cache moved from the editor's own storage to ~/.yamori/cache so the
// CLI, the MCP server and every editor share it. On first start the editor copies
// (never moves) its old cache there once and leaves a marker; whichever editor
// starts first migrates, and the others find the new cache filled.
import fs from 'node:fs/promises';
import path from 'node:path';
import { cacheDir } from '../paths.ts';

export const MIGRATED_FILE = 'migrated-from.json';

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  );
const isEmpty = async (dir: string) => {
  try {
    return (await fs.readdir(dir)).length === 0;
  } catch {
    return true;
  }
};

export type MigrationResult =
  | { migrated: true; from: string }
  | { migrated: false; reason: 'done' | 'nothing' | 'filled' };

export async function migrateCache(from: string, to: string = cacheDir()): Promise<MigrationResult> {
  if (path.resolve(from) === path.resolve(to)) return { migrated: false, reason: 'nothing' };
  if (await exists(path.join(to, MIGRATED_FILE))) return { migrated: false, reason: 'done' };
  if (await isEmpty(from)) return { migrated: false, reason: 'nothing' };
  if (!(await isEmpty(to))) return { migrated: false, reason: 'filled' };
  await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  // Copy beside the target, then rename: another editor starting now sees all or nothing.
  const staging = `${to}.migrating-${process.pid}-${Date.now()}`;
  try {
    await fs.cp(from, staging, { recursive: true });
    await fs.writeFile(
      path.join(staging, MIGRATED_FILE),
      `${JSON.stringify({ from, at: new Date().toISOString() })}\n`,
    );
    // Only an empty folder is replaced; one another process filled makes the rename fail.
    await fs.rmdir(to).catch(() => {});
    await fs.rename(staging, to);
    return { migrated: true, from };
  } catch {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    return (await exists(path.join(to, MIGRATED_FILE)))
      ? { migrated: false, reason: 'done' }
      : { migrated: false, reason: 'filled' };
  }
}

// "Clear cached explanations": everything in the shared cache except the migration
// marker, so an old editor cache is never copied back in.
export async function clearCache(dir: string = cacheDir()): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((name) => name !== MIGRATED_FILE)
      .map((name) => fs.rm(path.join(dir, name), { recursive: true, force: true })),
  );
}
