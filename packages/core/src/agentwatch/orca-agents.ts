// The agents open in Orca on this computer, for the person to choose one to send something to: each with
// its place, what it is on and how it stands. Read when the person asks for them, never on a timer.
//
// Only an agent in a chat can be written to (`orca agent send`): one in a terminal is listed, and said to be
// out of reach, since no terminal is typed into. Nothing here starts Orca or an agent.
import { orcaCall, type Run, stateOf } from './orca.ts';
import { redact } from './redact.ts';

export interface OpenAgent {
  // Its Orca session.
  id: string;
  // claude, codex, grok … as Orca names it.
  agent: string;
  // working, waiting (for the person), done, or what Orca says.
  state: string;
  // The folder it sits in, and what Orca calls that.
  path: string;
  place: string;
  // What its chat is about.
  title?: string;
  // When it last did something (ms).
  at: number;
  // In a chat: it can be written to.
  chat: boolean;
}

const TITLE = 90;
const words = (value: unknown, most: number) =>
  redact(String(value ?? ''))
    .text.replace(/\s+/g, ' ')
    .trim()
    .slice(0, most);

/** The open agents, the latest first; undefined when Orca is not there to ask. */
export async function openAgents(options: { bin?: string; run?: Run } = {}): Promise<OpenAgent[] | undefined> {
  const call = orcaCall(options);
  // Asked first, so that nothing here ever starts Orca.
  const status = (await call(['status', '--json'])).result;
  if (!status?.app?.running || status?.runtime?.reachable === false) return undefined;
  const listed = (await call(['agent', 'list', '--json'])).result?.agents;
  if (!Array.isArray(listed)) return undefined;
  return listed
    .flatMap((row): OpenAgent[] => {
      const id = String(row?.orcaSessionId ?? '');
      if (!id || (row.hostId ?? 'local') !== 'local') return [];
      const folder = String(row.worktreeId ?? '');
      const title = words(row.title, TITLE);
      return [
        {
          id,
          agent: String(row.agent || 'agent').slice(0, 24),
          state: stateOf(row.state),
          path: folder.includes('::') ? folder.slice(folder.indexOf('::') + 2) : '',
          place: words(row.workspace, 80),
          ...(title ? { title } : {}),
          at: Number(row.updatedAt) || 0,
          chat: row.kind === 'chat',
        },
      ];
    })
    .sort((a, b) => b.at - a.at);
}
