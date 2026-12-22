// Grok: the user's own Grok CLI (grok), one prompt at a time (see cli.ts and the engine's runOneShot).
import { cliProvider } from './cli.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider } from './types.ts';

export const createGrokProvider = (options: LocateOptions = {}): Provider => cliProvider('grok', options);
