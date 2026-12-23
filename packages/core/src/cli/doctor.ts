// `yamori doctor`: what Yamori needs and what it found. Node (or the binary's Bun),
// node:sqlite and whether it keeps WAL, each
// provider CLI (found where, signed in), Yamori's own folders, and whether the project
// has a map. Reads only; never calls a model. Fails (exit 1) only when this Node can't
// run Yamori.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { type Row, tilde } from './style.ts';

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
      id: z.enum(['claude', 'codex', 'cursor', 'grok', 'antigravity']),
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

// Where a provider CLI was found, in words.
const FOUND_BY: Record<string, string> = {
  env: 'from YAMORI_*_PATH',
  'user-config': 'from your config',
  'editor-setting': 'from VS Code settings',
};

function print(io: Io, report: Doctor): void {
  const s = io.style;
  const sections: [string, Row[]][] = [];
  const runtime: Row[] = [];
  if (report.runtime.binary)
    runtime.push([
      'Yamori',
      `single-file binary on Bun ${report.runtime.version} · ${tilde(report.runtime.binary)}`,
      'ok',
    ]);
  else
    runtime.push([
      'Node',
      report.node.ok ? report.node.version : `${report.node.version}, ${report.node.detail}`,
      report.node.ok ? 'ok' : 'fail',
    ]);
  if (!report.sqlite.ok) runtime.push(['SQLite', report.sqlite.detail ?? 'missing', 'fail']);
  else if (report.sqlite.wal) runtime.push(['SQLite', `${report.sqlite.version ?? ''}, WAL`.replace(/^, /, ''), 'ok']);
  else runtime.push(['SQLite', `${report.sqlite.version ?? ''} · ${report.sqlite.detail ?? 'no WAL'}`, 'warn']);
  sections.push(['Runtime', runtime]);

  // An AI CLI you don't have is not a problem; one you have but are signed out of is.
  const providers: Row[] = report.providers.map((item) => {
    if (!item.found) return [item.name, 'not installed', 'none'];
    const where = item.path
      ? ` · ${tilde(item.path)}${item.pathSource && FOUND_BY[item.pathSource] ? ` (${FOUND_BY[item.pathSource]})` : ''}`
      : '';
    return item.loggedIn
      ? [item.name, `signed in${where}`, 'ok']
      : [
          item.name,
          `${(item.problem || 'not signed in').replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}${where}`,
          'warn',
        ];
  });
  sections.push(['AI CLIs', providers]);

  if (report.project) {
    const name = path.basename(report.project.root);
    const parts = report.project.parts ?? 0;
    sections.push([
      'Project',
      [
        report.project.map
          ? [name, `${parts} ${parts === 1 ? 'part' : 'parts'} mapped`, 'ok']
          : [name, 'no map yet', 'warn'],
      ],
    ]);
  }
  sections.push([
    'Paths',
    [
      ...(report.project ? [['Project', tilde(report.project.root)] as Row] : []),
      ['Home', tilde(report.paths.home)],
      ['Config', tilde(report.paths.config)],
      ['Cache', tilde(report.paths.cache)],
      ['Logs', tilde(report.paths.logs)],
    ],
  ]);

  const labelWidth = Math.max(...sections.flatMap(([, rows]) => rows.map((row) => row[0].length)));
  const out = [`${s.title('Yamori')} ${s.dim(`${report.version} · doctor`)}`];
  for (const [heading, rows] of sections) out.push('', s.heading(heading), s.rows(rows, { labelWidth, marked: true }));

  const all = sections.flatMap(([, rows]) => rows);
  const fails = all.filter((row) => row[2] === 'fail').length;
  const warns = all.filter((row) => row[2] === 'warn').length;
  const signedIn = report.providers.some((item) => item.found && item.loggedIn);
  out.push('');
  if (fails) out.push(`${s.mark('fail')} ${s.bold('Yamori cannot run here.')} ${s.dim('Fix the ✗ lines above.')}`);
  else if (warns)
    out.push(
      `${s.mark('warn')} ${s.bold('Ready')}${s.dim(`, with ${warns} ${warns === 1 ? 'warning' : 'warnings'}.`)}`,
    );
  else out.push(`${s.mark('ok')} ${s.bold('All good.')}`);
  if (!signedIn)
    out.push(
      s.dim(
        s.wrap(
          'Install and sign in to Claude Code, Codex, Cursor, Grok or Antigravity to write pseudocode and maps.',
          2,
          2,
        ),
      ),
    );
  if (report.project && !report.project.map)
    out.push(s.dim(`  Map a part with ${s.code('yamori stages generate --entry <file>')}.`));
  io.out(out.join('\n'));
}
