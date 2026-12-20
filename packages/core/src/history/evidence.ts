// Yamori history's evidence model (DESIGN.md v4): what a session changed in the product,
// read from its snapshots (capture.ts) through the map's steps, and grouped into versions.
// - A step's "card" at a snapshot is its code there (found by the step's symbol), with
//   comments and spacing taken out; a card changed when that differs. Formatting,
//   comment, test-only and net-zero changes are not card changes.
// - Turns group into versions: a turn that changes a card closes one; a new prompt or a
//   test run whose result flipped also breaks. Turns with no card change join the next
//   version; a change later undone leaves no version; more than 6 merge the smallest.
// - Changes belong to the agent whose tool calls touched the file in that window; two
//   agents on one file in one window are "both", with no per-agent claim.
// - Every sentence carries {snapshotA, snapshotB, logRefs}; one without both is dropped.
// Code decides every fact; a model may only reword type-1 sentences (cached by A, B, step).
import crypto from 'node:crypto';
import { sentences as split } from '../agentwatch/claims.ts';
import { sentencesOf } from '../agentwatch/detect/sentences.ts';
import { AGENT_NAMES, runPassed, sessionView } from '../agentwatch/detect/view.ts';
import { parseTestOutput } from '../agentwatch/parsers/commands.ts';
import type { AgentEvent } from '../agentwatch/types.ts';
import type { FileChange, Snapshot } from './capture.ts';
import { type DataBlock, dataBlocks, normalize, readerFiles, type StepCard, stepCards, stepSymbols } from './data.ts';

export { normalize };

export interface StepInfo {
  // `${part}/${stage}/${position}`
  id: string;
  part: string;
  stage: string;
  position: number;
  file: string;
  symbol: string;
  // Where the map found it (picks between symbols with the same name).
  line: number;
  // Its last line, when the map knows it (agentwatch/step-touches.ts places edits by line).
  end?: number;
  what: string;
}
export interface CodeSymbol {
  name: string;
  start: number;
  end: number;
  // The indexer's kind ("function", "class", "constant" …): data is a constant or variable.
  kind?: string;
}
export interface StepMap {
  steps(file: string): StepInfo[];
  // Every file with steps (searched for steps that read changed module-level data).
  files?(): string[];
  symbols(file: string, text: string): Promise<CodeSymbol[]>;
  // Parts that use this part (the map's links).
  dependents(part: string): string[];
  // Parts whose code holds this file.
  partsOf(file: string): string[];
  partName(part: string): string;
  stageName(part: string, stage: string): string;
}
export interface Source {
  changes(a: string, b: string): Promise<FileChange[]>;
  read(commit: string, file: string): Promise<string | undefined>;
}
export interface Wording {
  get(key: string): string | undefined;
}
export interface LogRef {
  eventId: string;
  file: string;
  line: number;
}
export interface Evidence {
  snapshotA: string;
  snapshotB: string;
  logRefs: LogRef[];
}
export interface Version {
  // The short id of its snapshot.
  id: string;
  from: string;
  to: string;
  turns: number[];
  steps: string[];
  reason: 'before' | 'card' | 'prompt' | 'test' | 'final';
  // One line for its arrow.
  line: string;
  // Who changed its files: agent names, or "both".
  agents: string[];
}
export type NoteType = 1 | 2 | 3 | 4 | 5;
export interface NoteSentence {
  type: NoteType;
  text: string;
  evidence: Evidence;
  stepId?: string;
  part?: string;
  // The agent, or "both" (two agents touched it in the same window: no per-agent claim).
  agent?: string;
  // Type 1: the wording cache key (snapshot pair and step).
  key?: string;
  // The snapshot (a version's end) the sentence is about on the versions graph.
  anchor?: string;
  // Type 3: the agent's own words where it went beyond the request, from its log.
  quote?: { text: string; log: LogRef };
  // Type 2: the parts that use the changed part, by name.
  names?: string[];
}
export interface EvidenceResult {
  versions: Version[];
  sentences: NoteSentence[];
  // Files changed with no card change or outside the map: one line, never a sentence.
  alsoChanged?: string;
  // The steps the versions changed, and their code at each version's end (Before: every
  // one of them): what the model's wording of the cards gets, and nothing else.
  steps?: Record<string, StepInfo>;
  code?: Record<string, Record<string, string>>;
}

// The note's budgets (DESIGN.md "Display budgets").
export const BUDGET = { sentences: 5, type1: 3, perType: 1, dependents: 4, versions: 6 } as const;

// A step by its card's words, for quoting: a real map's are whole sentences ("Counts how
// many times a failed card was retried."), so the closing period goes.
const cardWords = (step: StepInfo) => (step.what || step.symbol).trim().replace(/[.\s]+$/, '');
/**
 * The type-1 sentence from code (no model): who added, removed or changed which steps,
 * and where. One step: "Claude Code changed “Works out the price” in Billing › Plans."
 * Several: the first two by name, "and N more"; the verb is "changed" unless all agree.
 */
export function typeOneText(
  who: string,
  items: { step: StepInfo; change: 'added' | 'removed' | 'changed' }[],
  where: string,
): string {
  const verbs = [...new Set(items.map((item) => item.change))];
  const verb = verbs.length === 1 ? (verbs[0] as string) : 'changed';
  const names = uniqueNames(items.map((item) => item.step));
  const list =
    names.length > 2
      ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : (names[0] ?? '');
  return `${who} ${verb} ${list}${where ? ` in ${where}` : ''}.`;
}
/** Steps by name, each once: by id, then by its words (two parts can hold one function). */
export function uniqueNames(steps: StepInfo[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const step of steps) {
    const name = `“${cardWords(step)}”`;
    if (seen.has(step.id) || seen.has(name)) continue;
    seen.add(step.id);
    seen.add(name);
    out.push(name);
  }
  return out;
}
const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
/** The cache key for a type-1 sentence's wording. */
export const wordingKey = (a: string, b: string, stepId: string) => hash(`${a}\n${b}\n${stepId}`);
const short = (commit: string) => commit.slice(0, 7);
const base = (file: string) => file.split('/').pop() ?? file;
const listOf = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
/** At most `max` names, then "and N more". */
export function capped(names: string[], max: number = BUDGET.dependents): string {
  return names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : listOf(names);
}
const WORD = /[a-z0-9]+/g;
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'your', 'make', 'add', 'fix']);
export const wordsOf = (text: string) =>
  new Set(
    (text.toLowerCase().match(WORD) ?? [])
      .filter((word) => word.length >= 3 && !STOP.has(word))
      .map((word) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word)),
  );

interface CardState {
  hash: string;
  start: number;
  end: number;
  // The module-level data it reads, and where.
  data: StepCard['data'];
}

/** The evidence for one session's chain of snapshots (turn 0, the "before", first). */
export async function evidence(input: {
  chain: Snapshot[];
  events: AgentEvent[];
  source: Source;
  map: StepMap;
  wording?: Wording;
}): Promise<EvidenceResult> {
  const { source, map, events } = input;
  const chain = [...input.chain].sort((a, b) => a.turn - b.turn || a.ts - b.ts);
  const first = chain[0];
  if (!first) return { versions: [], sentences: [] };
  const last = chain.at(-1) as Snapshot;
  const at = new Map(chain.map((snapshot) => [snapshot.commit, snapshot]));
  const changeCache = new Map<string, Promise<FileChange[]>>();
  const changes = (a: string, b: string) => {
    const key = `${a}..${b}`;
    if (!changeCache.has(key)) changeCache.set(key, a === b ? Promise.resolve([]) : source.changes(a, b));
    return changeCache.get(key) as Promise<FileChange[]>;
  };
  // Every file the chain touched, and every step in those files.
  const touched = new Set<string>();
  for (let i = 1; i < chain.length; i++)
    for (const change of await changes((chain[i - 1] as Snapshot).commit, (chain[i] as Snapshot).commit))
      touched.add(change.file);
  // A touched file's text, symbols and module-level data at a snapshot.
  const parsed = new Map<string, Promise<{ text?: string; symbols: CodeSymbol[]; data: DataBlock[] }>>();
  const parse = (commit: string, file: string) => {
    const key = `${commit}:${file}`;
    if (!parsed.has(key))
      parsed.set(
        key,
        (async () => {
          const text = await source.read(commit, file);
          if (text === undefined) return { symbols: [], data: [] };
          const symbols = await map.symbols(file, text);
          return {
            text,
            symbols,
            data: touched.has(file) ? dataBlocks(file, text, symbols, stepSymbols(map, file)) : [],
          };
        })(),
      );
    return parsed.get(key) as Promise<{ text?: string; symbols: CodeSymbol[]; data: DataBlock[] }>;
  };
  // Data that changed anywhere in the chain, and the files outside it whose steps may read it.
  const changedData: { file: string; name: string }[] = [];
  for (const file of touched) {
    const seen = new Map<string, Set<string>>();
    for (const snapshot of chain)
      for (const block of (await parse(snapshot.commit, file)).data)
        seen.set(block.name, (seen.get(block.name) ?? new Set()).add(block.card));
    for (const [name, cards] of seen) if (cards.size > 1) changedData.push({ file, name });
  }
  const readers = await readerFiles(map, touched, changedData, (file) => source.read(last.commit, file));
  const files = [...touched, ...readers].sort();
  const stepsOf = new Map(files.map((file) => [file, map.steps(file)]));
  const allSteps = new Map([...stepsOf.values()].flat().map((step) => [step.id, step]));

  // Each step's card at a snapshot: its code and the data it reads.
  const states = new Map<string, Promise<Map<string, CardState>>>();
  const stateAt = (commit: string) => {
    if (!states.has(commit))
      states.set(
        commit,
        (async () => {
          const out = new Map<string, CardState>();
          const data: DataBlock[] = [];
          for (const file of touched) data.push(...(await parse(commit, file)).data);
          for (const file of files) {
            const steps = stepsOf.get(file) ?? [];
            if (!steps.length) continue;
            const { text, symbols } = await parse(commit, file);
            if (text === undefined) continue;
            for (const [id, card] of stepCards(file, text, symbols, steps, data))
              out.set(id, { hash: hash(card.card), start: card.start, end: card.end, data: card.data });
          }
          return out;
        })(),
      );
    return states.get(commit) as Promise<Map<string, CardState>>;
  };
  const cardDiff = async (a: string, b: string) => {
    const [x, y] = await Promise.all([stateAt(a), stateAt(b)]);
    return [...allSteps.keys()].filter((id) => x.get(id)?.hash !== y.get(id)?.hash).sort();
  };
  const signature = async (commit: string) =>
    hash(
      [...(await stateAt(commit)).entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, state]) => `${id}=${state.hash}`)
        .join('\n'),
    );

  // Test runs, and whether one in a window flipped the result of the run before it.
  const tests = events
    .filter(
      (event) =>
        event.kind === 'run' &&
        event.exit !== undefined &&
        (event.isTest || parseTestOutput(event.outputTail ?? '').passed !== undefined),
    )
    .sort((a, b) => a.ts - b.ts);
  const flipped = (from: number, to: number) =>
    tests.some((run, index) => {
      if (run.ts <= from || run.ts > to || index === 0) return false;
      return runPassed(run) !== runPassed(tests[index - 1] as AgentEvent);
    });

  // Who touched a file in a window: the sessions whose edit calls name it.
  const agentOf = new Map(events.map((event) => [event.sessionId.split('~')[0], event.agent]));
  const edits = (file: string, from: number, to: number) =>
    events.filter((event) => event.kind === 'edit' && event.file === file && event.ts > from && event.ts <= to);
  const whoTouched = (file: string, from: number, to: number) => {
    const sessions = [...new Set(edits(file, from, to).map((event) => event.sessionId.split('~')[0] as string))];
    if (!sessions.length) return undefined;
    return sessions.length > 1 ? 'both' : (agentOf.get(sessions[0] as string) ?? 'agent');
  };
  const tsOf = (commit: string) => at.get(commit)?.ts ?? 0;

  // --- versions ---
  const versions: (Version & { sig: string })[] = [];
  const lineOf = (steps: string[]) =>
    `Changed ${capped(
      uniqueNames(steps.map((id) => allSteps.get(id) ?? ({ id, what: id, symbol: id } as StepInfo))),
      2,
    )}.`;
  const agentsOf = async (from: string, to: string) => {
    const names = new Set<string>();
    for (const change of await changes(from, to)) {
      const who = whoTouched(change.file, tsOf(from), tsOf(to));
      if (who) names.add(who);
    }
    return [...names].sort();
  };
  const push = async (to: string, turns: number[], reason: Version['reason']) => {
    const sig = await signature(to);
    // Back to an earlier version's cards: everything since was undone.
    const same = versions.findIndex((version) => version.sig === sig);
    if (same >= 0) {
      versions.length = same + 1;
      return;
    }
    const from = (versions.at(-1) as Version).to;
    const steps = await cardDiff(from, to);
    versions.push({
      id: short(to),
      from,
      to,
      turns,
      steps,
      reason,
      line: lineOf(steps),
      agents: await agentsOf(from, to),
      sig,
    });
  };
  versions.push({
    id: short(first.commit),
    from: first.commit,
    to: first.commit,
    turns: [first.turn],
    steps: [],
    reason: 'before',
    line: '',
    agents: [],
    sig: await signature(first.commit),
  });
  let group: Snapshot[] = [];
  const close = async (reason: Version['reason']) => {
    const end = group.at(-1);
    if (!end) return;
    const previous = versions.at(-1) as Version & { sig: string };
    const net = await cardDiff(previous.to, end.commit);
    if (net.length)
      await push(
        end.commit,
        group.map((snapshot) => snapshot.turn),
        reason,
      );
    else if (previous.reason !== 'before') {
      // Nothing new on any card: these turns end the version before (same cards, later tree).
      previous.to = end.commit;
      previous.id = short(end.commit);
      previous.turns.push(...group.map((snapshot) => snapshot.turn));
    }
    group = [];
  };
  for (let i = 1; i < chain.length; i++) {
    const turn = chain[i] as Snapshot;
    const prev = chain[i - 1] as Snapshot;
    if (group.length && (turn.prompt ?? '') !== (prev.prompt ?? '')) await close('prompt');
    group.push(turn);
    if ((await cardDiff(prev.commit, turn.commit)).length) await close('card');
    else if (flipped(prev.ts, turn.ts)) await close('test');
  }
  await close('final');

  // --- the note (scope: before → final) ---
  const A = first.commit;
  const B = (versions.at(-1) as Version).to === A ? last.commit : (versions.at(-1) as Version).to;
  const net = await cardDiff(A, B);
  const finalChanges = await changes(A, B);
  const [stateA, stateB] = [await stateAt(A), await stateAt(B)];
  const refs = (list: AgentEvent[]) =>
    list.map((event) => ({ eventId: event.id, file: event.logRef.file, line: event.logRef.line }));
  const name = (agent: string | undefined) =>
    agent === 'both' ? 'Two agents' : (AGENT_NAMES[agent as keyof typeof AGENT_NAMES] ?? agent ?? 'An agent');
  const sentences: NoteSentence[] = [];
  // Every quote and log line is this session's own (its helpers' too): another session's
  // words are never put on this one.
  const sessionId = first.session;
  const own = events.filter((event) => event.sessionId.split('~')[0] === sessionId);
  const ownEdits = (file: string, from: number, to: number) =>
    own.filter((event) => event.kind === 'edit' && event.file === file && event.ts > from && event.ts <= to);

  // Type 1: what behaves differently now; only where a hunk lies inside the step. First
  // changed, first told.
  const firstSeen = (id: string) => versions.findIndex((version) => version.steps.includes(id));
  const order = [...net].sort((a, b) => (firstSeen(a) + 1 || 99) - (firstSeen(b) + 1 || 99) || a.localeCompare(b));
  const changedParts = new Map<string, { step: StepInfo; agent?: string; refs: LogRef[] }>();
  const hits = (file: string, a?: { start: number; end: number }, b?: { start: number; end: number }) =>
    !!finalChanges
      .find((item) => item.file === file)
      ?.hunks.some(
        (hunk) =>
          (b && hunk.bStart <= b.end && hunk.bStart + Math.max(hunk.bLines, 1) - 1 >= b.start) ||
          (a && hunk.aStart <= a.end && hunk.aStart + Math.max(hunk.aLines, 1) - 1 >= a.start),
      );
  for (const id of order) {
    const step = allSteps.get(id) as StepInfo;
    const x = stateA.get(id),
      y = stateB.get(id);
    // A hunk inside the step, or inside data it reads (then that file's edits are the evidence).
    const read = [...(x?.data ?? []), ...(y?.data ?? [])];
    const dataFile = read.find((block) =>
      hits(
        block.file,
        x?.data.find((other) => other.file === block.file && other.name === block.name),
        y?.data.find((other) => other.file === block.file && other.name === block.name),
      ),
    )?.file;
    const file = hits(step.file, x, y) ? step.file : dataFile;
    if (!file) continue;
    const list = ownEdits(file, tsOf(A), tsOf(B));
    const agent = whoTouched(file, tsOf(A), tsOf(B));
    const key = wordingKey(A, B, id);
    const where = `${map.partName(step.part)} › ${map.stageName(step.part, step.stage)}`;
    const kind = !x ? 'added' : !y ? 'removed' : 'changed';
    sentences.push({
      type: 1,
      text: input.wording?.get(key) ?? typeOneText(name(agent), [{ step, change: kind }], where),
      evidence: { snapshotA: A, snapshotB: B, logRefs: refs(list) },
      stepId: id,
      part: step.part,
      ...(agent ? { agent } : {}),
      key,
    });
    if (!changedParts.has(step.part))
      changedParts.set(step.part, { step, ...(agent ? { agent } : {}), refs: refs(list) });
  }

  // Type 2: what else uses a changed part, and was neither opened nor checked.
  const opened = new Set(
    events
      .filter((event) => (event.kind === 'read' || event.kind === 'edit') && event.file && event.ts <= tsOf(B))
      .flatMap((event) => map.partsOf(event.file as string)),
  );
  const users = [...changedParts.entries()]
    .map(([part, info]) => ({
      part,
      info,
      names: map
        .dependents(part)
        .filter((other) => !changedParts.has(other) && !opened.has(other))
        .map((other) => map.partName(other))
        .sort(),
    }))
    .filter((entry) => entry.names.length)
    .sort((a, b) => b.names.length - a.names.length || a.part.localeCompare(b.part));
  const most = users[0];
  if (most)
    sentences.push({
      type: 2,
      text: `${capped(most.names)} ${most.names.length === 1 ? 'uses' : 'use'} ${map.partName(most.part)}. ${most.names.length === 1 ? 'It was' : 'None of them were'} opened or checked.`,
      evidence: { snapshotA: A, snapshotB: B, logRefs: most.info.refs },
      part: most.part,
      names: most.names,
    });

  // Type 3: a changed part the request never named, when it named another changed part.
  const prompts = own.filter((event) => event.kind === 'prompt' && event.ts <= tsOf(B) && event.text);
  const asked = wordsOf(prompts.map((event) => event.text).join(' '));
  const named = (part: string, stage: string) =>
    [...wordsOf(`${map.partName(part)} ${map.stageName(part, stage)}`)].some((word) => asked.has(word));
  const parts = [...changedParts.values()];
  if (parts.some(({ step }) => named(step.part, step.stage))) {
    const beyond = parts.find(({ step }) => !named(step.part, step.stage));
    const request = prompts.at(-1);
    if (beyond && request) {
      // Where it decided: its own words before its first edit there that name the file,
      // the part or the stage (none found: no quote).
      const firstEdit = ownEdits(beyond.step.file, tsOf(A), tsOf(B))[0];
      const about = wordsOf(
        `${map.partName(beyond.step.part)} ${map.stageName(beyond.step.part, beyond.step.stage)} ${cardWords(beyond.step)}`,
      );
      const fileName = base(beyond.step.file).toLowerCase();
      const said = firstEdit
        ? [...own]
            .filter((event) => event.kind === 'claim' && event.text && event.ts <= firstEdit.ts && event.ts > tsOf(A))
            .reverse()
            .find((event) => {
              const text = (event.text ?? '').toLowerCase();
              return text.includes(fileName) || [...wordsOf(text)].some((word) => about.has(word));
            })
        : undefined;
      const quote = said
        ? split(said.text ?? '').find((sentence) => {
            const text = sentence.toLowerCase();
            return text.includes(fileName) || [...wordsOf(text)].some((word) => about.has(word));
          })
        : undefined;
      const where = versions.find((version) => version.steps.includes(beyond.step.id));
      sentences.push({
        type: 3,
        text: `You asked for “${(split(request.text ?? '')[0] ?? '').replace(/[.!]+$/, '')}”. ${name(beyond.agent)} also changed ${map.partName(beyond.step.part)} › ${map.stageName(beyond.step.part, beyond.step.stage)}.`,
        evidence: {
          snapshotA: A,
          snapshotB: B,
          logRefs: [...refs([request]), ...(said ? refs([said]) : []), ...beyond.refs],
        },
        part: beyond.step.part,
        ...(beyond.agent ? { agent: beyond.agent } : {}),
        ...(where ? { anchor: where.to } : {}),
        ...(said && quote
          ? {
              quote: {
                text: quote.trim().slice(0, 300),
                log: { eventId: said.id, file: said.logRef.file, line: said.logRef.line },
              },
            }
          : {}),
      });
    }
  }

  // Type 4: it said it would come back to something, and the file did not change after.
  const view = sessionView(sessionId, own);
  for (const promise of sentencesOf(view).filter((item) => item.kind === 'promise')) {
    const said = [...chain].reverse().find((snapshot) => snapshot.ts <= promise.ts) ?? first;
    // A file it named did not change after; a test it promised: no test file changed after.
    const kept = (change: FileChange) => (promise.file ? change.file === promise.file : view.isTest(change.file));
    if ((await changes(said.commit, B)).some(kept)) continue;
    const after = versions.find((version) => tsOf(version.to) >= said.ts) ?? versions[0];
    sentences.push({
      type: 4,
      text: promise.text,
      ...(after ? { anchor: after.to } : {}),
      evidence: {
        snapshotA: said.commit,
        snapshotB: B,
        logRefs: promise.log.map((line) => ({ eventId: line.eventId, file: line.file, line: line.line })),
      },
      ...(promise.file && map.partsOf(promise.file)[0] ? { part: map.partsOf(promise.file)[0] } : {}),
      agent: promise.agent,
    });
    break;
  }

  // Budgets, in priority order (types 1 → 5); no evidence, no sentence.
  const backed = sentences.filter(
    (sentence) => sentence.evidence.snapshotA && sentence.evidence.snapshotB && sentence.evidence.logRefs.length,
  );
  const chosen: NoteSentence[] = [];
  for (const type of [1, 2, 3, 4, 5] as NoteType[]) {
    const room = type === 1 ? BUDGET.type1 : BUDGET.perType;
    chosen.push(...backed.filter((sentence) => sentence.type === type).slice(0, room));
  }

  // More than 6 versions: merge the smallest into the next, never Before, Final, or one a
  // type-3/4 sentence is about.
  const anchored = new Set(
    chosen
      .filter((sentence) => sentence.type === 3 || sentence.type === 4)
      .flatMap((sentence) =>
        versions
          .filter((version) => version.steps.some((id) => allSteps.get(id)?.part === sentence.part))
          .map((version) => version.to),
      ),
  );
  while (versions.length > BUDGET.versions) {
    const candidates = versions
      .map((version, index) => ({ version, index }))
      .filter(({ index, version }) => index > 0 && index < versions.length - 1 && !anchored.has(version.to))
      .sort((a, b) => a.version.steps.length - b.version.steps.length || a.index - b.index);
    const pick = candidates[0];
    if (!pick) break;
    const next = versions[pick.index + 1] as Version & { sig: string };
    next.from = pick.version.from;
    next.turns = [...pick.version.turns, ...next.turns];
    next.steps = await cardDiff(next.from, next.to);
    next.line = lineOf(next.steps);
    next.agents = await agentsOf(next.from, next.to);
    versions.splice(pick.index, 1);
  }

  // Everything else that changed: one line.
  const carded = new Set(
    net.flatMap((id) => [
      allSteps.get(id)?.file,
      ...[...(stateA.get(id)?.data ?? []), ...(stateB.get(id)?.data ?? [])].map((block) => block.file),
    ]),
  );
  const rest = finalChanges.map((change) => change.file).filter((file) => !carded.has(file));
  const finals = versions.map(({ sig: _sig, ...version }) => version);
  const changedSteps = [...new Set(finals.flatMap((version) => version.steps))];
  const code: Record<string, Record<string, string>> = {};
  for (const [index, version] of finals.entries()) {
    const state = await stateAt(version.to);
    for (const id of index === 0 ? changedSteps : version.steps) {
      const step = allSteps.get(id);
      const at = state.get(id);
      const text = step && at ? await source.read(version.to, step.file) : undefined;
      if (!step || !at || text === undefined) continue;
      const own = code[version.to] ?? {};
      own[id] = text
        .split('\n')
        .slice(at.start - 1, at.end)
        .join('\n');
      code[version.to] = own;
    }
  }
  return {
    versions: finals,
    sentences: chosen.slice(0, BUDGET.sentences),
    ...(rest.length ? { alsoChanged: `Also changed: ${capped(rest.map(base))}.` } : {}),
    steps: Object.fromEntries(changedSteps.map((id) => [id, allSteps.get(id) as StepInfo])),
    code,
  };
}

/**
 * Retention's boundaries (capture.ts gc): the snapshots that start or end one of a session's
 * versions, from the map's steps and the session's events. No map: undefined (gc then keeps
 * every snapshot whose tree changed).
 */
export function versionBoundaries(
  source: Source,
  map: StepMap | undefined,
  events: (session: string) => AgentEvent[] = () => [],
): ((chain: Snapshot[]) => Promise<string[] | undefined>) | undefined {
  if (!map) return undefined;
  return async (chain) => {
    const session = chain[0]?.session;
    if (!session) return undefined;
    const { versions } = await evidence({ chain, events: events(session), source, map });
    return [...new Set(versions.flatMap((version) => [version.from, version.to]))];
  };
}
