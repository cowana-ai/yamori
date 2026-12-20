// Concerns crossed off (the map's "From your agents’ logs"): a problem the work since has
// settled does not need you any more. Read-only git and file reads; nothing is written to
// the repo.
//
//   code    what it decided (or a rule it broke, a package it added) is no longer in the code:
//           none of its added lines is in that file now. The commit that took it out is named
//           when git can tell (`git log -S`); else "not committed yet".
//   agent   commits landed since: the local agent (or, with none, the map's AI CLI) reads them
//           with the concern and says settled / open / unsure, citing the commit and one
//           changed line of its diff. Yamori's code checks the citation before crossing off.
//
// Crossed off, a concern shows as one struck-through line for a day, then leaves the list.
// Kept outside the repo: ~/.yamori/problems/<repo-id>-settled.json.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import type { Problem } from './detect.ts';

export interface Settled {
  how: 'code' | 'agent';
  // One plain sentence: why it no longer needs you.
  why: string;
  commit?: string;
  subject?: string;
  ts: number;
}
export interface Concern {
  id: string;
  kind: string;
  sentence: string;
  quote?: string;
  // The change it came from: repo files and their lines.
  changes: { file: string; added: string[]; removed: string[] }[];
  // When it happened: commits after this may have settled it.
  since: number;
}
export interface Commit {
  sha: string;
  subject: string;
  ts: number;
  // Its diff, cut short: "- old" / "+ new" lines per file.
  diff: string;
}

export class SettledStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'problems', `${repoId(root)}-settled.json`);
  }
  private all(): { settled: Record<string, Settled>; checked: Record<string, string> } {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { settled: data.settled ?? {}, checked: data.checked ?? {} };
    } catch {
      return { settled: {}, checked: {} };
    }
  }
  private save(data: { settled: Record<string, Settled>; checked: Record<string, string> }): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }
  get(id: string): Settled | undefined {
    return this.all().settled[id];
  }
  set(id: string, settled: Settled): void {
    const data = this.all();
    data.settled[id] = settled;
    delete data.checked[id];
    this.save(data);
  }
  /** The commit the agent last looked from (still open then). */
  checkedAt(id: string): string | undefined {
    return this.all().checked[id];
  }
  markChecked(id: string, head: string): void {
    const data = this.all();
    data.checked[id] = head;
    this.save(data);
  }
}

// Kinds whose concern is its added lines: when they are gone, so is the concern.
const BY_LINES = new Set(['assumed', 'broke-rule', 'new-dependency']);
const inRepo = (file: string | undefined) => !!file && !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');

/** A problem as a concern: what it says and the change it came from (repo files only). */
export function concernOf(problem: Pick<Problem, 'id' | 'kind' | 'sentence' | 'evidence' | 'ts' | 'facts'>): Concern {
  const changes = problem.evidence
    .filter((item) => item.type === 'diff' && inRepo(item.file) && item.lines?.length)
    .map((item) => ({
      file: item.file as string,
      added: (item.lines ?? []).filter((line) => line.startsWith('+')).map((line) => line.slice(1)),
      removed: (item.lines ?? []).filter((line) => line.startsWith('-')).map((line) => line.slice(1)),
    }));
  return {
    id: problem.id,
    kind: problem.kind,
    sentence: problem.sentence,
    ...(problem.facts?.quote ? { quote: problem.facts.quote } : {}),
    changes,
    since: problem.ts,
  };
}

const lineSet = (root: string, file: string) => {
  try {
    return new Set(
      fs
        .readFileSync(path.join(root, file), 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim()),
    );
  } catch {
    return undefined;
  }
};
const meaningful = (lines: string[]) => lines.map((line) => line.trim()).filter((line) => line.length >= 4);

/** None of the lines it added is in that file now (or the file is gone). */
export function codeSettled(concern: Concern, root: string): boolean {
  if (!BY_LINES.has(concern.kind)) return false;
  const checks = concern.changes.filter((change) => meaningful(change.added).length);
  if (!checks.length) return false;
  return checks.every((change) => {
    const now = lineSet(root, change.file);
    return !now || meaningful(change.added).every((line) => !now.has(line));
  });
}

const git = (root: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(
      'git',
      ['-C', root, ...args],
      { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, out) => resolve(error ? '' : String(out)),
    ),
  );
export const headOf = async (root: string) => {
  const sha = (await git(root, ['rev-parse', 'HEAD'])).trim();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
};

/** The commit after `since` that took this line out of the file, if git can tell. */
export async function removedBy(
  root: string,
  file: string,
  line: string,
  since: number,
): Promise<{ commit: string; subject: string } | 'uncommitted' | 'never'> {
  const out = await git(root, ['log', '-n', '1', '--format=%H%x09%ct%x09%s', `-S${line.trim()}`, '--', file]);
  const [sha, ct, ...subject] = out.trim().split('\t');
  // No commit ever had it: the change was never committed here (discarded, or on a branch
  // that is not this one).
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) return 'never';
  if (Number(ct) * 1000 < since) return 'uncommitted';
  // The last commit that changed it may be the one that added it (taken out since, but not
  // committed): only a commit whose file no longer has the line took it out.
  const then = await git(root, ['show', `${sha}:${file}`]);
  if (then.split(/\r?\n/).some((text) => text.trim() === line.trim())) return 'uncommitted';
  return { commit: sha, subject: subject.join('\t') };
}
/** Why the code no longer has it, in one sentence. */
export const goneWhy = (by: Awaited<ReturnType<typeof removedBy>> | undefined) =>
  by === 'never'
    ? 'The code no longer has this: the change was never committed here.'
    : by === 'uncommitted' || !by
      ? 'The code no longer has this (taken out, not committed yet).'
      : 'The code no longer has this.';

/** The commits after `since` (newest first, at most `max`), each with its diff cut short. */
export async function commitsSince(root: string, since: number, max = 6): Promise<Commit[]> {
  const out = await git(root, ['log', `-n${max}`, `--since=@${Math.floor(since / 1000)}`, '--format=%H%x09%ct%x09%s']);
  const commits: Commit[] = [];
  for (const row of out.split('\n').filter(Boolean)) {
    const [sha, ct, ...subject] = row.split('\t');
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) continue;
    const diff = await git(root, ['show', '--format=', '--unified=1', '--no-color', sha]);
    const lines = diff
      .split('\n')
      .filter((line) => /^(?:\+\+\+ b\/|[+-](?![+-]{2}))/.test(line))
      .map((line) => (line.startsWith('+++ b/') ? `FILE ${line.slice(6)}` : line));
    commits.push({ sha, subject: subject.join('\t'), ts: Number(ct) * 1000, diff: lines.join('\n').slice(0, 2500) });
  }
  return commits;
}

export interface SettleAnswer {
  verdict: 'settled' | 'open' | 'unsure';
  commit?: string;
  subject?: string;
  why: string;
}
export const SETTLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'commit', 'why', 'line'],
  properties: {
    verdict: { type: 'string', enum: ['settled', 'open', 'unsure'] },
    commit: { type: ['string', 'null'], maxLength: 40 },
    why: { type: 'string', maxLength: 240 },
    line: { type: ['string', 'null'], maxLength: 300 },
  },
} as const;

// The rules the model gets before the question.
const SETTLE_RULES = [
  'You are a read-only helper inside Yamori.',
  'You never write source, tests or files. You only answer with JSON.',
  'If you are not sure, answer "unsure" rather than guessing.',
  'End with exactly one JSON object that matches the schema, and nothing else.',
].join(' ');
interface SettleTask {
  system: string;
  user: string;
  schema: object;
  accept: (value: unknown) => SettleAnswer;
}
/**
 * The question for the map's AI CLI: did the commits since settle this concern? It must cite
 * the commit and one changed line of its diff. Yamori checks both.
 */
export function settleTask(concern: Concern, commits: Commit[]): SettleTask {
  const change = concern.changes
    .map((item) =>
      [
        `FILE ${item.file}`,
        ...item.removed.slice(0, 12).map((line) => `- ${line}`),
        ...item.added.slice(0, 12).map((line) => `+ ${line}`),
      ].join('\n'),
    )
    .join('\n')
    .slice(0, 2000);
  const list = commits
    .map((commit) => `COMMIT ${commit.sha.slice(0, 12)} ${commit.subject}\n${commit.diff}`)
    .join('\n\n');
  return {
    system: SETTLE_RULES,
    user: `A developer was shown this concern about their project:
CONCERN: ${concern.sentence}${concern.quote ? `\nTHE AGENT SAID: “${concern.quote}”` : ''}
${change ? `THE CHANGE IT CAME FROM:\n${change}\n` : ''}
These commits landed since (newest first):
${list}

Did any of them settle the concern: undo it, change it so it no longer holds, or make it what the developer wanted?
Answer: verdict "settled" (then cite the commit id and one changed line from that commit's diff, copied exactly, without + or -), "open" (it still holds), or "unsure". why: one plain sentence for the developer, no code.`,
    schema: SETTLE_SCHEMA,
    // Settled only with a real citation: the commit is one of these, its line in that diff.
    accept: (value) => {
      const answer = value as { verdict?: string; commit?: string | null; why?: string; line?: string | null };
      const why = String(answer.why ?? '').trim();
      if (answer.verdict !== 'settled') return { verdict: answer.verdict === 'open' ? 'open' : 'unsure', why };
      const prefix = String(answer.commit ?? '')
        .trim()
        .toLowerCase();
      const commit = prefix.length >= 7 ? commits.find((item) => item.sha.startsWith(prefix)) : undefined;
      const want = String(answer.line ?? '')
        .replace(/^[+-]\s?/, '')
        .trim();
      const cited =
        !!commit &&
        want.length >= 4 &&
        commit.diff.split('\n').some((line) => /^[+-]/.test(line) && line.slice(1).trim() === want);
      return cited && commit
        ? { verdict: 'settled', commit: commit.sha, subject: commit.subject, why }
        : { verdict: 'unsure', why };
    },
  };
}

/** The question asked of the map's AI CLI: one structured answer. */
export async function settleWithModel(
  model: (prompt: string, schema: object) => Promise<string>,
  concern: Concern,
  commits: Commit[],
): Promise<SettleAnswer> {
  const task = settleTask(concern, commits);
  try {
    const raw = await model(`${task.system}\n\n${task.user}`, task.schema);
    return task.accept(JSON.parse(raw));
  } catch {
    return { verdict: 'unsure', why: '' };
  }
}

/**
 * Asks about the open concerns the latest commits may have settled, one at a time: each one
 * once per HEAD, at most five per round. `ask` is the map's AI CLI.
 */
const asking = new Set<string>();
export async function settleWith(
  input: { root: string; home?: string; now?: () => number },
  concerns: Concern[],
  ask: (concern: Concern, commits: Commit[]) => Promise<SettleAnswer>,
  done: () => void,
): Promise<void> {
  if (asking.has(input.root)) return;
  asking.add(input.root);
  try {
    const head = await headOf(input.root);
    if (!head) return;
    const store = new SettledStore(input.root, { ...(input.home ? { home: input.home } : {}) });
    for (const concern of concerns.slice(0, 5)) {
      if (store.get(concern.id) || store.checkedAt(concern.id) === head) continue;
      const commits = await commitsSince(input.root, concern.since);
      if (!commits.length) {
        store.markChecked(concern.id, head);
        continue;
      }
      const answer = await ask(concern, commits);
      if (answer.verdict === 'settled' && answer.commit)
        store.set(concern.id, {
          how: 'agent',
          why: answer.why || 'A later commit settled this.',
          commit: answer.commit,
          ...(answer.subject ? { subject: answer.subject } : {}),
          ts: input.now?.() ?? Date.now(),
        });
      else store.markChecked(concern.id, head);
      done();
    }
  } finally {
    asking.delete(input.root);
  }
}
