// Orca (the app people run their agents' worktrees in) knows what each agent is doing right now:
// its `orca` command lists the worktrees it manages, with each open agent, its state and what it
// was last asked. Yamori reads that for the worktrees on its map, and can ask Orca to bring one to
// the front. Nothing else: no terminal is read or typed into, and nothing in Orca is changed.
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
export interface Orca {
  /** Orca's worktrees on this computer by real path; undefined when Orca is not there to ask. */
  worktrees(): Promise<Map<string, OrcaWorktree> | undefined>;
  /** Asks Orca to show a worktree (your click). */
  open(folder: string): Promise<{ ok: boolean; notice: string }>;
}
type Run = (args: string[]) => Promise<{ code: number; out: string }>;

const FRESH_MS = 8000;
const ASKED = 160;
const real = (folder: string) => {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return folder;
  }
};
// Orca's words for a state, in Yamori's: what takes no reading up.
const stateOf = (raw: unknown): string => {
  const said = String(raw ?? '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .trim();
  if (/^(working|running|busy|thinking)$/.test(said)) return 'working';
  if (/wait|blocked|permission|needs|input|question|approval/.test(said)) return 'waiting';
  if (/^(done|idle|finished|complete|completed|stopped)$/.test(said) || !said) return 'done';
  return said.slice(0, 24);
};

export function createOrca({
  bin = process.env.YAMORI_ORCA_PATH ?? 'orca',
  run,
  now = Date.now,
}: {
  bin?: string;
  run?: Run;
  now?: () => number;
} = {}): Orca {
  const call: Run =
    run ??
    ((args) =>
      new Promise((resolve) =>
        execFile(bin, args, { timeout: 6000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) =>
          resolve({ code: error ? 1 : 0, out: String(stdout) }),
        ),
      ));
  const json = async (args: string[]): Promise<any> => {
    const { code, out } = await call(args);
    if (code) return undefined;
    try {
      const answer = JSON.parse(out);
      return answer?.ok === false ? undefined : answer?.result;
    } catch {
      return undefined;
    }
  };
  let last: { at: number; found: Map<string, OrcaWorktree> | undefined } | undefined;
  let asking: Promise<Map<string, OrcaWorktree> | undefined> | undefined;
  async function read(): Promise<Map<string, OrcaWorktree> | undefined> {
    if (!bin) return undefined;
    // Asked first, so that nothing here ever starts Orca.
    const status = await json(['status', '--json']);
    if (!status?.app?.running || status?.runtime?.reachable === false) return undefined;
    const listed = await json(['worktree', 'ps', '--json', '--since', '7d', '--limit', '60']);
    if (!Array.isArray(listed?.worktrees)) return undefined;
    const found = new Map<string, OrcaWorktree>();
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
    async open(folder) {
      if (!bin) return { ok: false, notice: 'Orca’s command is not set up here.' };
      const known = (await this.worktrees())?.get(real(folder));
      if (!known) return { ok: false, notice: 'Orca is not running, or this worktree is not one of its own.' };
      const { code } = await call(['worktree', 'activate', '--worktree', `path:${known.path}`, '--json']);
      return code
        ? { ok: false, notice: 'Orca could not open it.' }
        : { ok: true, notice: `Opened ${known.name || 'it'} in Orca.` };
    },
  };
}
