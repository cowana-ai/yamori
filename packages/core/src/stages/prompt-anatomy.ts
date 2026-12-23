// What a model was really sent, as blocks (no AI). A run's saved copy of a prompt ("### system",
// "### user", as runs save messages) is cut into the pieces it was made of: <skill name="…">…</skill>,
// <structure>…</structure>, the plain text between them. Each block says where its text came from
// (the project file holding it) and which helper's template makes it (`<skill name="⟨name⟩">`).
// The copy that belongs to a call is found by its own words: the newest saved prompt that holds the
// call's prompt text and no more of another call's.
import fs from 'node:fs';
import path from 'node:path';
import { readableText } from './ai-cards.ts';

export type PromptBlock = {
  role: string;
  kind: 'text' | 'tag' | 'image';
  tag?: string;
  name?: string;
  heading?: string;
  // Lines in the saved file, 1-based, the open and close tags included.
  line: number;
  end: number;
  words: number;
  // Its first lines, as they were sent.
  sample: string[];
  source?: { file: string; line?: number; likely?: true };
  // Every one of the call's own files its text holds, in the order they appear (a system part made of
  // judge.md, then tests.md, then the stage's file).
  sources?: { file: string; line: number }[];
  by?: { key: string; symbol: string };
};
export type PromptRole = { role: string; line: number; end: number; words: number };
export type PromptAnatomy = { file: string; at: string; lines: number; words: number; roles: PromptRole[]; blocks: PromptBlock[]; more?: number; truncated?: true; match: 'text' };
// A helper's template: what it returns, its slots as ⟨name⟩.
export type HelperTemplate = { key: string; symbol: string; text: string };

export const ANATOMY_LIMITS = { blocks: 40, sample: 6, chars: 160, scan: 150, bytes: 256 * 1024, cache: 32 * 1024 * 1024 };

const ROLE = /^#{1,3}\s+(system|user|assistant|developer|tool|human|model)\s*$/i;
const OPEN = /^\s*<([A-Za-z_][\w.:-]*)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*>\s*$/;
// "## TASK", "# OUTPUT FORMAT": a part of its own; other headings stay in their text.
const CAPS_HEAD = /^#{1,3}\s+[A-Z][A-Z0-9 &/_-]{2,}\s*$/;
const IMAGE = /^\s*\[[^\]]*\bimages?\b[^\]]*\]\s*$/i;
const TEXT_FILE = /\.(md|mdx|markdown|txt|prompt|tmpl|tpl|j2|jinja2?|hbs|mustache|ya?ml|toml|xml|html?)$/i;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordCount = (lines: string[]) => lines.reduce((count, line) => count + (line.match(/\S+/g)?.length || 0), 0);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
// A line to know a text by: its words, without list marks and heading marks.
const keyLine = (line: string) => flat(line.replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/[*_`]/g, ''));

/** A saved prompt cut into its roles and blocks. */
export function promptBlocks(text: string): { roles: PromptRole[]; blocks: PromptBlock[]; lines: number; words: number } {
  const lines = text.split('\n');
  const starts: { role: string; at: number }[] = [];
  lines.forEach((line, at) => { const found = ROLE.exec(line); if (found) starts.push({ role: (found[1] as string).toLowerCase(), at }); });
  const ranges = starts.length ? starts.map((start, index) => ({ role: start.role, from: start.at + 1, to: starts[index + 1]?.at ?? lines.length }))
    : [{ role: 'prompt', from: 0, to: lines.length }];
  const roles: PromptRole[] = [];
  const blocks: PromptBlock[] = [];
  for (const range of ranges) {
    const push = (kind: 'text' | 'tag', from: number, to: number, extra: Partial<PromptBlock> = {}) => {
      while (from < to && !(lines[from] as string).trim()) from++;
      while (to > from && !(lines[to - 1] as string).trim()) to--;
      if (from >= to) return;
      const body = kind === 'tag' ? lines.slice(from + 1, to - 1) : lines.slice(from, to);
      const content = body.filter(line => line.trim());
      const image = kind === 'text' && content.length > 0 && content.every(line => IMAGE.test(line));
      const heading = kind === 'text' && /^#{1,6}\s/.test(lines[from] as string) ? keyLine(lines[from] as string) : undefined;
      blocks.push({ role: range.role, kind: image ? 'image' : kind, ...extra, ...(heading ? { heading } : {}), line: from + 1, end: to, words: wordCount(body),
        sample: content.slice(0, ANATOMY_LIMITS.sample).map(line => { const one = line.trimEnd(); return one.length > ANATOMY_LIMITS.chars ? one.slice(0, ANATOMY_LIMITS.chars - 1) + '…' : one; }) });
    };
    // Plain text runs on until a tag opens; a capitals heading (## TASK) starts a part of its own.
    const pushText = (from: number, to: number) => {
      let start = from;
      for (let at = from + 1; at < to; at++) if (CAPS_HEAD.test(lines[at] as string)) { push('text', start, at); start = at; }
      push('text', start, to);
    };
    let run = -1;
    let at = range.from;
    while (at < range.to) {
      const open = OPEN.exec(lines[at] as string);
      if (open) {
        const tag = open[1] as string;
        const opens = new RegExp(`^\\s*<${escape(tag)}(\\s[^>]*)?>\\s*$`), closes = new RegExp(`^\\s*</${escape(tag)}>\\s*$`);
        let depth = 0, close = -1;
        for (let next = at + 1; next < range.to; next++) {
          if (opens.test(lines[next] as string)) depth++;
          else if (closes.test(lines[next] as string)) { if (!depth) { close = next; break; } depth--; }
        }
        if (close > 0) {
          if (run >= 0) { pushText(run, at); run = -1; }
          const name = /\bname\s*=\s*["']([^"']+)["']/.exec(open[2] || '')?.[1];
          push('tag', at, close + 1, { tag, ...(name ? { name } : {}) });
          at = close + 1;
          continue;
        }
      }
      if (run < 0) run = at;
      at++;
    }
    if (run >= 0) pushText(run, range.to);
    roles.push({ role: range.role, line: range.from, end: range.to, words: wordCount(lines.slice(range.from, range.to)) });
  }
  return { roles: roles.filter(role => role.words > 0), blocks, lines: lines.length, words: wordCount(lines) };
}

/** Lines to know a piece of prompt text by: a few runs of its own words (slots cut out). */
export function snippetsOf(text: string): string[] {
  const body = text.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '');
  const runs = body.split(/⟨[^⟩]*⟩|\n/).map(keyLine).filter(run => run.length >= 16 && !/^[^A-Za-z]*$/.test(run));
  return [...new Set(runs)].slice(0, 4).map(run => run.slice(0, 80));
}
// A call's pieces of text: those only it sends, and those other calls send too (a shared helper's).
export type CallText = { runs: string[]; shared: boolean }[];

// Saved copies read once per change, newest first; the oldest read leave past a few dozen MB.
const texts = new Map<string, { at: number; text: string; flat: string; truncated: boolean }>();
let held = 0;
function readCopy(root: string, file: string, at: number) {
  const known = texts.get(file);
  if (known && known.at === at) return known;
  let handle: number | undefined;
  try {
    handle = fs.openSync(path.join(root, file), 'r');
    const size = fs.fstatSync(handle).size;
    const buffer = Buffer.alloc(Math.min(size, ANATOMY_LIMITS.bytes));
    const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
    let text = buffer.toString('utf8', 0, read);
    if (/\.json$/i.test(file)) {
      try {
        const value = JSON.parse(text);
        const key = ['messages', 'prompt', 'system_prompt', 'request'].find(name => value && typeof value === 'object' && name in value);
        if (key) text = messagesText(value[key]);
      } catch { /* As it is. */ }
    }
    const copy = { at, text, flat: flat(text), truncated: size > ANATOMY_LIMITS.bytes };
    if (known) { held -= known.text.length + known.flat.length; texts.delete(file); }
    texts.set(file, copy);
    held += copy.text.length + copy.flat.length;
    while (held > ANATOMY_LIMITS.cache && texts.size > 1) {
      const oldest = texts.keys().next().value as string;
      const gone = texts.get(oldest);
      texts.delete(oldest);
      if (gone) held -= gone.text.length + gone.flat.length;
    }
    return copy;
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}
function messagesText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return JSON.stringify(value, null, 2);
  return value.map(message => {
    const item = (message || {}) as Record<string, unknown>;
    const content = item.content ?? item.parts ?? item.text;
    const body = Array.isArray(content) ? content.map(part => (typeof part === 'string' ? part : (part as any)?.text ?? '[image]')).join('\n') : typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    return `### ${item.role ?? 'message'}\n${body}`;
  }).join('\n\n');
}

const globOf = (pattern: string) => new RegExp(`(^|/)${pattern.replace(/^\.?\//, '').replace(/[.+?^$()[\]\\|]/g, '\\$&').replace(/\{[^}]*\}/g, '[^/]*').replace(/\*/g, '[^/]*')}$`);
const REPLY = /(^|[^a-z])(reply|replies|responses?|completions?|errors?)([^a-z]|$)/i;

/** The newest saved prompt that holds this call's own text and no more of another call's. */
export function savedPromptFor({ root, files, patterns, own, rivals, others }: { root: string; files: string[]; patterns: string[]; own: CallText; rivals: CallText[]; others?: (file: string) => boolean }) {
  own = own.filter(piece => piece.runs.length);
  if (!own.length || !patterns.length) return undefined;
  const regexes = patterns.filter(pattern => !REPLY.test(pattern)).map(globOf);
  const candidates: { file: string; at: number }[] = [];
  for (const file of files) {
    if (!regexes.some(regex => regex.test(file))) continue;
    try { candidates.push({ file, at: fs.statSync(path.join(root, file)).mtimeMs }); } catch { /* gone */ }
    if (candidates.length >= 4000) break;
  }
  candidates.sort((a, b) => b.at - a.at);
  const hits = (copy: string, pieces: CallText, shared: boolean) => pieces.filter(piece => piece.shared === shared && piece.runs.some(run => copy.includes(run))).length;
  const ownMine = own.filter(piece => !piece.shared).length;
  for (const candidate of candidates.slice(0, ANATOMY_LIMITS.scan)) {
    // A copy named for another call (03-review.prompt.md) is that call's.
    if (others?.(candidate.file)) continue;
    const copy = readCopy(root, candidate.file, candidate.at);
    if (!copy) continue;
    // Text only this call sends must be in it; else, with none of its own, text it shares with others.
    const mine = hits(copy.flat, own, false);
    if (ownMine ? !mine : !hits(copy.flat, own, true)) continue;
    // Text only another call sends makes it that call's: the planner's own words make it the planner's.
    if (rivals.some(other => hits(copy.flat, other, false) > mine)) continue;
    return { file: candidate.file, at: new Date(candidate.at).toISOString(), text: copy.text, ...(copy.truncated ? { truncated: true as const } : {}) };
  }
  return undefined;
}

/** A helper's template as a pattern for the first line of what it makes: slots match any words. */
function templateLine(template: string) {
  const first = template.split('\n').find(line => line.trim()) || '';
  const literal = first.replace(/⟨[^⟩]*⟩/g, '').replace(/\s/g, '');
  if (literal.length < 2) return undefined;
  const source = first.trim().split(/⟨[^⟩]*⟩/).map(escape).join('.+?');
  return { regex: new RegExp(`^${source}$`), weight: literal.length };
}

type Sources = { root: string; files: string[]; readText: (file: string) => string | undefined; near: string[]; known: string[]; skip: RegExp[] };
// Common folders with the place the call sits: the nearest file of a name is the one it reads.
const shared = (a: string, b: string) => { const x = a.split('/'), y = b.split('/'); let count = 0; while (count < x.length && x[count] === y[count]) count++; return count; };

function sourceOf(block: PromptBlock, all: string[], sources: Sources): PromptBlock['source'] {
  // Its first line of words, a short run of it: the file may wrap the line elsewhere.
  const lines = all.map(keyLine).filter(line => line.length >= 12).slice(0, 3);
  const probe = lines[0]?.slice(0, 60);
  if (!probe) return undefined;
  // The file holds its first words; or, a template, a line whose gaps ({topic}) its values filled.
  const holds = (file: string) => {
    const text = sources.readText(file);
    if (!text) return undefined;
    const own = text.split('\n').map(keyLine);
    if (own.join(' ').includes(probe)) { const at = own.findIndex(line => line.includes(probe.slice(0, 30))); return at >= 0 ? at + 1 : 1; }
    for (let at = 0; at < own.length; at++) {
      const line = own[at] as string;
      if (!/\{\{?\s*[A-Za-z_][\w.]*\s*\}\}?/.test(line) || line.replace(/\{\{?[^}]*\}\}?/g, '').trim().length < 8) continue;
      const pattern = new RegExp(`^${line.split(/\{\{?\s*[A-Za-z_][\w.]*\s*\}\}?/).map(escape).join('.+?')}$`);
      if (lines.some(one => pattern.test(one))) return at + 1;
    }
    return undefined;
  };
  const text = (file: string) => TEXT_FILE.test(file) && !sources.skip.some(regex => regex.test(file));
  let named: string[] = [];
  if (block.kind === 'tag') {
    const want = (block.name || block.tag || '').toLowerCase(), alt = want.replace(/_/g, '-');
    named = sources.files.filter(file => {
      if (!text(file)) return false;
      const parts = file.toLowerCase().split('/'), base = (parts.at(-1) || '').replace(/\.[^.]+$/, '');
      return base === want || base === alt || (!!block.name && parts.slice(0, -1).some(part => part === want || part === alt));
    }).sort((a, b) => sources.near.reduce((sum, place) => sum + shared(b, place) - shared(a, place), 0)).slice(0, 12);
  }
  // A named file first (skills/<name>/SKILL.md), then the prompt files the call is known to read.
  for (const file of [...named, ...sources.known.filter(text)]) {
    const line = holds(file);
    if (line) return { file, line };
  }
  return named.length === 1 && block.name ? { file: named[0] as string, likely: true } : undefined;
}

// A file's distinctive lines, as they would read once sent: a YAML value without its key and quotes
// (question: "Does it…" → Does it…), a Markdown line without its marks. Long enough to tell files apart.
function telling(text: string, file: string): string[] {
  const out: string[] = [];
  // A comment in YAML, TOML or the like is not sent; in Markdown "# …" is a heading that is.
  const comments = /\.(ya?ml|toml)$/i.test(file);
  for (const raw of text.split('\n')) {
    if (comments && /^\s*#/.test(raw)) continue;
    const line = keyLine(raw.replace(/^\s*-?\s*[\w.-]+:\s+(?=\S)/, '').replace(/^["']|["'],?$/g, ''));
    if (line.length >= 24 && /[A-Za-z]{3,}.*\s.*[A-Za-z]{3,}/.test(line)) out.push(line.slice(0, 48));
    // Enough to find a file only part of which is sent (the questions for one kind of part).
    if (out.length >= 16) break;
  }
  return out;
}
/** The call's own files whose text a block holds, in the order they appear in it. */
function sourcesIn(body: string[], own: string[], readText: (file: string) => string | undefined): { file: string; line: number }[] {
  const sent = body.map(keyLine).join('\n');
  const out: { file: string; line: number; at: number }[] = [];
  for (const file of own) {
    if (!TEXT_FILE.test(file)) continue;
    const text = readText(file);
    if (!text) continue;
    const own = text.split('\n').map(keyLine);
    for (const probe of telling(text, file)) {
      const at = sent.indexOf(probe);
      if (at < 0) continue;
      const line = own.findIndex(one => one.includes(probe.slice(0, 24)));
      out.push({ file, line: line >= 0 ? line + 1 : 1, at });
      break;
    }
  }
  return out.sort((a, b) => a.at - b.at).map(({ file, line }) => ({ file, line }));
}

/** A saved prompt as blocks, each with where its text came from and the helper that makes it. */
export function anatomyOf(copy: { file: string; at: string; text: string; truncated?: true }, match: PromptAnatomy['match'], context: { root: string; files: string[]; readText: (file: string) => string | undefined; near: string[]; own?: string[]; known: string[]; skip: string[]; helpers: HelperTemplate[] }): PromptAnatomy {
  const cut = promptBlocks(copy.text);
  const lines = copy.text.split('\n');
  const templates = context.helpers.flatMap(helper => { const line = templateLine(helper.text); return line ? [{ helper, ...line }] : []; });
  const sources: Sources = { root: context.root, files: context.files, readText: context.readText, near: context.near, known: context.known, skip: context.skip.map(globOf) };
  // A file one block came from is tried first for the next: an agent file's task follows its role.
  const found: string[] = [];
  const blocks = cut.blocks.slice(0, ANATOMY_LIMITS.blocks).map(block => {
    const opening = (lines[block.line - 1] as string).trim();
    const made = templates.filter(item => item.regex.test(opening)).sort((a, b) => b.weight - a.weight)[0];
    const body = block.kind === 'tag' ? lines.slice(block.line, block.end - 1) : lines.slice(block.line - 1, block.end);
    // The call's own files first, every one the block holds; else the one file it names or holds.
    const many = block.kind === 'image' ? [] : sourcesIn(body, context.own || [], context.readText);
    const source: PromptBlock['source'] = block.kind === 'image' ? undefined : many[0] || sourceOf(block, body, { ...sources, known: [...found, ...sources.known] });
    if (source && !source.likely && !found.includes(source.file)) found.unshift(source.file);
    return { ...block, ...(source ? { source } : {}), ...(many.length > 1 ? { sources: many } : {}), ...(made ? { by: { key: made.helper.key, symbol: made.helper.symbol } } : {}) };
  });
  return { file: copy.file, at: copy.at, lines: cut.lines, words: cut.words, roles: cut.roles, blocks, ...(cut.blocks.length > blocks.length ? { more: cut.blocks.length - blocks.length } : {}), ...(copy.truncated ? { truncated: true as const } : {}), match };
}

// ---- what a helper makes --------------------------------------------------------------------

/** The statement starting at this line: on until its brackets and strings close. */
function statementAt(lines: string[], from: number, lang: 'js' | 'py'): string {
  const out: string[] = [];
  let depth = 0, quote = '';
  for (let at = from; at < Math.min(lines.length, from + 40); at++) {
    const line = lines[at] as string;
    out.push(line);
    for (let index = 0; index < line.length; index++) {
      const char = line[index] as string;
      if (quote) {
        if (char === '\\') { index++; continue; }
        if (quote.length === 3 ? line.startsWith(quote, index) : char === quote) { index += quote.length - 1; quote = ''; }
        continue;
      }
      if (lang === 'py' && char === '#') break;
      if (lang === 'js' && char === '/' && line[index + 1] === '/') break;
      if (lang === 'py' && (line.startsWith('"""', index) || line.startsWith("'''", index))) { quote = line.slice(index, index + 3); index += 2; continue; }
      if (char === '"' || char === "'" || (lang === 'js' && char === '`')) { quote = char; continue; }
      if ('([{'.includes(char)) depth++;
      else if (')]}'.includes(char)) depth--;
      else if (lang === 'js' && char === ';' && depth <= 0) return out.join('\n');
    }
    if (quote === '"' || quote === "'") quote = '';
    const next = lines[at + 1] ?? '';
    if (!quote && depth <= 0 && !/[\\+,(]\s*$/.test(line) && !/^\s*[+.?:]/.test(next)) return out.join('\n');
  }
  return out.join('\n');
}

/** What a function returns when it is a piece of text: its template, slots as ⟨name⟩. Only text
 * worth seeing: several lines, a tag, or some words around its slots. */
export function makesOf(file: string, text: string | undefined, line: number, end: number): string | undefined {
  const lang = /\.(py|ipynb)$/i.test(file) ? 'py' : /\.(m?[jt]sx?|cjs|mts|cts)$/i.test(file) ? 'js' : undefined;
  if (!lang || !text) return undefined;
  const lines = text.split('\n').slice(line - 1, end);
  let best = '';
  const take = (code: string) => { const made = readableText(code, lang); if (made.length > best.length) best = made; };
  // Text it returns: the statement starts with a string (f"…", `…`, "\n".join(…)); a call or a dict is not one.
  const STARTS = /^\s*return\s*\(?\s*(?:[rRbBuUfF]{0,2}["']|`)/;
  lines.forEach((one, at) => { if (STARTS.test(one) || (/^\s*return\s*\(\s*$/.test(one) && /^\s*(?:[rRbBuUfF]{0,2}["']|`)/.test(lines[at + 1] || ''))) take(statementAt(lines, at, lang).replace(/^\s*return\b/, '')); });
  // An arrow function that is one expression: (tag, text) => `<${tag}>…`.
  if (!best && lang === 'js') { const arrow = /=>\s*\(?\s*(?=[`'"])/.exec(lines[0] || ''); if (arrow) take(statementAt([(lines[0] as string).slice(arrow.index + arrow[0].length), ...lines.slice(1)], 0, lang)); }
  if (!best) return undefined;
  // Made from what it is given (a slot) around some text of its own: lines, a tag or a few words.
  const literal = best.replace(/⟨[^⟩]*⟩/g, '');
  if (!best.includes('⟨') || /^[\s\n]*$/.test(literal)) return undefined;
  return best.includes('\n') || /<\/?[A-Za-z⟨]/.test(best) || literal.trim().split(/\s+/).length >= 3 ? best.slice(0, 600) : undefined;
}

// ---- traced from code -----------------------------------------------------------------------

// What a call is sent, traced from the code when no run saved a copy: its prompt files and the
// text written in the code, split where a capitals heading starts the task; the files a prompt
// file lists in its front matter (skills: tone, pacing → skills/tone/SKILL.md), each with the helper
// that wraps it; the files pasted in; and the gaps filled while it runs (a helper that wraps any
// input, the ⟨slots⟩ of a template). Order and values are only known when it runs.
export type TracedPart = {
  kind: 'text' | 'ref' | 'input' | 'task' | 'gap';
  label: string;
  file?: string;
  line?: number;
  end?: number;
  words?: number;
  sample?: string[];
  slots?: string[];
  by?: { key: string; symbol: string };
  // One of several prompt files: a rule picks which while it runs.
  alt?: number;
};
export type TracedPrompt = { parts: TracedPart[] };
type TracePiece = { file: string; role: string; line: number; end: number; kind: 'code' | 'file'; text: string; symbol?: string };

const frontMatter = (text: string) => {
  const found = /^\s*---\n([\s\S]*?)\n---\s*(\n|$)/.exec(text);
  if (!found) return { meta: new Map<string, string[]>(), body: text, skip: 0 };
  const meta = new Map<string, string[]>();
  let key = '';
  for (const line of (found[1] as string).split('\n')) {
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (pair) { key = pair[1] as string; const value = (pair[2] as string).replace(/^\[|\]$/g, ''); if (value.trim()) meta.set(key, value.split(',').map(item => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean)); continue; }
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item && key) meta.set(key, [...(meta.get(key) || []), (item[1] as string).trim().replace(/^["']|["']$/g, '')]);
  }
  return { meta, body: text.slice(found[0].length), skip: found[0].split('\n').length - 1 };
};
const singular = (word: string) => word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
const contentOf = (lines: string[]) => lines.filter(line => line.trim()).slice(0, ANATOMY_LIMITS.sample).map(line => (line.length > ANATOMY_LIMITS.chars ? `${line.slice(0, ANATOMY_LIMITS.chars - 1)}…` : line));
const slotsIn = (text: string) => [...new Set([...text.matchAll(/⟨([^⟩]{1,40})⟩/g)].map(match => match[1] as string))];

/** A call's prompt as the code puts it together, for a call no run saved. */
export function traceFromCode({ pieces, inputs, readText, files, helpers }: { pieces: TracePiece[]; inputs: string[]; readText: (file: string) => string | undefined; files: string[]; helpers: HelperTemplate[] }): TracedPrompt | undefined {
  const parts: TracedPart[] = [];
  const refs = new Map<string, TracedPart>();
  // The helper whose template wraps a kind of file: <skill name="⟨name⟩"> wraps the skills a file lists.
  const wrapper = (key: string) => helpers.find(helper => new RegExp(`^<${escape(singular(key))}\\b`, 'i').test(helper.text.trim()));
  const alternatives = pieces.filter(piece => piece.kind === 'file').length;
  for (const piece of pieces) {
    const raw = piece.kind === 'file' ? readText(piece.file) || piece.text : piece.text;
    const { meta, body, skip } = piece.kind === 'file' ? frontMatter(raw) : { meta: new Map<string, string[]>(), body: piece.text, skip: 0 };
    // A prompt file's gaps as ⟨name⟩: {topic}, {{ name }}.
    const shown = piece.kind === 'file' ? frontMatter(piece.text).body.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (_, name: string) => `⟨${name.split('.').pop()}⟩`).replace(/(^|[^{$\w])\{([A-Za-z_]\w*)\}(?!\})/g, '$1⟨$2⟩') : body;
    const lines = shown.split('\n');
    // A capitals heading (## TASK) starts the part that says what to do now.
    const cut = lines.findIndex((line, at) => at > 0 && CAPS_HEAD.test(line));
    const name = piece.kind === 'file' ? path.posix.basename(piece.file) : piece.symbol || `${path.posix.basename(piece.file)}:${piece.line}`;
    const start = piece.kind === 'file' ? skip + 1 : piece.line;
    const add = (kind: TracedPart['kind'], from: number, to: number, label: string) => {
      const text = lines.slice(from, to).join('\n');
      if (!text.trim()) return;
      parts.push({ kind, label, file: piece.file, line: start + from, end: start + to - 1, words: wordCount(lines.slice(from, to)), sample: contentOf(lines.slice(from, to)),
        ...(slotsIn(text).length ? { slots: slotsIn(text) } : {}), ...(piece.kind === 'file' && alternatives > 1 ? { alt: alternatives } : {}) });
    };
    const kind: TracedPart['kind'] = piece.kind === 'code' && piece.role !== 'system' && slotsIn(shown).length ? 'task' : 'text';
    if (cut > 0) { add('text', 0, cut, name); add('task', cut, lines.length, `${keyLine(lines[cut] as string).charAt(0)}${keyLine(lines[cut] as string).slice(1).toLowerCase()} · ${name}`); }
    else add(kind, 0, lines.length, name);
    // The files its front matter lists, found by their names (skills/tone/SKILL.md, knowledge/terms.md).
    for (const [key, names] of meta) for (const item of names) {
      const want = item.toLowerCase();
      const found = files.filter(file => TEXT_FILE.test(file) && file.toLowerCase().split('/').some((part, index, all) => part === want || (index === all.length - 1 && part.replace(/\.[^.]+$/, '') === want)))
        .sort((a, b) => shared(b, piece.file) - shared(a, piece.file))[0];
      if (!found || refs.has(found)) continue;
      const text = frontMatter(readText(found) || '').body;
      const made = wrapper(key);
      const ref: TracedPart = { kind: 'ref', label: `${singular(key)} · ${item}`, file: found, words: wordCount(text.split('\n')), sample: contentOf(text.split('\n')), ...(made ? { by: { key: made.key, symbol: made.symbol } } : {}) };
      refs.set(found, ref);
    }
  }
  // Files pasted in: read when the name is a real file; else named while it runs. One a listed file already is, once.
  const known = new Set([...refs.keys()].map(file => path.posix.basename(file)));
  const files_ = inputs.filter(file => !(known.has(path.posix.basename(file)) && !files.includes(file))).map(file => {
    const text = files.includes(file) ? readText(file) : undefined;
    return text === undefined ? { kind: 'input' as const, label: path.posix.basename(file) } : { kind: 'input' as const, label: path.posix.basename(file), file, words: wordCount(text.split('\n')), sample: contentOf(text.split('\n')) };
  });
  // Helpers that wrap whatever they are given (<⟨tag⟩>…): the inputs filled while it runs.
  const gaps = helpers.filter(helper => { const first = helper.text.split('\n').find(line => line.trim()) || ''; return /^<\/?⟨/.test(first.trim()) || (first.replace(/⟨[^⟩]*⟩/g, '').replace(/\s/g, '').length <= 2 && first.includes('⟨')); })
    .map(helper => ({ kind: 'gap' as const, label: helper.text.split('\n')[0]?.trim() || helper.symbol, by: { key: helper.key, symbol: helper.symbol } }));
  // In the order a prompt usually goes: instructions, the files they bring, inputs, the task.
  const order = { text: 0, ref: 1, input: 2, gap: 3, task: 4 };
  const all = [...parts, ...refs.values(), ...files_, ...gaps].sort((a, b) => order[a.kind] - order[b.kind]);
  return all.length ? { parts: all.slice(0, ANATOMY_LIMITS.blocks) } : undefined;
}

/** The helpers that make text around an AI call: the function holding it and what it calls, three calls deep. */
export function helpersAround(logic: { key: string; file: string; symbol: string; line: number; end: number; ai?: { id: string }[]; calls?: { key: string }[] }[] | undefined, id: string, readText: (file: string) => string | undefined): HelperTemplate[] {
  const fns = new Map((logic || []).map(fn => [fn.key, fn]));
  const home = (logic || []).find(fn => (fn.ai || []).some(item => item.id === id));
  if (!home) return [];
  const out: HelperTemplate[] = [];
  const seen = new Set([home.key]);
  let level = [home];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next: typeof level = [];
    for (const fn of level) for (const call of fn.calls || []) {
      const target = fns.get(call.key);
      if (!target || seen.has(target.key)) continue;
      seen.add(target.key);
      next.push(target);
      const text = makesOf(target.file, readText(target.file), target.line, target.end);
      if (text) out.push({ key: target.key, symbol: target.symbol, text });
    }
    level = next;
  }
  return out;
}
