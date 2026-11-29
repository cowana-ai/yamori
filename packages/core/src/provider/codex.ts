// Codex: the user's own Codex CLI (see cli.ts).
import { cliProvider } from './cli.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider } from './types.ts';

export const createCodexProvider = (options: LocateOptions = {}): Provider => cliProvider('codex', options);
