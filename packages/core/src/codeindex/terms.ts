// Words for the code index. Code is searched by the words its names are made of
// (getLearningRate → get, learning, rate), with simple endings dropped
// ("selection" finds "selects"), next to the whole name as written (getlearningrate),
// so a whole-name match still counts most. Sparse retrieval with identifier splitting
// is the best quality-for-speed choice for code (Long Code Arena, 2025); embeddings
// would need a model and a key.

// Question words carry no meaning for ranking.
export const STOP = new Set(
  (
    'how does do did doing what where which when why who whom whose the an is are was were be been being it its in of to for and or from this that these those each at on by with into there their they them we our my me you your ' +
    'happen happens happened code function functions file files project work works working done make makes made use uses used out up about all any also then than so if not no has have had can could would should will already since still just only get gets tell tells find finds look looks way ways thing things part parts'
  ).split(/\s+/),
);

export const stem = (word: string): string =>
  word.length > 4 ? word.replace(/(ations?|ions?|ings?|ers?|ed|es|s)$/, '') || word : word;

// A question word as a prefix that finds every form the index stored: "response" is
// looked up as "respons", which "responses" was stored as, and "response" begins with.
const queryStem = (word: string): string => {
  const plural = stem(`${word}s`);
  const own = stem(word);
  return plural.length >= 3 && plural.length < own.length && own.startsWith(plural) ? plural : own;
};

// Same-meaning verbs (from the steps search): a question's "pick" also finds "select".
const SAME = [
  ['select', 'pick', 'choose', 'chosen', 'winner'],
  ['save', 'write', 'store', 'persist'],
  ['load', 'read', 'open'],
  ['fetch', 'download', 'scrape'],
  ['delete', 'remove', 'drop'],
  ['retry', 'again', 'repeat'],
  ['limit', 'cap', 'max'],
  ['error', 'fail', 'exception'],
  ['rank', 'score', 'sort'],
  ['check', 'validate', 'verify'],
  ['ask', 'prompt'],
  ['search', 'find', 'query'],
].map((group) => group.map(stem));

// The parts of every identifier in a text, lower case: camelCase, PascalCase,
// snake_case, kebab-case, digits and acronyms (HTTPServer → http, server).
export function parts(text: string): string[] {
  return String(text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 || /\d/.test(word));
}

// The terms a text is indexed under: each identifier part (stemmed), and each
// compound identifier whole (lower case, separators dropped), once.
export function termsOf(text: string, { compounds = true } = {}): string[] {
  const out = new Set<string>();
  const source = String(text || '');
  for (const word of parts(source)) out.add(stem(word));
  if (compounds)
    for (const [name] of source.matchAll(/[A-Za-z_$][\w$]*/g))
      if (/[_$]|[a-z][A-Z]/.test(name) && name.length > 3) out.add(name.toLowerCase().replace(/[_$]/g, ''));
  return [...out];
}
// The same terms as one string for an FTS column.
export const indexText = (text: string, options?: { compounds?: boolean }): string => termsOf(text, options).join(' ');

export interface QueryWords {
  // Distinct meaning-carrying words of the question, stemmed; each with its variants
  // (same-meaning verbs) to look up.
  words: { word: string; variants: string[] }[];
  // Code-like names in the question (snake_case, camelCase, dotted, or a lone word).
  identifiers: string[];
  // Files the question names (train.py, src/h3.ts).
  files: string[];
}

export function parseQuery(raw: string): QueryWords {
  const text = String(raw || '').trim();
  const tokens = text.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) || [];
  const lone = tokens.length === 1;
  // A name written as a call, checkout(), is one too.
  const called = new Set([...text.matchAll(/([A-Za-z_$][\w$.]*)\(\)/g)].map((match) => match[1]));
  const codeLike = (name: string) =>
    lone || called.has(name) || /[_.]|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(name) || /^[A-Z][A-Z0-9_]+$/.test(name);
  // train.py is a file, not a name; Class.method stays a name.
  const fileLike = (name: string) => /\.[A-Za-z]{1,6}$/.test(name) && !/^[A-Z]\w*\.\w+$/.test(name);
  const identifiers = [...new Set(tokens.filter((name) => name.length > 2 && codeLike(name) && !fileLike(name)))];
  const files = [...text.matchAll(/[\w./-]+\.[A-Za-z]{1,6}\b/g)]
    .map((match) => match[0])
    .filter((name) => fileLike(name));
  const seen = new Set<string>();
  const words: QueryWords['words'] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9_]+/)) {
    if (raw.length < 2 || STOP.has(raw)) continue;
    // snake_case and camelCase names in the question count by their parts too.
    for (const part of parts(raw)) {
      const word = queryStem(part);
      if (STOP.has(part) || STOP.has(word) || seen.has(word)) continue;
      seen.add(word);
      const group = SAME.find((items) => items.includes(word));
      words.push({ word, variants: group ? group.filter((item) => item !== word) : [] });
    }
  }
  // Mixed-case names lose their parts above (the text was lower-cased): add them.
  for (const name of identifiers)
    for (const part of parts(name)) {
      const word = queryStem(part);
      if (STOP.has(part) || seen.has(word)) continue;
      seen.add(word);
      words.push({ word, variants: [] });
    }
  return { words: words.slice(0, 12), identifiers, files };
}

// An FTS5 query for one word: the word as a prefix ("loss" finds "losses"), and its
// variants. Terms are quoted, so nothing in them is FTS syntax.
// Two-letter words match whole only: "lr" should not find "lru".
export function ftsWord(entry: { word: string; variants: string[] }, column?: string): string {
  const terms = [entry.word, ...entry.variants].map(
    (term) => `"${term.replace(/"/g, '')}"${term.length > 2 ? '*' : ''}`,
  );
  const body = terms.length > 1 ? `(${terms.join(' OR ')})` : terms[0];
  return column ? `{${column}} : ${body}` : (body as string);
}
