// One job at a time, in the order asked: the map's wording calls to the AI CLI (Yamori asks words,
// process names and stories, AI call summaries, what an answer means) share one of these, so a
// map that opens several cards at once starts one CLI, not several side by side. A job that
// fails does not stop the ones queued after it.

type Job<T> = () => Promise<T>;

function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const run = <T>(job: Job<T>): Promise<T> => {
    waiting++;
    const done = tail.then(job, job).finally(() => { waiting--; });
    tail = done.catch(() => undefined);
    return done;
  };
  // How many jobs are queued or running (tests and status).
  run.size = () => waiting;
  return run;
}

export { serial };
