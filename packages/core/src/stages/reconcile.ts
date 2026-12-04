// biome-ignore-all lint/suspicious/noExplicitAny: map rows and graph records are untyped until C12.
// Keeps a map true to the code without a model call. Saves mark stages whose steps'
// code changed; this covers what saves can't:
//   - lines: a step whose function moved within its file points at its new lines
//   - moves: a step whose function left its file (a rename, a split) follows it, by git's
//     rename detection or by its unchanged code; its stage is marked only if the code
//     itself changed
//   - files: a file that is gone and no step uses is dropped from the map's file list
//   - growth: a function a mapped step newly calls joins that step's stage, right after
//     it; a new entry next to mapped ones (a public function in the workflow's entry
//     file, or a decorated one such as @app.command in a step's file) joins its nearest
//     mapped neighbour's stage. With no model call: its text comes from its saved pseudocode, else its docstring,
//     else its name in words (a draft the next update or the local model rewrites; see
//     drafted.ts). A
//     function is added once; one the map left out on purpose (it existed when the map was
//     made) never is.
// Cheap enough to run on every map open and after every settled save.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import graphModule from '../project/graph.cjs';
import { describeChange } from '../watch/diff.ts';
import { type DraftSource, recordDrafts } from './drafted.ts';
import { codeOf, DEFS, pseudocodeFor, symbolsOf } from './generate.ts';

const { isTest } = graphModule as any;

// Per run, at most this many functions join a stage (and the map), so one large merge
// doesn't flood it; the rest join on the next run.
const MAX_ADDED_PER_STAGE = 6;
const MAX_ADDED_PER_RUN = 24;
const WHAT_MAX = 110;
// A stage shows at most this many steps (generate.ts deep steps use the same).
const MAX_STAGE_STEPS = 40;
// Calls too generic to resolve without the receiver's type.
const GENERIC = new Set(
  'get set put add update run call apply bind then catch close open read write send start stop init load save find filter map reduce join split format parse render handle process execute clear reset copy delete remove append extend insert pop push keys values items next main'.split(
    ' ',
  ),
);
const NOT_CALLS = /^(if|for|while|switch|return|function|def|print|super|len|range|str|int|float|list|dict|set|tuple|isinstance|type)$/;

const stepHash = (lines: string[]) =>
  crypto
    .createHash('sha256')
    .update(
      lines
        .filter((line) => line.trim() && !/^\s*(?:#|\/\/)/.test(line))
        .map((line) => line.trimEnd())
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 16);

export interface ReconcileOptions {
  db: any;
  graph: any;
  // Saved pseudocode (the explanations store): the text of an added step, when it has one.
  explanations?: any;
  // The file's current text, consistent with the graph's record of it.
  readText: (file: string) => string | undefined;
  exists: (file: string) => boolean;
  // Old path → new path, from git's rename detection.
  renames?: Map<string, string>;
  // Whether a function existed at the map's base commit (first run only): one that did
  // was left out on purpose and is never queued.
  existedAtBase?: (workflowId: string, file: string, symbol: string) => Promise<boolean>;
  // Only steps in these files are looked at for growth (after a save); every step's lines
  // and place are checked either way.
  files?: Set<string>;
  // Internal: which pass of growth this is (functions an added step calls join in the
  // same run, up to three levels).
  round?: number;
}
export interface ReconcileResult {
  lines: number;
  moved: { workflow: string; symbol: string; from: string; to: string; changed: boolean }[];
  dropped: number;
  // Functions that joined the map: workflow, stage, file#symbol.
  added: { workflow: string; stage: string; file: string; symbol: string; calledBy: string }[];
  // Workflows with stages now marked stale (to update).
  stale: string[];
}

type Def = { file: string; name: string; kind: string; start: number; end: number; owner?: string };

function definitions(graph: any): Map<string, Def[]> {
  const byName = new Map<string, Def[]>();
  for (const [file, record] of Object.entries<any>(graph?.files || {})) {
    if (isTest(file) || record?.test) continue;
    const classes = (record?.defs || []).filter((def: any) => def.kind === 'class');
    for (const def of symbolsOf(record)) {
      const start = def.start || def.line;
      const end = def.end || start;
      const owner =
        def.owner ||
        classes
          .filter((item: any) => item !== def && (item.start || item.line) <= start && (item.end || item.line) >= end)
          .sort((a: any, b: any) => (b.start || b.line) - (a.start || a.line))[0]?.name;
      const entry = { file, name: def.name, kind: def.kind, start, end, ...(owner && def.kind !== 'class' ? { owner } : {}) };
      const list = byName.get(def.name);
      if (list) list.push(entry);
      else byName.set(def.name, [entry]);
    }
  }
  return byName;
}

// The functions a body calls that the project defines, resolved the way `find` does:
// self.x() a method of the same class, obj.x() only a name defined once (and not a generic
// one), x() a function (not some class's method), the same file's first.
function callsOf(body: string, caller: { file: string; name: string; owner?: string }, byName: Map<string, Def[]>): Def[] {
  const code = body
    .replace(/("""|''')[\s\S]*?\1/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)(#|\/\/).*$/gm, '$1');
  const out: Def[] = [];
  const seen = new Set<string>();
  for (const match of code.matchAll(/(?:\b([A-Za-z_$][\w$]*)\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const receiver = match[1];
    const name = match[2] as string;
    const key = `${receiver ?? ''}.${name}`;
    if (seen.has(key) || name === caller.name || NOT_CALLS.test(name)) continue;
    seen.add(key);
    const named = (byName.get(name) || []).filter((def) => def.kind === 'function' || def.kind === 'method');
    let callee: Def | undefined;
    if (receiver === 'self' || receiver === 'this' || receiver === 'cls')
      callee = named.find((def) => caller.owner && def.owner === caller.owner && def.file === caller.file) || named.find((def) => caller.owner && def.owner === caller.owner);
    else if (receiver)
      callee = named.length === 1 && !GENERIC.has(name.toLowerCase()) && name.length > 3 ? named[0] : undefined;
    else {
      const functions = named.filter((def) => !def.owner);
      callee = functions.find((def) => def.file === caller.file) || (functions.length === 1 ? functions[0] : undefined);
    }
    if (callee && !out.includes(callee)) out.push(callee);
  }
  return out;
}

const metaKey = (kind: string, workflowId: string) => `map:${kind}:${workflowId}`;
// A function defined inside another function of its file (a closure).
function nestedIn(def: Def, byName: Map<string, Def[]>): boolean {
  for (const list of byName.values())
    for (const other of list)
      if (other !== def && other.file === def.file && other.kind !== 'class' && other.start < def.start && other.end >= def.end) return true;
  return false;
}
// Calls stay within one language family: a TypeScript pick() is not a Python pick().
const FAMILY: Record<string, string> = { py: 'py', pyi: 'py', ipynb: 'py', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', go: 'go', rs: 'rs', java: 'jvm', kt: 'jvm', kts: 'jvm', scala: 'jvm' };
const familyOf = (file: string) => FAMILY[file.split('.').pop()?.toLowerCase() || ''] || file.split('.').pop() || '';
const readJson = (db: any, key: string, fallback: any) => {
  try {
    const raw = db.meta(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

// An added step's text, free: its saved pseudocode's first block title, else the first
// sentence of its docstring or leading comment, else its name in words.
function draftText(def: Def, lines: string[] | undefined, graph: any, explanations: any): { text: string; from: DraftSource } {
  const clip = (text: string) => (text.length > WHAT_MAX ? `${text.slice(0, WHAT_MAX - 1).trimEnd()}…` : text);
  try {
    const saved = pseudocodeFor(graph, explanations, def.file, def.name, lines?.join('\n'));
    const title = saved?.text && /^## (.+)$/m.exec(saved.text)?.[1];
    if (title) return { text: clip(title.trim()), from: 'pseudocode' };
  } catch {
    /* no pseudocode */
  }
  if (lines) {
    const body = lines.slice(def.start - 1, Math.min(def.end, def.start + 12)).join('\n');
    const doc =
      /("""|\'\'\')\s*([\s\S]*?)\1/.exec(body)?.[2] ||
      /\/\*\*?\s*([\s\S]*?)\*\//.exec(body)?.[1]?.replace(/^\s*\*\s?/gm, '') ||
      lines
        .slice(Math.max(0, def.start - 4), def.start - 1)
        .filter((line) => /^\s*(#|\/\/)/.test(line))
        .map((line) => line.replace(/^\s*(#|\/\/)\s?/, ''))
        .join(' ');
    const sentence = doc?.trim().split(/(?<=[.!?])\s|\n\s*\n/)[0]?.replace(/\s+/g, ' ').trim();
    if (sentence && sentence.length > 8) return { text: clip(sentence.replace(/\.$/, '')), from: 'docstring' };
  }
  const words = def.name
    .replace(/^_+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
  return { text: clip(words ? words.charAt(0).toUpperCase() + words.slice(1) : def.name), from: 'name' };
}

export async function reconcileMap(options: ReconcileOptions): Promise<ReconcileResult> {
  const { db, graph, explanations, readText, exists, renames = new Map(), existedAtBase, files } = options;
  const result: ReconcileResult = { lines: 0, moved: [], dropped: 0, added: [], stale: [] };
  if (!db || !graph?.files || db.readOnly) return result;
  const byName = definitions(graph);
  const texts = new Map<string, string[] | undefined>();
  const linesOf = (file: string) => {
    if (!texts.has(file)) texts.set(file, readText(file)?.split('\n'));
    return texts.get(file);
  };
  const stale = new Set<string>();
  const markStale = (workflowId: string, stageId: string) => {
    const stage = db.stage(workflowId, stageId);
    if (!stage || stage.pinned || stage.stale) return;
    db.updateStage(workflowId, stageId, { stale: true });
    stale.add(workflowId);
  };
  const allSteps = db.workflows().flatMap((workflow: any) => db.steps(workflow.id));
  const onMap = new Set<string>(allSteps.map((step: any) => `${step.file}#${step.symbol}`));
  let addedThisRun = 0;

  for (const workflow of db.workflows()) {
    const id = workflow.id;
    const steps = db.steps(id);
    db.transaction(() => {
      // --- lines and moves ---
      for (const step of steps) {
        const record = graph.files[step.file];
        const def = record && symbolsOf(record).find((item: any) => item.name === step.symbol);
        if (def) {
          const start = def.start || def.line;
          const end = def.end || start;
          if (step.line_start !== start || step.line_end !== end) {
            db.run(
              'UPDATE steps SET line_start = ?, line_end = ? WHERE workflow_id = ? AND stage_id = ? AND position = ?',
              start,
              end,
              id,
              step.stage_id,
              step.position,
            );
            result.lines++;
          }
          continue;
        }
        // A file still on disk but outside the graph (a capped scan): unknown, left alone.
        if (!record && exists(step.file)) continue;
        const candidates = (byName.get(step.symbol) || []).filter((item) => item.file !== step.file);
        if (!candidates.length) continue;
        const baseline = db.stepCode(id, step.file, step.symbol);
        const codeOf = (item: Def) => {
          const lines = linesOf(item.file);
          return lines ? stepHash(lines.slice(item.start - 1, item.end)) : undefined;
        };
        const renamed = renames.get(step.file);
        const target =
          (renamed && candidates.find((item) => item.file === renamed)) ||
          (baseline !== undefined ? candidates.filter((item) => codeOf(item) === baseline) : []).at(0) ||
          (candidates.length === 1 && renamed === undefined && baseline === undefined ? candidates[0] : undefined);
        if (!target) continue;
        const sameCode = baseline !== undefined && codeOf(target) === baseline;
        db.run(
          'UPDATE steps SET file = ?, line_start = ?, line_end = ? WHERE workflow_id = ? AND stage_id = ? AND position = ?',
          target.file,
          target.start,
          target.end,
          id,
          step.stage_id,
          step.position,
        );
        for (const table of ['step_code', 'snapshots'])
          try {
            db.run(`UPDATE OR REPLACE ${table} SET file = ? WHERE workflow_id = ? AND file = ? AND symbol = ?`, target.file, id, step.file, step.symbol);
          } catch {
            /* an older map without the table */
          }
        // The new file is part of the workflow now: later edits to it mark the stage.
        if (!db.files(id).some((row: any) => row.path === target.file) && graph.files[target.file]?.hash)
          db.setFileHash(id, target.file, graph.files[target.file].hash);
        onMap.add(`${target.file}#${step.symbol}`);
        result.moved.push({ workflow: id, symbol: step.symbol, from: step.file, to: target.file, changed: !sameCode });
        if (!sameCode) markStale(id, step.stage_id);
      }
      // --- files that are gone ---
      const used = new Set(db.steps(id).map((step: any) => step.file));
      for (const row of db.files(id))
        if (!used.has(row.path) && !exists(row.path)) {
          db.run('DELETE FROM files WHERE workflow_id = ? AND path = ?', id, row.path);
          try {
            db.run('DELETE FROM step_code WHERE workflow_id = ? AND file = ?', id, row.path);
          } catch {
            /* an older map */
          }
          result.dropped++;
        }
    });

    // --- growth: functions a mapped step newly calls ---
    const knownKey = metaKey('known', id);
    const firstRun = db.meta(knownKey) === undefined;
    const known = new Set<string>(readJson(db, knownKey, []));
    const found: { step: any; callee: Def }[] = [];
    for (const step of db.steps(id)) {
      if (files && !files.has(step.file) && !firstRun) continue;
      const lines = linesOf(step.file);
      const record = graph.files[step.file];
      const def = record && symbolsOf(record).find((item: any) => item.name === step.symbol);
      if (!lines || !def || def.kind === 'class') continue;
      const self = (byName.get(step.symbol) || []).find((item) => item.file === step.file);
      const body = lines.slice((def.start || def.line) - 1, def.end || def.line).join('\n');
      for (const callee of callsOf(body, { file: step.file, name: step.symbol, ...(self?.owner ? { owner: self.owner } : {}) }, byName)) {
        const key = `${callee.file}#${callee.name}`;
        if (familyOf(callee.file) !== familyOf(step.file)) continue;
        // Private helpers, one- or two-liners and closures nested in another function stay
        // inside their caller's step.
        if (/^_/.test(callee.name) || callee.end - callee.start < 2 || nestedIn(callee, byName)) continue;
        if (onMap.has(key) || known.has(key) || found.some((item) => `${item.callee.file}#${item.callee.name}` === key)) continue;
        found.push({ step, callee });
      }
    }
    // New entries beside mapped ones: commands and routes are registered, not called.
    const workflowRow = db.workflow(id);
    const stepFiles = new Set<string>(db.steps(id).map((step: any) => step.file));
    for (const file of stepFiles) {
      if (files && !files.has(file) && !firstRun) continue;
      const record = graph.files[file];
      const lines = linesOf(file);
      if (!record || !lines) continue;
      const mapped = db.steps(id).filter((step: any) => step.file === file);
      for (const def of symbolsOf(record)) {
        if (def.kind !== 'function' || def.owner || /^_/.test(def.name)) continue;
        const start = def.start || def.line;
        const end = def.end || start;
        const key = `${file}#${def.name}`;
        if (end - start < 2 || onMap.has(key) || known.has(key) || found.some((item) => `${item.callee.file}#${item.callee.name}` === key)) continue;
        const decorated = lines.slice(start - 1, (def.line || start) - 1).some((line) => /^\s*@/.test(line)) || /^\s*@/.test(lines[start - 2] || '');
        if (!decorated && file !== workflowRow?.entry_file) continue;
        // The nearest mapped function in the file, the one before it first.
        const neighbour = [...mapped].sort((a: any, b: any) => {
          const da = (a.line_start ?? 0) <= start ? start - (a.line_start ?? 0) : 1e6 + (a.line_start ?? 0) - start;
          const db2 = (b.line_start ?? 0) <= start ? start - (b.line_start ?? 0) : 1e6 + (b.line_start ?? 0) - start;
          return da - db2;
        })[0];
        if (!neighbour) continue;
        found.push({ step: { ...neighbour, sibling: true }, callee: { file, name: def.name, kind: def.kind, start, end } });
      }
    }
    let changedMeta = firstRun;
    const perStage = new Map<string, number>();
    const inserts = new Map<string, { after: any; callee: Def; what: string; from: DraftSource }[]>();
    for (const { step, callee } of found) {
      const key = `${callee.file}#${callee.name}`;
      // What existed when the map was made was left out on purpose: never added. (Without
      // git to ask, only the first run's findings are taken as such.)
      // A renamed file is the same file: its functions are as old as the old file's.
      const was = [...renames].find(([, to]) => to === callee.file)?.[0];
      const existed = async (file: string) => existedAtBase ? existedAtBase(id, file, callee.name).catch(() => true) : false;
      if ((firstRun && !existedAtBase) || (existedAtBase && ((await existed(callee.file)) || (was !== undefined && (await existed(was)))))) {
        known.add(key);
        changedMeta = true;
        continue;
      }
      const count = perStage.get(step.stage_id) || 0;
      const size = db.steps(id, step.stage_id).length + count;
      if (count >= MAX_ADDED_PER_STAGE || addedThisRun >= MAX_ADDED_PER_RUN || size >= MAX_STAGE_STEPS) continue;
      perStage.set(step.stage_id, count + 1);
      addedThisRun++;
      known.add(key);
      onMap.add(key);
      changedMeta = true;
      const list = inserts.get(step.stage_id) || [];
      const draft = draftText(callee, linesOf(callee.file), graph, explanations);
      list.push({ after: step, callee, what: draft.text, from: draft.from });
      inserts.set(step.stage_id, list);
    }
    if (inserts.size)
      db.transaction(() => {
        for (const [stageId, list] of inserts) {
          const steps = db.steps(id, stageId);
          const next: any[] = [];
          for (const old of steps) {
            next.push(old);
            for (const item of list.filter((entry) => entry.after.position === old.position))
              next.push({
                file: item.callee.file,
                symbol: item.callee.name,
                line_start: item.callee.start,
                line_end: item.callee.end,
                what: item.what,
                details: [],
                // A callee nests under its caller; a sibling sits beside its neighbour.
                depth: item.after.sibling ? old.depth || 0 : Math.min(2, (old.depth || 0) + 1),
                parent: item.after.sibling ? old.parent || null : `${old.file}#${old.symbol}`,
              });
          }
          // Keep what a hand-written step says (setSteps reads it back by file#symbol).
          db.setSteps(id, stageId, next.map((row) => ({ ...row, details: Array.isArray(row.details) ? row.details : [] })));
          for (const item of list) {
            if (!db.files(id).some((row: any) => row.path === item.callee.file) && graph.files[item.callee.file]?.hash)
              db.setFileHash(id, item.callee.file, graph.files[item.callee.file].hash);
            // The step's code as of now: a later change to it marks the stage, like any step.
            const lines = linesOf(item.callee.file);
            if (lines) db.setStepCode(id, item.callee.file, item.callee.name, stepHash(lines.slice(item.callee.start - 1, item.callee.end)), lines.slice(item.callee.start - 1, item.callee.end).join('\n'));
            result.added.push({ workflow: id, stage: stageId, file: item.callee.file, symbol: item.callee.name, calledBy: item.after.symbol });
          }
          // Each is a draft: the local agent may reword it and check its stage, until a
          // refresh or the founder changes it.
          recordDrafts(
            db,
            id,
            list.map((item) => ({ file: item.callee.file, symbol: item.callee.name, what: item.what, from: item.from, caller: `${item.after.file}#${item.after.symbol}`, stage: stageId })),
          );
        }
      });
    if (changedMeta) db.setMeta(knownKey, JSON.stringify([...known].slice(-5000)));
  }
  result.stale = [...stale];
  // What the added steps call joins now too, not on the next run (bounded: three levels).
  const round = options.round ?? 0;
  if (result.added.length && round < 2) {
    const next = await reconcileMap({ ...options, files: new Set(result.added.map((item) => item.file)), round: round + 1 });
    result.added.push(...next.added);
    result.stale = [...new Set([...result.stale, ...next.stale])];
  }
  if (round === 0 && (result.lines || result.moved.length || result.dropped || result.added.length)) db.bumpRev();
  return result;
}

// Old path → new path for files git saw renamed between the map's base commit and the
// working tree (committed, staged or not). Repo config can't run anything here.
export function gitRenames(root: string, base: string): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', 'diff', '-M', '--name-status', '--diff-filter=R', base, '--'],
      { cwd: root, timeout: 10_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout) => {
        const out = new Map<string, string>();
        if (!error)
          for (const line of String(stdout).split('\n')) {
            const [status, from, to] = line.split('\t');
            if (status?.startsWith('R') && from && to) out.set(from, to);
          }
        resolve(out);
      },
    );
  });
}


// Stale stages whose steps changed only in ways that can't change what they do (comments,
// docstrings, a renamed local name or parameter) are current again, with no model call:
// their baselines move to the code as it is now. The local agent does the same before it
// spends its own model; this does it before Yamori spends a cloud one. A function added to
// or removed from a step's file is not a step's change (growth adds new ones), so the
// file's list of definitions doesn't hold a stage back.
const HARMLESS = new Set(['comments', 'internal-rename', 'param-rename']);
// A trailing `# …` or `// …` comment can't change what a line does (when no quote follows
// the marker, so it isn't inside a string).
const stripTrailingComments = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/\s+(#|\/\/)[^'"`]*$/, ''))
    .join('\n');
export function triageStale({ db, graph, readText }: Pick<ReconcileOptions, 'db' | 'graph' | 'readText'>): { cleared: { workflow: string; stage: string }[] } {
  const cleared: { workflow: string; stage: string }[] = [];
  if (!db || !graph?.files || db.readOnly) return { cleared };
  const codes = new Map<string, ReturnType<typeof codeOf> | undefined>();
  const codeFor = (file: string) => {
    if (!codes.has(file)) {
      const text = readText(file);
      codes.set(file, graph.files[file] && text !== undefined ? codeOf(graph.files[file], text) : undefined);
    }
    return codes.get(file);
  };
  for (const workflow of db.workflows()) {
    for (const stage of db.staleStages(workflow.id)) {
      if (stage.pinned) continue;
      const steps = db.steps(workflow.id, stage.id);
      const updates: { file: string; symbol: string; hash: string; text: string }[] = [];
      let harmless = steps.length > 0;
      for (const step of steps) {
        const code = codeFor(step.file);
        const now = code?.(step.symbol);
        const was = db.stepCode(workflow.id, step.file, step.symbol);
        if (now === undefined || was === undefined) {
          harmless = false;
          break;
        }
        if (now === was) continue;
        const before = db.stepCodeText(workflow.id, step.file, step.symbol);
        const after = code?.source(step.symbol);
        if (before === undefined || after === undefined || !HARMLESS.has(describeChange(stripTrailingComments(before), stripTrailingComments(after)).kind)) {
          harmless = false;
          break;
        }
        updates.push({ file: step.file, symbol: step.symbol, hash: now, text: after });
      }
      if (!harmless) continue;
      db.transaction(() => {
        for (const item of updates) db.setStepCode(workflow.id, item.file, item.symbol, item.hash, item.text);
        for (const file of new Set<string>(steps.map((step: any) => step.file))) {
          const defs = codeFor(file)?.(DEFS);
          if (defs !== undefined) db.setStepCode(workflow.id, file, DEFS, defs);
        }
        db.updateStage(workflow.id, stage.id, { stale: false });
        // A file's hash moves on once no stale stage of the workflow still needs it.
        const stillStale = new Set(
          db
            .steps(workflow.id)
            .filter((step: any) => db.stage(workflow.id, step.stage_id)?.stale)
            .map((step: any) => step.file),
        );
        for (const file of new Set<string>(steps.map((step: any) => step.file)))
          if (!stillStale.has(file) && graph.files[file]?.hash) db.setFileHash(workflow.id, file, graph.files[file].hash);
      });
      cleared.push({ workflow: workflow.id, stage: stage.id });
    }
  }
  if (cleared.length) db.bumpRev();
  return { cleared };
}
