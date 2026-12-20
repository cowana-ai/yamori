// The commits Yamori asks about: those on the checked-out line since the map last looked (merges
// count as one, a pull request at a time), a few at most and only from the last days on a first look.
// Each is read with read-only git (timeline/git.ts) and its important behaviour changes
// (behaviour.ts) become one question, with who made it and its subject. No model here.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { catFile, git } from '../timeline/git.ts';
import type { Origin, Questions } from '../watch/questions.ts';
import { BEHAVIOUR_LIMITS, type BehaviourInput, behaviourOf, behaviourSentence } from './behaviour.ts';

// biome-ignore lint/suspicious/noExplicitAny: the stage store is untyped (stages/db.ts).
type StageDb = any;
export const LAST_KEY = 'asks:behaviour:last';
// How many functions must run a change before it is asked about, when set (the map's settings).
export const MIN_KEY = 'asks:behaviour:min';

export type CommitsInput = Omit<BehaviourInput, 'commit' | 'files'> & {
  root: string;
  db: StageDb;
  questions: Pick<Questions, 'add'>;
  // Whether a file is read as code (has a grammar).
  isCode: (file: string) => boolean;
  // A file's text as the map reads it (project.sourceView).
  view: (file: string, text: string) => string;
};

const email = (root: string) =>
  new Promise<string>((resolve) =>
    execFile('git', ['config', 'user.email'], { cwd: root, windowsHide: true, timeout: 5000 }, (error, stdout) => resolve(error ? '' : String(stdout).trim().toLowerCase())),
  );

/** Looks at new commits once; returns how many questions it added. */
export async function askAboutCommits(input: CommitsInput): Promise<number> {
  const { root, db } = input;
  const headSha = (await git(root, ['log', '-1', '--format=%H']).catch(() => '')).trim();
  if (!/^[0-9a-f]{40}$/.test(headSha)) return 0;
  const last = db.meta(LAST_KEY) || '';
  if (last === headSha) return 0;
  const known = last && (await git(root, ['cat-file', '-e', `${last}^{commit}`]).then(() => true, () => false));
  const range = known ? [`${last}..${headSha}`] : [headSha, `--since=${BEHAVIOUR_LIMITS.days}.days`];
  const listed = (await git(root, ['log', '--first-parent', `--max-count=${BEHAVIOUR_LIMITS.commits}`, '--format=%H%x1f%an%x1f%ae%x1f%ct%x1f%s', ...range]).catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha = '', author = '', mail = '', seconds = '', subject = ''] = line.split('\x1f');
      return { sha, author, mail: mail.toLowerCase(), at: Number(seconds) * 1000, subject };
    })
    .reverse();
  const me = listed.length ? await email(root) : '';
  let added = 0;
  for (const commit of listed) {
    const changed = (await git(root, ['diff', '--name-only', `${commit.sha}^`, commit.sha]).catch(() => ''))
      .split('\n')
      .filter((file) => file && input.isCode(file))
      .slice(0, BEHAVIOUR_LIMITS.files);
    if (!changed.length) continue;
    const blobs = await catFile(root, changed.flatMap((file) => [`${commit.sha}^:${file}`, `${commit.sha}:${file}`])).catch(() => []);
    const files = changed.map((file, index) => {
      const before = blobs[2 * index], after = blobs[2 * index + 1];
      return { file, before: before === undefined ? '' : input.view(file, before), after: after === undefined ? '' : input.view(file, after) };
    });
    const behaviour = await behaviourOf({ ...input, commit: commit.sha, files });
    if (!behaviour) continue;
    const top = behaviour.changes[0];
    const origin: Origin = { commit: commit.sha, subject: commit.subject.slice(0, 140), author: commit.author, mine: !!me && me === commit.mail, at: commit.at || Date.now() };
    const sentence = behaviourSentence(behaviour);
    const id = input.questions.add({
      kind: 'behaviour',
      key: `behaviour:${commit.sha}`,
      names: [],
      facts: sentence,
      template: sentence,
      place: { ...(top?.part ? { part: top.part } : {}), ...(top?.stage ? { stage: top.stage } : {}), ...(top ? { file: top.file, line: top.line, symbol: top.symbol } : {}) },
      detail: { origin, behaviour },
    });
    if (id) added++;
  }
  if (!db.readOnly) db.setMeta(LAST_KEY, headSha);
  return added;
}

// A file's grammar, by its extension (project.GRAMMAR_FOR).
export const codeFile = (grammars: Record<string, string>) => (file: string) => !!grammars[path.extname(file).toLowerCase()];
