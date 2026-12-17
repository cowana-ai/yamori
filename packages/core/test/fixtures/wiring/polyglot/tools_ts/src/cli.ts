import { route } from './server.ts';

export function main(argv: string[]) {
  return route(argv[0] || '', argv[1] || '.');
}
