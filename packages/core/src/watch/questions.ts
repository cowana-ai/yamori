// Questions the local agent asks while it watches the system: after saves and commits,
// when a note goes stale, when the plan changes. Yamori's own code finds what is worth a
// look (a changed function other stages or files depend on, a plan step whose callers are
// not in the plan); the local agent then checks it with read-only tools and asks only when
// it found a likely problem and can point at the line. Fine or unsure: nothing is shown,
// and the same change is not checked twice. Stale notes are not asked about (the map
// marks them). Lite (no model) asks nothing. At most 3 are open; a kind you dismiss twice
// without using goes quiet.
import type { Schema } from '../ai/json-check.ts';
import { type AgentTask, AttemptFailure } from '../ai/local-agent.ts';
import type { Database } from '../stages/sqlite.ts';
import { describeChange, lineDiff, paramNames } from './diff.ts';

// stage-move: the local agent suggests a new step belongs in another stage; yes moves it.
export type QuestionKind = 'shared-change' | 'plan-gap' | 'stage-move';
export interface Place {
  part?: string;
  stage?: string;
  file?: string;
  line?: number;
  planStep?: string;
  // stage-move: the step, the stage it would move to and the step it would follow there.
  symbol?: string;
  to?: string;
  after?: number | null;
}
// What changed in one function, read from its code before and after (no model): what it
// takes, returns and raises, the names it now uses or no longer uses, and the changed lines.
export interface ChangeFacts {
  fn: string;
  file: string;
  takes?: { gone: string[]; came: string[] };
  returns?: { before: string[]; after: string[] };
  raises?: { before: string[]; after: string[] };
  uses?: { gone: string[]; came: string[] };
  diff: string[];
  // Where it is called from (file#name).
  callers: string[];
}
// Where the change came from: a commit (with who made it), or edits not committed yet.
export interface Origin {
  commit?: string;
  subject?: string;
  author?: string;
  mine?: boolean;
  at?: number;
}
// What the local model found when it checked, kept apart from the facts: its question, its
// reason, and the line it points at.
export interface Concern {
  question: string;
  reason: string;
  evidence: { path: string; line: number };
}
export interface QuestionDetail {
  change?: ChangeFacts;
  origin?: Origin;
  concern?: Concern;
}
export interface Finding {
  kind: QuestionKind;
  // Same key: the same question (asked once while open, not again for a week if dismissed).
  key: string;
  // The names a question must keep (function, stage).
  names: string[];
  facts: string;
  template: string;
  place: Place;
  // What the local agent reads first when it checks (the code before and after, the
  // callers' lines, the plan step); it may open more with its read-only tools.
  context?: string;
  // What Yamori itself read from the change, for a short question when the model's is long.
  hint?: { gone: string[]; returns: boolean };
  // Shown with the question: the change's facts, where it came from, the model's concern.
  detail?: QuestionDetail;
}
export interface QuestionRow {
  id: number;
  kind: QuestionKind;
  key: string;
  text: string;
  facts: string;
  place: Place;
  status: 'open' | 'answered' | 'asked' | 'dismissed';
  phrased: boolean;
  at: number;
  detail?: QuestionDetail;
}

export const QUESTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS watch_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  facts TEXT NOT NULL,
  place TEXT NOT NULL,
  status TEXT NOT NULL,
  phrased INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_question_feedback (
  kind TEXT PRIMARY KEY,
  dismissed INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0
);
`;
export const OPEN_CAP = 3;

const row = (value: Record<string, unknown>): QuestionRow => {
  let detail: QuestionDetail | undefined;
  try {
    detail = value.detail ? (JSON.parse(String(value.detail)) as QuestionDetail) : undefined;
  } catch {
    detail = undefined;
  }
  const { detail: _raw, ...rest } = value;
  return {
    ...(rest as unknown as QuestionRow),
    place: JSON.parse(String(value.place)),
    phrased: !!value.phrased,
    ...(detail ? { detail } : {}),
  };
};

export class Questions {
  private db: Database;
  constructor(db: Database) {
    this.db = db;
    db.exec(QUESTIONS_SCHEMA);
    // Older stores: the question's facts, origin and concern are kept in one more column.
    const columns = db.prepare('PRAGMA table_info(watch_questions)').all() as { name: string }[];
    if (!columns.some((column) => column.name === 'detail'))
      db.exec('ALTER TABLE watch_questions ADD COLUMN detail TEXT');
  }
  // A kind you dismissed twice or more, more than you used: not asked again.
  quiet(kind: QuestionKind): boolean {
    const fb = this.db.prepare('SELECT dismissed, used FROM watch_question_feedback WHERE kind = ?').get(kind) as
      | { dismissed: number; used: number }
      | undefined;
    return !!fb && fb.dismissed >= 2 && fb.dismissed > fb.used;
  }
  // Adds the question unless it is already open, was dismissed in the last week, or its
  // kind went quiet. Returns its id when added.
  add(finding: Finding, now = Date.now()): number | undefined {
    if (this.quiet(finding.kind)) return undefined;
    const known = this.db
      .prepare(
        "SELECT id FROM watch_questions WHERE key = ? AND (status = 'open' OR (status = 'dismissed' AND at > ?))",
      )
      .get(finding.key, now - 7 * 24 * 3600_000) as { id: number } | undefined;
    if (known) return undefined;
    const result = this.db
      .prepare(
        "INSERT INTO watch_questions (kind, key, text, facts, place, status, phrased, at, detail) VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?)",
      )
      .run(
        finding.kind,
        finding.key,
        finding.template,
        finding.facts,
        JSON.stringify(finding.place),
        now,
        finding.detail ? JSON.stringify(finding.detail) : null,
      );
    // More than the cap open: the oldest steps back (answered by time, not by you).
    const open = this.open(100);
    for (const old of open.slice(OPEN_CAP))
      this.db.prepare("UPDATE watch_questions SET status = 'answered' WHERE id = ?").run(old.id);
    return Number(result.lastInsertRowid);
  }
  // Already asked, already checked and found fine, or dismissed in the last week: no
  // second check.
  seen(key: string, now = Date.now()): boolean {
    return !!this.db
      .prepare("SELECT id FROM watch_questions WHERE key = ? AND (status != 'dismissed' OR at > ?)")
      .get(key, now - 7 * 24 * 3600_000);
  }
  // Checked and nothing to ask: remembered so the same change is not checked again.
  checked(finding: Finding, now = Date.now()): void {
    if (this.seen(finding.key, now)) return;
    this.db
      .prepare(
        "INSERT INTO watch_questions (kind, key, text, facts, place, status, phrased, at) VALUES (?, ?, '', ?, ?, 'checked', 0, ?)",
      )
      .run(finding.kind, finding.key, finding.facts, JSON.stringify(finding.place), now);
  }
  // The open questions, newest first.
  open(limit = OPEN_CAP): QuestionRow[] {
    return (
      this.db
        .prepare("SELECT * FROM watch_questions WHERE status = 'open' ORDER BY at DESC, id DESC LIMIT ?")
        .all(limit) as Record<string, unknown>[]
    ).map(row);
  }
  get(id: number): QuestionRow | undefined {
    const value = this.db.prepare('SELECT * FROM watch_questions WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return value ? row(value) : undefined;
  }
  // An open question that no longer stands (it quoted words since replaced): gone, as if
  // never asked, so it may be asked again in the new words.
  withdraw(key: string): boolean {
    return (
      Number(this.db.prepare("DELETE FROM watch_questions WHERE key = ? AND status = 'open'").run(key).changes) > 0
    );
  }
  // What a question asked before facts were kept is about, found later (watcher.ts).
  setDetail(id: number, detail: QuestionDetail): void {
    this.db.prepare('UPDATE watch_questions SET detail = ? WHERE id = ?').run(JSON.stringify(detail), id);
  }
  // yes (it is intended), ask (sent to your agent), dismiss.
  settle(id: number, action: 'yes' | 'ask' | 'dismiss', now = Date.now()): QuestionRow | undefined {
    const current = this.get(id);
    if (current?.status !== 'open') return undefined;
    const status = action === 'dismiss' ? 'dismissed' : action === 'ask' ? 'asked' : 'answered';
    this.db.prepare('UPDATE watch_questions SET status = ?, at = ? WHERE id = ?').run(status, now, id);
    this.db
      .prepare(
        `INSERT INTO watch_question_feedback (kind, dismissed, used) VALUES (?, ?, ?)
         ON CONFLICT(kind) DO UPDATE SET dismissed = dismissed + excluded.dismissed, used = used + excluded.used`,
      )
      .run(current.kind, action === 'dismiss' ? 1 : 0, action === 'dismiss' ? 0 : 1);
    return this.get(id);
  }
}

// The fill-in sentence an older Yamori asked when the model's own question ran too long. It
// said nothing about the change; such questions are no longer asked (acceptVerdict).
const OLD_FILL_IN = [
  /^\S+\(\) now returns something different, and .+ uses it\. Is that intended\?$/,
  /^\S+\(\) changed in a way .+ may not expect\. Is that intended\?$/,
];
export const isOldFillIn = (text: string) => OLD_FILL_IN.some((pattern) => pattern.test(text.trim()));

export const QUESTION_LIMITS = { chars: 220, words: 36, reason: 300, facts: 4, fact: 140, diff: 14, line: 160 };
// The question the check writes: it must name what it is about and stay one short question.
export function acceptQuestion(value: unknown, finding: Pick<Finding, 'names'>): string {
  const text = String((value as { question: string }).question)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text.endsWith('?')) throw new AttemptFailure('schema', 'A question ends with a question mark.');
  if (text.length > QUESTION_LIMITS.chars || text.split(' ').length > QUESTION_LIMITS.words)
    throw new AttemptFailure('schema', 'Too long for one question.');
  const lower = text.toLowerCase();
  if (!finding.names.every((name) => lower.includes(name.toLowerCase().replace(/\(\)$/, ''))))
    throw new AttemptFailure('schema', `Keep the names: ${finding.names.join(', ')}.`);
  return text;
}
// --- checking before asking ---
// The local agent checks a finding itself with read-only tools and answers fine, problem
// or unsure. Only a problem becomes a question, and only when the question names what it
// is about and cites a real line (path, line) that shares words with it; anything else is
// treated as unsure and nothing is shown.
export interface Verdict {
  verdict: 'fine' | 'problem' | 'unsure';
  question: string | null;
  reason: string | null;
  evidence: { path: string; line: number } | null;
}
export const VERDICT_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  // Only the verdict: small models leave the rest out when it is fine.
  required: ['verdict'],
  properties: {
    verdict: { type: 'string', enum: ['fine', 'problem', 'unsure'] },
    question: { type: ['string', 'null'], maxLength: 1000 },
    reason: { type: ['string', 'null'], maxLength: 2000 },
    evidence: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['path', 'line'],
      properties: { path: { type: 'string' }, line: { type: 'integer' } },
    },
  },
};
const words = (text: string) =>
  new Set(
    (
      text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .match(/[a-z0-9]+/g) ?? []
    )
      .filter((word) => word.length >= 4)
      .map((word) => word.replace(/s$/, '')),
  );
export function acceptVerdict(
  value: unknown,
  finding: Pick<Finding, 'names' | 'hint'>,
  readLine: (path: string, line: number) => string | undefined,
): { verdict: Verdict['verdict']; question?: string; reason?: string; evidence?: { path: string; line: number } } {
  const answer = value as Verdict;
  if (answer.verdict !== 'problem') return { verdict: answer.verdict };
  const evidence = answer.evidence;
  const line = evidence ? readLine(evidence.path.replace(/^\.\//, ''), evidence.line) : undefined;
  if (!evidence || !line?.trim()) return { verdict: 'unsure' };
  const raw = String(answer.question ?? '');
  if (!finding.names.every((name) => raw.toLowerCase().includes(name.toLowerCase().replace(/\(\)$/, ''))))
    return { verdict: 'unsure' };
  // Its own question or none: a template in its place ("changed in a way … may not expect")
  // says nothing about what could go wrong. Too long, or no reason for it: not asked.
  let question: string;
  try {
    question = acceptQuestion({ question: raw }, finding);
  } catch {
    return { verdict: 'unsure' };
  }
  const reason = String(answer.reason ?? '').trim();
  if (reason.split(/\s+/).length < 4) return { verdict: 'unsure' };
  const said = words(`${raw} ${reason}`);
  if (![...words(line)].some((word) => said.has(word))) return { verdict: 'unsure' };
  return {
    verdict: 'problem',
    question,
    reason:
      reason.length > QUESTION_LIMITS.reason ? `${reason.slice(0, QUESTION_LIMITS.reason - 1).trimEnd()}…` : reason,
    evidence: { path: evidence.path.replace(/^\.\//, ''), line: evidence.line },
  };
}
// --- what changed, as facts (no model) ---
const KEYWORDS = new Set(
  (
    'and as assert async await break case catch class const continue def default del delete do elif else except export ' +
    'extends false finally for from function global if import in instanceof is lambda let new nonlocal none not null of ' +
    'or pass raise return self cls static super switch this throw true try typeof undefined var void while with yield ' +
    'None True False print len str int float bool list dict set tuple range isinstance enumerate zip sorted min max sum ' +
    'any all open type object Exception ValueError TypeError KeyError Error JSON Math Object Array String Number Promise console'
  ).split(' '),
);
// The names a function body reaches outside itself: functions, constants, settings and
// classes it uses, not its own parameters and locals, nor words inside strings or comments.
function namesUsed(text: string): Set<string> {
  const head = text.split('\n')[0] ?? '';
  // Docstrings and template strings first (they span lines), then strings and comments per line.
  const body = text
    .split('\n')
    .slice(1)
    .join('\n')
    .replace(/(?:\b[rbfuRBFU]{1,2})?("""|'''|`)[\s\S]*?\1/g, '""')
    .split('\n')
    .map((line) => line.replace(/(?:\b[rbfuRBFU]{1,2})?(["'])(?:\\.|(?!\1).)*\1/g, '""').replace(/(?:#|\/\/).*$/, ''))
    .join('\n');
  const params = new Set(paramNames(head));
  const local = new Set<string>([
    ...[...body.matchAll(/(?:^|[\s,(])([A-Za-z_]\w*)\s*(?::[^=\n]+)?=(?!=)/gm)].map((match) => match[1] as string),
    ...[...body.matchAll(/\b(?:for|as|let|const|var)\s+([A-Za-z_]\w*)/g)].map((match) => match[1] as string),
    ...[...body.matchAll(/\bfor\s+([A-Za-z_][\w\s,]*?)\s+in\b/g)].flatMap((match) =>
      (match[1] ?? '').split(',').map((name) => name.trim()),
    ),
  ]);
  const found = new Set<string>();
  for (const match of body.matchAll(/(?<![\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(\s*\()?/g)) {
    const chain = (match[1] ?? '').split('.');
    const root = chain[0] ?? '';
    if (!root || (local.has(root) && !params.has(root))) continue;
    // What it reads from an input or itself (settings.prices_path, self.client): the
    // attribute, not the input; a method called on one (name.lower()) is left out.
    const input = params.has(root) || root === 'self' || root === 'this';
    if (input && (chain.length < 2 || (match[2] && chain.length < 3))) continue;
    if (!input && KEYWORDS.has(root)) continue;
    // A method called on a setting (settings.file.read()) is the setting.
    const parts = match[2] && chain.length >= 3 ? chain.slice(0, -1) : chain;
    found.add(parts.slice(0, 3).join('.'));
  }
  return found;
}
const clipped = (line: string) =>
  line.length > QUESTION_LIMITS.fact ? `${line.slice(0, QUESTION_LIMITS.fact - 1).trimEnd()}…` : line;
const difference = (a: string[], b: string[]) => a.filter((item) => !b.includes(item));
/** What changed in one function, from its code before and after: no model. */
export function changeFacts(
  name: string,
  file: string,
  before: string,
  after: string,
  callers: string[] = [],
): ChangeFacts {
  const head = (text: string) => text.split('\n')[0]?.trim() ?? '';
  const diff = lineDiff(before, after).filter((line) => line.startsWith('- ') || line.startsWith('+ '));
  const removed = diff.filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
  const added = diff.filter((line) => line.startsWith('+ ')).map((line) => line.slice(2));
  const [was, now] = [paramNames(head(before)), paramNames(head(after))];
  const change = describeChange(before, after);
  const raising = (lines: string[]) =>
    lines.filter((line) => /^\s*(?:raise|throw)\b/.test(line)).map((line) => clipped(line.trim()));
  const [usedBefore, usedNow] = [[...namesUsed(before)], [...namesUsed(after)]];
  const facts: ChangeFacts = {
    fn: name,
    file,
    diff: diff
      .slice(0, QUESTION_LIMITS.diff)
      .map((line) => (line.length > QUESTION_LIMITS.line ? `${line.slice(0, QUESTION_LIMITS.line - 1)}…` : line)),
    callers: callers.slice(0, 4),
  };
  if (difference(was, now).length || difference(now, was).length)
    facts.takes = { gone: difference(was, now), came: difference(now, was) };
  if (change.returns[0].join() !== change.returns[1].join())
    facts.returns = {
      before: change.returns[0].slice(0, 2).map(clipped),
      after: change.returns[1].slice(0, 2).map(clipped),
    };
  const raises = [raising(removed), raising(added)] as const;
  if (raises[0].join() !== raises[1].join())
    facts.raises = { before: raises[0].slice(0, 2), after: raises[1].slice(0, 2) };
  const uses = {
    gone: difference(usedBefore, usedNow).slice(0, QUESTION_LIMITS.facts),
    came: difference(usedNow, usedBefore).slice(0, QUESTION_LIMITS.facts),
  };
  if (uses.gone.length || uses.came.length) facts.uses = uses;
  return facts;
}
/** The facts in one line: "no longer takes x; now uses load_profile; no longer uses settings.path". */
export function changeWords(facts: ChangeFacts | undefined): string {
  if (!facts) return '';
  return [
    facts.takes?.gone.length ? `no longer takes ${facts.takes.gone.join(', ')}` : '',
    facts.takes?.came.length ? `now takes ${facts.takes.came.join(', ')}` : '',
    facts.returns ? 'what it returns changed' : '',
    facts.raises ? 'the errors it raises changed' : '',
    facts.uses?.came.length ? `now uses ${facts.uses.came.join(', ')}` : '',
    facts.uses?.gone.length ? `no longer uses ${facts.uses.gone.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}
// What a check reads: only the lines that changed (- before, + after), the first line
// before and after when it changed (how it is called), and each place that calls it.
export function changeHint(before: string, after: string): { gone: string[]; returns: boolean } {
  const head = (text: string) => text.split('\n')[0]?.trim() ?? '';
  const now = paramNames(head(after));
  const change = describeChange(before, after);
  return {
    gone: paramNames(head(before)).filter((param) => !now.includes(param)),
    returns: change.returns[0].join() !== change.returns[1].join(),
  };
}
export function changeContext(name: string, before: string, after: string, sites: string[]): string {
  const diff = lineDiff(before, after);
  const head = (text: string) => text.split('\n')[0]?.trim() ?? '';
  const change = describeChange(before, after);
  const [was, now] = [paramNames(head(before)), paramNames(head(after))];
  const gone = was.filter((param) => !now.includes(param));
  const came = now.filter((param) => !was.includes(param));
  const facts = [
    gone.length
      ? `Fact: ${name} no longer takes ${gone.join(', ')}${came.length ? ` (it takes ${came.join(', ')} instead)` : ''}. A call that passes ${gone[0]}=… by name now fails.`
      : came.length
        ? `Fact: ${name} now also takes ${came.join(', ')}.`
        : '',
    change.returns[0].join() !== change.returns[1].join() && change.returns[0].length + change.returns[1].length
      ? `Fact: what it returns changed: ${change.returns[0].join('; ') || '(nothing)'} → ${change.returns[1].join('; ') || '(nothing)'}. A caller that uses the result now gets something different; that is a problem unless the caller was changed to match.`
      : '',
  ].filter(Boolean);
  return [
    head(before) !== head(after) ? `How ${name} is declared:\nBefore: ${head(before)}\nNow:    ${head(after)}` : '',
    facts.join('\n'),
    `The lines of ${name} that changed (- removed, + added):\n${diff.slice(0, 40).join('\n') || '(none)'}`,
    sites.length ? `Where ${name} is called:\n${sites.join('\n\n')}` : `Nothing else calls ${name}.`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 5000);
}
export function investigateTask(
  finding: Finding,
  readLine: (path: string, line: number) => string | undefined,
): AgentTask<ReturnType<typeof acceptVerdict>> {
  return {
    system: [
      'You check one code change for the founder before bothering them. You get the lines that changed',
      'and every place that calls the changed function; read more with the tools if you need to.',
      'Go through each call: does it still match the new code? A problem is: a call passes an argument',
      'name or count the function no longer takes; a call uses what it returns, and what it returns',
      'changed (shape, type, meaning); or a default the caller relies on changed. Comments, wording and',
      'internal renames that callers never see are fine. Answer "fine", "problem" or "unsure".',
      `For a problem: one plain question for the founder, at most 20 words, that names ${finding.names.join(', ')}`,
      'and the concrete issue, the reason in one sentence, and the path and line of the call it breaks.',
      'Do not invent problems.',
    ].join(' '),
    user: `${finding.facts}\n\n${finding.context ?? ''}\n\nReturn {"verdict": "fine"|"problem"|"unsure", "question": … | null, "reason": … | null, "evidence": {"path": …, "line": n} | null}.`,
    schema: VERDICT_SCHEMA,
    accept: (value) => acceptVerdict(value, finding, readLine),
    temperature: 0,
  };
}

// A caller as said in words: a function as name(), a script section in quotes.
const said = (caller: string) => {
  const [file, name = ''] = caller.split('#');
  return /^[A-Za-z_][\w.]*$/.test(name) ? `${name}()` : `"${name}" in ${file}`;
};
const saidAt = (caller: string) =>
  said(caller).endsWith('()') ? `${said(caller)} in ${caller.split('#')[0]}` : said(caller);
const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

// --- the findings (deterministic) ---
// A function whose code changed and that more than one stage depends on, or that code
// in other files calls.
export function sharedChange({
  file,
  symbol,
  hash,
  stages,
  callers,
  place,
}: {
  file: string;
  symbol: string;
  hash: string;
  stages: string[];
  callers: string[];
  place: Place;
}): Finding | undefined {
  const others = callers.filter((caller) => !caller.startsWith(`${file}#`));
  const named = [...new Set(stages)];
  if (named.length < 2 && !others.length) return undefined;
  const users = named.length >= 2 ? named : [...named, ...others.map(said)];
  const shown = users.slice(0, 3);
  return {
    kind: 'shared-change',
    key: `change:${file}#${symbol}:${hash}`,
    names: [`${symbol}()`],
    facts:
      `${symbol}() in ${file} changed. ${named.length ? `Stages that use it: ${list(named)}.` : ''} ${others.length ? `Called from: ${list(others.slice(0, 4).map(saidAt))}.` : ''}`.trim(),
    template: `${symbol}() just changed. ${shown.length === 1 ? 'Does' : 'Do'} ${list(shown)} still work the way you expect?`,
    place,
  };
}
// A plan step that changes a function called from files the plan does not touch.
export function planGap({
  planId,
  step,
  symbol,
  file,
  callers,
  place,
}: {
  planId: string;
  step: { id: string; title: string };
  symbol: string;
  file: string;
  callers: string[];
  place: Place;
}): Finding | undefined {
  if (!callers.length) return undefined;
  const names = callers.slice(0, 3).map(said);
  return {
    kind: 'plan-gap',
    key: `plan:${planId}:${step.id}:${symbol}`,
    names: [`${symbol}()`],
    facts: `The plan step "${step.title}" changes ${symbol}() in ${file}. Also called from ${list(callers.slice(0, 4).map(saidAt))}, which the plan does not change.`,
    template: `The plan changes ${symbol}(), but ${list(names)} also use${names.length === 1 ? 's' : ''} it. Should the plan cover ${names.length === 1 ? 'it' : 'them'} too?`,
    place: { ...place, planStep: step.id },
  };
}
