// What a session left in the code as it is now, read with git (read-only):
// - leftover: something it renamed (a file, a key, a name in the code) that lines of the
//   code still call by the old name. Git finds the lines; they stay candidates until a
//   model says which still mean the renamed thing (agentwatch/words.ts). An unconfirmed
//   leftover is never shown: names like "pricing.md" match unrelated files too.
// - dropped: a merge conflict it settled by keeping one side of a file
//   (`git checkout --ours/--theirs`), where the file now lacks lines the other side added.
// Nothing here guesses: when git can't show it, nothing is written.
import type { AgentEvent, CodeLine, Sentence } from '../types.ts';
import { type Draft, finish, lastPrompt, logLine, promptLine } from './sentences.ts';
import { AGENT_NAMES, baseName, isCode, isConfig, quote, type SessionView, words } from './view.ts';

/** Runs git in the repo and returns its output; rejects when git fails or finds nothing. */
export type Git = (args: string[]) => Promise<string>;

export interface Rename {
  from: string;
  to: string;
  event: AgentEvent;
  // A file's old and new paths as the command wrote them.
  paths?: [string, string];
  // The part of the command that moved it (`git mv a b`).
  command?: string;
}

const MAX_RENAMES = 20;
const MAX_CANDIDATES = 24;
// Lines of other files a check reads at most.
const MAX_GREP = 400;
// A name worth following: a file name, or a name in the code with _ - or camelCase. Plain
// words ("Save", "pricing") match too much on their own.
const NAME = /[A-Za-z_$][\w$]*(?:[.-][\w$]+)*/g;
const specific = (name: string) =>
  name.length >= 5 && (/[_-]/.test(name) || /[a-z][A-Z]/.test(name) || /\.[a-z0-9]{1,5}$/i.test(name));
const HISTORY = /(?:^|\/)(?:CHANGELOG|HISTORY|CHANGES)[^/]*$/i;
const unquote = (text: string) => text.replace(/^["']|["']$/g, '');
const ranLine = (run: AgentEvent) => logLine(run, `Ran ${quote(run.cmd?.split('\n')[0], 200)}`);

// `git mv a b`, `mv a b` in each part of a shell command.
const MOVE = /^(?:git\s+mv|mv)\s+(?:-[a-zA-Z]+\s+)*("[^"]+"|'[^']+'|\S+)\s+("[^"]+"|'[^']+'|\S+)$/;

/** What the session renamed: files it moved to a new name, and names it replaced in a line. */
export function renamesOf(view: SessionView): Rename[] {
  const out: Rename[] = [];
  const seen = new Set<string>();
  const add = (rename: Rename) => {
    const key = `${rename.from}\u0000${rename.to}`;
    if (rename.from === rename.to || seen.has(key) || out.length >= MAX_RENAMES) return;
    seen.add(key);
    out.push(rename);
  };
  for (const event of view.events) {
    if (event.kind === 'run' && event.exit === 0 && event.cmd)
      for (const part of event.cmd.replace(/\\\n/g, ' ').split(/\s*(?:&&|\|\||;|\n)\s*/)) {
        const move = MOVE.exec(part.trim());
        if (!move) continue;
        const [a, b] = [unquote(move[1] as string), unquote(move[2] as string)];
        if (b.endsWith('/')) continue;
        const from = baseName(a);
        const to = baseName(b);
        if (from !== to) add({ from, to, event, paths: [a, b], command: part.trim() });
      }
    if (event.kind === 'edit' && event.op === 'rename' && event.from && event.file) {
      const from = baseName(event.from);
      const to = baseName(event.file);
      if (from !== to) add({ from, to, event, paths: [event.from, event.file] });
    }
    if (event.kind === 'edit')
      for (const hunk of event.hunks ?? [])
        hunk.removed.slice(0, hunk.added.length).forEach((removed, index) => {
          const added = hunk.added[index] as string;
          const was = new Set((removed.match(NAME) ?? []).filter(specific));
          const now = new Set((added.match(NAME) ?? []).filter(specific));
          const gone = [...was].filter((name) => !now.has(name));
          const fresh = [...now].filter((name) => !was.has(name));
          if (gone.length === 1 && fresh.length === 1) add({ from: gone[0] as string, to: fresh[0] as string, event });
        });
  }
  return out;
}

// Lines of the code now that contain `name` on its own (not inside a longer name).
async function grep(git: Git, name: string): Promise<CodeLine[]> {
  let output = '';
  try {
    output = await git(['grep', '-n', '-I', '--untracked', '-F', '-e', name, '--', '.', ':(exclude).yamori']);
  } catch {
    return [];
  }
  const alone = new RegExp(`(?<![\\w.\\-/])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
  const out: CodeLine[] = [];
  for (const row of output.split('\n').slice(0, MAX_GREP)) {
    const match = /^(.+?):(\d+):(.*)$/.exec(row);
    if (!match || HISTORY.test(match[1] as string) || !alone.test(match[3] as string)) continue;
    out.push({ file: match[1] as string, line: Number(match[2]), text: (match[3] as string).trim().slice(0, 240) });
  }
  return out;
}

const stemOf = (name: string) => name.replace(/\.[a-z0-9]{1,5}$/i, '');
const FILE = /^[\w-]+\.[a-z0-9]{1,5}$/i;
const LITERAL = /(["'`])((?:(?!\1)[^\\]){1,48})\1/g;
const literals = (text: string) => [...text.matchAll(LITERAL)].map((match) => match[2] as string);

/**
 * Lines that may still use a renamed name, best first, for a model to confirm: short
 * labels and keys made of the old name's words in files that use the new name
 * ("# Pricing", "pricing": ...); then the old name on its own in code, then elsewhere.
 * Only for renames this checkout has (the new name is in it), and never for a name that is
 * still defined (another thing with the same name, or an alias).
 */
export async function leftoverCandidates(git: Git, rename: Rename): Promise<CodeLine[]> {
  // A file's name, moved or changed in a line ("pricing.md" → "price-list.md").
  const file = !!rename.paths || (FILE.test(rename.from) && FILE.test(rename.to));
  const now = await grep(git, rename.to);
  const files = file
    ? (await git(['ls-files', '--cached', '--others', '--exclude-standard']).catch(() => '')).split('\n')
    : [];
  if (!now.length && !files.some((path) => baseName(path) === rename.to)) return [];
  // A file that still has the old name makes a bare mention of it ambiguous: it may mean
  // that file (assets/customers/pricing.md after pricing.md moved elsewhere).
  const stillThere = file && files.some((path) => baseName(path) === rename.from);
  const exact = stillThere ? [] : await grep(git, rename.from);
  if (!file) {
    const name = rename.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const defines = new RegExp(
      `(?:\\b(?:def|function|class|const|let|var|type|interface)\\s+${name}\\b|^\\s*${name}\\s*(?::[^=]+)?=(?!=))`,
    );
    if (exact.some((line) => defines.test(line.text))) return [];
  }
  // Labels and keys made only of the old name's words ("# Pricing", "pricing": ...):
  // inside the renamed file itself, or on a line that names the new one. Elsewhere the same
  // word is usually something else (a stage called "pricing").
  const labels: CodeLine[] = [];
  const old = words(stemOf(rename.from));
  const gone = old.filter((word) => word.length >= 4 && !words(stemOf(rename.to)).includes(word));
  const isLabel = (text: string) =>
    literals(text).some((literal) => {
      const named = words(literal);
      return (
        named.length > 0 &&
        named.length <= 3 &&
        named.every((item) => old.includes(item)) &&
        named.some((item) => gone.includes(item))
      );
    });
  if (file && gone.length) {
    labels.push(...now.filter((line) => isLabel(line.text.replaceAll(rename.to, ''))));
    const renamed = files.filter((path) => baseName(path) === rename.to).slice(0, 20);
    for (const word of renamed.length ? gone.slice(0, 2) : []) {
      const output = await git(['grep', '-n', '-I', '--untracked', '-i', '-w', '-e', word, '--', ...renamed]).catch(
        () => '',
      );
      for (const row of output.split('\n').slice(0, MAX_GREP)) {
        const match = /^(.+?):(\d+):(.*)$/.exec(row);
        if (match && isLabel(match[3] as string))
          labels.push({
            file: match[1] as string,
            line: Number(match[2]),
            text: (match[3] as string).trim().slice(0, 240),
          });
      }
    }
  }
  const code = (line: CodeLine) => isCode(line.file) || isConfig(line.file);
  const seen = new Set<string>();
  // The same line in many files (a generated note) counts twice at most.
  const texts = new Map<string, number>();
  return [...labels, ...exact.filter(code), ...exact.filter((line) => !code(line))]
    .filter((line) => !seen.has(`${line.file}:${line.line}`) && !!seen.add(`${line.file}:${line.line}`))
    .filter((line) => {
      const n = (texts.get(line.text) ?? 0) + 1;
      texts.set(line.text, n);
      return n <= 2;
    })
    .slice(0, MAX_CANDIDATES);
}

// --- leftover ----------------------------------------------------------------------------

// Places by file name: "settings.py line 15", "line 13 of 3 invoice.md files".
function placesOf(lines: CodeLine[]): string {
  const groups = new Map<string, CodeLine[]>();
  for (const line of lines) groups.set(baseName(line.file), [...(groups.get(baseName(line.file)) ?? []), line]);
  const named = [...groups.entries()].map(([base, list]) =>
    list.length === 1
      ? `${base} line ${list[0]?.line}`
      : list.every((line) => line.line === list[0]?.line)
        ? `line ${list[0]?.line} of ${list.length} ${base} files`
        : `${list.length} lines in ${base}`,
  );
  return named.length > 3
    ? `${named.slice(0, 3).join(', ')} and ${named.length - 3} more`
    : named.length > 1
      ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
      : (named[0] ?? '');
}

/** The plain text of a leftover, for its confirmed lines. */
export function leftoverWords(agentName: string, rename: { from: string; to: string }, lines: CodeLine[]) {
  const named = placesOf(lines);
  const where = lines.every((line) => isCode(line.file) || isConfig(line.file)) ? 'the code' : 'the project';
  const places =
    lines.length === 1 ? `one place in ${where} still uses` : `${lines.length} places in ${where} still use`;
  return {
    text: `${agentName} renamed ${rename.from} to ${rename.to}, but ${places} the old name: ${named}.`,
    why: 'Anything that still uses the old name may look for something that is no longer there, or tell people the wrong name.',
    checked: `Yamori searched ${where} as it is now and found the old name here: ${lines.map((line) => `${line.file} line ${line.line}`).join('; ')}.`,
    reply: `You renamed ${rename.from} to ${rename.to}, but ${lines.length === 1 ? 'this place still uses' : 'these places still use'} the old name:\n${lines
      .map((line) => `- ${line.file} line ${line.line}: ${line.text}`)
      .join(
        '\n',
      )}\nUpdate ${lines.length === 1 ? 'it' : 'them'} to match the rename, or tell me why ${lines.length === 1 ? 'it should' : 'they should'} stay. Then run the tests and show me the output.`,
    question: `Should ${lines.length === 1 ? 'this place' : 'these places'} still use the old name of ${rename.from}: ${named}?`,
  };
}

async function leftovers(view: SessionView, git: Git): Promise<Draft[]> {
  const out: Draft[] = [];
  const name = AGENT_NAMES[view.agent];
  const renames = renamesOf(view);
  for (const rename of renames) {
    const candidates = await leftoverCandidates(git, rename);
    if (!candidates.length) continue;
    const prompt = lastPrompt(view, rename.event);
    const words = leftoverWords(name, rename, candidates);
    out.push({
      kind: 'leftover',
      ts: rename.event.ts,
      file: candidates[0]?.file as string,
      text: words.text,
      ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
      did: `It renamed ${rename.from} to ${rename.to}${rename.command ? ` with "${quote(rename.command, 160)}"` : ''}.`,
      why: words.why,
      checked: words.checked,
      reply: words.reply,
      question: words.question,
      log: [
        ...(prompt ? [promptLine(prompt)] : []),
        rename.event.kind === 'run'
          ? logLine(rename.event, `Ran ${quote(rename.command ?? rename.event.cmd?.split('\n')[0], 200)}`)
          : logLine(rename.event, `The change, in ${rename.event.file}`, {
              diff: [`-${rename.from}`, `+${rename.to}`],
            }),
      ],
      candidates,
      rename: {
        from: rename.from,
        to: rename.to,
        with: renames.filter((other) => other !== rename).map((other) => `${other.from} → ${other.to}`),
      },
      cites: [rename.event.id, `${rename.from}>${rename.to}`],
    });
  }
  return out;
}

// --- dropped -----------------------------------------------------------------------------

const SIDE = /\bgit\s+(?:checkout|restore)\s+(?:--source\s+\S+\s+)?--(ours|theirs)\s+(?:--\s+)?([^;&|\n]+)/;
// A line worth checking: more than punctuation and a word or two.
const meaningful = (line: string) => line.trim().length >= 8 && /[A-Za-z0-9]{3}/.test(line);

async function dropped(view: SessionView, git: Git): Promise<Draft[]> {
  const out: Draft[] = [];
  const name = AGENT_NAMES[view.agent];
  for (const run of view.events) {
    if (run.kind !== 'run' || run.exit !== 0) continue;
    const side = SIDE.exec(run.cmd ?? '');
    if (!side) continue;
    const kept = side[1] as 'ours' | 'theirs';
    for (const arg of (side[2] as string).trim().split(/\s+/).map(unquote).slice(0, 4)) {
      if (!arg || arg === '.' || arg.startsWith('-')) continue;
      // The merge commit that recorded it: the first one after the command that touched the file.
      const log = await git([
        'log',
        '--all',
        '--merges',
        '--reverse',
        `--since=${new Date(run.ts - 60_000).toISOString()}`,
        `--until=${new Date(run.ts + 6 * 3600_000).toISOString()}`,
        '--format=@%H %P%x09%s',
        // A merge lists its files against each parent: one kept whole still differs from the other.
        '-m',
        '--name-only',
      ]).catch(() => '');
      let merge: { sha: string; parents: string[]; subject: string; path: string } | undefined;
      let current: { sha: string; parents: string[]; subject: string } | undefined;
      for (const row of log.split('\n')) {
        if (row.startsWith('@')) {
          const [shas, subject = ''] = row.slice(1).split('\t');
          const [sha = '', ...parents] = (shas ?? '').split(' ');
          current = { sha, parents, subject };
        } else if (current && (row === arg || row?.endsWith(`/${arg.replace(/^\.\//, '')}`))) {
          merge = { ...current, path: row };
          break;
        }
      }
      if (merge?.parents.length !== 2) continue;
      const [ours, theirs] = merge.parents as [string, string];
      const other = kept === 'ours' ? theirs : ours;
      const base = (await git(['merge-base', ours, theirs]).catch(() => '')).trim();
      if (!base) continue;
      const diff = await git(['diff', '--unified=0', base, other, '--', merge.path]).catch(() => '');
      const added: CodeLine[] = [];
      let line = 0;
      for (const row of diff.split('\n')) {
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row);
        if (hunk) line = Number(hunk[1]);
        else if (row.startsWith('+') && !row.startsWith('+++')) {
          if (meaningful(row.slice(1))) added.push({ file: merge.path, line, text: row.slice(1).trim() });
          line++;
        }
      }
      if (!added.length) continue;
      // A line counts as dropped when a name it brought in (one the file did not have
      // before) is nowhere in the merged file, nor in the file now: a change typed back in
      // another form keeps its names and stays quiet.
      const baseText = await git(['show', `${base}:${merge.path}`]).catch(() => '');
      const mergeText = await git(['show', `${merge.sha}:${merge.path}`]).catch(() => '');
      const nowText = await git(['show', `:${merge.path}`]).catch(() => mergeText);
      const has = (text: string, name: string) => new RegExp(`\\b${name}\\b`).test(text);
      const missing = added.filter((entry) => {
        // Names specific enough to follow (types and builtins like `tuple` or `Dict` are not).
        const fresh = [...new Set(entry.text.match(/[A-Za-z_]\w{3,}/g) ?? [])].filter(
          (name) => (/_/.test(name.slice(1)) || /[a-z][A-Z]/.test(name) || name.length >= 9) && !has(baseText, name),
        );
        return fresh.some((name) => !has(mergeText, name) && !has(nowText, name));
      });
      if (!missing.length) continue;
      const into = /^Merge (?:branch |remote-tracking branch )?'?([\w./-]+)'? into '?([\w./-]+)'?/.exec(merge.subject);
      const otherName = (kept === 'ours' ? into?.[1] : into?.[2]) ?? 'the other branch';
      const keptName =
        (kept === 'ours' ? into?.[2] : into?.[1]) ?? (kept === 'ours' ? 'this branch' : 'the other branch');
      const file = baseName(merge.path);
      const n = missing.length;
      const prompt = lastPrompt(view, run);
      const lines = `${n} line${n === 1 ? '' : 's'} ${otherName} added ${n === 1 ? 'is' : 'are'}`;
      out.push({
        kind: 'dropped',
        ts: run.ts,
        file: merge.path,
        text: `When ${name} settled the merge conflict in ${file}, it kept ${keptName}'s version of the file. ${lines} not in it now, such as "${quote(missing[0]?.text, 80)}".`,
        ...(prompt ? { asked: quote(prompt.text, 400) } : {}),
        did: `It ran "${quote(run.cmd?.split('\n')[0], 160)}", which keeps ${keptName}'s whole file, then committed the merge.`,
        why: `Changes ${otherName} made to ${file} may be lost.`,
        checked: `Yamori compared the merge with what ${otherName} added to ${file}: ${lines} not in the file now.`,
        reply: `When you settled the conflict in ${merge.path}, you kept ${keptName}'s version. These lines ${otherName} added are not in the file now:\n${missing
          .slice(0, 12)
          .map((entry) => `- ${entry.text}`)
          .join('\n')}\nBring ${otherName}'s changes back into the file, run the tests, and show me the output.`,
        question: `Did you mean to drop ${otherName}'s changes to ${file}?`,
        log: [...(prompt ? [promptLine(prompt)] : []), ranLine(run)],
        code: missing.slice(0, 12),
        cites: [run.id, merge.sha, merge.path],
      });
    }
  }
  return out;
}

/** What the code now shows about one session: dropped work, and leftovers to confirm. */
export async function resultsOf(view: SessionView, git: Git): Promise<Sentence[]> {
  const drafts: Draft[] = [];
  for (const find of [dropped, leftovers])
    try {
      drafts.push(...(await find(view, git)));
    } catch {
      // A check that fails says nothing; it never stops the others.
    }
  return finish(view, drafts);
}
