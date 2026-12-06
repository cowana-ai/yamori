// Behaviours you kept (Keep it on something an agent decided on its own) wait here for
// Yamori's local agent: it finds where the behaviour lives in the code now, the step and
// stage of the map that hold it, and adds it to that stage's description in one plain
// sentence (watch/enrich.ts). Kept outside the repo, ~/.yamori/problems/<repo-id>-kept.json,
// so a behaviour kept where no local agent runs (the browser map) waits for one that does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import type { Problem } from './detect.ts';

export type KeptState =
  // Waiting for the local agent.
  | 'waiting'
  // Added to the stage's description.
  | 'added'
  // The description already said it.
  | 'already'
  // Not found in the code now, or not on the map.
  | 'unplaced'
  // The stage's note is pinned (yours), or it did not fit in one sentence.
  | 'skipped'
  // You took your Keep back after it was added (the description keeps the sentence).
  | 'undone';
export interface KeptItem {
  id: string;
  behaviour: string;
  // Where the decision was: a file and one changed line (as the diff had it).
  file?: string;
  line?: string;
  sessionId: string;
  agent: string;
  keptAt: number;
  state: KeptState;
  // The stage it went to (part, stage, and their names for the panel).
  where?: { part: string; stage: string; name: string };
  why?: string;
  ts?: number;
}

const inRepo = (file: string | undefined) => !!file && !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');

/** A kept decision as a backlog item: its behaviour and the line that shows it. */
export function keptItemOf(problem: Problem, keptAt: number): KeptItem {
  const diff = problem.evidence.find(
    (item) => item.type === 'diff' && inRepo(item.file) && item.lines?.some((line) => line.startsWith('+')),
  );
  const line = diff?.lines
    ?.filter((text) => text.startsWith('+'))
    .map((text) => text.slice(1))
    .find((text) => text.trim().length >= 4);
  // The model's plain sentence; else the agent's own words; else the sentence without what you asked.
  const behaviour = (problem.facts?.behaviour || problem.facts?.quote || problem.sentence)
    .replace(
      /\s*(?:You asked:? “[^”]*”\.?|You asked[^.]*\.|Your request didn’t say this\.|You didn’t ask for that\.)\s*$/,
      '',
    )
    .trim();
  return {
    id: problem.id,
    behaviour,
    ...(diff?.file ? { file: diff.file } : problem.file && inRepo(problem.file) ? { file: problem.file } : {}),
    ...(line ? { line } : {}),
    sessionId: problem.sessionId,
    agent: problem.agent,
    keptAt,
    state: 'waiting',
  };
}

export class KeptBacklog {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'problems', `${repoId(root)}-kept.json`);
  }
  all(): Record<string, KeptItem> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      return {};
    }
  }
  private save(items: Record<string, KeptItem>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(items, null, 2)}\n`);
  }
  get(id: string): KeptItem | undefined {
    return this.all()[id];
  }
  waiting(): KeptItem[] {
    return Object.values(this.all())
      .filter((item) => item.state === 'waiting')
      .sort((a, b) => a.keptAt - b.keptAt);
  }
  add(item: KeptItem): void {
    const items = this.all();
    if (items[item.id] && items[item.id]?.state !== 'undone') return;
    items[item.id] = item;
    this.save(items);
  }
  update(id: string, fields: Partial<KeptItem>): void {
    const items = this.all();
    const item = items[id];
    if (!item) return;
    items[id] = { ...item, ...fields };
    this.save(items);
  }
  /** Undo Keep: a waiting item leaves the backlog; an added one stays in the description. */
  takeBack(id: string): void {
    const items = this.all();
    const item = items[id];
    if (!item) return;
    if (item.state === 'waiting') delete items[id];
    else items[id] = { ...item, state: 'undone' };
    this.save(items);
  }
}

/** What the panel says about a kept behaviour, in one sentence. */
export function keptLine(item: KeptItem | undefined, localAgent: boolean): string {
  const where = item?.where?.name ?? 'its stage';
  switch (item?.state) {
    case 'added':
      return `Yamori’s local agent added it to the description of ${where}.`;
    case 'already':
      return `The description of ${where} already says this.`;
    case 'unplaced':
      return 'Yamori’s local agent couldn’t find this in the code on the map now, so no description changed.';
    case 'skipped':
      return item.why === 'pinned'
        ? `The description of ${where} is pinned (yours), so Yamori left it as it is.`
        : `Yamori’s local agent couldn’t add this to the description of ${where} in one sentence.`;
    case 'waiting':
      return localAgent
        ? 'Yamori’s local agent will add it to the map’s description.'
        : 'Waiting for Yamori’s local agent (VS Code, with the background watcher on) to add it to the map’s description.';
    default:
      return '';
  }
}
