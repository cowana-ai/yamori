// The project a command works on: --root, else the project around the current folder
// (the same lookup as `yamori mcp`). Opened with the Node host and `source: 'cli'`.
import fs from 'node:fs';
import { openYamori } from '../api.ts';
import { createNodeHost } from '../host/node-host.ts';
import type { ToolContext } from '../mcp/tool.ts';
import { cacheDir } from '../paths.ts';
import graphModule from '../project/graph.cjs';
import type { Yamori } from '../types.ts';
import { usage } from './io.ts';

export async function findRoot(root: string | undefined, cwd: string = process.cwd()): Promise<string> {
  if (root) {
    try {
      const real = fs.realpathSync(root);
      if (!fs.statSync(real).isDirectory()) throw new Error('not a folder');
      return real;
    } catch {
      throw usage(`--root ${root} is not a folder.`);
    }
  }
  return (await graphModule.locateProject(cwd, cacheDir())).root;
}

// Opens the project, rescans it (tree-sitter, no model) and runs `work`; always closes.
export async function withProject<T>(
  root: string | undefined,
  work: (yamori: Yamori, context: ToolContext) => Promise<T>,
  { scan = true }: { scan?: boolean } = {},
): Promise<T> {
  const at = await findRoot(root);
  const yamori = await openYamori({ root: at, source: 'cli', host: createNodeHost() });
  try {
    if (scan) await yamori.project.scan();
    return await work(yamori, { yamori, root: at, client: () => 'Yamori CLI', now: () => new Date() });
  } finally {
    await yamori.close();
  }
}
