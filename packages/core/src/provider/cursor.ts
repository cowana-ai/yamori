// Cursor: the user's own Cursor CLI (see cli.ts).
import { cliProvider } from './cli.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider } from './types.ts';

export const createCursorProvider = (options: LocateOptions = {}): Provider => cliProvider('cursor', options);
