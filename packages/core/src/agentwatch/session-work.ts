// Where a session worked: the checkouts whose files its edits changed (store.ts agent_places), which
// need not be the folder it was started in. A turn (what was asked, and all until the next ask) belongs
// to the checkout it changed. One that changed none is still about what came before it, and the talk
// before the first change led to that change. Read from the database; nothing is written.
import type { SessionWork } from '../project/worktrees.ts';
import type { Database } from '../stages/sqlite.ts';

// A turn that changed several checkouts belongs to each that has at least this share of its edits: a
// setting touched on the way is not where the work was.
const SHARE = 0.25;

/** The checkouts a session changed, with the stretches spent on each one; undefined: it changed none
 * (or that is not known yet), so the folder it started in is where it belongs. */
export function sessionWork(db: Database, sessionId: string): SessionWork[] | undefined {
  let edits: { ts: number; checkout: string }[];
  let asks: number[];
  try {
    edits = db.prepare('SELECT ts, checkout FROM agent_places WHERE session_id = ? ORDER BY ts').all(sessionId) as {
      ts: number;
      checkout: string;
    }[];
    if (!edits.length) return undefined;
    // Its helpers' prompts are not turns of the session.
    asks = (
      db
        .prepare(
          "SELECT ts FROM agent_events WHERE session_id = ? AND kind = 'prompt' AND id NOT LIKE '%~%' ORDER BY ts",
        )
        .all(sessionId) as { ts: number }[]
    ).map((row) => Number(row.ts));
  } catch {
    return undefined;
  }
  // The first turn has whatever came before it too.
  const starts = [0, ...new Set(asks.slice(1))];
  const turns: { from: number; to: number; at: string[] }[] = [];
  let next = 0;
  for (const [index, from] of starts.entries()) {
    const to = starts[index + 1] ?? Number.POSITIVE_INFINITY;
    const count = new Map<string, number>();
    let total = 0;
    for (; next < edits.length && Number(edits[next]?.ts) < to; next++, total++) {
      const { checkout } = edits[next] as { checkout: string };
      count.set(checkout, (count.get(checkout) ?? 0) + 1);
    }
    const at = [...count].filter(([, edited]) => edited >= total * SHARE).map(([checkout]) => checkout);
    turns.push({ from, to, at: at.length || !turns.length ? at : (turns.at(-1)?.at ?? []) });
  }
  const first = turns.find((turn) => turn.at.length)?.at ?? [];
  const out = new Map<string, [number, number][]>();
  for (const { from, to, at } of turns)
    for (const checkout of at.length ? at : first) {
      const spans = out.get(checkout) ?? out.set(checkout, []).get(checkout) ?? [];
      const last = spans.at(-1);
      if (last?.[1] === from) last[1] = to;
      else spans.push([from, to]);
    }
  return [...out].map(([checkout, spans]) => ({ checkout, spans }));
}
