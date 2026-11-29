// What `yamori <command>` runs. The full command line (commander) arrives in C7; for
// now `yamori mcp` is the only command.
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
  const [command, ...rest] = argv;
  if (command === 'mcp') {
    const { main } = await import('./mcp/main.ts');
    await main(rest);
    return;
  }
  process.stderr.write('Usage: yamori mcp [--tools lean|editor|all] [--root <dir>]\n');
  process.exitCode = 2;
}
