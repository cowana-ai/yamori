// Problems you dismissed or sent to an agent: they never come back. Kept outside the repo at
// ~/.yamori/problems/<repo-id>.json, by problem id (detect.ts: the same facts, the same id).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { History } from '../history/capture.ts';
import { repoId } from '../history/capture.ts';
import type { Rule } from '../rules/block.ts';
import type { Assumption } from './assumptions.ts';
import type { Claim } from './claims.ts';
import { type Problem, type ProblemInput, problemsOf } from './detect.ts';

// A send: where it went, when, and what for the suggested rule (the message you sent, the
// correction it was, the rule's words and who worded them: the model or your own sentence).
export interface Sent {
  ts: number;
  to: string;
  message?: string;
  key?: string;
  sessionId?: string;
  agent?: string;
  rule?: string;
  ruleBy?: 'model' | 'you';
}
interface Remembered {
  dismissed: Record<string, number>;
  sent: Record<string, Sent>;
  // Suggested rules you dismissed (by their words): not shown again.
  suggestions: Record<string, number>;
  // Decisions you agree with (Keep it): they stay, and are not raised again.
  kept: Record<string, number>;
}

export class ProblemMemory {
  private readonly file: string;
  private readonly now: () => number;
  constructor(root: string, options: { home?: string; now?: () => number } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'problems', `${repoId(root)}.json`);
    this.now = options.now ?? Date.now;
  }
  private read(): Remembered {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return {
        dismissed: data.dismissed ?? {},
        sent: data.sent ?? {},
        suggestions: data.suggestions ?? {},
        kept: data.kept ?? {},
      };
    } catch {
      return { dismissed: {}, sent: {}, suggestions: {}, kept: {} };
    }
  }
  private write(data: Remembered): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }
  /** Dismissed or sent: not shown again. */
  gone = (id: string): boolean => {
    const data = this.read();
    return id in data.dismissed || id in data.sent || id in data.kept;
  };
  /** When you kept a decision (you agree with it), if you did. */
  keptAt = (id: string): number | undefined => this.read().kept[id];
  keep(id: string): void {
    const data = this.read();
    data.kept[id] = this.now();
    this.write(data);
  }
  unkeep(id: string): void {
    const data = this.read();
    delete data.kept[id];
    this.write(data);
  }
  dismissed = (id: string): boolean => id in this.read().dismissed;
  dismiss(id: string): void {
    const data = this.read();
    data.dismissed[id] = this.now();
    this.write(data);
  }
  /** Sent to an agent (`to`: where it went: the live session, a resumed one, a worktree). */
  sent(id: string, to: string, extra: Omit<Sent, 'ts' | 'to'> = {}): void {
    const data = this.read();
    data.sent[id] = { ts: this.now(), to, ...extra };
    this.write(data);
  }
  sentTo(id: string): Sent | undefined {
    return this.read().sent[id];
  }
  /** Every send, for a correction that shows up again in a later session. */
  allSent(): Record<string, Sent> {
    return this.read().sent;
  }
  /** The suggested rule's words for a send (the model's, else your own sentence). */
  setRule(id: string, rule: string, by: 'model' | 'you'): void {
    const data = this.read();
    const sent = data.sent[id];
    if (!sent) return;
    sent.rule = rule;
    sent.ruleBy = by;
    this.write(data);
  }
  dismissSuggestion(words: string): void {
    const data = this.read();
    data.suggestions[words.trim().toLowerCase()] = this.now();
    this.write(data);
  }
  suggestionDismissed(words: string): boolean {
    return words.trim().toLowerCase() in this.read().suggestions;
  }
}

/**
 * One session's problems with the diff Yamori history holds for it (its first snapshot to its
 * last), the repo's rules and what you dismissed or sent. Without snapshots: the log's edits.
 */
export async function sessionProblems(input: {
  sessionId: string;
  agent: string;
  events: ProblemInput['events'];
  history?: Pick<History, 'chain' | 'changes'>;
  rules?: Rule[];
  parts?: ProblemInput['parts'];
  plan?: string;
  claims?: Claim[];
  assumptions?: Assumption[];
  partial?: boolean;
  memory?: Pick<ProblemMemory, 'gone'>;
}): Promise<Problem[]> {
  let diff: ProblemInput['diff'];
  const chain = input.history ? await input.history.chain(input.agent, input.sessionId).catch(() => []) : [];
  const first = chain[0],
    last = chain.at(-1);
  if (input.history && first && last && first.commit !== last.commit)
    diff = await input.history.changes(first.commit, last.commit).catch(() => undefined);
  return problemsOf({
    sessionId: input.sessionId,
    events: input.events,
    ...(diff ? { diff } : {}),
    ...(input.rules ? { rules: input.rules } : {}),
    ...(input.parts ? { parts: input.parts } : {}),
    ...(input.plan ? { plan: input.plan } : {}),
    ...(input.claims ? { claims: input.claims } : {}),
    ...(input.assumptions ? { assumptions: input.assumptions } : {}),
    ...(input.partial ? { partial: true } : {}),
    ...(input.memory ? { gone: input.memory.gone } : {}),
  });
}
