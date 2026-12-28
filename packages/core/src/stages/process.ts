// A whole process, read from the code with no AI (map/process): what starts it, then everything it
// does in the order of its lines: the files it reads, its rules, each AI call with what it is told,
// each ML model, the calls into functions that do more (opened in place, as deep as the logic goes)
// and the files it writes, with the newest one a run left. One panel, from start to end.
import { aiId } from './ai-index.ts';
import { codeText, pieceTexts, programsInto, sentLastTime, toldOrNewest } from './ai-cards.ts';
import { type Answer, aboutOf, answerName, answerOf } from './answer.ts';
import { newestMatching } from './datafiles.ts';
import { mapContext } from './flow.ts';
import { type LogicCounts, logicTools } from './logic-index.ts';
import type { Decision, FnLogic } from './logic.ts';
import { tracedReads } from './lineage.ts';
import { type LineageView, lineageView, usedBy } from './lineage-view.ts';
import { type HelperTemplate, makesOf, type PromptAnatomy, type TracedPrompt, traceFromCode } from './prompt-anatomy.ts';
import type { AiSite, Wiring } from './wiring.ts';

// How much one process holds: calls opened this deep, this many steps in all, so a panel stays readable.
export const PROCESS_LIMITS = { depth: 5, steps: 400, callers: 8, preview: 4, pieces: 6 };

export type PromptPreview = { file: string; role: string; line: number; end: number; kind: 'code' | 'file'; first: string; lines: number; slots: string[] };
export type ProcessStep = { file: string; line: number } & (
  | { kind: 'ai'; id: string; text: string; does?: string; models: { value: string; key?: string; file?: string; line?: number }[]; output: string; json?: boolean; likely?: true; prompts: PromptPreview[]; inputs: string[]; told?: { file: string; at: string }[]; got?: PromptAnatomy; traced?: TracedPrompt; lineage?: LineageView; usedBy?: { id: string; part: string; symbol?: string; file?: string }[]; answer?: Answer }
  | { kind: 'ml'; id: string; text: string }
  | { kind: 'rule'; end: number; rule: Decision['kind']; text: string; cases?: Decision['cases']; known?: Decision['known'] }
  | { kind: 'read' | 'write'; pattern: string; latest?: { file: string; at: string } }
  | { kind: 'call'; key: string; symbol: string; at: number; what?: string; doc?: true; counts: LogicCounts; inner?: true; steps?: ProcessStep[]; seen?: true; more?: true; makes?: string }
);
export type ProcessCaller = { key: string; symbol: string; file: string; line: number; what?: string; depth: number };
export type Process = {
  key: string;
  symbol: string;
  file: string;
  line: number;
  end: number;
  what?: string;
  // Its words are the comment above it in the code, written for developers.
  doc?: true;
  part?: string;
  partName?: string;
  stage?: string;
  stageName?: string;
  counts: LogicCounts;
  callers: ProcessCaller[];
  programs: { partName: string; label: string; say?: string; file: string; line: number }[];
  steps: ProcessStep[];
  size: number;
  cut?: true;
};
export type ProcessInput = {
  db: any;
  wiring: Wiring | undefined;
  root: string;
  readText: (file: string) => string | undefined;
  files: () => string[];
  // Plain words a person wrote or the map saved for a function, when there are some.
  whatOf?: (file: string, symbol: string) => string | undefined;
};
export type ProcessFrom = { key?: string; id?: string; file?: string; symbol?: string; line?: number };

const short = (value: string) => value.split('/').at(-1) || value;
export function processFor(input: ProcessInput, from: ProcessFrom): Process | undefined {
  const { db, wiring } = input;
  if (!wiring?.logic) return undefined;
  const tools = logicTools(wiring);
  const map = mapContext(db, wiring);
  const fns = tools.fns;
  // The function to start from: its key, the function holding an AI call, or a step's name and lines.
  const home: FnLogic | undefined = from.key ? fns.get(from.key)
    : from.id ? [...fns.values()].find(fn => (fn.ai || []).some(item => item.id === from.id))
    : from.file && from.symbol ? tools.inside(from.file, from.symbol, from.line).home : undefined;
  if (!home) return undefined;

  // Plain words: the map's step, else what a person or the map saved, else its docstring.
  const steps = [...map.stepsOf.values()].flat();
  const plainOf = (fn: FnLogic) => steps.find(step => step.file === fn.file && step.symbol === fn.symbol)?.what || input.whatOf?.(fn.file, fn.symbol) || undefined;
  const whatOf = (fn: FnLogic) => plainOf(fn) || fn.doc || undefined;
  // The same, with a mark on words that are a comment in the code: they are for developers.
  const wordsOf = (fn: FnLogic) => (whatOf(fn) ? { what: whatOf(fn) as string, ...(plainOf(fn) ? {} : { doc: true as const }) } : {});
  const sites = new Map<string, AiSite>((wiring.ai || []).map(site => [aiId(site.site), site]));
  const doesOf = (site: AiSite) => {
    const step = map.stepAt(site.site.part || '', site.site);
    return (step?.details || []).find((item: any) => item.kind === 'ai')?.text || undefined;
  };
  let listed: string[] | undefined;
  const files = () => (listed ??= input.files());
  // The files the trace names for this process's AI calls, by where each is read: a read in a shared
  // helper (judges_dir / kind / "judge.md") is the file it names for these calls, never the newest
  // file of that name anywhere (another judge's).
  const tracedAt = new Map<string, Set<string>>();
  const tracedVia = new Map<string, { pattern: string; found: string }[]>();
  for (const key of tools.closure([home.key])) {
    for (const item of fns.get(key)?.ai || []) {
      const lineage = wiring.lineage?.[item.id];
      if (!lineage) continue;
      for (const read of tracedReads(lineage)) {
        const at = `${read.file}:${read.line}`;
        (tracedAt.get(at) ?? tracedAt.set(at, new Set()).get(at))?.add(read.found);
        if (read.via) (tracedVia.get(read.via) ?? tracedVia.set(read.via, []).get(read.via))?.push(read);
      }
    }
  }
  // A read's pattern as a test on a file: {judges_dir}/{kind}/questions.yaml fits judges/tone/questions.yaml.
  const fits = (pattern: string, file: string) => new RegExp(`(^|/)${pattern.replace(/[.+?^$()[\]\\|*]/g, '\\$&').replace(/\\\{[^}]*\\\}|\{[^}]*\}/g, '[^/]*')}$`).test(file);
  const tracedFor = (fn: FnLogic, read: { pattern: string; line: number }): string[] => {
    const named = new Set(tracedAt.get(`${fn.file}:${read.line}`) || []);
    for (const one of tracedVia.get(fn.symbol) || []) if (fits(read.pattern, one.found)) named.add(one.found);
    return [...named];
  };

  let size = 0;
  let cut = false;
  const opened = new Set<string>();
  const stepsOf = (fn: FnLogic, depth: number, chain: Set<string>): ProcessStep[] => {
    const out: ProcessStep[] = [];
    const add = (step: ProcessStep) => {
      if (size >= PROCESS_LIMITS.steps) { cut = true; return false; }
      size++;
      out.push(step);
      return true;
    };
    type Event = { line: number; order: number; make: () => ProcessStep | undefined };
    const events: Event[] = [];
    for (const item of fn.reads || []) {
      // The files the trace names for this read, each its own step.
      const named = tracedFor(fn, item);
      for (const file of named) events.push({ line: item.line, order: 0, make: () => { const latest = newestMatching(input.root, [file], file); return { kind: 'read', file: fn.file, line: item.line, pattern: item.pattern, ...(latest ? { latest } : {}) }; } });
      if (named.length) continue;
      events.push({ line: item.line, order: 0, make: () => ({ kind: 'read', file: fn.file, line: item.line, pattern: item.pattern, ...(() => { const latest = newestMatching(input.root, files(), item.pattern); return latest ? { latest } : {}; })() }) });
    }
    for (const rule of fn.rules || []) events.push({ line: rule.line, order: 2, make: () => ({ kind: 'rule', file: fn.file, line: rule.line, end: rule.end, rule: rule.kind, text: rule.text, ...(rule.cases ? { cases: rule.cases } : {}), ...(rule.known ? { known: rule.known } : {}) }) });
    for (const item of fn.ai || []) events.push({ line: item.line, order: 1, make: () => {
      const site = sites.get(item.id);
      const models = (site?.models || []).map(model => ({ value: model.value, key: model.key, file: model.site?.file, line: model.site?.line }));
      const prompts = site ? pieceTexts(site, input.readText).slice(0, PROCESS_LIMITS.pieces).map(piece => {
        // The words, not a file's front matter (--- name: … ---).
        const lines = piece.text.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '').split('\n').filter(line => line.trim());
        return { file: piece.file, role: piece.role, line: piece.line, end: piece.end, kind: piece.kind, first: lines.slice(0, PROCESS_LIMITS.preview).join('\n').slice(0, 600), lines: lines.length, slots: piece.slots || [] };
      }) : [];
      const first = models[0] ? short(models[0].value) : undefined;
      return { kind: 'ai', file: fn.file, line: item.line, id: item.id, text: `Asks ${first || 'an AI model'}${site?.output === 'image' ? ' for a picture' : ''}${site?.json ? ' for JSON' : ''}`,
        ...(site && doesOf(site) ? { does: doesOf(site) } : {}), models, output: site?.output || 'text', ...(site?.json ? { json: true } : {}), ...(site?.modelsBy === 'name' ? { likely: true as const } : {}), prompts, inputs: site?.inputs || [],
        // Every file it is told, wherever the process reads it (a checklist its caller loads): for Uses.
        told: [...new Set([...(site?.prompts || []), ...(site?.inputs || [])])].filter(file => file.includes('/')).flatMap(file => { const latest = newestMatching(input.root, [file], file); return latest ? [latest] : []; }) };
    } });
    for (const item of fn.ml || []) events.push({ line: item.line, order: 1, make: () => {
      const model = tools.models.get(item.id);
      const verb = { built: 'Builds', weights: 'Loads or saves the weights of', trained: 'Trains', used: 'Asks' }[item.what];
      return { kind: 'ml', file: fn.file, line: item.line, id: item.id, text: `${verb} ${model?.name || 'an ML model'}` };
    } });
    for (const call of fn.calls || []) events.push({ line: call.line, order: 3, make: () => {
      const target = fns.get(call.key);
      if (!target || chain.has(call.key)) return undefined;
      const counts = tools.countsOf(tools.closure([call.key]));
      // A helper that makes a piece of text (a prompt part) is shown with what it makes, rules or not.
      const makes = makesOf(target.file, input.readText(target.file), target.line, target.end);
      if (!counts.ai && !counts.ml && !counts.rules && !makes) return undefined;
      const base = { kind: 'call' as const, file: fn.file, line: call.line, key: call.key, symbol: target.symbol, at: target.line, ...wordsOf(target), counts, ...(call.inner ? { inner: true as const } : {}), ...(makes ? { makes } : {}) };
      // Each function opens once; a second call to it says so. Deeper than the limit, it opens on its own.
      if (opened.has(call.key)) return { ...base, seen: true };
      if (depth >= PROCESS_LIMITS.depth) return { ...base, more: true };
      opened.add(call.key);
      return { ...base, steps: [] };
    } });
    for (const item of fn.writes || []) events.push({ line: item.line, order: 4, make: () => ({ kind: 'write', file: fn.file, line: item.line, pattern: item.pattern, ...(() => { const latest = newestMatching(input.root, files(), item.pattern); return latest ? { latest } : {}; })() }) });
    events.sort((a, b) => a.line - b.line || a.order - b.order);
    for (const event of events) {
      const step = event.make();
      if (!step) continue;
      if (!add(step)) break;
      if (step.kind === 'call' && step.steps) {
        const target = fns.get(step.key) as FnLogic;
        step.steps = stepsOf(target, depth + 1, new Set([...chain, step.key]));
      }
    }
    return out;
  };
  opened.add(home.key);
  const body = stepsOf(home, 1, new Set([home.key]));

  // What each AI call was sent last time, as blocks, each block with the helper whose template makes it.
  const walk = (list: ProcessStep[], visit: (step: ProcessStep) => void) => { for (const step of list) { visit(step); if (step.kind === 'call' && step.steps) walk(step.steps, visit); } };
  const helpers: HelperTemplate[] = [];
  walk(body, step => { if (step.kind === 'call' && step.makes && !helpers.some(one => one.key === step.key)) helpers.push({ key: step.key, symbol: step.symbol, text: step.makes }); });
  walk(body, step => {
    if (step.kind !== 'ai') return;
    const site = sites.get(step.id);
    const got = site && sentLastTime({ wiring, site, root: input.root, files: files(), readText: input.readText, helpers });
    // Where each part of its prompt comes from, traced through the code (lineage.ts).
    const lineage = wiring.lineage?.[step.id];
    if (lineage) step.lineage = lineageView(lineage, site ? toldOrNewest(site, input.root, files(), wiring) : pattern => newestMatching(input.root, files(), pattern), codeText(input.readText));
    // The AI calls that take its answer: what comes out goes on there.
    const used = usedBy(wiring.lineage, step.id).map(one => { const other = sites.get(one.id); return { ...one, ...(other ? { symbol: other.site.symbol, file: other.site.file } : {}) }; });
    if (used.length) step.usedBy = used;
    // What it sends back: what its prompt asks for, and the last answer a run saved beside it.
    const promptText = got ? input.readText(got.file) || '' : site ? pieceTexts(site, input.readText).map(piece => piece.text).join('\n\n') : '';
    const asked = answerOf({ root: input.root, promptText, ...(got ? { promptFile: got.file } : {}) });
    // What it is, from the code: the name other calls take it by, else the function's; its docstring or the prompt's lead.
    const home = (wiring.logic || []).find(fn => fn.ai?.some(one => one.id === step.id));
    const name = answerName(home?.symbol || site?.site.symbol || '', (step.usedBy || []).map(one => one.part));
    const about = aboutOf(home?.doc, promptText);
    const answer = { ...(asked || {}), ...(name ? { name } : {}), ...(about ? { about } : {}) };
    if (Object.keys(answer).length) step.answer = answer;
    if (got) { step.got = got; return; }
    // No run saved a copy: what the code puts in, traced from it.
    const traced = site && traceFromCode({ pieces: pieceTexts(site, input.readText), inputs: site.inputs || [], readText: input.readText, files: files(), helpers });
    if (traced) step.traced = traced;
  });

  // Who calls it, up to three calls up: the functions whose calls reach it.
  const callersOf = new Map<string, FnLogic[]>();
  for (const fn of fns.values()) for (const call of fn.calls || []) if (!call.inner) (callersOf.get(call.key) ?? callersOf.set(call.key, []).get(call.key))?.push(fn);
  const callers: ProcessCaller[] = [];
  const seen = new Set([home.key]);
  let level = [home.key];
  for (let depth = 1; depth <= 3 && level.length && callers.length < PROCESS_LIMITS.callers; depth++) {
    const next: string[] = [];
    for (const key of level) for (const fn of callersOf.get(key) || []) {
      if (seen.has(fn.key) || callers.length >= PROCESS_LIMITS.callers) continue;
      seen.add(fn.key);
      next.push(fn.key);
      callers.push({ key: fn.key, symbol: fn.symbol, file: fn.file, line: fn.line, ...(whatOf(fn) ? { what: whatOf(fn) } : {}), depth });
    }
    level = next;
  }
  const step = map.stepAt(home.part || '', { file: home.file, line: home.line, symbol: home.symbol } as any);
  const stage = step?.stage_id as string | undefined;
  const stageName = stage ? (map.stagesOf.get(home.part || '') || []).find((item: any) => item.id === stage)?.name : undefined;
  return {
    key: home.key,
    symbol: home.symbol,
    file: home.file,
    line: home.line,
    end: home.end,
    ...wordsOf(home),
    ...(home.part ? { part: home.part, partName: map.names.get(home.part) || home.part } : {}),
    ...(stage ? { stage, ...(stageName ? { stageName } : {}) } : {}),
    counts: tools.countsOf(tools.closure([home.key])),
    callers,
    programs: programsInto(map, home.part, stage),
    steps: body,
    size,
    ...(cut ? { cut: true as const } : {}),
  };
}
