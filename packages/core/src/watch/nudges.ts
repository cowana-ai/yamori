// Nudges for the main agent (local agent spec §4.3). Deterministic: advisory, deduped and
// rate-limited, pulled through get_nudges. Dedupe: an open (or queued) nudge with the
// same bin and normalized reason, or one for the same confirmed line, or one dismissed
// in the last 7 days with the same hash. Caps: 3 open, 4 created an hour, 8 a day; one
// over a cap waits (queued) and opens as others settle, so nothing important is lost.
// After 3 dismissals in a row with no "useful", "unsure" checks stop being queued
// (yes-checks and tests for confirmed lines still are).
import crypto from 'node:crypto';
import type { NudgeRow, WatchStore } from './store.ts';

export const CAPS = { open: 3, perHour: 4, perDay: 8, quietAfter: 3 } as const;
export type NewNudge = {
  kind: NudgeRow['kind'];
  title: string;
  bin_id: string;
  reason: string;
  excerpt: string;
  mst_id?: number;
  // "unsure" checks can be quieted by dismissals.
  unsure?: boolean;
};

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const hashOf = (n: NewNudge) =>
  crypto
    .createHash('sha256')
    .update(`${n.kind}\u0000${n.bin_id}\u0000${normalize(n.reason)}\u0000${n.excerpt}`)
    .digest('hex')
    .slice(0, 16);

export function enqueueNudge(
  store: WatchStore,
  nudge: NewNudge,
  now = Date.now(),
): { id?: number; status: 'open' | 'queued' | 'duplicate' | 'quiet' } {
  const all = store.nudges();
  const live = all.filter((row) => row.status === 'open' || row.status === 'queued');
  const reason = normalize(nudge.reason);
  if (nudge.mst_id && all.some((row) => row.mst_id === nudge.mst_id && row.kind === nudge.kind))
    return { status: 'duplicate' };
  if (live.some((row) => row.bin_id === nudge.bin_id && normalize(row.reason) === reason))
    return { status: 'duplicate' };
  const hash = hashOf(nudge);
  if (all.some((row) => row.ack === 'dismissed' && row.hash === hash && now - (row.acked_at ?? 0) < 7 * 24 * 3600_000))
    return { status: 'duplicate' };
  if (nudge.unsure && quietUnsure(store)) return { status: 'quiet' };
  const open = all.filter((row) => row.status === 'open').length;
  const lastHour = all.filter((row) => now - row.created_at < 3600_000).length;
  const lastDay = all.filter((row) => now - row.created_at < 24 * 3600_000).length;
  const status = open >= CAPS.open || lastHour >= CAPS.perHour || lastDay >= CAPS.perDay ? 'queued' : 'open';
  const id = store.insertNudge({
    kind: nudge.kind,
    title: nudge.title.slice(0, 160),
    bin_id: nudge.bin_id,
    reason: nudge.reason.slice(0, 300),
    excerpt: nudge.excerpt.slice(0, 600),
    hash,
    status,
    mst_id: nudge.mst_id ?? null,
    created_at: now,
  });
  return { id, status };
}

// The last dismissals in a row, with no "useful" between: three quiet "unsure" checks.
export function quietUnsure(store: WatchStore): boolean {
  const acked = store
    .nudges('acked')
    .filter((row) => row.ack === 'useful' || row.ack === 'dismissed')
    .sort((a, b) => (b.acked_at ?? 0) - (a.acked_at ?? 0));
  let streak = 0;
  for (const row of acked) {
    if (row.ack !== 'dismissed') break;
    streak++;
  }
  return streak >= CAPS.quietAfter;
}

// Queued nudges open as the caps allow (oldest first).
export function releaseQueued(store: WatchStore, _now = Date.now()): number[] {
  const opened: number[] = [];
  for (const row of store.nudges('queued')) {
    const all = store.nudges();
    const open = all.filter((item) => item.status === 'open').length;
    if (open >= CAPS.open) break;
    store.setNudge(row.id, { status: 'open' });
    opened.push(row.id);
  }
  return opened;
}

export function openNudges(store: WatchStore, now = Date.now()): NudgeRow[] {
  releaseQueued(store, now);
  return store.nudges('open');
}

export function ackNudge(
  store: WatchStore,
  id: number,
  as: 'useful' | 'dismissed' | 'acknowledged',
  now = Date.now(),
): NudgeRow | undefined {
  const row = store.nudge(id);
  if (!row || row.status === 'acked') return undefined;
  store.setNudge(id, { status: 'acked', ack: as, acked_at: now });
  releaseQueued(store, now);
  return store.nudge(id);
}

// Open nudges per bin, for the map's mark (ack clears it).
export function nudgeMarks(store: WatchStore): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of store.nudges('open')) out[row.bin_id] = (out[row.bin_id] ?? 0) + 1;
  return out;
}
