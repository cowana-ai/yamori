// Orca (the app people run their agents' worktrees in) knows what each agent is doing right now:
// its `orca` command lists the worktrees it manages, with each open agent, its state and what it
// was last asked, and the mail agents sent each other. Yamori reads that for the worktrees on its
// map. Nothing else: no terminal is read or typed into, and nothing in Orca is changed or opened. (Two
// things are told to an agent there: a clash to the manager of the two jobs, orca-manager.ts, and what the
// person sends to an agent they chose, stages/send-desk.ts.)
//
// Read only while Orca is running (`orca status` says so; nothing here starts it), a few seconds
// apart at most, and only this computer's own worktrees. Without the command, or with Orca closed,
// there is simply nothing to add. YAMORI_ORCA_PATH names the command (empty: never look).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { redact } from './redact.ts';

export interface OrcaAgent {
  // claude, codex, grok, antigravity … as Orca names it.
  agent: string;
  // working, waiting (for an answer), done, or what Orca says.
  state: string;
  // Since when it is in that state (ms).
  since: number;
  asked?: string;
  // Whether its terminal is still open there.
  live: boolean;
}
export interface OrcaWorktree {
  path: string;
  name: string;
  agents: OrcaAgent[];
}
// A message one agent sent another through Orca (its mail: a question, a task, a hand-off).
export interface OrcaMail {
  at: number;
  // Who sent it and to whom: the agent and its worktree when Orca's handle is one of an open agent's.
  from: { name: string; agent?: string; path?: string };
  to?: { name: string; agent?: string; path?: string };
  subject?: string;
  text: string;
  // question, dispatch (a task), merge_ready, handoff, or none.
  type?: string;
}
export interface Orca {
  /** Orca's worktrees on this computer by real path; undefined when Orca is not there to ask. */
  worktrees(): Promise<Map<string, OrcaWorktree> | undefined>;
  /** The mail agents sent each other, oldest first; undefined when Orca is not there to ask. */
  mail(): Promise<OrcaMail[] | undefined>;
}
export type Run = (args: string[]) => Promise<{ code: number; out: string }>;

const FRESH_MS = 8000;
const ASKED = 160;
const MAIL = 80;
const MAIL_TEXT = 600;
const real = (folder: string) => {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return folder;
  }
};
// Orca's words for a state, in Yamori's: what takes no reading up.
export const stateOf = (raw: unknown): string => {
  const said = String(raw ?? '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .trim();
  if (/^(working|running|busy|thinking)$/.test(said)) return 'working';
  if (/wait|blocked|permission|needs|input|question|approval/.test(said)) return 'waiting';
  if (/^(done|idle|finished|complete|completed|stopped)$/.test(said) || !said) return 'done';
  return said.slice(0, 24);
};

/** Orca's command, asked for JSON: its result, or its error. Neither when it is not there. A command can
 * say something by how it ends too (a wait that timed out), so what it printed counts. */
export function orcaCall({ bin = process.env.YAMORI_ORCA_PATH ?? 'orca', run }: { bin?: string; run?: Run } = {}) {
  const call: Run =
    run ??
    ((args) =>
      new Promise((resolve) =>
        execFile(bin, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) =>
          resolve({ code: error ? 1 : 0, out: String(stdout) }),
        ),
      ));
  return async (args: string[]): Promise<{ result?: any; error?: any }> => {
    if (!bin) return {};
    const { out } = await call(args);
    try {
      const answer = JSON.parse(out);
      return answer?.ok === false ? { error: answer.error } : { result: answer?.result };
    } catch {
      return {};
    }
  };
}

export function createOrca({
  bin = process.env.YAMORI_ORCA_PATH ?? 'orca',
  run,
  now = Date.now,
}: {
  bin?: string;
  run?: Run;
  now?: () => number;
} = {}): Orca {
  const ask = orcaCall({ bin, ...(run ? { run } : {}) });
  const json = async (args: string[]): Promise<any> => (await ask(args)).result;
  let last: { at: number; found: Map<string, OrcaWorktree> | undefined } | undefined;
  // Whose handle is whose: an agent's terminal handle or session id, as mail names it.
  const handles = new Map<string, { agent: string; path: string }>();
  let lastMail: { at: number; found: OrcaMail[] | undefined } | undefined;
  let asking: Promise<Map<string, OrcaWorktree> | undefined> | undefined;
  async function read(): Promise<Map<string, OrcaWorktree> | undefined> {
    if (!bin) return undefined;
    // Asked first, so that nothing here ever starts Orca.
    const status = await json(['status', '--json']);
    if (!status?.app?.running || status?.runtime?.reachable === false) return undefined;
    const listed = await json(['worktree', 'ps', '--json', '--since', '7d', '--limit', '60']);
    if (!Array.isArray(listed?.worktrees)) return undefined;
    const found = new Map<string, OrcaWorktree>();
    handles.clear();
    for (const item of listed.worktrees) {
      if (typeof item?.path !== 'string' || (item.hostId && item.hostId !== 'local') || item.isArchived) continue;
      const agents: OrcaAgent[] = (Array.isArray(item.agents) ? item.agents : []).slice(0, 6).map((one: any) => {
        const asked = redact(String(one?.taskTitle || one?.prompt || ''))
          .text.replace(/\s+/g, ' ')
          .trim();
        return {
          agent: String(one?.agentType || 'agent').slice(0, 24),
          state: one?.interrupted ? 'stopped' : stateOf(one?.state),
          since: Number(one?.stateStartedAt) || 0,
          ...(asked ? { asked: asked.slice(0, ASKED) } : {}),
          live: one?.hasLivePty !== false,
        };
      });
      for (const one of Array.isArray(item.agents) ? item.agents : [])
        for (const handle of [
          one?.address,
          one?.orcaSessionId,
          one?.orcaSessionId && `orca_session_id:${one.orcaSessionId}`,
        ])
          if (typeof handle === 'string' && handle)
            handles.set(handle, { agent: String(one?.agentType || 'agent').slice(0, 24), path: item.path });
      found.set(real(item.path), { path: item.path, name: String(item.displayName || '').slice(0, 80), agents });
    }
    return found;
  }
  return {
    async worktrees() {
      if (last && now() - last.at < FRESH_MS) return last.found;
      asking ??= read()
        .catch(() => undefined)
        .then((found) => {
          last = { at: now(), found };
          asking = undefined;
          return found;
        });
      return asking;
    },
    async mail() {
      if (!bin) return undefined;
      if (lastMail && now() - lastMail.at < FRESH_MS) return lastMail.found;
      // The worktrees first: they say that Orca runs, and whose each handle is.
      const found = (await this.worktrees())
        ? await json(['orchestration', 'inbox', '--json', '--limit', String(MAIL)])
        : undefined;
      const rows = Array.isArray(found?.messages) ? found.messages : undefined;
      const who = (raw: unknown) => {
        const handle = String(raw ?? '').trim();
        const known = handles.get(handle) ?? handles.get(handle.replace(/^orca_session_id:/, ''));
        return known
          ? { name: known.agent, agent: known.agent, path: known.path }
          : { name: /^run:/.test(handle) ? 'the coordinator' : handle.slice(0, 40) || 'an agent' };
      };
      const time = (row: any) => {
        const raw = row.created_at ?? row.createdAt ?? row.sent_at ?? row.sentAt ?? row.timestamp ?? row.ts ?? row.at;
        return typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(String(raw ?? '')) || 0;
      };
      const mail = rows
        ?.map((row: any): OrcaMail => {
          const text = redact(String(row.body ?? row.preview ?? row.text ?? ''))
            .text.replace(/\s+/g, ' ')
            .trim();
          const subject = redact(String(row.subject ?? ''))
            .text.replace(/\s+/g, ' ')
            .trim();
          return {
            at: time(row),
            from: who(row.from),
            ...(row.to ? { to: who(row.to) } : {}),
            ...(subject ? { subject: subject.slice(0, 120) } : {}),
            text: text.slice(0, MAIL_TEXT),
            ...(row.type ? { type: String(row.type).slice(0, 24) } : {}),
          };
        })
        .filter((one: OrcaMail) => one.text || one.subject)
        .sort((a: OrcaMail, b: OrcaMail) => a.at - b.at);
      lastMail = { at: now(), found: mail };
      return mail;
    },
  };
}
