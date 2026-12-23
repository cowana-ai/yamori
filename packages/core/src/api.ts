// biome-ignore-all lint/suspicious/noExplicitAny: rows from the stage store, graph and cache, which are not typed until C12.
// openYamori(): Yamori's public API (core spec §4) over the engine, the project map,
// the pseudocode cache and the stage store. Reads never call a model; only
// explain.generate, stages.generate and stages.propose do, and each is logged to
// model_calls. Every write records its source (extension, mcp, cli, serve) and an
// event other processes hear.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { answer as answerFind, CALLEE_LINES, SECOND_LINES, TOP_LINES } from './codeindex/answer.ts';
import { CodeIndex } from './codeindex/store.ts';
import { readProjectConfig } from './config/user-config.ts';
import engine from './engine/engine.cjs';
import { asYamoriError, NO_MAP_HINT, YamoriError } from './errors.ts';
import { createNodeHost } from './host/node-host.ts';
import type { Host, ProviderId } from './host/types.ts';
import { cacheDir, configure } from './paths.ts';
import { planBlockRefresh } from './project/block-refresh.ts';
import { findText, rank, relationsOf, relevance, span, unitsOf } from './project/find.ts';
import graphModule from './project/graph.cjs';
import { patchBlocks } from './project/patch-blocks.ts';
import { mapRoot } from './project/worktrees.ts';
import { render } from './prompts/index.ts';
import { configuredPath } from './provider/locate.ts';
import { createRegistry } from './provider/registry.ts';
import type { Provider, ProviderConfig, ProviderRegistry } from './provider/types.ts';
import { EXCLUDED_DIRS, PROJECT_DIR, STORE_FILES } from './shared/constants.ts';
import { estimateTokens } from './shared/tokens.ts';
import { createRun } from './stages/budget.ts';
import { available, dayOf, dbPath, openStageDb } from './stages/db.ts';
import { estimateWorkflow, generateWorkflow, readJson, stageView, workflowView } from './stages/generate.ts';
import { PROPOSE_SCHEMA, RATE } from './stages/mcp-tools.ts';
import { decide } from './stages/review.ts';
import { allowedNotesDir, Vault } from './stages/vault.ts';
import { partWiring, savedWiring, stageWiring, systemLinks } from './stages/wiring-facts.ts';
import cacheModule from './storage/cache.cjs';
import type {
  Block,
  Change,
  ChangesApi,
  CodeSpan,
  EventsApi,
  ExplainApi,
  Explanation,
  FindHit,
  NotesApi,
  OpenOptions,
  ProjectApi,
  Proposal,
  StageSummary,
  StagesApi,
  StageView,
  Step,
  SystemView,
  Workflow,
  WorkflowView,
  Yamori,
  YamoriEvent,
} from './types.ts';

const {
  GRAPH_VERSION,
  Indexer,
  includeSourceFiles,
  locateProject,
  recordStore,
  scanFolder,
  sourceLimit,
  sourceView,
  storeDirFor,
  updateStoreFile,
} = graphModule;

const MAX_NOTE = 2000;
// Shared with the MCP server's propose_change, so the limit holds across both.
const PROPOSE_TRIGGER = 'mcp.propose_change';
const EXCLUDED = new Set([...EXCLUDED_DIRS, PROJECT_DIR]);

const readStoreFile = (dir: string, name: string): any => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch {
    return undefined;
  }
};
const omitEmpty = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([, item]) => item !== undefined && item !== null && item !== '' && !(Array.isArray(item) && !item.length),
    ),
  ) as T;

export async function openYamori(options: OpenOptions): Promise<Yamori> {
  if (options.home) configure({ home: options.home });
  if (options.assetsDir) configure({ assetsDir: options.assetsDir });
  let root: string;
  try {
    root = fs.realpathSync(options.root);
  } catch {
    throw new YamoriError('not_found', 'The project folder does not exist.');
  }
  const source = options.source ?? 'cli';
  const clock = options.clock ?? (() => new Date());
  const host: Host = { ...createNodeHost(), ...(options.host ?? {}) } as Host;
  // Checks a model wrote past the per-block limit are dropped; say so in the log.
  engine.onCardWarning((message: string) => host.logger.warn(message));
  const cache = cacheDir();
  // The project's store in the cache: the same folder the extension and the MCP server use.
  const located = await locateProject(root, cache);
  const storeDir = located.root === root ? located.dir : await storeDirFor(cache, root);
  const key = located.root === root && located.key ? located.key : `file://${root}`;
  if (!(located.root === root && located.known)) await recordStore(cache, root, storeDir, key).catch(() => undefined);
  const registry: ProviderRegistry = createRegistry({
    root,
    editor: host.settings,
    ...(options.providers ? { providers: options.providers as Partial<Record<ProviderId, Provider>> } : {}),
  });
  const indexer = new Indexer(...(options.assetsDir ? [path.join(options.assetsDir, 'tree-sitter')] : []));
  const subscriptions = new Set<{ dispose(): void }>();

  // --- files: inside the root only, never excluded folders, never symlinks out ---
  function relativeInside(file: string): string {
    if (typeof file !== 'string' || !file.trim() || file.length > 400)
      throw new YamoriError('not_found', 'Give a file path relative to the project root.');
    const absolute = path.resolve(root, file);
    const rel = path.relative(root, absolute);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
      throw new YamoriError('outside_root', 'That path is outside the project.');
    let real: string;
    try {
      real = fs.realpathSync(absolute);
    } catch {
      throw new YamoriError('not_found', `No file "${rel.split(path.sep).join('/').slice(0, 200)}" in the project.`);
    }
    const inside = path.relative(root, real);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside))
      throw new YamoriError('outside_root', 'That path leads outside the project.');
    const posix = inside.split(path.sep).join('/');
    if (posix.split('/').some((part) => EXCLUDED.has(part)))
      throw new YamoriError('not_found', 'Yamori does not read that folder.');
    return posix;
  }
  function readText(rel: string): string {
    const real = path.join(root, ...rel.split('/'));
    let size: number;
    try {
      size = fs.statSync(real).size;
    } catch {
      throw new YamoriError('not_found', `No file "${rel.slice(0, 200)}" in the project.`);
    }
    if (size > sourceLimit(rel)) throw new YamoriError('too_large', `${rel.slice(0, 200)} is too large to read.`);
    return sourceView(rel, fs.readFileSync(real, 'utf8')).text;
  }

  // --- the project map (tree-sitter, no AI) ---
  let scanned: any;
  async function scan() {
    const previous = readStoreFile(storeDir, STORE_FILES.graph);
    const graph = await scanFolder(root, previous?.version === GRAPH_VERSION ? previous : undefined, indexer, key);
    const before = new Map(Object.entries<any>(previous?.files || {}).map(([rel, file]) => [rel, file.hash]));
    const changed = Object.entries<any>(graph.files).filter(([rel, file]) => before.get(rel) !== file.hash).length;
    if (changed || !previous || before.size !== Object.keys(graph.files).length)
      await updateStoreFile(storeDir, 'graph', () => graph);
    scanned = graph;
    return { files: Object.keys(graph.files).length, changed };
  }
  async function currentGraph(): Promise<any> {
    const stored = readStoreFile(storeDir, STORE_FILES.graph);
    if (stored?.version === GRAPH_VERSION && stored.files) return stored;
    if (!scanned) await scan();
    return scanned;
  }
  async function graphWith(rel: string): Promise<any> {
    let graph = await currentGraph();
    if (!graph.files[rel]) {
      graph = await includeSourceFiles(root, graph, [rel], indexer);
      await updateStoreFile(storeDir, 'graph', () => graph);
      scanned = graph;
    }
    return graph;
  }
  const explanations = () => readStoreFile(storeDir, STORE_FILES.explanations) || {};
  const notesOf = () => readStoreFile(storeDir, STORE_FILES.notes) || { files: {} };

  // --- the stage store ---
  // An agent's server in a linked worktree reads the main checkout's map (project/worktrees.ts):
  // the worktree has the code, not the map. Looked up per call: the map may be made later.
  const mapAt = () => (source === 'mcp' ? mapRoot(root) : root);
  const hasMap = () => available() && fs.existsSync(dbPath(mapAt()));
  function database(create = false): any {
    if (!available()) throw new YamoriError('no_map', 'Yamori stages need Node 22.13 or newer (node:sqlite).');
    if (!create && !fs.existsSync(dbPath(mapAt()))) throw new YamoriError('no_map', 'No stages yet.', NO_MAP_HINT);
    return openStageDb(dbPath(mapAt()), { source });
  }
  function vault(): any {
    const instance: any = new Vault({ root: mapAt() });
    const dir = readProjectConfig(mapAt()).vaultDir;
    if (dir && allowedNotesDir(dir, mapAt()) && dir !== instance.dir) {
      instance.dir = dir;
      instance.obsidian = true;
    }
    return instance;
  }
  function workflowOf(name?: string): string {
    const db = database();
    const list = db.workflows();
    if (!list.length) throw new YamoriError('no_map', 'No stages yet.', NO_MAP_HINT);
    if (name === undefined || name === '') {
      if (list.length === 1) return list[0].id;
      const last = db.meta('last_workflow');
      if (last && list.some((item: any) => item.id === last)) return last;
      throw new YamoriError(
        'ambiguous_workflow',
        'This project has several parts.',
        `Pass workflow, one of: ${list.map((item: any) => item.id).join(', ')}.`,
      );
    }
    const wanted = String(name).toLowerCase();
    const found =
      list.find((item: any) => item.id === name) ||
      list.find((item: any) => item.id.toLowerCase() === wanted || String(item.name || '').toLowerCase() === wanted);
    if (!found)
      throw new YamoriError(
        'no_workflow',
        `No part "${String(name).slice(0, 80)}".`,
        `Parts: ${list.map((item: any) => item.id).join(', ')}.`,
      );
    return found.id;
  }
  function stageOf(workflowId: string, name: string): any {
    const list = database().stages(workflowId);
    const wanted = String(name || '')
      .trim()
      .toLowerCase();
    const found =
      list.find((stage: any) => stage.id === name) ||
      list.find((stage: any) => stage.id.toLowerCase() === wanted || String(stage.name).toLowerCase() === wanted);
    if (!found)
      throw new YamoriError(
        'no_stage',
        `No stage "${String(name).slice(0, 80)}" in ${workflowId}.`,
        `Stages: ${list.map((stage: any) => stage.id).join(', ')}.`,
      );
    return found;
  }
  const toWorkflow = (row: any): Workflow =>
    omitEmpty({
      id: row.id,
      name: row.name || row.id,
      summary: row.summary,
      entryFile: row.entry_file,
      entrySymbol: row.entry_symbol,
      reviewedAt: row.reviewed_at,
    });
  const toSummary = (stage: any): StageSummary =>
    omitEmpty({
      id: stage.id,
      name: stage.name,
      gist: stage.gist,
      in: stage.input,
      out: stage.output,
      files: stage.files,
      ...(stage.stale ? { needsUpdate: true } : {}),
      ...(stage.pinned ? { pinned: true } : {}),
      ...(stage.pending ? { pending: stage.pending } : {}),
    });
  function allSteps(): any[] {
    if (!hasMap()) return [];
    const db = database();
    return db.workflows().flatMap((workflow: any) => {
      const named = new Map<any, any>(db.stages(workflow.id).map((stage: any) => [stage.id, stage]));
      return db.steps(workflow.id).map((step: any) => ({
        file: step.file,
        symbol: step.symbol,
        line: step.line_start,
        what: step.what,
        details: step.details,
        part: workflow.name || workflow.id,
        stage: named.get(step.stage_id)?.name || step.stage_id,
        gist: named.get(step.stage_id)?.gist,
      }));
    });
  }

  // --- pseudocode ---
  const stepsOf = (section: any): string[] => {
    const lines = String(section.pseudocode || '').split('\n');
    const links = Array.isArray(section.lineMap) ? section.lineMap : [];
    return lines.flatMap((text, index) => {
      if (!text.trim()) return [];
      const link = links.find((item: any) => item.pseudocodeLine === index + 1);
      const mark = link ? ` (L${link.startLine}${link.endLine !== link.startLine ? `-${link.endLine}` : ''})` : '';
      return [text.replace(/\s+$/, '') + mark];
    });
  };

  // --- the code index (codeindex/): every function in the project, kept current by
  // file size and time; find searches it instead of the map's first 500 files ---
  let codeIndex: CodeIndex | undefined;
  let codeIndexFailed = false;
  // Paths a watcher reported since the last refresh. Without a watcher (the CLI, the
  // extension's own calls) every find checks the folder, at most once a second.
  const pendingPaths = new Set<string>();
  let watched = false;
  let lastFullCheck = 0;
  const FULL_CHECK_MS = 60_000;
  async function freshCodeIndex(): Promise<CodeIndex | undefined> {
    if (codeIndexFailed || !CodeIndex.available()) return undefined;
    try {
      codeIndex ||= CodeIndex.open({
        root,
        dir: storeDir,
        ...(options.assetsDir ? { assets: path.join(options.assetsDir, 'tree-sitter') } : {}),
      });
      const now = Date.now();
      if (now - lastFullCheck > (watched ? FULL_CHECK_MS : 1000)) {
        pendingPaths.clear();
        lastFullCheck = now;
        await codeIndex.refresh();
      } else if (pendingPaths.size) {
        const paths = [...pendingPaths];
        pendingPaths.clear();
        await codeIndex.refresh(paths);
      }
      codeIndex.setProse(proseKey(), {
        get steps() {
          return allSteps();
        },
        get sections() {
          return proseSections();
        },
      });
      return codeIndex;
    } catch (error) {
      host.logger.warn(`code index unavailable: ${(error as Error)?.message ?? error}`);
      codeIndexFailed = true;
      codeIndex?.close();
      codeIndex = undefined;
      return undefined;
    }
  }
  // Steps and pseudocode change when their files do: a key of sizes and times.
  const statKey = (file: string) => {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat ? `${stat.size}:${stat.mtimeMs}` : '-';
  };
  const proseKey = () =>
    [
      statKey(path.join(storeDir, STORE_FILES.explanations)),
      statKey(dbPath(mapAt())),
      statKey(`${dbPath(mapAt())}-wal`),
    ].join('|');
  // explanations.json, parsed once per change.
  let explanationsCache: { key: string; value: any } | undefined;
  function cachedExplanations(): any {
    const key = statKey(path.join(storeDir, STORE_FILES.explanations));
    if (explanationsCache?.key !== key) explanationsCache = { key, value: explanations() };
    return explanationsCache.value;
  }
  function proseSections() {
    const out: { file: string; start: number; end: number; title?: string; pseudocode?: string }[] = [];
    for (const [file, saved] of Object.entries<any>(cachedExplanations())) {
      const view = saved?.logic || saved?.overview;
      for (const section of view?.sections || [])
        if (Number.isInteger(section?.startLine))
          out.push({
            file,
            start: section.startLine,
            end: section.endLine ?? section.startLine,
            title: section.title,
            pseudocode: section.pseudocode,
          });
    }
    return out;
  }

  const project: ProjectApi = {
    scan: () => scan(),
    // find v2 (agent optimization spec, item 1): one call that ends the search. The top hit
    // comes whole (up to TOP_LINES), the second whole when short, the rest as a signature;
    // the top hit's most related callees come with their code. Every span is numbered,
    // gap-free, hashed, and says whether it is complete.
    async find(query, { limit = 5, code = true, also = [] } = {}) {
      if (typeof query !== 'string' || !query.trim()) throw new YamoriError('not_found', 'Give a question or a name.');
      const queries = [query, ...(Array.isArray(also) ? also : [])]
        .filter((item) => typeof item === 'string' && item.trim())
        .slice(0, 5);
      const index = await freshCodeIndex();
      if (index) {
        const lines = new Map<string, string[] | undefined>();
        const sourceOf = (file: string) => {
          if (!lines.has(file)) {
            let text: string[] | undefined;
            try {
              text = readText(relativeInside(file)).split('\n');
            } catch {
              text = undefined;
            }
            lines.set(file, text);
          }
          return lines.get(file);
        };
        return answerFind({ index, sourceOf, explanations: cachedExplanations() }, queries, { limit, code });
      }
      return legacyFind(queries, { limit, code });
    },
    async findText(query, { limit = 5, code = true } = {}) {
      return findText({
        graph: await currentGraph(),
        explanations: cachedExplanations(),
        steps: allSteps(),
        readText: (file: string) => readText(relativeInside(file)),
        query,
        limit,
        code,
      });
    },
    async readSource(file, range) {
      const rel = relativeInside(file);
      const text = readText(rel);
      if (!range) return text;
      const lines = text.split('\n');
      const from = Math.max(1, Math.min(range.start, lines.length));
      const to = Math.max(from, Math.min(range.end, lines.length));
      return lines.slice(from - 1, to).join('\n');
    },
    codeIndex: () => freshCodeIndex(),
    async outline(file) {
      const index = await freshCodeIndex();
      const wanted = String(file || '')
        .trim()
        .replace(/^\.\//, '');
      if (!index || !wanted) return undefined;
      const paths = index.allPaths();
      const rel = paths.includes(wanted)
        ? wanted
        : paths.filter((item) => item.endsWith(`/${wanted}`)).sort((a, b) => a.length - b.length)[0];
      if (!rel) return undefined;
      return {
        file: rel,
        lines: index.fileInfo(rel)?.lines ?? 0,
        units: index.unitsIn(rel).map((unit) => ({
          label: unit.label,
          kind: unit.kind,
          lines: [unit.start, unit.end] as [number, number],
          sig: unit.sig,
        })),
      };
    },
    noteChanges(paths) {
      if (!Array.isArray(paths)) return;
      watched = true;
      for (const item of paths) if (typeof item === 'string') pendingPaths.add(item);
    },
  };

  // find before the code index, for a Node without node:sqlite: ranks the map's units
  // (the first 500 files) in memory.
  async function legacyFind(
    queries: string[],
    { limit = 5, code = true }: { limit?: number; code?: boolean },
  ): Promise<{ hits: FindHit[]; more: number; confidence: 'high' | 'low'; check?: string }> {
    {
      const graph = await currentGraph();
      const lines = new Map<string, string[] | undefined>();
      const sourceOf = (file: string) => {
        if (!lines.has(file)) {
          let text: string[] | undefined;
          try {
            text = readText(relativeInside(file)).split('\n');
          } catch {
            text = undefined;
          }
          lines.set(file, text);
        }
        return lines.get(file);
      };
      const known = explanations();
      const steps = allSteps();
      const ranked = queries.map((item) =>
        rank({ graph, explanations: known, steps, sourceOf, query: item, limit: 10 }),
      );
      // One bundle: each query's best hit first, then the rest in turn, no unit twice.
      const merged: any[] = [];
      const leads = new Set<any>();
      for (let position = 0; position < 10; position++)
        ranked.forEach((result: any) => {
          const item = result.hits[position];
          if (!item) return;
          const same = merged.find(
            (kept) =>
              kept.unit.file === item.unit.file &&
              kept.unit.start === item.unit.start &&
              kept.unit.end === item.unit.end,
          );
          if (same) return;
          merged.push({ ...item, words: result.words });
          if (position === 0) leads.add(merged.at(-1));
        });
      const first = ranked[0] as any;
      const [best, next] = first.hits.map((item: any) => item.score || 0);
      // Low confidence: no hit, or the runner-up scored nearly as well. Then one exact
      // search (rg) is worth suggesting, instead of a round of guessing.
      const confidence: 'high' | 'low' = best && !(first.hits.length > 1 && next >= best * 0.8) ? 'high' : 'low';
      const pattern = (first.identifiers.length ? first.identifiers : first.rare).slice(0, 3);
      const check =
        confidence === 'low' && pattern.length
          ? `rg -n -i "${pattern.map((word: string) => word.replace(/[^\w.$-]/g, '')).join('|')}"`
          : undefined;
      const wanted = Math.max(1, Math.min(10, Math.floor(limit)));
      const units = unitsOf(graph);
      const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
      const out: FindHit[] = merged.slice(0, wanted).map((item: any, index: number) => {
        const { unit, fields } = item;
        const step = fields.find((field: any) => field.step)?.step;
        const relations =
          unit.kind === 'constant' ? { callers: [], calls: [] } : relationsOf(unit, { graph, units, sourceOf });
        const text = sourceOf(unit.file);
        const callers = relations.callers.map((where: string) => {
          const match = /^(.*):(\d+)(?: \((.+)\))?$/.exec(where);
          return match ? `${match[1]}:${match[3] || match[2]}` : where;
        });
        const callerLines = relations.callers.map((where: string) => {
          const match = /^(.*):(\d+)/.exec(where);
          const line = match?.[1] ? sourceOf(match[1])?.[Number(match[2]) - 1]?.trim() : undefined;
          return line ? `${where} | ${line.slice(0, 140)}` : where;
        });
        const lead = leads.has(item);
        const max = lead ? TOP_LINES : index === 1 && unit.end - unit.start + 1 <= SECOND_LINES ? SECOND_LINES : 0;
        const shown = code && text && max ? span(text, unit, max) : undefined;
        const callees =
          code && lead && text
            ? relations.calls
                .map((callee: any) => ({
                  callee,
                  score: relevance(callee, item.words, { sourceOf, explanations: known }),
                }))
                .filter(({ callee, score }: any) => score > 0 && callee.end - callee.start + 1 <= CALLEE_LINES * 2)
                .sort((x: any, y: any) => y.score - x.score)
                .slice(0, 2)
                .flatMap(({ callee }: any): CodeSpan[] => {
                  const calleeText = sourceOf(callee.file);
                  if (!calleeText) return [];
                  return [
                    {
                      file: callee.file,
                      symbol: callee.label,
                      lines: [callee.start, callee.end],
                      ...span(calleeText, callee, CALLEE_LINES),
                      sha: digest(calleeText.slice(callee.start - 1, callee.end).join('\n')).slice(0, 8),
                    },
                  ];
                })
            : [];
        const view = known[unit.file]?.logic || known[unit.file]?.overview;
        const fileHash = graph.files?.[unit.file]?.hash;
        const now = text ? digest(text.join('\n')) : undefined;
        return {
          ...omitEmpty({
            file: unit.file,
            symbol: unit.label,
            lines: [unit.start, unit.end] as [number, number],
            does: step?.what,
            part: step?.part,
            stage: step?.stage,
          }),
          callers,
          calls: relations.calls.map((callee: any) => callee.label),
          ...(shown ? shown : {}),
          ...(text ? { sha: digest(text.slice(unit.start - 1, unit.end).join('\n')).slice(0, 8) } : {}),
          ...(!shown && text
            ? {
                signature: String(text[unit.start - 1] || '')
                  .trim()
                  .slice(0, 160),
              }
            : {}),
          ...(callerLines.length ? { callerLines } : {}),
          ...(callees.length ? { callees } : {}),
          fresh: !!now && now === fileHash,
          coverage: {
            pseudocode: !view ? 'none' : view.hash && view.hash === now ? 'current' : 'outdated',
            steps: !!step,
          },
          ...(item.score !== undefined ? { score: Math.round(item.score * 100) / 100 } : {}),
        } as FindHit;
      });
      return { hits: out, more: Math.max(0, merged.length - wanted), confidence, ...(check ? { check } : {}) };
    }
  }

  const explain: ExplainApi = {
    async get(file, opts = {}) {
      const rel = relativeInside(file);
      const text = readText(rel);
      const graph = await graphWith(rel);
      const info = graph.files[rel];
      const saved = explanations()[rel] || {};
      const view = saved.logic || saved.overview;
      if (!view)
        return {
          file: rel,
          status: 'missing',
          explained: Object.values(explanations()).filter((item: any) => item?.logic || item?.overview).length,
          ...(info?.language ? { language: info.language } : {}),
          blocks: [],
          more: 0,
        };
      const status = view.hash === engine.hash(text) ? 'current' : 'outdated';
      const sections: any[] = view.sections || [];
      const detail = opts.detail ?? (opts.line !== undefined || opts.symbol ? 'block' : 'outline');
      let line = opts.line;
      if (opts.symbol) {
        const def = (info?.defs || []).find(
          (item: any) => item.name === opts.symbol || `${item.owner || ''}.${item.name}` === opts.symbol,
        );
        if (!def)
          throw new YamoriError('not_found', `No function or class "${String(opts.symbol).slice(0, 80)}" in ${rel}.`);
        line = def.start || def.line;
      }
      const block = (section: any, index: number, withSteps: boolean): Block =>
        omitEmpty({
          n: index + 1,
          title: section.title,
          lines: [section.startLine, section.endLine] as [number, number],
          ...(withSteps ? { steps: stepsOf(section) } : {}),
        });
      let blocks: Block[];
      if (detail === 'block') {
        const inside = sections
          .map((section, index) => ({ section, index }))
          .filter(({ section }) => line === undefined || (section.startLine <= line && section.endLine >= line))
          .sort((a, b) => a.section.endLine - a.section.startLine - (b.section.endLine - b.section.startLine));
        const chosen = inside[0];
        blocks = chosen ? [block(chosen.section, chosen.index, true)] : [];
      } else blocks = sections.map((section, index) => block(section, index, detail === 'full'));
      const pseudo = sections.map((section) => String(section.pseudocode || '')).join('\n');
      return {
        file: rel,
        status,
        ...(info?.language ? { language: info.language } : {}),
        tokens: { pseudocode: estimateTokens(pseudo, 'claude'), source: estimateTokens(text, 'claude') },
        blocks,
        more: 0,
      };
    },
    // One run per file at a time: a second Describe of the same file joins the first.
    generate(file, opts = {}) {
      const rel = relativeInside(file);
      const running = describing.get(rel);
      if (running) return running;
      const job = describeFile(rel, opts).finally(() => describing.delete(rel));
      describing.set(rel, job);
      return job;
    },
  };
  const describing = new Map<string, Promise<Explanation>>();
  // Describe: only the blocks whose code changed when the saved pseudocode has block
  // hashes (in small batches, at once), no model call when none changed, else the whole
  // file in parts written at once (as the Read panel does), with the quick model for the
  // overview.
  async function describeFile(rel: string, opts: Parameters<ExplainApi['generate']>[1] = {}): Promise<Explanation> {
    const text = readText(rel);
    const fullHash = engine.hash(text);
    const saved = explanations()[rel]?.logic;
    if (saved?.hash === fullHash && saved.sections?.length) return explain.get(rel, { detail: 'full' });
    const graph = await graphWith(rel);
    const indexed = graph.files[rel];
    const record: any = indexed?.hash === fullHash ? indexed : await indexer.extract(rel, text).catch(() => undefined);
    // Definitions plus a script's top-level blocks (new ones between saved blocks get blocks).
    const defs = [
      ...(record?.defs ?? graph.files[rel]?.defs ?? []),
      ...(record?.blocks ?? graph.files[rel]?.blocks ?? []),
    ];
    const plan = saved
      ? planBlockRefresh(saved, text, defs)
      : ({ kind: 'full', reason: 'no saved pseudocode' } as const);
    const absolute = path.join(root, ...rel.split('/'));
    const snapshot = {
      uri: `file://${absolute}`,
      name: path.basename(rel),
      language: graph.files[rel]?.language || 'text',
      text,
      fullText: text,
      fullHash,
      startLine: 1,
      endLine: text.split('\n').length,
      workspace: root,
      relPath: rel,
    };
    const pack = (view: any) => ({
      title: view.title,
      summary: view.summary,
      sections: graphModule.stampSections(
        text,
        (view.sections || []).map(({ title, startLine, endLine, pseudocode, lineMap }: any) => ({
          title,
          startLine,
          endLine,
          pseudocode,
          ...(lineMap ? { lineMap } : {}),
        })),
      ),
      hash: snapshot.fullHash,
      savedAt: Date.now(),
      author: { kind: 'yamori' },
    });
    const save = async (value: any, call?: { model: string | null; input: number; note: string }) => {
      const update: any = { logic: pack(value) };
      for (const [name, view] of Object.entries<any>(value.views || {}))
        if (name === 'overview') update.overview = pack(view);
      await updateStoreFile(storeDir, 'explanations', (all: any) => ({
        ...all,
        [rel]: { ...(all[rel] || {}), ...update },
      }));
      if (hasMap()) {
        const db = database();
        if (call)
          db.logCall({
            trigger: `${source}.explain`,
            model: call.model,
            input: call.input,
            estimated: true,
            note: call.note,
            at: clock(),
          });
        db.explanationUpdated(rel);
      }
      return explain.get(rel, { detail: 'full' });
    };
    // No block needs writing (a comment between blocks, blocks moved, a block deleted): no model call.
    if (plan.kind === 'same') return save({ ...saved, ...plan.previous });
    const { provider, config } = await registry.resolve(opts.provider);
    const status = await provider.status();
    if (!status.found)
      throw new YamoriError(
        'no_provider',
        `${provider.displayName} was not found.`,
        'Install it, or run `yamori doctor`.',
      );
    if (!status.loggedIn)
      throw new YamoriError(
        'provider_logged_out',
        `${provider.displayName} is not signed in.`,
        'Sign in to it, then try again.',
      );
    const lines = text.split('\n');
    const staleText =
      plan.kind === 'patch'
        ? plan.stale
            .map((index) => {
              const section = plan.previous.sections[index];
              return section ? lines.slice(section.startLine - 1, section.endLine).join('\n') : '';
            })
            .join('\n')
        : text;
    // The source goes in once, plus the prompt and a reply of similar size.
    const estimate = estimateTokens(staleText, config.provider, config.model) * 2 + 3000;
    if (opts.confirm && !(await opts.confirm(estimate))) throw new YamoriError('declined', 'Not generated.');
    const cliPath =
      configuredPath(config.provider, { editorPath: (id) => host.settings.get('providerPaths')?.[id] }).path || '';
    const connection = {
      provider: config.provider,
      cliPath,
      model: config.model || '',
      ...(config.effort ? { effort: config.effort } : {}),
      signal: opts.signal,
      readRoot: root,
    };
    const progress = (update: any) => {
      if (update?.reply || update?.phase)
        opts.onProgress?.(typeof update.reply === 'string' ? update.reply : '', {
          phase: update.phase,
          characters: update.characters,
        });
    };
    const parallel = Math.max(1, Math.min(8, Number(host.settings.get('parallelRequests') ?? 6) || 6));
    if (plan.kind === 'patch') {
      // Only the changed blocks (an explicit Describe: your main model writes them).
      const result = await patchBlocks({
        rel,
        root,
        text,
        language: snapshot.language,
        saved,
        defs,
        plan,
        main: connection,
        parallel,
        ...(opts.signal ? { signal: opts.signal } : {}),
        onProgress: (reply) => opts.onProgress?.(reply),
      });
      return save(result.value, {
        model: result.model || config.model || null,
        input: estimate,
        note: `${rel} · ${result.stale} of ${result.value.sections.length} blocks`,
      });
    }
    const parts =
      parallel >= 2 && record?.defs
        ? graphModule.planParts(record.defs, text, 1, { maxParts: parallel })?.map((part: any) => ({
            ...part,
            context: cacheModule.refreshSupport(snapshot, [part], record.defs, 2600),
          }))
        : undefined;
    const fast = parts
      ? undefined
      : await engine
          .fastModel(config.provider, cliPath, host.settings.get('fastModel') || 'auto')
          .catch(() => undefined);
    const value: any = await engine.generate({
      ...connection,
      source: snapshot,
      level: 'logic',
      fast,
      ...(parts ? { parts, parallel } : {}),
      onProgress: progress,
    } as any);
    return save(value, {
      model: value.actualModel || config.model || null,
      input: estimate,
      note: parts ? `${rel} · ${parts.length} parts at once` : rel,
    });
  }

  const stages: StagesApi = {
    workflows: () => (hasMap() ? database().workflows().map(toWorkflow) : []),
    list(workflow) {
      const db = database();
      const graph = scanned || readStoreFile(storeDir, STORE_FILES.graph) || { files: {} };
      if (workflow) {
        const id = workflowOf(workflow);
        const view = workflowView(db, graph, id);
        const wiring = partWiring(db, savedWiring(db), id);
        return {
          workflow: toWorkflow(db.workflow(id)),
          stages: view.stages.map(toSummary),
          ...(wiring ? { wiring } : {}),
        } as WorkflowView;
      }
      const list = db.workflows();
      if (!list.length) throw new YamoriError('no_map', 'No stages yet.', NO_MAP_HINT);
      return omitEmpty({
        summary: db.meta('system_summary') || undefined,
        notes: vault().systemNotes() || undefined,
        parts: list.map((row: any) => ({
          workflow: toWorkflow(row),
          stageNames: db.stages(row.id).map((stage: any) => stage.name),
        })),
        // Calls seen in the code first; a model's link only between parts the code shows none for.
        links: (() => {
          const found = systemLinks(db, savedWiring(db));
          const pairs = new Set(found.map((link) => `${link.from}>${link.to}`));
          return [
            ...found.map((link) => ({ ...link, found: true as const })),
            ...db
              .links()
              .filter((link: any) => !pairs.has(`${link.from}>${link.to}`))
              .map((link: any) => omitEmpty({ from: link.from, to: link.to, label: link.label })),
          ];
        })(),
      }) as SystemView;
    },
    get(stage, opts = {}) {
      const db = database();
      const workflowId = workflowOf(opts.workflow);
      const found = stageOf(workflowId, stage);
      const graph = scanned || readStoreFile(storeDir, STORE_FILES.graph) || { files: {} };
      const view = stageView(db, graph, explanations(), workflowId, found.id);
      const steps: Step[] = view.steps.map((step: any) =>
        omitEmpty({
          file: step.file,
          symbol: step.symbol,
          lines: [step.line_start, step.line_end] as [number, number],
          does: step.what,
          ...(step.depth ? { depth: step.depth, calledBy: step.parent } : {}),
          behaviors: (step.details || []).map((item: any) => `${item.kind}: ${item.text}`),
          ...(step.missing ? { missing: true } : {}),
          ...(opts.pseudocode && step.pseudocode
            ? { pseudocode: String(step.pseudocode), ...(step.pseudocodeCurrent ? {} : { pseudocodeOutdated: true }) }
            : {}),
        }),
      );
      return {
        ...toSummary(view),
        workflowId,
        notes: vault().constraints(workflowId, found.id) || '',
        steps,
        pendingSummaries: db
          .changes(workflowId, { status: 'pending', stageId: found.id })
          .map((change: any) => change.summary),
        ...(() => {
          const wiring = stageWiring(db, savedWiring(db), workflowId, found.id);
          return wiring ? { wiring } : {};
        })(),
      } as StageView;
    },
    async generate(entry, opts = {}) {
      const rel = relativeInside(entry.file);
      const graph = await graphWith(rel);
      const notes = notesOf();
      const { provider, config } = await registry.resolve(opts.provider);
      const estimate = estimateWorkflow({
        graph,
        notes,
        explanations: explanations(),
        entryFile: rel,
        entrySymbol: entry.symbol,
        provider: config.provider,
        model: config.model,
      });
      if (opts.confirm && !(await opts.confirm(estimate.tokens))) throw new YamoriError('declined', 'Not mapped.');
      const db = database(true);
      const run = createRun(db, { trigger: `${source}.stages.generate`, clock });
      const request = async ({ prompt, schema, signal }: any) => {
        const reply = await provider.requestStructured({
          prompt,
          schema,
          cwd: root,
          ...(config.model ? { model: config.model } : {}),
          ...(config.effort ? { effort: config.effort } : {}),
          signal: signal ?? opts.signal,
        });
        return { raw: reply.raw, usage: reply.usage, model: reply.actualModel };
      };
      const result = await generateWorkflow({
        db,
        graph,
        notes,
        explanations: explanations(),
        entryFile: rel,
        entrySymbol: entry.symbol,
        request,
        run,
        provider: config.provider,
        model: config.model,
        signal: opts.signal,
      });
      db.setMeta('last_workflow', result.workflowId);
      return stages.list(result.workflowId) as WorkflowView;
    },
    async propose(stage, intent, opts = {}) {
      if (typeof intent !== 'string' || !intent.trim()) throw new YamoriError('not_found', 'Say what should change.');
      const db = database();
      const workflowId = workflowOf(opts.workflow);
      const found = stageOf(workflowId, stage);
      // Rate limit (agents may call it in a loop): a read-only check first, so a limited
      // call never starts a provider, then again with the reservation in one write
      // transaction, so two processes can never both slip under it (F8).
      const at = clock();
      const limited = () => {
        const today = db.all(
          'SELECT at FROM model_calls WHERE trigger = ? AND day = ? ORDER BY id DESC',
          PROPOSE_TRIGGER,
          dayOf(at),
        );
        if (today.length >= RATE.perDay)
          throw new YamoriError(
            'rate_limited',
            `propose_change is limited to ${RATE.perDay} calls a day.`,
            'Use get_stage.',
          );
        // The last call on any day: one just before midnight still counts.
        const last = db.all(
          'SELECT at FROM model_calls WHERE trigger = ? ORDER BY id DESC LIMIT 1',
          PROPOSE_TRIGGER,
        )[0];
        if (last && at.getTime() - Date.parse(last.at) < RATE.minIntervalMs)
          throw new YamoriError(
            'rate_limited',
            'propose_change was called less than 30 seconds ago.',
            'Use get_stage, or wait.',
          );
      };
      limited();
      const { provider, config } = await registry.resolve(opts.provider);
      const graph = await currentGraph();
      const view = stageView(db, graph, explanations(), workflowId, found.id);
      const notes = vault().constraints(workflowId, found.id) || '';
      const prompt = render('stages/propose-change', {
        schema_json: JSON.stringify(PROPOSE_SCHEMA),
        stage_json: JSON.stringify({ name: view.name, gist: view.gist, in: view.input, out: view.output }),
        steps_json: JSON.stringify(
          view.steps.map((step: any) => ({
            file: step.file,
            symbol: step.symbol,
            lines: [step.line_start, step.line_end],
            pseudocode: (step.pseudocode || '').slice(0, 1500),
          })),
        ),
        notes_json: JSON.stringify(notes.slice(0, 4000)),
        intent_json: JSON.stringify(intent.trim().slice(0, 2000)),
      });
      const reserved: number = db.transaction(() => {
        limited();
        return db.logCall({
          trigger: PROPOSE_TRIGGER,
          model: config.model || null,
          workflow_id: workflowId,
          stage_id: found.id,
          input: estimateTokens(prompt, config.provider, config.model),
          estimated: true,
          note: `${source} request`,
          at,
        });
      });
      const reply = await provider.requestStructured({
        prompt,
        schema: PROPOSE_SCHEMA,
        cwd: root,
        ...(config.model ? { model: config.model } : {}),
        ...(config.effort ? { effort: config.effort } : {}),
      });
      db.updateCall(reserved, {
        model: reply.actualModel || config.model || null,
        input: reply.usage?.input,
        cached: reply.usage?.cached,
        output: reply.usage?.output,
        estimated: !reply.usage,
      });
      const value = readJson(reply.raw);
      if (value === undefined) throw new YamoriError('busy', 'The planner returned incomplete JSON.', 'Try again.');
      const known = new Map<string, any>(view.steps.map((step: any) => [`${step.file}#${step.symbol}`, step]));
      return {
        stage: found.name,
        summary: String(value.summary || ''),
        steps: (value.steps || []).map((step: any) => {
          const match = known.get(`${step.file}#${step.symbol}`);
          return {
            file: step.file,
            symbol: step.symbol,
            change: step.change,
            ...(match ? { lines: [match.line_start, match.line_end] as [number, number] } : { outsideStage: true }),
          };
        }),
        constraints: value.constraints || [],
        notes,
      } as Proposal;
    },
  };

  const changes: ChangesApi = {
    list(opts = {}) {
      const db = database();
      const workflowId = workflowOf(opts.workflow);
      const row = db.workflow(workflowId);
      const since = opts.since === 'all' ? undefined : row?.reviewed_at || undefined;
      const rows = db.changes(workflowId, since ? { since } : {}).reverse();
      const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 10)));
      const list: Change[] = rows.slice(0, limit).map((change: any) =>
        omitEmpty({
          id: change.id,
          workflowId,
          stageId: change.stage_id,
          at: change.at,
          summary: change.summary,
          status: change.status,
          by: change.by || undefined,
          why: change.why || undefined,
        }),
      );
      return { workflowId, ...(since ? { since } : {}), changes: list, more: Math.max(0, rows.length - limit) };
    },
    decide(id, status, why) {
      try {
        decide(database(), id, status, why || '');
      } catch (error) {
        throw asYamoriError(error) ?? new YamoriError('not_found', (error as Error).message);
      }
    },
  };

  const notes: NotesApi = {
    add(stage, text, opts = {}) {
      const value = typeof text === 'string' ? text.trim() : '';
      if (!value) throw new YamoriError('not_found', 'Write the note.');
      if (value.length > MAX_NOTE) throw new YamoriError('too_large', `A note is at most ${MAX_NOTE} characters.`);
      const db = database();
      const workflowId = workflowOf(opts.workflow);
      const found = stageOf(workflowId, stage);
      vault().addNote(db, workflowId, found.id, value, { author: opts.author || 'an agent', at: clock() });
      return { stageId: found.id, stageName: found.name };
    },
    forStage(stage, opts = {}) {
      const workflowId = workflowOf(opts.workflow);
      return vault().constraints(workflowId, stageOf(workflowId, stage).id) || '';
    },
  };

  const events: EventsApi = {
    subscribe(listener) {
      let watch: { dispose(): void } | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      const deliver = (event: YamoriEvent) => {
        host.notify?.(event);
        listener(event);
      };
      const attach = () => {
        if (!hasMap()) return false;
        watch = database().watchEvents(deliver);
        return true;
      };
      // No map yet: start listening once one appears.
      if (!attach()) {
        timer = setInterval(() => {
          if (attach() && timer) clearInterval(timer);
        }, 1000);
        timer.unref?.();
      }
      const handle = {
        dispose() {
          if (timer) clearInterval(timer);
          watch?.dispose();
          subscriptions.delete(handle);
        },
      };
      subscriptions.add(handle);
      return handle;
    },
  };

  return {
    root,
    project,
    explain,
    stages,
    changes,
    notes,
    providers: registry,
    events,
    async close() {
      for (const handle of [...subscriptions]) handle.dispose();
      codeIndex?.close();
      codeIndex = undefined;
    },
  };
}

export type { ProviderConfig };
