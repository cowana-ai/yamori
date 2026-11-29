// Claude: the user's own Claude CLI (see cli.ts).
import { cliProvider } from './cli.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider } from './types.ts';

export const createClaudeProvider = (options: LocateOptions = {}): Provider => cliProvider('claude', options);
