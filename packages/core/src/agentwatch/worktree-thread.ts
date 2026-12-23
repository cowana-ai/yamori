// A worktree's work as a thread of messages, oldest first: what its agent was asked,
// what it said, what it did (edits by place on the map, test runs, a step of its own plan done),
// and the mail agents sent each other through Orca. All of it is read from what is already on
// record (the agent's log, Orca); no model writes any of it, and each message says where it comes
// from by its kind.
import crypto from 'node:crypto';
import { AGENT_NAMES } from './detect/view.ts';
import type { OrcaMail } from './orca.ts';
import type { PlanStep } from './session-plan.ts';
import type { AgentEvent } from './types.ts';

export interface ThreadMessage {
  id: string;
  at: number;
  // Who speaks: you, an agent (claude, codex, grok …) or a name as Orca gives it.
  from: string;
  fromName: string;
  toName?: string;
  worktree: string;
  // asked, said, mail: words someone wrote. did, tests, failed, step: what happened.
  kind: 'asked' | 'said' | 'mail' | 'did' | 'tests' | 'failed' | 'step';
  text: string;
  note?: string;
  tone?: 'bad' | 'ok';
}
export interface ThreadInput {
  worktree: { name: string; path: string };
  sessions: { id: string; agent: string; events: AgentEvent[] }[];
  steps?: PlanStep[];
  mail?: OrcaMail[];
  // Where a file is on the map, in words ("Shop › Work out the price").
  placeOf: (file: string) => string | undefined;
}

export const THREAD_LIMITS = { text: 500, note: 140, events: 600, places: 3 };
const NAMES: Record<string, string> = AGENT_NAMES as Record<string, string>;
const named = (agent: string) => NAMES[agent] ?? agent;
const clip = (text: unknown, max: number) => {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const some = (list: string[], max: number) =>
  `${list.slice(0, max).join(', ')}${list.length > max ? ` +${list.length - max} more` : ''}`;

/** One worktree's thread. */
export function worktreeThread({ worktree, sessions, steps = [], mail = [], placeOf }: ThreadInput): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  // A message is known by what it says (and which one it is of several that say the same), so it
  // keeps its id as the thread grows, whenever and wherever it is read.
  const seen = new Map<string, number>();
  const add = (message: Omit<ThreadMessage, 'id' | 'worktree' | 'fromName'> & { fromName?: string }) => {
    const mark = crypto
      .createHash('sha1')
      .update([message.kind, message.from, message.text, message.note ?? ''].join('\0'))
      .digest('hex')
      .slice(0, 12);
    const nth = seen.get(mark) ?? 0;
    seen.set(mark, nth + 1);
    out.push({
      ...message,
      fromName: message.fromName ?? (message.from === 'you' ? 'You' : named(message.from)),
      worktree: worktree.name,
      id: `${worktree.name}:${mark}:${nth}`,
    });
  };
  const worker = sessions[0]?.agent;
  for (const session of sessions) {
    const who = session.agent;
    const events = session.events.slice(-THREAD_LIMITS.events);
    for (let index = 0; index < events.length; index++) {
      const event = events[index] as AgentEvent;
      if (event.kind === 'prompt' && event.text) {
        add({
          at: event.ts,
          from: 'you',
          toName: named(who),
          kind: 'asked',
          text: clip(event.text, THREAD_LIMITS.text),
        });
      } else if (event.kind === 'claim' && event.text)
        add({ at: event.ts, from: who, kind: 'said', text: clip(event.text, THREAD_LIMITS.text) });
      else if (event.kind === 'edit') {
        // Edits in a row are one line: where on the map, else which files.
        const files: string[] = [];
        let last = event;
        for (; index < events.length && (events[index] as AgentEvent).kind === 'edit'; index++) {
          last = events[index] as AgentEvent;
          const file = last.file ?? last.outside;
          if (file && !files.includes(file)) files.push(file);
        }
        index--;
        const places = [...new Set(files.map((file) => placeOf(file)).filter((place): place is string => !!place))];
        const loose = files.filter((file) => !placeOf(file)).map((file) => file.split('/').pop() as string);
        if (files.length)
          add({
            at: last.ts,
            from: who,
            kind: 'did',
            text: `Changed ${some([...places, ...loose], THREAD_LIMITS.places)}`,
          });
      } else if (event.kind === 'run' && event.exit !== undefined && event.isTest)
        add({
          at: event.ts,
          from: who,
          kind: 'tests',
          text: event.exit === 0 ? 'Ran the tests: they passed' : `Ran the tests: they failed (exit ${event.exit})`,
          note: clip(event.cmd, THREAD_LIMITS.note),
          tone: event.exit === 0 ? 'ok' : 'bad',
        });
      else if (event.kind === 'run' && event.exit !== undefined && event.exit !== 0)
        add({
          at: event.ts,
          from: who,
          kind: 'failed',
          text: `Had a command fail (exit ${event.exit})`,
          note: clip(event.cmd, THREAD_LIMITS.note),
          tone: 'bad',
        });
    }
  }
  if (worker)
    for (const step of steps)
      if (step.status === 'done' && step.at)
        add({ at: step.at, from: worker, kind: 'step', text: `Finished: ${step.text}`, tone: 'ok' });
  for (const one of mail) {
    if (one.from.path !== worktree.path && one.to?.path !== worktree.path) continue;
    add({
      at: one.at,
      from: one.from.agent ?? one.from.name,
      fromName: one.from.agent ? named(one.from.agent) : one.from.name,
      ...(one.to ? { toName: one.to.agent ? named(one.to.agent) : one.to.name } : {}),
      kind: 'mail',
      text: clip([one.subject, one.text].filter(Boolean).join(': '), THREAD_LIMITS.text),
      ...(one.type
        ? {
            note:
              { question: 'a question', dispatch: 'a task', merge_ready: 'ready to merge', handoff: 'a hand-off' }[
                one.type
              ] ?? one.type,
          }
        : {}),
    });
  }
  return out.sort((a, b) => a.at - b.at);
}
