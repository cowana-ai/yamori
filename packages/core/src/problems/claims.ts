// What an agent's last message claims, as a small list ("I added a test for X", "all tests
// pass", "I ran the tests"). The model, when there is one, ONLY lists them (claimsTask,
// parseClaims); code checks each one against the diff and the test runs (detect.ts). With no
// model, readClaims finds the same kinds with code. A negated or questioned claim is none.
import { claimFlags, sentences, stripCode } from '../agentwatch/claims.ts';

export const CLAIM_KINDS = ['added-test', 'tests-pass', 'ran-tests'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export interface Claim {
  kind: ClaimKind;
  // The agent's own words, as close to its message as possible.
  quote: string;
}

export const CLAIMS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['claims'],
  properties: {
    claims: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'quote'],
        properties: { kind: { type: 'string', enum: [...CLAIM_KINDS] }, quote: { type: 'string', maxLength: 200 } },
      },
    },
  },
} as const;

/** The model's task: list the claims in the agent's last message, nothing else. */
export function claimsTask(lastMessage: string): { prompt: string; schema: typeof CLAIMS_SCHEMA } {
  return {
    prompt: `Below is the last message a coding agent wrote when it finished. ONLY list what it claims it did, of these kinds:
- added-test: it says it added or wrote a test.
- tests-pass: it says the tests pass.
- ran-tests: it says it ran the tests.
Quote its own words for each (a few words, as written). Leave out anything it says it will do, did not do, or asks. Do not judge whether a claim is true.

MESSAGE:
${lastMessage.slice(0, 4000)}`,
    schema: CLAIMS_SCHEMA,
  };
}

/** The model's answer as claims: unknown kinds and empty quotes are dropped. */
export function parseClaims(raw: string): Claim[] {
  try {
    const value = JSON.parse(raw);
    return (Array.isArray(value?.claims) ? value.claims : [])
      .filter(
        (claim: Claim) => CLAIM_KINDS.includes(claim?.kind) && typeof claim.quote === 'string' && claim.quote.trim(),
      )
      .map((claim: Claim) => ({ kind: claim.kind, quote: claim.quote.trim().slice(0, 200) }));
  } catch {
    return [];
  }
}

// "I added a test for yearly refunds", "I've written two tests", "added tests for checkout".
const ADDED_TEST =
  /\b((?:i(?:'ve| have)?\s+)?(?:added|wrote|written|created)\s+(?:a\s+|an\s+|\d+\s+|two\s+|three\s+|some\s+|new\s+|more\s+)*(?:unit\s+|regression\s+|integration\s+)?(?:tests?|specs?|test cases?)\b[^.!?;,]*?)(?=\s+and\s+|[.!?;,]|$)/i;
const NEGATED = /\b(?:not|n't|never|no|without)\b[^.!?]{0,20}$/i;

/** The claims in a message, read with code (no model): in the order the message makes them. */
export function readClaims(message: string): Claim[] {
  const out: { claim: Claim; at: number }[] = [];
  const text = stripCode(message);
  let offset = 0;
  for (const sentence of sentences(text)) {
    const at = text.indexOf(sentence, offset);
    offset = at < 0 ? offset : at + sentence.length;
    if (sentence.trim().endsWith('?')) continue;
    const added = ADDED_TEST.exec(sentence);
    if (added && !NEGATED.test(sentence.slice(0, added.index)))
      out.push({ claim: { kind: 'added-test', quote: (added[1] as string).trim() }, at: at + added.index });
    const flags = claimFlags(sentence);
    if (flags.includes('tests_pass'))
      out.push({
        claim: { kind: 'tests-pass', quote: sentence.replace(/[.!]+$/, '') },
        at: at + (sentence.search(/\bpass|\bgreen/i) + 1 || 1),
      });
    else if (flags.includes('ran_tests'))
      out.push({ claim: { kind: 'ran-tests', quote: sentence.replace(/[.!]+$/, '') }, at: at + 1 });
  }
  return out.sort((a, b) => a.at - b.at).map((item) => item.claim);
}
