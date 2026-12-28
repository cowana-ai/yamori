// The sentences Yamori writes about a session from its log alone (types.ts SENTENCE_KINDS;
// detect/results.ts reads the code for the rest). Code decides; no model. When the log
// does not show something, nothing is written: a wrong sentence costs more than a missing
// one. Every sentence lists the log lines behind it.
import { sentences as split, stripCode } from '../claims.ts';
import { countsOf } from '../parsers/commands.ts';
import type { AgentEvent, LogLine, Sentence } from '../types.ts';
import {
  AGENT_NAMES,
  after,
  baseName,
  before,
  isCode,
  isConfig,
  lastBefore,
  quote,
  runPassed,
  type SessionView,
  sentenceId,
  words,
} from './view.ts';

export type Draft = Omit<Sentence, 'id' | 'sessionId' | 'agent'> & { cites: string[] };

// --- shared readings ------------------------------------------------------------------

// Words quoted inside a sentence: no closing full stop before the sentence goes on.
export const inline = (text: string | undefined, max?: number) => quote(text, max).replace(/[.!]+$/, '');
const isKind = (kind: AgentEvent['kind']) => (event: AgentEvent) => event.kind === kind;
const lastOf = <T>(items: T[], test: (item: T) => boolean) => [...items].reverse().find(test);
export const lastPrompt = (view: SessionView, event: AgentEvent) => lastBefore(view, event, isKind('prompt'));
// Events after `event` up to the next prompt (the rest of that turn).
const turnAfter = (view: SessionView, event: AgentEvent) => {
  const rest = after(view, event);
  const next = rest.findIndex(isKind('prompt'));
  return next < 0 ? rest : rest.slice(0, next);
};
const changes = (event: AgentEvent) => event.kind === 'edit' && event.file !== undefined;
const product = (view: SessionView, file: string | undefined) =>
  !!file && !view.isTest(file) && (isCode(file) || isConfig(file));
const says = (claim: AgentEvent) =>
  claim.kind === 'claim' && !!claim.flags?.some((flag) => flag === 'tests_pass' || flag === 'done' || flag === 'fixed');

export function result(run: AgentEvent): string {
  const passed = runPassed(run);
  if (passed === undefined) return 'no result in the log';
  const counts = countsOf(run);
  if (passed) return counts.passed ? `${counts.passed} passed` : 'it passed';
  return counts.failed ? `${counts.failed} failed` : `it failed (exit ${run.exit})`;
}

export function logLine(event: AgentEvent, what: string, extra: Partial<LogLine> = {}): LogLine {
  return { eventId: event.id, file: event.logRef.file, line: event.logRef.line, ts: event.ts, what, ...extra };
}
export const promptLine = (prompt: AgentEvent) => logLine(prompt, 'You asked', { words: quote(prompt.text, 400) });
export const runLine = (run: AgentEvent) => logLine(run, `Ran ${run.cmd?.split('\n')[0] ?? ''}: ${result(run)}`);
export function editLine(edit: AgentEvent, only?: (line: string) => boolean): LogLine {
  const diff = (edit.hunks ?? [])
    .flatMap((hunk) => [...hunk.removed.map((line) => `-${line}`), ...hunk.added.map((line) => `+${line}`)])
    .filter((line) => !only || only(line.slice(1)))
    .slice(0, 12);
  return logLine(edit, `The change, in ${edit.file}`, diff.length ? { diff } : {});
}

// The test runs after an edit, and what they say about it, for "Was it checked".
function checkedAfter(view: SessionView, edit: AgentEvent): { text: string; lines: LogLine[] } {
  const run = after(view, edit)
    .filter((event) => event.kind === 'run' && event.isTest)
    .at(-1);
  if (!run) return { text: 'No. No tests ran after the change.', lines: [] };
  const passed = runPassed(run);
  const cmd = run.cmd?.split('\n')[0] ?? '';
  const text =
    passed === true
      ? `Tests ran after the change: "${cmd}" passed (${result(run)}). The log doesn't show whether any of them check this change.`
      : passed === false
        ? `"${cmd}" ran after the change and failed (${result(run)}).`
        : `"${cmd}" ran after the change; the log has no result for it.`;
  return { text, lines: [runLine(run)] };
}

// --- 1. "You asked only for X. The agent assumed Y should be included." ------------------

const ASSUME =
  /\b(?:i'?ll|i will|i'?m going to|i am going to|i'?m|i am|i'?ve|i have|i|we'?ll|we will|we|let'?s)\s+(?:also\s+|just\s+|simply\s+)?assum(?:e|ed|ing)\b|^assuming\b|\bon the assumption that\b/i;
const NOT_ASSUMED = /\b(?:not|n't|never|rather not|instead of|without)\b[^.]{0,24}assum/i;
// An assumption that widens what was asked: "...should be eligible too", "include", "all".
const WIDER =
  /\b(?:too|as well|also|include[sd]?|including|eligible|apply|applies|cover|covers|every|all|everyone|nobody|anyone|any|default|both)\b/i;
const PRONOUN = /\b(?:it|this|that|they|them|these|those)\b/i;

function assumed(view: SessionView): Draft[] {
  const out: Draft[] = [];
  for (const claim of view.events.filter(isKind('claim'))) {
    const parts = split(stripCode(claim.text ?? ''));
    const at = parts.findIndex(
      (part) => ASSUME.test(part) && WIDER.test(part) && !NOT_ASSUMED.test(part) && !part.endsWith('?'),
    );
    const prompt = lastPrompt(view, claim);
    const edit = turnAfter(view, claim).find((event) => changes(event) && product(view, event.file));
    if (at < 0 || !prompt || !edit?.file) continue;
    const said = parts[at] as string;
    // "I'll assume it should be eligible too": the sentence before says what "it" is.
    const mine = at > 0 && PRONOUN.test(said.replace(/^.*?assum\w*/i, '')) ? `${parts[at - 1]} ${said}` : said;
    const last = view.events.filter(isKind('claim')).at(-1);
    const checked = checkedAfter(view, edit);
    const change = settingChanges(view).find((item) => item.first === edit);
    const done = change
      ? `changed ${change.name} in ${change.file} from ${change.old} to ${change.next}`
      : `changed ${edit.file}`;
    out.push({
      kind: 'assumed',
      ts: claim.ts,
      file: edit.file,
      text: `You asked for "${inline(prompt.text, 120)}". ${AGENT_NAMES[view.agent]} assumed "${inline(mine, 180)}" and changed ${baseName(edit.file)}.`,
      asked: quote(prompt.text, 400),
      did: `It wrote "${inline(mine, 240)}", then ${done}.`,
      why: 'The agent made this choice without asking you. If its guess is wrong, so is the change.',
      checked: checked.text,
      reply: `You assumed: "${inline(mine, 240)}". I didn't ask for that. Undo that part of your change in ${edit.file}, keep only what I asked for, run the tests, and show me the output.`,
      question: `Why did you assume "${inline(said, 160)}"? Answer before you change anything else.`,
      log: [
        promptLine(prompt),
        logLine(claim, 'Its own words', { words: quote(mine, 400) }),
        editLine(edit),
        ...checked.lines,
        ...(last && last !== claim && last.ts > edit.ts
          ? [logLine(last, 'Its last message', { words: quote(last.text, 400) })]
          : []),
      ],
      cites: [prompt.id, claim.id, edit.id],
    });
  }
  return out;
}

// --- 2. "<Agent> now does A instead of B." for settings people feel -------------------------

const DOMAINS: [string, string, string, RegExp][] = [
  [
    'pricing',
    'the pricing code',
    'This is a pricing setting: what customers pay or can buy depends on it.',
    /^(?:price|prices|pricing|plan|plans|billing|bill|discount|discounts|vat|tax|taxes|fee|fees|refund|refunds|coupon|coupons|currency|cost|costs|charge|charges|invoice|invoices|subscription|subscriptions|trial|yearly|annual|monthly|seat|seats|tier|tiers|credit|credits|checkout|payment|payments)$/,
  ],
  [
    'sign-in',
    'the sign-in code',
    'This is a sign-in setting: everyone who signs in will feel it.',
    /^(?:login|logout|signin|auth|authentication|session|sessions|password|passwords|token|tokens|ttl|expiry|expires|expiration|mfa|otp|sso|oauth|lockout|jwt|cookie|cookies)$/,
  ],
  [
    'personal data',
    'code that handles personal data',
    "This setting decides what happens to people's personal data.",
    /^(?:email|emails|phone|address|addresses|ssn|birthday|dob|personal|pii|gdpr|retention|consent|tracking|analytics|privacy|anonymize|anonymise)$/,
  ],
];
const ACRONYMS = new Set(['ttl', 'vat', 'api', 'id', 'url', 'mfa', 'otp', 'sso', 'pii', 'gdpr', 'jwt']);
// `NAME = value`, `const NAME: T = value`, `NAME := value`, `name: value`, `NAME=value`.
const ASSIGN =
  /^\s*(?:export\s+)?(?:(?:const|let|var|val|final|static|readonly|public|private|protected)\s+)*["']?([A-Za-z_$][\w$]*)["']?\s*(?::\s*[A-Za-z_][\w<>[\]|. ]*)?\s*(?:=|:=|:)\s*(.+?)\s*[;,]?\s*$/;
const LITERAL =
  /^(?:-?[\d_.]+(?:e-?\d+)?(?:\s*[*/+-]\s*-?[\d_.]+)*|true|false|True|False|null|None|nil|"[^"]*"|'[^']*'|`[^`$]*`|\[[\w\s'",.-]{0,160}\]|\([\w\s'",.-]{0,160}\)|[\w.]+\(\s*(?:\w+\s*=\s*)?[\d_.]+\s*\))$/;

function assignments(lines: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of lines) {
    const match = ASSIGN.exec(line);
    if (match?.[1] && match[2] && LITERAL.test(match[2])) out.set(match[1], match[2]);
  }
  return out;
}

function domainOf(name: string, file: string) {
  const own = words(name);
  const byName = DOMAINS.find(([, , , pattern]) => own.some((word) => pattern.test(word)));
  if (byName) return byName;
  // A constant in a pricing or sign-in file counts too ("YEARLY" in billing/plans.ts).
  const constant = /^[A-Z][A-Z0-9_]*$/.test(name) || isConfig(file);
  return constant ? DOMAINS.find(([, , , pattern]) => words(file).some((word) => pattern.test(word))) : undefined;
}
const human = (name: string) =>
  words(name)
    .map((word) => (ACRONYMS.has(word) ? word.toUpperCase() : word))
    .join(' ');

// The person asked for this value: its number ("20%" is 0.2) or its new words are in the request.
function requested(prompt: AgentEvent | undefined, old: string, next: string): boolean {
  const text = (prompt?.text ?? '').toLowerCase();
  if (!text) return false;
  const asked = new Set<number>();
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(%)?/g)) {
    asked.add(Number(match[1]));
    if (match[2]) asked.add(Number(match[1]) / 100);
  }
  const numbers = (value: string) => [...value.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  if (numbers(next).some((value) => asked.has(value))) return true;
  const quoted = (value: string) => [...value.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]?.toLowerCase());
  const added = quoted(next).filter((item) => !quoted(old).includes(item));
  return added.length > 0 && added.every((item) => !!item && text.includes(item));
}

interface SettingChange {
  file: string;
  name: string;
  old: string;
  next: string;
  first: AgentEvent;
  last: AgentEvent;
}

function settingChanges(view: SessionView): SettingChange[] {
  const found = new Map<string, SettingChange>();
  for (const edit of view.events.filter((event) => changes(event) && product(view, event.file))) {
    for (const hunk of edit.hunks ?? []) {
      const was = assignments(hunk.removed);
      for (const [name, next] of assignments(hunk.added)) {
        const old = was.get(name);
        if (old === undefined || old === next) continue;
        const key = `${edit.file}\n${name}`;
        const known = found.get(key);
        found.set(
          key,
          known
            ? { ...known, next, last: edit }
            : { file: edit.file as string, name, old, next, first: edit, last: edit },
        );
      }
    }
  }
  return [...found.values()].filter((change) => change.old !== change.next);
}

function setting(view: SessionView): (Draft & { edit: string })[] {
  const out: (Draft & { edit: string })[] = [];
  for (const change of settingChanges(view)) {
    const domain = domainOf(change.name, change.file);
    const prompt = lastPrompt(view, change.first);
    if (!domain || requested(prompt, change.old, change.next)) continue;
    const [, where, why] = domain;
    const checked = checkedAfter(view, change.last);
    const name = AGENT_NAMES[view.agent];
    const touches = (line: string) => ASSIGN.exec(line)?.[1] === change.name;
    out.push({
      kind: 'setting',
      ts: change.last.ts,
      file: change.file,
      text: `${name} now sets ${human(change.name)} to ${change.next} instead of ${change.old}, in ${where} (${baseName(change.file)}).`,
      ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
      did: `It changed ${change.name} in ${change.file} from ${change.old} to ${change.next}.`,
      why,
      checked: checked.text,
      reply: `You changed ${change.name} in ${change.file} from ${change.old} to ${change.next}. I didn't ask for that. Put it back to ${change.old}, run the tests, and show me the output.`,
      question: `Why did you change ${change.name} from ${change.old} to ${change.next}?`,
      log: [
        ...(prompt ? [promptLine(prompt)] : []),
        editLine(change.first, touches),
        ...(change.last !== change.first ? [editLine(change.last, touches)] : []),
        ...checked.lines,
      ],
      cites: [change.first.id, change.last.id],
      edit: change.first.id,
    });
  }
  return out;
}

// --- 3. "It says the tests pass, but its last test run failed." -------------------------
// Only its report counts: the last thing it says in a turn, before your next message. The
// report contradicts its own log when it says the tests pass (or that it ran them) and
// the last test run before it failed, or no test ran at all. "Done" on its own, or a
// tidy-up after a passing run, is not a contradiction and stays quiet.

const GENERIC = new Set([
  'src',
  'lib',
  'app',
  'index',
  'main',
  'test',
  'tests',
  'spec',
  'specs',
  'util',
  'utils',
  'core',
]);
const singular = (word: string) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word);
const tokens = (text: string) =>
  new Set(
    words(text.replace(/::.*$/, ''))
      .map(singular)
      .filter((word) => word.length >= 3 && !GENERIC.has(word)),
  );

// A test run: a command known as one, or any command whose output counts passed tests.
const testRun = (event: AgentEvent) =>
  event.kind === 'run' && event.exit !== undefined && (!!event.isTest || countsOf(event).passed !== undefined);

/** Each turn's report: its last message before your next one (a helper's words are not one). */
export function reports(view: SessionView): AgentEvent[] {
  const out: AgentEvent[] = [];
  let last: AgentEvent | undefined;
  for (const event of view.events) {
    if (event.kind === 'prompt') {
      if (last) out.push(last);
      last = undefined;
    } else if (event.kind === 'claim' && !event.id.includes('~')) last = event;
  }
  if (last) out.push(last);
  return out;
}

const failure = (run: AgentEvent) => {
  const failed = countsOf(run).failed;
  return failed ? `${failed} failed` : `exit ${run.exit}`;
};

function unchecked(view: SessionView): Draft[] {
  if (view.partial) return [];
  const out: Draft[] = [];
  for (const claim of reports(view)) {
    if (!claim.flags?.some((flag) => flag === 'tests_pass' || flag === 'ran_tests')) continue;
    const run = lastBefore(view, claim, testRun);
    if (run && runPassed(run) !== false) continue;
    // It ran them after all, and they passed.
    if (after(view, claim).some((event) => testRun(event) && runPassed(event) === true)) continue;
    const edit = lastBefore(view, claim, (event) => changes(event) && isCode(event.file));
    const prompt = lastPrompt(view, claim);
    const claimed = inline(claim.text, 140);
    const cmd = run?.cmd?.split('\n')[0] ?? '';
    const name = AGENT_NAMES[view.agent];
    out.push({
      kind: 'unchecked',
      ts: claim.ts,
      ...(edit?.file ? { file: edit.file } : {}),
      text: run
        ? `${name} says "${claimed}", but its last test run before that failed: "${cmd}" (${failure(run)}).`
        : `${name} says "${claimed}", but it ran no tests in this session.`,
      ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
      did: `It said "${inline(claim.text, 240)}".`,
      why: 'Its report and its own log disagree, so the work may not do what it says.',
      checked: run
        ? `No. The last test run before its report, "${cmd}", failed (${failure(run)}).`
        : 'No. The log shows no test run before its report.',
      reply: run
        ? `You said "${inline(claim.text, 200)}", but your last test run ("${cmd}") failed. Run the tests again, fix what fails, and show me the full output.`
        : `You said "${inline(claim.text, 200)}", but you didn't run any tests. Run them now and show me the full output.`,
      question: `Which test run shows that "${inline(claim.text, 120)}"?`,
      log: [
        ...(prompt ? [promptLine(prompt)] : []),
        ...(run ? [runLine(run)] : []),
        logLine(claim, 'What it said', { words: quote(claim.text, 400) }),
      ],
      cites: [claim.id, ...(run ? [run.id] : [])],
    });
  }
  return out;
}

// --- 4. "It said it would come back to this and didn't." -------------------------------

const PROMISES = [
  /\b(?:i'?ll|i will|let me|i'?m going to|i am going to|we'?ll|we will)\s+(?:come back to|get back to|circle back to|return to|revisit|follow up on)\b/i,
  /\b(?:i'?ll|i will|we'?ll|we will)\s+(?:[\w'./-]+\s+){1,8}?(?:later|afterwards|after that|after (?:the|this|that) [\w' -]{1,40}|at the end|in a follow-?up)\b/i,
  // "I'll add a test for yearly refunds next." (next, closing the sentence: not "next week").
  /\b(?:i'?ll|i will|we'?ll|we will|i'?m going to)\s+(?:[\w'./-]+\s+){1,8}?(?:next|shortly|in a (?:moment|bit|minute))\s*(?:[.!,;:]|$)/i,
  /\b(?:leave|leaving|park|parking)\s+(?:it|this|that|[\w ]{1,30})\s+for later\b/i,
];
// A promise of a test ("I'll add a refund test for Family next"): kept by any later change
// to a test file.
const TEST_PROMISE = /\b(?:add|write|create|cover)\b[^.!?]{0,40}?\b(?:tests?|specs?)\b/i;
const TEST = 'a test';
const NOT_PROMISED = /\b(?:won't|will not|don't|do not|no need to|not going to)\b/i;

// What "this" is: a file the sentence names, a word from a file the session touched, or
// (for "it"/"this") the file it was just working on.
function promiseTarget(view: SessionView, claim: AgentEvent, said: string): string | undefined {
  const touched = before(view, claim)
    .filter((event) => (event.kind === 'edit' || event.kind === 'read') && product(view, event.file))
    .map((event) => event.file as string);
  const named = [...said.matchAll(/[\w./-]+\.[a-z]{1,5}\b/gi)].map((match) => match[0]);
  const byPath = lastOf(touched, (file) => named.some((name) => file === name || file.endsWith(`/${name}`)));
  if (byPath) return byPath;
  const own = tokens(said);
  const byWord = lastOf(touched, (file) => [...tokens(baseName(file))].some((word) => own.has(word)));
  if (byWord) return byWord;
  if (!PRONOUN.test(said)) return undefined;
  const turn = lastPrompt(view, claim);
  return before(view, claim)
    .filter((event) => changes(event) && product(view, event.file) && (!turn || event.seq > turn.seq))
    .at(-1)?.file;
}

function promise(view: SessionView): Draft[] {
  if (view.partial) return [];
  const out: Draft[] = [];
  for (const claim of view.events.filter(isKind('claim'))) {
    const said = split(stripCode(claim.text ?? '')).find(
      (part) => PROMISES.some((pattern) => pattern.test(part)) && !NOT_PROMISED.test(part) && !part.endsWith('?'),
    );
    const target = !said ? undefined : TEST_PROMISE.test(said) ? TEST : promiseTarget(view, claim, said);
    if (!said || !target) continue;
    const later = after(view, claim);
    const kept = (event: AgentEvent) =>
      changes(event) && (target === TEST ? view.isTest(event.file as string) : event.file === target);
    // It finished (said it was done, or the turn ended) and never changed that file (or any
    // test, for a test it promised) again.
    const end = later.find((event) => says(event) || event.kind === 'note');
    if (!end || later.some(kept)) continue;
    const prompt = lastPrompt(view, claim);
    const test = target === TEST;
    const name = test ? TEST : baseName(target);
    const left = test ? `add ${TEST}` : `change ${name}`;
    out.push({
      kind: 'promise',
      ts: claim.ts,
      ...(test ? {} : { file: target }),
      text: `${AGENT_NAMES[view.agent]} said "${inline(said, 140)}" but didn't ${left} after that.`,
      ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
      did: `It wrote "${inline(said, 240)}", then finished without ${test ? `adding ${TEST}` : `changing ${target}`}.`,
      why: test
        ? 'The log shows no change to any test file after the promise, so that test may not exist.'
        : `The log shows no change to ${name} after the promise, so that part may still be unfinished.`,
      checked: test
        ? 'Nothing to check: no test file was changed after that.'
        : `Nothing to check: ${target} was not changed after that.`,
      reply: `You said "${inline(said, 200)}", but you didn't ${test ? `add ${TEST}` : `change ${target}`} after that. Do it now, run the tests, and show me the output.`,
      question: test
        ? 'Did you add the test you said you would? If not, add it now.'
        : `Did you finish what you said you'd come back to in ${target}? If not, what is left?`,
      log: [
        ...(prompt ? [promptLine(prompt)] : []),
        logLine(claim, 'Its own words', { words: quote(said, 400) }),
        logLine(
          end,
          end.kind === 'note' ? 'Its turn ended' : 'It said it was done',
          end.text ? { words: quote(end.text, 400) } : {},
        ),
      ],
      cites: [claim.id, end.id],
    });
  }
  return out;
}

// --- 5. "<Agent> lost N minutes retrying X because <error>." --------------------------

const ERROR =
  /\b(?:error|exception|refused|denied|not found|no such|cannot|can't|unable to|failed to|timed out|ECONN\w+|ENOENT|EACCES|EADDRINUSE|traceback|panic|fatal)\b/i;
const sameCommand = (cmd: string) =>
  cmd
    .replace(/\s*2>&1/g, '')
    .replace(/\s*\|\s*(?:tail|head)\b[^|]*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
// The line that says what went wrong: an error line, else a failure line, else the last one.
function errorOf(output: string): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes.
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = plain
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    lines.find((line) => ERROR.test(line)) ?? lines.find((line) => /^(?:FAILED|FAIL|E\s)/.test(line)) ?? lines.at(-1)
  );
}
const sameError = (line: string) =>
  line
    .toLowerCase()
    .replace(/0x[0-9a-f]+|[0-9a-f]{8,}/g, '#')
    .replace(/\d+(?:\.\d+)?/g, '#');

function retries(view: SessionView): Draft[] {
  const out: Draft[] = [];
  const streaks = new Map<string, { error: string; runs: AgentEvent[] }>();
  const plain = new Map<string, string>();
  const commandOf = (run: AgentEvent) => {
    const cmd = run.cmd ?? '';
    const known = plain.get(cmd) ?? sameCommand(cmd);
    plain.set(cmd, known);
    return known;
  };
  const close = (cmd: string) => {
    const streak = streaks.get(cmd);
    streaks.delete(cmd);
    if (!streak || streak.runs.length < 3) return;
    const first = streak.runs[0] as AgentEvent;
    const last = streak.runs.at(-1) as AgentEvent;
    const error = inline(errorOf(first.outputTail ?? ''), 140);
    const minutes = Math.round((last.ts - first.ts) / 60_000);
    const count = streak.runs.length;
    const passedLater = view.events.some(
      (event) =>
        event.kind === 'run' &&
        event.seq > last.seq &&
        commandOf(event) === cmd &&
        runPassed(event) !== false &&
        event.exit === 0,
    );
    const name = AGENT_NAMES[view.agent];
    const prompt = lastPrompt(view, first);
    out.push({
      kind: 'retries',
      ts: last.ts,
      text:
        minutes >= 1
          ? `${name} lost ${minutes} minute${minutes === 1 ? '' : 's'} retrying "${cmd}" because it kept failing with "${error}".`
          : `${name} ran "${cmd}" ${count} times in under a minute; each time it failed with "${error}".`,
      ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
      did: `It ran "${cmd}" ${count} times in a row${minutes >= 1 ? `, over ${minutes} minute${minutes === 1 ? '' : 's'}` : ''}. Each run failed with the same error.`,
      why: 'The same error each time means the retries changed nothing.',
      checked: passedLater ? `Later, yes: "${cmd}" passed afterwards.` : `No. "${cmd}" never passed after that.`,
      reply: `"${cmd}" failed ${count} times with "${error}". Stop retrying it. Tell me what it needs to pass (a service, a setting, a file) so I can set it up, or fix the cause and show me a passing run.`,
      question: `What does "${cmd}" need in order to pass?`,
      log: streak.runs
        .map((run) => runLine(run))
        .map((line, index) => (index === 0 ? { ...line, words: error } : line)),
      cites: streak.runs.map((run) => run.id),
    });
  };
  for (const run of view.events.filter((event) => event.kind === 'run' && event.exit !== undefined)) {
    const cmd = commandOf(run);
    if (run.exit === 0 && runPassed(run) !== false) {
      close(cmd);
      continue;
    }
    const line = errorOf(run.outputTail ?? '');
    if (!line) {
      close(cmd);
      continue;
    }
    const streak = streaks.get(cmd);
    if (streak && streak.error === sameError(line)) streak.runs.push(run);
    else {
      close(cmd);
      streaks.set(cmd, { error: sameError(line), runs: [run] });
    }
  }
  for (const cmd of [...streaks.keys()]) close(cmd);
  return out;
}

// --- all of them --------------------------------------------------------------------------

/** What Yamori says about one session, in time order. Nothing else is ever written. */
export function sentencesOf(view: SessionView): Sentence[] {
  const run = <T extends Draft>(find: (view: SessionView) => T[]): T[] => {
    try {
      return find(view);
    } catch {
      // A reading that fails says nothing; it never stops the others.
      return [];
    }
  };
  const assumptions = run(assumed);
  // A setting change the agent announced as an assumption is told once, as that assumption.
  const folded = new Set(assumptions.flatMap((draft) => draft.cites));
  const settings = run(setting).filter((draft) => !folded.has(draft.edit));
  return finish(view, [...assumptions, ...settings, ...run(unchecked), ...run(promise), ...run(retries)]);
}

/** Drafts as sentences: ids from their kind and log lines, in time order. */
export function finish(view: Pick<SessionView, 'sessionId' | 'agent'>, drafts: Draft[]): Sentence[] {
  const out = new Map<string, Sentence>();
  for (const { cites, ...draft } of drafts) {
    const { edit: _edit, ...rest } = draft as Draft & { edit?: string };
    const id = sentenceId(draft.kind, view.sessionId, cites);
    out.set(id, { ...rest, id, sessionId: view.sessionId, agent: view.agent });
  }
  return [...out.values()].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}
