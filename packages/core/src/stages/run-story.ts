// How one AI call runs, told in a few sentences by the map's cheap model (the user's AI CLI), from the
// run found in the code (ai-run.ts): its steps numbered in the order they run, what each does in the
// map's words, what each hands the call, and the call itself with its model and what it is told. Each
// sentence lists the steps it comes from, so the card can show them on the map. Asked when a call's card
// opens, only in a trusted folder; kept outside the repo by the text of the task, so the same run is
// never asked about twice. A sentence that points at no step of the run is dropped. Nothing here names
// a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import type { AiRun, RunStop } from './ai-run.ts';
import { FRIENDLY } from './friendly.ts';

export type RunSentence = { text: string; steps: number[] };
// The call, as the line of the run that is it says it.
export type RunCall = { does?: string; models: string[]; output: string; json?: boolean; told: string[]; pasted: string[] };
type Ask = (prompt: string, schema: object) => Promise<string>;

export const RUN_STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['story'],
  properties: {
    story: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'steps'],
        properties: { text: { type: 'string', maxLength: 300 }, steps: { type: 'array', maxItems: 10, items: { type: 'integer' } } },
      },
    },
  },
} as const;

const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const short = (value: string) => value.split('/').at(-1) || value;
const words = (name: string) => name.replace(/[_-]+/g, ' ').trim();
const ROLE: Record<RunStop['role'], string> = {
  start: 'starts it',
  way: 'leads to it',
  before: 'runs just before the call',
  call: 'THE AI CALL',
  after: 'runs after it',
  next: 'takes its answer',
};

/** The model's task: the run's steps, numbered in the order they run. */
export function runStoryTask(run: AiRun, call: RunCall): { prompt: string; schema: typeof RUN_STORY_SCHEMA } {
  const lines = run.stops.map((stop, index) => {
    const where = `${stop.partName} › ${stop.stageName}`;
    const role = stop.entry ? `starts it, from the ${stop.entry.kind} "${stop.entry.name}"` : ROLE[stop.role];
    const facts = [
      stop.role === 'call' ? call.does || stop.what || 'asks an AI model' : stop.what || '(no words)',
      stop.gives?.length ? `hands the call its ${stop.gives.map(words).join(', ')}` : '',
      stop.takes ? `takes the call's answer as its ${words(stop.takes)}` : '',
      stop.ai && stop.role !== 'call' ? 'asks an AI model too' : '',
    ].filter(Boolean);
    if (stop.role === 'call') {
      const model = call.models.length ? call.models.map(short).join(' or ') : 'an AI model (which one depends on the setup)';
      facts.push(`asks ${model} for ${call.output === 'image' ? 'a picture' : call.json ? 'JSON' : 'text'}`);
      if (call.told.length) facts.push(`its instructions: ${call.told.map(short).join(', ')}`);
      if (call.pasted.length) facts.push(`files pasted into its message: ${call.pasted.map(short).join(', ')}`);
    }
    return `[${index + 1}] ${role} · ${where}: ${facts.join('; ')}`;
  });
  const also = run.also?.length ? `\nIt is also started by ${run.also.map(one => `the ${one.kind} "${one.name}"`).join(', ')}.` : '';
  const prompt = `You read how one AI call runs in a program, found in its code: its steps in the order they run, numbered. Each line says how the step relates to the call, where it is in the program (part › stage), and what it does.

Tell a person who does not read code how this AI call runs, from what starts it to what happens after it, in 3 to 5 short sentences:
- what starts it, and the steps that lead to it;
- what is prepared for it, and what it is given;
- what the AI is asked to do, and what it answers with;
- what runs alongside or after it, and what becomes of its answer.
${FRIENDLY}

Never write function, variable or file names. Each sentence lists the step numbers it comes from.

Reply with JSON only: {"story": [{"text": "...", "steps": [1, 2]}]}
${also}
${lines.join('\n')}`;
  return { prompt, schema: RUN_STORY_SCHEMA };
}

// Plain text: no Markdown, and a name the model let through read as words (heard_so_far: heard so far).
const plain = (text: unknown) =>
  String(text ?? '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, name => name.replace(/_/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);

/** The model's answer, keeping sentences that point at steps of the run. */
export function parseRunStory(raw: string, count: number): RunSentence[] | undefined {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const story: RunSentence[] = [];
  for (const item of Array.isArray(value?.story) ? value.story : []) {
    const text = plain(item?.text);
    const steps = [...new Set((Array.isArray(item?.steps) ? item.steps : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= count))]
      .sort((a, b) => (a as number) - (b as number))
      .slice(0, 10) as number[];
    if (!text || !steps.length) continue;
    story.push({ text, steps });
    if (story.length === 5) break;
  }
  return story.length >= 2 ? story : undefined;
}

/** The accounts, outside the repo, by the hash of their task. */
class RunStoryStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    this.file = path.join(options.home ?? homeDir(), 'run-stories', `${repoId(root)}.json`);
  }
  private all(): Record<string, { at: number; story: RunSentence[] }> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))?.stories ?? {};
    } catch {
      return {};
    }
  }
  get(key: string): RunSentence[] | undefined {
    const found = this.all()[key]?.story;
    return Array.isArray(found) && found.length ? found : undefined;
  }
  set(key: string, story: RunSentence[]): void {
    const all = this.all();
    all[key] = { at: Date.now(), story };
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 300));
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

// Too little to tell: a call with one step around it says it already.
const worth = (run: AiRun) => run.stops.length >= 3;

/** An account written before for this run (no model). */
export function cachedRunStory(root: string, run: AiRun, call: RunCall, home?: string): RunSentence[] | undefined {
  if (!worth(run)) return undefined;
  return new RunStoryStore(root, home ? { home } : {}).get(sha(runStoryTask(run, call).prompt));
}

/** The account: cached for the same run, else asked of the model when given. Kept only when the model
 * answered with sentences that point at the run's steps. */
export async function runStory({ root, run, call, ask, home, timeoutMs = 90_000 }: { root: string; run: AiRun; call: RunCall; ask?: Ask; home?: string; timeoutMs?: number }): Promise<RunSentence[] | undefined> {
  if (!worth(run)) return undefined;
  const task = runStoryTask(run, call);
  const key = sha(task.prompt);
  const store = new RunStoryStore(root, home ? { home } : {});
  const cached = store.get(key);
  if (cached || !ask) return cached;
  let story: RunSentence[] | undefined;
  try {
    story = parseRunStory(await withTimeout(ask(task.prompt, task.schema), timeoutMs), run.stops.length);
  } catch {
    return undefined;
  }
  if (story) store.set(key, story);
  return story;
}
