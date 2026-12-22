// Antigravity: the user's own Antigravity CLI (agy), one prompt at a time (see cli.ts and the engine's runOneShot).
import { cliProvider } from './cli.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider } from './types.ts';

export const createAntigravityProvider = (options: LocateOptions = {}): Provider => cliProvider('antigravity', options);
