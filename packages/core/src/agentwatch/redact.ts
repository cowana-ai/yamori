// Redaction for anything Agent Watch stores or exports: the home folder and the repo
// path become short forms, and secrets are masked. Returns how many items it hid so an
// export can say "N items hidden".

export interface RedactOptions {
  // Absolute folders to shorten, e.g. [[repoRoot, '.'], [home, '~']]. Longest first wins.
  paths?: [from: string, to: string][];
}

export interface Redacted {
  text: string;
  count: number;
}

export const HIDDEN = '[hidden]';

const SECRET_NAME = /(?:secret|token|password|passwd|api[_-]?key|private)/i;

// Each rule replaces matches and counts them. Order matters: whole blocks first.
const RULES: { name: string; pattern: RegExp; replace: (match: string, ...groups: string[]) => string }[] = [
  {
    name: 'private key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: () => `-----BEGIN PRIVATE KEY----- ${HIDDEN} -----END PRIVATE KEY-----`,
  },
  {
    name: 'bearer',
    pattern: /\b(Authorization\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)[^\s"']+/gi,
    replace: (_match, prefix = '') => `${prefix}${HIDDEN}`,
  },
  {
    name: 'url credentials',
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"]+:[^\s/@'"]+@/gi,
    replace: (_match, scheme = '') => `${scheme}${HIDDEN}@`,
  },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: () => HIDDEN },
  { name: 'aws key id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: () => HIDDEN },
  { name: 'openai/anthropic key', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, replace: () => HIDDEN },
  {
    name: 'github token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})/g,
    replace: () => HIDDEN,
  },
  { name: 'slack token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: () => HIDDEN },
  { name: 'google api key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: () => HIDDEN },
  // KEY=value (env style, no spaces) and key = "value" / key: 'value' where the name says
  // it is secret. Code such as `token = getToken()` is left alone.
  {
    name: 'secret env',
    pattern: /\b([A-Za-z_][A-Za-z0-9_]*)=(["']?)([^\s"';&|]{4,})\2/g,
    replace: (match, name = '', quote = '', value = '') =>
      SECRET_NAME.test(name) && !value.startsWith('$') && !value.startsWith(HIDDEN)
        ? `${name}=${quote}${HIDDEN}${quote}`
        : match,
  },
  {
    name: 'secret quoted',
    pattern: /\b([A-Za-z_][A-Za-z0-9_.-]*)(\s*[=:]\s*)(["'])([^"'\n]{4,})\3/g,
    replace: (match, name = '', sep = '', quote = '', value = '') =>
      SECRET_NAME.test(name) && value !== HIDDEN && !value.startsWith('$')
        ? `${name}${sep}${quote}${HIDDEN}${quote}`
        : match,
  },
  {
    name: 'secret json',
    pattern: /("([A-Za-z0-9_.-]*)"\s*:\s*")([^"\\]{4,})(")/g,
    replace: (match, open = '', name = '', value = '', close = '') =>
      SECRET_NAME.test(name) && value !== HIDDEN ? `${open}${HIDDEN}${close}` : match,
  },
];

/** Shannon entropy in bits per character. */
export function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

// A long random-looking token: 32+ characters, over 4 bits per character, mixing letters
// and digits. Hex hashes (at most 4 bits), UUIDs and long identifiers made of words stay.
export function looksRandom(token: string): boolean {
  if (token.length < 32) return false;
  if (/^[0-9a-f-]+$/i.test(token)) return false;
  const digits = token.replace(/\D/g, '').length;
  const letters = token.replace(/[^A-Za-z]/g, '').length;
  if (digits < 2 || letters < 8) return false;
  return entropy(token) > 4;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The text with paths shortened and secrets masked, and how many items were hidden. */
export function redact(input: string, options: RedactOptions = {}): Redacted {
  let text = input;
  let count = 0;
  const paths = [...(options.paths ?? [])]
    .filter(([from]) => from && from !== '/')
    .sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of paths) {
    const variants = new Set([from, from.replace(/\\/g, '/')]);
    for (const variant of variants) {
      // The folder itself or anything under it, never a longer name that starts the same.
      const pattern = new RegExp(`${escapeRegExp(variant)}(?=$|[\\\\/\\s"'\`)\\]},:;])`, 'g');
      text = text.replace(pattern, () => {
        count++;
        return to;
      });
    }
  }
  for (const rule of RULES) {
    text = text.replace(rule.pattern, (match: string, ...groups: unknown[]) => {
      const next = rule.replace(match, ...(groups.filter((group) => typeof group === 'string') as string[]));
      if (next !== match) count++;
      return next;
    });
  }
  text = text.replace(/[A-Za-z0-9_-]{32,}/g, (token) => {
    if (!looksRandom(token)) return token;
    count++;
    return HIDDEN;
  });
  return { text, count };
}

/** An event with every free-text field redacted (text, query, command, output, diff lines). */
export function redactEvent<
  T extends {
    text?: string;
    query?: string;
    cmd?: string;
    outputTail?: string;
    hunks?: { removed: string[]; added: string[]; context?: string[] }[];
  },
>(event: T, options: RedactOptions = {}): { event: T; count: number } {
  let count = 0;
  const clean = (value: string) => {
    const out = redact(value, options);
    count += out.count;
    return out.text;
  };
  const next: T = { ...event };
  if (next.text !== undefined) next.text = clean(next.text);
  if (next.query !== undefined) next.query = clean(next.query);
  if (next.cmd !== undefined) next.cmd = clean(next.cmd);
  if (next.outputTail !== undefined) next.outputTail = clean(next.outputTail);
  if (next.hunks)
    next.hunks = next.hunks.map((hunk) => ({
      ...hunk,
      removed: hunk.removed.map(clean),
      added: hunk.added.map(clean),
      ...(hunk.context ? { context: hunk.context.map(clean) } : {}),
    }));
  return { event: next, count };
}
