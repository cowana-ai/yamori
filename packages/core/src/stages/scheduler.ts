// Debounce and coalesce saves before any stage work runs.
// - One save: wait `delay` (0.3 s) after the last save, then run once. What runs is cheap: an
//   edit is caught up in about 0.2 s (only what it reaches is worked out again, no AI), so the
//   map follows a save within a second.
// - A burst (an agent editing many files): once `burstFiles` distinct files
//   are saved inside one window, wait until saves stop for `idle` ms (8 s), or until
//   an agent says it is done, then run once for everything. Kept long on purpose: an agent
//   moving a function between files saves one file, thinks, then saves the other, and the
//   half-way state (the function gone from both) must not take its box off the map.
// - A newer save cancels a run in progress (its signal aborts); the next run
//   picks up all files.
// - While `paused()` is true (rebase, merge, checkout), keep collecting and
//   retry later.
// autoQuiet: how long the project must be quiet before a background model update;
// autoCallsPerHour: the most background model calls in any hour.
// autoCallsPerDay: the default daily cap (setting aiCallsPerDay), pseudocode and map together.
// codeQuiet: how long edits to code off the map must pause before it is read again for the
// wiring (how parts call each other, the logic marks; no AI).
const timing = { delay: 300, idle: 8000, burstFiles: 3, pauseRetry: 5000, autoQuiet: 45_000, autoCallsPerHour: 20, autoCallsPerDay: 150, codeQuiet: 300 };

function createStageScheduler(run: any, { paused = async () => false, now = () => Date.now() }: any = {}) {
  let timer: any, files = new Set(), firstAt = 0, controller: any, disposed = false, running: any;

  function arm(ms: any) {
    clearTimeout(timer);
    timer = setTimeout(fire, ms);
  }
  async function fire() {
    timer = undefined;
    if (disposed || !files.size) return;
    if (await paused().catch(() => false)) { arm(timing.pauseRetry); return; }
    const batch = [...files]; files = new Set(); firstAt = 0;
    controller?.abort();
    const current: any = controller = new AbortController();
    running = Promise.resolve().then(() => run(batch, current.signal)).catch(() => {}).finally(() => {
      // Superseded by a newer save: its files go back in the queue for the next run
      // (the timer that save armed). Not after cancel or dispose.
      if (current.signal.aborted && !current.dropped && !disposed) {
        for (const file of batch) files.add(file);
        // The newer run may already have taken the queue: make sure these get a turn.
        if (!timer) arm(timing.delay);
      }
      if (controller === current) controller = undefined;
    });
    await running;
  }
  return {
    get pending() { return [...files]; },
    get busy() { return !!controller; },
    saved(file: any) {
      if (disposed) return;
      if (!files.size) firstAt = now();
      files.add(file);
      // Anything in flight is superseded by this newer content.
      controller?.abort();
      arm(files.size >= timing.burstFiles ? timing.idle : timing.delay);
    },
    // An agent finished its run (MCP `done`): summarize now, once.
    done() { if (files.size) arm(0); },
    flush() { return fire(); },
    cancel() { clearTimeout(timer); timer = undefined; files = new Set(); if (controller) { controller.dropped = true; controller.abort(); } },
    dispose() { disposed = true; this.cancel(); },
    get firstAt() { return firstAt; },
    get running() { return running; }
  };
}

export { createStageScheduler, timing };
