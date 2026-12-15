// Tool errors (core spec §5.4): isError with {"error":code,"message":…,"hint":…},
// at most 80 tokens, never a stack trace or a path outside the project.
import path from 'node:path';
import { asYamoriError, type ErrorCode, YamoriError } from '../errors.ts';
import { installedPackage, VERSION } from '../paths.ts';
import { BUDGETS, clip, compact, fit } from './budgets.ts';

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

// Absolute paths outside the project become "<path>".
export function scrub(text: string, root?: string): string {
  return text.replace(/(?:[A-Za-z]:\\|\/)[^\s'"`),;]+/g, (found) =>
    root && found.startsWith(root) ? found.slice(root.length + 1) || '.' : '<path>',
  );
}

// A file of core's own went missing under a running server: an update or reinstall replaced
// them (the npm build's file names change with each version), and this process still asks
// for the old ones. Retrying can't help; restarting the server can.
export function updatedUnder(error: unknown, own = installedPackage()): YamoriError | undefined {
  const code = (error as { code?: unknown })?.code;
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return undefined;
  // The missing file is the quoted one; "imported from …" and the require stack name the asker.
  const missing = /Cannot find module '([^']+)'/.exec(String((error as Error)?.message ?? ''))?.[1];
  if (!own || !missing?.startsWith(own.dir + path.sep)) return undefined;
  // The message itself says to restart: the error budget drops the hint first.
  const versions = own.version && own.version !== VERSION ? ` (${VERSION}, now ${own.version})` : '';
  return new YamoriError(
    'restart_needed',
    `Yamori was updated while this server ran${versions}. Restart Yamori's MCP server.`,
    "Reconnect it in your agent's MCP list, or start a new session; retrying won't help.",
  );
}

export function toolError(error: unknown, root?: string): ToolResult {
  const known = asYamoriError(error) ?? updatedUnder(error);
  const code: ErrorCode = known?.code ?? 'busy';
  const value = {
    error: code,
    message: scrub(
      known ? known.message : `Yamori could not answer: ${(error as Error)?.message ?? String(error)}`,
      root,
    ),
    hint: known?.hint ? scrub(known.hint, root) : known ? undefined : 'Try again; if it repeats, run `yamori doctor`.',
  };
  value.message = clip(value.message, 220) as string;
  if (value.hint) value.hint = clip(value.hint, 180);
  fit(value, BUDGETS.error, (item) => {
    if (item.hint) {
      item.hint = undefined;
      return true;
    }
    if (item.message.length > 40) {
      item.message = clip(item.message, Math.floor(item.message.length * 0.7)) as string;
      return true;
    }
    return false;
  });
  return { content: [{ type: 'text', text: compact(value) }], isError: true };
}

// A tool that answers in plain text (find) passes its text through; the rest are JSON.
export const ok = (value: unknown): ToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : compact(value) }],
});
