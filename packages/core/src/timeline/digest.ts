// What the timeline says about a commit (DESIGN.md v5 "Main screen rules"): one sentence on
// what behaves differently, from its step cards only (the type-1 generator, or the model's
// words cached by commit and steps); for a commit from an agent session, three rows (You
// asked, It decided, It left) and, when the log has a test run after the last edit, what
// the tests did and did not cover. A commit with no agent log, or two that qualify, is
// "From the code only" with no rows. Code decides every fact; every sentence and row
// carries {sha, parent, snapshots?, logRefs}, and one without evidence is dropped.
import crypto from 'node:crypto';
import { sentences as split, stripCode } from '../agentwatch/claims.ts';
import { sentencesOf } from '../agentwatch/detect/sentences.ts';
import { AGENT_NAMES, runPassed, sessionView } from '../agentwatch/detect/view.ts';
import { parseTestOutput } from '../agentwatch/parsers/commands.ts';
import type { AgentEvent } from '../agentwatch/types.ts';
import { type StepInfo, typeOneText } from '../history/evidence.ts';
import { AFTER_MS } from './match.ts';
import type { CommitCards, LogRef, TimelineCommit, TimelineSession } from './types.ts';

export const CODE_ONLY = 'From the code only. No agent log for this commit.';
// One sentence per commit, three session rows, at most eight rows in a filtered list.
export const BUDGET = { rows: 3, list: 8 } as const;
const ASKED_CHARS = 120;

export interface DigestEvidence {
  sha: string;
  parent: string;
  snapshots?: string[];
  logRefs: LogRef[];
}
export interface DigestRow {
  label: 'You asked' | 'It decided' | 'It left';
  text: string;
  evidence: DigestEvidence;
}
export interface CommitDigest {
  sha: string;
  parent: string;
  small: boolean;
  // Absent for a small commit (no step card changed).
  sentence?: { text: string; key: string; steps: string[]; evidence: DigestEvidence };
  // CODE_ONLY when no session (or two) matched.
  codeOnly?: string;
  rows: DigestRow[];
  tests?: { text: string; files: string[]; evidence: DigestEvidence };
}
export interface StepNames {
  partName(part: string): string;
  stageName(part: string, stage: string): string;
}

const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
/** The model wording's cache key: the commit and the steps its sentence is about. */
export const commitKey = (sha: string, steps: string[]) => hash(`commit\n${sha}\n${[...steps].sort().join(',')}`);
const ref = (event: AgentEvent): LogRef => ({ file: event.logRef.file, line: event.logRef.line });
const cut = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : line;
};
const STOP = new Set(
  'the and for with from into that this then than your have will would should could make made also just only them they their there here what when which while about after before over under such each every some more most other were been being does done change changes changed update updated file files code function test tests line lines step steps part fix fixed sure want need like using used please okay well yeah assume assumed assuming decide decided deciding chose choose choosing opted picked settled going instead rather default defaults'.split(
    ' ',
  ),
);
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? [])
      .filter((word) => word.length >= 4 && !STOP.has(word))
      .map((word) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word)),
  );

// "It decided": a sentence of its own that states a choice (an assumption, a decision, an
// "instead of", an "also … too").
const DECIDED = [
  /\bassum(?:e|ed|ing)\b/i,
  /\b(?:decid(?:e|ed|ing)|chose|choose|choosing|opt(?:ed|ing)? for|went with|go with|going with|settled on|picked)\b/i,
  /\b(?:instead of|rather than|by default|defaults? to)\b/i,
  /\b(?:i'?ll|i will|we'?ll|we will|i'?m going to)\s+also\b/i,
  /\b(?:i|we)\b.*\b(?:too|as well)[.!]?$/i,
];
// Words of the code itself, never "the new word" of a change.
const KEYWORDS = new Set(
  'const function return await async export import from class interface type enum else elif while break continue switch case default throw catch finally yield lambda self this super true false null none undefined public private static void string number boolean object array record promise'.split(
    ' ',
  ),
);
const PRONOUN = /\b(?:it|this|that|they|them|these|those)\b/i;
const NEGATED = /\b(?:not|n't|never|won't|without)\b[^.]{0,20}\b(?:assum|decid|chose|choose)/i;

/**
 * The digest of one commit. `events` are the matched session's log events; `read` gives a
 * file's text at a commit (the test files a run touched, for the "none of them use" check).
 */
export async function commitDigest(input: {
  commit: TimelineCommit;
  cards: CommitCards;
  steps: (id: string) => StepInfo | undefined;
  names: StepNames;
  session?: TimelineSession;
  events?: AgentEvent[];
  wording?: { get(key: string): string | undefined };
  read?: (sha: string, path: string) => Promise<string | undefined>;
  isTest?: (path: string) => boolean;
}): Promise<CommitDigest> {
  const { commit, cards, session, names } = input;
  const base: DigestEvidence = { sha: commit.sha, parent: cards.parent, logRefs: [] };
  const snapshots = commit.match?.evidence.snapshot ? [commit.match.evidence.snapshot] : undefined;
  const matched = !!session && commit.match?.session === session.id;
  const events = matched ? [...(input.events ?? [])].sort((a, b) => a.ts - b.ts || a.seq - b.seq) : [];
  const until = commit.commitTime + AFTER_MS;
  const upTo = events.filter((event) => event.ts <= until);
  const changed = new Set(commit.paths.flatMap((entry) => [entry.path, ...(entry.from ? [entry.from] : [])]));
  const edits = upTo.filter((event) => event.kind === 'edit' && event.file);
  const ownEdits = edits.filter((event) => changed.has(event.file as string));

  // The sentence: what behaves differently, from the step cards (small: none).
  let sentence: CommitDigest['sentence'];
  const stepped = cards.steps
    .map((change) => ({ change, step: input.steps(change.stepId) }))
    .filter((item): item is { change: (typeof cards.steps)[number]; step: StepInfo } => !!item.step);
  if (!cards.small && stepped.length) {
    const ids = stepped.map((item) => item.step.id);
    const key = commitKey(commit.sha, ids);
    const parts = [...new Set(stepped.map((item) => item.step.part))];
    const stages = [...new Set(stepped.map((item) => `${item.step.part}/${item.step.stage}`))];
    const first = stepped[0]?.step as StepInfo;
    const where =
      stages.length === 1
        ? `${names.partName(first.part)} › ${names.stageName(first.part, first.stage)}`
        : parts.length === 1
          ? names.partName(first.part)
          : parts.slice(0, 2).map(names.partName).join(' and ') +
            (parts.length > 2 ? ` and ${parts.length - 2} more` : '');
    const who = matched
      ? (AGENT_NAMES[session?.agent as keyof typeof AGENT_NAMES] ?? session?.agent ?? 'An agent')
      : commit.author.name || 'Someone';
    sentence = {
      text:
        input.wording?.get(key) ??
        typeOneText(
          who,
          stepped.map(({ change, step }) => ({
            step,
            change: change.before === undefined ? 'added' : change.after === undefined ? 'removed' : 'changed',
          })),
          where,
        ),
      key,
      steps: ids,
      evidence: { ...base, ...(snapshots ? { snapshots } : {}), logRefs: ownEdits.map(ref) },
    };
  }
  if (!matched)
    return {
      sha: commit.sha,
      parent: cards.parent,
      small: cards.small,
      ...(sentence ? { sentence } : {}),
      codeOnly: CODE_ONLY,
      rows: [],
    };

  const evidence = (list: AgentEvent[]): DigestEvidence => ({
    ...base,
    ...(snapshots ? { snapshots } : {}),
    logRefs: list.map(ref),
  });
  const rows: DigestRow[] = [];
  // You asked: the request the commit's edits answer (the last prompt before its last one).
  const lastOwn = ownEdits.at(-1) ?? edits.at(-1);
  const prompt = upTo
    .filter((event) => event.kind === 'prompt' && event.text && (!lastOwn || event.ts <= lastOwn.ts))
    .at(-1);
  if (prompt)
    rows.push({
      label: 'You asked',
      text: `“${cut(prompt.text as string, ASKED_CHARS)}”`,
      evidence: evidence([prompt]),
    });
  // It decided: its own sentence stating a choice, with a word the request did not have,
  // followed by an edit to a path this commit changed. Without such a line, no row.
  const asked = words(
    upTo
      .filter((event) => event.kind === 'prompt' && event.text)
      .map((event) => event.text)
      .join(' '),
  );
  const decided = (() => {
    for (const claim of upTo.filter(
      (event) => event.kind === 'claim' && event.text && (!prompt || event.ts >= prompt.ts),
    )) {
      const edit = ownEdits.find((event) => event.ts >= claim.ts);
      if (!edit) continue;
      const parts = split(stripCode(claim.text as string));
      for (const [index, said] of parts.entries()) {
        if (said.trim().endsWith('?') || NEGATED.test(said) || !DECIDED.some((pattern) => pattern.test(said))) continue;
        // "I'll assume it should be eligible too": the sentence before says what "it" is.
        const whole = index > 0 && PRONOUN.test(said) ? `${parts[index - 1]?.trim()} ${said.trim()}` : said.trim();
        if (![...words(whole)].some((word) => !asked.has(word))) continue;
        return { said: whole, claim, edit };
      }
    }
    return undefined;
  })();
  if (decided)
    rows.push({
      label: 'It decided',
      text: `“${cut(decided.said, 240).replace(/^["“]|["”]$/g, '')}”`,
      evidence: evidence([decided.claim, decided.edit]),
    });
  // It left: a stated follow-up with no later edit to that file in the log (the agent
  // view's promise reading); otherwise "Nothing.", resting on the log read up to the commit.
  const promise = sentencesOf(sessionView(session.id, upTo)).find((item) => item.kind === 'promise');
  const own = promise?.log.find((line) => line.what === 'Its own words');
  if (promise && own?.words) {
    const said = own.words.replace(/^["“]|["”]$/g, '').replace(/[.!]+$/, '');
    rows.push({
      label: 'It left',
      text: `It said “${cut(said, 200)}.” It didn't.`,
      evidence: {
        ...base,
        ...(snapshots ? { snapshots } : {}),
        logRefs: promise.log.map((line) => ({ file: line.file, line: line.line })),
      },
    });
  } else {
    const last = upTo.at(-1);
    if (last) rows.push({ label: 'It left', text: 'Nothing.', evidence: evidence([last]) });
  }

  // The test line: a test run after the last edit, what it ran, and (only when grepping the
  // test files it touched proves it) the new word none of them use.
  let tests: CommitDigest['tests'];
  const lastEdit = edits.at(-1);
  const run = upTo
    .filter((event) => event.kind === 'run' && event.exit !== undefined && (!lastEdit || event.ts > lastEdit.ts))
    .filter((event) => event.isTest || parseTestOutput(event.outputTail ?? '').passed !== undefined)
    .at(-1);
  if (run && lastEdit) {
    const counts = parseTestOutput(run.outputTail ?? '');
    const passed = runPassed(run);
    const isTest = input.isTest ?? (() => true);
    const named = [
      ...new Set(
        [...(run.cmd ?? '').split(/\s+/), ...(run.outputTail ?? '').split(/\s+/)]
          .map((token) => token.replace(/^\.\//, '').replace(/[:,;)]+$/, ''))
          .filter((token) => /^[\w@./-]+\.\w{1,5}$/.test(token) && isTest(token)),
      ),
    ].sort();
    const files: string[] = [];
    const texts: string[] = [];
    for (const file of named) {
      const text = await input.read?.(commit.sha, file);
      if (text === undefined) continue;
      files.push(file);
      texts.push(text);
    }
    const where = files.length
      ? ` in ${files
          .slice(0, 2)
          .map((file) => file.split('/').pop())
          .join(' and ')}${files.length > 2 ? ` and ${files.length - 2} more` : ''}`
      : '';
    const n = counts.passed ?? 0;
    const said =
      passed === true
        ? counts.passed !== undefined
          ? `${n} ${n === 1 ? 'test' : 'tests'}${where} ran and passed.`
          : `The tests${where} ran and passed.`
        : passed === false
          ? counts.failed !== undefined
            ? `${counts.failed} of the tests${where} failed${counts.passed !== undefined ? `, ${n} passed` : ''}.`
            : `The tests${where} ran and failed (exit ${run.exit}).`
          : '';
    // A word the changed steps' cards have now and did not before, that no test file has.
    // Not a keyword of the language; a word the request or the agent used comes first.
    const fresh = [...words(stepped.map(({ change }) => change.after ?? '').join(' '))].filter(
      (word) => !KEYWORDS.has(word) && !words(stepped.map(({ change }) => change.before ?? '').join(' ')).has(word),
    );
    const talked = words(
      upTo
        .filter((event) => (event.kind === 'prompt' || event.kind === 'claim') && event.text)
        .map((event) => event.text)
        .join(' '),
    );
    const ranked = [...fresh.filter((word) => talked.has(word)), ...fresh.filter((word) => !talked.has(word))];
    const unused = files.length
      ? ranked.find((word) => texts.every((text) => !new RegExp(`\\b${word}`, 'i').test(text)))
      : undefined;
    if (said)
      tests = {
        text: `${said}${unused ? ` None of them use “${unused}”.` : ''}`,
        files,
        evidence: evidence([run]),
      };
  }
  const kept = rows.filter((row) => row.evidence.logRefs.length).slice(0, BUDGET.rows);
  return {
    sha: commit.sha,
    parent: cards.parent,
    small: cards.small,
    ...(sentence ? { sentence } : {}),
    rows: kept,
    ...(tests ? { tests } : {}),
  };
}

/** A filtered list: newest first, one sentence a row, at most eight (small commits have none). */
export function listRows(
  items: { commit: TimelineCommit; digest: CommitDigest }[],
  max: number = BUDGET.list,
): { rows: { sha: string; ts: number; text: string; codeOnly: boolean }[]; total: number } {
  const all = items
    .filter((item) => item.digest.sentence)
    .sort((a, b) => b.commit.commitTime - a.commit.commitTime || a.commit.sha.localeCompare(b.commit.sha))
    .map((item) => ({
      sha: item.commit.sha,
      ts: item.commit.commitTime,
      text: item.digest.sentence?.text as string,
      codeOnly: !!item.digest.codeOnly,
    }));
  return { rows: all.slice(0, max), total: all.length };
}
