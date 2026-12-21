// biome-ignore-all lint/suspicious/noExplicitAny: graph and map rows are untyped until C12.
// The map follows an agent's edits as they happen, with the editor open or not. The edit
// hooks (`yamori hook` after Claude Code's Edit/Write and Codex's apply_patch) put the
// files on a small queue in the project's .yamori folder and start one worker if none is
// running; the worker re-reads only those files, marks the stages whose steps' code
// changed (as a save does), follows moves, adds functions a step newly calls, and clears
// changes that were only comments or names. No model, no tokens, nothing the agent waits on.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { binaryPath, cacheDir } from '../paths.ts';
import graphModule from '../project/graph.cjs';
import { PROJECT_DIR } from '../shared/constants.ts';
import { closeStageDb, dbPath, isOpen, openStageDb } from './db.ts';
import { codeOf, fileChanged } from './generate.ts';
import { reconcileMap, triageStale } from './reconcile.ts';

const { includeSourceFiles, Indexer, locateProject, sourceView, storeDirFor, updateStoreFile } = graphModule as any;

const QUEUE = 'marks.pending';
const LOCK = 'marks.lock';
// A worker that died leaves its lock; one older than this is taken over.
const STALE_LOCK_MS = 60_000;

const dirOf = (root: string) => path.join(root, PROJECT_DIR);

// The AI calls in the wiring the map saved (file#symbol); none without one.
function savedAiCalls(db: any): Set<string> {
  try {
    const ai = JSON.parse(db.meta('wiring') || 'null')?.ai;
    return new Set(Array.isArray(ai) ? ai.flatMap((site: any) => (site?.site?.symbol ? [`${site.site.file}#${site.site.symbol}`] : [])) : []);
  } catch {
    return new Set();
  }
}

// Queue files for the map (relative to root). Returns whether a worker was started.
export function queueMarks(root: string, files: string[]): boolean {
  const dir = dirOf(root);
  if (!files.length || !fs.existsSync(dbPath(root))) return false;
  fs.appendFileSync(path.join(dir, QUEUE), `${files.join('\n')}\n`);
  const lock = path.join(dir, LOCK);
  const held = fs.statSync(lock, { throwIfNoEntry: false });
  if (held && Date.now() - held.mtimeMs < STALE_LOCK_MS) return false;
  const binary = binaryPath();
  const [command, args] = binary
    ? [binary, ['hook', '--mark', root]]
    : [process.execPath, [process.argv[1] as string, 'hook', '--mark', root]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  child.unref();
  return true;
}

// The worker: takes the queue until it is empty, then lets go of the lock.
export async function runMarks(root: string): Promise<{ files: number; marked: number; added: number; cleared: number }> {
  const dir = dirOf(root);
  const lock = path.join(dir, LOCK);
  const totals = { files: 0, marked: 0, added: 0, cleared: 0 };
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch {
    const held = fs.statSync(lock, { throwIfNoEntry: false });
    if (held && Date.now() - held.mtimeMs < STALE_LOCK_MS) return totals;
    fs.writeFileSync(lock, String(process.pid));
  }
  try {
    for (let round = 0; round < 50; round++) {
      const queue = path.join(dir, QUEUE);
      const taken = `${queue}.${process.pid}`;
      try {
        fs.renameSync(queue, taken);
      } catch {
        break; // empty
      }
      const files = [...new Set(fs.readFileSync(taken, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean))];
      fs.rmSync(taken, { force: true });
      fs.utimesSync(lock, new Date(), new Date());
      const done = await markFiles(root, files);
      totals.files += files.length;
      totals.marked += done.marked;
      totals.added += done.added;
      totals.cleared += done.cleared;
    }
  } finally {
    fs.rmSync(lock, { force: true });
  }
  return totals;
}

const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

// One batch of changed files: the map's graph re-reads them, then the stage map hears.
export async function markFiles(root: string, files: string[]): Promise<{ marked: number; added: number; cleared: number }> {
  const result = { marked: 0, added: 0, cleared: 0 };
  if (!fs.existsSync(dbPath(root))) return result;
  const cache = cacheDir();
  const located = await locateProject(root, cache);
  const store = located.root === root ? located.dir : await storeDirFor(cache, root);
  const stored = readJson(path.join(store, 'graph.json'));
  // No graph yet: the editor (or `yamori stages`) builds it, and marks then.
  if (!stored?.files) return result;
  const graph = await includeSourceFiles(root, stored, files, new Indexer());
  if (graph !== stored) await updateStoreFile(store, 'graph', () => graph).catch(() => undefined);
  const readText = (file: string) => {
    try {
      return sourceView(file, fs.readFileSync(path.join(root, ...file.split('/')), 'utf8')).text as string;
    } catch {
      return undefined;
    }
  };
  // A process that already has the map open (an MCP server, a test) keeps its handle.
  const owned = !isOpen(dbPath(root));
  const db = openStageDb(dbPath(root), { source: 'cli' });
  try {
    const before = new Set(db.workflows().flatMap((workflow: any) => db.staleStages(workflow.id).map((stage: any) => `${workflow.id}/${stage.id}`)));
    for (const file of files) {
      const record = graph.files[file];
      fileChanged(db, file, record?.hash || 'removed', codeOf(record, record ? readText(file) : undefined));
    }
    const atBase = new Map<string, Promise<string | undefined>>();
    const reconciled = await reconcileMap({
      db,
      graph,
      explanations: readJson(path.join(store, 'explanations.json')) || {},
      readText,
      exists: (file) => fs.existsSync(path.join(root, ...file.split('/'))),
      files: new Set(files),
      // The AI calls the map last worked out: one a box newly reaches gets a box too.
      aiCalls: savedAiCalls(db),
      existedAtBase: async (workflowId, file, symbol) => {
        const base = db.workflow(workflowId)?.base_sha;
        if (!base) return true;
        const key = `${base}:${file}`;
        if (!atBase.has(key)) atBase.set(key, gitShow(root, base, file));
        const text = await atBase.get(key);
        return text !== undefined && new RegExp(`(?:def|function|class|func)\\s+${symbol.replace(/[$]/g, '\\$')}\\b`).test(text);
      },
    });
    const triaged = triageStale({ db, graph, readText });
    const after = db.workflows().flatMap((workflow: any) => db.staleStages(workflow.id).map((stage: any) => `${workflow.id}/${stage.id}`));
    result.marked = after.filter((key: string) => !before.has(key)).length;
    result.added = reconciled.added.length;
    result.cleared = triaged.cleared.length;
    if (result.marked) db.bumpRev();
  } finally {
    if (owned) closeStageDb(dbPath(root));
  }
  return result;
}

function gitShow(root: string, sha: string, file: string): Promise<string | undefined> {
  return new Promise((resolve) =>
    execFile(
      'git',
      ['--no-pager', '-c', 'core.fsmonitor=false', 'show', `${sha}:${file}`],
      { cwd: root, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout) => resolve(error ? undefined : String(stdout)),
    ),
  );
}
