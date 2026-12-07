// The agent sessions the timeline matches commits to: what the log tailer already parsed
// (time range, the paths its tool calls edited, prompts, its own messages) and the Yamori
// snapshots of each (history M1). A session only Yamori history knows (hooks with no log
// tailer) still counts, from its snapshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent } from '../agentwatch/types.ts';
import type { Snapshot } from '../history/capture.ts';
import type { TimelineSession } from './types.ts';

export interface SessionSource {
  sessions(): {
    id: string;
    agent: string;
    title?: string;
    cwd?: string;
    branch?: string;
    startedAt?: number;
    lastEventAt?: number;
  }[];
  events(id: string): AgentEvent[];
}
export interface SnapshotSource {
  journal(): Snapshot[];
}

// A folder as the tailer stored it ("~/…" for the home folder, "." for the project) as a real path.
const real = (folder: string, project = '') => {
  const full =
    folder === '~' || folder.startsWith('~/')
      ? path.join(os.homedir(), folder.slice(1))
      : project
        ? path.resolve(project, folder)
        : folder;
  try {
    return fs.realpathSync(full);
  } catch {
    return full;
  }
};
// Gaps longer than this split a session into the stretches it was active (a session
// resumed days later is not one long trail).
export const GAP_MS = 30 * 60_000;
export function activeSpans(times: number[]): { start: number; end: number }[] {
  const sorted = [...times].sort((a, b) => a - b);
  const spans: { start: number; end: number }[] = [];
  for (const ts of sorted) {
    const last = spans.at(-1);
    if (last && ts - last.end <= GAP_MS) last.end = ts;
    else spans.push({ start: ts, end: ts });
  }
  return spans;
}

/** Every session with a log or snapshots in this project, oldest first. */
export function timelineSessions(root: string, source?: SessionSource, history?: SnapshotSource): TimelineSession[] {
  const project = real(root);
  const snapshots = new Map<string, Snapshot[]>();
  for (const snapshot of history?.journal() ?? []) {
    if (snapshot.agent === 'yamori') continue;
    const key = `${snapshot.agent}\n${snapshot.session}`;
    snapshots.set(key, [...(snapshots.get(key) ?? []), snapshot]);
  }
  const out = new Map<string, TimelineSession>();
  for (const session of source?.sessions() ?? []) {
    const events = source?.events(session.id) ?? [];
    const edited = new Map<string, { path: string; ts: number; log: { file: string; line: number } }>();
    for (const event of events)
      if (event.kind === 'edit' && event.file && !edited.has(event.file))
        edited.set(event.file, { path: event.file, ts: event.ts, log: { ...event.logRef } });
    const own = (snapshots.get(`${session.agent}\n${session.id}`) ?? []).sort((a, b) => a.turn - b.turn);
    // Its log lines and snapshots say when it ran; the tailer's own times only without them
    // (its last-event time can be when the log was read, not when the agent worked).
    const seen = [...events.map((event) => event.ts), ...own.map((snapshot) => snapshot.ts)].filter(
      (ts) => Number.isFinite(ts) && ts > 0,
    );
    const times = seen.length
      ? seen
      : [session.startedAt, session.lastEventAt].filter((ts): ts is number => !!ts && Number.isFinite(ts));
    if (!times.length) continue;
    const cwd = session.cwd ?? '';
    out.set(session.id, {
      id: session.id,
      agent: session.agent,
      title: session.title ?? '',
      ...(session.branch ? { branch: session.branch } : {}),
      start: Math.min(...times),
      end: Math.max(...times),
      cwd,
      worktree: !!cwd && real(cwd, project) !== project,
      spans: activeSpans(times),
      prompts: events
        .filter((event) => event.kind === 'prompt' && event.text)
        .map((event) => ({ ts: event.ts, text: event.text as string, log: { ...event.logRef } })),
      messages: events
        .filter((event) => event.kind === 'claim' && event.text)
        .map((event) => ({ ts: event.ts, text: event.text as string, log: { ...event.logRef } })),
      edited: [...edited.values()].sort((a, b) => a.path.localeCompare(b.path)),
      snapshots: own.map((snapshot) => ({
        commit: snapshot.commit,
        tree: snapshot.tree,
        ts: snapshot.ts,
        turn: snapshot.turn,
      })),
    });
  }
  // Sessions only Yamori history knows.
  for (const [key, own] of snapshots) {
    const [agent, id] = key.split('\n') as [string, string];
    if (out.has(id)) continue;
    const sorted = own.sort((a, b) => a.turn - b.turn);
    out.set(id, {
      id,
      agent,
      title: '',
      start: Math.min(...sorted.map((snapshot) => snapshot.ts)),
      end: Math.max(...sorted.map((snapshot) => snapshot.ts)),
      cwd: project,
      worktree: false,
      spans: activeSpans(sorted.map((snapshot) => snapshot.ts)),
      prompts: [],
      messages: [],
      edited: [],
      snapshots: sorted.map((snapshot) => ({
        commit: snapshot.commit,
        tree: snapshot.tree,
        ts: snapshot.ts,
        turn: snapshot.turn,
      })),
    });
  }
  return [...out.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}
