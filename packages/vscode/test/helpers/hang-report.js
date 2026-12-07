// Temporary: a test process still running after 150 s says what it is waiting on, so a run
// that stalls (Windows CI) names it. Loaded with --require; the timer keeps nothing alive.
const report = () => {
  const handles = process._getActiveHandles().map((handle) => {
    const name = handle?.constructor?.name;
    if (name === 'ChildProcess') return `ChildProcess ${JSON.stringify(handle.spawnargs)}`;
    if (name === 'FSWatcher' || name === 'StatWatcher') return `${name} ${handle._path ?? ''}`;
    return name;
  });
  process.stderr.write(
    `hang report ${process.argv.at(-1)}: resources ${JSON.stringify(process.getActiveResourcesInfo())} handles ${JSON.stringify(handles)}\n`,
  );
};
setTimeout(report, 150_000).unref();
setTimeout(report, 270_000).unref();
