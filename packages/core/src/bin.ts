#!/usr/bin/env node
// The `yamori` command. main.ts installs the warning filter before anything loads
// node:sqlite (static imports would run first, so it is imported dynamically).
import('./main.ts')
  .then((cli) => cli.run(process.argv.slice(2)))
  .catch((error: unknown) => {
    process.stderr.write(`yamori: ${(error as Error)?.message ?? String(error)}\n`);
    process.exit(1);
  });
