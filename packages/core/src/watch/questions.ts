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

export type QuestionKind = 'shared-change' | 'plan-gap';
export interface Place {
  part?: string;
  stage?: string;
  file?: string;
  line?: number;
  planStep?: string;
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

const row = (value: Record<string, unknown>): QuestionRow => ({
  ...(value as unknown as QuestionRow),
  place: JSON.parse(String(value.place)),
  phrased: !!value.phrased,
});

export class Questions {
  private db: Database;
  constructor(db: Database) {
    this.db = db;
    db.exec(QUESTIONS_SCHEMA);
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
        "INSERT INTO watch_questions (kind, key, text, facts, place, status, phrased, at) VALUES (?, ?, ?, ?, ?, 'open', 0, ?)",
      )
      .run(finding.kind, finding.key, finding.template, finding.facts, JSON.stringify(finding.place), now);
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

// The question the check writes: it must name what it is about and stay one short question.
export function acceptQuestion(value: unknown, finding: Pick<Finding, 'names'>): string {
  const text = String((value as { question: string }).question)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text.endsWith('?')) throw new AttemptFailure('schema', 'A question ends with a question mark.');
  if (text.length > 180 || text.split(' ').length > 28)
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
  let question: string;
  try {
    question = acceptQuestion({ question: raw }, finding);
  } catch {
    // Small models write long questions: a short one from what Yamori read, at the line.
    const name = finding.names[0];
    const where = `${evidence.path.replace(/^\.\//, '')} line ${evidence.line}`;
    const gone = finding.hint?.gone.find((param) => new RegExp(`\\b${param}\\s*=`).test(line));
    question = gone
      ? `${name} no longer takes ${gone}, but ${where} still passes it. Should that call change too?`
      : finding.hint?.returns
        ? `${name} now returns something different, and ${where} uses it. Is that intended?`
        : `${name} changed in a way ${where} may not expect. Is that intended?`;
  }
  const said = words(`${raw} ${answer.reason ?? ''}`);
  if (![...words(line)].some((word) => said.has(word))) return { verdict: 'unsure' };
  return {
    verdict: 'problem',
    question,
    reason: String(answer.reason ?? '')
      .trim()
      .slice(0, 300),
    evidence: { path: evidence.path.replace(/^\.\//, ''), line: evidence.line },
  };
}
// What kind of change it is, read from the code (no model): only comments or blank lines;
// only names renamed consistently (a parameter, which callers can pass by name, or names
// inside, which they cannot see); a changed return; anything else.
export interface ChangeKind {
  kind: 'comments' | 'internal-rename' | 'param-rename' | 'other';
  renames: [string, string][];
  returns: [string[], string[]];
}
const COMMENT = /^\s*(?:#|\/\/|\/\*|\*|$)/;
const tokens = (line: string) => line.trim().match(/[A-Za-z_]\w*|\d[\w.]*|\S/g) ?? [];
export function changeKind(removed: string[], added: string[], before: string): ChangeKind {
  const returns: [string[], string[]] = [
    removed.filter((line) => /^\s*(?:return|yield)\b/.test(line)).map((line) => line.trim()),
    added.filter((line) => /^\s*(?:return|yield)\b/.test(line)).map((line) => line.trim()),
  ];
  const code = (lines: string[]) => lines.filter((line) => !COMMENT.test(line));
  const [gone, come] = [code(removed), code(added)];
  if (!gone.length && !come.length) return { kind: 'comments', renames: [], returns };
  const map = new Map<string, string>();
  const bound = new Set<string>([
    ...paramNames(before.split('\n')[0] ?? ''),
    ...[...before.matchAll(/^\s*([A-Za-z_][\w\s,]*?)\s*(?:[-+*/]?=)(?!=)/gm)].flatMap((match) =>
      (match[1] ?? '').split(',').map((name) => name.trim()),
    ),
    ...[...before.matchAll(/\bfor\s+([A-Za-z_][\w\s,]*?)\s+in\b/g)].flatMap((match) =>
      (match[1] ?? '').split(',').map((name) => name.trim()),
    ),
  ]);
  const renamed =
    gone.length === come.length &&
    gone.every((line, index) => {
      const [a, b] = [tokens(line), tokens(come[index] ?? '')];
      if (a.length !== b.length) return false;
      return a.every((token, at) => {
        const other = b[at] as string;
        if (token === other) return true;
        if (!/^[A-Za-z_]/.test(token) || !/^[A-Za-z_]/.test(other)) return false;
        // Only a name the function binds itself (a parameter, an assignment, a loop name),
        // never an attribute or a module (F.softmax → torch.softmax is a different call).
        if (a[at - 1] === '.' || !bound.has(token)) return false;
        if (map.has(token) && map.get(token) !== other) return false;
        map.set(token, other);
        return true;
      });
    });
  if (!renamed || !map.size) return { kind: 'other', renames: [], returns };
  const params = new Set(tokens(before.split('\n')[0] ?? ''));
  const renames = [...map.entries()];
  return { kind: renames.some(([from]) => params.has(from)) ? 'param-rename' : 'internal-rename', renames, returns };
}
// What a check reads: only the lines that changed (- before, + after), the first line
// before and after when it changed (how it is called), and each place that calls it.
// The parameter names in a declaration line: the first name of each argument.
export function paramNames(head: string): string[] {
  const inside = /\(([\s\S]*)\)/.exec(head)?.[1] ?? '';
  return inside
    .split(',')
    .map((part) => /^\s*\**\s*([A-Za-z_]\w*)/.exec(part)?.[1])
    .filter((name): name is string => !!name && name !== 'self' && name !== 'cls');
}
// The lines that changed, as "- removed" and "+ added" (longest common run kept).
export function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const width = b.length + 1;
  // keep[i * width + j]: the longest common run of a[i..] and b[j..].
  const keep = new Int32Array((a.length + 1) * width);
  const at = (i: number, j: number) => keep[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      keep[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const diff: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) diff.push(`- ${a[i++]}`);
    else diff.push(`+ ${b[j++]}`);
  }
  return diff;
}
export function describeChange(before: string, after: string): ChangeKind {
  const diff = lineDiff(before, after);
  return changeKind(
    diff.filter((line) => line.startsWith('- ')).map((line) => line.slice(2)),
    diff.filter((line) => line.startsWith('+ ')).map((line) => line.slice(2)),
    before,
  );
}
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
