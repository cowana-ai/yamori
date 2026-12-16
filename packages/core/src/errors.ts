// Errors the public API throws: a stable code, a plain message and, where it helps,
// what to do next. Messages never include stack traces or paths outside the project.

export type ErrorCode =
  | 'no_map'
  | 'no_stage'
  | 'no_workflow'
  | 'ambiguous_workflow'
  | 'not_found'
  | 'outside_root'
  | 'no_provider'
  | 'provider_logged_out'
  | 'rate_limited'
  | 'declined'
  | 'too_large'
  | 'schema_too_new'
  | 'busy'
  | 'restart_needed'
  | 'secrets_unavailable';

const CODES: readonly ErrorCode[] = [
  'no_map',
  'no_stage',
  'no_workflow',
  'ambiguous_workflow',
  'not_found',
  'outside_root',
  'no_provider',
  'provider_logged_out',
  'rate_limited',
  'declined',
  'too_large',
  'schema_too_new',
  'busy',
  'restart_needed',
  'secrets_unavailable',
];

export class YamoriError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'YamoriError';
    this.code = code;
    if (hint) this.hint = hint;
  }
}

// An error from deeper in core that already carries one of the codes keeps it.
export function asYamoriError(error: unknown): YamoriError | undefined {
  if (error instanceof YamoriError) return error;
  const code = (error as { code?: unknown })?.code;
  if (typeof code === 'string' && CODES.includes(code as ErrorCode)) {
    return new YamoriError(
      code as ErrorCode,
      String((error as Error).message || code),
      (error as { hint?: string }).hint,
    );
  }
  return undefined;
}

export const NO_MAP_HINT = 'Run `yamori stages generate --entry <file>` or map the project in the Yamori extension.';
