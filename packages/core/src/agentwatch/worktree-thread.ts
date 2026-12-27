// A worktree's conversation, oldest first: what its agent was asked, what it answered, and the mail
// agents sent each other through Orca. Only words someone wrote: what the agent did (edits, commands,
// test runs) is in its session, one click away. All of it is read from what is already on record
// (the agent's log, Orca); no model writes any of it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import { isTransportPrompt, requestOf, taskOf } from '../project/transport.ts';
import { AGENT_NAMES } from './detect/view.ts';
import { PARSERS } from './normalize.ts';
import type { OrcaMail } from './orca.ts';
import { redact } from './redact.ts';
import type { AgentEvent, ParseContext } from './types.ts';

export interface ThreadMessage {
  id: string;
  at: number;
  // Who speaks: you, an agent (claude, codex, grok …) or a name as Orca gives it.
  from: string;
  fromName: string;
  toName?: string;
  worktree: string;
  kind: 'asked' | 'said' | 'mail';
  text: string;
}
export interface ThreadInput {
  worktree: { name: string; path: string };
  sessions: { id: string; agent: string; events: AgentEvent[] }[];
  mail?: OrcaMail[];
}

export const THREAD_LIMITS = { text: 4000 };
const NAMES: Record<string, string> = AGENT_NAMES as Record<string, string>;
const named = (agent: string) => NAMES[agent] ?? agent;
// As it was written, lines and lists too.
const clip = (text: unknown) => {
  const whole = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return whole.length > THREAD_LIMITS.text ? `${whole.slice(0, THREAD_LIMITS.text - 1).trimEnd()}…` : whole;
};

// What the agent's app put in someone's place (a background task ended, a check failed, a shell line
// and its output) is not something they said; a command they typed is, as they typed it.
const APP =
  /^\s*<(?:task-notification|ci-monitor-event|create-pr-command|bash-input|bash-stdout|bash-stderr|system-reminder|local-command-\w+)>/;
const typed = (whole = '') => {
  // What you pasted is what you said: only the app's marks around it go.
  const text = whole.replace(/^[ \t]*<\/?pasted_content\b[^>\n]*>[ \t]*\n?/gm, '');
  const command = /^\s*<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];
  if (command === undefined) return APP.test(text) ? '' : text;
  return `${command} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''}`;
};

/** One worktree's thread. */
export function worktreeThread({ worktree, sessions, mail = [] }: ThreadInput): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  // A message is known by what it says (and which one it is of several that say the same), so it
  // keeps its id as the thread grows, whenever and wherever it is read.
  const seen = new Map<string, number>();
  const add = (message: Omit<ThreadMessage, 'id' | 'worktree'>) => {
    if (!message.text) return;
    const mark = crypto
      .createHash('sha1')
      .update([message.kind, message.from, message.text].join('\0'))
      .digest('hex')
      .slice(0, 12);
    const nth = seen.get(mark) ?? 0;
    seen.set(mark, nth + 1);
    out.push({ ...message, worktree: worktree.name, id: `${worktree.name}:${mark}:${nth}` });
  };
  for (const { agent, events } of sessions)
    for (const event of events) {
      if (event.kind === 'claim')
        add({ at: event.ts, from: agent, fromName: named(agent), kind: 'said', text: clip(event.text) });
      else if (event.kind === 'prompt') {
        // A task another agent gave it through Orca, or something you typed.
        const task = taskOf(event.text);
        add({
          at: event.ts,
          ...(task === undefined ? { from: 'you', fromName: 'You' } : { from: 'agent', fromName: 'Another agent' }),
          toName: named(agent),
          kind: 'asked',
          text: clip(task ?? typed(event.text)),
        });
      }
    }
  for (const one of mail) {
    if (one.from.path !== worktree.path && one.to?.path !== worktree.path) continue;
    add({
      at: one.at,
      from: one.from.agent ?? one.from.name,
      fromName: one.from.agent ? named(one.from.agent) : one.from.name,
      ...(one.to ? { toName: one.to.agent ? named(one.to.agent) : one.to.name } : {}),
      kind: 'mail',
      text: clip([one.subject, one.text].filter(Boolean).join(': ')),
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** What was asked, whole. The store keeps the start of a long prompt, and a task given through Orca
 * starts with Orca's own instructions, so a cut one is read again from its line in the agent's log
 * (read once: `known`). With the log gone, what the store has. */
export async function wholeAsks(events: AgentEvent[], known: Map<string, string>): Promise<AgentEvent[]> {
  const cut = events.filter((event) => event.kind === 'prompt' && event.text?.endsWith('…') && !known.has(event.id));
  for (const file of new Set(cut.map((event) => event.logRef.file))) {
    const wanted = new Map(cut.filter((one) => one.logRef.file === file).map((one) => [one.logRef.line, one]));
    const parser = PARSERS[[...wanted.values()][0]?.agent as keyof typeof PARSERS];
    if (!parser) continue;
    const input = fs.createReadStream(file, 'utf8');
    const lines = readline.createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
    try {
      let at = 0;
      for await (const line of lines) {
        const event = wanted.get(++at);
        if (!event) continue;
        const ctx: ParseContext = { line: at - 1, total: 0, unknown: 0, invalid: 0, missing: 0 };
        for (const record of parser.parseLine(line, ctx)) {
          if (record.t !== 'prompt') continue;
          const text = isTransportPrompt(record.text) ? requestOf(record.text) : record.text;
          if (!text) continue;
          known.set(event.id, redact(text, { paths: [[os.homedir(), '~']] }).text);
          wanted.delete(at);
        }
        if (!wanted.size) break;
      }
    } catch {
      /* The log is gone: the start of it is what there is. */
    } finally {
      lines.close();
      input.destroy();
    }
    // Not found there: never looked for again.
    for (const event of wanted.values()) known.set(event.id, event.text as string);
  }
  return events.map((event) => (known.has(event.id) ? { ...event, text: known.get(event.id) as string } : event));
}
