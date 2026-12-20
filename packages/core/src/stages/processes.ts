// What a person uses a project for, as processes across its programs, named by a model; and
// for a search's path (flow.ts) a short account in plain words. Both come from what the code
// shows (the map's stages and the static wiring, wiring.ts): the model only names, picks and
// words. Every stop it gives must be a stage on the map and every file one the wiring found;
// anything else is dropped. No project's names are in the prompts.
//
// One cheap model call per shape of the project (its stages, the calls between them, where AI
// is asked, the files they share), and one per path a person opens; cached outside the repo
// (~/.yamori/processes/<repo-id>.json), so both map hosts read the same answers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import { stepSearch } from '../shared/text.ts';
import { type Flow, type FlowHop, mapContext, queryWords } from './flow.ts';
import type { Site, WireLink, Wiring } from './wiring.ts';

export type Stop = { part: string; stage: string };
export type Process = { id: string; name: string; story: string; words: string[]; stops: Stop[]; inputs: string[]; outputs: string[] };
export type Digest = { text: string; hash: string; stages: Map<string, Stop>; files: Map<string, string> };
type Ask = (prompt: string, schema: object) => Promise<string>;

const MAX_PROCESSES = 10;
const MAX_STAGES = 220;
const MAX_CALLS = 160;
const MAX_FILES = 80;
const one = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
// A path segment a run makes: a date and time, a date, or a long hash or id.
const GENERATED = /(?:^|\/)[^/]*(?:\d{8}[-_T]?\d{4,6}|\d{4}-\d{2}-\d{2}[-_T]\d{2}|[0-9a-f]{12,}|[0-9a-f]{8}-[0-9a-f]{4}-)[^/]*\//i;

/**
 * The project as the model reads it: its stages (S ids) with what they do and where they ask
 * AI, the calls from one part's stage into another's, and the project files more than one
 * stage reads or any stage writes (F ids). The same map gives the same text, and so the same hash.
 */
export function systemDigest(db: any, wiring?: Wiring): Digest {
  const map = mapContext(db, wiring);
  const stages = new Map<string, Stop>();
  const label = new Map<string, string>();
  const stageLines: string[] = [];
  for (const workflow of map.workflows) {
    for (const stage of map.stagesOf.get(workflow.id) || []) {
      if (stages.size >= MAX_STAGES) break;
      const id = `S${stages.size + 1}`;
      stages.set(id, { part: workflow.id, stage: stage.id });
      label.set(`${workflow.id}|${stage.id}`, id);
      const ai = map.aiFor(workflow.id, stage.id);
      const models = [...new Set(ai.flatMap(item => item.models.map(model => model.value)))].slice(0, 3);
      const tag = ai.length ? ` [asks AI${ai.some(item => item.output === 'image') ? ', makes pictures' : ''}${models.length ? `: ${models.join(', ')}` : ''}]` : '';
      stageLines.push(`${id} ${map.names.get(workflow.id)} · ${stage.name}${stage.gist ? `: ${clip(one(stage.gist, 400), 110)}` : ''}${tag}`);
    }
  }
  // A place in the code as an S id, or the part's name when it is in no stage (a config file).
  const where = (part: string, site: Site) => {
    const stage = map.stageOfSite(part, site);
    return (stage && label.get(`${part}|${stage}`)) || map.names.get(part) || part;
  };
  // Each call in plain words (what it asks the other part for, link-words.ts), the call's name after it.
  const verb: Record<string, string> = { tool: 'tool', route: 'request', command: 'command', topic: 'topic', file: 'file' };
  const calls = new Map<string, { from: string; to: string; kind: string; links: WireLink[] }>();
  for (const link of map.links) {
    const from = link.from.part as string;
    const to = link.to.part;
    if (!to || to === from) continue;
    const key = `${where(from, link.from)} → ${where(to, link.to)}`;
    const group = calls.get(`${key}|${link.kind}`) ?? calls.set(`${key}|${link.kind}`, { from, to, kind: link.kind, links: [] }).get(`${key}|${link.kind}`);
    group?.links.push(link);
  }
  const callLines = [...calls].slice(0, MAX_CALLS).map(([key, group]) => {
    const names = [...new Set(group.links.map(link => link.name))];
    const say = map.sayOf(group.links, group.from, group.to) || `${verb[group.kind] || group.kind} call`;
    return `${key.split('|')[0]}: ${say} (${verb[group.kind] || group.kind}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''})`;
  });
  // Files: the ones most stages use first.
  const files = new Map<string, string>();
  const fileLines = (wiring?.assets || [])
    // A file of one run (a dated or hashed folder) is an example of what runs make, not a
    // project file a process reads or makes.
    .filter(asset => asset.path && !GENERATED.test(asset.path))
    .map(asset => {
      const readers = [...new Set([...asset.readers, ...asset.users].filter(site => site.part).map(site => where(site.part as string, site)))];
      const writers = [...new Set(asset.writers.filter(site => site.part).map(site => where(site.part as string, site)))];
      return { path: asset.path as string, readers, writers, kind: asset.kind };
    })
    .filter(item => item.readers.length + item.writers.length >= 2 || item.writers.length)
    .sort((a, b) => b.readers.length + b.writers.length - (a.readers.length + a.writers.length) || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_FILES)
    .map((item, index) => {
      const id = `F${index + 1}`;
      files.set(id, item.path);
      return `${id} ${item.path} (${item.kind}):${item.readers.length ? ` read by ${item.readers.slice(0, 6).join(', ')}` : ''}${item.writers.length ? `${item.readers.length ? ';' : ''} written by ${item.writers.slice(0, 6).join(', ')}` : ''}`;
    });
  const text = `STAGES (each part's steps, in order):\n${stageLines.join('\n') || '(none)'}\n\nCALLS (found in the code: which stage starts a stage of another part):\n${callLines.join('\n') || '(none)'}\n\nFILES (project files stages read or write):\n${fileLines.join('\n') || '(none)'}`;
  return { text, hash: sha(text), stages, files };
}

export const PROCESSES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['processes'],
  properties: {
    processes: {
      type: 'array',
      maxItems: MAX_PROCESSES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'story', 'words', 'stops', 'inputs', 'outputs'],
        properties: {
          name: { type: 'string', maxLength: 80 },
          story: { type: 'string', maxLength: 400 },
          words: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 30 } },
          stops: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 8 } },
          inputs: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 8 } },
          outputs: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 8 } },
        },
      },
    },
  },
} as const;

/** The model's task: the main things a person does with the project, each as stops across parts. */
export function processesTask(digest: Digest): { prompt: string; schema: typeof PROCESSES_SCHEMA } {
  return {
    prompt: `This is a map of a software project made of several programs (parts). STAGES lists each part's stages, the steps of what it does, with S ids; a stage marked [asks AI] calls an AI model there. CALLS lists how a stage of one part starts work in another part (a tool call, a web request, a command it runs, a file it hands over), as found in the code. FILES lists project files the stages read or write, with F ids.

Name the processes a person uses this project for: between 4 and ${MAX_PROCESSES}, the main ones first. A process is what happens from where a person starts it to its result, usually across several parts.
- name: a few plain words starting with a verb, the way the person would say it. No code names.
- story: one or two sentences in plain words: what starts it, what each part does on the way, and where an AI model is asked and what for. No code names.
- words: 3 to 8 single words a person might type to find it, with everyday synonyms.
- stops: the stages it runs through, in order, as S ids. Go from one part to another only along CALLS, and keep the part in between when one part reaches another through a third. Each stage once; at least 2.
- inputs: F ids of files it reads that a person writes or tunes (guides, prompts, settings).
- outputs: F ids of files it makes.
Use only the ids listed. Leave out the project's own housekeeping (tests, builds, setup) unless the project is for that.

${digest.text}`,
    schema: PROCESSES_SCHEMA,
  };
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** The model's processes as read: named, with at least two stops on the map; unknown ids dropped. */
export function parseProcesses(raw: string, digest: Digest): Process[] {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const out: Process[] = [];
  for (const item of Array.isArray(value?.processes) ? value.processes : []) {
    const name = one(item?.name, 80);
    const seen = new Set<string>();
    const stops = (Array.isArray(item?.stops) ? item.stops : [])
      .map((id: unknown) => digest.stages.get(one(id, 8)))
      .filter((stop: Stop | undefined): stop is Stop => {
        if (!stop || seen.has(`${stop.part}|${stop.stage}`)) return false;
        seen.add(`${stop.part}|${stop.stage}`);
        return true;
      });
    if (!name || stops.length < 2) continue;
    const filesOf = (list: unknown) => [...new Set((Array.isArray(list) ? list : []).map((id: unknown) => digest.files.get(one(id, 8))).filter((file): file is string => !!file))];
    const id = `${slug(name) || 'process'}-${sha(name + JSON.stringify(stops)).slice(0, 6)}`;
    if (out.some(other => other.id === id)) continue;
    out.push({
      id,
      name,
      story: one(item?.story, 400),
      words: (Array.isArray(item?.words) ? item.words : []).map((word: unknown) => one(word, 30)).filter(Boolean).slice(0, 8),
      stops,
      inputs: filesOf(item?.inputs),
      outputs: filesOf(item?.outputs),
    });
    if (out.length >= MAX_PROCESSES) break;
  }
  return out;
}

/** Saved processes a search matches, best first: by name and search words, then story and files. */
export function matchProcesses(q: string, list: Process[], limit = 3): { process: Process; score: number }[] {
  const words = queryWords(q);
  const hits = stepSearch().rank(list, words, (item: Process) => [[item.name, 3], [item.words.join(' '), 3], [item.story, 1], [[...item.inputs, ...item.outputs].map(file => path.posix.basename(file)).join(' '), 1]], { limit: MAX_PROCESSES });
  // Matched by name or search words when any is; only by the story or files otherwise.
  const named = hits.filter((hit: any) => hit.weight >= 3);
  return (named.length ? named : hits).slice(0, limit).map((hit: any) => ({ process: hit.item as Process, score: hit.score * 10 + hit.exact * 3 + hit.weight }));
}

// The AI calls a path's account is about: all of them where it happens, at related stops and
// along a saved process; elsewhere only those whose words fit the search (as the panel shows).
export function aiShown(flow: Flow, hop: FlowHop) {
  if (flow.process || hop.role === 'here' || hop.role === 'related') return hop.ai;
  const search = stepSearch();
  return hop.ai.filter(item => flow.words.length && search.matches([item.step, item.symbol, item.note, ...item.prompts, ...item.models.map(model => `${model.key} ${model.value}`)].join(' '), flow.words));
}

const ROLE: Record<FlowHop['role'], string> = { start: 'starts it', 'on the way': 'on the way', here: 'where it happens', then: 'then', related: 'related: reads the same files' };
export const STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['story'],
  properties: { story: { type: 'string', maxLength: 900 } },
} as const;

/** The model's task: a short account of a search's path, stop by stop, citing stops by number. */
export function storyTask(flow: Flow): { prompt: string; schema: typeof STORY_SCHEMA } {
  const stops = flow.hops.map((hop, index) => {
    const lines = [`[${index + 1}] ${hop.partName}${hop.stageName ? ` · ${hop.stageName}` : ''} (${ROLE[hop.role]})`];
    if (hop.via) lines.push(`    reached by: ${flow.hops.find(item => item.part === hop.via?.from.part)?.partName || flow.hops[index - 1]?.partName || 'the stop before'} ${hop.via.say || hop.via.label}`);
    for (const item of aiShown(flow, hop).slice(0, 6)) {
      const models = item.models.map(model => `${model.value} (chosen by the setting ${model.key})`).join(', ');
      lines.push(`    asks AI: ${item.step}${item.note ? ` (${item.note})` : ''}; ${models ? `model ${models}${item.likely ? ', likely' : ''}` : 'model chosen at run time'}${item.output === 'image' ? '; gets a picture back' : ''}${item.prompts.length ? `; prompt in ${item.prompts.map(file => path.posix.basename(file)).join(', ')}` : ''}`);
    }
    if (hop.shares?.length) lines.push(`    shares: ${hop.shares.map(file => path.posix.basename(file)).join(', ')}`);
    if (hop.reads.length) lines.push(`    reads: ${hop.reads.slice(0, 6).map(file => path.posix.basename(file)).join(', ')}`);
    if (hop.writes.length) lines.push(`    writes: ${hop.writes.slice(0, 6).map(file => path.posix.basename(file)).join(', ')}`);
    return lines.join('\n');
  });
  return {
    prompt: `A person searched the map of a software project for “${clip(flow.q, 120)}”. Below is what the project's code shows happens for it, stop by stop across its programs: how each stop is reached, where an AI model is asked (the model, the setting that chooses it, the prompt it gets) and which files are read and written. It was found by reading the code, not by running it.

Write a short account for that person in 2 to 4 sentences of plain words: where it starts and how it gets there briefly, then most words on where it happens: what is done there, where an AI model is asked, which one and what for. Put the stop's number after the words about it, like [2]. Say only what the stops show; when a model is marked likely, say "likely". No function names, file paths or setting names; model names are fine.

STOPS:
${stops.join('\n')}`,
    schema: STORY_SCHEMA,
  };
}

/** The account as read: plain text, citing only stops that exist. Undefined if empty. */
export function parseStory(raw: string, flow: Flow): string | undefined {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const max = flow.hops.length;
  const text = one(value?.story, 900).replace(/\[(\d+(?:\s*[,–-]\s*\d+)*)\]/g, (_, list: string) => {
    const numbers: number[] = [];
    for (const piece of list.split(/\s*,\s*/)) {
      const [a, b] = piece.split(/\s*[–-]\s*/).map(Number) as [number, number | undefined];
      for (let n = a; n <= (b ?? a) && n - a < 12; n++) if (n >= 1 && n <= max && !numbers.includes(n)) numbers.push(n);
    }
    return numbers.map(n => `[${n}]`).join('');
  });
  return text.replace(/ {2,}/g, ' ').replace(/\s+([.,;])/g, '$1').trim() || undefined;
}

/** The answers, outside the repo: processes by the digest's hash, accounts by their task's hash. */
export class ProcessStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? homeDir();
    this.file = path.join(home, 'processes', `${repoId(root)}.json`);
  }
  private all(): { processes: Record<string, { at: number; list: Process[] }>; stories: Record<string, { at: number; text: string }> } {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { processes: data?.processes ?? {}, stories: data?.stories ?? {} };
    } catch {
      return { processes: {}, stories: {} };
    }
  }
  private save(data: ReturnType<ProcessStore['all']>) {
    // The newest few shapes of the project and the newest accounts.
    const newest = <T extends { at: number }>(record: Record<string, T>, keep: number) => Object.fromEntries(Object.entries(record).sort((a, b) => b[1].at - a[1].at).slice(0, keep));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify({ processes: newest(data.processes, 3), stories: newest(data.stories, 200) }, null, 2)}\n`);
  }
  processes(hash: string): Process[] | undefined {
    const found = this.all().processes[hash];
    return Array.isArray(found?.list) ? found.list : undefined;
  }
  setProcesses(hash: string, list: Process[]): void {
    const data = this.all();
    data.processes[hash] = { at: Date.now(), list };
    this.save(data);
  }
  story(key: string): string | undefined {
    const found = this.all().stories[key];
    return typeof found?.text === 'string' ? found.text : undefined;
  }
  setStory(key: string, text: string): void {
    const data = this.all();
    data.stories[key] = { at: Date.now(), text };
    this.save(data);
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

/**
 * The project's processes: cached for this shape of the project, else asked of the model
 * (`ask`: the map's own AI CLI, the cheap model) when given. Undefined when there is no answer
 * yet (no model, it failed or took too long); a list, maybe empty, once the model answered.
 */
export async function projectProcesses({ root, db, wiring, ask, home, timeoutMs = 180_000 }: { root: string; db: any; wiring?: Wiring; ask?: Ask; home?: string; timeoutMs?: number }): Promise<Process[] | undefined> {
  const digest = systemDigest(db, wiring);
  const store = new ProcessStore(root, home ? { home } : {});
  const cached = store.processes(digest.hash);
  if (cached || !ask || !digest.stages.size) return cached;
  const task = processesTask(digest);
  let list: Process[];
  try {
    list = parseProcesses(await withTimeout(ask(task.prompt, task.schema), timeoutMs), digest);
  } catch {
    return undefined;
  }
  store.setProcesses(digest.hash, list);
  return list;
}

/** A path's account: cached for the same stops, else asked of the model when given. */
export async function pathStory({ root, flow, ask, home, timeoutMs = 90_000 }: { root: string; flow: Flow; ask?: Ask; home?: string; timeoutMs?: number }): Promise<string | undefined> {
  if (flow.story) return flow.story;
  const task = storyTask(flow);
  const key = sha(task.prompt);
  const store = new ProcessStore(root, home ? { home } : {});
  const cached = store.story(key);
  if (cached || !ask) return cached;
  let text: string | undefined;
  try {
    text = parseStory(await withTimeout(ask(task.prompt, task.schema), timeoutMs), flow);
  } catch {
    return undefined;
  }
  if (text) store.setStory(key, text);
  return text;
}

/** The processes saved for this shape of the project (no model), with the shape's hash. */
export function savedProcesses(root: string, db: any, wiring?: Wiring, home?: string): { hash: string; list: Process[] | undefined } {
  const digest = systemDigest(db, wiring);
  return { hash: digest.hash, list: new ProcessStore(root, home ? { home } : {}).processes(digest.hash) };
}

/** A path's account if one was written before (no model). */
export function cachedStory(root: string, flow: Flow, home?: string): string | undefined {
  return flow.story ?? new ProcessStore(root, home ? { home } : {}).story(sha(storyTask(flow).prompt));
}
