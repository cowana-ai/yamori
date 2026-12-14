// What `yamori <command>` runs: the warning filter first, then the command line
// (cli/program.ts). `yamori mcp` with the arguments launchers pass goes straight to the
// server, so an agent's start-up doesn't load the rest of the CLI.
let filtered = false;
// node:sqlite is still marked experimental; its one warning would land on stderr of
// every MCP server. Only that warning is dropped.
export function quietSqliteWarning(): void {
  if (filtered) return;
  filtered = true;
  const emit = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (
      (type === 'ExperimentalWarning' || (warning as Error)?.name === 'ExperimentalWarning') &&
      /SQLite/i.test(String(text))
    )
      return;
    return (emit as (...args: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
}

export async function run(argv: string[]): Promise<void> {
  quietSqliteWarning();
  const [command, next] = argv;
  if (command === 'mcp' && next !== 'install' && !argv.includes('--help') && !argv.includes('-h')) {
    const { main } = await import('./mcp/main.ts');
    await main(argv.slice(1));
    return;
  }
  // `yamori find` is called by agents in a loop: straight to the search, no command line.
  if (command === 'find' && !argv.includes('--help') && !argv.includes('-h')) {
    const { findCommand } = await import('./cli/find.ts');
    process.exitCode = await findCommand(argv.slice(1));
    return;
  }
  // `yamori hook`: called by Claude Code and Codex hooks on every prompt and tool call.
  const help = argv.includes('--help') || argv.includes('-h');
  if (command === 'hook' && next === 'install' && !help) {
    const { hookInstallCommand } = await import('./cli/hook-install.ts');
    process.exitCode = hookInstallCommand(argv.slice(2));
    return;
  }
  // `yamori hook history`: Yamori history's own hooks (installed only with --history).
  if (command === 'hook' && next === 'history' && !help) {
    const { historyHookCommand } = await import('./history/hook.ts');
    process.exitCode = await historyHookCommand();
    return;
  }
  if (command === 'hook' && !help) {
    const { hookCommand } = await import('./cli/hook.ts');
    process.exitCode = await hookCommand(argv.slice(1));
    return;
  }
  // A newer Yamori published: one line after the command (cli/update-check.ts).
  const { startUpdateCheck } = await import('./cli/update-check.ts');
  const notice = startUpdateCheck({
    argv,
    env: process.env,
    isTTY: !!process.stderr.isTTY && !help && argv[0] !== '--version',
  });
  const { runCli } = await import('./cli/program.ts');
  process.exitCode = await runCli(argv, {
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
  });
  const line = await notice?.().catch(() => undefined);
  if (line) {
    // The update command in the accent color, so it reads as something to run.
    const { streamStyle } = await import('./cli/program.ts');
    const s = streamStyle('stderr', argv, {
      stdout: process.stdout,
      stderr: process.stderr,
      stdin: process.stdin,
      env: process.env,
    });
    const [said = line, command] = line.split(' To update: ');
    process.stderr.write(`\n${s.accent('↑')} ${said}${command ? ` Update with ${s.code(command)}` : ''}\n`);
  }
}
