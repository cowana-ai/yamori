// A short account of a whole process, and plain words for the functions in it nobody described,
// by the map's cheap model (the user's AI CLI). The model reads the process's outline as found
// in the code (process.ts): each line numbered, inner lines indented. It tells the process in 3
// to 6 sentences, each pointing at the lines it comes from, and says in a few words what each
// unnamed function does (and each whose only words are a comment in the code, written for developers),
// what each AI call is asked for and why; and it gives each rule a label of a few words, with a sentence on what the
// rule looks at and what comes of it, for someone who does not read code. Asked when a process is shown, only in a trusted folder; kept outside
// the repo by the text of the outline, so the same process is never asked about twice. A sentence
// whose lines are not in the outline, or words for a line that was not asked about, are dropped, and
// so are words on a rule that hold code, or a number or a quote the rule itself does not have.
// Nothing here names a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import { FRIENDLY } from './friendly.ts';
import type { Process, ProcessStep } from './process.ts';

export type StorySentence = { text: string; ids: string[] };
// rules: by where the rule is; an empty label: only a technical detail.
export type RuleWords = { label: string; about?: string };
// title: what the whole process is for. asks: by where the AI call is, what it is asked to do ("write the
// summary of one meeting") and why.
export type ProcessStory = { title?: string; story: StorySentence[]; names: Record<string, string>; asks?: Record<string, RuleWords>; rules?: Record<string, RuleWords> };
type Ask = (prompt: string, schema: object) => Promise<string>;

const MAX_LINES = 160;
const MAX_NAMES = 24;
const MAX_RULES = 40;
const MAX_ASKS = 16;

export const STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'story', 'names', 'asks', 'rules'],
  properties: {
    title: { type: 'string', maxLength: 90 },
    story: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'steps'],
        properties: { text: { type: 'string', maxLength: 260 }, steps: { type: 'array', maxItems: 8, items: { type: 'integer' } } },
      },
    },
    names: {
      type: 'array',
      maxItems: MAX_NAMES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['step', 'words'],
        properties: { step: { type: 'integer' }, words: { type: 'string', maxLength: 90 } },
      },
    },
    asks: {
      type: 'array',
      maxItems: MAX_ASKS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['step', 'label', 'about'],
        properties: { step: { type: 'integer' }, label: { type: 'string', maxLength: 80 }, about: { type: 'string', maxLength: 280 } },
      },
    },
    rules: {
      type: 'array',
      maxItems: MAX_RULES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['step', 'label', 'about'],
        properties: { step: { type: 'integer' }, label: { type: 'string', maxLength: 60 }, about: { type: 'string', maxLength: 240 } },
      },
    },
  },
} as const;

const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const short = (value: string) => value.split('/').at(-1) || value;
const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);

// Where a step sits in the panel: a call by its function and line, anything else by its line,
// under the calls holding it. The panel names its rows the same way (bins-view processListEl).
export const stepId = (parent: string, step: ProcessStep) => (step.kind === 'call' ? `${parent}>${step.key}@${step.line}` : `${parent}|${step.line}`);

// rule, ask: the rule or the AI call as the model reads it.
type Line = { id: string; unnamed?: string; rule?: string; ask?: string };

/** The model's task: the process's outline, every line numbered, inner lines indented. */
export function storyTask(process: Process): { prompt: string; schema: typeof STORY_SCHEMA; lines: Line[] } {
  const lines: Line[] = [];
  const rows: string[] = [];
  let named = 0;
  const say = (step: ProcessStep): string => {
    if (step.kind === 'ai') {
      const model = step.models[0] ? short(step.models[0].value) : 'an AI model (which one depends on the setup)';
      const told = step.prompts.map(piece => `${short(piece.file)}${piece.first ? `: "${clip(piece.first.split('\n')[0] || '', 120)}"` : ''}`).join('; ');
      return `AI: asks ${model}${step.output === 'image' ? ' for a picture' : step.json ? ' for JSON' : ''}${step.does ? ` (${step.does})` : ''}${told ? `; told by ${told}` : ''}${step.inputs.length ? `; pasted in ${step.inputs.map(short).join(', ')}` : ''}`;
    }
    if (step.kind === 'ml') return `ML: ${step.text}`;
    if (step.kind === 'rule') return `rule (${step.rule}): ${clip(step.text, 200)}${step.known?.length ? ` (${step.known.map(one => `${one.name} is ${one.value}`).join(', ')})` : ''}`;
    if (step.kind !== 'call') return `${step.kind}s ${step.pattern}`;
    const words = !step.what ? ' (no words)' : step.doc ? ` (no words; the developers' note: "${clip(step.what, 160)}")` : `: ${clip(step.what, 100)}`;
    return `calls ${step.symbol}${words}${step.seen ? ' (again, shown above)' : ''}`;
  };
  const walk = (steps: ProcessStep[], parent: string, depth: number) => {
    for (const step of steps) {
      if (lines.length >= MAX_LINES) return;
      const id = stepId(parent, step);
      const unnamed = step.kind === 'call' && (!step.what || step.doc) && !step.seen && named < MAX_NAMES ? step.key : undefined;
      if (unnamed) named++;
      const words = say(step);
      lines.push({ id, ...(unnamed ? { unnamed } : {}), ...(step.kind === 'rule' ? { rule: words } : {}), ...(step.kind === 'ai' ? { ask: words } : {}) });
      rows.push(`[${lines.length}] ${'  '.repeat(depth)}${words}`);
      // Inside a call: always near the top, deeper on the way to an AI call or a model, and inside
      // a function to be named, so its words come from what it does.
      if (step.kind === 'call' && step.steps?.length && (depth < 2 || step.counts.ai || step.counts.ml || unnamed)) walk(step.steps, id, depth + 1);
    }
  };
  walk(process.steps, '', 0);
  const from = [
    process.programs.length ? `other programs: ${process.programs.map(item => `${item.partName} (${item.label})`).join('; ')}` : '',
    process.callers.length ? `called by ${process.callers.filter(item => item.depth === 1).map(item => item.symbol).join(', ')}` : '',
  ].filter(Boolean).join('; ');
  const prompt = `You read the outline of one process in a program, found in its code. Each numbered line is something it does, in order; indented lines happen inside the call above them. AI lines ask a model, with the files it is told by; rule lines are decisions the code makes itself; reads and writes are files.

${FRIENDLY}

0. title: what the whole process does for the person running the program, in 4 to 10 words, starting with a verb (like "Turns meeting notes into a weekly summary").
1. story: tell a person what this process does from start to end in 3 to 6 short sentences: what starts it, what it prepares, where it asks an AI model and with what instructions, what it checks, and what it leaves behind. Say what the code does, not whether it is good. Under 35 words each, no markdown, no function names. Each sentence gives the numbers of the lines it comes from (steps), at most 8.
2. names: for each line marked (no words), what that function does and for what, in 5 to 12 plain words, starting with a verb (like "Collects the notes and photos one chapter needs"). A developers' note is a hint: say what it means, don't repeat its words. Only for those lines.3. asks: for each AI line, what the AI is asked to do there.
   - label: finishes the sentence "Asks AI to …", in 3 to 9 words, naming the thing it works on (like "write a short summary of one meeting"). Never "generate text" or "process the data".
   - about: one or two short sentences, under 40 words: what it gets to work with, and what its answer is used for next (like "It reads the notes from one meeting and writes three sentences about it. Those go at the top of the weekly email.").
4. rules: for each rule line, for someone who has no time.
   - label: what the rule is for, in 3 to 7 words, starting with a verb and naming the thing (like "Skips text that is too long", "Keeps the longest match"). No two rules get the same label: say what makes each one different. Empty when the rule is only a technical detail: a missing value, a type, a counter, collecting results in a list.
   - about: one or two short sentences, under 35 words, that answer "which one?", "why check it?" and "what happens in each case?" (like "Looks at the text a person pasted. Over 4000 characters it is cut; shorter text is kept whole."). Use the names and numbers of the line and of the lines around it. Never make up an example or a number; when the line does not show something, leave it out. No code, no symbols. Empty when the label is.

Reply with JSON only: {"title": "...", "story": [{"text": "...", "steps": [1, 4]}], "names": [{"step": 3, "words": "..."}], "asks": [{"step": 2, "label": "...", "about": "..."}], "rules": [{"step": 5, "label": "...", "about": "..."}]}

The process: ${process.symbol}${process.what ? ` (${process.doc ? 'the developers\' note: ' : ''}${process.what})` : ''}${process.partName ? `, in ${process.partName}${process.stageName ? ` › ${process.stageName}` : ''}` : ''}.${from ? ` It starts from ${from}.` : ''}

${rows.join('\n')}`;
  return { prompt, schema: STORY_SCHEMA, lines };
}

const plain = (text: unknown, size: number) => String(text ?? '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, size);

const CODE = /[`{}<>=|&\\[\]]|;$|\w\(|\w_\w|\w\.\w+\(/;
// Words only a programmer knows: a label that needs them explains nothing.
const INSIDER = /\b(run ?time|payloads?|schemas?|pars(?:e[ds]?|ing)|invok(?:e[ds]?|ing)|memoi[sz]\w*|callbacks?|booleans?|regex(?:es|p)?|instantiat\w*|travers\w*|deserial\w*|serial(?:ize|ise)\w*|mutex(?:es)?|nullable|async|enums?|args?|params?|lineage)\b/i;
// Only what the rule has: each number and each quoted word of the words is in it.
function trueTo(words: string, rule: string): boolean {
  const has = rule.toLowerCase(), numbers = new Set((rule.match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  return (words.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []).every(one => numbers.has(Number(one)))
    && [...words.matchAll(/["“]([^"”]+)["”]/g)].every(one => has.includes((one[1] as string).replace(/[.,]$/, '').toLowerCase()));
}

/** The model's answer, keeping only lines that exist and words for the lines it was asked about. */
export function parseStory(raw: string, lines: Line[]): ProcessStory | undefined {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const story: StorySentence[] = [];
  for (const item of Array.isArray(value?.story) ? value.story : []) {
    const text = plain(item?.text, 260);
    const ids = [...new Set((Array.isArray(item?.steps) ? item.steps : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= lines.length))]
      .slice(0, 8)
      .map(n => (lines[(n as number) - 1] as Line).id);
    if (!text || !ids.length) continue;
    story.push({ text, ids });
    if (story.length === 6) break;
  }
  const names: Record<string, string> = {};
  for (const item of Array.isArray(value?.names) ? value.names : []) {
    const line = lines[Number(item?.step) - 1];
    const words = plain(item?.words, 90).replace(/\.$/, '');
    if (!line?.unnamed || !words || names[line.unnamed]) continue;
    names[line.unnamed] = words.charAt(0).toUpperCase() + words.slice(1);
  }
  const rules: Record<string, RuleWords> = {};
  for (const item of Array.isArray(value?.rules) ? value.rules : []) {
    const line = lines[Number(item?.step) - 1];
    // Two rules on one line cannot be told apart by where they are.
    if (!line?.rule || rules[line.id] || lines.filter(one => one.rule && one.id === line.id).length > 1) continue;
    const label = plain(item?.label, 80).replace(/\.$/, ''), about = plain(item?.about, 240);
    if (label && (label.split(' ').length > 9 || CODE.test(label) || INSIDER.test(label) || !trueTo(label, line.rule))) continue;
    rules[line.id] = { label: label.charAt(0).toUpperCase() + label.slice(1), ...(label && about && !CODE.test(about) && trueTo(about, line.rule) ? { about } : {}) };
  }
  // What each AI call is asked for: words only, "Asks AI to" being said already.
  const asks: Record<string, RuleWords> = {};
  for (const item of Array.isArray(value?.asks) ? value.asks : []) {
    const line = lines[Number(item?.step) - 1];
    if (!line?.ask || asks[line.id] || lines.filter(one => one.ask && one.id === line.id).length > 1) continue;
    const label = plain(item?.label, 80).replace(/^asks? (?:the |an? )?AI(?: model)? to /i, '').replace(/\.$/, ''), about = plain(item?.about, 280);
    if (!label || label.split(' ').length > 12 || CODE.test(label) || INSIDER.test(label)) continue;
    asks[line.id] = { label: /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label, ...(about && !CODE.test(about) ? { about } : {}) };
  }
  const title = plain(value?.title, 90).replace(/\.$/, '');
  return story.length
    ? { ...(title && !CODE.test(title) && !INSIDER.test(title) ? { title: title.charAt(0).toUpperCase() + title.slice(1) } : {}), story, names, ...(Object.keys(asks).length ? { asks } : {}), ...(Object.keys(rules).length ? { rules } : {}) }
    : undefined;
}

/** The accounts, outside the repo, by the hash of their task. */
class StoryStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    this.file = path.join(options.home ?? homeDir(), 'process-stories', `${repoId(root)}.json`);
  }
  private all(): Record<string, { at: number; story: ProcessStory }> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))?.stories ?? {};
    } catch {
      return {};
    }
  }
  get(key: string): ProcessStory | undefined {
    const found = this.all()[key]?.story;
    return Array.isArray(found?.story) ? found : undefined;
  }
  set(key: string, story: ProcessStory): void {
    const all = this.all();
    all[key] = { at: Date.now(), story };
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 200));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify({ stories: kept }, null, 2)}\n`);
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the model took too long')), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Too little to tell: one or two lines say it already.
const worth = (process: Process) => process.size >= 3;

/** An account written before for this outline (no model). */
export function cachedStory(root: string, process: Process, home?: string): ProcessStory | undefined {
  if (!worth(process)) return undefined;
  return new StoryStore(root, home ? { home } : {}).get(sha(storyTask(process).prompt));
}

/** The account: cached for the same outline, else asked of the model when given. Kept only when
 * the model answered with sentences that point at real lines. */
export async function processStory({ root, process, ask, home, timeoutMs = 90_000 }: { root: string; process: Process; ask?: Ask; home?: string; timeoutMs?: number }): Promise<ProcessStory | undefined> {
  if (!worth(process)) return undefined;
  const task = storyTask(process);
  const key = sha(task.prompt);
  const store = new StoryStore(root, home ? { home } : {});
  const cached = store.get(key);
  if (cached || !ask) return cached;
  let story: ProcessStory | undefined;
  try {
    story = parseStory(await withTimeout(ask(task.prompt, task.schema), timeoutMs), task.lines);
  } catch {
    return undefined;
  }
  if (story) store.set(key, story);
  return story;
}
