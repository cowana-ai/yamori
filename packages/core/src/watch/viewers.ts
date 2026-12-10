// Who is looking at a project's map. The local agent works while someone is: a browser tab
// on the map (its live connection to `yamori serve` or an agent session's map host), or the
// map's panel visible in VS Code. When the last one leaves it keeps working for a grace
// period (a reload, a glance at another tab, a short break), then stops; the next look
// catches up on what changed meanwhile (Watcher.catchUp).
export const VIEW_GRACE_MS = 5 * 60_000;

// YAMORI_VIEW_GRACE_MS sets another grace (tests use a short one).
export function viewGrace(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.YAMORI_VIEW_GRACE_MS);
  return Number.isFinite(value) && value >= 0 && env.YAMORI_VIEW_GRACE_MS !== '' ? value : VIEW_GRACE_MS;
}

export class Viewers {
  private open = new Set<unknown>();
  private leftAt = 0;
  private readonly grace: number;
  private readonly onViewed: (() => void) | undefined;

  // `onViewed`: someone looks after nobody did (the agent can start now).
  constructor(options: { grace?: number; onViewed?: () => void } = {}) {
    this.grace = options.grace ?? viewGrace();
    this.onViewed = options.onViewed;
  }

  get count(): number {
    return this.open.size;
  }

  // A viewer arrived (or is still there: adding it again changes nothing).
  add(viewer: unknown): void {
    const was = this.viewed();
    this.open.add(viewer);
    if (!was) this.onViewed?.();
  }

  // A viewer left; the grace starts when the last one does.
  remove(viewer: unknown): void {
    if (!this.open.delete(viewer)) return;
    if (!this.open.size) this.leftAt = Date.now();
  }

  // Whether the map counts as looked at now: a viewer, or the last left within the grace.
  viewed(now = Date.now()): boolean {
    return this.open.size > 0 || (this.leftAt > 0 && now - this.leftAt < this.grace);
  }

  // A moment of use that is not a page (a command run on the project): counts as a viewer
  // that left just now, so the grace keeps the agent for a while.
  touch(): void {
    const was = this.viewed();
    this.leftAt = Math.max(this.leftAt, Date.now());
    if (!was) this.onViewed?.();
  }
}
