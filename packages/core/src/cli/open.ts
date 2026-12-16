// `yamori open [folder]`: the project's map in your browser. If a Yamori already serves it
// (an agent's session, `yamori serve`), that page opens; otherwise this command serves it
// (as `yamori serve`, until Ctrl-C) and opens it once it is ready.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { runningHost } from '../host/single.ts';
import { EXIT, type GlobalOptions, type Io } from './io.ts';
import { findRoot } from './project.ts';
import { serveCommand } from './serve.ts';

// The person's browser at `url`. YAMORI_BROWSER names another command to run with the address.
export function openInBrowser(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const [command, ...args] = env.YAMORI_BROWSER
    ? [env.YAMORI_BROWSER, url]
    : process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url];
  execFile(command as string, args, { windowsHide: true }, () => {});
}

export async function openCommand(
  folder: string | undefined,
  global: GlobalOptions,
  io: Io,
  options: { agents?: boolean } = {},
): Promise<number> {
  const root = await findRoot(folder ?? global.root);
  const host = await runningHost(root);
  if (host) {
    openInBrowser(host.url);
    io.out(
      `${io.style.mark('ok')} Opened the map for ${io.style.bold(path.basename(root))}: ${io.style.link(host.url)}`,
    );
    return EXIT.ok;
  }
  return serveCommand(root, { open: true, ...(options.agents === false ? { agents: false } : {}) }, global, io);
}
