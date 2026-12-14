// `yamori serve`: the Your System map in your browser, served on this machine until you
// stop it (Ctrl-C). It is the VS Code panel's page on the same data (the folder's
// .yamori/yamori.db and Yamori's cache), so for now it runs from the Yamori source
// checkout; an installed copy of core says so and stops.
import { spawn } from 'node:child_process';
import { mapHostScript } from '../paths.ts';
import { CliError, EXIT, type GlobalOptions, type Io } from './io.ts';

export interface ServeOptions {
  port?: number;
  theme?: string;
  editor?: string;
  // Open the map in the browser once it is ready (or the one already served).
  open?: boolean;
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
      'yamori serve runs from the Yamori source checkout for now.',
      'Open the map in VS Code (Yamori: Your System), or run yamori from a clone of the repository.',
    );
  // Yamori's local agent runs with the map (as in the editor); its first start is here.
  const { localAgentFirstStart } = await import('./watch.ts');
  await localAgentFirstStart(io).catch((error: Error) => io.note(`Yamori's local agent: ${error.message}`));
  // The page's code is core's TypeScript source: Node strips the types (on by default
  // from Node 23.6; asked for on older 22.x).
  const strip = (process.features as { typescript?: unknown }).typescript ? [] : ['--experimental-strip-types'];
  const args = [
    ...strip,
    script,
    folder ?? global.root ?? process.cwd(),
    ...(options.port ? ['--port', String(options.port)] : []),
    ...(options.theme ? ['--theme', options.theme] : []),
    ...(options.editor ? ['--editor', options.editor] : []),
    ...(options.open ? ['--open'] : []),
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
