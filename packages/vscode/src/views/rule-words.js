'use strict';
// A rule found in the code (core stages/logic.ts), said in a few plain words for Flow in How it works
// (bins-process.js). Its text is close to the code: "When users size is at least 2: calls add". Here it becomes
// a short label and its outcomes ("Depends on plan": free → intro-notes), or nothing at all: a rule that cannot
// be said without code (a list's length, an empty value, a type, a counter) is a small check, which Flow only
// counts. Nothing is guessed or made up: what is said is in the rule, and the rule itself is in All details.

function createRuleWords() {
  const CODE = /[`{}<>=|&;\\$_[\]]|\w\(|\.\w+\(/;
  // What a program looks at to keep itself in order, not what it decides.
  const PLUMBING = /\b(length|size|index|idx|dirname|basename|typeof|undefined|null|nan|regex|nothing|empty|true|false|cursor|offset|node|arg|args|eol)\b/i;
  // What is written, so that its length is "how long" it is; of anything else only the many can be counted.
  const TEXTS = /(?:^| )(answer|body|brief|caption|comment|content|description|draft|email|input|label|line|message|name|note|output|paragraph|post|prompt|query|question|reply|sentence|summary|text|title|word)$/i;
  const MOVES = /^(add|append|assign|clear|concat|delete|extend|filter|get|insert|join|map|pop|push|remove|reset|set|shift|slice|sort|splice|unshift|update|resolve|reject|next|then|catch|callback|run|call)$/;
  const clean = text => String(text ?? '').replace(/\[[^\]]*\]/g, '…').replace(/\\(["'`])/g, '$1').replace(/\s+/g, ' ').trim();
  // Whole words up to `size`; what is left out is marked.
  const short = (text, size) => (text.length <= size ? text : text.slice(0, text.lastIndexOf(' ', size) > size / 2 ? text.lastIndexOf(' ', size) : size - 1).replace(/[\s,;:.–—-]+$/, '') + '…');
  const split = name => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase().trim();
  const quoted = text => /^"([^"]*)"$/.exec(text)?.[1];

  // A thing's name: one to three real words ("plan", "event kind"), not a letter or a piece of the machinery.
  const thing = text => (/^[a-z]{2,}(?: [a-z]{2,}){0,2}$/i.test(text) && /[a-z]{3}/i.test(text) && !PLUMBING.test(text) ? text : undefined);
  // A value someone can read: a name, a number or a few words.
  const value = text => { const given = clean(quoted(text) ?? text), own = /^[a-z]+(?:[A-Z][a-z]+)+$/.test(given) ? split(given) : given; return own.length <= 40 && !CODE.test(own) && !PLUMBING.test(own) && /^-?\d[\d.,]*%?$|[a-z]{2}/i.test(own) && !/^[^a-z\d]*…[^a-z\d]*$/i.test(own) && !/^-/.test(own) ? own : undefined; };
  const COMPARES = [[/ is at least /, own => own + ' or more'], [/ is at most /, own => 'up to ' + own], [/ is over /, own => 'over ' + own], [/ is under /, own => 'under ' + own], [/ is not one of /, own => 'not ' + own.replace(/, /g, ' or ')], [/ is one of /, own => own.replace(/, /g, ' or ')], [/ is not /, own => 'not ' + own], [/ is /, own => own]];
  // One plain question about one thing: "age is under 18" → age: under 18. Several at once is code.
  function condition(text) {
    if (/ (?:and|or) /.test(text) || CODE.test(text)) return undefined;
    // A question the code gives a name to: "is spam of message".
    const asked = /^(not )?((?:is|has|should|can|needs|must|was) [a-z ]+?) of ([a-z ]+)$/.exec(text);
    if (asked) return thing(asked[3]) && !PLUMBING.test(asked[2]) ? { of: asked[3], when: asked[1] ? 'not: ' + asked[2] : asked[2] } : undefined;
    for (const [mark, words] of COMPARES) {
      const at = text.search(mark);
      if (at < 0) continue;
      const of = thing(text.slice(0, at)), right = value(text.slice(at + mark.exec(text)[0].length));
      return of && right !== undefined ? { of, when: words(right) } : undefined;
    }
    return undefined;
  }
  // What comes of it, when that is something: a word, a number, a step with a name of its own.
  function outcome(text, plain) {
    const own = String(text ?? '').trim();
    if (/^stops with/.test(own)) return 'stops with an error';
    if (/^skips this one$/.test(own)) return 'skipped';
    const calls = /^(?:calls|uses) ([\w.]+)$/.exec(own)?.[1];
    if (calls) { const words = split(calls.split('.').pop()); return words.includes(' ') && !MOVES.test(words.split(' ')[0]) && !CODE.test(words) ? words : undefined; }
    const given = own.replace(/^returns /, '');
    // A bare name is a variable of the code; in a table it is the value itself.
    return plain || quoted(given) !== undefined || /^-?\d[\d.,]*$/.test(given) ? value(given) : undefined;
  }
  // A choice that only moves values around (sets x, returns y, calls z): the rest of the code says what for.
  const moving = rule => rule.rule === 'choice' && (rule.cases || []).every(one => /^(sets|returns|calls|appends?|adds?|keeps?|empty|nothing|none|null)\b/i.test(String(one.outcome).trim()));

  /** What to show of a rule: { label, branches: [{ when, outcome, raw, same? }], more, message? }; undefined: a small check. */
  function ruleWords(rule) {
    const text = String(rule.text || '');
    if (rule.rule === 'check') {
      const message = clean(/^(?:Rejects|Requires|Stops)\b.*?:\s*"(.*)"\s*$/s.exec(text)?.[1]);
      // Said to a person: a sentence, not a word or an option of a command.
      return ((message.match(/[a-z]{2,}/gi) || []).length > 2 || /[a-z]{2,}.* .*[.!?]$/i.test(message)) && !CODE.test(message) && !/^[-/]/.test(message) ? { label: 'Stops: “' + short(message, 44) + '”', message, branches: [], more: 0 } : undefined;
    }
    if (rule.rule === 'parallel') {
      const each = /^Runs\s+(\S+)\s+for each of\s+(.+?)\s+at the same time$/i.exec(text), over = each && thing(each[2]);
      return { label: over ? 'Does all ' + over + ' at once' : 'Does several things at once', branches: [], more: 0 };
    }
    if (rule.rule === 'retry') return { label: /fix|fails? (its|a) check/i.test(text) ? 'Asks again when a check fails' : 'Tries again when it fails', branches: [], more: 0 };
    if (moving(rule)) return undefined;
    const table = rule.rule === 'table', by = /^(?:Picks|Chooses) by (.+?): /.exec(text)?.[1], subject = by && thing(by), cases = rule.cases || [];
    if (by && !subject) return undefined;
    const about = new Set(subject ? [subject] : []), branches = [];
    for (const one of cases) {
      const last = one.when === 'otherwise', asked = last ? { when: 'otherwise' } : by ? { when: value(one.when) } : condition(one.when), then = outcome(one.outcome, table);
      if (!asked?.when || then === undefined) continue;
      if (asked.of) about.add(asked.of);
      branches.push({ when: asked.when, outcome: then, raw: one.outcome, ...(asked.when.toLowerCase() === then.toLowerCase() ? { same: true } : {}) });
    }
    if (!about.size || about.size > 2 || !branches.some(one => one.when !== 'otherwise' && !one.same)) return undefined;
    return { label: (table ? 'Picks by ' : 'Depends on ') + [...about].join(' and '), branches, more: cases.length - branches.length };
  }
  // What a small check looks at, when its own words show it: how many of something there are, or how long it is,
  // against which number ("When steps length is over max steps" with MAX_STEPS = 12: how many steps there are,
  // the limit is 12). Undefined when only the code can say it.
  function checkedWords(rule) {
    const text = String(rule.text || '').replace(/^When /, '').split(/: /)[0];
    if (rule.rule !== 'limit' || CODE.test(text)) return undefined;
    for (const one of text.split(/ (?:and|or) /)) {
      const found = /^([a-z][a-z ]*?)( length| size)? is (over|at least|under|at most) (-?[\d.,]+|[a-z][a-z ]*)$/i.exec(one);
      const of = found && thing(found[1]);
      if (!of || / (?:plus|minus|times|of) /.test(' ' + found[1] + ' ' + found[4] + ' ')) continue;
      const known = (rule.known || []).find(item => split(item.name.replace(/\./g, ' ')) === found[4].toLowerCase()), number = /^-?[\d.,]+$/.test(found[4]) ? found[4] : known?.value;
      const many = /[^su]s$/i.test(of);
      if (found[2] ? !many && !TEXTS.test(of) : /\b(min|max|left|right|total|count|n)\b/i.test(of)) continue;
      const what = !found[2] ? 'the ' + of : many ? 'how many ' + of + ' there are' : 'how long the ' + of + ' is';
      const line = number && /^-?[\d.,]+$/.test(number) ? (/^\d{4,}$/.test(number) ? Number(number).toLocaleString('en-US') : number) : undefined;
      return { what, ...(line ? { line } : {}) };
    }
    return undefined;
  }
  // A check on an answer, in a line: its message, or that there is one. Never the condition itself.
  function guardLine(rule) {
    const words = ruleWords(rule);
    if (words?.message) return { lead: 'Stops with an error: ', quote: short(words.message, 80) };
    const seen = words ? undefined : checkedWords(rule);
    return { lead: seen ? 'Checks ' + seen.what + (seen.line ? ' (the limit is ' + seen.line + ')' : '') : !words ? 'Checks ' + (rule.rule === 'limit' ? 'a limit' : 'it') + ' before going on' : words.label + (words.branches.length ? ': ' + words.branches.slice(0, 2).map(one => one.when + ' → ' + one.outcome).join(', ') : '') };
  }
  // The real values behind the names in a rule: "max text 4,000".
  const knownWords = rule => (rule.known || []).map(({ name, value: own }) => split(name.split('.').pop()) + ' ' + (/^\d{4,}$/.test(own) ? Number(own).toLocaleString('en-US') : own));
  return { checkedWords, guardLine, knownWords, ruleWords, short, split };
}

module.exports = { createRuleWords };
