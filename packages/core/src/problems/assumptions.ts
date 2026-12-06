// Requirements an agent decided on its own: behaviour the request did not specify, that the
// agent assumed or chose (who can do what, prices, limits, defaults, timings, what users
// see). Not which files it touched: a request rarely names files.
//
// The model ONLY lists them: one plain sentence on what the product now does differently,
// what the request said about it, one changed line copied from the diff, and the agent's own
// words when it said so. Code keeps an item only when its line is in the diff and its quote in
// the agent's messages (detect.ts). With no model, the code readings stand alone: the agent's
// own "I'll assume …", and a setting it changed that nobody asked for.
//
// One model call per finished session, cached outside the repo by session and snapshot
// (~/.yamori/problems/<repo-id>-assumed.json): asked once, read many times.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';

export interface Assumption {
  // What the product now does differently, in plain words.
  behaviour: string;
  // What the request said about it ("You asked for Pro and Team."), or empty.
  asked: string;
  // One changed line that shows it, as in the diff (without + or -).
  line: string;
  // The agent's own words about the decision, or empty.
  quote: string;
}

export const ASSUMPTIONS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['assumptions'],
  properties: {
    assumptions: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['behaviour', 'asked', 'line', 'quote'],
        properties: {
          behaviour: { type: 'string', maxLength: 220 },
          asked: { type: 'string', maxLength: 160 },
          line: { type: 'string', maxLength: 300 },
          quote: { type: 'string', maxLength: 300 },
        },
      },
    },
  },
} as const;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The model's task: list what the agent decided on its own, nothing else. */
export function assumptionsTask(input: {
  requests: string[];
  said: string[];
  changes: { file: string; added: string[]; removed: string[] }[];
}): { prompt: string; schema: typeof ASSUMPTIONS_SCHEMA } {
  let budget = 6000;
  const changes: string[] = [];
  for (const change of input.changes) {
    if (budget <= 0) break;
    const lines = [
      `FILE ${change.file}`,
      ...change.removed.slice(0, 40).map((line) => `- ${line}`),
      ...change.added.slice(0, 40).map((line) => `+ ${line}`),
    ].join('\n');
    changes.push(clip(lines, budget));
    budget -= lines.length;
  }
  return {
    prompt: `A coding agent worked on a developer's request. ONLY list the behaviour it decided on its own: requirements the request did not specify, that the agent assumed or chose, which change what the product does (who can do what, prices, limits, defaults, timings, what users see, what happens on errors).
Do not list what the request asked for. Do not list refactors, renames, moved code, formatting, comments, logging or tests, or anything that does not change behaviour. Do not judge whether a decision is good.
For each item:
- behaviour: one plain sentence on what the product now does differently, for someone who does not read code. No file names, function names or code.
- asked: what the request said on this, as "You asked for …" in a few words; empty when it said nothing about it.
- line: one changed line from THE CHANGES that shows it, copied exactly, without the leading + or -.
- quote: the agent's own words about this decision, copied exactly from WHAT THE AGENT SAID; empty when it said nothing about it.
At most 4 items. An empty list is the right answer when it decided nothing on its own.

THE REQUEST:
${clip(input.requests.join('\n---\n'), 2000)}

WHAT THE AGENT SAID:
${clip(input.said.join('\n---\n'), 2500)}

THE CHANGES:
${changes.join('\n\n')}`,
    schema: ASSUMPTIONS_SCHEMA,
  };
}

const one = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
/** The model's answer as assumptions: items without a behaviour or a line are dropped. */
export function parseAssumptions(raw: string): Assumption[] {
  try {
    const value = JSON.parse(raw);
    return (Array.isArray(value?.assumptions) ? value.assumptions : [])
      .map((item: Record<string, unknown>) => {
        const behaviour = one(item?.behaviour, 220);
        const asked = one(item?.asked, 160);
        return {
          behaviour: behaviour && !/[.!?]$/.test(behaviour) ? `${behaviour}.` : behaviour,
          asked: asked && !/[.!?]$/.test(asked) ? `${asked}.` : asked,
          line: one(item?.line, 300).replace(/^[+-]\s?/, ''),
          quote: one(item?.quote, 300),
        };
      })
      .filter((item: Assumption) => item.behaviour && item.line)
      .slice(0, 4);
  } catch {
    return [];
  }
}

/** What the model listed per session (by session and its last snapshot), outside the repo. */
export class AssumptionStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'problems', `${repoId(root)}-assumed.json`);
  }
  private all(): Record<string, Assumption[]> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      return {};
    }
  }
  get(key: string): Assumption[] | undefined {
    return this.all()[key];
  }
  set(key: string, items: Assumption[]): void {
    const data = this.all();
    data[key] = items;
    // The newest 200 sessions are kept.
    const keys = Object.keys(data);
    for (const old of keys.slice(0, Math.max(0, keys.length - 200))) delete data[old];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }
}
