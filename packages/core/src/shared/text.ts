// Text helpers that also run inside the stage webview (views/stages.js inlines
// them with Function.prototype.toString), so each must stay self-contained.

// Line diff for the review view: red/green pseudocode without a library.
function lineDiff(before = '', after = '') {
  const a = String(before).split('\n'), b = String(after).split('\n');
  const n = a.length, m = b.length;
  if (n * m > 250000) return [...a.map(text => ({ kind: 'del', text })), ...b.map(text => ({ kind: 'add', text }))];
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i] }); i++; j++; }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: 'del', text: a[i++] });
    else out.push({ kind: 'add', text: b[j++] });
  }
  while (i < n) out.push({ kind: 'del', text: a[i++] });
  while (j < m) out.push({ kind: 'add', text: b[j++] });
  return out;
}

// Loose word search over steps, shared by the stage webview (through stagesClient())
// and the controller (search across every part): lower case, simple endings dropped
// ("selection" finds "selects"), one typo allowed in longer words, and a few plain
// verbs that mean the same thing.

function stepSearch() {
  const stem = (word: any) => word.length > 4 ? word.replace(/(ations?|ions?|ings?|ers?|ed|es|s)$/, '') || word : word;
  const queryWords = (text: any) => String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1).map(stem);
  const tokensOf = (text: any) => String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
  const SAME = [['select', 'pick', 'choose', 'chosen', 'winner'], ['save', 'write', 'store', 'persist'], ['load', 'read', 'open'], ['fetch', 'download', 'scrape', 'get'], ['delete', 'remove', 'drop'], ['retry', 'again', 'repeat'], ['limit', 'cap', 'max', 'most'], ['error', 'fail', 'exception'], ['rank', 'score', 'sort'], ['check', 'validate', 'verify'], ['ask', 'prompt'], ['search', 'find', 'query'], ['image', 'picture', 'visual', 'diagram', 'illustration', 'graphic'], ['generate', 'create', 'make', 'draw', 'produce', 'render']].map(group => group.map(stem));
  function near(a: any, b: any) {
    if (a === b || b.startsWith(a) || (a.length >= 4 && a.startsWith(b) && b.length >= 4)) return true;
    if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
    let edits = 0, i = 0, j = 0;
    while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++edits > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }
  const close = (word: any, token: any) => near(word, token) || SAME.some(group => group.some(other => near(word, other)) && group.some(other => near(other, token)));
  // Items that have the most of the words (at least half), best first.
  function find(items: any, words: any, textOf: any) {
    const scored = items.map((item: any, order: any) => {
      const tokens = tokensOf(textOf(item));
      return { item, order, exact: words.filter((word: any) => tokens.some(token => near(word, token))).length, score: words.filter((word: any) => tokens.some(token => close(word, token))).length };
    });
    const best = Math.max(0, ...scored.map((item: any) => item.score));
    if (best < Math.max(1, Math.ceil(words.length / 2))) return [];
    return scored.filter((item: any) => item.score === best).sort((a: any, b: any) => b.exact - a.exact || a.order - b.order).map((item: any) => item.item);
  }
  const matches = (text: any, words: any) => tokensOf(text).some(token => words.some((word: any) => close(word, token)));

  // Tokens of a field, stemmed and as written ("propose" stays findable by "propse"), cached by text.
  const cache = new Map();
  function fieldTokens(text: any) {
    text = String(text || '');
    let tokens = cache.get(text);
    if (!tokens) {
      if (cache.size > 20000) cache.clear();
      const raw = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      tokens = [...new Set([...raw.map(stem), ...raw])];
      cache.set(text, tokens);
    }
    return tokens;
  }
  // Every item with at least half the words, best first: words matched (synonyms count),
  // then words matched as written, then the weight of the field that matched most
  // (fieldsOf(item) → [[text, weight], …]), then reading order. At most `limit`.
  function rank(items: any, words: any, fieldsOf: any, { limit = 50 }: any = {}) {
    if (!words.length) return [];
    // A word's same-meaning group, worked out once per query.
    const variants = words.map((word: any) => [word, ...SAME.filter(group => group.some(other => near(word, other))).flat()]);
    const need = Math.max(1, Math.ceil(words.length / 2)), out: any = [];
    items.forEach((item: any, order: any) => {
      const fields = fieldsOf(item).map(([text, weight]: any) => ({ tokens: fieldTokens(text), weight, hits: 0 }));
      let score = 0, exact = 0;
      words.forEach((word: any, index: any) => {
        let found = false, plain = false;
        for (const field of fields) {
          const exactHere = field.tokens.some((token: any) => near(word, token));
          const here = exactHere || field.tokens.some((token: any) => variants[index].some((other: any) => near(other, token)));
          if (here) { field.hits++; found = true; }
          if (exactHere) plain = true;
        }
        if (found) score++;
        if (plain) exact++;
      });
      if (score < need) return;
      const best = fields.reduce((top: any, field: any) => field.hits > top.hits || (field.hits === top.hits && field.weight > top.weight) ? field : top, { hits: 0, weight: 0 });
      out.push({ item, score, exact, weight: best.weight, order });
    });
    return out.sort((a: any, b: any) => b.score - a.score || b.exact - a.exact || b.weight - a.weight || a.order - b.order).slice(0, limit);
  }
  // The fields searched for one step row (map/steps), with their weights.
  const stepFields = (row: any, stageName: any, fileName: any) => [[row.what, 3], [row.symbol, 2], [row.owner, 2], [stageName, 2], [row.kind, 1], [fileName, 1], [(row.decisions || []).map((item: any) => item.text).join(' '), 1], [(row.kinds || []).join(' '), 1]];
  return { queryWords, find, matches, close, tokensOf, rank, stepFields };
}

export { lineDiff, stepSearch };
