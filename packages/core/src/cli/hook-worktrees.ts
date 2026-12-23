// `yamori hook` in a repo with parallel worktrees: what an agent cannot see from its own checkout,
// said when its own tool call makes it matter, and once per session for each file:
//   it reads or edits a file another worktree is changing    who, and their change when it is short
//   its edit no longer merges with that other worktree         that git cannot combine the two
//   it edits a file outside its worktree's task_brief         the brief's scope
//   it lists or adds worktrees (git worktree list / add)      what each one changes, and where two meet
// Facts only, from git, the map and the handoff log. A repo with one checkout costs one folder look.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { called } from '../mcp/worktree-facts.ts';
import { binaryPath, cacheDir } from '../paths.ts';
import { mergeFacts } from '../project/worktree-merge.ts';
import {
  driftOf,
  fileDiff,
  gitFolders,
  othersChanging,
  type StagePlace,
  stagesByFile,
  type WorktreeReport,
  worktreeOf,
} from '../project/worktrees.ts';

// Characters: one answer, all of a session's, and a change shown rather than only named.
const ANSWER_CHARS = 1500;
export const WORKTREE_CHARS = 4000;
const DIFF_CHARS = 700;
// The facts are kept this long; with more worktrees than AT_ONCE they are read in the background,
// and facts up to OLD_MS answer meanwhile.
const FRESH_MS = 15_000;
const OLD_MS = 10 * 60_000;
const AT_ONCE = 8;
const LISTED = 10;
// Session keys (hook.ts): characters said here, and what was said of each file.
const SAID_CHARS = '@worktree-chars';
const SAID_LIST = '@worktree-list';
const SAID_OTHERS = '@worktree-others:';
const SAID_BRIEF = '@worktree-brief:';
const SAID_CHANGE = '@worktree-change:';
// A file other worktrees change too (their names), and that its edit was said not to merge.
const WITH = '@worktree-with:';
const SAID_CLASH = '@worktree-clash:';
// The longest a call waits for git's answer on merging.
const CLASH_MS = 2500;

/** How many linked worktrees the repo around `cwd` has: a folder listing, no git. */
export function linkedWorktrees(cwd: string): number {
  const folders = gitFolders(cwd);
  if (!folders) return 0;
  try {
    return fs.readdirSync(path.join(folders.common, 'worktrees')).length;
  } catch {
    return 0;
  }
}

interface Facts {
  at: number;
  report: WorktreeReport;
  stages: [string, StagePlace[]][];
}
const factsFile = (root: string) => {
  const common = gitFolders(root)?.common ?? root;
  return path.join(
    cacheDir(),
    'hook-worktrees',
    `${crypto.createHash('sha256').update(common).digest('hex').slice(0, 24)}.json`,
  );
};
function saved(root: string): Facts | undefined {
  try {
    return JSON.parse(fs.readFileSync(factsFile(root), 'utf8'));
  } catch {
    return undefined;
  }
}
/** Reads the facts and keeps them for the next calls (`yamori hook --worktrees <folder>` in the background). */
export async function readFacts(root: string): Promise<Facts> {
  const { worktreeFacts } = await import('../mcp/worktree-facts.ts');
  const at = Date.now();
  const { report, stages } = await worktreeFacts(root, at);
  // Sessions and the log are not needed here.
  const slim = { ...report, handoffs: [], worktrees: report.worktrees.map((item) => ({ ...item, sessions: [] })) };
  const facts: Facts = { at, report: slim, stages: [...stages] };
  const file = factsFile(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const next = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(next, JSON.stringify(facts), { mode: 0o600 });
    fs.renameSync(next, file);
  } catch {
    /* Read again next time. */
  }
  return facts;
}
async function factsFor(root: string, count: number): Promise<Facts | undefined> {
  const known = saved(root);
  const age = known ? Date.now() - known.at : Number.POSITIVE_INFINITY;
  if (known && age < FRESH_MS) return known;
  if (count <= AT_ONCE) return readFacts(root);
  // One reader at a time: a mark that is newer than a reading takes is another call's.
  const mark = `${factsFile(root)}.reading`;
  const held = fs.statSync(mark, { throwIfNoEntry: false });
  if (!held || Date.now() - held.mtimeMs > 30_000) {
    fs.mkdirSync(path.dirname(mark), { recursive: true, mode: 0o700 });
    fs.writeFileSync(mark, '');
    const binary = binaryPath();
    const args = ['hook', '--worktrees', root];
    const child = binary
      ? spawn(binary, args, { detached: true, stdio: 'ignore', windowsHide: true })
      : spawn(process.execPath, [process.argv[1] as string, ...args], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
    child.on('error', () => {});
    child.unref();
  }
  return known && age < OLD_MS ? known : undefined;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What to say to a tool call; '' for nothing. `files`: absolute paths it read or edited;
 * `lists`: it listed or added worktrees. */
export async function worktreeNews(
  { cwd, files, edited, lists }: { cwd: string; files: string[]; edited: boolean; lists: boolean },
  sent: Map<string, string>,
): Promise<string> {
  const fresh = files.filter(
    (file) =>
      !sent.has(`${SAID_OTHERS}${file}`) ||
      (edited && !sent.has(`${SAID_BRIEF}${file}`)) ||
      (edited && sent.has(`${WITH}${file}`) && !sent.has(`${SAID_CLASH}${file}`)),
  );
  const spent = Number(sent.get(SAID_CHARS)) || 0;
  if ((!lists && !fresh.length) || spent >= WORKTREE_CHARS) return '';
  const count = linkedWorktrees(cwd);
  if (!count) return '';
  const facts = await factsFor(cwd, count);
  if (!facts) return '';
  const { report } = facts;
  const parts: string[] = [];
  if (lists && !sent.has(SAID_LIST)) {
    const text = overview(report);
    if (text) {
      parts.push(text);
      sent.set(SAID_LIST, '1');
    }
  }
  const stages = new Map(facts.stages);
  for (const absolute of fresh) {
    const at = worktreeOf(report.worktrees, absolute);
    if (!at) continue;
    const file = path.relative(at.path, absolute).split(path.sep).join('/');
    const lines: string[] = [];
    const shown: string[] = [];
    const others = sent.has(`${SAID_OTHERS}${absolute}`) ? [] : await othersChanging(report.worktrees, at, file);
    if (others.length) {
      lines.push(
        `${file} is also being changed in ${plural(others.length, 'other worktree')}, not in this checkout: ${others.slice(0, 4).map(called).join(', ')}${others.length > 4 ? ` +${others.length - 4} more` : ''}.`,
      );
      if (others.length <= 2)
        for (const other of others) {
          // The same change again (the file read in another checkout) is only named.
          const diff = await fileDiff(other, file);
          const change = `${SAID_CHANGE}${crypto.createHash('sha256').update(`${other.path}\n${file}\n${diff}`).digest('hex').slice(0, 16)}`;
          if (!diff || diff.length > DIFF_CHARS || sent.has(change)) continue;
          lines.push(`Its whole change in ${called(other)}:\n${diff}`);
          shown.push(change);
        }
    }
    // An edit to a file others change too: does it still merge with theirs? Asked at each such edit
    // until it does not, which is said once.
    const beside = others.length
      ? others
      : (sent.get(`${WITH}${absolute}`) ?? '')
          .split('\n')
          .flatMap((name) => report.worktrees.filter((item) => item.name === name && item.path !== at.path));
    let clash = false;
    if (edited && beside.length && !sent.has(`${SAID_CLASH}${absolute}`)) {
      const no = await clashWith(at, beside, file);
      if (no.length) {
        lines.push(
          `Git cannot merge this change to ${file} with ${no.map(called).join(' or ')} as it stands: both rewrite the same lines.`,
        );
        clash = true;
      }
    }
    const brief = at.brief;
    if (edited && brief && !sent.has(`${SAID_BRIEF}${absolute}`) && driftOf([file], brief, stages).length)
      lines.push(
        `${file} is outside this worktree's brief (${brief.files?.length ? `files in scope: ${brief.files.slice(0, 6).join(', ')}${brief.files.length > 6 ? ` +${brief.files.length - 6} more` : ''}` : 'its stages do not hold it'}).`,
      );
    const text = lines.join('\n');
    if (text && parts.join('\n\n').length + text.length > ANSWER_CHARS) break;
    if (others.length) {
      sent.set(`${SAID_OTHERS}${absolute}`, '1');
      sent.set(`${WITH}${absolute}`, others.map((item) => item.name).join('\n'));
    }
    if (clash) sent.set(`${SAID_CLASH}${absolute}`, '1');
    if (edited) sent.set(`${SAID_BRIEF}${absolute}`, '1');
    for (const change of shown) sent.set(change, '1');
    if (text) parts.push(text);
  }
  if (!parts.length) return '';
  const text = `Yamori, on the other worktrees of this repo:\n${parts.join('\n\n')}`;
  sent.set(SAID_CHARS, String(spent + text.length));
  return text;
}

// The worktrees among `others` whose work git cannot merge with this one's, in this file. The file
// just edited counts as it is on disk now, whatever the facts read a moment ago say of it.
type State = WorktreeReport['worktrees'][number];
async function clashWith(at: State, others: State[], file: string): Promise<State[]> {
  const mine = {
    ...at,
    files: at.files.some((one) => one.path === file)
      ? at.files.map((one) => (one.path === file ? { ...one, uncommitted: true } : one))
      : [...at.files, { path: file, status: 'M', uncommitted: true }],
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), CLASH_MS);
    timer.unref?.();
  });
  const asked = mergeFacts(
    at.path,
    [mine, ...others],
    [{ file, worktrees: [at.name, ...others.map((item) => item.name)], stages: [] }],
    { lands: false },
  ).catch(() => undefined);
  const facts = await Promise.race([asked, late]);
  clearTimeout(timer);
  return others.filter((other) =>
    facts?.pairs.some(
      (pair) =>
        !pair.clean &&
        pair.worktrees.includes(at.name) &&
        pair.worktrees.includes(other.name) &&
        pair.files.includes(file),
    ),
  );
}

// One line per worktree at work, then the files two of them change.
function overview(report: WorktreeReport): string {
  const busy = report.worktrees.filter((item) => item.active && (item.files.length || item.brief));
  if (!busy.length) return '';
  const rows = busy.slice(0, LISTED).map((item) => {
    const open = item.files.filter((file) => file.uncommitted).length;
    const files = item.files.map((file) => file.path);
    return `- ${called(item)}: ${plural(item.ahead, 'commit')}${open ? `, ${open} uncommitted` : ''}${files.length ? `; changes ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` +${files.length - 5} more` : ''}` : '; no changes yet'}${item.drift.length ? `; outside its brief: ${item.drift.slice(0, 3).join(', ')}` : ''}`;
  });
  if (busy.length > LISTED) rows.push(`- +${busy.length - LISTED} more`);
  const shared = report.overlaps.slice(0, 5).map((one) => `${one.file} (${one.worktrees.slice(0, 4).join(', ')})`);
  return `${rows.join('\n')}${shared.length ? `\nChanged in more than one: ${shared.join('; ')}${report.overlaps.length > 5 ? ` +${report.overlaps.length - 5} more` : ''}.` : ''}`.slice(
    0,
    ANSWER_CHARS,
  );
}
