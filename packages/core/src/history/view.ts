// The versions view of one agent session (DESIGN.md v4, Level 1 and 2; states.png): its
// versions with their short snapshot ids and one sentence each, one line per arrow, and
// for each arrow at most 6 log lines and the real `git diff A..B`, cut at 40 lines (the
// rest opens as the full diff). Built from evidence.ts; code decides every word here.
import { runPassed } from '../agentwatch/detect/view.ts';
import { parseTestOutput } from '../agentwatch/parsers/commands.ts';
import type { AgentEvent, Sentence } from '../agentwatch/types.ts';
import type { Snapshot } from './capture.ts';
import {
  type EvidenceResult,
  evidence,
  type Source,
  type StepInfo,
  type StepMap,
  uniqueNames,
  type Wording,
} from './evidence.ts';
import { versionKey, type WordsInput } from './words.ts';

export const LOG_LINES = 6;
export const DIFF_LINES = 40;
const NOTES = 3;
// The mini map on each card: the parts the session changed, a bar per changed step.
const MAP_PARTS = 3;
const MAP_STEPS = 4;
const DEPENDENTS = 4;

export interface ViewLine {
  ts: number;
  what: string;
  words?: string;
  // Where it is in the agent's log.
  log: { file: string; line: number };
}
export interface VersionCard {
  id: string;
  commit: string;
  ts: number;
  before: boolean;
  final: boolean;
  // What the product does at this version: the model's words when it has answered.
  line: string;
  // The steps this version changed (lit on its mini map).
  steps: string[];
}
export interface Arrow {
  from: string;
  to: string;
  fromId: string;
  toId: string;
  start: number;
  end: number;
  line: string;
  log: ViewLine[];
  diff: { text: string; more: number; files: number };
}
export interface VersionNote {
  // The version it is about (0 = Before): "where it decided" sits on the arrow into it, an
  // item that needs you under it.
  version: number;
  ts: number;
  text: string;
  // beyond: where it decided (type 3); left: a promise it did not keep; need: any other item
  // that needs you. left and need are the agent view's own list (needs.ts), nothing more.
  kind: 'beyond' | 'left' | 'need';
  // The item's id (left, need).
  id?: string;
  // Its own words where it decided (type 3), and their log line.
  quote?: { text: string; line: number };
}
export interface VersionsView {
  session: { id: string; agent: string; title: string; from: number; to: number };
  asked?: string;
  // The parts the session changed, by name (for the title) and for each card's mini map.
  parts: { id: string; name: string; steps: { id: string; words: string }[] }[];
  versions: VersionCard[];
  arrows: Arrow[];
  notes: VersionNote[];
  dependents?: { text: string; lead: string; names: string[]; more: number };
  alsoChanged?: string;
  last?: { ts: number; words: string };
  // For the model's words (requests.ts asks, then drops this before the view is sent).
  words?: WordsInput;
}

const base = (file: string) => file.split('/').pop() ?? file;
const AGENT: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
};
const oneLine = (text: string | undefined, max = 240) => {
  const line = (text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const list = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
const isTest = (event: AgentEvent) =>
  event.kind === 'run' &&
  event.exit !== undefined &&
  (!!event.isTest || parseTestOutput(event.outputTail ?? '').passed !== undefined);
const outcome = (run: AgentEvent) => {
  const counts = parseTestOutput(run.outputTail ?? '');
  const passed = runPassed(run);
  if (passed) return counts.passed ? `${counts.passed} passed` : 'passed';
  return counts.failed ? `${counts.failed} failed` : `failed (exit ${run.exit})`;
};

// What happened in a window, as one line: what it read, changed and ran.
function arrowLine(events: AgentEvent[]): string {
  const read = [...new Set(events.filter((e) => e.kind === 'read' && e.file).map((e) => base(e.file as string)))];
  const changed = [...new Set(events.filter((e) => e.kind === 'edit' && e.file).map((e) => base(e.file as string)))];
  const tests = events.filter(isTest);
  const parts: string[] = [];
  if (read.length) parts.push(`Read ${list(read.slice(0, 3))}${read.length > 3 ? ` and ${read.length - 3} more` : ''}`);
  if (changed.length)
    parts.push(`changed ${list(changed.slice(0, 3))}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`);
  const last = tests.at(-1);
  if (last) parts.push(`ran ${oneLine(last.cmd?.split('\n')[0], 60)}: ${outcome(last)}`);
  else if (changed.length) parts.push('ran no tests after');
  const text = parts.join(', ');
  return text ? `${text[0]?.toUpperCase()}${text.slice(1)}.` : 'No reads, changes or runs in the log.';
}

// At most 6 log lines for an arrow: its changes and test runs first, then its words.
function arrowLog(events: AgentEvent[]): ViewLine[] {
  const rank = (event: AgentEvent) =>
    event.kind === 'edit' ? 0 : isTest(event) ? 1 : event.kind === 'prompt' ? 2 : event.kind === 'claim' ? 3 : 4;
  const picked = events
    .filter((event) => event.kind !== 'note' && (event.kind !== 'read' || !!event.file))
    .map((event, index) => ({ event, index }))
    .sort((a, b) => rank(a.event) - rank(b.event) || a.index - b.index)
    .slice(0, LOG_LINES)
    .sort((a, b) => a.index - b.index)
    .map(({ event }) => event);
  return picked.map((event) => {
    const log = { file: event.logRef.file, line: event.logRef.line };
    if (event.kind === 'edit') return { ts: event.ts, what: `Edited ${event.file}`, log };
    if (event.kind === 'run')
      return {
        ts: event.ts,
        what: `Ran ${oneLine(event.cmd?.split('\n')[0], 80)}${event.exit !== undefined ? `: ${isTest(event) ? outcome(event) : event.exit === 0 ? 'done' : `exit ${event.exit}`}` : ''}`,
        log,
      };
    if (event.kind === 'prompt') return { ts: event.ts, what: 'You asked', words: oneLine(event.text, 300), log };
    if (event.kind === 'claim') return { ts: event.ts, what: 'Its words', words: oneLine(event.text, 300), log };
    return { ts: event.ts, what: `Read ${event.file}`, log };
  });
}

/** One session's versions view, from its snapshots, the folder's agent events and the map. */
export async function versionsView(input: {
  session: { id: string; agent: string; title: string };
  chain: Snapshot[];
  events: AgentEvent[];
  source: Source & { diff(a: string, b: string, args?: string[]): Promise<string> };
  map: StepMap;
  wording?: Wording;
  // What needs you in this session (agentwatch/needs.ts): the agent view's panel list.
  needs?: Sentence[];
}): Promise<VersionsView> {
  const chain = [...input.chain].sort((a, b) => a.turn - b.turn);
  const result: EvidenceResult = await evidence({
    chain,
    events: input.events,
    source: input.source,
    map: input.map,
    ...(input.wording ? { wording: input.wording } : {}),
  });
  const tsOf = new Map(chain.map((snapshot) => [snapshot.commit, snapshot.ts]));
  const own = input.events
    .filter((event) => event.sessionId.split('~')[0] === input.session.id)
    .sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  // The steps the session changed, first changed first; their parts, for the mini maps.
  const changed = [...new Set(result.versions.flatMap((version) => version.steps))];
  const stepOf = (id: string) => result.steps?.[id];
  const words = (id: string) => (stepOf(id)?.what || stepOf(id)?.symbol || id).trim().replace(/[.\s]+$/, '');
  const partIds = [...new Set(changed.map((id) => stepOf(id)?.part).filter((part): part is string => !!part))];
  const parts = partIds.slice(0, MAP_PARTS).map((part) => ({
    id: part,
    name: input.map.partName(part),
    steps: changed
      .filter((id) => stepOf(id)?.part === part)
      .slice(0, MAP_STEPS)
      .map((id) => ({ id, words: words(id) })),
  }));
  // Before's sentence is about every step the session changed; each version's about its own.
  const keyOf = (index: number) => {
    const version = result.versions[index];
    if (!version) return '';
    return index === 0
      ? versionKey(version.to, version.to, changed)
      : versionKey(version.from, version.to, version.steps);
  };
  const namesOf = (ids: string[]) =>
    uniqueNames(ids.map((id) => stepOf(id) ?? ({ id, what: id, symbol: id } as StepInfo)));
  const quoted = (ids: string[]) => {
    const names = namesOf(ids);
    return names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : list(names);
  };
  const versions: VersionCard[] = result.versions.map((version, index) => {
    const about = index === 0 ? changed : version.steps;
    const fallback =
      index === 0
        ? changed.length
          ? `${quoted(changed)} as ${namesOf(changed).length === 1 ? 'it was' : 'they were'} before ${AGENT[input.session.agent] ?? input.session.agent} started.`
          : ''
        : version.line;
    return {
      id: version.id,
      commit: version.to,
      ts: tsOf.get(version.to) ?? 0,
      before: index === 0,
      final: index > 0 && index === result.versions.length - 1,
      line: (about.length ? input.wording?.get(keyOf(index)) : undefined) ?? fallback,
      steps: index === 0 ? [] : version.steps,
    };
  });
  // The version a snapshot belongs to: the first whose end is not before it.
  const versionAt = (commit: string | undefined, fallback: number) => {
    const ts = commit ? tsOf.get(commit) : undefined;
    if (ts === undefined) return fallback;
    const at = versions.findIndex((version) => version.ts >= ts);
    return at < 0 ? versions.length - 1 : at;
  };
  const arrows: Arrow[] = [];
  for (let index = 1; index < result.versions.length; index++) {
    const version = result.versions[index];
    if (!version) continue;
    const start = tsOf.get(version.from) ?? 0;
    const end = tsOf.get(version.to) ?? 0;
    const window = own.filter((event) => event.ts > start && event.ts <= end);
    const text = await input.source.diff(version.from, version.to, ['--no-ext-diff', '--no-renames']);
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    arrows.push({
      from: version.from,
      to: version.to,
      fromId: version.from.slice(0, 7),
      toId: version.id,
      start: window[0]?.ts ?? start,
      end: window.at(-1)?.ts ?? end,
      line: arrowLine(window),
      log: arrowLog(window),
      diff: {
        text: lines.slice(0, DIFF_LINES).join('\n'),
        more: Math.max(0, lines.length - DIFF_LINES),
        files: lines.filter((line) => line.startsWith('diff --git ')).length,
      },
    });
  }
  // Notes on the graph: where it decided (type 3), at the version it is about; then what
  // needs you, the agent view's own list, each at the version its time falls in.
  const logTs = new Map(input.events.map((event) => [`${event.logRef.file}:${event.logRef.line}`, event.ts]));
  const decided: VersionNote[] = result.sentences
    .filter((sentence) => sentence.type === 3)
    .map((sentence) => {
      const version = versionAt(sentence.anchor ?? sentence.evidence.snapshotA, 0);
      const said = sentence.quote ? logTs.get(`${sentence.quote.log.file}:${sentence.quote.log.line}`) : undefined;
      return {
        version,
        ts: said ?? versions[version]?.ts ?? 0,
        text: sentence.text,
        kind: 'beyond' as const,
        ...(sentence.quote ? { quote: { text: sentence.quote.text, line: sentence.quote.log.line } } : {}),
      };
    });
  // The version its time falls in (never Before: an item is about the work).
  const byTime = (ts: number) => {
    const at = versions.findIndex((version) => version.ts >= ts);
    return Math.min(versions.length - 1, Math.max(1, at < 0 ? versions.length - 1 : at));
  };
  const needs: VersionNote[] = (input.needs ?? []).map((sentence) => ({
    version: byTime(sentence.ts),
    ts: sentence.ts,
    text: sentence.text,
    kind: sentence.kind === 'promise' ? ('left' as const) : ('need' as const),
    id: sentence.id,
  }));
  const notes = [...decided, ...needs].slice(0, NOTES);
  const dependents = result.sentences.find((sentence) => sentence.type === 2);
  const dependentNames = dependents?.names ?? [];
  const asked = own.find((event) => event.kind === 'prompt' && event.text);
  // The model's input: each version's steps with their code at that version.
  const wordSteps = async (ids: string[], commit: string) =>
    Promise.all(
      ids.map(async (id) => {
        const step = stepOf(id);
        const code = result.code?.[commit]?.[id];
        return {
          id,
          words: words(id),
          where: step ? `${input.map.partName(step.part)} › ${input.map.stageName(step.part, step.stage)}` : '',
          ...(code !== undefined ? { code } : {}),
        };
      }),
    );
  const wordsInput: WordsInput = {
    agent: AGENT[input.session.agent] ?? input.session.agent,
    ...(asked ? { asked: oneLine(asked.text, 300) } : {}),
    versions: await Promise.all(
      result.versions.map(async (version, index) => ({
        key: keyOf(index),
        label: index === result.versions.length - 1 ? 'final' : `version ${index}`,
        before: index === 0,
        steps: await wordSteps(index === 0 ? changed : version.steps, version.to),
      })),
    ),
  };
  const last = [...own].reverse().find((event) => event.kind === 'claim' && !event.id.includes('~') && event.text);
  return {
    session: { ...input.session, from: chain[0]?.ts ?? 0, to: chain.at(-1)?.ts ?? 0 },
    ...(asked ? { asked: oneLine(asked.text, 300) } : {}),
    parts,
    versions,
    arrows,
    notes,
    ...(dependents?.part
      ? {
          dependents: {
            text: dependents.text,
            lead: `These also use ${input.map.partName(dependents.part)}. ${dependentNames.length === 1 ? 'It was' : 'None were'} opened or checked.`,
            names: dependentNames.slice(0, DEPENDENTS),
            more: Math.max(0, dependentNames.length - DEPENDENTS),
          },
        }
      : {}),
    ...(result.alsoChanged ? { alsoChanged: result.alsoChanged } : {}),
    ...(last ? { last: { ts: last.ts, words: oneLine(last.text, 300) } } : {}),
    words: wordsInput,
  };
}
