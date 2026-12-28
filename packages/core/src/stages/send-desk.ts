// What the person sends from the map to an agent they chose in Orca (agentwatch/orca-agents.ts): what
// Yamori says of two features that meet or clash, or a question about one of them. Only a press sends:
// nothing here does by itself (what is told to the manager of two jobs without one is clash-desk.ts). The
// words are the person's: the page fills them in and they can change them. Where to look is added here,
// from what the check found, since an agent has to find the code and the page never names a file. The same
// words go to one agent once, however often it is pressed. When it is not known whether they arrived, the
// same send is asked after again, which never sends twice.
//
// What the person types in a feature's Chat tab is a message of theirs like any other in that chat: it goes
// exactly as typed, with nothing added, and only to a chat open in that feature's folder. The same short
// answer ("yes") can be meant twice, so there the page says which message it is.
import crypto from 'node:crypto';
import type { OpenAgent } from '../agentwatch/orca-agents.ts';
import type { Sent } from '../agentwatch/orca-manager.ts';
import { POKE } from '../project/transport.ts';
import { cannotJoin, plain, type SeenClash } from './clash-desk.ts';

export interface About {
  // The features it is about, the one it was sent from first, and where each is.
  features: { name: string; path: string }[];
  // The steps of a meeting, by whose they are, and what git cannot join.
  steps?: { name: string; file: string; symbol: string }[];
  clash?: SeenClash;
}
// on: the feature it sits in, of those it is about.
export type Choice = Pick<OpenAgent, 'id' | 'agent' | 'state' | 'place' | 'title' | 'chat'> & { on?: string };
export type Choices = { status: 'read'; agents: Choice[] } | { status: 'none' | 'untrusted' };
// unsure: not known whether it arrived (again: asking again never sends it twice). gone: that agent is not
// open any more. failed: refused, so nothing was sent, for certain.
export type Outcome = { status: 'sent' | 'unsure' | 'gone' | 'failed' | 'untrusted' | 'empty' | 'long'; again?: true };

const AGENTS = 40;
const STEPS = 12;
export const NOTE = 4000;
// An answer in the chat is never cut: a longer one is refused.
export const REPLY = 20_000;
const same = (one: string, other: string) => one.replace(/[\\/]+$/, '') === other.replace(/[\\/]+$/, '');

/** What the agent gets: the person's words, then where to look. That may name files. */
export function messageOf(about: About, note: string): string {
  const steps = [...new Set((about.steps ?? []).map((step) => `- ${step.symbol} in ${step.file} (${step.name})`))];
  return [
    `${POKE}. They chose to send you this from there:`,
    note.trim().slice(0, NOTE),
    about.features.map(({ name, path }) => `${name} is in ${path}`).join('\n'),
    steps.length ? `Where the two meet in the code:\n${steps.slice(0, STEPS).join('\n')}` : '',
    about.clash ? `What git cannot join by itself:\n${cannotJoin(about.clash)}` : '',
    'Answer the person in this chat, in ordinary words: they do not read code.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export class SendDesk {
  private readonly host: {
    agents: () => Promise<OpenAgent[] | undefined>;
    tell: (id: string, text: string, again?: string) => Promise<Sent>;
    trusted: () => boolean;
  };
  // What was sent, by agent and words.
  private readonly told = new Map<string, { sent: boolean; request?: string }>();
  private readonly sending = new Map<string, Promise<Outcome>>();
  constructor(host: SendDesk['host']) {
    this.host = host;
  }
  /** Whom it can be sent to: who sits in one of the features first, then the latest. */
  async list({ features }: About): Promise<Choices> {
    if (!this.host.trusted()) return { status: 'untrusted' };
    const open = await this.host.agents();
    if (!open) return { status: 'none' };
    const agents = open.map(({ id, agent, state, place, title, path, chat }): Choice => {
      const on = features.find((one) => same(one.path, path))?.name;
      return {
        ...{ id, agent, state, place, chat },
        ...(title ? { title: plain(title, 90) } : {}),
        ...(on ? { on } : {}),
      };
    });
    const rank = (one: Choice) => (one.chat ? 0 : 2) + (one.on ? 0 : 1);
    return { status: 'read', agents: agents.sort((a, b) => rank(a) - rank(b)).slice(0, AGENTS) };
  }
  /** `reply`: which message this is of those typed in the feature's chat, sent as it is. */
  async send(about: About, note: string, agent: string, reply?: string): Promise<Outcome> {
    if (!note.trim()) return { status: 'empty' };
    if (reply !== undefined && note.length > REPLY) return { status: 'long' };
    const text = reply === undefined ? messageOf(about, note) : note;
    const key = `${agent} ${reply ?? ''} ${crypto.createHash('sha1').update(text).digest('hex')}`;
    // Pressed twice, or on two pages: one send.
    let run = this.sending.get(key);
    if (!run) {
      run = this.once(key, text, agent, reply === undefined ? undefined : about.features).finally(() => this.sending.delete(key));
      this.sending.set(key, run);
    }
    return run;
  }
  private async once(key: string, text: string, agent: string, among?: About['features']): Promise<Outcome> {
    if (!this.host.trusted()) return { status: 'untrusted' };
    const before = this.told.get(key);
    if (before?.sent) return { status: 'sent' };
    // Only to a chat that is open now.
    const open = (await this.host.agents())?.find((one) => one.id === agent && one.chat);
    if (!open || (among && !among.some((one) => same(one.path, open.path)))) return { status: 'gone' };
    const sent = await this.host.tell(agent, text, before?.request);
    if (sent.told) {
      this.told.set(key, { sent: true });
      return { status: 'sent' };
    }
    if (sent.told !== false || !sent.lost) return { status: 'failed' };
    this.told.set(key, { sent: false, ...(sent.unsure ? { request: sent.unsure } : {}) });
    return { status: 'unsure', ...(sent.unsure ? { again: true as const } : {}) };
  }
}
