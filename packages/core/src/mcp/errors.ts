// Tool errors (core spec §5.4): isError with {"error":code,"message":…,"hint":…},
// at most 80 tokens, never a stack trace or a path outside the project.
import { asYamoriError, type ErrorCode } from '../errors.ts';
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

export function toolError(error: unknown, root?: string): ToolResult {
  const known = asYamoriError(error);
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
