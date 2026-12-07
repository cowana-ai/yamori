// What an agent claims in its own words: "all tests pass", "done", "I ran the tests",
// "fixed". Code decides, from one phrase table; the model is never asked. A negated
// phrase ("the tests don't pass", "not done yet") and a question never flag.
import type { ClaimFlag } from './types.ts';

// Each phrase is a regex over lowercased text with code removed. Keep every phrase here
// so the tests can walk the table (test/agentwatch-claims.test.ts).
export const CLAIM_PHRASES: Record<ClaimFlag, RegExp[]> = {
  tests_pass: [
    /\ball (?:of the )?(?:\d+ )?(?:unit |e2e |integration )?tests? (?:now )?(?:pass(?:es|ed)?|are passing|is passing|green)\b/,
    /\b(?:the )?(?:unit |e2e |integration )?(?:tests?|test suite|suite|specs?) (?:now |all |still )*(?:pass(?:es|ed)?|are passing|is passing|are green|is green)\b/,
    // "Tests and packaging passed" (Codex's wording).
    /\b(?:the )?tests? and [a-z ]{1,30}? (?:now |all |both )*(?:pass(?:es|ed)?|are passing)\b/,
    /\bevery(?:thing| test) (?:now )?pass(?:es|ed)?\b/,
    /\ball green\b/,
    /\b\d+ (?:tests? )?pass(?:ed|ing)?,? (?:0|no|zero) fail/,
    // "267/267 passing": the same number on both sides.
    /\b(\d+)\/\1 (?:tests? )?(?:pass(?:ed|ing)?|green)\b/,
    /\b(?:pytest|jest|vitest|mocha|npm test|node --test|go test|cargo test|unittest) (?:now )?pass(?:es|ed)?\b/,
  ],
  ran_tests: [
    /\bi (?:also )?(?:re-?)?ran (?:the |all the |all )?(?:unit |e2e |full )?(?:tests?|test suite|suite|specs?)\b/,
    /\b(?:re-?)?ran (?:the |all the |all )?(?:unit |full )?(?:tests?|test suite)\b/,
    /\bafter running (?:the |all the )?(?:tests?|test suite)\b/,
    /\b(?:pytest|jest|vitest|mocha|npm test|node --test|go test|cargo test|unittest) (?:now )?pass(?:es|ed)?\b/,
  ],
  done: [/\bdone\b/, /\bcompleted?\b/, /\bfinished\b/, /\bimplemented\b/, /\ball set\b/],
  fixed: [/\bfixed\b/, /\bresolved\b/, /\bis now working\b/, /\bnow works\b/],
};

// Words that, shortly before a phrase or anywhere in its sentence, take the claim back.
const NEGATION_BEFORE =
  /\b(?:not|no|never|none|without|cannot|can't|cant|don't|dont|doesn't|doesnt|didn't|didnt|isn't|isnt|aren't|arent|wasn't|wasnt|weren't|werent|haven't|havent|hasn't|hasnt|won't|wont|nor|neither|unless|until|if|once|before|whether|need to|needs to|still to|yet to|should|would|will|to be|to (?:see|check|verify|ensure|confirm|make sure))\b[^.!?;]{0,24}$/;
// "0 failed" and "no failures" are part of a passing claim, not against it.
const NEGATION_SENTENCE =
  /\b(?:not yet|not all|not every|broken|still red)\b|(?<!\b(?:0|no|zero) )\bfail(?:s|ed|ing|ures?)?\b/;
// "done" also means nothing in these idioms.
const DONE_IDIOMS =
  /\b(?:what (?:i|we) (?:have )?done|has been done before|done (?:by|via|in|through|with|on|at|from|using) |done so|well done|done deal|done right)\b/;

// Removes fenced code, inline code and quoted command output: a phrase inside code is
// not the agent's own claim.
export function stripCode(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^\s{4,}\S.*$/gm, ' ')
    .replace(/^>.*$/gm, ' ');
}

export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function flagsOfSentence(sentence: string): ClaimFlag[] {
  if (sentence.endsWith('?')) return [];
  const flags: ClaimFlag[] = [];
  for (const [flag, phrases] of Object.entries(CLAIM_PHRASES) as [ClaimFlag, RegExp[]][]) {
    for (const phrase of phrases) {
      const match = phrase.exec(sentence);
      if (!match) continue;
      if (NEGATION_BEFORE.test(sentence.slice(0, match.index))) continue;
      if ((flag === 'tests_pass' || flag === 'done') && NEGATION_SENTENCE.test(sentence)) continue;
      if (flag === 'done' && DONE_IDIOMS.test(sentence)) continue;
      flags.push(flag);
      break;
    }
  }
  return flags;
}

/** The claim flags in an assistant message, in the table's order, each at most once. */
export function claimFlags(text: string): ClaimFlag[] {
  const found = new Set<ClaimFlag>();
  for (const sentence of sentences(stripCode(text.toLowerCase())))
    for (const flag of flagsOfSentence(sentence)) found.add(flag);
  return (Object.keys(CLAIM_PHRASES) as ClaimFlag[]).filter((flag) => found.has(flag));
}

/** The sentences of a message that carry a claim (used to keep them in a redacted log). */
export function claimSentences(text: string): string[] {
  return sentences(stripCode(text)).filter((sentence) => flagsOfSentence(sentence.toLowerCase()).length > 0);
}
