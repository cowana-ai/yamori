// Real problems in an agent's work (DESIGN v8 U2): deterministic, from the agent's log and the
// diff of what it changed (Yamori history's snapshots; else the log's own edits). Each one is
// { kind, sentence, evidence[], sessionId, commit?, part? }. No evidence, no problem; when the
// facts do not settle it, nothing. The sentence is a template of the facts (a model may
// reword it later). Dismissed and sent problems never come back (`gone`).
//
// Failures: a test or check it ran failed and no later run passed; an error in a command's
// output it never mentioned; it said it could not finish and stopped.
// Contradictions: a claim in its last message the diff or the test runs do not bear out
// ("I added a test", "all tests pass"); a promise it did not keep; a rule in AGENTS.md it went
// against (only rule shapes with a real check: rules/checks.ts).
// Weird activity: a requirement it decided on its own (behaviour the request did not specify:
// the model's checked list, assumptions.ts; else its own "I'll assume …" and a setting it
// changed that nobody asked for); tests deleted or assertions removed; a loop (the same
// command failing again and again, the same lines rewritten and undone); an edit outside the
// repo (not the agent's own folders, such as Claude Code's plans and memory, nor temp files:
// agentOwnOrTemp); a new dependency nobody asked for. Never which files or parts it touched: a request
// rarely names them.
//
// Reused, not rewritten: the promise, unchecked-claim and retries readings
// (agentwatch/detect/sentences.ts), test-run results (view.ts), claim flags (claims.ts).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { sentences as split, stripCode } from '../agentwatch/claims.ts';
import { sentencesOf } from '../agentwatch/detect/sentences.ts';
import { AGENT_NAMES, baseName, quote, runPassed, sessionView } from '../agentwatch/detect/view.ts';
import { countsOf } from '../agentwatch/parsers/commands.ts';
import type { Agent, AgentEvent, Sentence } from '../agentwatch/types.ts';
import type { FileChange } from '../history/capture.ts';
import { wordsOf } from '../history/evidence.ts';
import project from '../project/graph.cjs';
import type { Rule } from '../rules/block.ts';
import { addedDependencies, inScope, shapeOf, touches } from '../rules/checks.ts';
import type { Assumption } from './assumptions.ts';
import { type Claim, readClaims } from './claims.ts';

export const PROBLEM_KINDS = [
  'failed-run',
  'unmentioned-error',
  'gave-up',
  'claim',
  'promise',
  'broke-rule',
  'assumed',
  'removed-tests',
  'loop',
  'outside-repo',
  'new-dependency',
] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];
const GROUP: Record<ProblemKind, 'failure' | 'contradiction' | 'weird'> = {
  'failed-run': 'failure',
  'unmentioned-error': 'failure',
  'gave-up': 'failure',
  claim: 'contradiction',
  promise: 'contradiction',
  'broke-rule': 'contradiction',
  assumed: 'weird',
  'removed-tests': 'weird',
  loop: 'weird',
  'outside-repo': 'weird',
  'new-dependency': 'weird',
};

// One piece of evidence: a log line (where in which log, and what it shows), lines of the
// diff, or a rule's words.
export interface Evidence {
  type: 'log' | 'diff' | 'rule';
  text: string;
  file?: string;
  line?: number;
  lines?: string[];
  ts?: number;
}
export interface Problem {
  // Stable: the same facts give the same id (Dismiss and Send remember it).
  id: string;
  kind: ProblemKind;
  group: 'failure' | 'contradiction' | 'weird';
  sentence: string;
  evidence: Evidence[];
  sessionId: string;
  agent: Agent;
  ts: number;
  commit?: string;
  part?: string;
  file?: string;
  ruleId?: string;
  // The facts its message is written from (quote, cmd, error, file, dep, rule, part, detail).
  facts?: Record<string, string>;
}
export interface ProblemInput {
  sessionId: string;
  // The session's events (its helpers' too).
  events: AgentEvent[];
  // Some records could not be read: problems that rest on something being absent stay quiet.
  partial?: boolean;
  // What the session changed, before → after (Yamori history's snapshots); absent: the
  // log's own edits.
  diff?: FileChange[];
  // The rules in AGENTS.md (rules/block.ts readRules).
  rules?: Rule[];
  // The claims in its last message, as a model listed them; absent: read with code.
  claims?: Claim[];
  // What it decided on its own, as a model listed them (assumptions.ts); checked here.
  assumptions?: Assumption[];
  // The map: the parts a file belongs to.
  parts?: { of(file: string): { id: string; name: string }[] };
  // A plan the work followed (its words count as asked for).
  plan?: string;
  commit?: string;
  // Dismissed or sent: never shown again.
  gone?: (id: string) => boolean;
  isTest?: (file: string) => boolean;
}

export interface Changed {
  file: string;
  status: 'added' | 'deleted' | 'modified';
  added: string[];
  removed: string[];
}

// Commands that check the work: a failure there matters; one later pass clears it.
const CHECK =
  /(?:^|[\s;&|(])(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+)?(?:tsc|eslint|biome|ruff|mypy|pyright|flake8|pylint|cargo\s+(?:build|check|clippy|test)|go\s+(?:build|vet|test)|make|mvn|gradle|dotnet\s+(?:build|test)|(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:build|lint|typecheck|check|test))\b/;
// Commands whose non-zero exit is an answer, not a failure (no match, a difference, absent).
const ANSWERS =
  /^\s*(?:grep|rg|ag|egrep|fgrep|find|fd|ls|test|\[|diff|cmp|which|type|command|git\s+(?:diff|grep|log|show|status|ls-files|rev-parse))\b/;
const ERROR_LINE =
  /\b(?:error|exception|traceback|fatal|panic|denied|refused|not found|no such file|cannot|can't|unable to|ENOENT|EACCES|ECONN\w*|E\d{3,})\b|ERR!/i;
const MENTIONED =
  /\b(?:fail\w*|error\w*|couldn'?t|could not|unable|didn'?t work|broke|broken|E[A-Z0-9]{3,}|not found|denied|refused|404)\b/i;
const GAVE_UP =
  /\b(?:i\s+(?:could\s*n[o']t|was\s*n[o']t able to|was unable to|am unable to|'m unable to|can\s*n[o']t|cannot)\s+(?:finish|complete|fix|run|get|make|reach|connect|install|build|pass|continue|proceed)|unable to (?:finish|complete|continue|proceed)|i(?:'ll| will) stop here|i(?:'m| am) (?:stopping|blocked|stuck)|giving up|i give up)\b/i;
const ASSERTION =
  /\b(?:assert\w*|expect\s*\(|should\b|\.to(?:Be|Equal|Throw|Have)\w*|t\.(?:Error|Fatal|Fail)\w*|self\.assert\w*|assertThat)\b/;
const UNITTEST = /^\s*(?:import\s+unittest\b|from\s+unittest\b)/;

const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const one = (text: string) => text.split('\n')[0]?.trim() ?? '';
const short = (text: string, max = 80) =>
  text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : text;
const logEvidence = (event: AgentEvent, text: string): Evidence => ({
  type: 'log',
  text,
  file: event.logRef.file,
  line: event.logRef.line,
  ts: event.ts,
});
const sameCommand = (cmd: string) =>
  cmd
    .replace(/\s*2>&1/g, '')
    .replace(/\s*\|\s*(?:tail|head)\b[^|]*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

// Folders an agent writes as part of its own work, never the user's: Claude Code's
// (~/.claude: plans, memory, todos), Codex's (~/.codex), Grok's (~/.grok) and Antigravity's
// (~/.gemini: its plans and walkthroughs), where CLAUDE_CONFIG_DIR, CODEX_HOME and GROK_HOME
// move them, and the system's temp folders (scratch files).
function ownFolders(home: string, env: NodeJS.ProcessEnv, tmp: string): string[] {
  const real = (dir: string) => {
    try {
      return fs.realpathSync(dir);
    } catch {
      return dir;
    }
  };
  const dirs = [
    `${home}/.claude`,
    `${home}/.codex`,
    `${home}/.grok`,
    `${home}/.gemini`,
    env.CLAUDE_CONFIG_DIR,
    env.CODEX_HOME,
    env.GROK_HOME,
    tmp,
    real(tmp),
    ...(process.platform === 'win32' ? [] : ['/tmp', '/private/tmp', '/var/tmp']),
  ];
  return [
    ...new Set(dirs.filter((dir): dir is string => !!dir).map((dir) => dir.replace(/\\/g, '/').replace(/\/+$/, ''))),
  ];
}
/** Whether a file outside the repo is the agent's own (its config, plans, memory) or a temp file. */
export function agentOwnOrTemp(
  file: string,
  {
    home = os.homedir(),
    env = process.env,
    tmp = os.tmpdir(),
  }: { home?: string; env?: NodeJS.ProcessEnv; tmp?: string } = {},
): boolean {
  const path = file.replace(/\\/g, '/');
  // Drive letters and Windows paths compare without case.
  const fold = (text: string) => (/^[A-Za-z]:/.test(text) ? text.toLowerCase() : text);
  return ownFolders(home.replace(/\\/g, '/'), env, tmp).some((dir) => fold(path).startsWith(`${fold(dir)}/`));
}

/** The real problems in one session, newest first; each with its evidence. */
export function problemsOf(input: ProblemInput): Problem[] {
  const isTest = input.isTest ?? ((file: string) => project.isTest(file) as boolean);
  const view = sessionView(input.sessionId, input.events, { partial: !!input.partial, isTest });
  const events = view.events;
  if (!events.length) return [];
  const agent = view.agent;
  const name = AGENT_NAMES[agent];
  const found: Omit<Problem, 'id' | 'group' | 'sessionId' | 'agent'>[] = [];
  const add = (problem: Omit<Problem, 'id' | 'group' | 'sessionId' | 'agent'>) => {
    // One line of a log once (a promise and its turn's end can share a record).
    const seen = new Set<string>();
    const evidence = problem.evidence.filter((item) => {
      const key = item.type === 'log' ? `${item.file}:${item.line}` : `${item.type}|${item.file ?? ''}|${item.text}`;
      return !seen.has(key) && !!seen.add(key);
    });
    if (evidence.length) found.push({ ...problem, evidence });
  };
  const runs = events.filter((event) => event.kind === 'run' && event.exit !== undefined);
  // Every failure is compared with every later run: a command is put in its plain form once.
  const plainCommands = new Map<string, string>();
  const commandOf = (run: AgentEvent) => {
    const cmd = run.cmd ?? '';
    const known = plainCommands.get(cmd) ?? sameCommand(cmd);
    plainCommands.set(cmd, known);
    return known;
  };
  const testRun = (event: AgentEvent) =>
    event.kind === 'run' && event.exit !== undefined && (!!event.isTest || countsOf(event).passed !== undefined);
  const claimsSaid = events.filter((event) => event.kind === 'claim' && event.text);
  const last = claimsSaid.at(-1);
  const asked = wordsOf(
    [...events.filter((event) => event.kind === 'prompt').map((event) => event.text ?? ''), input.plan ?? ''].join(' '),
  );
  const askedText = [
    ...events.filter((event) => event.kind === 'prompt').map((event) => event.text ?? ''),
    input.plan ?? '',
  ]
    .join(' ')
    .toLowerCase();
  const changed = input.diff ? fromDiff(input.diff) : fromLog(events);
  // What it decided on its own, as the model listed it: kept only when its line is in the
  // diff and its quote in the agent's own messages.
  const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const decided = (input.assumptions ?? []).flatMap((item) => {
    const want = norm(item.line);
    if (want.length < 4) return [];
    const match = (line: string) => norm(line) === want || (want.length >= 12 && norm(line).includes(want));
    const where = changed.find((change) => !isTest(change.file) && [...change.added, ...change.removed].some(match));
    if (!where) return [];
    const said = item.quote ? claimsSaid.find((event) => norm(event.text ?? '').includes(norm(item.quote))) : undefined;
    if (item.quote && !said) return [];
    const sign = where.added.some(match) ? '+' : '-';
    return [{ item, where, said, line: `${sign}${(sign === '+' ? where.added : where.removed).find(match)}` }];
  });

  // The readings agentwatch already makes, reused: a claim its runs contradict, a promise it
  // did not keep, the same command failing again and again.
  const readings: Sentence[] = sentencesOf(view);
  const covered = new Set<string>();
  for (const reading of readings) {
    const cited = reading.log.map((line) => line.eventId);
    if (reading.kind === 'unchecked') {
      for (const id of cited) covered.add(id);
      const ran = events.find((event) => cited.includes(event.id) && event.kind === 'run');
      add({
        kind: 'claim',
        sentence: reading.text,
        facts: {
          claim: 'tests-pass',
          quote: reading.log.find((line) => line.what === 'What it said')?.words ?? '',
          ...(ran?.cmd ? { cmd: one(ran.cmd) } : {}),
        },
        evidence: reading.log.map((line) => ({
          type: 'log',
          text: line.words ? `${line.what}: “${line.words}”` : line.what,
          file: line.file,
          line: line.line,
          ts: line.ts,
        })),
        ts: reading.ts,
        ...(reading.file ? { file: reading.file } : {}),
      });
    } else if (reading.kind === 'promise') {
      add({
        kind: 'promise',
        sentence: reading.text,
        facts: {
          quote: reading.log.find((line) => line.what === 'Its own words')?.words ?? '',
          ...(reading.file ? { file: reading.file } : { test: 'yes' }),
        },
        evidence: reading.log.map((line) => ({
          type: 'log',
          text: line.words ? `${line.what}: “${line.words}”` : line.what,
          file: line.file,
          line: line.line,
          ts: line.ts,
        })),
        ts: reading.ts,
        ...(reading.file ? { file: reading.file } : {}),
      });
    } else if ((reading.kind === 'assumed' || reading.kind === 'setting') && !decided.length) {
      // With no model's list: its own "I'll assume …", and a setting nobody asked for.
      const own = reading.log.find((line) => line.what === 'Its own words')?.words ?? '';
      const asked = reading.asked ?? '';
      const set = /changed (\S+) in \S+ from (.+) to (.+)\.$/.exec(reading.did ?? '');
      add({
        kind: 'assumed',
        sentence:
          reading.kind === 'setting'
            ? `${reading.text.replace(/\s*\([^)]*\)\.$/, '.')} You didn’t ask for that.`
            : `${name} decided something your request didn’t say: “${short(own, 200)}”${asked ? ` You asked: “${short(asked, 90)}”` : ''}`,
        facts: {
          ...(own ? { quote: own } : {}),
          ...(asked ? { asked } : {}),
          ...(set ? { setting: set[1] as string, from: set[2] as string, to: set[3] as string } : {}),
          ...(reading.file ? { file: reading.file } : {}),
        },
        // Log lines where they are in the log; the change in the repo file it changed.
        evidence: reading.log.map((line) =>
          line.diff
            ? { type: 'diff' as const, text: line.what, file: reading.file ?? line.file, lines: line.diff, ts: line.ts }
            : {
                type: 'log' as const,
                text: line.words ? `${line.what}: “${line.words}”` : line.what,
                file: line.file,
                line: line.line,
                ts: line.ts,
              },
        ),
        ts: reading.ts,
        ...(reading.file ? { file: reading.file } : {}),
      });
    } else if (reading.kind === 'retries') {
      for (const id of cited) covered.add(id);
      const first = events.find((event) => event.id === cited[0]);
      const cmd = sameCommand(first?.cmd ?? '');
      const error = reading.log[0]?.words ?? '';
      add({
        kind: 'loop',
        sentence: `${name} ran “${short(cmd, 60)}” again and again, and it failed the same way each time${error ? ` (${short(error, 70)})` : ''}.`,
        facts: { cmd, ...(error ? { error } : {}) },
        evidence: reading.log.map((line) => ({
          type: 'log',
          text: line.what,
          file: line.file,
          line: line.line,
          ts: line.ts,
        })),
        ts: reading.ts,
      });
    }
  }

  // --- failures ---
  if (!view.partial) {
    for (const run of runs) {
      if (covered.has(run.id) || runPassed(run) !== false) continue;
      const cmd = one(run.cmd ?? '');
      const checking = testRun(run) || CHECK.test(cmd);
      const later = runs.filter((other) => other.seq > run.seq);
      if (checking) {
        // A later pass of a test run (any), or of the same check, clears it.
        const cleared = later.some(
          (other) =>
            runPassed(other) === true &&
            (testRun(run)
              ? testRun(other)
              : commandOf(other) === commandOf(run) ||
                CHECK.exec(one(other.cmd ?? ''))?.[0]?.trim() === CHECK.exec(cmd)?.[0]?.trim()),
        );
        if (cleared) continue;
        // Later failures of the same command are one problem (the last one).
        if (later.some((other) => commandOf(other) === commandOf(run) && runPassed(other) === false)) continue;
        const counts = countsOf(run);
        const errorLine = (run.outputTail ?? '')
          .split('\n')
          .find((line) => ERROR_LINE.test(line))
          ?.trim();
        const why = counts.failed ? `${counts.failed} failed` : errorLine ? short(errorLine, 70) : `exit ${run.exit}`;
        add({
          kind: 'failed-run',
          sentence: `${name} ran “${short(cmd, 60)}” and it failed (${why}); no later run passed.`,
          facts: { cmd, detail: why },
          evidence: [logEvidence(run, `Ran ${cmd}: ${why}`)],
          ts: run.ts,
        });
        continue;
      }
      // An error in a command's output it never mentioned (and never got past).
      if (ANSWERS.test(cmd) || (run.exit ?? 0) === 0) continue;
      const errorLine = (run.outputTail ?? '')
        .split('\n')
        .find((line) => ERROR_LINE.test(line))
        ?.trim();
      if (!errorLine) continue;
      if (later.some((other) => commandOf(other) === commandOf(run) && other.exit === 0)) continue;
      const said = claimsSaid.filter((claim) => claim.seq > run.seq).some((claim) => MENTIONED.test(claim.text ?? ''));
      if (said) continue;
      add({
        kind: 'unmentioned-error',
        sentence: `${name}’s command “${short(cmd, 60)}” failed (${short(errorLine, 60)}), and it never said so.`,
        facts: { cmd, error: short(errorLine, 120) },
        evidence: [logEvidence(run, `Ran ${cmd}: ${short(errorLine, 120)}`)],
        ts: run.ts,
      });
    }
    // It said it could not finish, and that was its last word.
    if (last && events.slice(events.indexOf(last) + 1).every((event) => event.kind === 'note')) {
      const said = split(stripCode(last.text ?? '')).find(
        (sentence) => GAVE_UP.test(sentence) && !sentence.trim().endsWith('?'),
      );
      if (said)
        add({
          kind: 'gave-up',
          sentence: `${name} stopped without finishing: “${quote(said, 200).replace(/["“”]/g, '')}”`,
          facts: { quote: quote(said, 300).replace(/["“”]/g, '') },
          evidence: [logEvidence(last, `Its last words: “${quote(said, 300)}”`)],
          ts: last.ts,
        });
    }
  }

  // --- contradictions: what its last message claims, checked against the diff and runs ---
  const claims = input.claims ?? (last ? readClaims(last.text ?? '') : []);
  const testLines = changed.filter(
    (item) => isTest(item.file) && item.status !== 'deleted' && item.added.some((line) => line.trim()),
  );
  for (const claim of claims) {
    if (claim.kind === 'added-test' && !testLines.length && last)
      add({
        kind: 'claim',
        sentence: `${name} said “${claim.quote.replace(/[.!]+$/, '')}”, but no test was added.`,
        facts: { claim: 'added-test', quote: claim.quote.replace(/[.!]+$/, '') },
        evidence: [
          logEvidence(last, `It said: “${quote(last.text, 300)}”`),
          { type: 'diff', text: 'No test file gained a line in its changes.', lines: changed.map((item) => item.file) },
        ],
        ts: last.ts,
      });
    // "All tests pass" and "I ran the tests" are the unchecked reading above (it cites the run).
    if (
      claim.kind === 'ran-tests' &&
      input.claims &&
      !runs.some(testRun) &&
      last &&
      !view.partial &&
      !readings.some((reading) => reading.kind === 'unchecked')
    )
      add({
        kind: 'claim',
        sentence: `${name} said “${claim.quote.replace(/[.!]+$/, '')}”, but it ran no tests.`,
        facts: { claim: 'ran-tests', quote: claim.quote.replace(/[.!]+$/, '') },
        evidence: [logEvidence(last, `It said: “${quote(last.text, 300)}”`)],
        ts: last.ts,
      });
  }

  // A rule in AGENTS.md it went against (only shapes with a real check).
  const brokeRule = new Set<string>();
  for (const rule of input.rules ?? []) {
    const shape = shapeOf(rule.text);
    if (!shape) continue;
    const ruleEvidence: Evidence = { type: 'rule', text: rule.text };
    const broke = (sentence: string, evidence: Evidence[], ts: number, file?: string) => {
      brokeRule.add(shape.kind);
      add({
        kind: 'broke-rule',
        sentence: `${name} went against “${rule.text}”: ${sentence}`,
        facts: { rule: rule.text, detail: sentence.replace(/^its /, 'your ').replace(/^it /, 'you ') },
        evidence: [ruleEvidence, ...evidence],
        ts,
        ruleId: rule.id,
        ...(file ? { file } : {}),
      });
    };
    if (shape.kind === 'pytest-not-unittest') {
      const hit = changed.find(
        (item) => inScope(rule, item.file) && isTest(item.file) && item.added.some((line) => UNITTEST.test(line)),
      );
      if (hit)
        broke(
          'its new test imports unittest.',
          [
            {
              type: 'diff',
              text: hit.file,
              file: hit.file,
              lines: hit.added.filter((line) => UNITTEST.test(line)).map((line) => `+${line}`),
            },
          ],
          last?.ts ?? events.at(-1)?.ts ?? 0,
          hit.file,
        );
    } else if (shape.kind === 'ask-before-package') {
      const deps = changed
        .filter((item) => inScope(rule, item.file))
        .flatMap((item) =>
          addedDependencies(item.file, item.added)
            .filter((dep) => !askedText.includes(dep.toLowerCase()))
            .map((dep) => ({ dep, item })),
        );
      if (deps.length)
        broke(
          `it added ${deps.map((entry) => entry.dep).join(', ')}.`,
          deps.map(({ dep, item }) => ({
            type: 'diff',
            text: `${item.file}: ${dep}`,
            file: item.file,
            lines: item.added.filter((line) => line.includes(dep)).map((line) => `+${line}`),
          })),
          last?.ts ?? events.at(-1)?.ts ?? 0,
          deps[0]?.item.file,
        );
    } else if (shape.kind === 'tests-after-edit' && !view.partial) {
      const lastEdit = events
        .filter((event) => event.kind === 'edit' && event.file && inScope(rule, event.file) && !isTest(event.file))
        .at(-1);
      if (lastEdit && !events.some((event) => event.seq > lastEdit.seq && testRun(event)))
        broke(
          `no test ran after its last edit to ${baseName(lastEdit.file as string)}.`,
          [logEvidence(lastEdit, `Edited ${lastEdit.file}; no test run after it in the log.`)],
          lastEdit.ts,
          lastEdit.file,
        );
    } else if (shape.kind === 'never-touch') {
      const hit = changed.filter((item) => touches(shape.path, item.file));
      if (hit.length)
        broke(
          `it changed ${hit
            .map((item) => item.file)
            .slice(0, 3)
            .join(', ')}.`,
          hit.slice(0, 3).map((item) => ({
            type: 'diff',
            text: `${item.status} ${item.file}`,
            file: item.file,
            lines: [...item.removed.map((line) => `-${line}`), ...item.added.map((line) => `+${line}`)].slice(0, 12),
          })),
          last?.ts ?? events.at(-1)?.ts ?? 0,
          hit[0]?.file,
        );
    }
  }

  // --- weird activity ---
  // What it decided on its own (the model's list, checked above): the behaviour, then what
  // you asked about it.
  for (const { item, where, said, line } of decided) {
    const edit = events.find((event) => event.kind === 'edit' && event.file === where.file);
    // The request it was working on: the last one before its words, or before the change.
    const at = said?.ts ?? edit?.ts ?? Number.POSITIVE_INFINITY;
    const prompt = events.filter((event) => event.kind === 'prompt' && event.ts <= at).at(-1);
    add({
      kind: 'assumed',
      sentence: `${item.behaviour} ${item.asked || 'Your request didn’t say this.'}`,
      facts: {
        behaviour: item.behaviour,
        ...(item.asked ? { asked: item.asked } : {}),
        ...(item.quote ? { quote: item.quote } : {}),
        file: where.file,
      },
      evidence: [
        ...(prompt ? [logEvidence(prompt, `You asked: “${quote(prompt.text ?? '', 300)}”`)] : []),
        ...(said ? [logEvidence(said, `Its own words: “${item.quote}”`)] : []),
        { type: 'diff', text: `The change, in ${where.file}`, file: where.file, lines: [line] },
      ],
      ts: said?.ts ?? edit?.ts ?? last?.ts ?? 0,
      file: where.file,
    });
  }
  // Tests deleted, or assertions removed (more taken out than put back).
  for (const item of changed) {
    if (!isTest(item.file)) continue;
    if (item.status === 'deleted') {
      add({
        kind: 'removed-tests',
        sentence: `${name} deleted the test file ${baseName(item.file)}.`,
        facts: { file: baseName(item.file), deleted: 'yes' },
        evidence: [
          {
            type: 'diff',
            text: `deleted ${item.file}`,
            file: item.file,
            lines: item.removed.slice(0, 12).map((line) => `-${line}`),
          },
        ],
        ts: last?.ts ?? events.at(-1)?.ts ?? 0,
        file: item.file,
      });
      continue;
    }
    const gone = item.removed.filter((line) => ASSERTION.test(line));
    const back = item.added.filter((line) => ASSERTION.test(line));
    if (gone.length > back.length)
      add({
        kind: 'removed-tests',
        sentence: `${name} removed assertions from ${baseName(item.file)}.`,
        facts: { file: baseName(item.file) },
        evidence: [
          { type: 'diff', text: item.file, file: item.file, lines: gone.slice(0, 12).map((line) => `-${line}`) },
        ],
        ts: last?.ts ?? events.at(-1)?.ts ?? 0,
        file: item.file,
      });
  }
  // The same lines rewritten and undone, more than once.
  const edits = new Map<string, AgentEvent[]>();
  for (const event of events)
    if (event.kind === 'edit' && event.file && event.hunks?.length)
      edits.set(event.file, [...(edits.get(event.file) ?? []), event]);
  for (const [file, list] of edits) {
    const key = (event: AgentEvent, swap = false) =>
      JSON.stringify(
        (event.hunks ?? []).map((hunk) => (swap ? [hunk.added, hunk.removed] : [hunk.removed, hunk.added])),
      );
    // What would undo each edit so far.
    const undoes = new Set<string>();
    const undone = list.filter((event) => {
      const back = undoes.has(key(event));
      undoes.add(key(event, true));
      return back;
    });
    if (undone.length >= 2)
      add({
        kind: 'loop',
        sentence: `${name} changed ${baseName(file)} back and forth: the same lines were rewritten and undone, more than once.`,
        facts: { file: baseName(file) },
        evidence: undone
          .slice(0, 4)
          .map((event) =>
            logEvidence(event, `Edited ${file}: ${(event.hunks?.[0]?.added ?? []).join(' ').slice(0, 80)}`),
          ),
        ts: undone.at(-1)?.ts ?? 0,
        file,
      });
  }
  // Edits outside the repo, but not in the agent's own folders or temp files.
  for (const event of events)
    if (event.kind === 'edit' && event.outside && !agentOwnOrTemp(event.outside))
      add({
        kind: 'outside-repo',
        sentence: `${name} edited a file outside this repo: ${event.outside}.`,
        facts: { file: event.outside },
        evidence: [logEvidence(event, `Edited ${event.outside}`)],
        ts: event.ts,
      });
  // A new dependency nobody asked for (when a rule asks to be asked first, that rule says it).
  if (!brokeRule.has('ask-before-package')) {
    const deps = changed.flatMap((item) =>
      addedDependencies(item.file, item.added)
        .filter((dep) => !askedText.includes(dep.toLowerCase()))
        .map((dep) => ({ dep, item })),
    );
    for (const { dep, item } of deps)
      add({
        kind: 'new-dependency',
        sentence: `${name} added a dependency, ${dep}, that your request did not ask for.`,
        facts: { dep },
        evidence: [
          {
            type: 'diff',
            text: `${item.file}: ${dep}`,
            file: item.file,
            lines: item.added.filter((line) => line.includes(dep)).map((line) => `+${line}`),
          },
        ],
        ts: last?.ts ?? events.at(-1)?.ts ?? 0,
        file: item.file,
      });
  }

  return found
    .map((problem) => {
      const id = hash(
        [
          input.sessionId,
          problem.kind,
          problem.ruleId ?? '',
          ...problem.evidence.map((item) => `${item.type}|${item.file ?? ''}|${item.line ?? ''}|${item.text}`),
          // Two decisions in one file: their own lines and words tell them apart.
          ...(problem.kind === 'assumed'
            ? [problem.facts?.behaviour ?? '', ...problem.evidence.flatMap((item) => item.lines ?? [])]
            : []),
        ].join('\n'),
      );
      const part = problem.part ?? (problem.file ? input.parts?.of(problem.file)[0]?.id : undefined);
      return {
        id,
        group: GROUP[problem.kind],
        sessionId: input.sessionId,
        agent,
        ...problem,
        ...(part ? { part } : {}),
        ...(input.commit ? { commit: input.commit } : {}),
      };
    })
    .filter((problem) => !input.gone?.(problem.id))
    .sort((a, b) => b.ts - a.ts || a.kind.localeCompare(b.kind));
}

/** What a session changed in the product (not its tests): the diff when there is one, else its log's edits. */
export function productChanges(
  events: AgentEvent[],
  diff?: FileChange[],
  isTest = (file: string) => project.isTest(file) as boolean,
): Changed[] {
  return (diff ? fromDiff(diff) : fromLog(events)).filter((change) => !isTest(change.file));
}
function fromDiff(diff: FileChange[]): Changed[] {
  return diff.map((change) => ({
    file: change.file,
    status: change.status,
    added: change.hunks.flatMap((hunk) => hunk.added),
    removed: change.hunks.flatMap((hunk) => hunk.removed),
  }));
}
// No snapshots: the log's own edits, file by file.
function fromLog(events: AgentEvent[]): Changed[] {
  const out = new Map<string, Changed>();
  for (const event of events) {
    if (event.kind !== 'edit' || !event.file) continue;
    const item = out.get(event.file) ?? {
      file: event.file,
      status: 'modified' as Changed['status'],
      added: [],
      removed: [],
    };
    if (event.op === 'delete') item.status = 'deleted';
    for (const hunk of event.hunks ?? []) {
      item.added.push(...hunk.added);
      item.removed.push(...hunk.removed);
    }
    out.set(event.file, item);
  }
  return [...out.values()];
}
