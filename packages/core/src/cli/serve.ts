// `yamori serve`: the Your System map in your browser, served on this machine until you
// stop it (Ctrl-C). It is the VS Code panel's page on the same data (the folder's
// .yamori/yamori.db and Yamori's cache), run by the map's launcher (paths.ts mapHostScript):
// the npm build's bundled copy, or the source checkout's. The copies of core inside the
// extension and the single-file binary have none, and say so.
import { spawn } from 'node:child_process';
import { mapHostArgs, mapHostScript } from '../paths.ts';
import { CliError, EXIT, type GlobalOptions, type Io } from './io.ts';

export interface ServeOptions {
  port?: number;
  theme?: string;
  editor?: string;
  // Open the map in the browser once it is ready (or the one already served).
  open?: boolean;
  // false (--no-agents): leave this folder's Claude Code and Codex logs unread.
  agents?: boolean;
}

export async function serveCommand(
  folder: string | undefined,
  options: ServeOptions,
  global: GlobalOptions,
  io: Io,
): Promise<number> {
  const script = mapHostScript();
  if (!script)
    throw new CliError(
      EXIT.error,
      'unavailable',
      'This copy of yamori cannot serve the map (it is the one inside the VS Code extension or the single-file binary).',
      'Install the command from npm (npm install -g yamori), or open the map in VS Code (Yamori: Your System).',
    );
  // Yamori's local agent runs with the map (as in the editor); its first start is here.
  const { localAgentFirstStart } = await import('./watch.ts');
  await localAgentFirstStart(io).catch((error: Error) => io.note(`Yamori's local agent: ${error.message}`));
  const args = [
    ...mapHostArgs(script),
    folder ?? global.root ?? process.cwd(),
    ...(options.port ? ['--port', String(options.port)] : []),
    ...(options.theme ? ['--theme', options.theme] : []),
    ...(options.editor ? ['--editor', options.editor] : []),
    ...(options.open ? ['--open'] : []),
    ...(options.agents === false ? ['--no-agents'] : []),
  ];
  return new Promise((resolve) => {
    // The channel closes when this process ends however it ends: the map stops with it.
    const child = spawn(process.execPath, args, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      // --no-color reaches the map's own lines.
      env: io.color || !process.stdout.isTTY ? process.env : { ...process.env, NO_COLOR: '1' },
    });
    child.on('error', () => resolve(EXIT.error));
    // Ctrl-C reaches both processes; stopping the map that way is a normal end.
    child.on('exit', (code, signal) => resolve(signal ? EXIT.ok : (code ?? EXIT.ok)));
  });
}
