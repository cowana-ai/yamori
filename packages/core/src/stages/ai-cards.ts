// What one AI call is told, and how one ML model is made, for the cards of the map's "AI & models"
// panel (map/aiCall, map/mlModel). Read live from the project's files with no model: the text of
// each prompt piece (the strings of the code, the slots filled when it is sent as ⟨name⟩), who
// calls it, the files pasted in, and the newest prompt a run saved, with its reply.
import fs from 'node:fs';
import path from 'node:path';
import { type AiEntry, aiId, aiIndex, type MlEntry } from './ai-index.ts';
import { anatomyOf, type CallText, type HelperTemplate, helpersAround, type PromptAnatomy, savedPromptFor, snippetsOf, type TracedPrompt, traceFromCode } from './prompt-anatomy.ts';
import { mapContext } from './flow.ts';
import { type Answer, aboutOf, answerName, answerOf } from './answer.ts';
import { newestMatching } from './datafiles.ts';
import { type LineageView, lineageView, usedBy } from './lineage-view.ts';
import type { AiSite, PromptPiece, WireLink, Wiring } from './wiring.ts';

const MAX_PIECE = 40_000;
const MAX_SAVED = 64 * 1024;

export type CardPiece = PromptPiece & { kind: 'code' | 'file'; text: string; truncated?: true };
// linked: the call's own code writes it; named: its name fits this call better than any other.
export type SavedCopy = { file: string; at: string; text: string; key?: string; reply?: { file: string; text: string }; truncated?: true; copies: number; linked: boolean; named: boolean };
export type AiCard = AiEntry & {
  // What it was sent last time, as blocks: the copy that holds its own text (prompt-anatomy.ts).
  got?: PromptAnatomy;
  // No run saved a copy: what the code puts in, traced from it.
  traced?: TracedPrompt;
  // Where each part of its prompt comes from, traced through the code.
  lineage?: LineageView;
  // The AI calls that take its answer into their prompt, and as which part.
  usedBy?: { id: string; part: string; symbol?: string; file?: string }[];
  // What it sends back: what its prompt asks for, and the last answer a run saved.
  answer?: Answer;
  // depth 1: calls it; 2: calls one of those.
  callers: { name: string; what?: string; file: string; line: number; depth: 1 | 2 }[];
  from: { partName: string; label: string; say?: string; file: string; line: number }[];
  pieceList: CardPiece[];
  inputs: string[];
  savedPatterns: string[];
  // The newest saved copy of each kind: the call's own first, else every kind its program saves.
  lastPrompts: SavedCopy[];
};
export type CodeLine = { file: string; line: number; code: string };
export type MlCard = MlEntry & {
  layers?: { name: string; type: string; plain?: string; args?: string; times?: string | number; repeat?: boolean; doc?: string }[];
  runs?: string;
  defaults?: Record<string, unknown>;
  doc?: string;
  lines: { built: CodeLine[]; weights: (CodeLine & { mode: 'read' | 'write'; file2?: string })[]; trained: (CodeLine & { data: string[] })[]; used: (CodeLine & { next?: CodeLine })[] };
};

// ---- the text a person reads -------------------------------------------------------------

const NOT_SLOT = /^(trim|join|map|filter|slice|toString|toUpperCase|toLowerCase|replace|split|length|format|strip|upper|lower|json|stringify|dumps|value|this|self|i|j|k|x|r)$/;
// A slot's name as a person reads it: ${rules.style.trim()} → style, {topic} → topic.
export function slotName(expr: string): string {
  if (/\b(read_text|read_bytes|readFileSync|readFile|read)\s*\(/.test(expr)) return 'file text';
  const head = expr.trim().split(/[(\s,?:!|]/)[0] || '';
  return head.split('.').filter(word => /^[A-Za-z_$][\w$]*$/.test(word) && !NOT_SLOT.test(word)).pop() || 'value';
}

/** The strings of a piece of code, joined as they are sent: concatenated pieces run on, listed
 * ones are paragraphs; interpolations and format slots are ⟨name⟩. JS/TS and Python. */
export function readableText(code: string, lang: 'js' | 'py'): string {
  const found: { text: string; start: number; end: number; template: boolean }[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i] as string;
    if (lang === 'js' && c === '/' && code[i + 1] === '/') { const end = code.indexOf('\n', i); i = end < 0 ? code.length : end; continue; }
    if (lang === 'js' && c === '/' && code[i + 1] === '*') { const end = code.indexOf('*/', i + 2); i = end < 0 ? code.length : end + 2; continue; }
    if (lang === 'py' && c === '#') { const end = code.indexOf('\n', i); i = end < 0 ? code.length : end; continue; }
    let prefix = '';
    if (lang === 'py' && !/[\w]/.test(code[i - 1] || '')) prefix = (/^[rRbBuUfF]{1,2}(?=['"])/.exec(code.slice(i, i + 3))?.[0] || '').toLowerCase();
    const quote = code[i + prefix.length];
    if (quote !== '"' && quote !== "'" && !(lang === 'js' && quote === '`')) { i++; continue; }
    const start = i;
    i += prefix.length;
    const triple = lang === 'py' && code.slice(i, i + 3) === quote.repeat(3);
    const close = triple ? quote.repeat(3) : quote;
    i += close.length;
    let text = '';
    while (i < code.length && !code.startsWith(close, i)) {
      const ch = code[i] as string;
      if (ch === '\\' && !prefix.includes('r')) {
        const next = code[i + 1];
        text += next === 'n' ? '\n' : next === 't' ? '\t' : next === '\n' ? '' : (next ?? '');
        i += 2;
        continue;
      }
      if (quote === '`' && ch === '$' && code[i + 1] === '{') {
        let depth = 1, j = i + 2;
        while (j < code.length && depth) { if (code[j] === '{') depth++; else if (code[j] === '}') depth--; j++; }
        text += `⟨${slotName(code.slice(i + 2, j - 1))}⟩`;
        i = j;
        continue;
      }
      if (prefix.includes('f') && ch === '{') {
        if (code[i + 1] === '{') { text += '{'; i += 2; continue; }
        const j = code.indexOf('}', i);
        text += `⟨${slotName(code.slice(i + 1, j < 0 ? i + 1 : j))}⟩`;
        i = j < 0 ? code.length : j + 1;
        continue;
      }
      if (prefix.includes('f') && ch === '}' && code[i + 1] === '}') { text += '}'; i += 2; continue; }
      if (!triple && quote !== '`' && ch === '\n') break;
      text += ch;
      i++;
    }
    i += close.length;
    found.push({ text, start, end: i, template: quote === '`' || prefix.includes('f') });
  }
  // Strings joined into one ('<brief>\n' + brief + '\n</brief>', or "a " "b " in Python) are one
  // text, a name joined between them its slot; then keys and short words ('system') are code.
  const NAME = /^\s*\+\s*([A-Za-z_$][\w.$]*(?:\([^()]*\))?)\s*\+\s*$/;
  const groups: { text: string; start: number; end: number }[] = [];
  for (const item of found) {
    // A format slot in a plain string ("Write about {topic}".format(…)) is one too.
    const text = item.template ? item.text : item.text.replace(/(^|[^{])\{([A-Za-z_]\w*)\}(?!\})/g, '$1⟨$2⟩');
    const last = groups.at(-1);
    const gap = last ? code.slice(last.end, item.start) : '';
    const joined = last && (/^[\s+()\\]*$/.test(gap) && (gap.includes('+') || lang === 'py')) ? '' : last && NAME.test(gap) ? `⟨${slotName((NAME.exec(gap) as RegExpExecArray)[1] as string)}⟩` : undefined;
    if (last && joined !== undefined) { last.text += joined + text; last.end = item.end; }
    else groups.push({ text, start: item.start, end: item.end });
  }
  const kept = groups.filter(item => {
    const words = item.text.replace(/⟨[^⟩]*⟩/g, '').trim();
    return words.length >= 12 || (/\s/.test(words) && words.length >= 4) || (item.text.includes('⟨') && words.length > 0);
  });
  let out = '';
  kept.forEach((item, index) => {
    const before = index ? code.slice((kept[index - 1] as { end: number }).end, item.start) : '';
    out += !index ? item.text : /^[\s()\\]*$/.test(before) ? item.text : `\n\n${item.text}`;
  });
  return out.trim();
}

// A prompt file's text, its slots as ⟨name⟩: {topic}, {{ name }}.
const fileText = (text: string) => text.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (_, name: string) => `⟨${name.split('.').pop()}⟩`).replace(/(^|[^{$\w])\{([A-Za-z_]\w*)\}(?!\})/g, '$1⟨$2⟩');
const langOf = (file: string): 'js' | 'py' | undefined => (/\.(py|ipynb)$/i.test(file) ? 'py' : /\.(m?[jt]sx?|cjs|mts|cts)$/i.test(file) ? 'js' : undefined);

// ---- saved prompts -----------------------------------------------------------------------

const globOf = (pattern: string) => new RegExp(`(^|/)${pattern.replace(/[.+?^$()[\]\\|{}]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
const wordsOf = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3);

// Messages as a person reads them: "### system", the text, "### user", the text.
function messagesText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(message => {
    if (!message || typeof message !== 'object') return String(message);
    const item = message as Record<string, unknown>;
    const content = item.content ?? item.parts ?? item.text;
    const body = Array.isArray(content) ? content.map(part => (typeof part === 'string' ? part : (part as any)?.text ?? ((part as any)?.image || (part as any)?.image_url || (part as any)?.inline_data ? '[image]' : ''))).filter(Boolean).join('\n') : typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    return `### ${item.role ?? 'message'}\n${body}`;
  }).join('\n\n');
  return JSON.stringify(value, null, 2);
}

/** The newest saved copy of what a call sent: by these patterns, preferring files named for the
 * call (rate_chart → …rate-chart.prompt.md); its reply beside it when one was saved. */
export function latestSaved({ root, files, patterns, words, rivals = [], linked }: { root: string; files: string[]; patterns: string[]; words: string[]; rivals?: string[][]; linked: boolean }): SavedCopy | undefined {
  const regexes = patterns.map(globOf);
  const candidates = files.filter(file => regexes.some(regex => regex.test(file))).slice(0, 4000);
  if (!candidates.length) return undefined;
  const fit = (list: string[], name: string[]) => list.filter(word => name.some(other => other === word || (word.length >= 4 && other.startsWith(word.slice(0, 4))))).length;
  const scored = candidates.flatMap(file => {
    try {
      const at = fs.statSync(path.join(root, file)).mtimeMs;
      const name = wordsOf(path.posix.basename(file));
      // A copy another call of the program fits better is that call's (rate-draft is the
      // draft rater's, not the chart rater's).
      // Only names made per step (NN-step.prompt.md) say which call saved them; a fixed name
      // (state.json) names what is stored.
      const best = patterns.some(pattern => pattern.includes('*')) ? Math.max(0, ...rivals.map(other => fit(other, name))) : 0;
      const score = fit(words, name);
      return best > score ? [] : [{ file, at, score, named: score > 0 && best < score }];
    } catch {
      return [];
    }
  });
  const top = Math.max(0, ...scored.map(item => item.score));
  const pick = scored.filter(item => item.score === top).sort((a, b) => b.at - a.at)[0];
  if (!pick) return undefined;
  const read = (file: string) => {
    const handle = fs.openSync(path.join(root, file), 'r');
    try {
      const buffer = Buffer.alloc(Math.min(MAX_SAVED, fs.fstatSync(handle).size));
      const size = fs.readSync(handle, buffer, 0, buffer.length, 0);
      return { text: buffer.toString('utf8', 0, size), truncated: fs.fstatSync(handle).size > MAX_SAVED };
    } finally {
      fs.closeSync(handle);
    }
  };
  let { text, truncated } = read(pick.file);
  let key: string | undefined;
  if (/\.json$/i.test(pick.file)) {
    try {
      const value = JSON.parse(text);
      key = ['prompt', 'messages', 'system_prompt', 'request'].find(name => value && typeof value === 'object' && name in value);
      if (key) text = messagesText(value[key]);
    } catch { /* Shown as it is. */ }
  }
  // Its reply: the same name with prompt as reply (01-plan.prompt.md → 01-plan.reply.md).
  const replyName = /prompt/i.test(path.posix.basename(pick.file)) ? pick.file.replace(/prompt(?=[^/]*$)/i, 'reply') : undefined;
  let reply: SavedCopy['reply'];
  if (replyName && replyName !== pick.file && fs.existsSync(path.join(root, replyName))) reply = { file: replyName, text: read(replyName).text };
  return { file: pick.file, at: new Date(pick.at).toISOString(), text, ...(key ? { key } : {}), ...(reply ? { reply } : {}), ...(truncated ? { truncated: true as const } : {}), copies: candidates.length, linked, named: pick.named };
}

/** What one call was sent last time, as blocks: the newest saved copy holding its own prompt text
 * and no more of another call's (and not named for another call). */
export function sentLastTime({ wiring, site, root, files, readText, helpers = [] }: { wiring: Wiring; site: AiSite; root: string; files: string[]; readText: (file: string) => string | undefined; helpers?: HelperTemplate[] }): PromptAnatomy | undefined {
  const part = site.site.part;
  // Calls of every program: runs of two programs may share a file name (*.prompt.md).
  const mine = site.saved || [];
  const partSaved = (wiring.saved || []).filter(item => item.part === part).map(item => item.pattern);
  const patterns = mine.length ? mine : partSaved;
  if (!patterns.length) return undefined;
  const read = new Map<string, string | undefined>();
  const textOf = (file: string) => (read.has(file) ? read.get(file) : read.set(file, readText(file)).get(file));
  // Each piece by its place: one another call sends too (a shared helper's text) is shared.
  const placeOf = (piece: { file: string; line: number; role: string }) => `${piece.file}:${piece.role === 'file' ? 0 : piece.line}`;
  const textsOf = (item: AiSite) => pieceTexts(item, textOf).map(piece => ({ place: placeOf(piece), runs: snippetsOf(piece.text) }));
  const everyone = wiring.ai.filter(item => item !== site);
  const counted = new Map<string, number>();
  for (const item of wiring.ai) for (const place of new Set(textsOf(item).map(piece => piece.place))) counted.set(place, (counted.get(place) || 0) + 1);
  const callText = (item: AiSite): CallText => textsOf(item).map(piece => ({ runs: piece.runs, shared: (counted.get(piece.place) || 0) > 1 }));
  const own = callText(site);
  const rivals = everyone.map(callText);
  const wordsFor = (item: AiSite) => [...new Set(wordsOf(`${item.site.symbol || ''} ${(item.pieces || []).filter(piece => piece.role === 'file').map(piece => path.posix.basename(piece.file).replace(/\.[^.]+$/, '')).join(' ')}`))];
  // Its name fits another call better (03-review.prompt.md, a review call's): not this call's.
  const mineWords = wordsFor(site), theirs = wiring.ai.filter(item => item !== site).map(wordsFor);
  const fit = (list: string[], name: string[]) => list.filter(word => name.some(other => other === word || (word.length >= 4 && other.startsWith(word.slice(0, 4))))).length;
  const named = (file: string) => { const name = wordsOf(path.posix.basename(file)); const score = fit(mineWords, name); return theirs.some(other => fit(other, name) > score); };
  // Only a copy that holds its own words: a name or the code that saved it can point at another call's.
  const copy = savedPromptFor({ root, files, patterns, own, rivals, others: named });
  if (!copy) return undefined;
  // Where its blocks' text comes from: the files this call is told (its card's own), every one a
  // block holds; else a file a block's tag names (<skill name="x">). Another program's files are not
  // this call's, however alike their words.
  const toldFiles = [...new Set([...site.prompts, ...(site.inputs || []).filter(file => file.includes('/')), ...(site.pieces || []).filter(piece => piece.role === 'file').map(piece => piece.file)])];
  return anatomyOf(copy, 'text', { root, files, readText: textOf, near: [copy.file, site.site.file], own: toldFiles, known: toldFiles, skip: (wiring.saved || []).map(item => item.pattern), helpers });
}

// ---- the cards ----------------------------------------------------------------------------

type Def = { name: string; kind: string; line: number; start?: number; end?: number };
type Input = { db: any; wiring: Wiring | undefined; id: string; readText: (file: string) => string | undefined; defsOf: (file: string) => Def[]; root: string; files: () => string[] };

const VERB: Record<string, string> = { tool: 'calls tool', route: 'requests', command: 'runs', topic: 'sends to', file: 'hands over', import: 'uses code from' };
const callsName = (body: string, name: string) => new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(body);

// The programs whose calls land in a part (on its stage, when some do), one line per program and
// kind: "Command-line tool: calls tool make_report, send_report".
export function programsInto(map: ReturnType<typeof mapContext>, part: string | undefined, stage?: string) {
  const into = part ? map.links.filter(link => link.to.part === part && link.from.part && link.from.part !== part) : [];
  const landing = into.filter(link => stage && map.stageOfSite(part as string, link.to) === stage);
  const groups = new Map<string, { from: string; partName: string; kind: string; names: string[]; links: WireLink[]; file: string; line: number }>();
  for (const link of landing.length ? landing : into) {
    const partName = map.names.get(link.from.part as string) || (link.from.part as string);
    const key = `${partName}|${link.kind}`;
    const group = groups.get(key) ?? groups.set(key, { from: link.from.part as string, partName, kind: link.kind, names: [], links: [], file: link.from.file, line: link.from.line }).get(key);
    if (group && !group.names.includes(link.name)) group.names.push(link.name);
    group?.links.push(link);
  }
  // The call, and the same in plain words (what it asks the part for, link-words.ts).
  return [...groups.values()].slice(0, 6).map(group => {
    const say = part ? map.sayOf(group.links, group.from, part) : undefined;
    return { partName: group.partName, label: `${VERB[group.kind] || group.kind} ${group.names.slice(0, 3).join(', ')}${group.names.length > 3 ? ` +${group.names.length - 3}` : ''}`, ...(say ? { say } : {}), file: group.file, line: group.line };
  });
}

// Each piece as text: a prompt file whole, a piece of code as the strings it sends.
/** Text a prompt keeps in code, read as the text it makes (not the code), for the reader. */
export function codeText(readText: (file: string) => string | undefined) {
  return (file: string, line: number, end: number): string | undefined => {
    const lang = langOf(file), source = readText(file);
    if (!lang || !source) return undefined;
    return readableText(source.split('\n').slice(line - 1, Math.max(line, end)).join('\n'), lang as 'js' | 'py') || undefined;
  };
}

export function pieceTexts(site: AiSite, readText: (file: string) => string | undefined): CardPiece[] {
  return (site.pieces || []).map(piece => {
    const source = readText(piece.file) || '';
    const lang = langOf(piece.file);
    const kind: CardPiece['kind'] = piece.role === 'file' || !lang ? 'file' : 'code';
    const raw = kind === 'file' ? fileText(source) : readableText(source.split('\n').slice(piece.line - 1, piece.end).join('\n'), lang as 'js' | 'py');
    return { ...piece, kind, text: raw.slice(0, MAX_PIECE), ...(raw.length > MAX_PIECE ? { truncated: true as const } : {}) };
  });
}

// The file a traced path stands for in a view: one of the call's own files (what its card lists) that
// fits it, else the newest file of the project that does. So every view of a call shows the same files.
// A file that changes per run (a topic's structure.md) is never a call's own fixed file (a prompt file, a
// style guide pasted in) nor a test's fixture: its example is the newest of the rest.
const TEST_DATA = /(^|\/)(tests?|__tests__|spec|fixtures?|golden|testdata)\//i;
export function toldOrNewest(site: AiSite, root: string, files: string[], wiring?: Pick<Wiring, 'ai'>) {
  const own = [...new Set([...site.prompts, ...(site.inputs || []).filter(file => file.includes('/'))])];
  // Every call's own fixed files: prompt files and files pasted in.
  const prompts = new Set((wiring?.ai || []).flatMap(item => [...item.prompts, ...(item.inputs || []).filter(file => file.includes('/'))]));
  let rest: string[] | undefined;
  return (pattern: string) => {
    const fits = new RegExp(`(^|/)${pattern.replace(/^\.?\//, '').replace(/[.+?^$()[\]\\|]/g, '\\$&').replace(/\{[^}]*\}/g, '[^/]*').replace(/\*/g, '[^/]*')}$`);
    const mine = own.filter(file => fits.test(file));
    if (mine.length === 1) return newestMatching(root, mine, mine[0] as string);
    rest ??= files.filter(file => !prompts.has(file) && !TEST_DATA.test(file));
    return newestMatching(root, rest, pattern);
  };
}

export function aiCallCard({ db, wiring, id, readText, defsOf, root, files }: Input): AiCard | undefined {
  if (!wiring) return undefined;
  const site = wiring.ai.find((item: AiSite) => aiId(item.site) === id);
  const entry = aiIndex(db, wiring).ai.find(item => item.id === id);
  if (!site || !entry) return undefined;
  const text = readText(site.site.file) || '';
  const lines = text.split('\n');
  const defs = defsOf(site.site.file).filter(def => /function|method|constant/.test(def.kind) && def.start && def.end);
  const bodyOf = (def: Def) => lines.slice((def.start as number), def.end).join('\n');
  // Who calls it in its file, two calls up (makePicture → paint; makePoster → makePicture).
  const callers: AiCard['callers'] = [];
  const own = defs.find(def => def.name === site.site.symbol);
  const encloses = (def: Def) => !!own && (def.start ?? 0) <= (own.start ?? 0) && (def.end ?? 0) >= (own.end ?? 0);
  let level = [site.site.symbol || ''];
  for (let depth = 1; depth <= 2 && level.length; depth++) {
    const next = defs.filter(def => !encloses(def) && !callers.some(item => item.name === def.name) && def.name !== site.site.symbol && level.some(name => name && callsName(bodyOf(def), name))).slice(0, 6);
    callers.push(...next.map(def => {
      const what = (db.steps(site.site.part || '') as any[]).find(step => step.file === site.site.file && step.symbol === def.name)?.what || (wiring.logic || []).find(fn => fn.file === site.site.file && fn.symbol === def.name)?.doc?.split(/(?<=[.!?])\s|\n/)[0];
      return { name: def.name, ...(what ? { what } : {}), file: site.site.file, line: def.start as number, depth: depth as 1 | 2 };
    }));
    level = next.map(def => def.name);
  }
  // Other programs that reach this call's stage (or its part): the calls the code shows.
  const part = site.site.part;
  const from = programsInto(mapContext(db, wiring), part, entry.stage);
  const pieceList = pieceTexts(site, readText);
  // The newest saved prompt: the call's own files, else its program's, preferring files named for it.
  const mine = site.saved || [];
  const partSaved = (wiring.saved || []).filter(item => item.part === part).map(item => item.pattern);
  // Replies come with their prompt (01-plan.reply.md beside 01-plan.prompt.md), never alone.
  const REPLY = /(^|[^a-z])(reply|replies|responses?|completions?)([^a-z]|$)/i;
  const all = mine.length ? mine : partSaved;
  const patterns = all.some(pattern => !REPLY.test(pattern)) ? all.filter(pattern => !REPLY.test(pattern)) : all;
  // A copy named for this call: by its function's words and its prompt files' (rate-chart.md).
  const words = [...new Set(wordsOf(`${site.site.symbol || ''} ${(site.pieces || []).filter(piece => piece.role === 'file').map(piece => path.posix.basename(piece.file).replace(/\.[^.]+$/, '')).join(' ')}`))];
  const listed = files();
  const rivals = wiring.ai.filter(item => item !== site && item.site.part === part).map(item => [...new Set(wordsOf(`${item.site.symbol || ''} ${(item.pieces || []).filter(piece => piece.role === 'file').map(piece => path.posix.basename(piece.file).replace(/\.[^.]+$/, '')).join(' ')}`))]);
  const lastPrompts = patterns.flatMap(pattern => {
    const copy = latestSaved({ root, files: listed, patterns: [pattern], words, rivals, linked: mine.length > 0 });
    return copy ? [copy] : [];
  }).sort((a, b) => Number(b.linked) - Number(a.linked) || Number(b.named) - Number(a.named) || (a.at < b.at ? 1 : -1));
  const helpers = helpersAround(wiring.logic, id, readText);
  const got = sentLastTime({ wiring, site, root, files: listed, readText, helpers });
  const traced = got ? undefined : traceFromCode({ pieces: pieceList, inputs: site.inputs || [], readText, files: listed, helpers });
  const raw = wiring.lineage?.[id];
  const lineage = raw && lineageView(raw, toldOrNewest(site, root, listed, wiring), codeText(readText));
  const promptText = got ? readText(got.file) || '' : pieceList.map(piece => piece.text).join('\n\n');
  const used = usedBy(wiring.lineage, id).map(one => { const other = wiring.ai.find(item => aiId(item.site) === one.id); return { ...one, ...(other ? { symbol: other.site.symbol, file: other.site.file } : {}) }; });
  const home = (wiring.logic || []).find(fn => fn.ai?.some(one => one.id === id));
  const name = answerName(home?.symbol || site.site.symbol || '', used.map(one => one.part));
  const about = aboutOf(home?.doc, promptText);
  const answer = { ...(answerOf({ root, promptText, ...(got ? { promptFile: got.file } : {}) }) || {}), ...(name ? { name } : {}), ...(about ? { about } : {}) };
  return { ...entry, callers, from, pieceList, inputs: site.inputs || [], savedPatterns: patterns, lastPrompts, ...(got ? { got } : traced ? { traced } : {}), ...(lineage ? { lineage } : {}), ...(used.length ? { usedBy: used } : {}), ...(Object.keys(answer).length ? { answer } : {}) };
}

export async function mlModelCard({ db, wiring, id, readText, layersOf }: Omit<Input, 'defsOf' | 'root' | 'files'> & { layersOf: (file: string, name: string) => Promise<any> }): Promise<MlCard | undefined> {
  if (!wiring) return undefined;
  const entry = aiIndex(db, wiring).ml.find(item => item.id === id);
  const model = (wiring.ml || []).find(item => item.id === id);
  if (!entry || !model) return undefined;
  const code = (file: string, line: number): CodeLine => ({ file, line, code: ((readText(file) || '').split('\n')[line - 1] || '').trim().slice(0, 200) });
  const found = model.kind === 'class' ? await layersOf(model.site.file, model.name).catch(() => undefined) : undefined;
  return {
    ...entry,
    ...(found?.layers?.length ? { layers: found.layers.map((layer: any) => ({ name: layer.name, type: layer.type, ...(layer.plain ? { plain: layer.plain } : {}), ...(layer.args?.length ? { args: Array.isArray(layer.args) ? layer.args.map((arg: any) => (arg.name ? `${arg.name}=` : '') + (arg.value ?? arg.code ?? '')).join(', ') : String(layer.args) } : {}), ...(layer.times ? { times: layer.times } : {}), ...(layer.repeat ? { repeat: true } : {}), ...(layer.doc ? { doc: layer.doc } : {}) })) } : {}),
    ...(found?.runs ? { runs: found.runs } : {}),
    ...(found?.defaults && Object.keys(found.defaults).length ? { defaults: found.defaults } : {}),
    ...(found?.doc ? { doc: found.doc } : {}),
    lines: {
      built: model.built.slice(0, 8).map(item => code(item.site.file, item.site.line)),
      weights: model.weights.slice(0, 12).map(item => ({ ...code(item.site.file, item.site.line), mode: item.mode, ...(item.file ? { file2: item.file } : {}) })),
      trained: model.trained.slice(0, 6).map(item => ({ ...code(item.site.file, item.site.line), data: item.data })),
      used: model.used.slice(0, 12).map(item => ({ ...code(item.site.file, item.site.line), ...(item.next ? { next: code(item.site.file, item.next) } : {}) })),
    },
  };
}
