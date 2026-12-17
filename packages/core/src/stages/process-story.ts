// A short account of a whole process, and plain words for the functions in it nobody described,
// by the map's cheap model (the user's AI CLI). The model reads the process's outline as found
// in the code (process.ts): each line numbered, inner lines indented. It tells the process in 3
// to 6 sentences, each pointing at the lines it comes from, and says in a few words what each
// unnamed function does. Asked when a process is shown, only in a trusted folder; kept outside
// the repo by the text of the outline, so the same process is never asked about twice. A sentence
// whose lines are not in the outline, or words for a line that was not asked about, are dropped.
// Nothing here names a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import type { Process, ProcessStep } from './process.ts';

export type StorySentence = { text: string; ids: string[] };
export type ProcessStory = { story: StorySentence[]; names: Record<string, string> };
type Ask = (prompt: string, schema: object) => Promise<string>;

const MAX_LINES = 160;
const MAX_NAMES = 24;

export const STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['story', 'names'],
  properties: {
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
  },
} as const;

const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const short = (value: string) => value.split('/').at(-1) || value;
const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);

// Where a step sits in the panel: a call by its function and line, anything else by its line,
// under the calls holding it. The panel names its rows the same way (bins-view processListEl).
export const stepId = (parent: string, step: ProcessStep) => (step.kind === 'call' ? `${parent}>${step.key}@${step.line}` : `${parent}|${step.line}`);

type Line = { id: string; unnamed?: string };

/** The model's task: the process's outline, every line numbered, inner lines indented. */
export function storyTask(process: Process): { prompt: string; schema: typeof STORY_SCHEMA; lines: Line[] } {
  const lines: Line[] = [];
  const rows: string[] = [];
  let named = 0;
  const say = (step: ProcessStep): string => {
    if (step.kind === 'ai') {
      const model = step.models[0] ? short(step.models[0].value) : 'a model chosen at run time';
      const told = step.prompts.map(piece => `${short(piece.file)}${piece.first ? `: "${clip(piece.first.split('\n')[0] || '', 120)}"` : ''}`).join('; ');
      return `AI: asks ${model}${step.output === 'image' ? ' for a picture' : step.json ? ' for JSON' : ''}${step.does ? ` (${step.does})` : ''}${told ? `; told by ${told}` : ''}${step.inputs.length ? `; pasted in ${step.inputs.map(short).join(', ')}` : ''}`;
    }
    if (step.kind === 'ml') return `ML: ${step.text}`;
    if (step.kind === 'rule') return `rule (${step.rule}): ${clip(step.text, 140)}`;
    if (step.kind !== 'call') return `${step.kind}s ${step.pattern}`;
    const words = step.what ? `: ${clip(step.what, 100)}` : '';
    return `calls ${step.symbol}${words || ' (no words)'}${step.seen ? ' (again, shown above)' : ''}`;
  };
  const walk = (steps: ProcessStep[], parent: string, depth: number) => {
    for (const step of steps) {
      if (lines.length >= MAX_LINES) return;
      const id = stepId(parent, step);
      const unnamed = step.kind === 'call' && !step.what && !step.seen && named < MAX_NAMES ? step.key : undefined;
      if (unnamed) named++;
      lines.push({ id, ...(unnamed ? { unnamed } : {}) });
      rows.push(`[${lines.length}] ${'  '.repeat(depth)}${say(step)}`);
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

1. story: tell a person what this process does from start to end in 3 to 6 short sentences, in plain words: what starts it, what it prepares, where it asks an AI model and with what instructions, what it checks, and what it leaves behind. Say what the code does, not whether it is good. Under 35 words each, no markdown, no function names unless needed. Each sentence gives the numbers of the lines it comes from (steps), at most 8.
2. names: for each line marked (no words), what that function does, in plain words, under 12 words, starting with a verb (like "Builds the inputs one section needs"). Only for those lines.

Reply with JSON only: {"story": [{"text": "...", "steps": [1, 4]}], "names": [{"step": 3, "words": "..."}]}

The process: ${process.symbol}${process.what ? ` (${process.what})` : ''}${process.partName ? `, in ${process.partName}${process.stageName ? ` › ${process.stageName}` : ''}` : ''}.${from ? ` It starts from ${from}.` : ''}

${rows.join('\n')}`;
  return { prompt, schema: STORY_SCHEMA, lines };
}

const plain = (text: unknown, size: number) => String(text ?? '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, size);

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
  return story.length ? { story, names } : undefined;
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
