// `yamori doctor`: what Yamori needs and what it found. Node (or the binary's Bun),
// node:sqlite and whether it keeps WAL, each
// provider CLI (found where, signed in), Yamori's own folders, and whether the project
// has a map. Reads only; never calls a model. Fails (exit 1) only when this Node can't
// run Yamori.
import fs from 'node:fs';
import os from 'node:os';
import * as z from 'zod/v4';
import { openYamori } from '../api.ts';
import { PROVIDER_IDS } from '../config/global-config.ts';
import { createNodeHost } from '../host/node-host.ts';
import { binaryPath, cacheDir, configFile, homeDir, logDir, VERSION } from '../paths.ts';
import { createRegistry } from '../provider/registry.ts';
import { available, dbPath } from '../stages/db.ts';
import { walCheck } from '../stages/sqlite.ts';
import { EXIT, type GlobalOptions, type Io } from './io.ts';
import { findRoot } from './project.ts';

export const MIN_NODE = [22, 13] as const;

const Check = z.object({ ok: z.boolean(), detail: z.string().optional() });
export const DoctorOutput = z.object({
  version: z.string(),
  ok: z.boolean(),
  node: Check.extend({ version: z.string() }),
  // The single-file binary runs on Bun, not Node.
  runtime: z.object({ name: z.enum(['node', 'bun']), version: z.string(), binary: z.string().optional() }),
  sqlite: Check.extend({ version: z.string().optional(), wal: z.boolean().optional() }),
  providers: z.array(
    z.object({
      id: z.enum(['claude', 'codex', 'cursor']),
      name: z.string(),
      found: z.boolean(),
      loggedIn: z.boolean(),
      path: z.string().optional(),
      pathSource: z.string().optional(),
      problem: z.string().optional(),
    }),
  ),
  paths: z.object({ home: z.string(), config: z.string(), cache: z.string(), logs: z.string() }),
  project: z.object({ root: z.string(), map: z.boolean(), parts: z.number().optional() }).optional(),
});
type Doctor = z.infer<typeof DoctorOutput>;

export function nodeOk(version: string = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

export async function doctorCommand(global: GlobalOptions, io: Io): Promise<number> {
  const node = { ok: nodeOk(), version: process.versions.node, detail: `needs ${MIN_NODE.join('.')} or newer` };
  const bun = process.versions.bun;
  const binary = binaryPath();
  const runtime = {
    name: bun ? ('bun' as const) : ('node' as const),
    version: bun ?? process.versions.node,
    ...(binary ? { binary } : {}),
  };
  // WAL is checked on a throwaway file: several processes share a store only in WAL.
  const wal = available() ? walCheck(os.tmpdir()) : undefined;
  const sqlite = wal
    ? { ok: true, version: wal.version, wal: wal.ok, ...(wal.ok ? {} : { detail: `no WAL: ${wal.detail}` }) }
    : { ok: false, detail: 'node:sqlite is missing; stages need Node 22.13 or newer.' };
  const registry = createRegistry();
  const providers = await Promise.all(
    PROVIDER_IDS.map(async (id) => {
      const provider = registry.get(id);
      const status = await provider.status({ fresh: true }).catch((error: Error) => ({
        found: false,
        loggedIn: false,
        problem: String(error?.message || error).split('\n')[0],
      }));
      return { id, name: provider.displayName, ...status };
    }),
  );
  const report: Doctor = {
    version: VERSION,
    ok: node.ok && sqlite.ok,
    node,
    runtime,
    sqlite,
    providers,
    paths: { home: homeDir(), config: configFile(), cache: cacheDir(), logs: logDir() },
  };
  try {
    const root = await findRoot(global.root);
    // A project without a stage store stays untouched: nothing is created to check it.
    if (sqlite.ok && fs.existsSync(dbPath(root))) {
      const yamori = await openYamori({ root, source: 'cli', host: createNodeHost() });
      try {
        const parts = yamori.stages.workflows().length;
        report.project = { root, map: parts > 0, parts };
      } finally {
        await yamori.close();
      }
    } else report.project = { root, map: false };
  } catch {
    /* No project here: the rest of the report still helps. */
  }
  if (io.json) io.value(DoctorOutput, report);
  else print(io, report);
  return report.ok ? EXIT.ok : EXIT.error;
}

function print(io: Io, report: Doctor): void {
  const mark = (ok: boolean, warn = false) => (ok ? '✓' : warn ? '!' : '✗');
  io.out(io.bold(`Yamori ${report.version}`));
  if (report.runtime.binary)
    io.out(`${mark(true)} Single-file binary (Bun ${report.runtime.version}) at ${report.runtime.binary}`);
  else io.out(`${mark(report.node.ok)} Node ${report.node.version}${report.node.ok ? '' : ` (${report.node.detail})`}`);
  const sqliteVersion = report.sqlite.version ? ` (SQLite ${report.sqlite.version})` : '';
  io.out(`${mark(report.sqlite.ok)} node:sqlite${report.sqlite.ok ? sqliteVersion : ` (${report.sqlite.detail})`}`);
  if (report.sqlite.ok && !report.sqlite.wal) io.out(`${mark(false, true)} SQLite WAL: ${report.sqlite.detail}`);
  for (const item of report.providers) {
    const where = item.path ? ` at ${item.path}${item.pathSource ? ` (${item.pathSource})` : ''}` : '';
    const state = !item.found ? 'not found' : item.loggedIn ? 'signed in' : item.problem || 'not signed in';
    io.out(`${mark(item.found && item.loggedIn, true)} ${item.name}: ${state}${where}`);
  }
  if (!report.providers.some((item) => item.found && item.loggedIn))
    io.out('  Install and sign in to Claude Code, Codex or Cursor to generate pseudocode and maps.');
  io.out(`  home ${report.paths.home}`);
  io.out(`  config ${report.paths.config}`);
  io.out(`  cache ${report.paths.cache}`);
  if (report.project)
    io.out(
      `${mark(report.project.map, true)} ${report.project.root}: ${
        report.project.map ? `${report.project.parts} mapped part(s)` : 'no stage map yet (yamori stages generate)'
      }`,
    );
}
