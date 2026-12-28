// The manager of two jobs, in Orca: the agent that gave both of them out (the coordinator of the run
// their worktrees' work belongs to), while its chat is open there. Yamori can tell it one thing and
// read what it answers. Orca says who gave out each task, so nobody is guessed; an agent that does one
// of the two jobs is never it.
//
// Nothing here starts Orca or an agent, and no terminal is typed into: `orca agent send` hands a message
// to an open chat, behind whatever it is doing, and refuses an agent in a terminal. With Orca closed, no
// such run, or that chat closed, there is no manager.
import { orcaCall, type Run } from './orca.ts';

export interface Manager {
  // Its Orca session.
  id: string;
}
// Not told: nothing was sent, for certain; or (lost) it may have been taken all the same, and then `unsure`
// is the request to ask after, when there is one.
export type Sent = { told: true; request?: string } | { told: false; lost?: true; unsure?: string };
export interface Managers {
  /** Who manages both of these checkouts' work and can be reached now. */
  of(paths: [string, string]): Promise<Manager | undefined>;
  /** Hands it a message. `again`: the request of a send whose outcome is not known, replayed, never sent twice. */
  tell(id: string, text: string, again?: string): Promise<Sent>;
  /** What it said last, oldest first; undefined when it cannot be read. */
  heard(id: string): Promise<string[] | undefined>;
  /** Whether its turn on that message is over; undefined when Orca cannot tell. */
  over(request: string): Promise<boolean | undefined>;
}

// What an error says when the message may have arrived all the same.
const LOST = /^(?:runtime_timeout|runtime_unavailable|operation_unknown)$/;
const ROWS = 100;
const TASKS = 4;
const FRESH_MS = 5000;
type Row = { task: string; dispatch: string; run: string; path: string };
const ADDRESS = 'orca_session_id:';
const samePath = (one: string, other: string) => one.replace(/[\\/]+$/, '') === other.replace(/[\\/]+$/, '');
const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export function orcaManagers(options: { bin?: string; run?: Run } = {}): Managers {
  const call = orcaCall(options);
  // Who gave out a task and who took it does not change.
  const given = new Map<string, { by?: string; to?: string }>();
  async function dispatchOf(task: string, dispatch: string) {
    const key = `${task} ${dispatch}`;
    const known = given.get(key);
    if (known) return known;
    const found = (await call(['orchestration', 'dispatch-show', '--task', task, '--full', '--json'])).result?.dispatch;
    if (!found) return {};
    const by = text(found.creator_orca_session_id);
    const to = text(found.assignee_orca_session_id);
    const one = { ...(by ? { by } : {}), ...(to ? { to } : {}) };
    given.set(key, one);
    return one;
  }
  // The tasks Orca gave out here, the latest first; none with Orca closed. Several clashes are looked at
  // one after another: asked once for them.
  let last: { at: number; rows: Promise<Row[]> } | undefined;
  function tasks(): Promise<Row[]> {
    if (!last || Date.now() - last.at > FRESH_MS) last = { at: Date.now(), rows: read() };
    return last.rows;
  }
  async function read(): Promise<Row[]> {
    const status = (await call(['status', '--json'])).result;
    if (!status?.app?.running || status?.runtime?.reachable === false) return [];
    const listed = (await call(['orchestration', 'worker-list', '--limit', String(ROWS), '--full', '--json'])).result;
    const rows: Row[] = (Array.isArray(listed?.workers) ? listed.workers : []).flatMap((row: any) => {
      const place = String(row?.projection?.workspace?.id ?? row?.resource?.worktreeId ?? '');
      const path = place.slice(place.indexOf('::') + 2);
      const host = row?.projection?.host?.kind ?? 'local';
      return row?.taskId && row?.runId && place.includes('::') && host === 'local'
        ? [{ task: String(row.taskId), dispatch: String(row.dispatchId ?? ''), run: String(row.runId), path }]
        : [];
    });
    return rows;
  }
  return {
    async of(paths) {
      const rows = await tasks();
      const jobs = paths.map((path) => rows.filter((row) => samePath(row.path, path)));
      const [one = [], other = []] = jobs;
      // The run both belong to, the latest first.
      for (const run of new Set(one.map((row) => row.run))) {
        if (!other.some((row) => row.run === run)) continue;
        const sides = await Promise.all(
          [one, other].map((side) =>
            Promise.all(
              side
                .filter((row) => row.run === run)
                .slice(0, TASKS)
                .map((row) => dispatchOf(row.task, row.dispatch)),
            ),
          ),
        );
        const workers = new Set(sides.flat().map((row) => row.to));
        const [mine = [], theirs = []] = sides.map((side) => side.flatMap((row) => (row.by ? [row.by] : [])));
        // Who gave out both; else, the run handed on, who gave out the latest.
        const order = [...mine.filter((by) => theirs.includes(by)), ...mine, ...theirs];
        for (const id of new Set(order)) {
          if (workers.has(id)) continue;
          const places = (await call(['agent', 'show', ADDRESS + id, '--json'])).result?.places;
          const chat = (Array.isArray(places) ? places : []).find(
            (at: any) => at?.kind === 'chat' && (at.hostId ?? 'local') === 'local',
          );
          // An agent sitting in one of the two checkouts does one of the two jobs, whoever gave it out.
          const own = String(chat?.worktreeId ?? '');
          if (chat && !paths.some((path) => samePath(own.slice(own.indexOf('::') + 2), path))) return { id };
        }
      }
      return undefined;
    },
    async tell(id, message, again) {
      const { result, error } = await call([
        // Orca's command takes words that start with -- for an option of its own, unless they are tied to --text.
        ...['agent', 'send', '--id', ADDRESS + id],
        ...(message.startsWith('--') ? [`--text=${message}`] : ['--text', message]),
        '--json',
        ...(again ? ['--retry-request', again] : []),
      ]);
      if (result?.status === 'accepted') {
        const request = text(result.receipt?.requestId);
        return { told: true, ...(request ? { request } : {}) };
      }
      // A refusal is certain, but not of a replay: the first send may have arrived.
      const lost = !!again || !error || LOST.test(String(error.code)),
        unsure = text(error?.data?.orchestrationRequestId) ?? again;
      return { told: false, ...(lost ? { lost: true as const, ...(unsure ? { unsure } : {}) } : {}) };
    },
    async heard(id) {
      const entries = (await call(['agent', 'read', ADDRESS + id, '--limit', '100', '--json'])).result?.entries;
      if (!Array.isArray(entries)) return undefined;
      return entries.flatMap((one: any) =>
        one?.kind === 'message' && one.role === 'assistant' && typeof one.text === 'string' ? [one.text] : [],
      );
    },
    async over(request) {
      const status = (await call(['agent', 'wait', request, '--timeout', '1', '--json'])).result?.status;
      return typeof status !== 'string' || status === 'unproven' ? undefined : status !== 'timed_out';
    },
  };
}
