// What an AI call sends back, in a few words, read from the code and the files with no AI: what its
// prompt asks for ("Return a readable Markdown document…"), and its last real answer when the
// program saved one next to the prompt it sent (01-plan.prompt.md → 01-plan.reply.md).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import { FRIENDLY } from './friendly.ts';

export type Answer = {
  // What it is, from the code: its name (reading list), and the function's or the prompt's own words.
  name?: string;
  about?: { text: string; from: 'doc' | 'prompt' };
  // The prompt's own words for what to send back, up to two sentences.
  asked?: string[];
  // The last answer a run saved: its first lines, its size; a JSON answer's top-level keys.
  last?: { file: string; at: string; words: number; sample: string[]; keys?: string[] };
};

export const ANSWER_LIMITS = { asked: 2, sentence: 220, sample: 8, line: 160, keys: 12, bytes: 256 * 1024 };

// A sentence that says what to send back: "Return a …", "Respond with …", "Output: …", "Reply only with …".
// ("Answer: {answer}" is a label in a template, not an instruction.)
const ASKS = /^(?:[-*>\d.)\s]*)(?:you\s+(?:must|should)\s+)?(?:only\s+)?(return|respond|reply|output|answer|produce|give back|send back)\b(?!\s*:)/i;
const FORMAT = /^(?:#+\s*)?(output|response|answer|reply|return)(\s+format)?\s*:?\s*$/i;

/** The prompt's sentences about what to send back, the last ones first (the task closes a prompt). */
export function askedIn(text: string): string[] {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const found: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = (lines[at] || '').trim();
    if (!line) continue;
    // "Output format:" on its own line: the line after it says it.
    if (FORMAT.test(line)) { const next = lines.slice(at + 1).find(one => one.trim()); if (next) found.push(next.trim()); continue; }
    for (const sentence of line.split(/(?<=[.!?])\s+(?=[A-Z])/)) if (ASKS.test(sentence.trim())) found.push(sentence.trim());
  }
  const clip = (one: string) => (one.length > ANSWER_LIMITS.sentence ? `${one.slice(0, ANSWER_LIMITS.sentence - 1)}…` : one);
  // Without the code around a prompt kept in a string (`;  ";  ',).
  const plain = (one: string) => one.replace(/^[-*>\d.)\s]+/, '').replace(/[`'"]+[;,)]*\s*$/, '').trim();
  return [...new Set(found.map(one => clip(plain(one))))].filter(Boolean).slice(-ANSWER_LIMITS.asked);
}

/** The answer saved beside a saved prompt (same name, prompt → reply), if a run kept one. */
export function lastAnswer(root: string, promptFile: string | undefined): Answer['last'] {
  if (!promptFile || !/prompt/i.test(path.posix.basename(promptFile))) return undefined;
  const file = promptFile.replace(/prompt(?=[^/]*$)/i, 'reply');
  if (file === promptFile) return undefined;
  const full = path.join(root, file);
  let text: string, at: number;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile()) return undefined;
    at = stat.mtimeMs;
    const fd = fs.openSync(full, 'r');
    try { const buffer = Buffer.alloc(Math.min(stat.size, ANSWER_LIMITS.bytes)); fs.readSync(fd, buffer, 0, buffer.length, 0); text = buffer.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch {
    return undefined;
  }
  const words = (text.match(/\S+/g) || []).length;
  let keys: string[] | undefined;
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      const value = JSON.parse(trimmed);
      const object = Array.isArray(value) ? value[0] : value;
      if (object && typeof object === 'object') keys = Object.keys(object).slice(0, ANSWER_LIMITS.keys);
    } catch {
      // not JSON after all: its lines say what it is
    }
  }
  // Its first lines with the breaks between paragraphs kept (one blank line at most).
  const sample: string[] = [];
  for (const raw of text.split('\n').map(line => line.trimEnd())) {
    if (sample.filter(line => line).length >= ANSWER_LIMITS.sample) break;
    if (!raw.trim()) { if (sample.length && sample.at(-1) !== '') sample.push(''); continue; }
    sample.push(raw.length > ANSWER_LIMITS.line ? `${raw.slice(0, ANSWER_LIMITS.line - 1)}…` : raw);
  }
  while (sample.at(-1) === '') sample.pop();
  return { file, at: new Date(at).toISOString(), words, sample, ...(keys?.length ? { keys } : {}) };
}

export function answerOf(input: { root: string; promptText: string; promptFile?: string }): Answer | undefined {
  const asked = askedIn(input.promptText);
  const last = lastAnswer(input.root, input.promptFile);
  return asked.length || last ? { ...(asked.length ? { asked } : {}), ...(last ? { last } : {}) } : undefined;
}

// ---- what the answer is, from the code: its name and what it is --------------------------------

// Words a function starts with that say what it does, not what it makes (plan_reading_list → reading list).
const VERBS = new Set('plan make create build generate gen write get draft propose run do ask call fetch compute choose pick select find expand reword regenerate rewrite revise edit humanize polish summarize summarise extract classify translate describe explain score rate judge review check grade critique validate convert render produce compose suggest answer label tag rank load read prepare parse new'.split(' '));
const VERDICT = new Set('judge review check grade critique validate score rate'.split(' '));
const NOUN = { summarize: 'summary', summarise: 'summary', translate: 'translation', classify: 'label', explain: 'explanation', describe: 'description', outline: 'outline', expand: 'expansion', rewrite: 'rewrite', reword: 'rewording' } as Record<string, string>;
const GENERIC = /^(prompt|prompts|input|inputs|text|content|contents|messages?|more inputs|argument \d+|value|data|result|output|answer|reply|response|body|query|question|instructions?)$/i;
const wordsOf = (symbol: string) => symbol.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').toLowerCase().split(/\s+/).filter(Boolean);

/** The answer's name, the way the code names it: the input other AI calls take it as (reading_list),
 * else the function's name without its verb (propose_ideas → ideas; grade_draft → verdict on the draft). */
export function answerName(symbol: string, usedAs: string[] = []): string | undefined {
  const named = usedAs.filter(name => /^[A-Za-z_$][\w$]*$/.test(name) && !GENERIC.test(name.replace(/_/g, ' ')));
  const most = named.sort((a, b) => named.filter(one => one === b).length - named.filter(one => one === a).length)[0];
  if (most) return wordsOf(most).join(' ');
  const words = wordsOf(symbol);
  let at = 0;
  // lineageOf → lineage: what is left hanging ("of", "for") is not a part of the name.
  const all = words.length;
  while (words.length > 1 && /^(of|for|from|to|in|by|with|on|at|as|and)$/.test(words.at(-1) as string)) words.pop();
  while (at < words.length - 1 && VERBS.has(words[at] as string)) at++;
  const verb = words[0] || '';
  const rest = words.slice(at).filter(word => !/^(async|sync|tool|fn|impl|handler|v\d+)$/.test(word)).join(' ');
  if (!rest || rest === verb) return NOUN[verb] || (words.length < all && !VERBS.has(verb) ? verb : undefined);
  return VERDICT.has(verb) && at > 0 ? `verdict on the ${rest}` : rest;
}

/** What the answer is, in the code's own words: the function's docstring, else the prompt's opening sentence. */
export function aboutOf(doc: string | undefined, promptText: string): { text: string; from: 'doc' | 'prompt' } | undefined {
  if (doc && doc.length >= 12) return { text: doc, from: 'doc' };
  // The instructions without front matter, role headings and markdown marks.
  const body = String(promptText || '').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n').filter(line => !/^\s*(#{1,6}\s|###?\s*(system|user|assistant)\b|---\s*$|<\/?[A-Za-z_][\w-]*[^>]*>\s*$)/i.test(line)).join(' ');
  const sentence = body.replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z])/).find(one => one.length >= 30);
  return sentence ? { text: sentence.length > 240 ? `${sentence.slice(0, 239)}…` : sentence, from: 'prompt' } : undefined;
}

// ---- what it is, in plain words, by the map's cheap model (the user's AI CLI) -----------------
// One or two sentences on what the call sends back and what that thing is, from its code and
// instructions only (never a saved answer). Asked once per call text, in a trusted folder, kept
// outside the repo.

export type Meaning = { what: string; meaning: string };
export const MEANING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['what', 'meaning'],
  properties: { what: { type: 'string', maxLength: 60 }, meaning: { type: 'string', maxLength: 320 } },
} as const;
export type MeaningInput = { symbol: string; doc?: string; does?: string; output: 'text' | 'image'; json?: boolean; asked?: string[]; usedAs?: string[]; files?: string[]; instructions: string };

export function meaningTask(input: MeaningInput): { prompt: string; schema: typeof MEANING_SCHEMA } {
  const kind = input.output === 'image' ? 'a picture' : input.json ? 'JSON' : 'text';
  const lines = input.instructions.split('\n').filter(line => line.trim()).slice(0, 80).join('\n');
  const facts = [
    `Function: ${input.symbol}${input.doc ? ` ("${input.doc}")` : ''}`,
    input.does ? `What the map says it does: ${input.does}` : '',
    `It answers with ${kind}.`,
    input.asked?.length ? `Its instructions ask for: ${input.asked.join(' | ')}` : '',
    input.usedAs?.length ? `Other AI calls take its answer as: ${[...new Set(input.usedAs)].join(', ')}` : '',
    input.files?.length ? `Its answer is saved as: ${input.files.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  const prompt = `You read one AI call in a program: its code facts and the start of its instructions. You never see an answer it gave.

${FRIENDLY}

Say what it sends back, for a person new to this program:
- what: the thing it sends back, in 2 to 6 everyday words (the code's own name for it only when that is an everyday word), with "a" or "the" (for example "a reading list").
- meaning: one or two short sentences, under 45 words, on what that thing is and what it is for in this program. Only what the code and instructions say; no opinion, no markdown.

Reply with JSON only: {"what": "...", "meaning": "..."}

${facts}

Instructions (start):
${lines}`;
  return { prompt, schema: MEANING_SCHEMA };
}

export function parseMeaning(raw: string): Meaning | undefined {
  try {
    const value = JSON.parse(raw);
    const plain = (one: unknown, max: number) => String(one ?? '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
    const what = plain(value?.what, 60), meaning = plain(value?.meaning, 320);
    return what && meaning ? { what, meaning } : undefined;
  } catch {
    return undefined;
  }
}

const meaningSha = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
class MeaningStore {
  private readonly file: string;
  constructor(root: string, home?: string) {
    this.file = path.join(home ?? homeDir(), 'ai-answers', `${repoId(root)}.json`);
  }
  private all(): Record<string, { at: number } & Meaning> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))?.answers ?? {};
    } catch {
      return {};
    }
  }
  get(key: string): Meaning | undefined {
    const found = this.all()[key];
    return found?.what && found.meaning ? { what: found.what, meaning: found.meaning } : undefined;
  }
  set(key: string, value: Meaning): void {
    const all = this.all();
    all[key] = { at: Date.now(), ...value };
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 300));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify({ answers: kept }, null, 2)}\n`);
  }
}

/** Written before for this call's code and instructions (no model). */
export function cachedMeaning(root: string, input: MeaningInput, home?: string): Meaning | undefined {
  return new MeaningStore(root, home).get(meaningSha(meaningTask(input).prompt));
}

/** Asked of the model once per call text; nothing kept when it fails or is late. */
export async function answerMeaning(options: { root: string; input: MeaningInput; ask?: (prompt: string, schema: object) => Promise<string>; home?: string; timeoutMs?: number }): Promise<Meaning | undefined> {
  const store = new MeaningStore(options.root, options.home);
  const { prompt, schema } = meaningTask(options.input);
  const key = meaningSha(prompt);
  const known = store.get(key);
  if (known || !options.ask) return known;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([options.ask(prompt, schema), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('late')), options.timeoutMs ?? 60_000); timer.unref?.(); })]);
    const found = parseMeaning(raw);
    if (found) store.set(key, found);
    return found;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
