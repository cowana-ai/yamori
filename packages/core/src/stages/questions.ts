// Yamori asks: the questions the map keeps for you, and what a commit changed in a function,
// read from its code before and after (no model). Each question is about one commit's change
// in how the program behaves (stages/behaviour.ts); at most 3 are open. Older Yamoris kept
// other kinds here (a changed shared function, a plan gap, a step's stage): they are kept in
// the file but no longer shown or asked.

import type { CommitBehaviour } from './behaviour.ts';
import type { Database } from './sqlite.ts';
import { describeChange, lineDiff, paramNames } from './diff.ts';

// behaviour: what a commit changed in how the program behaves (stages/behaviour.ts). Rows of
// older kinds may still be in the file; they are not shown.
export type QuestionKind = 'behaviour';
export interface Place {
  part?: string;
  stage?: string;
  file?: string;
  line?: number;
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
export interface QuestionDetail {
  change?: ChangeFacts;
  origin?: Origin;
  behaviour?: CommitBehaviour;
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
  // Shown with the question: the change's facts and where it came from.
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
  // Adds the question unless it is already open or was dismissed in the last week (a commit's
  // behaviour change never goes quiet: the map's settings set how big a change must be).
  // Returns its id when added.
  add(finding: Finding, now = Date.now()): number | undefined {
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
  // The open questions, newest first (a commit's behaviour change; older kinds are not shown).
  open(limit = OPEN_CAP): QuestionRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM watch_questions WHERE status = 'open' AND kind = 'behaviour' ORDER BY at DESC, id DESC LIMIT ?",
        )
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
  // What a question is about, found after it was kept.
  setDetail(id: number, detail: QuestionDetail): void {
    this.db.prepare('UPDATE watch_questions SET detail = ? WHERE id = ?').run(JSON.stringify(detail), id);
  }
  // yes (it is intended), ask (sent to your agent), dismiss.
  settle(id: number, action: 'yes' | 'ask' | 'dismiss', now = Date.now()): QuestionRow | undefined {
    const current = this.get(id);
    if (current?.status !== 'open') return undefined;
    const status = action === 'dismiss' ? 'dismissed' : action === 'ask' ? 'asked' : 'answered';
    this.db.prepare('UPDATE watch_questions SET status = ?, at = ? WHERE id = ?').run(status, now, id);
    return this.get(id);
  }
}

// How much of a change's facts are kept: names used, one fact's length, diff lines and their length.
export const QUESTION_LIMITS = { facts: 4, fact: 140, diff: 14, line: 160 };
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
