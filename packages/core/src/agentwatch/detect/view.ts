// What the sentences see of one session: its events in order, and a few shared readings
// of them (which file is a test, which runs passed). Pure: no fs, no model.
import crypto from 'node:crypto';
import project from '../../project/graph.cjs';
import { countsOf } from '../parsers/commands.ts';
import type { Agent, AgentEvent } from '../types.ts';

export interface SessionView {
  sessionId: string;
  agent: Agent;
  events: AgentEvent[];
  // Some records could not be read: sentences that rely on something being absent (no
  // test run, no later change) stay quiet, since the gap could hold it.
  partial: boolean;
  isTest: (file: string) => boolean;
}

export function sessionView(
  sessionId: string,
  events: AgentEvent[],
  {
    partial = false,
    isTest = (file: string) => project.isTest(file) as boolean,
  }: Partial<Pick<SessionView, 'partial' | 'isTest'>> = {},
): SessionView {
  // An edit a shell command made (`by`) happened during that command: it goes just before
  // the run, so a test run in the same command counts as after it.
  const runs = new Map(events.filter((event) => event.kind === 'run').map((event) => [event.id, event]));
  const key = (event: AgentEvent): [number, number] => {
    const run = event.by ? runs.get(event.by) : undefined;
    return run ? [run.ts, run.seq - 0.5] : [event.ts, event.seq];
  };
  const ordered = [...events].sort((a, b) => {
    const [at, as] = key(a);
    const [bt, bs] = key(b);
    return at - bt || as - bs || a.id.localeCompare(b.id);
  });
  return { sessionId, agent: ordered[0]?.agent ?? 'claude', events: ordered, partial, isTest };
}

export const AGENT_NAMES: Record<Agent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
};

// Code and settings (not docs): a claim of "done" after a README edit is not about code.
const CODE =
  /\.(?:py|pyi|js|jsx|mjs|cjs|ts|tsx|mts|cts|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|swift|scala|vue|svelte|sh)$/i;
const CONFIG = /(?:\.(?:json|ya?ml|toml|ini|cfg|conf|properties|env)|(?:^|\/)\.env(?:\.\w+)?)$/i;
export const isCode = (file: string | undefined) => !!file && CODE.test(file);
export const isConfig = (file: string | undefined) => !!file && CONFIG.test(file);

/** Whether a finished test run passed: exit 0 and no failure in its output. Pending is neither. */
export function runPassed(run: AgentEvent): boolean | undefined {
  if (run.exit === undefined) return undefined;
  if (run.exit !== 0) return false;
  const counts = countsOf(run);
  return !(counts.failMarker || (counts.failed ?? 0) > 0);
}

export const before = (view: SessionView, event: AgentEvent) => view.events.slice(0, view.events.indexOf(event));
/** The last event before this one that is what is looked for. */
export function lastBefore(view: SessionView, event: AgentEvent, wanted: (event: AgentEvent) => boolean) {
  for (let at = view.events.indexOf(event) - 1; at >= 0; at--) {
    const one = view.events[at] as AgentEvent;
    if (wanted(one)) return one;
  }
  return undefined;
}
export const after = (view: SessionView, event: AgentEvent) => view.events.slice(view.events.indexOf(event) + 1);

/** A sentence's id: the same kind over the same log lines always gives the same id. */
export function sentenceId(kind: string, sessionId: string, eventIds: string[]): string {
  return crypto
    .createHash('sha256')
    .update([kind, sessionId, ...[...eventIds].sort()].join('\n'))
    .digest('hex')
    .slice(0, 20);
}

export const baseName = (file: string) => file.split('/').pop() ?? file;
export const quote = (text: string | undefined, max = 160) => {
  const line = (text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// The words of a name or path: `SESSION_TTL_DAYS`, `sessionTtlDays`, `src/auth/session.ts`.
export function words(text: string): string[] {
  return text
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}
